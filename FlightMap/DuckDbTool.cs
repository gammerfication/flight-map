using System.Diagnostics;
using System.IO;

namespace FlightMap;

/// <summary>A problem the user can act on. The message is shown on the map page.</summary>
public sealed class HistoryException(string message) : Exception(message);

/// <summary>
/// Runs SQL on one database file with the duckdb command-line tool.
/// The file is only open while a request runs, so the collector can import in between.
/// </summary>
public sealed class DuckDbTool(string databasePath)
{
    public const string Failed = "Could not use the saved data: ";
    private readonly SemaphoreSlim _oneAtATime = new(1, 1);

    public string DatabasePath => databasePath;
    public bool Exists => File.Exists(databasePath);
    public long Bytes => new FileInfo(databasePath).Length;

    /// <param name="format">"-json" or "-csv"</param>
    public async Task<string> QueryAsync(string format, string sql, bool write = false, TimeSpan? limit = null)
    {
        var duckdb = FindDuckDb()
            ?? throw new HistoryException("DuckDB was not found. Install it, then restart this app.");
        await _oneAtATime.WaitAsync();
        try
        {
            for (var attempt = 1; ; attempt++)
            {
                var (ok, output, error) = await RunAsync(duckdb, format, sql, write, limit ?? TimeSpan.FromSeconds(120));
                if (ok) return output;
                // The collector holds the file briefly during an import, so try again.
                if (!error.Contains("being used by another process", StringComparison.OrdinalIgnoreCase))
                    throw new HistoryException(Failed + error.Trim());
                if (attempt == 10)
                    throw new HistoryException("The database is open in another program. Close it and try again.");
                await Task.Delay(400);
            }
        }
        finally
        {
            _oneAtATime.Release();
        }
    }

    private async Task<(bool Ok, string Output, string Error)> RunAsync(string duckdb, string format, string sql, bool write, TimeSpan longest)
    {
        var start = new ProcessStartInfo(duckdb)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = new System.Text.UTF8Encoding(false),
            StandardOutputEncoding = System.Text.Encoding.UTF8,
        };
        if (!write) start.ArgumentList.Add("-readonly");
        foreach (var argument in new[] { "-bail", format, "-nullvalue", "", databasePath })
            start.ArgumentList.Add(argument);
        start.Environment.Remove("AI_AGENT"); // it would change DuckDB's output format

        using var process = Process.Start(start)!;
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        try
        {
            // Sent as input because long flight lists exceed the command-line limit.
            await process.StandardInput.WriteAsync(sql);
            process.StandardInput.Close();
        }
        catch (IOException)
        {
            // DuckDB stopped early, for example on a locked file. The error text says why.
        }
        using var limit = new CancellationTokenSource(longest);
        try
        {
            await process.WaitForExitAsync(limit.Token);
        }
        catch (OperationCanceledException)
        {
            process.Kill();
            throw new HistoryException("This took too long. Try fewer days or more filters.");
        }
        var problems = await error;
        return (process.ExitCode == 0 && problems.Length == 0, await output, problems);
    }

    private static string? FindDuckDb()
    {
        // The downloaded app brings its own.
        var own = Path.Combine(AppContext.BaseDirectory, "duckdb.exe");
        if (File.Exists(own)) return own;

        var onPath = (Environment.GetEnvironmentVariable("PATH") ?? "")
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Select(folder => Path.Combine(folder.Trim('"'), "duckdb.exe"))
            .FirstOrDefault(File.Exists);
        if (onPath is not null) return onPath;

        // Just after installing with winget, PATH may not include it yet.
        var packages = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Microsoft", "WinGet", "Packages");
        return Directory.Exists(packages)
            ? Directory.EnumerateDirectories(packages, "DuckDB.cli_*")
                .Select(folder => Path.Combine(folder, "duckdb.exe")).FirstOrDefault(File.Exists)
            : null;
    }
}
