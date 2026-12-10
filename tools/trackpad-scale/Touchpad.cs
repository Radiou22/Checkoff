using System.Runtime.InteropServices;

namespace Checkoff.TrackpadScale;

/// <summary>
/// Pression lue sur le trackpad intégré par le framework privé MultitouchSupport de macOS. La
/// disposition de <see cref="Touch"/> reprend celle d'OpenMultitouchSupport (licence MIT). Le
/// trackpad ne mesure rien sans un doigt posé : la pression n'est relevée qu'avec un contact.
/// </summary>
public sealed partial class Touchpad
{
    const string Framework =
        "/System/Library/PrivateFrameworks/MultitouchSupport.framework/MultitouchSupport";

    [StructLayout(LayoutKind.Sequential)]
    struct Point { public float X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    struct Vector { public Point Position, Velocity; }

    [StructLayout(LayoutKind.Sequential)]
    struct Touch
    {
        public int Frame;
        public double Timestamp;
        public int Identifier, State, FingerId, HandId;
        public Vector NormalizedPosition;
        public float Total, Pressure, Angle, MajorAxis, MinorAxis;
        public Vector AbsolutePosition;
        public int Field14, Field15;
        public float Density;
    }

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate void FrameCallback(IntPtr device, IntPtr touches, int count, double timestamp, int frame);

    [DllImport(Framework)] static extern bool MTDeviceIsAvailable();
    [DllImport(Framework)] static extern IntPtr MTDeviceCreateDefault();
    [DllImport(Framework)] static extern int MTDeviceStart(IntPtr device, int mode);
    [DllImport(Framework)] static extern void MTRegisterContactFrameCallback(IntPtr device, FrameCallback callback);

    readonly FrameCallback callback;

    // Le rappel est appelé par macOS, hors de la vue du ramasse-miettes : la poignée le garde en
    // vie tant que le processus tourne, même si plus rien ne référence ce Touchpad.
    GCHandle handle;

    public Touchpad() => callback = OnFrame;

    /// <summary>Pression totale des doigts posés, à chaque trame (environ 100 par seconde).</summary>
    public event Action<float>? Pressure;

    /// <summary>Tous les doigts ont été levés : le trackpad ne mesure plus.</summary>
    public event Action? Released;

    public bool Start()
    {
        if (!MTDeviceIsAvailable()) return false;
        var device = MTDeviceCreateDefault();
        handle = GCHandle.Alloc(callback);
        MTRegisterContactFrameCallback(device, callback);
        return MTDeviceStart(device, 0) == 0;
    }

    void OnFrame(IntPtr device, IntPtr touches, int count, double timestamp, int frame)
    {
        if (count == 0)
        {
            Released?.Invoke();
            return;
        }
        var size = Marshal.SizeOf<Touch>();
        float pressure = 0;
        for (var i = 0; i < count; i++)
            pressure += Marshal.PtrToStructure<Touch>(touches + i * size).Pressure;
        Pressure?.Invoke(pressure);
    }
}
