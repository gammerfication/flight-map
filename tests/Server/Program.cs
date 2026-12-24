using System.Text.Json;
using FlightMap;

if (args[0] == "settings") // the same code as the Settings window, without the window
{
    try
    {
        Console.WriteLine(args[1] switch
        {
            "find" => FlightSettings.Locate(args[2], args[3]),
            "load" => JsonSerializer.Serialize(FlightSettings.Load(args[2])),
            "save" => JsonSerializer.Serialize(JsonSerializer.Deserialize<FlightSettings>(args[3])!.Save(args[2])),
            "address" => FlightSettings.FullAddress(args[2]),
            _ => (await FlightSettings.TryReceiverAsync(args[2])).ToString(),
        });
        return;
    }
    catch (Exception e) when (e is ArgumentException or InvalidDataException)
    {
        Console.WriteLine("Refused: " + e.Message);
        return;
    }
}

// Arguments: data folder, receiver address, web folder, port.
var data = args[0];

// Instead of a file window, use the path a test wrote to "<data folder>.next". Empty means Cancel.
Task<string?> Next()
{
    var file = data + ".next";
    var path = File.Exists(file) ? File.ReadAllText(file) : "";
    return Task.FromResult(path.Length == 0 ? null : path);
}

using var server = LocalServer.Start(args[2], args[1], int.Parse(args[3]), new FlightStore(data), new FilePicker(Next, _ => Next()));
Console.WriteLine(server.Address);
Console.In.ReadToEnd(); // runs until the test closes it, or ends
