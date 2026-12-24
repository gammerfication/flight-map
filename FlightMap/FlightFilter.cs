using System.Text.RegularExpressions;
using static System.FormattableString;

namespace FlightMap;

/// <summary>
/// The search form, as sent by the map page. Anything left out is not filtered.
/// Every value is checked here before it becomes part of any SQL.
/// </summary>
public sealed partial record FlightFilter
{
    public int? ImportId { get; init; }          // null means the user's own flights
    public long? From { get; init; }             // seconds since 1970, UTC
    public long? To { get; init; }
    public int? TimeFrom { get; init; }          // minutes after local midnight
    public int? TimeTo { get; init; }
    public int[]? Days { get; init; }            // 1 = Monday ... 7 = Sunday
    public string? TimeZone { get; init; }       // such as Europe/London
    public string? Text { get; init; }           // flights, hex codes or squawks, separated by commas
    public string? Airline { get; init; }        // letters that start its callsigns, such as ASA, or several: ASA,UAL
    public int? MinAlt { get; init; }            // feet
    public int? MaxAlt { get; init; }
    public string? Kind { get; init; }           // an emitter category such as A7, or "usmil"
    public double? Lat { get; init; }            // point that distances are measured from
    public double? Lon { get; init; }
    public double? MinNm { get; init; }
    public double? MaxNm { get; init; }

    [GeneratedRegex(@"^[A-Za-z0-9_+\-/]{1,64}$")] private static partial Regex ZoneName();
    [GeneratedRegex(@"^~?[A-Za-z0-9]{1,8}$")] private static partial Regex Term();
    [GeneratedRegex(@"^[A-D][0-7]$")] private static partial Regex Category();

    [GeneratedRegex(@"^[A-Z]{3}(,[A-Z]{3}){0,499}\z")] private static partial Regex AirlineCodes();

    /// <summary>Distance in nautical miles from the chosen point, or NULL without one.</summary>
    public string DistanceSql => Lat is null || Lon is null ? "CAST(NULL AS DOUBLE)" : Invariant(
        // The CASE matters: least() skips NULL, which would put planes with no position far away.
        $"CASE WHEN lat IS NOT NULL AND lon IS NOT NULL THEN 2 * 3440.07 * asin(least(1, sqrt(pow(sin(radians(lat - {Lat:F6}) / 2), 2) + cos(radians({Lat:F6})) * cos(radians(lat)) * pow(sin(radians(lon - {Lon:F6}) / 2), 2)))) END");

    /// <summary>Turns a UTC column into the user's local time.</summary>
    public string LocalSql(string column) => TimeZone is not null && ZoneName().IsMatch(TimeZone)
        ? $"({column} AT TIME ZONE 'UTC' AT TIME ZONE '{TimeZone}')" : throw new ArgumentException("Unknown time zone.");

    /// <summary>The conditions, for rows that have the columns "alt" and "dist" added.</summary>
    public string WhereSql()
    {
        var all = new List<string> { "true" };
        if (From is { } from) all.Add($"ts_utc >= {FlightStore.Time(from)}");
        if (To is { } to) all.Add($"ts_utc < {FlightStore.Time(to)}");

        if (TimeFrom is not null || TimeTo is not null || Days is { Length: > 0 })
        {
            var local = LocalSql("ts_utc");
            if (TimeFrom is not null || TimeTo is not null)
            {
                int start = TimeFrom ?? 0, end = TimeTo ?? 1440;
                if (start is < 0 or > 1440 || end is < 0 or > 1440) throw new ArgumentException("Check the times.");
                var minute = $"(hour({local}) * 60 + minute({local}))";
                // A window such as 22:00 to 02:00 runs past midnight.
                all.Add(start < end ? $"{minute} >= {start} AND {minute} < {end}" : $"({minute} >= {start} OR {minute} < {end})");
            }
            if (Days is { Length: > 0 })
            {
                if (Days.Any(day => day is < 1 or > 7)) throw new ArgumentException("Check the days.");
                all.Add($"isodow({local}) IN ({string.Join(", ", Days)})");
            }
        }

        var terms = (Text ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (terms.Length > 50 || terms.Any(term => !Term().IsMatch(term)))
            throw new ArgumentException("Search text can hold letters and numbers, separated by commas.");
        if (terms.Length > 0)
            all.Add("(" + string.Join(" OR ", terms.Select(term =>
                $"contains(upper(flight), '{term.ToUpperInvariant()}') OR hex = '{term.ToLowerInvariant()}' OR squawk = '{term}'")) + ")");

        if (!string.IsNullOrEmpty(Airline))
            // The digit keeps out registrations that only happen to start with the same letters.
            all.Add(AirlineCodes().IsMatch(Airline) ? $"regexp_matches(flight, '^\\s*({Airline.Replace(',', '|')})[0-9]', 'i')" : throw new ArgumentException("Unknown airline."));

        if (MinAlt is { } low) all.Add(Invariant($"alt >= {low}"));
        if (MaxAlt is { } high) all.Add(Invariant($"alt <= {high}"));

        if (Kind == "usmil") all.Add("hex BETWEEN 'adf7c8' AND 'afffff'"); // block assigned to the US military
        else if (!string.IsNullOrEmpty(Kind))
            all.Add(Category().IsMatch(Kind) ? $"category = '{Kind}'" : throw new ArgumentException("Unknown aircraft type."));

        if (MinNm is not null || MaxNm is not null)
        {
            if (Lat is not (>= -90 and <= 90) || Lon is not (>= -180 and <= 180))
                throw new ArgumentException("Choose a point to measure the distance from.");
            if (MinNm is { } near) all.Add(Invariant($"dist >= {near:F3}"));
            if (MaxNm is { } far)
            {
                // The latitude check is much cheaper than the exact distance, so it goes first.
                all.Add(Invariant($"lat BETWEEN {Lat - far / 59:F6} AND {Lat + far / 59:F6}"));
                all.Add(Invariant($"dist <= {far:F3}"));
            }
        }
        return string.Join("\n  AND ", all);
    }
}

/// <summary>One search result: a plane between two times.</summary>
public sealed partial record FlightPick(string Hex, long From, long To)
{
    [GeneratedRegex("^~?[0-9a-f]{6}$")] public static partial Regex HexCode();
}

public sealed record SearchRequest(FlightFilter Filter, string? Order);

public sealed record SummaryRequest(int? ImportId, string? TimeZone);

/// <param name="MatchingOnly">Return only the parts that match the filter, not whole flights.</param>
/// <param name="Step">Keep one point per this many seconds.</param>
public sealed record TracksRequest(FlightFilter Filter, FlightPick[] Flights, bool MatchingOnly, bool PositionsOnly, int Step);

/// <param name="Size">Height of a map square in degrees of latitude.</param>
public sealed record HeatRequest(FlightFilter Filter, double Size);

public sealed record DeleteRequest(int Id);
