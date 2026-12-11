using System.Text.Json;
using Checkoff.TrackpadScale;

// Balance trackpad de Checkoff. Écoute sur 127.0.0.1 uniquement : le navigateur de la caisse,
// sur ce Mac, la lit directement, que Checkoff soit servi en local ou depuis un serveur en ligne.
var port = Environment.GetEnvironmentVariable("SCALE_PORT") ?? "5899";

// Sites de caisse autorisés à lire le poids (CORS), séparés par des virgules.
var origins = (Environment.GetEnvironmentVariable("SCALE_ORIGINS")
        ?? "https://localhost:8443,https://127.0.0.1:8443,http://localhost:5180")
    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
    .ToHashSet(StringComparer.OrdinalIgnoreCase);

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

// Une page de caisse servie par un autre site (https://caisse.exemple.fr) lit le poids sur ce Mac :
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
        context.Response.Headers.AccessControlAllowMethods = "GET";
        context.Response.Headers.AccessControlAllowHeaders = "Accept";
        context.Response.Headers["Access-Control-Allow-Private-Network"] = "true";
        context.Response.StatusCode = StatusCodes.Status204NoContent;
        return;
    }
    await next(context);
});

// Poids en direct, 5 fois par seconde, au format Server-Sent Events.
app.MapGet("/scale/events", async (HttpContext context, CancellationToken stop) =>
{
    context.Response.Headers.ContentType = "text/event-stream";
    // no-transform : un relais (Cloudflare) ne compresse pas le flux, ce qui le retiendrait.
    context.Response.Headers.CacheControl = "no-store, no-transform";
    while (!stop.IsCancellationRequested)
    {
        await context.Response.WriteAsync($"data: {JsonSerializer.Serialize(scale.Read(), json)}\n\n", stop);
        await context.Response.Body.FlushAsync(stop);
        await Task.Delay(200, stop).ContinueWith(_ => { }, TaskScheduler.Default);
    }
});

Console.WriteLine($"Balance trackpad prête sur http://127.0.0.1:{port}/scale/events");
Console.WriteLine($"Caisses autorisées : {string.Join(", ", origins)}");
Console.WriteLine("Pose un doigt légèrement sur le trackpad pendant chaque pesée. Ctrl+C pour arrêter.");
await app.RunAsync();
GC.KeepAlive(touchpad);
return 0;
