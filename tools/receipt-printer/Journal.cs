namespace Checkoff.ReceiptPrinter;

/// <summary>
/// Journal local des travaux imprimés. Si l'agent s'arrête après l'impression mais avant d'avoir
/// confirmé, il retrouve le travail ici au redémarrage et le confirme sans le réimprimer.
/// </summary>
public sealed class Journal
{
    private const int Kept = 1000;
    private readonly string path;
    private readonly List<string> printed;
    private readonly Lock gate = new();

    public Journal(string path)
    {
        this.path = path;
        printed = File.Exists(path) ? [.. File.ReadAllLines(path).Where(line => line.Length > 0)] : [];
    }

    public bool Contains(string jobId)
    {
        lock (gate) return printed.Contains(jobId);
    }

    public void Add(string jobId)
    {
        lock (gate)
        {
            printed.Add(jobId);
            if (printed.Count > Kept) printed.RemoveRange(0, printed.Count - Kept);
            File.WriteAllLines(path, printed);
        }
    }
}
