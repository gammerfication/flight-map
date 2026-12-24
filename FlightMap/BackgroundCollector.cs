using System.Diagnostics;
using System.IO;

namespace FlightMap;

/// <summary>Turns the collector's automatic start on and off, with the same script people can run by hand.</summary>
public static class BackgroundCollector
{
    public enum State { Off, Here, Elsewhere }

    private static readonly string? Script = Find();

    /// <summary>False if the app was copied without its collector.</summary>
    public static bool Available => Script is not null;

    private static string? Find()
    {
        for (var folder = new DirectoryInfo(AppContext.BaseDirectory); folder is not null; folder = folder.Parent)
        {
            var script = Path.Combine(folder.FullName, "autostart.ps1");
            if (File.Exists(script) && File.Exists(Path.Combine(folder.FullName, "collector.py"))) return script;
        }
        return null;
    }

    public static async Task<State> StateAsync() => (await RunAsync("-Status")).Trim() switch
    {
        "here" => State.Here,
        "elsewhere" => State.Elsewhere,
        _ => State.Off,
    };

    public static Task TurnOnAsync(string configPath) => RunAsync("-Config", configPath);

    public static Task TurnOffAsync() => RunAsync("-Remove");

    private static async Task<string> RunAsync(params string[] arguments)
    {
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"))
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var argument in new[] { "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", Script! }.Concat(arguments))
            start.ArgumentList.Add(argument);
        using var process = Process.Start(start)!;
        var output = process.StandardOutput.ReadToEndAsync();
        var error = process.StandardError.ReadToEndAsync();
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        try { await process.WaitForExitAsync(limit.Token); }
        catch (OperationCanceledException)
        {
            process.Kill();
            throw new IOException("Windows took too long to answer.");
        }
        if (process.ExitCode == 0) return await output;
        // PowerShell adds where the error was. The first line says what it was.
        var first = (await error).Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).FirstOrDefault();
        throw new IOException(first ?? "Windows gave no reason.");
    }
}
