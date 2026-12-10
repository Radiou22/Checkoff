using System.Text.Json;
using Checkoff.TrackpadScale;

// Balance trackpad de Checkoff. Écoute sur 127.0.0.1 uniquement : la passerelle Caddy la relaie
// sous /scale/ après avoir vérifié la session, comme pour l'API.
var port = Environment.GetEnvironmentVariable("SCALE_PORT") ?? "5899";

var touchpad = new Touchpad();
var scale = new Scale();
touchpad.Pressure += scale.Add;
touchpad.Released += scale.Release;
if (!touchpad.Start())
{
    Console.Error.WriteLine("Aucun trackpad multitouch trouvé : la balance ne peut pas démarrer.");
    return 1;
}

var builder = WebApplication.CreateSlimBuilder(args);
builder.WebHost.UseUrls($"http://127.0.0.1:{port}");
builder.Logging.SetMinimumLevel(LogLevel.Warning);
var app = builder.Build();
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);

// Poids en direct, 5 fois par seconde, au format Server-Sent Events.
app.MapGet("/scale/events", async (HttpContext context, CancellationToken stop) =>
{
    context.Response.Headers.ContentType = "text/event-stream";
    context.Response.Headers.CacheControl = "no-store";
    while (!stop.IsCancellationRequested)
    {
        await context.Response.WriteAsync($"data: {JsonSerializer.Serialize(scale.Read(), json)}\n\n", stop);
        await context.Response.Body.FlushAsync(stop);
        await Task.Delay(200, stop).ContinueWith(_ => { }, TaskScheduler.Default);
    }
});

Console.WriteLine($"Balance trackpad prête sur http://127.0.0.1:{port}/scale/events");
Console.WriteLine("Pose un doigt légèrement sur le trackpad pendant chaque pesée. Ctrl+C pour arrêter.");
await app.RunAsync();
GC.KeepAlive(touchpad);
return 0;
