using System.Diagnostics;
using System.Text;

namespace Checkoff.ReceiptPrinter;

/// <summary>Destination des tickets ESC/POS, choisie par PRINTER_TARGET.</summary>
public interface IPrinter
{
    /// <summary>Description lisible, affichée au démarrage et renvoyée par /printer/status.</summary>
    string Description { get; }

    /// <summary>Mode : "virtual", "cups", "tcp" ou "device".</summary>
    string Mode { get; }

    Task PrintAsync(byte[] ticket, CancellationToken cancel);
}

public static class Printers
{
    /// <summary>
    /// PRINTER_TARGET : vide ou "virtual" pour l'imprimante virtuelle, "cups:NomDeFile" pour une
    /// imprimante USB déclarée dans CUPS (macOS, Linux), "tcp://192.168.1.50:9100" pour une
    /// imprimante réseau, ou le chemin d'un périphérique (/dev/usb/lp0).
    /// </summary>
    public static IPrinter From(string? target, string virtualFolder)
    {
        if (string.IsNullOrWhiteSpace(target) || target == "virtual") return new VirtualPrinter(virtualFolder);
        if (target.StartsWith("cups:", StringComparison.Ordinal)) return new CupsPrinter(target[5..]);
        if (target.StartsWith("tcp://", StringComparison.Ordinal)) return new TcpPrinter(new Uri(target));
        return new DevicePrinter(target);
    }
}

/// <summary>
/// Imprimante virtuelle, sans matériel : chaque ticket est enregistré tel qu'il partirait à
/// l'imprimante (.bin) et en texte lisible (.txt), dans le dossier indiqué.
/// </summary>
public sealed class VirtualPrinter(string folder) : IPrinter
{
    public string Description => $"imprimante virtuelle (tickets enregistrés dans {Path.GetFullPath(folder)})";

    public string Mode => "virtual";

    public async Task PrintAsync(byte[] ticket, CancellationToken cancel)
    {
        Directory.CreateDirectory(folder);
        var name = Path.Combine(folder, $"ticket-{DateTime.Now:yyyyMMdd-HHmmss-fff}");
        await File.WriteAllBytesAsync(name + ".bin", ticket, cancel);
        await File.WriteAllTextAsync(name + ".txt", EscPos.ToText(ticket), cancel);
    }
}

/// <summary>Imprimante déclarée dans CUPS : le ticket part brut, sans pilote (lp -o raw).</summary>
public sealed class CupsPrinter(string queue) : IPrinter
{
    public string Description => $"file CUPS « {queue} » (lp -o raw)";

    public string Mode => "cups";

    public async Task PrintAsync(byte[] ticket, CancellationToken cancel)
    {
        var start = new ProcessStartInfo("lp")
        {
            RedirectStandardError = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
        };
        foreach (var argument in new[] { "-d", queue, "-o", "raw" }) start.ArgumentList.Add(argument);
        using var lp = Process.Start(start) ?? throw new IOException("lp n'a pas pu démarrer.");
        await lp.StandardInput.BaseStream.WriteAsync(ticket, cancel);
        lp.StandardInput.Close();
        var error = await lp.StandardError.ReadToEndAsync(cancel);
        await lp.WaitForExitAsync(cancel);
        if (lp.ExitCode != 0) throw new IOException($"lp a refusé le ticket : {error.Trim()}");
    }
}

/// <summary>Imprimante réseau ESC/POS : les octets bruts partent sur son port (9100 en général).</summary>
public sealed class TcpPrinter(Uri address) : IPrinter
{
    public string Description => $"imprimante réseau {address.Host}:{address.Port}";

    public string Mode => "tcp";

    public async Task PrintAsync(byte[] ticket, CancellationToken cancel)
    {
        using var client = new System.Net.Sockets.TcpClient();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        await client.ConnectAsync(address.Host, address.Port, timeout.Token);
        await client.GetStream().WriteAsync(ticket, timeout.Token);
    }
}

/// <summary>Périphérique de l'imprimante, écrit directement (Linux : /dev/usb/lp0).</summary>
public sealed class DevicePrinter(string path) : IPrinter
{
    public string Description => $"périphérique {path}";

    public string Mode => "device";

    public async Task PrintAsync(byte[] ticket, CancellationToken cancel)
    {
        await using var device = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.ReadWrite);
        await device.WriteAsync(ticket, cancel);
    }
}

/// <summary>Lecture d'un ticket ESC/POS pour l'imprimante virtuelle : texte seul, commandes retirées.</summary>
public static class EscPos
{
    // PC858, page de code choisie par la caisse : seuls les octets au-delà de l'ASCII qu'elle utilise.
    private static readonly Dictionary<byte, char> Pc858 = new()
    {
        [0x80] = 'Ç',
        [0x81] = 'ü',
        [0x82] = 'é',
        [0x83] = 'â',
        [0x84] = 'ä',
        [0x85] = 'à',
        [0x87] = 'ç',
        [0x88] = 'ê',
        [0x89] = 'ë',
        [0x8a] = 'è',
        [0x8b] = 'ï',
        [0x8c] = 'î',
        [0x90] = 'É',
        [0x93] = 'ô',
        [0x94] = 'ö',
        [0x96] = 'û',
        [0x97] = 'ù',
        [0x9a] = 'Ü',
        [0x9e] = '×',
        [0xb6] = 'Â',
        [0xb7] = 'À',
        [0xd2] = 'Ê',
        [0xd3] = 'Ë',
        [0xd4] = 'È',
        [0xd5] = '€',
        [0xd7] = 'Î',
        [0xd8] = 'Ï',
        [0xe2] = 'Ô',
        [0xea] = 'Û',
        [0xeb] = 'Ù',
        [0xf8] = '°',
    };

    public static string ToText(byte[] ticket)
    {
        var text = new StringBuilder();
        for (var index = 0; index < ticket.Length; index++)
        {
            var value = ticket[index];
            switch (value)
            {
                // ESC @ (2 octets) ; ESC t n, ESC E n, ESC a n (3 octets).
                case 0x1b:
                    index += index + 1 < ticket.Length && ticket[index + 1] == 0x40 ? 1 : 2;
                    break;
                // GS ! n (3 octets) ; GS V m n (4 octets) : la coupe marque la fin du ticket.
                case 0x1d:
                    if (index + 1 < ticket.Length && ticket[index + 1] == 0x56)
                    {
                        text.Append("---------------- coupe du papier ----------------\n");
                        index += 3;
                    }
                    else index += 2;
                    break;
                case 0x0a:
                    text.Append('\n');
                    break;
                default:
                    text.Append(value is >= 0x20 and < 0x7f ? (char)value : Pc858.GetValueOrDefault(value, '?'));
                    break;
            }
        }
        return text.ToString();
    }
}
