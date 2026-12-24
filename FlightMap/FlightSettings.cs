using System.IO;
using System.Net.Http;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace FlightMap;

/// <summary>The settings in config.json, which the app and the collector share.</summary>
public sealed record FlightSettings
{
    private const string FileName = "config.json";

    public string ReceiverUrl { get; init; } = "";
    public int MapPort { get; init; } = 5178;
    public string DataFolder { get; init; } = "data";
    public double AircraftSeconds { get; init; } = 5;
    public double StatsSeconds { get; init; } = 60;
    public double DiagnosticsSeconds { get; init; }
    public double ImportSeconds { get; init; } = 60;
    public bool KeepAwake { get; init; }

    /// <summary>False until someone has entered a receiver address, as in a fresh copy of config.example.json.</summary>
    public bool HasReceiver => ReceiverUrl.Length > 0 && !ReceiverUrl.Contains("RECEIVER-IP", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Finds config.json beside the app or in a folder above it. If there is none, says where to make it: in the project folder
    /// if the app was built there, else in the usual folder, where it stays when the app's own folder is replaced by a new version.
    /// </summary>
    public static string Locate(string start, string usual)
    {
        static string? Above(DirectoryInfo? folder, string name)
        {
            for (; folder is not null; folder = folder.Parent)
                if (File.Exists(Path.Combine(folder.FullName, name))) return folder.FullName;
            return null;
        }
        var app = new DirectoryInfo(Path.TrimEndingDirectorySeparator(start));
        if (Above(app, FileName) is { } found) return Path.Combine(found, FileName);
        var kept = Path.Combine(usual, FileName);
        // The downloaded app has the collector beside it. In the project, it is in a folder above.
        return !File.Exists(kept) && !File.Exists(Path.Combine(app.FullName, "collector.py")) && Above(app.Parent, "collector.py") is { } project
            ? Path.Combine(project, FileName) : kept;
    }

    /// <summary>Reads the file. Settings that are missing get their defaults, and so does everything if there is no file.</summary>
    public static FlightSettings Load(string path)
    {
        if (!File.Exists(path)) return new();
        var root = Read(path);
        T Get<T>(string name, T other, params JsonValueKind[] kinds)
        {
            if (!root.TryGetPropertyValue(name, out var node)) return other;
            try
            {
                if (node is JsonValue value && kinds.Contains(value.GetValueKind())) return value.GetValue<T>();
            }
            catch (Exception e) when (e is FormatException or InvalidOperationException) { }
            throw new InvalidDataException($"The setting {name} in {FileName} has a value that can't be used.");
        }
        double Seconds(string name, double other) => Get(name, other, JsonValueKind.Number);
        var usual = new FlightSettings();
        return new()
        {
            ReceiverUrl = Get("receiverUrl", "", JsonValueKind.String),
            MapPort = Get("mapPort", usual.MapPort, JsonValueKind.Number),
            DataFolder = Get("dataFolder", usual.DataFolder, JsonValueKind.String),
            AircraftSeconds = Seconds("aircraftSeconds", usual.AircraftSeconds),
            StatsSeconds = Seconds("statsSeconds", usual.StatsSeconds),
            DiagnosticsSeconds = Seconds("diagnosticsSeconds", usual.DiagnosticsSeconds),
            ImportSeconds = Seconds("importSeconds", usual.ImportSeconds),
            KeepAwake = Get("keepAwake", false, JsonValueKind.True, JsonValueKind.False),
        };
    }

    private static JsonObject Read(string path)
    {
        try
        {
            var root = JsonNode.Parse(File.ReadAllText(path)) as JsonObject ?? throw new InvalidDataException($"{FileName} is not a list of settings.");
            _ = root.Count; // finds a setting that is listed twice
            return root;
        }
        catch (JsonException e)
        {
            throw new InvalidDataException($"{FileName} has a typing mistake near line {e.LineNumber + 1}, so it can't be read.");
        }
        catch (ArgumentException)
        {
            throw new InvalidDataException($"{FileName} lists the same setting twice.");
        }
    }

    /// <summary>
    /// Checks the settings and writes them, keeping anything else in the file.
    /// A file that can't be read is kept as config.json.old first.
    /// </summary>
    public FlightSettings Save(string path)
    {
        var good = Checked(path);
        JsonObject root;
        try { root = File.Exists(path) ? Read(path) : []; }
        catch (InvalidDataException)
        {
            File.Copy(path, path + ".old", true);
            root = [];
        }
        root["receiverUrl"] = good.ReceiverUrl;
        root["mapPort"] = good.MapPort;
        root["dataFolder"] = good.DataFolder;
        root["aircraftSeconds"] = good.AircraftSeconds;
        root["statsSeconds"] = good.StatsSeconds;
        root["diagnosticsSeconds"] = good.DiagnosticsSeconds;
        root["importSeconds"] = good.ImportSeconds;
        root["keepAwake"] = good.KeepAwake;

        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        // Written beside the old file and then swapped, so the collector never reads half a file.
        var part = path + ".new";
        File.WriteAllText(part, root.ToJsonString(new() { WriteIndented = true, Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }) + Environment.NewLine);
        File.Move(part, path, true);
        return good;
    }

    private FlightSettings Checked(string path)
    {
        static void Range(double value, double least, double most, string name)
        {
            if (!(value >= least && value <= most)) throw new ArgumentException($"{name} must be from {least} to {most}.");
        }
        Range(MapPort, 1024, 65500, "Map port");
        Range(AircraftSeconds, 1, 3600, "Save planes every");
        Range(StatsSeconds, 1, 3600, "Save statistics every");
        Range(ImportSeconds, 1, 3600, "Move into the database every");
        if (DiagnosticsSeconds != 0) Range(DiagnosticsSeconds, 60, 86400, "Save the FlightFeeder's log every (or 0 for never)");

        var good = this with { ReceiverUrl = FullAddress(ReceiverUrl), DataFolder = DataFolder.Trim() };
        if (good.DataFolder.Length == 0) throw new ArgumentException("Choose a data folder.");
        try { Directory.CreateDirectory(good.DataPath(path)); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            throw new ArgumentException("The data folder can't be used: " + e.Message);
        }
        return good;
    }

    /// <summary>The full path of the data folder, which may be given relative to config.json.</summary>
    public string DataPath(string configPath) => Path.GetFullPath(Path.Combine(Path.GetDirectoryName(configPath)!, DataFolder));

    /// <summary>Turns what a person types, such as an IP address alone, into the address of the receiver's data.</summary>
    public static string FullAddress(string typed)
    {
        const string help = "Enter your receiver's address, such as its IP address.";
        var text = typed.Trim();
        if (text.Length == 0 || text.Contains("RECEIVER-IP", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException(help);
        if (!text.Contains("://", StringComparison.Ordinal)) text = "http://" + text;
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https") || uri.Host.Length == 0)
            throw new ArgumentException("This address can't be used. " + help);
        if (uri.UserInfo.Length > 0) throw new ArgumentException("Leave the user name and password out of the address.");
        var folder = uri.AbsolutePath;
        if (folder.EndsWith(".json", StringComparison.OrdinalIgnoreCase) || folder.EndsWith(".html", StringComparison.OrdinalIgnoreCase))
            folder = folder[..folder.LastIndexOf('/')];
        folder = folder.TrimEnd('/');
        if (folder.Length == 0 || folder.Equals("/skyaware", StringComparison.OrdinalIgnoreCase)) folder = "/skyaware/data";
        return $"{uri.Scheme}://{uri.Authority}{folder}";
    }

    /// <summary>Asks the receiver for its planes, and says in words how that went.</summary>
    public static async Task<(bool Good, string Text)> TryReceiverAsync(string typed)
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(8), MaxResponseContentBufferSize = 20_000_000 };
            using var answer = JsonDocument.Parse(await http.GetByteArrayAsync(FullAddress(typed) + "/aircraft.json"));
            if (answer.RootElement.ValueKind == JsonValueKind.Object && answer.RootElement.TryGetProperty("aircraft", out var planes) && planes.ValueKind == JsonValueKind.Array)
            {
                var count = planes.GetArrayLength();
                return (true, $"Connected. The receiver hears {count} {(count == 1 ? "plane" : "planes")} right now.");
            }
            return (false, "Something answered at this address, but it doesn't look like a receiver.");
        }
        catch (ArgumentException e) { return (false, e.Message); }
        catch (JsonException) { return (false, "Something answered at this address, but it doesn't look like a receiver."); }
        catch (HttpRequestException e) when (e.StatusCode is { } code) { return (false, $"Something answered at this address, but it has no plane data (error {(int)code})."); }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
        {
            return (false, "Nothing answered at this address. Check it, and that the receiver is on and on the same network.");
        }
    }
}
