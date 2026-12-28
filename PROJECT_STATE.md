# Project state

Last updated: 2026-12-28. How to work on the project is in `CONTRIBUTING.md`. How each feature behaves is in `README.md`.

## Goal

A Windows map app, similar to SkyAware Anywhere, for the owner of an ADS-B receiver. It logs aircraft, statistics and receiver diagnostics to DuckDB for the long term, and lets the owner search, analyze, replay and share flights. It should be documented well enough for a new programmer to download, configure and run it. A web version may follow.

## Where things stand

Everything under "Completed" works on the one PC and FlightFeeder it was developed with. No feature is half-finished.

## Completed

- **Live map:** altitude colors, trails, range rings, filters, sortable list, details, three distance units
- **Replay:** the past hour from the receiver, any saved period, and one found flight from start to end, alone or with the other planes (new in 0.2.0)
- **Collector:** snapshots, statistics, receiver log, gap filling after sleep or restart, optional keep-awake, start at sign-in
- **Settings window:** background saving on or off, File menu, receiver test, and a first start without a settings file
- **Downloadable app:** one zip with .NET, DuckDB, Python and the collector, made by `package.ps1`
- **Contribute menu:** donate, help improve the app, or report a problem
- **Search:** date, daily time window, weekday, altitude, distance from any point, callsign, hex code and aircraft type
- **Airlines:** filter live planes, replay, search, heat maps, import and export by one or more airlines
- **Saved searches and places,** with dates that can move with the calendar
- **Saved data at a glance:** totals at the top of the Search tab, for the user's own data or a shared file
- **Heat maps:** by place and by hour of the week
- **Receiver health:** six charts, and unusual log messages
- **Export and import:** full history or a share file, for chosen dates, times and planes, without duplicates, either merged or kept separate
- **Shared replays:** title and note, routes, automatic speed, empty hours skipped, and a made-up sample
- **Regression tests,** and these project documents

## Outstanding

Nothing here has been started, and there is no fixed order. `docs/starter-tasks.md` has smaller tasks.

- **Alerts:** for chosen flights, or a drop in range
- **Demo mode:** made-up live data, so screenshots don't reveal a location
- **Web version:** a possible later goal
- **Background map setting:** OpenStreetMap's public servers are for light use
- **Signing the app:** so Windows doesn't warn about it. This needs a certificate

## Known issues and limits

- The tests check the page in Edge, not the app's own window, so they can't see drawing faults there. After changing the app, start it and look at the window.
- A share file added to your own history first, and a full history of the same flights later, stores some positions twice. A share file holds position times, not snapshot times.
- Adding a file to your own history can't be undone.
- While the PC sleeps nothing is saved. The receiver keeps one hour of history, so longer gaps are lost.
- The receiver log uses an undocumented FlightFeeder feed, so an update could break it. Flights would still be saved.
- Aircraft type depends on what each plane broadcasts, and "US military" on a block of codes. Both miss some aircraft.
- The airline is the one operating the plane, taken from the callsign, so regional flights don't show the brand on the ticket. Import and export pick whole planes, not single flights. Only about 100 airlines have names; others show their code.
- The database grows by up to about a million rows a day on a busy receiver, and nothing removes old rows.
- An export opens only in the same or a newer version of DuckDB.

## Not verified

- Automatic start after a real sign-out and sign-in. Starting the task by hand works.
- `keepAwake` through a full idle period
- The zip on a second PC. On the development PC it worked with DuckDB, Python and .NET hidden from it
- Setup from the source code on a second PC, and a share file from another person's PC
- PiAware, or any receiver other than a FlightFeeder
- Windows file windows: typing your own name for a share file. The suggested names, Cancel and the warning before replacing a file were checked by hand.

## Architecture and why

| Decision | Reason |
|---|---|
| WPF window with a WebView2 page and a server inside the app | A native Windows app now, and most of the page could be reused for a web version |
| WebView2 starts with `--disable-gpu-rasterization` | On 2026-12-24 the window (AMD Radeon 890M, WebView2 159) had blank or garbled parts at all four starts without it. Clearing the graphics caches or turning off `SkiaGraphite` did not fix it. With the option, all four starts were complete. The root cause, driver or WebView2, is not known |
| The server listens on `localhost` only, and `/api/` requires the header `X-Flight-Map: 1` | Other websites open in a browser can't read or change the user's data |
| `config.json` is the only place settings are kept. The Settings window reads it each time and keeps entries it doesn't know | The app, the collector and a text editor can all be used together |
| The collector starts itself again when `config.json` changes | A change in the app would otherwise only half apply |
| The downloaded app keeps settings and flights in `%LOCALAPPDATA%\FlightMap` | Deleting the app's folder to update it can't delete the history |
| The zip includes Python instead of a rewritten collector | One collector to maintain, and Python has a small official version for this |
| `DirectWriteForwarder.dll` and `System.Printing.dll` stay outside the single-file app | It crashed at the start with the first one inside |
| The app turns the collector on with `autostart.ps1` | One way to do it, by hand or from the app. Set `FLIGHT_MAP_TASK` to another task name when testing, so a real collector isn't replaced |
| **Donate** in the app opens the README, not a donation service | Where to donate can change without a new version of the app |
| The page may load only its own files and map images, set by its Content-Security-Policy | A bad file can't run code or send data out |
| DuckDB is used through its command-line tool, opened for a moment per request, with retries | DuckDB lets one program write at a time, and the app and the collector both need the file |
| The collector writes to `data/spool` first and imports each minute | Nothing is lost if the database is busy or the program stops |
| Imports skip rows that already exist | Any file or spool can safely be imported again |
| Kept-separate flights live in `imports.duckdb` | Other people's flights never mix with the user's own by accident |
| Files from elsewhere are attached read-only with external access off, and only real tables with the expected columns are accepted | A `.duckdb` file can hold views that read other files |
| A share file holds whole flights and nothing about the receiver | Tracks cut off at a distance would reveal where the center is |
| "Farthest plane" ignores positions older than 15 seconds and uses the median of each minute's farthest plane | Stale and false positions made the range look too large |
| The icon is a plane with a trail in the map's altitude colors, drawn for this project | It contains no one else's artwork. The window and taskbar take it from the `.exe` |
| No airline logos or badges | They were tried and removed. Few free logos are readable at icon size, and airline logos are trademarks |
| One tick list, `AirlineList` in `web/airlines.js`, is used everywhere. Ticked codes are stored and sent as `ASA,UAL` | Searches saved when only one airline could be chosen still work |
| Airline names live only in `web/airlines.js`; the server filters by code | One list to maintain. The codes were checked against Wikipedia's airline code tables on 2026-12-24, except `POE` (Porter), which they lack |
| AGPL version 3, not MIT or GPL | Changed versions that are shared must stay open. The contributor agreement lets the owner also offer other terms |
| `archive.flight` marks a replay of one flight, so it stops at the flight's end | Other replays carry on into the next saved period |
| No automatic backups | Manual export covers this |
| Diagnostics come from the open live feed, without the password | No login has to be stored |

A flight ends after 30 minutes of silence. Codes that start with `~` are not real aircraft addresses. A share file holds at most 400,000 positions and 50 MB.

## Tests

`py -m unittest discover tests` runs 47 tests in about a minute. Last run: 2026-12-28, all passed. A clean copy also passed. Check in an ordinary PowerShell window, because DuckDB can print results differently in other tools. Test files can run at the same time. They take turns to build the test server. The suite was also run on a copy broken on purpose in six places, and it caught all six.

| File | Covers |
|---|---|
| `tests/test_collector.py` | Saving, repeats, gap filling, a busy database, log times, whole runs from a settings file, and settings changed during a run |
| `tests/test_settings.py` | Finding, reading, checking and saving `config.json`, and testing an address. It uses the code behind the Settings window, not the window |
| `tests/test_api.py` | Search, airlines, summary, tracks, replay, heat maps, health, export, import, and refusing bad input and files. Results are recounted separately in Python |
| `tests/test_page.py`, `tests/page_checks.js` | The app icon's sizes, the menu's links to the README, and the real page in a hidden Microsoft Edge window. **Skipped if Edge is missing** |
| `tests/support.py`, `tests/Server/` | Made-up flights, a fake receiver, and the app's server without its window |

Tests use temporary folders and free ports, never `config.json`, `data/` or a real receiver.

**Not covered:** the downloadable zip, the app window, its menu and the Settings window, the Windows file windows, `autostart.ps1`, `keepAwake`, background map images and speed on a large database. Speed was last checked by hand on 26 million rows: health charts took under 1 second, and choosing planes or listing airlines about 0.2 seconds. The summary took 0.8 seconds on 26 million simpler made-up rows.

## If a command is not found

If `git`, `dotnet` or `duckdb` "is not recognized", the shell started before the tool was installed. Refresh its PATH:

```powershell
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
```

## Next steps

1. Test with PiAware and on a second PC.
2. Then alerts, demo mode or the background map setting. Alerts could also watch for an airline.
