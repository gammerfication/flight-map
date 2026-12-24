using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace FlightMap;

/// <summary>Asks the user for a file. Each returns null if the user cancels.</summary>
public sealed record FilePicker(Func<Task<string?>> Open, Func<string, Task<string?>> Save);

/// <summary>
/// Serves the map page and passes receiver data through to it.
/// Listens on localhost only, so other devices cannot reach it.
/// </summary>
public sealed partial class LocalServer : IDisposable
{
    private readonly HttpListener _listener;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(8) };
    private readonly string _webRoot;
    private readonly string _receiverUrl;
    private readonly FlightStore _store;
    private readonly FilePicker _files;
    private int _choosing;

    public string Address { get; }

    private LocalServer(HttpListener listener, string address, string webRoot, string receiverUrl, FlightStore store, FilePicker files)
    {
        _listener = listener;
        _files = files;
        _store = store;
        Address = address;
        _webRoot = Path.GetFullPath(webRoot) + Path.DirectorySeparatorChar;
        _receiverUrl = receiverUrl.TrimEnd('/');
        _ = Task.Run(ListenAsync);
    }

    /// <summary>Uses the preferred port, or the next free one.</summary>
    public static LocalServer Start(string webRoot, string receiverUrl, int port, FlightStore store, FilePicker files)
    {
        for (var attempt = 0; ; attempt++)
        {
            var address = $"http://localhost:{port + attempt}/";
            var listener = new HttpListener();
            listener.Prefixes.Add(address);
            try
            {
                listener.Start();
                return new LocalServer(listener, address, webRoot, receiverUrl, store, files);
            }
            catch (HttpListenerException) when (attempt < 10)
            {
                listener.Close();
            }
        }
    }

    [GeneratedRegex(@"^/data/((?:receiver|aircraft|stats|history_\d{1,3})\.json)$")]
    private static partial Regex DataPath();

    private async Task ListenAsync()
    {
        while (_listener.IsListening)
        {
            HttpListenerContext context;
            try { context = await _listener.GetContextAsync(); }
            catch (Exception) when (!_listener.IsListening) { return; }
            catch (HttpListenerException) { continue; }
            _ = HandleAsync(context);
        }
    }

    private async Task HandleAsync(HttpListenerContext context)
    {
        var response = context.Response;
        try
        {
            var path = context.Request.Url!.AbsolutePath;
            response.Headers["Cache-Control"] = "no-store";
            var data = DataPath().Match(path);
            if (data.Success)
            {
                if (_receiverUrl.Length == 0)
                {
                    response.StatusCode = 502; // no address has been entered yet
                    return;
                }
                byte[] body;
                try { body = await _http.GetByteArrayAsync($"{_receiverUrl}/{data.Groups[1].Value}"); }
                catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
                {
                    response.StatusCode = 502;
                    return;
                }
                response.ContentType = "application/json";
                await response.OutputStream.WriteAsync(body);
                return;
            }

            if (path.StartsWith("/api/", StringComparison.Ordinal))
            {
                await SendApiAsync(context, path);
                return;
            }

            var file = Path.GetFullPath(Path.Combine(_webRoot,
                path == "/" ? "index.html" : Uri.UnescapeDataString(path).TrimStart('/')));
            if (!file.StartsWith(_webRoot, StringComparison.OrdinalIgnoreCase) || !File.Exists(file))
            {
                response.StatusCode = 404;
                return;
            }
            // The page may only load its own files and the map background.
            response.Headers["Content-Security-Policy"] = "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; style-src 'self' 'unsafe-inline'";
            response.ContentType = Path.GetExtension(file) switch
            {
                ".html" => "text/html; charset=utf-8",
                ".js" => "text/javascript; charset=utf-8",
                ".css" => "text/css; charset=utf-8",
                _ => "text/plain; charset=utf-8",
            };
            await response.OutputStream.WriteAsync(await File.ReadAllBytesAsync(file));
        }
        catch (Exception)
        {
            // The page went away mid-request; nothing left to answer.
        }
        finally
        {
            try { response.Close(); } catch (Exception) { }
        }
    }

    private const long LongestWindow = 25 * 3600; // a day, plus a little lead-in

    /// <summary>Everything that uses the databases. Problems go back as plain text for the page to show.</summary>
    private async Task SendApiAsync(HttpListenerContext context, string path)
    {
        var (request, response) = (context.Request, context.Response);
        var status = 200;
        var type = "application/json";
        string body;
        try
        {
            // Other websites cannot send this header here, so they cannot use this API.
            if (request.Headers["X-Flight-Map"] != "1") throw new ArgumentException("Not allowed.");
            switch (request.HttpMethod, path)
            {
                case ("GET", "/api/range"):
                    body = await _store.RangeAsync(ImportId(request), Whole(request, "from"), Whole(request, "to"));
                    break;
                case ("GET", "/api/window"):
                    long from = Whole(request, "from"), to = Whole(request, "to"), step = Whole(request, "step");
                    if (to <= from || to - from > LongestWindow || step is < 1 or > 3600) throw new ArgumentException("Check the times.");
                    body = await _store.WindowAsync(ImportId(request), from, to, step);
                    type = "text/csv; charset=utf-8";
                    break;
                case ("GET", "/api/airlines"):
                    body = await _store.AirlinesAsync(ImportId(request));
                    break;
                case ("POST", "/api/summary"):
                    body = await _store.SummaryAsync(await ReadAsync<SummaryRequest>(request));
                    break;
                case ("POST", "/api/search"):
                    body = await _store.SearchAsync(await ReadAsync<SearchRequest>(request));
                    if (string.IsNullOrWhiteSpace(body)) body = "[]";
                    break;
                case ("POST", "/api/tracks"):
                    body = await _store.TracksAsync(await ReadAsync<TracksRequest>(request));
                    type = "text/csv; charset=utf-8";
                    break;
                case ("POST", "/api/heat"):
                    body = await _store.HeatAsync(await ReadAsync<HeatRequest>(request));
                    break;
                case ("POST", "/api/health"):
                    body = await _store.HealthAsync(await ReadAsync<HealthRequest>(request));
                    break;
                case ("GET", "/api/saved"):
                    body = await _store.ReadSavedAsync();
                    break;
                case ("POST", "/api/saved"):
                    await _store.WriteSavedAsync(await ReadBytesAsync(request));
                    body = "{}";
                    break;
                case ("GET", "/api/imports"):
                    body = await _store.ListImportsAsync();
                    break;
                case ("POST", "/api/import"):
                    body = await _store.ImportAsync(await ReadAsync<ImportRequest>(request));
                    break;
                case ("POST", "/api/import/open"):
                    body = await ChooseAsync(_files.Open) is { } opened ? await _store.OpenAsync(opened) : "{}";
                    break;
                case ("POST", "/api/import/sample"):
                    body = await _store.OpenAsync(Path.Combine(_webRoot, "sample.flights.json"));
                    break;
                case ("POST", "/api/planes"):
                    body = await _store.PlanesAsync(await ReadAsync<PlanesRequest>(request));
                    break;
                case ("POST", "/api/export"):
                    var export = await ReadAsync<ExportRequest>(request);
                    body = await ChooseAsync(() => _files.Save(export.Share ? "shared.flights.json" : $"flight-history-{DateTime.Now:yyyy-MM-dd}.duckdb")) is { } chosen
                        ? await _store.ExportAsync(export, chosen) : "{}";
                    break;
                case ("POST", "/api/import/delete"):
                    await _store.DeleteImportAsync((await ReadAsync<DeleteRequest>(request)).Id);
                    body = "{}";
                    break;
                default:
                    throw new ArgumentException("Unknown request.");
            }
        }
        catch (Exception e) when (e is ArgumentException or HistoryException or JsonException)
        {
            status = e is HistoryException ? 503 : 400;
            type = "text/plain; charset=utf-8";
            body = e is JsonException ? "Check the values you entered." : e.Message;
        }
        catch (Exception e)
        {
            (status, type, body) = (500, "text/plain; charset=utf-8", "Something went wrong: " + e.Message);
        }
        response.StatusCode = status;
        response.ContentType = type;
        await response.OutputStream.WriteAsync(System.Text.Encoding.UTF8.GetBytes(body));
    }

    /// <summary>Shows one file window at a time.</summary>
    private async Task<string?> ChooseAsync(Func<Task<string?>> choose)
    {
        if (Interlocked.Exchange(ref _choosing, 1) == 1) throw new ArgumentException("A file window is already open.");
        try { return await choose(); }
        finally { Volatile.Write(ref _choosing, 0); }
    }

    private static long Whole(HttpListenerRequest request, string name) =>
        long.TryParse(request.QueryString[name], out var value) ? value : throw new ArgumentException($"Missing {name}.");

    private static int? ImportId(HttpListenerRequest request) =>
        request.QueryString["import"] is null ? null : checked((int)Math.Clamp(Whole(request, "import"), 0, int.MaxValue));

    private static async Task<T> ReadAsync<T>(HttpListenerRequest request) =>
        JsonSerializer.Deserialize<T>(await ReadBytesAsync(request), JsonSerializerOptions.Web)
        ?? throw new ArgumentException("Empty request.");

    private static async Task<byte[]> ReadBytesAsync(HttpListenerRequest request)
    {
        if (request.ContentLength64 > ShareFile.MostBytes) throw new ArgumentException("This file is too large. The limit is 50 MB.");
        using var memory = new MemoryStream();
        var buffer = new byte[81920];
        int read;
        while ((read = await request.InputStream.ReadAsync(buffer)) > 0)
        {
            if (memory.Length + read > ShareFile.MostBytes) throw new ArgumentException("This file is too large. The limit is 50 MB.");
            memory.Write(buffer, 0, read);
        }
        return memory.ToArray();
    }
    public void Dispose()
    {
        _listener.Close();
        _http.Dispose();
    }
}
