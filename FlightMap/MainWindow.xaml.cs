using System.Diagnostics;
using System.IO;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace FlightMap;

public partial class MainWindow : Window
{
    private static readonly string AppData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FlightMap");
    private readonly string _configPath = FlightSettings.Locate(AppContext.BaseDirectory, AppData);
    private FlightSettings _settings = new();
    private LocalServer? _server;

    public MainWindow()
    {
        InitializeComponent();
        Loaded += OnLoaded;
        Closed += (_, _) => _server?.Dispose();
    }

    private async Task<string?> AskAsync(Func<FileDialog> create) =>
        await Dispatcher.InvokeAsync(() => create() is var dialog && dialog.ShowDialog(this) == true ? dialog.FileName : null);

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        try
        {
            FlightSettings settings;
            string? notice = null;
            try { settings = FlightSettings.Load(_configPath); }
            catch (InvalidDataException problem) { (settings, notice) = (new(), Broken(problem)); }
            if (notice is not null || !settings.HasReceiver)
            {
                var chosen = AskSettings(settings, notice ?? "Welcome to Flight Map. Enter your receiver's address to see its planes. "
                    + "If you don't have it yet, press Cancel. You can set it later with File, Settings.");
                // Without readable settings the data folder isn't known, so don't guess.
                if (chosen is null && notice is not null) { Close(); return; }
                settings = chosen ?? settings;
            }
            StartServer(settings);

            var profile = Path.Combine(AppData, "WebView2");
            // With some graphics drivers, letting the graphics card draw the page leaves parts of it blank or garbled.
            var options = new CoreWebView2EnvironmentOptions("--disable-gpu-rasterization");
            await Browser.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null, profile, options));
            // Links such as the map credits open in the normal browser.
            Browser.CoreWebView2.NewWindowRequested += (_, args) =>
            {
                args.Handled = true;
                if (args.Uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                    Open(args.Uri);
            };
            Browser.CoreWebView2.Navigate(_server!.Address);
            FileMenu.IsEnabled = true;
        }
        catch (WebView2RuntimeNotFoundException)
        {
            if (MessageBox.Show(this, "Flight Map needs Microsoft's free WebView2 Runtime, which this PC doesn't have. Open Microsoft's download page?",
                "Flight Map could not start", MessageBoxButton.YesNo, MessageBoxImage.Information) == MessageBoxResult.Yes)
                Open("https://developer.microsoft.com/microsoft-edge/webview2/");
            Close();
        }
        catch (Exception error)
        {
            MessageBox.Show(this, error.Message, "Flight Map could not start",
                MessageBoxButton.OK, MessageBoxImage.Error);
            Close();
        }
    }

    /// <summary>Starts the map's server with these settings, in place of the one that is running.</summary>
    private void StartServer(FlightSettings settings)
    {
        _server?.Dispose();
        _server = LocalServer.Start(
            Path.Combine(AppContext.BaseDirectory, "web"),
            settings.HasReceiver ? settings.ReceiverUrl : "",
            settings.MapPort,
            new FlightStore(settings.DataPath(_configPath)),
            new FilePicker(() => AskAsync(() => new OpenFileDialog
            {
                Title = "Import flights",
                Filter = "Flight Map files (*.duckdb;*.json)|*.duckdb;*.json",
            }), name => AskAsync(() => new SaveFileDialog
            {
                Title = "Export flights",
                Filter = name.EndsWith(".json", StringComparison.Ordinal) ? "Flight Map share file (*.json)|*.json" : "Flight Map history (*.duckdb)|*.duckdb",
                FileName = name,
                InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            })));
        _settings = settings;
    }

    private static string Broken(InvalidDataException problem) =>
        problem.Message + " You can enter your settings again here. Saving keeps the old file as config.json.old.";

    private FlightSettings? AskSettings(FlightSettings now, string? notice)
    {
        var window = new SettingsWindow(_configPath, now, notice) { Owner = this };
        window.ShowDialog();
        return window.Saved;
    }

    private void OnSettings(object sender, RoutedEventArgs e) => Try("The settings could not be used", () =>
    {
        // Read the file each time, so changes made in a text editor show up too.
        FlightSettings now;
        string? notice = null;
        try { now = FlightSettings.Load(_configPath); }
        catch (InvalidDataException problem) { (now, notice) = (_settings, Broken(problem)); }
        if (AskSettings(now, notice) is not { } saved || saved == _settings) return;
        StartServer(saved);
        Browser.CoreWebView2.Navigate(_server!.Address);
    });

    private void OnOpenFile(object sender, RoutedEventArgs e)
    {
        if (!File.Exists(_configPath))
            MessageBox.Show(this, "There is no settings file yet. Choose Settings and press Save to make it.", "Flight Map", MessageBoxButton.OK, MessageBoxImage.Information);
        else Try("The settings file could not be opened", () => Process.Start("notepad.exe", [_configPath]));
    }

    private void OnOpenData(object sender, RoutedEventArgs e) => Try("The data folder could not be opened", () =>
    {
        var folder = _settings.DataPath(_configPath);
        Directory.CreateDirectory(folder);
        Process.Start("explorer.exe", [folder]);
    });

    private const string Home = "https://github.com/gammerfication/flight-map";

    private static void Open(string address) => Process.Start(new ProcessStartInfo(address) { UseShellExecute = true });

    private void Visit(string page) => Try("The page could not be opened", () => Open(Home + page));

    private void OnInstructions(object sender, RoutedEventArgs e) => Visit("#readme");

    // The README says where to donate, so that can change without a new version of the app.
    private void OnDonate(object sender, RoutedEventArgs e) => Visit("#support-flight-map");

    private void OnContribute(object sender, RoutedEventArgs e) => Visit("#contributing");

    private void OnReport(object sender, RoutedEventArgs e) => Visit("/issues/new/choose");

    private void OnAbout(object sender, RoutedEventArgs e) => MessageBox.Show(this,
        $"Flight Map {typeof(MainWindow).Assembly.GetName().Version?.ToString(3)}\n\nCopyright (C) 2026 gammerfication\n"
        + "Free software under the GNU Affero General Public License, version 3. It comes with no warranty.\n\n"
        + $"Source code: {Home}\nMap data: OpenStreetMap contributors",
        "About Flight Map", MessageBoxButton.OK, MessageBoxImage.Information);

    private void OnExit(object sender, RoutedEventArgs e) => Close();

    private void Try(string failed, Action action)
    {
        try { action(); }
        catch (Exception error) { MessageBox.Show(this, error.Message, failed, MessageBoxButton.OK, MessageBoxImage.Error); }
    }
}
