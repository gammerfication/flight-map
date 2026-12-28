# Flight Map

See the planes your own ADS-B receiver picks up on a live Windows map, save them to a local [DuckDB](https://duckdb.org) database, and search months of flights by time, altitude, place and more.

![The live map, with planes colored by altitude and a sortable list](docs/live-map.png)

- **Live map:** planes colored by altitude, with trails, range rings, filters and a sortable list
- **Replay:** play back the past hour from your receiver, any day you have saved, or a single flight you searched for
- **Search:** find flights by date, time of day, weekday, altitude, distance from any point, callsign or aircraft type, and see them all on the map
- **Airlines:** filter live planes, searches, imports and exports by airline
- **Saved data at a glance:** the dates you have saved, how many planes, flights and positions, your busiest day and top airlines
- **Heat maps:** see where traffic concentrates and which hours of the week are busiest
- **Receiver health:** charts of messages, range, signal and MLAT, to spot a failing antenna or a dropped connection
- **Export and share:** save results as CSV, or as a share file that other people can open in their own copy
- **Move your history:** export everything to one file, and import it on another PC without duplicates
- **Pick what you need:** import or export only some dates, times or planes
- **Sample:** try a replay with made-up flights before you have saved any
- **Settings window:** enter and test your receiver's address in the app, without editing files
- **Collector:** saves aircraft and receiver statistics to DuckDB for replay and long-term analysis

Everything runs on your own PC. There is no account or cloud service, and nothing is shared unless you send someone a file.

> **Status: early development.** Features and settings may still change.

**Like it?** You can [donate or help in other ways](#support-flight-map).

> **Do you use PiAware? Testers wanted.** Flight Map was built with a FlightFeeder. PiAware uses the same software, so it should work, but nobody has confirmed it yet. Try it and [tell us how it went](https://github.com/gammerfication/flight-map/issues/new/choose), even if everything worked.

## Download the app

The easiest way to use Flight Map. Nothing else needs to be installed: .NET, Python and DuckDB are included.

1. Get the latest `FlightMap-…-win-x64.zip` from the [Releases page](https://github.com/gammerfication/flight-map/releases), and unzip the whole folder somewhere it can stay, such as Documents.
2. Open `FlightMap.exe`. Windows may say **Windows protected your PC**, because the app isn't signed. Choose **More info**, then **Run anyway**, if you trust where you got it.
3. Enter your receiver's IP address, press **Test**, then **Save**.
4. To save flights so you can search and replay them later, tick **Save flights in the background** in the same window. This keeps working when the app is closed, and starts again when you sign in.

### Update the app

1. In **File**, **Settings…**, untick **Save flights in the background** and save.
2. Close the app, delete the old folder and unzip the new one.
3. Open the new app and tick the box again.

Your settings and flights are in `%LOCALAPPDATA%\FlightMap`, so they stay when you replace the app. These steps, and how to remove the app, are also in `Read me first.txt` inside the zip.

The rest of this page also covers running it from the source code, which is only needed if you want to change it.

## What you need

- Windows 10 or 11, 64-bit
- A receiver on your network that serves SkyAware data. It is developed with a FlightAware FlightFeeder (dump1090-fa 9.0). PiAware uses the same software but has not been tested.
- To run it from the source code: [Git](https://git-scm.com), the [.NET 11 SDK](https://dotnet.microsoft.com/download), [Python 3](https://www.python.org) and the [DuckDB command-line tool](https://duckdb.org/docs/installation/)
- The WebView2 runtime, which most Windows PCs already have

You can install the tools from PowerShell. Open a new PowerShell window afterward so it can find them.

```powershell
winget install --id Git.Git -e
winget install --id Microsoft.DotNet.SDK.11 -e
winget install --id Python.Python.3.13 -e
winget install --id DuckDB.cli -e
```

The live map needs only .NET. The collector needs Python and DuckDB, and saved or shared flights need DuckDB.

## Set up from the source code

**1. Get the code.** A short folder path, such as one in Documents, avoids Windows path-length problems.

```powershell
git clone https://github.com/gammerfication/flight-map.git
cd flight-map
```

**2. Check your receiver.** Open `http://RECEIVER-IP/skyaware/data/aircraft.json` in a browser, using your receiver's IP address. You should see a page of text that includes `"aircraft"`.

**3. Start the map.** The first start takes longer while it builds.

```powershell
dotnet run --project FlightMap
```

**4. Enter your receiver's address.** The app asks for it the first time. The IP address alone is enough. Press **Test** to check that the receiver answers, then **Save**. You can change it later with **File**, **Settings…**. If you prefer a text editor, see [Settings](#settings).

To try a replay right away, open the **Files** tab and press **Try a sample**. It shows made-up flights around Crater Lake, Oregon, and works even if your receiver isn't connected yet. It needs DuckDB. The sample is kept apart from your own flights, and you can remove it on the same tab.

To start the map without PowerShell from now on, open `FlightMap\bin\Debug\net11.0-windows` in File Explorer, right-click `FlightMap.exe` and choose **Show more options**, **Send to**, **Desktop (create shortcut)**. The shortcut keeps working after an update, as long as you don't move the folder.

**5. Start the collector** in a second PowerShell window if you want to save data.

```powershell
py collector.py
```

Leave that window open. Press **Ctrl+C** to stop it. The map and the collector work independently, so you can run either one alone.

### Start the collector automatically

In the app, choose **File**, **Settings…**, tick **Save flights in the background** and save. Untick it to stop.

You can do the same from PowerShell. This starts the collector now, with no window, and again each time you sign in to Windows:

```powershell
powershell -ExecutionPolicy Bypass -File .\autostart.ps1
```

It adds a task named **Flight Map Collector** to Windows Task Scheduler. Messages go to `data/collector.log`. Run the command again if you move the folder. To stop the collector and remove the task, add `-Remove`; your saved data stays.

**Sleep:** nothing is saved while the PC sleeps. When it wakes, the collector fills in up to the last hour from the receiver, with a position every 30 seconds instead of every 5. Anything older is lost. To keep the PC awake while the collector runs, tick **Keep this PC awake while the collector runs** in the app's settings. The screen can still turn off.

## Replay past flights

**The past hour:** drag the slider, or press **Play**. This comes from the receiver, so it works without the collector. Press **Live** to return to the present.

**Saved flights:** the collector must have been running at the time you want to see.

1. Press **History**. The most recent saved hour opens.
2. Choose a start date and time and how much to show, from 1 to 24 hours, then press **Show**.
3. Press **Play**, or drag the slider. Playback carries on into the next saved period by itself.

**One flight:** find it on the [Search](#search-saved-flights) tab and press **Play** beside it. It plays from the plane's first saved position to when it was last heard, then stops. Press **Play** at the bottom to watch it again. The app picks a speed that suits the flight's length, which you can change. Only that flight is shown. Untick **Only this flight** to see every plane in the sky at the time, and tick it again to hide them, even while it plays. To watch several flights together, tick them in the results: those in the air at the same time are shown too.

**Earlier** and **Later** move by the same length of time and skip stretches with nothing saved. Dates and times on the map are in your PC's time zone.

Longer periods show less detail, so they load quickly: positions are 5 seconds apart for 1 hour and 1 minute apart for 24 hours. The database keeps everything.

## Search saved flights

![Search results drawn on the map, beside totals for the saved data](docs/search.png)

Open the **Search** tab, fill in only what matters, and press **Search**.

| To find | Enter |
|---|---|
| Planes at 8,000 to 10,000 ft | Altitude `8000` to `10000` |
| Everything between midnight and 1 AM, every night | Times `12:00 AM` to `1:00 AM`, **on each day** |
| Friday 11 PM to Saturday 2 AM | Both dates and both times, **as one long period** |
| Planes within 25 miles of you | Distance max `25` |
| Planes more than 100 miles away | Distance min `100` |
| Planes near another place | A distance, then **Pick on map** and click the place |
| One airline or more | Tick them in the **Airline** list |
| One flight, or several | `UAL123`, or `UAL123, SWA45` |
| Helicopters | Aircraft type **Helicopter** |

- Filters combine, so a flight must match all of them at the same moment.
- Every match is drawn on the map, up to 500 at a time. Click a track to find it in the list, or click a flight's name in the list to open an hour or more of traffic around it.
- **Play** beside a flight plays just the time it was tracked. The **Play** button at the bottom does the same for the highlighted flight, or for the only one found.
- **Show matching parts** draws only the stretch that matched, such as the minutes a plane spent at 8,000 to 10,000 ft.
- A plane that goes silent for more than 30 minutes counts as a new flight.
- Times are in your PC's time zone. Choose miles, nautical miles or kilometres at the bottom of the window.
- Aircraft type relies on what each plane broadcasts, and many send nothing. **US military** goes by the block of codes assigned to the US military, so it misses aircraft using other codes.

### Saved data at a glance

The top of the **Search** tab sums up everything you have saved. It refreshes each time you open the tab. Click **Saved data** to fold it away. If you choose a shared file under **Search in**, it sums up that file.

- **Flights:** counted as in a search, so a plane that is silent for more than 30 minutes starts a new flight.
- **Positions:** how many saved reports had a location.
- **Days** and **Busiest day:** days in your PC's time zone. The busiest day is the one with the most different planes.
- **Time covered:** the minutes when at least one plane was saved, added up. Gaps don't count.
- **Top airlines:** the three with the most flights.

The filters on the form don't change these numbers.

### Airlines

The **Airline** list appears in four places. In each one, tick as many airlines as you like. **Any airline** clears the ticks.

- **Planes** tab: airlines in range now, or in the replay you are watching. Ticked airlines stay in the list when their planes leave
- **Search** tab: airlines in your saved flights, or in the shared file you are searching. It works for heat maps too
- **Files** tab, under **Only some planes**, when importing and when exporting. Tick the airlines, then press **Tick all listed** to choose their planes

The airline comes from the three letters that start a callsign, so `ASA123` is Alaska Airlines.

- Private planes that use their registration, such as `N123AB`, have no airline. Neither do planes that haven't sent a callsign.
- Regional flights show the company that flies the plane. A SkyWest flight sold by Alaska or United is listed under SkyWest.
- An import or export takes whole planes. If a plane flew for two airlines in the period, both sets of flights are included.
- An airline the app doesn't know is listed by its code. You can add its name in `FlightMap/web/airlines.js`.

The airline's name appears in search results, in a plane's details, and when you point at a plane on the map.

### Save searches and places

- **Save this search…** keeps everything on the form under a name. Pick it from **Saved search** to run it again.
- For a search you will reuse, choose dates such as **last 7 days**. They move with the calendar, while fixed dates stay as they are.
- To save a place, choose **Pick on map**, click it, then **Save place…**. It then appears in the list of places to measure from.

Both are kept in `data/saved.json`, on your PC only.

## Heat maps

Fill in the search form, or leave it empty for everything, and press **Heat map**.

- **Where:** each square is colored by how many flights passed through it. A plane counts once per square per day, so slow or circling planes don't stand out more than others.
- **When:** the average number of planes in each hour of the week. Click an hour to list its flights.

The averages only use hours when the collector was running, so a gap doesn't look like a quiet period. They mean more after a few weeks: each day of the week needs several samples. Squares near your receiver can also look busier just because it hears more there.

## Receiver health

The **Receiver** tab charts how your receiver has been doing over the last 24 hours, 7, 30 or 365 days. Point at a chart to read every chart at that moment, or click one and use the left and right arrow keys.

![The Receiver tab, with charts of messages, planes, range, signal, FlightAware reports and MLAT](docs/receiver.png)

The charts in this picture show a day from a real FlightFeeder. The map, planes and location in every picture on this page are made up.

- **Messages heard**, **Signal strength** and noise come from the receiver's own statistics.
- **Planes heard at once** and **Farthest plane** come from your saved flights, measured each minute. The farthest plane is the median of those minutes, so one false position doesn't distort it.
- **Reports to FlightAware**, **MLAT** and **Unusual log messages** need the [receiver log](#receiver-log). MLAT locates planes that don't send a position by comparing timing with nearby receivers.

Traffic rises and falls through the day, so compare the same hours on different days. If range and signal both drop and stay low, check the antenna and cable. If only the FlightAware charts drop, check the internet connection. A gap means nothing was saved.

## Export and share flights

Tick the flights you want, or leave them all unticked to use every result listed. Files go to your Downloads folder.

- **Export CSV** is for spreadsheets and your own analysis. Times are in UTC. It follows the **Show** setting, so it can hold whole flights or only matching parts.
- **Share file** makes a `.flights.json` file with a title and note. Send it to anyone who uses Flight Map.

You can also make a share file on the **Files** tab by choosing planes and a time range, without searching first. See [Export your flights](#export-your-flights).

To open one, use **Import** on the **Files** tab, as described next.

## Import files

On the **Files** tab, choose **Open a file…** and pick a share file (`.json`) or an exported history (`.duckdb`). The app checks it and tells you what is inside, including the first and last date and time.

To import only part of it, change **From** and **To**, or tick **Only some planes** and choose from the list. Leave both alone to import the whole file. Times are in your PC's time zone. You can open the same file again later and take a different part.

Then choose where it should go:

- **Keep it separate** stores it in `data/imports.duckdb`. You can search and replay it, and remove it later. Your own history doesn't change.
- **Add to my history** combines it with your own flights in `data/flights.duckdb`. Use this for your own data, such as an export from another PC. It can't be undone, so export your history first if you are unsure.

A share file you keep separate opens as a replay, with its title and note beside the map and its routes drawn in white. Press **Play** to start. The app picks a speed that plays it in a minute or two, which you can change, and skips time when no plane was seen. To see it again later, press **Replay** under **Kept separate** on the **Files** tab. **List flights** shows its flights in the **Search** tab instead.

Adding skips what you already have, so importing the same file twice, or files that overlap, is safe:

- A history row is skipped if you already have that plane at that moment, to a tenth of a second.
- A share file holds the time of each position, not of each snapshot. A point is skipped if you already have that position. If you add a share file first and a full history of the same flights later, some positions are stored twice.

When you choose planes from a history file, the other receiver's statistics, log and location are not imported.

If anything in a file can't be right, the whole file is refused, even if you only want part of it. The app can't tell whether flights are real, so trust a file as much as you trust its sender.

## Export your flights

**Export my flights** on the **Files** tab starts with everything you have saved. Change **From** and **To** for a shorter range, or tick **Only some planes** and choose from the list. The box above the list finds planes by flight, hex code or type. Separate several with commas, such as `UAL, helicopter, military`.

Then choose who it is for:

| | For myself | To share with others |
|---|---|---|
| File | DuckDB history (`.duckdb`) | Share file (`.flights.json`) |
| Holds | Every saved detail | Positions, altitude, speed, heading, climb rate and squawk |
| Receiver location, statistics and log | Included, unless you choose planes | Never included |
| Size limit | None | 400,000 positions and 50 MB |

Even without your receiver's location, tracks show roughly which area you cover, more so with many planes. You can export while the collector runs: it keeps new data aside for a moment and saves it afterward.

### Move your history

To start a new install with your old data:

1. On the old PC, export everything **For myself** and copy the file to the new one.
2. Set up Flight Map there, then open the file and choose **Add to my history**. This works before or after you start the collector.

An export opens in the same version of DuckDB or a newer one. Saved searches are not included. They are in `data/saved.json`, which you can copy.

### Share file format

A share file is plain JSON, so other programs can read or make one:

```json
{
  "format": "flight-map-share",
  "version": 1,
  "title": "Helicopter search",
  "note": "Circled for 40 minutes",
  "flights": [
    {
      "hex": "ae1234",
      "flight": "TEST1",
      "category": "A7",
      "points": [
        [1797741600.0, 42.94, -122.1, 9000, false, 80, 0, 0, "1200"]
      ]
    }
  ]
}
```

Each point holds: time (seconds since 1970, UTC), latitude, longitude, altitude (ft), on ground, ground speed (kt), heading (degrees), climb rate (ft/min) and squawk. Any of the last six can be `null`, as can `flight` and `category`. A file can hold up to 400,000 points and 50 MB.

## Settings

Choose **File**, **Settings…** in the app to see or change every setting. **Test** checks that your receiver answers.

The settings are kept in `config.json`, which the app and the collector share, so you can also edit that file yourself. To start one by hand, copy the example and replace `RECEIVER-IP`:

```powershell
Copy-Item config.example.json config.json
notepad config.json
```

- The Settings window reads the file each time you open it, so it shows changes made either way. **Open settings file** in the **File** menu opens it in Notepad.
- The app uses changes as soon as you press **Save**. After editing the file yourself, open **Settings…** and press **Save**, or restart the app.
- A running collector picks up changes by itself. If the file has a mistake, it says so in its log and keeps the old settings.
- Changing `dataFolder` doesn't move flights you already have.

`config.json` is in the project folder. The downloaded app keeps it in `%LOCALAPPDATA%\FlightMap`, unless you put one beside `FlightMap.exe`. The bottom of the Settings window shows which file is used.

| Setting | Default | Meaning |
|---|---|---|
| `receiverUrl` | none, required | The folder that holds `aircraft.json` on your receiver |
| `mapPort` | `5178` | Local port for the map page. If it is busy, the next free one is used |
| `dataFolder` | `data` | Where the database goes, relative to `config.json` |
| `aircraftSeconds` | `5` | How often to save aircraft |
| `statsSeconds` | `60` | How often to save receiver statistics |
| `diagnosticsSeconds` | `0` (off) | How often to save a FlightFeeder's own log, such as `840` for every 14 minutes. See [Receiver log](#receiver-log) |
| `importSeconds` | `60` | How often to move saved data into DuckDB |
| `keepAwake` | `false` | `true` stops the PC from going to sleep by itself while the collector runs |

## Your data

The collector creates `data/flights.duckdb`. All times are in **UTC**. Search covers most needs, but you can also use SQL.

| Table | One row for | Main columns |
|---|---|---|
| `aircraft` | Each plane in each snapshot, if it sent anything new | `ts_utc`, `hex`, `flight`, `lat`, `lon`, `alt_baro_ft`, `ground_speed_kt`, `track_deg`, `squawk`, `rssi` |
| `stats` | Each one-minute receiver summary | `ts_utc`, `messages`, `tracks`, `signal_db`, `noise_db`, `positions`, `raw` |
| `diagnostics` | Each line of the receiver's log, if turned on | `ts_utc`, `line`, `program`, `message` |
| `receiver` | Each change of receiver location or version | `ts_utc`, `version`, `lat`, `lon` |

Many planes send no position, so `lat` and `lon` are often empty.

Open the database with:

```powershell
duckdb data\flights.duckdb
```

For example, to list the flights seen most recently:

```sql
SELECT flight, hex, min(ts_utc) AS first_seen, max(ts_utc) AS last_seen, max(alt_baro_ft) AS highest_ft
FROM aircraft
WHERE flight IS NOT NULL
GROUP BY flight, hex
ORDER BY last_seen DESC
LIMIT 20;
```

Close DuckDB when you finish. While it is open the collector can't write to the database, so it keeps new data in `data/spool` and imports it later. Nothing is lost.

A busy receiver can produce around a million rows a day, so watch your disk space.

### Receiver log

A FlightFeeder keeps a log of its contact with FlightAware: messages received and sent, and multilateration (MLAT) status. Set `diagnosticsSeconds` in `config.json` to save it, then restart the collector. `line` keeps the order of lines from the same second.

This has only been tested on a FlightFeeder, whose log times are in UTC. It reads the live feed behind the receiver's diagnostics page. The feed is undocumented and answers without the page's password, so a FlightFeeder update could stop it working. If it fails, `collector.log` says so and flights are still saved. The receiver keeps only recent hours, so older lines are lost if the collector is off for long.

For example, to see how many messages arrived in each 5 minutes:

```sql
SELECT ts_utc, CAST(regexp_extract(message, '\((\d+) in last 5m\)', 1) AS INTEGER) AS messages
FROM diagnostics
WHERE message LIKE '%in last 5m%'
ORDER BY ts_utc DESC
LIMIT 20;
```

## How it works

```text
receiver ──> FlightMap (Windows app) ──> map page
    │              ▲
    │              └── saved flights ─────────┐
    └──────> collector.py ──> data/spool ──> data/flights.duckdb
```

| File | Purpose |
|---|---|
| `collector.py` | Fetches, buffers and imports data. After a restart or sleep it fills gaps from the receiver's history |
| `schema.sql` | The database tables, used by the collector and the app |
| `make_sample.py` | Makes the sample share file. Only needed to change it |
| `autostart.ps1` | Starts the collector at sign-in, or removes that |
| `package.ps1` | Makes the downloadable zip. See [Make the download](#make-the-download) |
| `FlightMap/MainWindow.xaml.cs` | Opens the window, and runs its menu |
| `FlightMap/SettingsWindow.xaml.cs` | The Settings window |
| `FlightMap/BackgroundCollector.cs` | Turns the collector on and off from that window, using `autostart.ps1` |
| `FlightMap/FlightSettings.cs` | Finds, checks and saves `config.json` |
| `FlightMap/icon.ico`, `FlightMap/icon.svg` | The app's icon, and the drawing it was made from. After changing the drawing, make a new `.ico` with sizes from 16 to 256 |
| `FlightMap/LocalServer.cs` | Serves the map page and passes receiver data to it, on this PC only |
| `FlightMap/FlightStore.cs` | Replay, search and import queries |
| `FlightMap/FlightStore.Files.cs` | Exporting, checking and importing files |
| `FlightMap/FlightPart.cs` | The chosen dates, times and planes for an import or export |
| `FlightMap/FlightStore.Health.cs` | Receiver health queries |
| `FlightMap/FlightFilter.cs` | Checks the search form and turns it into SQL |
| `FlightMap/ShareFile.cs` | Checks and reads files shared by other people |
| `FlightMap/DuckDbTool.cs` | Runs the `duckdb` tool, opening a database only for a moment |
| `FlightMap/web/airlines.js` | Airline names and codes |
| `FlightMap/web/app.js` | Live map and replay |
| `FlightMap/web/search.js` | Search, export and shared files |
| `FlightMap/web/saved.js` | Saved searches and places |
| `FlightMap/web/summary.js` | Saved data at a glance |
| `FlightMap/web/heat.js` | Heat maps |
| `FlightMap/web/files.js` | The Files tab |
| `FlightMap/web/story.js` | Replaying a shared file with its title and note |
| `FlightMap/web/sample.flights.json` | The made-up flights behind **Try a sample** |
| `FlightMap/web/picker.js` | Choosing dates, times and planes |
| `FlightMap/web/health.js` | The Receiver tab |
| `docs/` | Starter tasks, and the pictures on this page, which show made-up planes around Crater Lake, Oregon |
| `CONTRIBUTING.md`, `.github/` | How to help, commands and conventions, and the forms for problems, ideas and changes |
| `tests/` | Regression tests, described next |
| `PROJECT_STATE.md` | What is done, what is planned, known issues and design decisions |

### Run the tests

```powershell
py -m unittest discover tests
```

This takes about a minute and needs .NET, Python and DuckDB. The tests use made-up flights in temporary folders, so they don't touch your data or need a receiver. The page is tested in a hidden Microsoft Edge window. If Edge is missing, that test is skipped and the result says so.

### Make the download

```powershell
powershell -ExecutionPolicy Bypass -File .\package.ps1
```

This makes `dist\FlightMap-<version>-win-x64.zip`. The version is in `FlightMap/FlightMap.csproj`. The first run downloads DuckDB and Python from their official sites and checks them against the checksums in the script. The zip includes their licenses.

The tests don't cover the zip, so unzip it outside the project folder and try it before sharing it.

## Problems

| What you see | What to do |
|---|---|
| "config.json was not found" | Start the app and save your settings, as in step 4 of the setup |
| "config.json has a typing mistake" | Enter your settings again in the window that opens, or press **Cancel** and fix the file. Saving keeps the old one as `config.json.old` |
| "Can't reach the receiver" | Choose **File**, **Settings…** and press **Test**. The receiver's address may have changed |
| "duckdb.exe was not found" | Install DuckDB, then open a new PowerShell window |
| "The collector is already running" | Another copy is open. Only one can run at a time. It may be the automatic one |
| "Flight Map needs Microsoft's free WebView2 Runtime" | Most PCs have it. Press **Yes** to open Microsoft's download page |
| "No saved data yet" | Turn on **Save flights in the background** in the settings, or start the collector, and wait a minute. Check that `dataFolder` is right |
| "The database is open in another program" | Close DuckDB or any other program using `flights.duckdb`, then press **History** or **Show** again |
| "This took too long" | Search fewer days, or add filters |
| "Import postponed" | Another program has the database open. Close it and the data will import |
| Planes appear but the map is blank | The background map needs an internet connection |
| Parts of the window are blank or garbled | Update the app, then close and reopen it. If that doesn't help, update your graphics driver |

## Privacy

- The map marks your receiver, which is probably your home. Hide it before sharing a screenshot.
- Share files leave out your receiver's location and always hold whole flights, because tracks cut off at a set distance would show where the centre is. They still show roughly which area you can receive.
- A CSV of **matching parts** within a distance of your receiver does give your location away. Keep those to yourself.
- An exported history includes your receiver's exact location, and its log if you save it, which can include account or network details. To show flights to other people, use a share file instead.
- Heat maps are brightest around your receiver, and saved places are listed by name. Check both before sharing a screenshot.
- `config.json` and `data/` hold your receiver's address, location and history. Git ignores them, so keep it that way.
- Background map images come from OpenStreetMap, whose servers can see which area you view. Your aircraft data is not sent to them.

## Support Flight Map

Flight Map is free, and every feature works whether you donate or not. In the app, these are in the **Contribute** menu.

- **Donate:** [ko-fi.com/gammerfication](https://ko-fi.com/gammerfication)
- **Help improve it:** test it, suggest ideas, improve the instructions or write code. See [Contributing](#contributing).
- **Tell others:** star the project on GitHub, or show it to someone who has a receiver.

Donations go to the project's owner. They are gifts, and don't buy support or a say in what is built.

## Contributing

Bug reports, ideas, testing and code are all welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how, and [starter tasks](docs/starter-tasks.md) lists good places to begin. The most useful help right now is trying it with a PiAware receiver.

## License

Copyright (C) 2026 gammerfication

Flight Map is free software under the [GNU Affero General Public License, version 3](LICENSE). You may use, change and share it. If you share a changed version, or let other people use one over a network, you must offer them its source code under the same license. It comes with no warranty.

If those terms don't suit you, open an issue to ask about a separate license.

## Credits

Maps use [Leaflet](https://leafletjs.com), under its own [BSD license](FlightMap/web/leaflet/LICENSE.txt), and data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). This project is not affiliated with FlightAware or any airline. Airline names belong to their owners and are used only to identify flights.
