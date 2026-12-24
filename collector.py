"""Collect FlightFeeder / SkyAware data into DuckDB.

Snapshots are first appended to small files in data/spool, then imported into
data/flights.duckdb once a minute. The database is only open during an import,
so other programs can read it in between. If it is busy, the spool files wait.

All times are stored in UTC. Uses only the Python standard library plus the
duckdb command-line tool.
"""
import argparse
import ctypes
import glob
import json
import logging
import logging.handlers
import msvcrt
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent

SCHEMA = (HERE / "schema.sql").read_text(encoding="utf-8")

AIRCRAFT_COLUMNS = {
    "ts": "DOUBLE", "hex": "VARCHAR", "flight": "VARCHAR", "lat": "DOUBLE",
    "lon": "DOUBLE", "alt_baro": "VARCHAR", "alt_geom": "DOUBLE",
    "gs": "DOUBLE", "track": "DOUBLE", "baro_rate": "DOUBLE",
    "geom_rate": "DOUBLE", "squawk": "VARCHAR", "emergency": "VARCHAR",
    "category": "VARCHAR", "seen": "DOUBLE", "seen_pos": "DOUBLE",
    "messages": "BIGINT", "rssi": "DOUBLE",
}


def log(text):
    logging.info(text)


def set_up_log(folder):
    """Log to the window if there is one, or to a small rotating file if there is not."""
    if sys.stdout is None:
        handler = logging.handlers.RotatingFileHandler(
            folder / "collector.log", maxBytes=1_000_000, backupCount=1, encoding="utf-8")
    else:
        handler = logging.StreamHandler(sys.stdout)
    logging.basicConfig(level=logging.INFO, handlers=[handler], force=True,
                        format="%(asctime)s %(message)s", datefmt="%Y-%m-%d %H:%M:%S")


def keep_awake(on):
    """Ask Windows not to sleep while this program runs, or take that back. The screen can still turn off."""
    continuous, system_required = 0x80000000, 0x00000001
    ctypes.windll.kernel32.SetThreadExecutionState(ctypes.c_uint(continuous | (system_required if on else 0)))


def find_duckdb():
    own = HERE / "duckdb.exe"  # the downloaded app brings its own
    if own.is_file():
        return str(own)
    found = shutil.which("duckdb")
    if found:
        return found
    pattern = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft",
                           "WinGet", "Packages", "DuckDB.cli_*", "duckdb.exe")
    matches = glob.glob(pattern)
    if matches:
        return matches[0]
    sys.exit("duckdb.exe was not found. Install it with: winget install --id DuckDB.cli -e")


def default_config():
    """config.json next to this script, or where the downloaded app keeps it."""
    here, kept = HERE / "config.json", Path(os.environ.get("LOCALAPPDATA", "")) / "FlightMap" / "config.json"
    return kept if kept.is_file() and not here.is_file() else here


def load_config(args):
    """Read config.json into args. A relative dataFolder is relative to that file."""
    path = Path(args.config).resolve()
    try:
        config = json.loads(path.read_text(encoding="utf-8-sig"))
        args.url = config["receiverUrl"]
    except FileNotFoundError:
        sys.exit(f"{path} was not found. Start Flight Map and save your settings, or copy config.example.json to config.json and edit it.")
    except json.JSONDecodeError as error:
        sys.exit(f"{path} is not valid JSON: {error}")
    except KeyError:
        sys.exit(f"{path} has no receiverUrl setting.")
    args.data = args.data_option or path.parent / config.get("dataFolder", "data")
    args.aircraft_seconds = float(config.get("aircraftSeconds", 5))
    args.stats_seconds = float(config.get("statsSeconds", 60))
    args.import_seconds = float(config.get("importSeconds", 60))
    args.diagnostics_seconds = float(config.get("diagnosticsSeconds", 0))
    args.keep_awake = config.get("keepAwake", False) is True


LOG_LINE = re.compile(r"([A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d) \S+ ([^\s:\[]+)(?:\[\d+\])?: (.*)", re.S)


def parse_log(lines, now):
    """Turn log lines into rows. They have no year, so use the latest one that is not in the future."""
    rows, previous, line = [], None, 0
    for text in lines:
        match = LOG_LINE.fullmatch(text.strip())
        if not match:
            continue
        for year in (now.year + 1, now.year, now.year - 1):
            try:
                when = datetime.strptime(f"{year} {match[1]}", "%Y %b %d %H:%M:%S").replace(tzinfo=timezone.utc)
            except ValueError:
                continue  # February 29 in another year
            if when <= now + timedelta(days=1):
                break
        else:
            continue
        line = line + 1 if when == previous else 1
        previous = when
        rows.append({"ts": when.timestamp(), "line": line, "program": match[2], "message": match[3][:2000]})
    return rows


def quote(path):
    return "'" + str(path).replace("\\", "/").replace("'", "''") + "'"


class Collector:
    def __init__(self, args):
        self.base = args.url.rstrip("/")
        self.data = Path(args.data).resolve()
        self.spool = self.data / "spool"
        self.spool.mkdir(parents=True, exist_ok=True)
        self.db = self.data / "flights.duckdb"
        self.duckdb = find_duckdb()
        self.last_messages = {}   # hex -> (message count, snapshot time)
        self.last_snapshot = 0.0
        self.buffers = {"aircraft": [], "stats": [], "receiver": [], "diagnostics": []}
        self.newest_log = 0.0

    def fetch(self, name):
        with urllib.request.urlopen(f"{self.base}/{name}.json", timeout=10) as reply:
            return json.load(reply)

    def sql(self, text):
        env = {k: v for k, v in os.environ.items() if k != "AI_AGENT"}
        return subprocess.run(
            [self.duckdb, "-bail", "-csv", "-noheader", str(self.db), "-c", text],
            capture_output=True, text=True, env=env, timeout=120,
            creationflags=subprocess.CREATE_NO_WINDOW)

    # ---- collecting ----
    def add_snapshot(self, snap):
        now = snap["now"]
        if now <= self.last_snapshot:
            return
        self.last_snapshot = now
        for plane in snap["aircraft"]:
            # Skip planes not heard from since the last row we stored.
            count = plane.get("messages", 0)
            previous = self.last_messages.get(plane["hex"])
            if previous and previous[0] == count:
                continue
            self.last_messages[plane["hex"]] = (count, now)
            row = {k: plane.get(k) for k in AIRCRAFT_COLUMNS if k != "ts"}
            row["ts"] = now
            self.buffers["aircraft"].append(row)
        if len(self.last_messages) > 5000:
            self.last_messages = {h: v for h, v in self.last_messages.items()
                                  if now - v[1] < 3600}

    def poll_aircraft(self):
        snap = self.fetch("aircraft")
        # After sleep or lost contact, fill the gap before adding the newest snapshot.
        if self.last_snapshot and snap["now"] - self.last_snapshot > 90:
            self.fill_gap()
        self.add_snapshot(snap)

    def poll_stats(self):
        raw = self.fetch("stats")
        minute = raw["last1min"]
        local = minute.get("local", {})
        cpr = minute.get("cpr", {})
        self.buffers["stats"].append({
            "ts": minute["end"], "messages": minute.get("messages"),
            "tracks": minute.get("tracks", {}).get("all"),
            "signal": local.get("signal"), "noise": local.get("noise"),
            "peak": local.get("peak_signal"), "strong": local.get("strong_signals"),
            "gain": local.get("gain_db"),
            "positions": cpr.get("global_ok", 0) + cpr.get("local_ok", 0),
            "dropped": local.get("samples_dropped"), "raw": json.dumps(minute)})

    def poll_receiver(self):
        info = self.fetch("receiver")
        self.buffers["receiver"].append({
            "ts": time.time(), "version": info.get("version"),
            "lat": info.get("lat"), "lon": info.get("lon")})

    def read_log(self):
        """Get the FlightFeeder's log, which it sends to each Socket.IO client that connects."""
        parts = urllib.parse.urlsplit(self.base)
        address = f"{parts.scheme}://{parts.netloc}/socket.io/?EIO=4&transport=polling"

        def talk(url, body=None, timeout=5):
            headers = {"Content-Type": "text/plain;charset=UTF-8"} if body else {}
            request = urllib.request.Request(url, data=body, headers=headers)
            with urllib.request.urlopen(request, timeout=timeout) as reply:
                return reply.read(5_000_000).decode("utf-8", "replace")

        address += "&sid=" + urllib.parse.quote(json.loads(talk(address)[1:])["sid"])
        lines, deadline = [], time.monotonic() + 10
        try:
            talk(address, b"40")  # connect, then only listen
            while time.monotonic() < deadline:
                # The log arrives at once. After that the feed is silent until there is news.
                for packet in talk(address, timeout=1.5 if lines else 5).split("\x1e"):
                    if packet.startswith("42"):
                        name, *values = json.loads(packet[2:])
                        if name == "log_data":
                            lines += [v for v in values if isinstance(v, str)]
        except TimeoutError:
            pass
        finally:
            try:
                talk(address, b"1", timeout=2)  # say goodbye
            except OSError:
                pass
        return lines

    def poll_diagnostics(self):
        rows = parse_log(self.read_log(), datetime.now(timezone.utc))
        if not rows:
            raise RuntimeError("the receiver sent no log")
        # Lines from the newest second are sent again, in case it was not finished. Repeats are dropped on import.
        self.buffers["diagnostics"] += [r for r in rows if r["ts"] >= self.newest_log]
        self.newest_log = max(r["ts"] for r in rows)

    def resume(self):
        """Continue from the last stored row."""
        result = self.sql("SELECT coalesce(epoch(max(ts_utc)), 0) FROM aircraft")
        if result.returncode:
            log("Backfill skipped, database busy: " + result.stderr.strip()[-200:])
            return
        self.last_snapshot = float(result.stdout.strip().splitlines()[-1])
        self.fill_gap()

    def fill_gap(self):
        """Add what was missed since the last snapshot, from the receiver's history."""
        snaps = []
        for i in range(int(self.fetch("receiver").get("history", 0))):
            try:
                snaps.append(self.fetch(f"history_{i}"))
            except Exception:
                continue  # slot not written yet, or replaced while reading
        newer = sorted((s for s in snaps if s["now"] > self.last_snapshot),
                       key=lambda s: s["now"])
        for snap in newer:
            self.add_snapshot(snap)
        log(f"Backfilled {len(newer)} history snapshots")

    # ---- storing ----
    def flush(self):
        for kind, rows in self.buffers.items():
            if not rows:
                continue
            part = self.spool / f"{kind}-{time.time_ns()}.part"
            with open(part, "w", encoding="utf-8") as out:
                out.writelines(json.dumps(r) + "\n" for r in rows)
            part.rename(part.with_suffix(".ndjson"))
            self.buffers[kind] = []
        self.import_spool()

    def import_spool(self):
        files = {k: sorted(self.spool.glob(f"{k}-*.ndjson")) for k in self.buffers}
        if not any(files.values()):
            return

        def source(kind, columns):
            names = ", ".join(quote(f) for f in files[kind])
            spec = ", ".join(f"{c}: '{t}'" for c, t in columns.items())
            return f"read_json([{names}], format='newline_delimited', columns={{{spec}}})"

        when = "make_timestamp(CAST(round(s.ts * 1000000) AS BIGINT))"
        steps = [SCHEMA, "BEGIN;"]
        # The NOT EXISTS checks make it safe to import the same file twice.
        if files["aircraft"]:
            steps.append(f"""
INSERT INTO aircraft
SELECT DISTINCT ON (s.ts, s.hex) {when}, s.hex, nullif(trim(s.flight), ''), s.lat, s.lon,
  s.alt_baro = 'ground', TRY_CAST(s.alt_baro AS INTEGER), CAST(s.alt_geom AS INTEGER),
  s.gs, s.track, CAST(coalesce(s.baro_rate, s.geom_rate) AS INTEGER),
  s.squawk, s.emergency, s.category, s.seen, s.seen_pos, s.messages, s.rssi
FROM {source("aircraft", AIRCRAFT_COLUMNS)} s
WHERE NOT EXISTS (SELECT 1 FROM aircraft a WHERE a.ts_utc = {when} AND a.hex = s.hex);""")
        if files["stats"]:
            columns = {"ts": "DOUBLE", "messages": "BIGINT", "tracks": "INTEGER",
                       "signal": "DOUBLE", "noise": "DOUBLE", "peak": "DOUBLE",
                       "strong": "BIGINT", "gain": "DOUBLE", "positions": "BIGINT",
                       "dropped": "BIGINT", "raw": "VARCHAR"}
            steps.append(f"""
INSERT INTO stats
SELECT DISTINCT ON (s.ts) {when}, s.messages, s.tracks, s.signal, s.noise, s.peak,
  s.strong, s.gain, s.positions, s.dropped, CAST(s.raw AS JSON)
FROM {source("stats", columns)} s
WHERE NOT EXISTS (SELECT 1 FROM stats a WHERE a.ts_utc = {when});""")
        if files["diagnostics"]:
            columns = {"ts": "DOUBLE", "line": "INTEGER", "program": "VARCHAR", "message": "VARCHAR"}
            steps.append(f"""
INSERT INTO diagnostics
SELECT DISTINCT ON (s.ts, s.program, s.message) {when}, s.line, s.program, s.message
FROM {source("diagnostics", columns)} s
WHERE NOT EXISTS (SELECT 1 FROM diagnostics a
  WHERE a.ts_utc = {when} AND a.program = s.program AND a.message = s.message)
ORDER BY s.ts, s.line;""")
        if files["receiver"]:
            columns = {"ts": "DOUBLE", "version": "VARCHAR", "lat": "DOUBLE", "lon": "DOUBLE"}
            steps.append(f"""
INSERT INTO receiver
SELECT {when}, s.version, s.lat, s.lon FROM {source("receiver", columns)} s
WHERE NOT EXISTS (SELECT 1 FROM receiver a
  WHERE a.version = s.version AND a.lat = s.lat AND a.lon = s.lon);""")
        steps.append("COMMIT;")
        result = self.sql("\n".join(steps))
        if result.returncode:
            log("Import postponed, data kept in spool: " + result.stderr.strip()[-300:])
            return
        for group in files.values():
            for f in group:
                f.unlink()


def config_time(args):
    try:
        return os.stat(args.config).st_mtime_ns
    except OSError:
        return None  # being replaced, or gone


def settings_changed(args):
    """Load config.json again if it was saved since last time. Keep the old settings if the new ones can't be used."""
    saved = config_time(args)
    if saved is None or saved == args.config_time:
        return False
    args.config_time = saved
    fresh = argparse.Namespace(**vars(args))
    try:
        load_config(fresh)
    except (SystemExit, OSError, ValueError, TypeError, AttributeError) as error:
        log(f"The changed settings can't be used, so the old ones stay: {error}")
        return False
    if vars(fresh) == vars(args):
        return False
    vars(args).update(vars(fresh))
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--config", default=str(default_config()),
                        help="settings file (default: config.json next to this script, or where the app keeps it)")
    parser.add_argument("--data", dest="data_option", help="use this data folder instead of dataFolder")
    parser.add_argument("--duration", type=float, help="stop after this many seconds (testing)")
    args = parser.parse_args()
    args.config_time = config_time(args)
    load_config(args)
    started = time.monotonic()
    while collect(args, started):
        log("The settings changed. Starting again with the new ones.")


def collect(args, started):
    """Collect until stopped. Returns True if that is because the settings changed."""
    c = Collector(args)
    set_up_log(c.data)
    lock = open(c.data / "collector.lock", "a+")
    try:
        lock.seek(0)
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        log("The collector is already running.")
        sys.exit(1)
    keep_awake(args.keep_awake)

    c.sql(SCHEMA)
    try:
        c.resume()
    except Exception as error:
        log(f"Backfill failed: {error}")
    # job -> [interval, next run]
    jobs = {c.poll_aircraft: [args.aircraft_seconds, 0.0],
            c.poll_stats: [args.stats_seconds, 0.0],
            c.poll_receiver: [3600, 0.0],
            c.flush: [args.import_seconds, time.monotonic() + args.import_seconds]}
    if args.diagnostics_seconds > 0:
        jobs[c.poll_diagnostics] = [args.diagnostics_seconds, 0.0]
    log(f"Collecting into {c.db}. Press Ctrl+C to stop.")
    changed = False
    try:
        while not changed and (args.duration is None or time.monotonic() - started < args.duration):
            for job, timing in jobs.items():
                if time.monotonic() >= timing[1]:
                    timing[1] = time.monotonic() + timing[0]
                    try:
                        job()
                    except Exception as error:
                        log(f"{job.__name__} failed, will retry: {error}")
            time.sleep(0.2)
            changed = settings_changed(args)
    except KeyboardInterrupt:
        pass
    c.flush()
    lock.close()
    if not changed:
        log("Stopped")
    return changed


if __name__ == "__main__":
    main()
