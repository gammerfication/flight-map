using System.Text.Json;
using System.Text.RegularExpressions;

namespace FlightMap;

public sealed record SharedPoint(double T, string Hex, string? Flight, string? Category, double Lat, double Lon,
    bool Ground, int? Alt, double? Speed, double? Track, int? Rate, string? Squawk);

/// <summary>
/// Reads a share file (see "Share file format" in the README). These come from
/// strangers, so anything unexpected is refused rather than guessed at.
/// </summary>
public sealed partial record ShareFile(string Title, string Note, int Flights, List<SharedPoint> Points)
{
    public const int MostBytes = 50 * 1024 * 1024;

    [GeneratedRegex("^[A-Z0-9]{1,8}$")] private static partial Regex Callsign();
    [GeneratedRegex("^[0-7]{4}$")] private static partial Regex SquawkCode();
    [GeneratedRegex("^[A-D][0-7]$")] private static partial Regex CategoryCode();
    [GeneratedRegex(@"[\p{C}-[\n]]")] private static partial Regex HiddenCharacters();

    public static ShareFile Parse(byte[] file)
    {
        try
        {
            using var document = JsonDocument.Parse(file.AsMemory(file is [0xEF, 0xBB, 0xBF, ..] ? 3 : 0));
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || Text(root, "format") != "flight-map-share")
                throw new ArgumentException("This is not a Flight Map share file.");
            if (root.GetProperty("version").GetInt32() != 1)
                throw new ArgumentException("This file was made by a newer version. Update Flight Map to open it.");

            var points = new List<SharedPoint>();
            var flights = 0;
            foreach (var flight in root.GetProperty("flights").EnumerateArray())
            {
                flights++;
                var hex = Text(flight, "hex") ?? "";
                if (!FlightPick.HexCode().IsMatch(hex)) throw Bad("hex code");
                var name = Checked(Text(flight, "flight"), Callsign(), "flight name");
                var category = Checked(Text(flight, "category"), CategoryCode(), "category");
                foreach (var p in flight.GetProperty("points").EnumerateArray())
                {
                    if (points.Count == FlightStore.MostPoints) throw new ArgumentException("This file has too many points.");
                    if (p.GetArrayLength() != 9) throw Bad("point");
                    points.Add(new SharedPoint(
                        Number(p[0], 0, 9_999_999_999, "time") ?? throw Bad("time"), hex, name, category,
                        Number(p[1], -90, 90, "latitude") ?? throw Bad("latitude"),
                        Number(p[2], -180, 180, "longitude") ?? throw Bad("longitude"),
                        p[4].ValueKind == JsonValueKind.True,
                        (int?)Number(p[3], -2000, 150_000, "altitude"),
                        Number(p[5], 0, 5000, "speed"), Number(p[6], 0, 360, "heading"),
                        (int?)Number(p[7], -100_000, 100_000, "climb rate"),
                        Checked(p[8].GetString(), SquawkCode(), "squawk")));
                }
            }
            if (points.Count == 0) throw new ArgumentException("This file has no flights in it.");
            return new ShareFile(Clean(Text(root, "title"), 100) is { Length: > 0 } title ? title : "Untitled",
                Clean(Text(root, "note"), 1000), flights, points);
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException or KeyNotFoundException or FormatException)
        {
            throw new ArgumentException("This is not a valid Flight Map share file.");
        }
    }

    private static ArgumentException Bad(string what) => new($"This file has an invalid {what}, so nothing was imported.");

    private static string? Text(JsonElement parent, string name) =>
        parent.TryGetProperty(name, out var value) ? value.GetString() : null;

    private static string? Checked(string? value, Regex rule, string what) =>
        string.IsNullOrEmpty(value) ? null : rule.IsMatch(value) ? value : throw Bad(what);

    private static double? Number(JsonElement value, double low, double high, string what)
    {
        if (value.ValueKind == JsonValueKind.Null) return null;
        var number = value.GetDouble();
        return number >= low && number <= high ? number : throw Bad(what);
    }

    private static string Clean(string? text, int longest)
    {
        var clean = HiddenCharacters().Replace(text ?? "", "").Trim();
        return clean.Length <= longest ? clean : clean[..longest];
    }
}
