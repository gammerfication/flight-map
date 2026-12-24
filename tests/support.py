"""Shared by the tests: made-up flights, a fake receiver, and the app's server without its window.

Everything happens in temporary folders. Nothing here reads config.json, data/ or a real receiver.
"""
import functools
import json
import math
import msvcrt
import os
import random
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import types
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))
import collector  # noqa: E402

SCHEMA = collector.SCHEMA
DUCKDB = collector.find_duckdb()
LAT, LON = 42.94, -122.1            # the made-up receiver, at Crater Lake, Oregon
ZONE = "America/Los_Angeles"
LOCAL = timezone(timedelta(hours=-8))  # that zone in winter
WINTER = int(datetime(2026, 1, 5, tzinfo=LOCAL).timestamp())  # a Monday, at local midnight
VERSION = "made-up receiver 1.0"


def temp_folder(test_class):
    folder = Path(tempfile.mkdtemp(prefix="flight-map-test-"))
    test_class.addClassCleanup(shutil.rmtree, folder, ignore_errors=True)
    return folder


os.environ.pop("AI_AGENT", None)  # it would change DuckDB's output


def sql(database, text):
    done = subprocess.run([DUCKDB, "-json", "-bail", str(database), "-c", text],
                          capture_output=True, encoding="utf-8")
    if done.returncode:
        raise AssertionError(done.stderr)
    return json.loads(done.stdout) if done.stdout.strip() else []


def differences(a, b):
    """How many rows are only in one of two history files, over all tables."""
    parts = [f"(SELECT count(*) FROM (FROM {p}.{t} EXCEPT ALL FROM {q}.{t}))"
             for t in ("aircraft", "stats", "diagnostics", "receiver") for p, q in ("xy", "yx")]
    return sql(":memory:", f"ATTACH '{a}' AS x (READ_ONLY); ATTACH '{b}' AS y (READ_ONLY); SELECT {' + '.join(parts)} AS n;")[0]["n"]


def nautical_miles(lat, lon, lat0=LAT, lon0=LON):
    a, b = math.radians(lat0), math.radians(lat)
    c = math.sin(a) * math.sin(b) + math.cos(a) * math.cos(b) * math.cos(math.radians(lon - lon0))
    return 3440.07 * math.acos(min(1, c))


# ---------- made-up data ----------

def make_rows(base):
    """Three days of flights from local midnight "base", in the collector's own row format."""
    pick, rows = random.Random(7), []

    def fly(hexcode, flight, category, start, minutes, low, high, lat, lon, speed, heading, squawk="1200", circle=False, silent=False, ground=False):
        for n in range(minutes * 6):
            t = base + int(start * 3600) + n * 10
            part = n / (minutes * 6)
            if circle:
                turn = n / 18 * 2 * math.pi
                here = (lat + 0.03 * math.cos(turn), lon + 0.04 * math.sin(turn))
            else:
                far = speed * n * 10 / 3600 / 60  # degrees of latitude
                here = (lat + far * math.cos(math.radians(heading)),
                        lon + far * math.sin(math.radians(heading)) / math.cos(math.radians(lat)))
            rows.append({
                "ts": t, "hex": hexcode, "flight": flight, "category": category, "squawk": squawk,
                "lat": None if silent else round(here[0], 6), "lon": None if silent else round(here[1], 6),
                "alt_baro": "ground" if ground else str(round((low + (high - low) * part) / 25) * 25), "alt_geom": None,
                "gs": speed, "track": heading, "baro_rate": 0, "geom_rate": None, "emergency": "none",
                "seen": 0.4, "seen_pos": None if silent else pick.choice([0, 0.3, 1.2, 2.5]), "messages": n, "rssi": -20.5})

    fly("ae1234", "TEST1", "A7", 23.7, 40, 900, 1500, LAT + 0.1, LON, 80, 90, circle=True)  # military helicopter, across midnight
    fly("~00abc1", None, "A1", 9, 20, 3000, 5000, LAT, LON + 0.1, 110, 0)
    fly("a00001", "QUIET1", "A3", 9.1, 15, 20000, 20000, LAT, LON, 400, 0, silent=True)
    fly("a00002", "TAXI1", "A3", 10, 10, 0, 0, LAT + 0.05, LON, 15, 90, ground=True)
    for i in range(36):
        airline = ("UAL", "SWA", "DAL")[i % 3]
        low = pick.randrange(2000, 36000, 500)
        fly(f"a1{i:04x}", f"{airline}{100 + i}", ("A3", "A5", "A1")[i % 3], pick.uniform(0, 70), pick.randrange(8, 25),
            low, low + pick.choice([-1500, 0, 4000]), LAT + pick.uniform(-1.2, 1.2), LON + pick.uniform(-1.5, 1.5),
            pick.randrange(120, 480), pick.randrange(360), f"{pick.randrange(8)}{pick.randrange(8)}00")
    fly("a10000", "UAL900", "A3", 71, 10, 9000, 9000, LAT, LON - 0.3, 300, 90)  # one of those planes again, as a new flight
    return rows


def make_history(folder, base=WINTER):
    """Saves made-up data the way the collector does, and returns the aircraft rows."""
    c = collector.Collector(types.SimpleNamespace(url="http://127.0.0.1:9", data=folder))
    rows = make_rows(base)
    c.buffers["aircraft"] = list(rows)
    for n in range(3 * 1440):
        c.buffers["stats"].append({"ts": base + n * 60, "messages": 6000 + n, "tracks": 20, "signal": -7 - n % 3, "noise": -23.5, "peak": -1,
                                   "strong": 3, "gain": 40, "positions": 500, "dropped": 0, "raw": json.dumps({"messages": 6000 + n})})
    for n in range(3 * 288):
        t = base + n * 300
        lines = [("piaware", f"{n * 100} msgs recv'd from dump1090-fa ({100 + n} in last 5m); {n * 90} msgs sent to FlightAware")]
        if n % 3 == 0:
            state = "not synchronized with any nearby receivers" if n % 60 == 0 else f"synchronized with {200 + n} nearby receivers"
            lines.append(("piaware", f"mlat-client(1): Server status:   {state}"))
        if n == 100:
            lines.append(("piaware", "NOTICE from adept server: made-up warning"))
        c.buffers["diagnostics"] += [{"ts": t, "line": i + 1, "program": p, "message": m} for i, (p, m) in enumerate(lines)]
    c.buffers["receiver"].append({"ts": base, "version": VERSION, "lat": LAT, "lon": LON})
    c.flush()
    if any((Path(folder) / "spool").iterdir()):
        raise AssertionError("The made-up data was not saved")
    for r in rows:
        r["alt"] = 0 if r["alt_baro"] == "ground" else int(r["alt_baro"])
        r["nm"] = None if r["lat"] is None else nautical_miles(r["lat"], r["lon"])
        r["local"] = datetime.fromtimestamp(r["ts"], LOCAL)
    return rows


# ---------- a fake receiver ----------

class FakeReceiver:
    """Serves whatever a test puts in "files" and "log", like a FlightFeeder."""

    def __init__(self):
        self.files, self.log, self.log_down = {}, [], False
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, text, code=200):
                body = text.encode()
                self.send_response(code)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                self.rfile.read(int(self.headers["Content-Length"]))
                self.reply("ok")

            def do_GET(self):
                if self.path.startswith("/socket.io/"):
                    return outer.send_log(self)
                found = outer.files.get(self.path.rsplit("/", 1)[-1].removesuffix(".json"))
                self.reply(json.dumps(found() if callable(found) else found) if found else "no", 200 if found else 404)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.server.handle_error = lambda *args: None  # the collector hangs up while the log is silent
        self.url = f"http://127.0.0.1:{self.server.server_port}/skyaware/data"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def send_log(self, handler):
        if self.log_down:
            return handler.reply("no", 500)
        if "sid=" not in handler.path:
            self.sent = 0
            return handler.reply('0{"sid":"a/b c"}')
        n = self.sent
        if n >= len(self.log):
            time.sleep(3)  # silent until there is news
            return handler.reply("2")
        self.sent = n + 50
        handler.reply("\x1e".join(["40{}"] * (n == 0) + ["42" + json.dumps(["log_data", x + "\n"]) for x in self.log[n:n + 50]] + ['42["other",1]']))

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def live_files():
    """What a fake receiver needs for the live map: a few planes that keep moving."""
    def aircraft():
        now = time.time()
        return {"now": now, "messages": int(now * 100), "aircraft": [
            {"hex": "a00010", "flight": "LIVE1   ", "alt_baro": 35000, "gs": 450, "track": 90, "lat": LAT + 0.2, "lon": LON + now % 60 / 600, "squawk": "1234", "seen": 0.1, "seen_pos": 0.2, "messages": 9, "rssi": -9},
            {"hex": "a00011", "flight": "LIVE2   ", "alt_baro": 4000, "gs": 120, "track": 200, "lat": LAT - 0.1, "lon": LON, "squawk": "1200", "seen": 1, "seen_pos": 1, "messages": 9, "rssi": -9},
            {"hex": "a00013", "flight": "ASA123  ", "alt_baro": 30000, "gs": 400, "track": 270, "lat": LAT + 0.1, "lon": LON - 0.3, "squawk": "4321", "seen": 0.2, "seen_pos": 0.3, "messages": 9, "rssi": -12},
            {"hex": "a00012", "alt_baro": 12000, "seen": 2, "messages": 9, "rssi": -30}]}
    return {"receiver": {"version": VERSION, "refresh": 1000, "history": 0, "lat": LAT, "lon": LON}, "aircraft": aircraft}


# ---------- the app's server ----------

@functools.cache
def build_server():
    folder = ROOT / "tests" / "Server"
    (folder / "obj").mkdir(exist_ok=True)
    with open(folder / "obj" / "build.lock", "a+") as lock:
        # Test files that run at the same time take turns, because two builds at once block each other.
        limit = time.monotonic() + 120
        while True:
            try:
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() > limit:
                    raise AssertionError("Another test run is still building the test server")
                time.sleep(0.2)
        done = subprocess.run(["dotnet", "build", str(folder), "-v", "quiet", "--nologo"], capture_output=True, text=True)
    if done.returncode:
        raise AssertionError("The test server did not build:\n" + done.stdout + done.stderr)
    return folder / "bin" / "Debug" / "net11.0-windows" / "TestServer.exe"


class Server:
    """The app's server on its own data folder."""

    def __init__(self, folder, receiver="http://127.0.0.1:9", web=ROOT / "FlightMap" / "web"):
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.database = self.folder / "flights.duckdb"
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        self.process = subprocess.Popen([build_server(), self.folder, receiver, web, str(port)],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.address = self.process.stdout.readline().strip()

    def close(self):
        self.process.stdin.close()
        self.process.wait(10)
        self.process.stdout.close()

    def call(self, path, body=None, header=True):
        """Returns (status, JSON or text)."""
        data = None if body is None else body if isinstance(body, bytes) else json.dumps(body).encode()
        request = urllib.request.Request(f"{self.address}api/{path}", data=data, headers={"X-Flight-Map": "1"} if header else {})
        try:
            with urllib.request.urlopen(request, timeout=120) as reply:
                text = reply.read().decode()
                return reply.status, json.loads(text) if "json" in reply.headers["Content-Type"] else text
        except urllib.error.HTTPError as error:
            return error.code, error.read().decode()

    def next_file(self, path):
        Path(f"{self.folder}.next").write_text(str(path))

    def export(self, path, part=None, **more):
        self.next_file(path)
        return self.call("export", {"part": part, "share": False, **more})

    def open(self, path):
        self.next_file(path)
        return self.call("import/open", {})

    def bring(self, path, mine, part=None):
        status, opened = self.open(path)
        return self.call("import", {"token": opened["token"], "mine": mine, "part": part}) if status == 200 else (status, opened)
