namespace Checkoff.TrackpadScale;

/// <summary>Lecture envoyée au front : poids en grammes, stabilité et doigt posé.</summary>
public sealed record Reading(double Grams, bool Stable, bool Touching);

/// <summary>
/// Balance : moyenne glissante de la pression, en grammes comme le fait TrackWeight. Le doigt,
/// indispensable à la mesure, est pesé par la caisse avant l'aliment puis retranché : pas de tare.
/// </summary>
public sealed class Scale
{
    const int Window = 20;
    /// <summary>Écart maximal sur la fenêtre, en grammes, pour considérer le poids stable.</summary>
    const double StableSpread = 3;

    readonly Lock gate = new();
    readonly Queue<double> samples = new();
    bool touching;

    public void Add(float pressure)
    {
        lock (gate)
        {
            touching = true;
            samples.Enqueue(pressure);
            while (samples.Count > Window) samples.Dequeue();
        }
    }

    public void Release()
    {
        lock (gate)
        {
            touching = false;
            samples.Clear();
        }
    }

    public Reading Read()
    {
        lock (gate)
        {
            if (!touching || samples.Count == 0) return new Reading(0, false, false);
            var spread = samples.Max() - samples.Min();
            return new Reading(Math.Round(samples.Average()), samples.Count == Window && spread <= StableSpread, true);
        }
    }
}
