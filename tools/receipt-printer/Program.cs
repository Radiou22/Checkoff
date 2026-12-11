using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Threading.Channels;
using Checkoff.ReceiptPrinter;

// Agent d'impression de Checkoff (docs/impression-tickets.md). Il n'ouvre aucun port : il suit
// les travaux de son imprimante sur l'API (flux SSE sortant), télécharge chaque ticket ESC/POS,
// l'imprime, puis renvoie le résultat. Une reconnexion rattrape les travaux en attente.
var server = Environment.GetEnvironmentVariable("CHECKOFF_URL") ?? "https://localhost:8443";
var token = Environment.GetEnvironmentVariable("PRINTER_TOKEN");
if (string.IsNullOrWhiteSpace(token) || !token.StartsWith("ckp_", StringComparison.Ordinal))
{
    Console.Error.WriteLine("PRINTER_TOKEN manquant : crée l'imprimante dans Magasin > Imprimantes et copie son jeton.");
    return 1;
}

var printer = Printers.From(
    Environment.GetEnvironmentVariable("PRINTER_TARGET"),
    Environment.GetEnvironmentVariable("PRINTER_VIRTUAL_FOLDER") ?? "tickets");
var journal = new Journal(Environment.GetEnvironmentVariable("PRINTER_JOURNAL") ?? "printed-jobs.txt");

// En local, Caddy signe avec sa propre autorité : CHECKOFF_CA_FILE indique son certificat racine.
var handler = new SocketsHttpHandler();
var authority = Environment.GetEnvironmentVariable("CHECKOFF_CA_FILE");
if (!string.IsNullOrWhiteSpace(authority))
{
    var root = X509CertificateLoader.LoadCertificateFromFile(authority);
    handler.SslOptions.RemoteCertificateValidationCallback = (_, certificate, served, errors) =>
    {
        if (errors == System.Net.Security.SslPolicyErrors.None) return true;
        // Seule la chaîne est en cause, pas le nom : on la refait avec la racine indiquée.
        if (certificate is null || errors != System.Net.Security.SslPolicyErrors.RemoteCertificateChainErrors)
            return false;
        using var chain = new X509Chain();
        chain.ChainPolicy.TrustMode = X509ChainTrustMode.CustomRootTrust;
        chain.ChainPolicy.CustomTrustStore.Add(root);
        chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
        // Le certificat intermédiaire envoyé par le serveur complète la chaîne.
        if (served is not null)
            foreach (var element in served.ChainElements)
                chain.ChainPolicy.ExtraStore.Add(element.Certificate);
        return chain.Build(X509CertificateLoader.LoadCertificate(certificate.GetRawCertData()));
    };
}
using var http = new HttpClient(handler) { BaseAddress = new Uri(server), Timeout = Timeout.InfiniteTimeSpan };
http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, args) =>
{
    args.Cancel = true;
    stop.Cancel();
};

// Un ticket à la fois, dans l'ordre d'arrivée ; un identifiant déjà en file n'y entre pas deux fois.
var jobs = Channel.CreateUnbounded<string>();
var queued = new HashSet<string>();
var revoked = false;

Console.WriteLine($"Agent d'impression relié à {server}");
Console.WriteLine($"Sortie : {printer.Description}");
Console.WriteLine("Ctrl+C pour arrêter.");

var worker = Task.Run(async () =>
{
    await foreach (var id in jobs.Reader.ReadAllAsync(stop.Token))
    {
        await Agent.HandleAsync(http, printer, journal, id, stop.Token);
        lock (queued) queued.Remove(id);
    }
});

var delay = TimeSpan.FromSeconds(1);
while (!stop.IsCancellationRequested && !revoked)
{
    try
    {
        await foreach (var id in Agent.FollowAsync(http, stop.Token))
        {
            delay = TimeSpan.FromSeconds(1);
            bool added;
            lock (queued) added = queued.Add(id);
            if (added) await jobs.Writer.WriteAsync(id, stop.Token);
        }
    }
    catch (HttpRequestException error) when (error.StatusCode == HttpStatusCode.Unauthorized)
    {
        Console.Error.WriteLine("Jeton refusé : l'imprimante a été révoquée ou le jeton est faux.");
        revoked = true;
        break;
    }
    catch (OperationCanceledException) when (stop.IsCancellationRequested)
    {
        break;
    }
    catch (Exception error) when (error is HttpRequestException or IOException or TimeoutException
                                      or OperationCanceledException)
    {
        var reason = error.InnerException?.Message ?? error.Message;
        Console.Error.WriteLine($"Flux interrompu ({reason}) : reconnexion dans {delay.TotalSeconds:0} s.");
    }
    if (stop.IsCancellationRequested) break;
    await Task.Delay(delay, stop.Token).ContinueWith(_ => { }, TaskScheduler.Default);
    delay = TimeSpan.FromSeconds(Math.Min(30, delay.TotalSeconds * 2));
}

jobs.Writer.Complete();
await worker.ContinueWith(_ => { }, TaskScheduler.Default);
return revoked ? 2 : 0;

internal static class Agent
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// Identifiants des travaux annoncés sur le flux. Sans rien reçu pendant 60 s (le serveur
    /// envoie un ping toutes les 25 s), la connexion est tenue pour coupée.
    /// </summary>
    public static async IAsyncEnumerable<string> FollowAsync(
        HttpClient http,
        [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken stop)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/print/events");
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, stop);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new HttpRequestException("401", null, HttpStatusCode.Unauthorized);
        response.EnsureSuccessStatusCode();
        Console.WriteLine("Flux des travaux ouvert.");

        await using var body = await response.Content.ReadAsStreamAsync(stop);
        using var reader = new StreamReader(body);
        var kind = "message";
        while (true)
        {
            using var silence = CancellationTokenSource.CreateLinkedTokenSource(stop);
            silence.CancelAfter(TimeSpan.FromSeconds(60));
            var line = await reader.ReadLineAsync(silence.Token)
                       ?? throw new IOException("le serveur a fermé le flux");
            if (line.Length == 0)
            {
                kind = "message";
                continue;
            }
            if (line.StartsWith("event:", StringComparison.Ordinal)) kind = line[6..].Trim();
            else if (line.StartsWith("data:", StringComparison.Ordinal) && kind == "job")
            {
                var job = JsonSerializer.Deserialize<JobEvent>(line[5..].Trim(), Json);
                if (job?.Id is { Length: > 0 } id) yield return id;
            }
        }
    }

    /// <summary>Télécharge, imprime et confirme un travail ; un travail déjà imprimé est seulement confirmé.</summary>
    public static async Task HandleAsync(
        HttpClient http, IPrinter printer, Journal journal, string id, CancellationToken stop)
    {
        try
        {
            if (!journal.Contains(id))
            {
                using var content = await http.GetAsync($"/api/print/jobs/{id}/content", stop);
                // Travail terminé, expiré ou inconnu : rien à imprimer.
                if (content.StatusCode is HttpStatusCode.Conflict or HttpStatusCode.NotFound) return;
                content.EnsureSuccessStatusCode();
                var ticket = await content.Content.ReadAsByteArrayAsync(stop);
                try
                {
                    await printer.PrintAsync(ticket, stop);
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException
                                                  or InvalidOperationException or System.ComponentModel.Win32Exception
                                                  or System.Net.Sockets.SocketException)
                {
                    Console.Error.WriteLine($"Ticket {id} non imprimé : {error.Message}");
                    await ReportAsync(http, id, new { state = "failed", error = Trim(error.Message) }, stop);
                    return;
                }
                journal.Add(id);
                Console.WriteLine($"Ticket {id} imprimé.");
            }
            await ReportAsync(http, id, new { state = "printed" }, stop);
        }
        catch (HttpRequestException error)
        {
            // Le travail reste « sent » : la prochaine connexion le renverra, le journal évite le double.
            Console.Error.WriteLine($"Travail {id} : {error.Message}");
        }
    }

    private static async Task ReportAsync(HttpClient http, string id, object result, CancellationToken stop)
    {
        using var response = await http.PostAsJsonAsync($"/api/print/jobs/{id}/result", result, Json, stop);
        response.EnsureSuccessStatusCode();
    }

    private static string Trim(string message) =>
        message.Length <= 200 ? message : message[..200];

    private sealed record JobEvent(string? Id);
}
