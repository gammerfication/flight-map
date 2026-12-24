"""Collecting, storing without repeats, filling gaps, and reading the receiver's log."""
import json
import subprocess
import sys
import time
import types
import unittest
from datetime import datetime, timedelta, timezone

from support import DUCKDB, LAT, LON, ROOT, SCHEMA, VERSION, FakeReceiver, collector, live_files, sql, temp_folder


def utc(*parts):
    return datetime(*parts, tzinfo=timezone.utc)


def snapshot(now, count, planes=("a00001", "a00002")):
    return {"now": now, "messages": count, "aircraft": [
        {"hex": h, "flight": "TEST1   ", "alt_baro": "ground" if h == "a00002" else 5000, "lat": LAT, "lon": LON, "gs": 100, "track": 1.5, "seen": 0.1, "seen_pos": 0.2, "messages": count, "rssi": -9.5}
        for h in planes]}


class LogLines(unittest.TestCase):
    """The log's times have no year."""

    def dates(self, lines, now):
        return [datetime.fromtimestamp(r["ts"], timezone.utc).strftime("%Y-%m-%d") for r in collector.parse_log(lines, now)]

    def test_new_year(self):
        self.assertEqual(self.dates(["Dec 31 23:59:59 h p[1]: a\n", "Jan  1 00:00:01 h p[1]: b\n"], utc(2027, 1, 1, 0, 5)), ["2026-12-31", "2027-01-01"])

    def test_receiver_clock_slightly_fast(self):
        self.assertEqual(self.dates(["Jan  1 00:00:10 h p: x"], utc(2026, 12, 31, 23, 59)), ["2027-01-01"])

    def test_leap_day(self):
        self.assertEqual(self.dates(["Feb 29 10:00:00 h p: x"], utc(2028, 3, 1)), ["2028-02-29"])

    def test_odd_lines_skipped_and_order_kept(self):
        rows = collector.parse_log(["junk", "", "Dec 24 08:00:00 h k: usb: 1-1", "Dec 24 08:00:00 h k[9]: b", "Xxx 24 08:00:00 h k: c"], utc(2026, 12, 24, 9))
        self.assertEqual([(r["line"], r["program"], r["message"]) for r in rows], [(1, "k", "usb: 1-1"), (2, "k", "b")])


class Storing(unittest.TestCase):
    def setUp(self):
        self.folder = temp_folder(type(self))
        self.receiver = FakeReceiver()
        self.addCleanup(self.receiver.close)
        self.c = self.collector()
        self.c.sql(SCHEMA)

    def collector(self):
        return collector.Collector(types.SimpleNamespace(url=self.receiver.url, data=self.folder))

    def count(self, table="aircraft"):
        return sql(self.c.db, f"SELECT count(*) AS n FROM {table}")[0]["n"]

    def test_only_planes_heard_from_are_stored(self):
        now = time.time()
        for t, n in (now, 1), (now + 5, 1), (now + 10, 2):  # nothing new at +5
            self.receiver.files["aircraft"] = snapshot(t, n)
            self.c.poll_aircraft()
        self.c.flush()
        self.assertEqual(self.count(), 4)
        row = sql(self.c.db, "SELECT * FROM aircraft WHERE hex = 'a00001' LIMIT 1")[0]
        self.assertEqual((row["flight"], row["alt_baro_ft"], row["on_ground"], row["lat"]), ("TEST1", 5000, False, LAT))
        row = sql(self.c.db, "SELECT * FROM aircraft WHERE hex = 'a00002' LIMIT 1")[0]
        self.assertEqual((row["alt_baro_ft"], row["on_ground"]), (None, True))

    def test_gap_is_filled_from_history_without_repeats(self):
        now = time.time()
        self.receiver.files.update({"receiver": {"history": 4, "version": "v"}, "aircraft": snapshot(now - 600, 1)})
        self.c.poll_aircraft()
        for i in range(3):  # slot 3 is not written yet
            self.receiver.files[f"history_{i}"] = snapshot(now - 700 + i * 200, 2 + i)
        self.receiver.files["aircraft"] = snapshot(now, 9)
        self.c.poll_aircraft()
        self.c.flush()
        self.assertEqual(self.count(), 2 * 4)  # first, two newer history snapshots, latest
        again = self.collector()  # as after a restart
        again.resume()
        again.flush()
        self.assertEqual(self.count(), 2 * 4)

    def test_same_file_twice_is_safe(self):
        self.c.add_snapshot(snapshot(time.time(), 1))
        rows = list(self.c.buffers["aircraft"])
        self.c.flush()
        self.c.buffers["aircraft"] = rows
        self.c.flush()
        self.assertEqual(self.count(), 2)

    def test_busy_database_keeps_data_for_later(self):
        other = subprocess.Popen([DUCKDB, str(self.c.db)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8")  # DuckDB draws tables with characters outside the Windows code page
        try:
            other.stdin.write("SELECT 'open' AS x;\n")
            other.stdin.flush()
            while "open" not in other.stdout.readline():
                pass
            self.c.add_snapshot(snapshot(time.time(), 1))
            self.c.flush()
            self.assertEqual(len(list(self.c.spool.glob("*.ndjson"))), 1)
        finally:
            other.communicate()
        self.c.flush()
        self.assertEqual((self.count(), list(self.c.spool.iterdir())), (2, []))

    def test_receiver_log(self):
        now = datetime.now(timezone.utc)

        def line(i):
            when = now - timedelta(seconds=9000 - 20 * (i // 3))
            return when.strftime("%b %d %H:%M:%S") + f" h piaware[1]: line {i} café it's"

        def read(first, last):
            self.receiver.log = [line(i) for i in range(first, last)]
            self.c.poll_diagnostics()
            self.c.flush()
            return [r["message"] for r in sql(self.c.db, "SELECT message FROM diagnostics ORDER BY ts_utc, line")]

        def expected(n):
            return [f"line {i} café it's" for i in range(n)]

        self.assertEqual(read(0, 120), expected(120))
        self.assertEqual(read(0, 120), expected(120), "the same log again adds nothing")
        self.assertEqual(read(90, 180), expected(180), "an overlapping log adds only the rest")
        self.receiver.log_down = True
        with self.assertRaises(Exception):
            self.c.poll_diagnostics()
        self.receiver.log_down = False
        self.c.newest_log = 0.0  # as after a restart
        self.assertEqual(read(100, 200), expected(200))


class WholeProgram(unittest.TestCase):
    def test_runs_from_a_settings_file(self):
        folder = temp_folder(type(self))
        receiver = FakeReceiver()
        self.addCleanup(receiver.close)
        receiver.files = live_files() | {"stats": {"last1min": {"end": time.time(), "messages": 600, "local": {"signal": -7, "noise": -23}, "cpr": {"global_ok": 5, "local_ok": 6}}}}
        (folder / "config.json").write_text(json.dumps({"receiverUrl": receiver.url, "dataFolder": "saved", "aircraftSeconds": 1}), encoding="utf-8")
        command = [sys.executable, "-B", str(ROOT / "collector.py"), "--config", str(folder / "config.json"), "--duration"]
        first = subprocess.Popen([*command, "5"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        time.sleep(2.5)
        second = subprocess.run([*command, "1"], capture_output=True, text=True)
        output = first.communicate(timeout=30)[0]
        self.assertIn("already running", second.stdout)
        self.assertEqual((first.returncode, second.returncode), (0, 1), output)
        db = folder / "saved" / "flights.duckdb"
        self.assertGreaterEqual(sql(db, "SELECT count(*) AS n FROM aircraft")[0]["n"], 3)
        self.assertEqual(sql(db, "SELECT messages, positions, signal_db FROM stats"), [{"messages": 600, "positions": 11, "signal_db": -7.0}])
        self.assertEqual(sql(db, "SELECT version, lat FROM receiver"), [{"version": VERSION, "lat": LAT}])

    def test_changed_settings_are_picked_up(self):
        folder = temp_folder(type(self))
        config = folder / "config.json"
        receivers = []
        for hexcode in "aaaaaa", "bbbbbb":
            receiver = FakeReceiver()
            self.addCleanup(receiver.close)
            receiver.files = {"receiver": {"history": 0, "version": "v"}, "aircraft": lambda h=hexcode: snapshot(time.time(), int(time.time()), [h])}
            receivers.append(receiver)

        def save(text):
            config.write_text(text, encoding="utf-8")

        def settings(receiver):
            return json.dumps({"receiverUrl": receiver.url, "aircraftSeconds": 1})

        save(settings(receivers[0]))
        running = subprocess.Popen([sys.executable, "-B", str(ROOT / "collector.py"), "--config", str(config), "--duration", "9"],
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        time.sleep(3)
        save('{"receiverUrl": ')  # half typed
        time.sleep(1.5)
        save(settings(receivers[1]))
        output = running.communicate(timeout=30)[0]
        self.assertEqual(running.returncode, 0, output)
        self.assertEqual((output.count("old ones stay"), output.count("Starting again")), (1, 1), output)
        seen = [r["hex"] for r in sql(folder / "data" / "flights.duckdb", "SELECT DISTINCT hex FROM aircraft ORDER BY hex")]
        self.assertEqual(seen, ["aaaaaa", "bbbbbb"])


if __name__ == "__main__":
    unittest.main()
