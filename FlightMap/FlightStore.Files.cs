using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;

namespace FlightMap;

/// <param name="Share">True for a share file, which has positions only. False for a full history file.</param>
public sealed record ExportRequest(FlightPart? Part, bool Share, string? Title, string? Note);

/// <param name="Token">Names the file chosen last. The page never sees or sends a path.</param>
/// <param name="Mine">True to add to the user's own history, false to keep it apart.</param>
public sealed record ImportRequest(string Token, bool Mine, FlightPart? Part);

/// <summary>
/// History files: DuckDB files with the collector's tables, for moving or keeping a history.
/// Both those and share files can go into the user's history or be kept apart.
/// </summary>
public sealed partial class FlightStore
{
    private static readonly TimeSpan LongJob = TimeSpan.FromHours(3);

    private const string AircraftColumns = "ts_utc, hex, flight, lat, lon, on_ground, alt_baro_ft, alt_geom_ft, ground_speed_kt, "
        + "track_deg, vertical_rate_fpm, squawk, emergency, category, seen_s, seen_pos_s, messages, rssi";
    private const string StatsColumns = "ts_utc, messages, tracks, signal_db, noise_db, peak_signal_db, strong_signals, gain_db, "
        + "positions, samples_dropped, raw";

    // The same plane in the same tenth of a second is the same row.
    private const string Tenth = "(epoch_us(ts_utc) + 50000) // 100000";

    private const string RowIsValid = """
        coalesce(regexp_full_match(hex, '~?[0-9a-f]{6}') AND ts_utc >= TIMESTAMP '2000-01-01' AND ts_utc < {latest}
          AND coalesce(lat BETWEEN -90 AND 90, true) AND coalesce(lon BETWEEN -180 AND 180, true)
          AND coalesce(length(flight) <= 8, true) AND coalesce(regexp_full_match(squawk, '[0-9]{4}'), true)
          AND coalesce(length(category) <= 2, true) AND coalesce(length(emergency) <= 20, true), false)
        """;

    private (string Token, string Path)? _opened;

    /// <summary>The collector's tables. Both programs use the same schema.sql.</summary>
    private static readonly string Schema = ReadSchema();

    private static string ReadSchema()
    {
        using var reader = new StreamReader(typeof(FlightStore).Assembly.GetManifestResourceStream("schema.sql")!);
        return reader.ReadToEnd();
    }

    private const string LogColumns = "ts_utc, line, program, message";

    private static DuckDbTool Scratch() => new(":memory:");
    // Once a file from elsewhere is attached, nothing in it may reach other files or the internet.
    private static string Attach(string path) => $"ATTACH {Quote(path)} AS src (READ_ONLY); SET enable_external_access = false;";

    private bool IsInUse(string path) => new[] { _own.DatabasePath, _imports.DatabasePath }
        .Any(used => string.Equals(Path.GetFullPath(used), Path.GetFullPath(path), StringComparison.OrdinalIgnoreCase));

    // ---- export ----

    private const string NothingChosen = "No saved flights match that range and those planes.";

    public Task<string> ExportAsync(ExportRequest request, string path) =>
        request.Share ? ExportShareAsync(request, path) : ExportHistoryAsync(request.Part ?? FlightPart.Everything, path);

    /// <summary>Copies the user's history, or part of it, to a new file.</summary>
    private async Task<string> ExportHistoryAsync(FlightPart part, string path)
    {
        _ = Source(null); // says so if there is no history yet
        if (IsInUse(path)) throw new ArgumentException("Flight Map is using that file. Choose another name.");
        var chosen = part.Sql;
        // Written under another name first, so a failed export never replaces a good file.
        var draft = path + ".part";
        // An older history can lack some tables. A few chosen planes come without the receiver's own details.
        var tables = part.Hexes is null ? await TablesAsync(_own.DatabasePath) : [];
        try
        {
            File.Delete(draft);
            var made = await new DuckDbTool(draft).QueryAsync("-json", $"""
                ATTACH {Quote(_own.DatabasePath)} AS own (READ_ONLY);
                {Schema}
                BEGIN;
                INSERT INTO aircraft SELECT {AircraftColumns} FROM own.aircraft WHERE {chosen};
                {(tables.Contains("stats") ? $"INSERT INTO stats SELECT {StatsColumns} FROM own.stats WHERE {part.TimeSql};" : "")}
                {(tables.Contains("diagnostics") ? $"INSERT INTO diagnostics SELECT {LogColumns} FROM own.diagnostics WHERE {part.TimeSql};" : "")}
                {(tables.Contains("receiver") ? "INSERT INTO receiver SELECT ts_utc, version, lat, lon FROM own.receiver;" : "")}
                COMMIT;
                SELECT count(*) AS rows, epoch(min(ts_utc)) AS "from", epoch(max(ts_utc)) AS "to" FROM aircraft;
                """, write: true, limit: LongJob);
            using var result = JsonDocument.Parse(made);
            var row = result.RootElement[0];
            if (row.GetProperty("rows").GetInt64() == 0) throw new ArgumentException(NothingChosen);
            File.Move(draft, path, overwrite: true);
            return JsonSerializer.Serialize(new
            {
                name = Path.GetFileName(path),
                bytes = new FileInfo(path).Length,
                rows = row.GetProperty("rows").GetInt64(),
                from = row.GetProperty("from").GetDouble(),
                to = row.GetProperty("to").GetDouble(),
            });
        }
        finally
        {
            File.Delete(draft);
            File.Delete(draft + ".wal");
        }
    }

    /// <summary>Writes a share file: positions only, with nothing about the receiver.</summary>
    private async Task<string> ExportShareAsync(ExportRequest request, string path)
    {
        var (database, _) = Source(null);
        if (IsInUse(path)) throw new ArgumentException("Flight Map is using that file. Choose another name.");
        // Uses the time of each position, not of the snapshot, and leaves out repeats of the same position.
        var found = await database.QueryAsync("-json", $"""
            WITH positions AS (
              SELECT DISTINCT ON (hex, t) hex, round(epoch(ts_utc) - coalesce(seen_pos_s, 0), 1) AS t,
                nullif(regexp_replace(upper(flight), '[^A-Z0-9]', '', 'g'), '') AS flight,
                CASE WHEN regexp_full_match(category, '[A-D][0-7]') THEN category END AS category,
                round(lat, 5) AS lat, round(lon, 5) AS lon, coalesce(on_ground, false) AS ground,
                CASE WHEN NOT coalesce(on_ground, false) THEN coalesce(alt_baro_ft, alt_geom_ft) END AS alt,
                ground_speed_kt AS speed, track_deg AS track, vertical_rate_fpm AS rate,
                CASE WHEN regexp_full_match(squawk, '[0-7]{"{4}"}') THEN squawk END AS squawk
              FROM aircraft WHERE {(request.Part ?? FlightPart.Everything).Sql} AND lat IS NOT NULL AND lon IS NOT NULL
              ORDER BY hex, t, ts_utc)
            SELECT * FROM positions
            QUALIFY (lat, lon) IS DISTINCT FROM lag((lat, lon)) OVER (PARTITION BY hex ORDER BY t)
            ORDER BY hex, t LIMIT {MostPoints + 1};
            """, limit: LongJob);
        if (string.IsNullOrWhiteSpace(found)) throw new ArgumentException(NothingChosen);
        using var rows = JsonDocument.Parse(found);
        if (rows.RootElement.GetArrayLength() > MostPoints)
            throw new ArgumentException($"That is too much for a share file, which can hold {MostPoints:N0} positions. Choose fewer planes or a shorter time.");

        var flights = new List<List<JsonElement>>();
        foreach (var row in rows.RootElement.EnumerateArray())
        {
            var before = flights.LastOrDefault()?[^1];
            if (before is not { } last || last.GetProperty("hex").GetString() != row.GetProperty("hex").GetString()
                || row.GetProperty("t").GetDouble() - last.GetProperty("t").GetDouble() > NewFlightSeconds) flights.Add([]);
            flights[^1].Add(row);
        }
        static object? Latest(List<JsonElement> flight, string name) =>
            flight.Select(row => row.GetProperty(name).GetString()).LastOrDefault(value => !string.IsNullOrEmpty(value));
        var file = JsonSerializer.SerializeToUtf8Bytes(new
        {
            format = "flight-map-share", version = 1, title = request.Title?.Trim() ?? "", note = request.Note?.Trim() ?? "", created = DateTime.UtcNow,
            columns = new[] { "time", "lat", "lon", "altitude_ft", "on_ground", "ground_speed_kt", "heading_deg", "climb_ft_min", "squawk" },
            flights = flights.Select(flight => new
            {
                hex = flight[0].GetProperty("hex").GetString(), flight = Latest(flight, "flight"), category = Latest(flight, "category"),
                points = flight.Select(row => new[] { "t", "lat", "lon", "alt", "ground", "speed", "track", "rate", "squawk" }.Select(name => row.GetProperty(name))),
            }),
        });
        var share = ShareFile.Parse(file); // the same check it will get when someone opens it
        var draft = path + ".part";
        try
        {
            await File.WriteAllBytesAsync(draft, file);
            File.Move(draft, path, overwrite: true);
        }
        finally
        {
            File.Delete(draft);
        }
        return JsonSerializer.Serialize(new
        {
            name = Path.GetFileName(path), bytes = file.Length, rows = share.Points.Count, flights = share.Flights,
            planes = share.Points.Select(p => p.Hex).Distinct().Count(), from = share.Points.Min(p => p.T), to = share.Points.Max(p => p.T),
        });
    }

    // ---- choosing planes ----

    /// <summary>The planes in an opened file, or in the user's own history, as JSON.</summary>
    public async Task<string> PlanesAsync(PlanesRequest request)
    {
        var part = new FlightPart(request.Part?.From, request.Part?.To, null);
        string Query(string table) => $"""
            SELECT hex, array_to_string(list_slice(list_sort(list(DISTINCT name) FILTER (name <> '')), 1, 30), ' ') AS flights,
              max(category) AS category, epoch(min(a)) AS "from", epoch(max(b)) AS "to"
            FROM (SELECT hex, regexp_replace(flight, '[^A-Za-z0-9]', '', 'g') AS name, max(category) AS category, min(ts_utc) AS a, max(ts_utc) AS b
                  FROM {table} WHERE {part.Sql} GROUP BY hex, name)
            GROUP BY hex ORDER BY flights = '', flights, hex LIMIT 50000;
            """;
        string list;
        if (request.Token is null)
        {
            _ = Source(null);
            list = await _own.QueryAsync("-json", Query("aircraft"), limit: LongJob);
        }
        else
        {
            var path = OpenedPath(request.Token);
            if (IsDatabase(path)) list = await Scratch().QueryAsync("-json", $"{Attach(path)} {Query("src.main.aircraft")}", write: true, limit: LongJob);
            else
                return JsonSerializer.Serialize(ReadShare(path).Points.Where(part.Holds).GroupBy(p => p.Hex).Select(plane => new
                {
                    hex = plane.Key,
                    flights = string.Join(' ', plane.Select(p => p.Flight).Where(name => name is not null).Distinct().Order(StringComparer.Ordinal)),
                    category = plane.Max(p => p.Category), from = plane.Min(p => p.T), to = plane.Max(p => p.T),
                }).OrderBy(plane => plane.flights == "").ThenBy(plane => plane.flights, StringComparer.Ordinal).ThenBy(plane => plane.hex, StringComparer.Ordinal));
        }
        return string.IsNullOrWhiteSpace(list) ? "[]" : list;
    }

    private string OpenedPath(string token) =>
        _opened is { } opened && opened.Token == token ? opened.Path : throw new ArgumentException("Choose the file again.");

    // ---- looking inside a file before importing ----

    private static bool IsDatabase(string path)
    {
        using var file = File.OpenRead(path);
        var start = new byte[12];
        return file.ReadAtLeast(start, 12, throwOnEndOfStream: false) == 12 && start.AsSpan(8).SequenceEqual("DUCK"u8);
    }

    private static ShareFile ReadShare(string path) => new FileInfo(path).Length <= ShareFile.MostBytes
        ? ShareFile.Parse(File.ReadAllBytes(path)) : throw new ArgumentException("This file is too large. The limit for share files is 50 MB.");

    /// <summary>Checks a file and describes it. Nothing is imported yet.</summary>
    public async Task<string> OpenAsync(string path)
    {
        _opened = null;
        if (IsInUse(path)) throw new ArgumentException("Flight Map is already using that file.");
        object about;
        if (IsDatabase(path))
        {
            History history;
            try { history = await InspectAsync(path); }
            catch (HistoryException e) when (e.Message.StartsWith(DuckDbTool.Failed, StringComparison.Ordinal))
            {
                throw new ArgumentException("This file can't be read. It may be damaged, or made with a newer version of DuckDB.");
            }
            about = new { kind = "history", rows = history.Rows, planes = history.Planes, from = history.From, to = history.To, apart = await ApartAsync(path) };
        }
        else
        {
            var share = ReadShare(path);
            about = new { kind = "share", title = share.Title, note = share.Note, flights = share.Flights, rows = share.Points.Count, from = share.Points.Min(p => p.T), to = share.Points.Max(p => p.T) };
        }
        var token = Guid.NewGuid().ToString("N");
        _opened = (token, path);
        return JsonSerializer.Serialize(new { token, name = Path.GetFileName(path), about });
    }

    private sealed record History(long Rows, long Planes, double From, double To, HashSet<string> Tables);

    /// <summary>The tables in a file that match the schema. A view with the right name does not count.</summary>
    private static async Task<HashSet<string>> TablesAsync(string path)
    {
        var listed = await Scratch().QueryAsync("-json", $"""
            {Attach(path)}
            {Schema}
            WITH c AS (SELECT database_name AS db, table_name, column_name, data_type FROM duckdb_columns()
                       SEMI JOIN duckdb_tables() USING (database_name, schema_name, table_name) WHERE schema_name = 'main')
            SELECT table_name AS name FROM c a WHERE db = 'memory' GROUP BY table_name
            HAVING bool_and(EXISTS (SELECT 1 FROM c b WHERE b.db = 'src' AND b.table_name = a.table_name
              AND b.column_name = a.column_name AND b.data_type = a.data_type));
            """, write: true);
        using var names = JsonDocument.Parse(string.IsNullOrWhiteSpace(listed) ? "[]" : listed);
        return names.RootElement.EnumerateArray().Select(t => t.GetProperty("name").GetString()!).ToHashSet();
    }

    private static async Task<History> InspectAsync(string path)
    {
        var tables = await TablesAsync(path);
        if (!tables.Contains("aircraft")) throw new ArgumentException("This is not a Flight Map history file.");

        var valid = RowIsValid.Replace("{latest}", Time(DateTimeOffset.UtcNow.AddDays(1).ToUnixTimeSeconds()));
        using var summary = JsonDocument.Parse(await Scratch().QueryAsync("-json", $"""
            {Attach(path)}
            SELECT count(*) AS rows, count(DISTINCT hex) AS planes, epoch(min(ts_utc)) AS "from", epoch(max(ts_utc)) AS "to",
              count(*) FILTER (NOT {valid}) AS bad
            FROM src.main.aircraft;
            """, write: true, limit: LongJob));
        var row = summary.RootElement[0];
        var rows = row.GetProperty("rows").GetInt64();
        if (rows == 0) throw new ArgumentException("This file has no flights in it.");
        var bad = row.GetProperty("bad").GetInt64();
        if (bad > 0) throw new ArgumentException($"This file has {bad:N0} rows with values that can't be right, so it can't be imported.");
        return new History(rows, row.GetProperty("planes").GetInt64(), row.GetProperty("from").GetDouble(), row.GetProperty("to").GetDouble(), tables);
    }

    /// <summary>Nautical miles between the file's receiver and the user's, or null if either is unknown.</summary>
    private async Task<double?> ApartAsync(string path)
    {
        const string last = "receiver WHERE lat IS NOT NULL AND lon IS NOT NULL ORDER BY ts_utc DESC LIMIT 1;";
        static (double Lat, double Lon)? Place(string json)
        {
            if (string.IsNullOrWhiteSpace(json)) return null;
            using var document = JsonDocument.Parse(json);
            return document.RootElement.EnumerateArray().Select(r => ((double, double)?)(r.GetProperty("lat").GetDouble(), r.GetProperty("lon").GetDouble())).FirstOrDefault();
        }
        try
        {
            if (!_own.Exists) return null;
            if (Place(await _own.QueryAsync("-json", $"SELECT lat, lon FROM {last}")) is not { } mine) return null;
            if (Place(await Scratch().QueryAsync("-json", $"{Attach(path)} SELECT lat, lon FROM src.main.{last}", write: true)) is not { } theirs) return null;
            static double Rad(double degrees) => degrees * Math.PI / 180;
            var a = Math.Pow(Math.Sin(Rad(theirs.Lat - mine.Lat) / 2), 2)
                + Math.Cos(Rad(mine.Lat)) * Math.Cos(Rad(theirs.Lat)) * Math.Pow(Math.Sin(Rad(theirs.Lon - mine.Lon) / 2), 2);
            return Math.Round(2 * 3440.065 * Math.Asin(Math.Min(1, Math.Sqrt(a))), 1);
        }
        catch (HistoryException)
        {
            return null; // only used for a hint
        }
    }

    // ---- import ----

    public async Task<string> ImportAsync(ImportRequest request)
    {
        var path = OpenedPath(request.Token);
        var part = request.Part ?? FlightPart.Everything;
        _ = part.Sql; // refuses a bad choice before anything is touched
        Directory.CreateDirectory(dataFolder);
        var result = IsDatabase(path)
            ? request.Mine ? await MergeHistoryAsync(path, part) : await KeepHistoryApartAsync(path, part)
            : request.Mine ? await MergeShareAsync(Trim(ReadShare(path), part))
            : await KeepShareApartAsync(Trim(ReadShare(path), part), await HashAsync(path, part));
        _opened = null;
        return result;
    }

    private const string NothingInFile = "Nothing in this file matches that range and those planes.";

    private static ShareFile Trim(ShareFile share, FlightPart part)
    {
        if (part.IsEverything) return share;
        var points = share.Points.Where(part.Holds).ToList();
        if (points.Count == 0) throw new ArgumentException(NothingInFile);
        var flights = points.GroupBy(p => p.Hex).Sum(plane =>
        {
            var times = plane.Select(p => p.T).Order().ToList();
            return 1 + times.Zip(times.Skip(1)).Count(pair => pair.Second - pair.First > NewFlightSeconds);
        });
        return share with { Title = Partly(share.Title), Flights = flights, Points = points };
    }

    private static string Partly(string title) => title + " (part)";

    private static async Task<string> HashAsync(string path, FlightPart part)
    {
        await using var file = File.OpenRead(path);
        var hash = Convert.ToHexStringLower(await SHA256.HashDataAsync(file));
        return part.IsEverything ? hash : Convert.ToHexStringLower(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(hash + part.Key)));
    }

    private const string CountBefore = "SET VARIABLE had = (SELECT count(*) FROM aircraft);";
    private static string CountAdded(long rows) =>
        $"SELECT count(*) - getvariable('had') AS added, {rows} - (count(*) - getvariable('had')) AS skipped FROM aircraft;";

    /// <summary>Adds the rows the user does not have yet. All of it is added, or none.</summary>
    private async Task<string> MergeHistoryAsync(string path, FlightPart part)
    {
        var history = await InspectAsync(path);
        var tables = part.Hexes is null ? history.Tables : []; // a few planes come without the other receiver's details
        using var dates = JsonDocument.Parse(await Scratch().QueryAsync("-json",
            $"{Attach(path)} SELECT epoch(date_trunc('day', ts_utc)) AS day, count(*) AS rows FROM src.main.aircraft WHERE {part.Sql} GROUP BY day ORDER BY day;", write: true, limit: LongJob) is { } found
            && !string.IsNullOrWhiteSpace(found) ? found : "[]");
        var chosen = dates.RootElement.EnumerateArray().Sum(d => d.GetProperty("rows").GetInt64());
        if (chosen == 0) throw new ArgumentException(NothingInFile);
        // One day at a time, so a long history does not need much memory.
        var days = string.Concat(dates.RootElement.EnumerateArray().Select(d => (long)d.GetProperty("day").GetDouble()).Select(day => $"""

            INSERT INTO aircraft
            SELECT DISTINCT ON (hex, {Tenth}) {AircraftColumns} FROM src.main.aircraft s
            WHERE ts_utc >= {Time(day)} AND ts_utc < {Time(day + 86400)} AND {part.Sql} AND NOT EXISTS (
              SELECT 1 FROM (SELECT hex AS h, {Tenth} AS t FROM main.aircraft WHERE ts_utc >= {Time(day - 1)} AND ts_utc < {Time(day + 86401)})
              WHERE h = s.hex AND t = (epoch_us(s.ts_utc) + 50000) // 100000);
            """));
        return await _own.QueryAsync("-json", $"""
            {Attach(path)}
            {Schema}
            {CountBefore}
            BEGIN;
            {days}
            {(tables.Contains("stats") ? $"""
                INSERT INTO stats SELECT DISTINCT ON (ts_utc) {StatsColumns} FROM src.main.stats s
                WHERE {part.TimeSql} AND NOT EXISTS (SELECT 1 FROM main.stats m WHERE m.ts_utc = s.ts_utc);
                """ : "")}
            {(tables.Contains("diagnostics") ? $"""
                INSERT INTO diagnostics SELECT DISTINCT ON (ts_utc, program, message) {LogColumns} FROM src.main.diagnostics s
                WHERE {part.TimeSql} AND NOT EXISTS (SELECT 1 FROM main.diagnostics m WHERE m.ts_utc = s.ts_utc AND m.program = s.program AND m.message = s.message);
                """ : "")}
            {(tables.Contains("receiver") ? """
                INSERT INTO receiver SELECT DISTINCT ON (version, lat, lon) ts_utc, version, lat, lon FROM src.main.receiver s
                WHERE NOT EXISTS (SELECT 1 FROM main.receiver m WHERE m.version = s.version AND m.lat = s.lat AND m.lon = s.lon);
                """ : "")}
            COMMIT;
            {CountAdded(chosen)}
            """, write: true, limit: LongJob);
    }

    private async Task<string> KeepHistoryApartAsync(string path, FlightPart part)
    {
        await InspectAsync(path);
        var some = await Scratch().QueryAsync("-csv", $"{Attach(path)} SELECT count(*) AS n FROM (FROM src.main.aircraft WHERE {part.Sql} LIMIT 1);", write: true, limit: LongJob);
        if (some.TrimEnd().EndsWith('0')) throw new ArgumentException(NothingInFile);
        var hash = await HashAsync(path, part);
        if (await FindRepeatAsync(hash) is { } already) return already;
        var name = Path.GetFileName(path);
        foreach (var ending in new[] { ".duckdb", ".flights" })
            if (name.EndsWith(ending, StringComparison.OrdinalIgnoreCase)) name = name[..^ending.Length];
        if (!part.IsEverything) name = Partly(name);
        return await _imports.QueryAsync("-json", $"""
            {Attach(path)}
            {ImportsSchema}
            BEGIN;
            SET VARIABLE id = (SELECT coalesce(max(id), 0) + 1 FROM imports);
            INSERT INTO aircraft
            SELECT getvariable('id'), ts_utc, hex, flight, lat, lon, on_ground, alt_baro_ft, alt_geom_ft, ground_speed_kt, track_deg,
              vertical_rate_fpm, squawk, category, seen_pos_s, rssi
            FROM src.main.aircraft WHERE {part.Sql};
            INSERT INTO imports
            SELECT getvariable('id'), {QuoteText(name)}, '', '{hash}', {Time(DateTimeOffset.UtcNow.ToUnixTimeSeconds())},
              count(*) FILTER (gap IS NULL OR gap > {NewFlightAfter}), count(*), min(ts_utc), max(ts_utc)
            FROM (SELECT ts_utc, ts_utc - lag(ts_utc) OVER (PARTITION BY hex ORDER BY ts_utc) AS gap FROM src.main.aircraft WHERE {part.Sql});
            COMMIT;
            SELECT getvariable('id') AS id;
            """, write: true, limit: LongJob);
    }

    private async Task<string> MergeShareAsync(ShareFile share)
    {
        var points = await WritePointsAsync(share);
        // A share file gives the time of each position, while a snapshot can be a little later, so compare both.
        var (from, to) = ((long)share.Points.Min(p => p.T) - 1, (long)share.Points.Max(p => p.T) + 3600);
        try
        {
            return await _own.QueryAsync("-json", $"""
                {Schema}
                {CountBefore}
                BEGIN;
                CREATE TEMP TABLE incoming AS
                SELECT DISTINCT ON (Hex, t10) *, make_timestamp(CAST(round(T * 1000000) AS BIGINT)) AS ts FROM (
                  SELECT *, CAST(round(T * 10) AS BIGINT) AS t10 FROM {ReadPoints(points)});
                CREATE TEMP TABLE have AS
                SELECT DISTINCT hex, t + unnest([-1, 0, 1]) AS t10 FROM (
                  SELECT hex, unnest([{Tenth}, {Tenth} - CAST(round(coalesce(seen_pos_s, 0) * 10) AS BIGINT)]) AS t
                  FROM aircraft WHERE ts_utc >= {Time(Math.Max(0, from))} AND ts_utc <= {Time(to)});
                INSERT INTO aircraft ({AircraftColumns})
                SELECT ts, Hex, Flight, Lat, Lon, Ground, Alt, NULL, Speed, Track, Rate, Squawk, NULL, Category, NULL, 0, NULL, NULL
                FROM incoming i WHERE NOT EXISTS (SELECT 1 FROM have h WHERE h.hex = i.Hex AND h.t10 = i.t10);
                COMMIT;
                {CountAdded(share.Points.Count)}
                """, write: true);
        }
        finally
        {
            File.Delete(points);
        }
    }

    private static string QuoteText(string text) =>
        "'" + new string([.. text.Where(c => !char.IsControl(c) && char.GetUnicodeCategory(c) != UnicodeCategory.Format).Take(100)]).Replace("'", "''") + "'";
}
