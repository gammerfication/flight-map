# Contributing to Flight Map

Thank you for helping. You don't need to be a programmer: trying the app and saying what went wrong is just as useful.

## Keep your location private

Your map shows where you live. Before you post anything here:

- Don't attach a screenshot of your own map. Use **Try a sample** on the **Files** tab instead.
- Don't post `config.json`, anything from `data/`, or an exported history.
- Remove addresses and coordinates from error messages and logs.

## Ways to help

- **Report a problem** or **suggest an idea** on the **Issues** tab. There is a short form for each.
- **Test it** on a receiver or PC it hasn't been tried on, and say how it went. PiAware is at the top of the list.
- **Improve the instructions** where something was unclear.
- **Donate,** if you'd rather help that way. See [Support Flight Map](README.md#support-flight-map).
- **Write code.** Look for issues marked **good first issue**, or start with the list in [docs/starter-tasks.md](docs/starter-tasks.md).

For a large change, open an issue first, so we can agree on it before you spend time.

## Send a change

1. Fork this project on GitHub, and make a branch in your copy.
2. Follow **Set up** in the [README](README.md).
3. Read **Commands** and **Conventions** below. [PROJECT_STATE.md](PROJECT_STATE.md) explains why things are built this way.
4. Make your change. Keep it small and focused, and don't remove existing features without discussing it first. Add a test for a new feature or a fixed bug, and update the README if something works differently.
5. Run the tests: `py -m unittest discover tests`
6. Open a pull request here, and tick the box that says you accept the agreement below.

Tests and examples must use made-up flights around Crater Lake, Oregon (`42.94, -122.1`), never real ones.

Make sure you understand your change and have tested it.

## Commands

Run these from the project folder.

| Task | Command |
|---|---|
| Run all tests (about a minute) | `py -m unittest discover tests` |
| Run one test file | `py -m unittest discover tests -p test_api.py` |
| Build the app | `dotnet build FlightMap` |
| Run the app | `dotnet run --project FlightMap` |
| Run the collector for 20 seconds | `py collector.py --duration 20` |
| Restart the automatic collector | `powershell -ExecutionPolicy Bypass -File .\autostart.ps1` |

- Close the app before building it, because a running copy locks its files. The tests build a separate server, so they work while the app and collector run.
- After changing `FlightMap/web`, build and restart the app. It uses a copy of those files.
- After changing `collector.py` or `schema.sql`, restart the collector. It picks up a changed `config.json` by itself.

## Conventions

- Plain HTML, CSS and JavaScript, with no build step and no packages beyond the bundled Leaflet. Python uses only its standard library.
- Scripts share one global scope and load in the order listed at the end of `index.html`, so names must not clash.
- Show text from files and planes with `textContent`, never `innerHTML`.
- Every value that goes into SQL is checked or converted first, in `FlightFilter.cs`, `FlightPart.cs` or `ShareFile.cs`.
- Throw `ArgumentException` for bad input (400) and `HistoryException` for a problem to show the user (503).
- Times are stored in UTC and shown in the PC's time zone.
- Write messages and documentation in short, plain sentences for people who are not programmers.

## Contributor agreement

Flight Map is shared under the [GNU AGPL, version 3](LICENSE). The project's owner, `gammerfication`, may also offer it under other terms, including paid ones. To make that possible, each contributor agrees to this:

> 1. I wrote this contribution, or I have the right to submit it.
> 2. I keep any copyright I have in it.
> 3. I license it to everyone under the GNU Affero General Public License, version 3.
> 4. I also give the project's owner, and anyone who takes over the project from them, permission to use, copy, change, share and license it under any other terms, including commercial ones. This permission is worldwide, free of charge, not exclusive, and can't be withdrawn.
> 5. I provide it as it is, without any warranty.

If you don't want to agree to this, you can still help with reports, ideas and testing. You are also free to keep your own version under the AGPL.

## Be kind

Assume good intentions, be patient with beginners, and keep comments about the work, not the person.
