using static System.FormattableString;

namespace FlightMap;

/// <param name="Days">1, 7, 30 or 365.</param>
/// <param name="Offset">Local time minus UTC, in seconds, so long periods split at local midnight.</param>
public sealed record HealthRequest(int Days, int Offset, double? Lat, double? Lon);

/// <summary>How the receiver has been doing, from the saved statistics, flights and log.</summary>
public sealed partial class FlightStore
{
    // Log lines that only say all is well. Anything else is listed for the user.
    private const string RoutineLog = @"msgs recv''d from |^mlat-client\(\d+\): (Receiver status: +connected|Server status: +synchronized with|Receiver: |Server: |Aircraft: |Results: )";

    public async Task<string> HealthAsync(HealthRequest request)
    {
        var size = request.Days switch { 1 => 900, 7 => 3600, 30 => 14400, 365 => 86400, _ => throw new ArgumentException("Check the period.") };
        if (Math.Abs(request.Offset) > 50400) throw new ArgumentException("Check the time zone.");
        _ = Source(null); // says so if there is nothing saved yet
        var tables = await TablesAsync(_own.DatabasePath); // an older history can lack some

        var end = (DateTimeOffset.UtcNow.ToUnixTimeSeconds() + request.Offset) / size * size - request.Offset + size;
        var start = end - request.Days * 86400L;
        var period = $"ts_utc >= {Time(start)} AND ts_utc < {Time(end)}";
        string Slot(string column) => $"CAST(floor((epoch({column}) - {start}) / {size}) AS INTEGER)";
        var place = new FlightFilter { Lat = request.Lat, Lon = request.Lon };
        // A year holds hundreds of millions of rows, and one minute in five shows the same trend.
        var sample = request.Days > 30 ? "AND minute(ts_utc) % 5 = 0" : "";

        var stats = !tables.Contains("stats") ? "[]" : await _own.QueryAsync("-json", $"""
            SELECT {Slot("ts_utc")} AS slot, round(avg(messages) / 60, 2) AS messages, round(avg(signal_db), 2) AS signal, round(avg(noise_db), 2) AS noise
            FROM stats WHERE {period} GROUP BY slot ORDER BY slot;
            """);
        // Working minute by minute keeps the numbers comparable however long each slot is.
        // The median ignores the odd false position far away, and old positions are left out
        // because a plane that has gone quiet would make the range look better than it is.
        var planes = await _own.QueryAsync("-json", Invariant($"""
            WITH minutes AS (
              SELECT date_trunc('minute', ts_utc) AS minute, count(DISTINCT hex) FILTER (coalesce(seen_s, 0) < 60) AS n,
                max({place.DistanceSql}) FILTER (coalesce(seen_pos_s, 0) < 15) AS far
              FROM aircraft WHERE {period} {sample} GROUP BY minute)
            SELECT {Slot("minute")} AS slot, round(avg(n), 1) AS planes, round(median(far), 1) AS far
            FROM minutes GROUP BY slot ORDER BY slot;
            """));
        string log = "[]", notes = "[]", last = "[]";
        if (tables.Contains("diagnostics"))
        {
            log = await _own.QueryAsync("-json", $"""
                SELECT slot, round(avg(reports), 1) AS reports, round(avg(mlat), 1) AS mlat FROM (
                  SELECT {Slot("ts_utc")} AS slot,
                    TRY_CAST(regexp_extract(message, '\((\d+) in last (\d+)m\)', 1) AS DOUBLE) / nullif(TRY_CAST(regexp_extract(message, '\((\d+) in last (\d+)m\)', 2) AS DOUBLE), 0) AS reports,
                    CASE WHEN contains(message, 'Server status:') AND contains(message, 'not synchronized') THEN 0
                      ELSE TRY_CAST(regexp_extract(message, 'synchronized with (\d+) nearby', 1) AS DOUBLE) END AS mlat
                  FROM diagnostics WHERE {period})
                WHERE reports IS NOT NULL OR mlat IS NOT NULL GROUP BY slot ORDER BY slot;
                """);
            notes = await _own.QueryAsync("-json", $"""
                SELECT epoch(ts_utc) AS t, message FROM diagnostics
                WHERE {period} AND NOT regexp_matches(message, '{RoutineLog}') ORDER BY ts_utc DESC, line DESC LIMIT 1000;
                """);
            last = await _own.QueryAsync("-json", """
                SELECT epoch(ts_utc) AS t, message FROM diagnostics WHERE contains(message, 'Server status:') ORDER BY ts_utc DESC LIMIT 1;
                """);
        }
        var newest = await _own.QueryAsync("-json", $"""
            SELECT (SELECT epoch(max(ts_utc)) FROM aircraft) AS aircraft,
              {(tables.Contains("diagnostics") ? "(SELECT epoch(max(ts_utc)) FROM diagnostics)" : "NULL")} AS log;
            """);
        static string List(string json) => string.IsNullOrWhiteSpace(json) ? "[]" : json;
        return $$"""
            {"start":{{start}},"end":{{end}},"size":{{size}},"stats":{{List(stats)}},"planes":{{List(planes)}},"log":{{List(log)}},"notes":{{List(notes)}},"mlat":{{List(last)}},"newest":{{List(newest)}}}
            """;
    }
}
