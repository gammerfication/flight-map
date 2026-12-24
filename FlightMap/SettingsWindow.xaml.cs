using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.Win32;

namespace FlightMap;

/// <summary>Shows and changes what is in config.json.</summary>
public partial class SettingsWindow : Window
{
    private readonly string _path;
    private BackgroundCollector.State? _background; // unknown until Windows has answered

    /// <summary>What was saved, or null if the window was cancelled.</summary>
    public FlightSettings? Saved { get; private set; }

    public SettingsWindow(string path, FlightSettings now, string? notice)
    {
        InitializeComponent();
        _path = path;
        Show(Notice, notice);
        Receiver.Text = now.HasReceiver ? now.ReceiverUrl : "";
        Data.Text = now.DataFolder;
        Port.Text = Words(now.MapPort);
        Aircraft.Text = Words(now.AircraftSeconds);
        Stats.Text = Words(now.StatsSeconds);
        Log.Text = Words(now.DiagnosticsSeconds);
        Import.Text = Words(now.ImportSeconds);
        Awake.IsChecked = now.KeepAwake;
        FileText.Text = (File.Exists(path) ? "These settings are kept in " : "Your settings will be saved in ") + path;
        Loaded += (_, _) => { Receiver.Focus(); ReadBackground(); };
    }

    private async void ReadBackground()
    {
        if (!BackgroundCollector.Available)
        {
            SaveFlightsHint.Text = "This copy of the app came without the collector, so it can't save flights.";
            return;
        }
        try
        {
            _background = await BackgroundCollector.StateAsync();
            SaveFlights.IsChecked = _background == BackgroundCollector.State.Here;
            SaveFlights.IsEnabled = true;
            if (_background == BackgroundCollector.State.Elsewhere)
                SaveFlightsHint.Text = "A copy of Flight Map in another folder is set to do this now. Tick this to let this copy do it instead.";
        }
        catch (Exception error) when (error is IOException or System.ComponentModel.Win32Exception)
        {
            SaveFlightsHint.Text = "Windows didn't say whether this is on: " + error.Message;
        }
    }

    private static string Words(double value) => value.ToString(CultureInfo.CurrentCulture);

    private static void Show(TextBlock block, string? text)
    {
        block.Text = text ?? "";
        block.Visibility = string.IsNullOrEmpty(text) ? Visibility.Collapsed : Visibility.Visible;
    }

    private static double Number(TextBox box, string name) =>
        double.TryParse(box.Text, NumberStyles.Float, CultureInfo.CurrentCulture, out var value) ? value : throw new ArgumentException($"{name} needs a number.");

    private async void OnTest(object sender, RoutedEventArgs e)
    {
        Test.IsEnabled = false;
        Show(Problem, null);
        TestResult.Foreground = SystemColors.GrayTextBrush;
        Show(TestResult, "Asking the receiver…");
        var (good, text) = await FlightSettings.TryReceiverAsync(Receiver.Text);
        TestResult.Foreground = new SolidColorBrush(good ? Color.FromRgb(0x0F, 0x7B, 0x0F) : Color.FromRgb(0xC4, 0x2B, 0x1C));
        Show(TestResult, text);
        Test.IsEnabled = true;
    }

    private void OnBrowse(object sender, RoutedEventArgs e)
    {
        var dialog = new OpenFolderDialog { Title = "Choose where saved flights are kept" };
        try
        {
            var now = new FlightSettings { DataFolder = Data.Text }.DataPath(_path);
            if (Directory.Exists(now)) dialog.InitialDirectory = now;
        }
        catch (Exception error) when (error is ArgumentException or NotSupportedException or IOException) { }
        if (dialog.ShowDialog(this) == true) Data.Text = dialog.FolderName;
    }

    private async void OnSave(object sender, RoutedEventArgs e)
    {
        try
        {
            var port = Number(Port, "Map port");
            if (port != Math.Floor(port) || Math.Abs(port) > 99999) throw new ArgumentException("Map port must be a whole number from 1024 to 65500.");
            Saved = new FlightSettings
            {
                ReceiverUrl = Receiver.Text,
                DataFolder = Data.Text,
                MapPort = (int)port,
                AircraftSeconds = Number(Aircraft, "Save planes every"),
                StatsSeconds = Number(Stats, "Save statistics every"),
                DiagnosticsSeconds = Number(Log, "Save the FlightFeeder's log every"),
                ImportSeconds = Number(Import, "Move into the database every"),
                KeepAwake = Awake.IsChecked == true,
            }.Save(_path);
            var on = SaveFlights.IsChecked == true;
            if (_background is { } was && on != (was == BackgroundCollector.State.Here))
            {
                SaveButton.IsEnabled = false;
                Show(Problem, null);
                Show(TestResult, null);
                SaveFlightsHint.Text = on ? "Starting…" : "Stopping…";
                try { await (on ? BackgroundCollector.TurnOnAsync(_path) : BackgroundCollector.TurnOffAsync()); }
                catch (Exception error) when (error is IOException or System.ComponentModel.Win32Exception)
                {
                    SaveButton.IsEnabled = true;
                    SaveFlightsHint.Text = "";
                    Show(Problem, $"Your settings are saved, but the background saving could not be turned {(on ? "on" : "off")}: {error.Message}");
                    return;
                }
            }
            if (IsVisible) DialogResult = true; // unless it was closed while Windows was busy
        }
        catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException)
        {
            Show(Problem, error.Message);
        }
    }
}
