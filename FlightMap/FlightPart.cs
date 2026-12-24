namespace FlightMap;

/// <summary>Which part of a file or history to import or export. Anything left out is not limited.</summary>
/// <param name="From">Seconds since 1970, UTC.</param>
/// <param name="Hexes">Hex codes of the chosen planes, or null for every plane.</param>
public sealed record FlightPart(long? From, long? To, string[]? Hexes)
{
    public static readonly FlightPart Everything = new(null, null, null);

    public bool IsEverything => From is null && To is null && Hexes is null;

    /// <summary>The time limits alone, for tables that are not about planes.</summary>
    public string TimeSql => (From is { } from ? $"ts_utc >= {FlightStore.Time(from)}" : "true")
        + (To is { } to ? $" AND ts_utc < {FlightStore.Time(to)}" : "");

    public string Sql => Hexes is null ? TimeSql : $"{TimeSql} AND hex IN ({string.Join(", ", Checked().Select(hex => $"'{hex}'"))})";

    public bool Holds(SharedPoint point) => (From is null || point.T >= From) && (To is null || point.T < To)
        && (Hexes is null || Checked().Contains(point.Hex));

    /// <summary>Identifies this choice, so different parts of one file can both be kept.</summary>
    public string Key => $"{From}|{To}|{(Hexes is null ? "*" : string.Join(",", Checked().Order(StringComparer.Ordinal)))}";

    private HashSet<string>? _checked;

    private HashSet<string> Checked()
    {
        if (_checked is not null) return _checked;
        if (Hexes is not { Length: > 0 and <= 50_000 }) throw new ArgumentException("Tick at least one plane.");
        if (Hexes.Any(hex => hex is null || !FlightPick.HexCode().IsMatch(hex))) throw new ArgumentException("Check the planes.");
        return _checked = [.. Hexes];
    }
}

/// <param name="Token">The opened file to look in, or null for the user's own history.</param>
public sealed record PlanesRequest(string? Token, FlightPart? Part);
