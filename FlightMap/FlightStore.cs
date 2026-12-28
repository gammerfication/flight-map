using System.IO;
using System.Text.Json;
using static System.FormattableString;

namespace FlightMap;

/// <summary>
/// Searches the collector's database (read-only), and keeps flights shared by
/// other people in a separate file, imports.duckdb.
/// </summary>
public sealed partial class FlightStore(string dataFolder)
{
    public const int MostResults = 500;
    public const int MostPoints = 400_000;
    private const string NewFlightAfter = "INTERVAL 30 MINUTE"; // a longer silence starts a new flight
    private const int NewFlightSeconds = 30 * 60;

    private readonly DuckDbTool _own = new(Path.Combine(dataFolder, "flights.duckdb"));
    private readonly DuckDbTool _imports = new(Path.Combine(dataFolder, "imports.duckdb"));

    public static string Time(long seconds) => seconds is >= 0 and <= 9_999_999_999
        ? $"make_timestamp({seconds}000000)" : throw new ArgumentException("Check the dates.");

    private (DuckDbTool Database, string Rows) Source(int? importId)
    {
        const string columns = "SELECT ts_utc, hex, flight, lat, lon, on_ground, alt_baro_ft, alt_geom_ft, ground_speed_kt, "
            + "track_deg, vertical_rate_fpm, squawk, category, seen_pos_s, rssi FROM aircraft";
        if (importId is null)
            return _own.Exists ? (_own, columns)
                : throw new HistoryException("No saved data yet. To begin, choose File, Settings, and tick Save flights in the background.");
        return _imports.Exists ? (_imports, $"{columns} WHERE import_id = {importId}")
            : throw new HistoryException("That shared file is no longer here.");
    }

    // ---- replay ----

    /// <summary>First and last saved times, and the nearest data outside from..to, as JSON.</summary>
    public Task<string> RangeAsync(int? importId, long from, long to)
    {
        var (database, rows) = Source(importId);
        return database.QueryAsync("-json", $"""
            SELECT epoch(min(ts_utc)) AS first, epoch(max(ts_utc)) AS last,
              epoch(max(ts_utc) FILTER (ts_utc < {Time(from)})) AS prev,
              epoch(min(ts_utc) FILTER (ts_utc >= {Time(to)})) AS next
            FROM ({rows});
            """);
    }

    /// <summary>The last row for each plane in each step of time, as CSV.</summary>
    public Task<string> WindowAsync(int? importId, long from, long to, long step)
    {
        var (database, rows) = Source(importId);
        return database.QueryAsync("-csv", $"""
            SELECT CAST(floor((epoch(ts_utc) - {from}) / {step}) AS INTEGER) AS slot,
              round(epoch(ts_utc), 1) AS ts, hex,
              nullif(regexp_replace(flight, '[^A-Za-z0-9 ]', '', 'g'), '') AS flight,
              round(lat, 5) AS lat, round(lon, 5) AS lon, CAST(on_ground AS INTEGER) AS ground,
              coalesce(alt_baro_ft, alt_geom_ft) AS alt, ground_speed_kt AS gs, track_deg AS track,
              vertical_rate_fpm AS rate, squawk, rssi, seen_pos_s AS seen_pos
            FROM ({rows})
            WHERE ts_utc >= {Time(from)} AND ts_utc < {Time(to)}
            QUALIFY row_number() OVER (PARTITION BY hex, slot ORDER BY ts_utc DESC) = 1
            ORDER BY slot;
            """);
    }

    // ---- search ----

    private static string Measured(string rows, FlightFilter filter) =>
        $"SELECT *, CASE WHEN on_ground THEN 0 ELSE coalesce(alt_baro_ft, alt_geom_ft) END AS alt, {filter.DistanceSql} AS dist FROM ({rows})";

    /// <summary>Flights with at least one matching moment, as JSON.</summary>
    public Task<string> SearchAsync(SearchRequest request)
    {
        var (database, rows) = Source(request.Filter.ImportId);
        var order = request.Order switch
        {
            "oldest" => "\"from\"",
            "closest" => "near NULLS LAST, \"from\"",
            "lowest" => "low NULLS LAST, \"from\"",
            "highest" => "high DESC NULLS LAST, \"from\"",
            _ => "\"from\" DESC",
        };
        // Summing up each minute first keeps long searches fast.
        return database.QueryAsync("-json", $"""
            WITH minutes AS (
              SELECT hex, date_trunc('minute', ts_utc) AS minute, min(ts_utc) AS a, max(ts_utc) AS b,
                max(flight) AS flight, max(squawk) AS squawk, max(category) AS category,
                min(alt) AS low, max(alt) AS high, min(dist) AS near, count(lat) AS positions
              FROM ({Measured(rows, request.Filter)})
              WHERE {request.Filter.WhereSql()}
              GROUP BY hex, minute),
            marked AS (
              SELECT *, CAST(a - lag(b) OVER (PARTITION BY hex ORDER BY minute) > {NewFlightAfter} AS INTEGER) AS fresh FROM minutes),
            numbered AS (
              SELECT *, sum(coalesce(fresh, 0)) OVER (PARTITION BY hex ORDER BY minute) AS number FROM marked)
            SELECT hex, max(regexp_replace(flight, '[^A-Za-z0-9 ]', '', 'g')) AS flight, max(squawk) AS squawk, max(category) AS category,
              epoch(min(a)) AS "from", epoch(max(b)) AS "to", min(low) AS low, max(high) AS high,
              round(min(near), 2) AS near, CAST(sum(positions) AS BIGINT) AS positions, count(*) OVER () AS total
            FROM numbered GROUP BY hex, number
            ORDER BY {order}, hex LIMIT {MostResults};
            """);
    }

    /// <summary>Points for the chosen flights, as CSV. "pick" is the place in the request's list.</summary>
    public async Task<string> TracksAsync(TracksRequest request)
    {
        if (request.Flights is not { Length: > 0 and <= MostResults }) throw new ArgumentException("Choose some flights.");
        if (request.Step is < 1 or > 3600) throw new ArgumentException("Check the step.");
        if (request.Flights.Any(flight => !FlightPick.HexCode().IsMatch(flight.Hex) || flight.To < flight.From))
            throw new ArgumentException("Check the flights.");
        var (database, rows) = Source(request.Filter.ImportId);
        var picks = string.Join(",\n", request.Flights.Select((flight, i) =>
            $"({i}, '{flight.Hex}', {Time(flight.From)}, {Time(flight.To)})"));
        var output = await database.QueryAsync("-csv", $"""
            WITH picks(pick, plane, a, b) AS (VALUES {picks}),
            near AS (
              SELECT * FROM ({Measured(rows, request.Filter)}) r JOIN picks ON r.hex = plane
                AND ts_utc >= a - INTERVAL 12 HOUR AND ts_utc <= b + INTERVAL 12 HOUR
              WHERE ts_utc >= (SELECT min(a) FROM picks) - INTERVAL 12 HOUR
                AND ts_utc <= (SELECT max(b) FROM picks) + INTERVAL 12 HOUR),
            marked AS (
              SELECT *, CAST(ts_utc - lag(ts_utc) OVER (PARTITION BY pick ORDER BY ts_utc) > {NewFlightAfter} AS INTEGER) AS fresh FROM near),
            numbered AS (
              SELECT *, sum(coalesce(fresh, 0)) OVER (PARTITION BY pick ORDER BY ts_utc) AS number FROM marked),
            whole AS (
              SELECT * FROM numbered
              QUALIFY max(CAST(ts_utc BETWEEN a AND b AS INTEGER)) OVER (PARTITION BY pick, number) = 1)
            SELECT pick, round(epoch(ts_utc), 1) AS ts, round(lat, 5) AS lat, round(lon, 5) AS lon,
              CAST(on_ground AS INTEGER) AS ground, coalesce(alt_baro_ft, alt_geom_ft) AS alt, ground_speed_kt AS gs,
              track_deg AS track, vertical_rate_fpm AS rate, squawk, round(coalesce(seen_pos_s, 0), 1) AS seen_pos, round(dist, 2) AS dist
            FROM whole
            WHERE {(request.MatchingOnly ? request.Filter.WhereSql() + " AND ts_utc BETWEEN a AND b" : "true")}
              {(request.PositionsOnly ? "AND lat IS NOT NULL" : "")}
            -- Two results can be parts of the same flight; keep it once.
            QUALIFY pick = min(pick) OVER (PARTITION BY hex, ts_utc)
              AND row_number() OVER (PARTITION BY pick, floor(epoch(ts_utc) / {request.Step}) ORDER BY ts_utc DESC) = 1
            ORDER BY pick, ts_utc LIMIT {MostPoints + 1};
            """);
        if (output.AsSpan().Count('\n') > MostPoints + 1)
            throw new HistoryException("That is too much data at once. Tick fewer flights.");
        return output;
    }

    // ---- airlines ----

    /// <summary>The airlines in the saved flights, by the letters that start their callsigns, as JSON.</summary>
    public async Task<string> AirlinesAsync(int? importId)
    {
        var (database, rows) = Source(importId);
        var list = await database.QueryAsync("-json", $"""
            SELECT upper(left(ltrim(flight), 3)) AS code, count(DISTINCT hex) AS planes
            FROM (SELECT DISTINCT hex, flight FROM ({rows}) WHERE flight IS NOT NULL)
            WHERE regexp_matches(flight, '^\s*[A-Za-z][A-Za-z][A-Za-z][0-9]') GROUP BY code ORDER BY code;
            """);
        return string.IsNullOrWhiteSpace(list) ? "[]" : list;
    }

    // ---- summary ----

    /// <summary>Totals for everything saved, as JSON. A flight ends after the same silence as in a search.</summary>
    public async Task<string> SummaryAsync(SummaryRequest request)
    {
        var (database, rows) = Source(request.ImportId);
        var zone = new FlightFilter { TimeZone = request.TimeZone };
        var size = request.ImportId is null ? Invariant($"{database.Bytes}") : "NULL"; // shared files are all kept in one database
        return await database.QueryAsync("-json", $$"""
            WITH minutes AS (
              SELECT hex, date_trunc('minute', ts_utc) AS minute, min(ts_utc) AS a, max(ts_utc) AS b, max(flight) AS flight, count(lat) AS positions
              FROM ({{rows}}) GROUP BY hex, minute),
            marked AS (
              SELECT *, CAST(a - lag(b) OVER (PARTITION BY hex ORDER BY minute) > {{NewFlightAfter}} AS INTEGER) AS fresh FROM minutes),
            numbered AS (
              SELECT *, sum(coalesce(fresh, 0)) OVER (PARTITION BY hex ORDER BY minute) AS number FROM marked),
            flights AS (SELECT hex, max(flight) AS flight FROM numbered GROUP BY hex, number),
            days AS (
              SELECT CAST({{zone.LocalSql("q")}} AS DATE) AS day, count(DISTINCT hex) AS planes
              FROM (SELECT DISTINCT time_bucket(INTERVAL 15 MINUTE, minute) AS q, hex FROM minutes) GROUP BY day),
            airlines AS (
              SELECT upper(left(ltrim(flight), 3)) AS code, count(*) AS n FROM flights
              WHERE regexp_matches(flight, '^\s*[A-Za-z][A-Za-z][A-Za-z][0-9]') GROUP BY code ORDER BY n DESC, code LIMIT 3)
            SELECT epoch(min(a)) AS first, epoch(max(b)) AS last, count(DISTINCT hex) AS planes, (SELECT count(*) FROM flights) AS flights,
              CAST(sum(positions) AS BIGINT) AS positions, count(DISTINCT minute) AS covered, (SELECT count(*) FROM days) AS days,
              (SELECT to_json({day: strftime(day, '%Y-%m-%d'), planes: planes}) FROM days ORDER BY planes DESC, day DESC LIMIT 1) AS busiest,
              (SELECT to_json(list({code: code, flights: n} ORDER BY n DESC, code)) FROM airlines) AS airlines, {{size}} AS bytes
            FROM minutes;
            """);
    }

    // ---- heat maps ----

    /// <summary>
    /// "cells" counts flights in each map square, counting a plane once per square per day.
    /// "hours" is the average number of planes for each hour of the week, over the hours that were recorded.
    /// </summary>
    public async Task<string> HeatAsync(HeatRequest request)
    {
        var filter = request.Filter;
        if (request.Size is not (>= 0.005 and <= 1)) throw new ArgumentException("Check the detail.");
        var (database, rows) = Source(filter.ImportId);
        // Degrees of longitude shrink toward the poles, so widen them to keep the squares square.
        var width = Math.Round(request.Size / Math.Max(0.1, Math.Cos((filter.Lat ?? 40) * Math.PI / 180)), 6);
        var cells = await database.QueryAsync("-json", Invariant($"""
            WITH visits AS (
              SELECT DISTINCT CAST(floor(lat / {request.Size}) AS INTEGER) AS y, CAST(floor(lon / {width}) AS INTEGER) AS x,
                hex, date_trunc('hour', ts_utc) AS h
              FROM ({Measured(rows, filter)})
              WHERE {filter.WhereSql()} AND lat IS NOT NULL AND lon IS NOT NULL)
            SELECT y, x, count(DISTINCT (hex, CAST({filter.LocalSql("h")} AS DATE))) AS n
            FROM visits GROUP BY y, x ORDER BY n DESC, y, x LIMIT 60000;
            """));

        var period = new FlightFilter { From = filter.From, To = filter.To }.WhereSql();
        var hours = await database.QueryAsync("-json", $"""
            WITH matched AS (
              SELECT date_trunc('hour', {filter.LocalSql("q")}) AS h, count(DISTINCT hex) AS n
              FROM (SELECT DISTINCT time_bucket(INTERVAL 15 MINUTE, ts_utc) AS q, hex
                    FROM ({Measured(rows, filter)}) WHERE {filter.WhereSql()})
              GROUP BY h),
            recorded AS (
              SELECT DISTINCT date_trunc('hour', {filter.LocalSql("q")}) AS h
              FROM (SELECT DISTINCT time_bucket(INTERVAL 15 MINUTE, ts_utc) AS q FROM ({rows}) WHERE {period}))
            SELECT isodow(h) AS day, hour(h) AS hour, round(avg(coalesce(n, 0)), 1) AS planes, count(*) AS hours
            FROM recorded LEFT JOIN matched USING (h) GROUP BY ALL ORDER BY ALL;
            """);
        static string List(string json) => string.IsNullOrWhiteSpace(json) ? "[]" : json;
        return Invariant($"{{\"height\":{request.Size},\"width\":{width},\"cells\":{List(cells)},\"hours\":{List(hours)}}}");
    }

    // ---- saved searches and places ----

    private string SavedPath => Path.Combine(dataFolder, "saved.json");

    // Windows refuses to replace a file that is being read, so reading and saving take turns.
    private readonly SemaphoreSlim _savedTurn = new(1, 1);

    public async Task<string> ReadSavedAsync()
    {
        await _savedTurn.WaitAsync();
        try { return File.Exists(SavedPath) ? await File.ReadAllTextAsync(SavedPath) : "{}"; }
        finally { _savedTurn.Release(); }
    }

    public async Task WriteSavedAsync(byte[] body)
    {
        if (body.Length > 1024 * 1024) throw new ArgumentException("There are too many saved searches. Delete some first.");
        using (var document = JsonDocument.Parse(body))
        {
            if (document.RootElement.ValueKind != JsonValueKind.Object) throw new ArgumentException("Check the saved searches.");
        }
        await _savedTurn.WaitAsync();
        try
        {
            Directory.CreateDirectory(dataFolder);
            // Written beside the old file and then swapped in, so a crash cannot leave half a file.
            await File.WriteAllBytesAsync(SavedPath + ".new", body);
            File.Move(SavedPath + ".new", SavedPath, overwrite: true);
        }
        finally { _savedTurn.Release(); }
    }

    // ---- flights kept apart from the user's own ----

    public async Task<string> ListImportsAsync()
    {
        if (!_imports.Exists) return "[]";
        var list = await _imports.QueryAsync("-json", """
            SELECT id, title, note, epoch(imported_at) AS imported, flights, points, epoch(first_ts) AS "from", epoch(last_ts) AS "to"
            FROM imports ORDER BY id DESC;
            """);
        return string.IsNullOrWhiteSpace(list) ? "[]" : list;
    }

    private const string ImportsSchema = """
        CREATE TABLE IF NOT EXISTS imports (
          id INTEGER, title VARCHAR, note VARCHAR, sha256 VARCHAR, imported_at TIMESTAMP,
          flights INTEGER, points INTEGER, first_ts TIMESTAMP, last_ts TIMESTAMP);
        CREATE TABLE IF NOT EXISTS aircraft (
          import_id INTEGER, ts_utc TIMESTAMP, hex VARCHAR, flight VARCHAR, lat DOUBLE, lon DOUBLE,
          on_ground BOOLEAN, alt_baro_ft INTEGER, alt_geom_ft INTEGER, ground_speed_kt DOUBLE, track_deg DOUBLE,
          vertical_rate_fpm INTEGER, squawk VARCHAR, category VARCHAR, seen_pos_s DOUBLE, rssi DOUBLE);
        """;

    /// <summary>The same file imported earlier, as JSON, or null if it is new.</summary>
    private async Task<string?> FindRepeatAsync(string hash)
    {
        if (!_imports.Exists) return null;
        var same = await _imports.QueryAsync("-json", $"SELECT id, true AS existing FROM imports WHERE sha256 = '{hash}' LIMIT 1;");
        return same.Contains("\"id\"", StringComparison.Ordinal) ? same : null;
    }

    // Text from a share file reaches DuckDB as data in a file, never as SQL.
    private async Task<string> WritePointsAsync(ShareFile share)
    {
        var path = Path.Combine(dataFolder, $"import-{Guid.NewGuid():N}-points.json");
        await using var writer = new StreamWriter(path);
        foreach (var point in share.Points)
            await writer.WriteLineAsync(JsonSerializer.Serialize(point));
        return path;
    }

    private static string ReadPoints(string path) => $$"""
        read_json({{Quote(path)}}, format='newline_delimited', columns={T: 'DOUBLE', Hex: 'VARCHAR', Flight: 'VARCHAR',
          Lat: 'DOUBLE', Lon: 'DOUBLE', Ground: 'BOOLEAN', Alt: 'INTEGER', Speed: 'DOUBLE', Track: 'DOUBLE', Rate: 'INTEGER',
          Squawk: 'VARCHAR', Category: 'VARCHAR'})
        """;

    private async Task<string> KeepShareApartAsync(ShareFile share, string hash)
    {
        if (await FindRepeatAsync(hash) is { } already) return already;
        var about = Path.Combine(dataFolder, $"import-{Guid.NewGuid():N}-about.json");
        var points = await WritePointsAsync(share);
        try
        {
            await File.WriteAllTextAsync(about, JsonSerializer.Serialize(new { title = share.Title, note = share.Note }));
            return await _imports.QueryAsync("-json", $$"""
                {{ImportsSchema}}
                BEGIN;
                SET VARIABLE id = (SELECT coalesce(max(id), 0) + 1 FROM imports);
                INSERT INTO aircraft
                SELECT getvariable('id'), make_timestamp(CAST(round(T * 1000000) AS BIGINT)),
                  Hex, Flight, Lat, Lon, Ground, Alt, NULL, Speed, Track, Rate, Squawk, Category, 0, NULL
                FROM {{ReadPoints(points)}};
                INSERT INTO imports
                SELECT getvariable('id'), title, note, '{{hash}}', now() AT TIME ZONE 'UTC', {{share.Flights}}, {{share.Points.Count}},
                  (SELECT min(ts_utc) FROM aircraft WHERE import_id = getvariable('id')),
                  (SELECT max(ts_utc) FROM aircraft WHERE import_id = getvariable('id'))
                FROM read_json({{Quote(about)}}, columns={title: 'VARCHAR', note: 'VARCHAR'});
                COMMIT;
                SELECT getvariable('id') AS id;
                """, write: true);
        }
        finally
        {
            File.Delete(about);
            File.Delete(points);
        }
    }

    public async Task DeleteImportAsync(int id)
    {
        if (!_imports.Exists) return;
        await _imports.QueryAsync("-json",
            $"BEGIN; DELETE FROM aircraft WHERE import_id = {id}; DELETE FROM imports WHERE id = {id}; COMMIT;", write: true);
    }

    private static string Quote(string path) => "'" + path.Replace('\\', '/').Replace("'", "''") + "'";
}
