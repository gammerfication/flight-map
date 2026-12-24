# Starter tasks

Ideas for a first contribution, smallest first. Before you start, check the **Issues** tab to see whether someone is already working on it. [CONTRIBUTING.md](../CONTRIBUTING.md) explains how to send a change.

## No programming needed

1. **Try it with PiAware.** Follow the README with a PiAware receiver, and report what works and what doesn't. It has only been tested with a FlightFeeder.
2. **Try the download on a new PC.** Note every step that was unclear, failed or was missing. Windows 10 is especially useful.
3. **Check the automatic start.** Set it up, sign out of Windows and back in, and see whether the collector is running.

## Small changes

4. **Add airline names.** About 100 airlines have names, and others show only their code. Add ones you see often to `FlightMap/web/airlines.js`, and say where you checked each code.
5. **Remember the map choices.** The distance unit is kept between starts. Do the same for **Trails**, **Labels** and **Dark map**, in `FlightMap/web/app.js`.

## Medium changes

6. **Choose the background map.** The address of the map images is fixed in `FlightMap/web/app.js`, and `FlightMap/LocalServer.cs` allows only that one. Make it a setting in `config.json` and the Settings window, with the right credit line for each provider.
7. **Demo mode.** Show made-up live planes without a receiver, so people can try the app and take screenshots that don't show where they live. `FakeReceiver` in `tests/support.py` is a starting point.

## Larger changes

Please open an issue to discuss these first.

8. **Alerts.** Tell the user when a chosen flight or airline appears, or when the receiver's range drops.
