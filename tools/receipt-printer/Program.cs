using Checkoff.ReceiptPrinter;

// Imprimante de tickets de Checkoff. Écoute sur 127.0.0.1 uniquement : le navigateur de la caisse,
// sur ce poste, lui envoie le ticket ESC/POS, que Checkoff soit servi en local ou en ligne.
var port = Environment.GetEnvironmentVariable("PRINTER_PORT") ?? "5898";

// Sites de caisse autorisés à imprimer (CORS), séparés par des virgules.
var origins = (Environment.GetEnvironmentVariable("PRINTER_ORIGINS")
        ?? "https://localhost:8443,https://127.0.0.1:8443,http://localhost:5180")
    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
    .ToHashSet(StringComparer.OrdinalIgnoreCase);

var printer = Printers.From(
    Environment.GetEnvironmentVariable("PRINTER_TARGET"),
    Environment.GetEnvironmentVariable("PRINTER_VIRTUAL_FOLDER") ?? "tickets");

// Un ticket de caisse fait quelques kilo-octets : au-delà, ce n'est pas un ticket.
const int MaxTicketBytes = 256 * 1024;

var builder = WebApplication.CreateSlimBuilder(args);
builder.WebHost.UseUrls($"http://127.0.0.1:{port}");
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = MaxTicketBytes);
builder.Logging.SetMinimumLevel(LogLevel.Warning);
var app = builder.Build();

// Une imprimante n'imprime qu'un ticket à la fois : deux caisses sur le même poste attendent leur tour.
var queue = new SemaphoreSlim(1, 1);

// CORS limité aux origines autorisées, et accord explicite pour l'accès d'un site public à
// l'adresse locale (Private Network Access, demandé par Chrome avant la requête).
app.Use(async (context, next) =>
{
    var origin = context.Request.Headers.Origin.ToString();
    if (origin.Length > 0)
    {
        if (!origins.Contains(origin))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        context.Response.Headers.AccessControlAllowOrigin = origin;
        context.Response.Headers.Vary = "Origin";
    }
    if (HttpMethods.IsOptions(context.Request.Method))
    {
        context.Response.Headers.AccessControlAllowMethods = "GET, POST";
        context.Response.Headers.AccessControlAllowHeaders = "Content-Type";
        context.Response.Headers["Access-Control-Allow-Private-Network"] = "true";
        context.Response.StatusCode = StatusCodes.Status204NoContent;
        return;
    }
    await next(context);
});

app.MapGet("/printer/status", () => Results.Json(new { mode = printer.Mode, ready = true }));

// Ticket ESC/POS reçu tel quel, envoyé à l'imprimante.
app.MapPost("/printer/print", async (HttpContext context, CancellationToken stop) =>
{
    if (context.Request.ContentType != "application/octet-stream")
        return Results.StatusCode(StatusCodes.Status415UnsupportedMediaType);
    using var body = new MemoryStream();
    await context.Request.Body.CopyToAsync(body, stop);
    if (body.Length == 0) return Results.BadRequest(new { error = "Ticket vide." });

    await queue.WaitAsync(stop);
    try
    {
        await printer.PrintAsync(body.ToArray(), stop);
        return Results.NoContent();
    }
    catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException
                                      or System.ComponentModel.Win32Exception)
    {
        Console.Error.WriteLine($"Impression impossible : {error.Message}");
        return Results.Json(new { error = "L'imprimante n'a pas pu imprimer le ticket." },
            statusCode: StatusCodes.Status502BadGateway);
    }
    finally
    {
        queue.Release();
    }
});

Console.WriteLine($"Imprimante de tickets prête sur http://127.0.0.1:{port}/printer/print");
Console.WriteLine($"Sortie : {printer.Description}");
Console.WriteLine($"Caisses autorisées : {string.Join(", ", origins)}");
Console.WriteLine("Ctrl+C pour arrêter.");
await app.RunAsync();
