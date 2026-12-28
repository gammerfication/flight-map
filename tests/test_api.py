"""Search, replay, heat maps, receiver health, export and import, checked against a separate recount in Python."""
import csv
import json
import math
import re
import shutil
import time
import threading
import unittest
from collections import defaultdict
from datetime import datetime, timedelta
from statistics import mean, median

from support import LAT, LOCAL, LON, SCHEMA, VERSION, WINTER, ZONE, Server, differences, make_history, nautical_miles, sql, temp_folder

DAY = 86400
HOME = {"timeZone": ZONE, "lat": LAT, "lon": LON}


class ApiTest(unittest.TestCase):
    """Starts servers "a" (with made-up history) and "b", "c" (empty)."""

    base = WINTER

    @classmethod
    def setUpClass(cls):
        cls.folder = temp_folder(cls)
        cls.rows = make_history(cls.folder / "a", cls.base)
        for name in "abc":
            server = Server(cls.folder / name)
            cls.addClassCleanup(server.close)
            setattr(cls, name, server)

    def good(self, reply):
        self.assertEqual(reply[0], 200, reply[1])
        return reply[1]

    def refused(self, reply):
        self.assertEqual(reply[0], 400, reply[1])


class Searching(ApiTest):
    def expected(self, test):
        visits = {}
        for r in sorted(filter(test, self.rows), key=lambda r: r["ts"]):
            mine = visits.setdefault(r["hex"], [])
            if not mine or r["ts"] - mine[-1][1] > 1800:
                mine.append([r["ts"], r["ts"]])
            mine[-1][1] = r["ts"]
        return sorted((h, a, b) for h, all_visits in visits.items() for a, b in all_visits)

    def test_filters(self):
        def minute(r):
            return r["local"].hour * 60 + r["local"].minute

        def near(r, low, high):
            return r["nm"] is not None and low <= r["nm"] <= high

        cases = {
            "everything": ({}, lambda r: True),
            "altitude": ({"minAlt": 8000, "maxAlt": 10000}, lambda r: 8000 <= r["alt"] <= 10000),
            "near": ({"maxNm": 15}, lambda r: near(r, 0, 15)),
            "far": ({"minNm": 50}, lambda r: near(r, 50, 9999)),
            "another point": ({"lat": 43.5, "lon": -122.5, "maxNm": 20}, lambda r: r["lat"] is not None and nautical_miles(r["lat"], r["lon"], 43.5, -122.5) <= 20),
            "one day": ({"from": WINTER + DAY, "to": WINTER + 2 * DAY}, lambda r: WINTER + DAY <= r["ts"] < WINTER + 2 * DAY),
            "times each day": ({"timeFrom": 540, "timeTo": 560}, lambda r: 540 <= minute(r) < 560),
            "times past midnight": ({"timeFrom": 1380, "timeTo": 60}, lambda r: minute(r) >= 1380 or minute(r) < 60),
            "weekday": ({"days": [2]}, lambda r: r["local"].isoweekday() == 2),
            "helicopters": ({"kind": "A7"}, lambda r: r["category"] == "A7"),
            "US military": ({"kind": "usmil"}, lambda r: r["hex"] == "ae1234"),
            "callsigns": ({"text": "ual, swa"}, lambda r: (r["flight"] or "")[:3] in ("UAL", "SWA")),
            "airline": ({"airline": "UAL"}, lambda r: (r["flight"] or "").startswith("UAL")),
            "several airlines": ({"airline": "SWA,UAL"}, lambda r: (r["flight"] or "").startswith(("SWA", "UAL"))),
            "airline, low": ({"airline": "SWA", "maxAlt": 20000}, lambda r: (r["flight"] or "").startswith("SWA") and r["alt"] <= 20000),
            "hex": ({"text": "~00ABC1"}, lambda r: r["hex"] == "~00abc1"),
            "combined": ({"text": "UAL", "minAlt": 3000, "maxNm": 90, "days": [1, 2], "timeFrom": 60}, lambda r: (r["flight"] or "").startswith("UAL") and r["alt"] >= 3000 and near(r, 0, 90) and r["local"].isoweekday() < 3 and minute(r) >= 60),
        }
        for name, (chosen, test) in cases.items():
            with self.subTest(name):
                found = self.good(self.a.call("search", {"filter": HOME | chosen, "order": "newest"}))
                want = self.expected(test)
                self.assertTrue(want, "the made-up data should have a match")
                self.assertEqual(sorted((f["hex"], round(f["from"]), round(f["to"])) for f in found), want)

    def test_order(self):
        for order, key in {"oldest": "from", "closest": "near", "lowest": "low"}.items():
            values = [f[key] for f in self.good(self.a.call("search", {"filter": HOME, "order": order})) if f[key] is not None]
            self.assertEqual(values, sorted(values), order)

    def test_tracks(self):
        chosen = HOME | {"timeFrom": 0, "timeTo": 60}
        truth = [r for r in self.rows if r["hex"] == "ae1234"]
        found = self.good(self.a.call("search", {"filter": chosen | {"text": "TEST1"}}))
        flight = {"hex": "ae1234", "from": int(found[0]["from"]), "to": math.ceil(found[0]["to"])}

        def tracks(flights, matching=False, step=1):
            return list(csv.DictReader(self.good(self.a.call("tracks", {"filter": chosen, "flights": flights, "matchingOnly": matching, "positionsOnly": True, "step": step})).splitlines()))

        self.assertEqual(len(tracks([flight])), len(truth), "the whole flight, not only the matching part")
        self.assertEqual(len(tracks([flight], matching=True)), sum(r["local"].hour == 0 for r in truth))
        self.assertEqual(len(tracks([flight], step=60)), 40)
        self.assertEqual(len(tracks([flight, flight | {"from": flight["from"] - 900, "to": flight["from"] - 600}])), len(truth), "no point twice")

    def test_replay(self):
        first, last = self.good(self.a.call("range?from=0&to=0"))[0]["first"], max(r["ts"] for r in self.rows)
        self.assertEqual(first, min(r["ts"] for r in self.rows))
        start = WINTER + 9 * 3600
        around = self.good(self.a.call(f"range?from={start}&to={start + 3600}"))[0]
        self.assertEqual((around["last"], around["prev"], around["next"]),
                         (last, max((r["ts"] for r in self.rows if r["ts"] < start), default=None), min(r["ts"] for r in self.rows if r["ts"] >= start + 3600)))
        window = csv.DictReader(self.good(self.a.call(f"window?from={start}&to={start + 3600}&step=60")).splitlines())
        self.assertEqual({(int(w["slot"]), w["hex"]) for w in window}, {((r["ts"] - start) // 60, r["hex"]) for r in self.rows if start <= r["ts"] < start + 3600})
        self.refused(self.a.call("window?from=0&to=999999&step=5"))

    def test_heat_map(self):
        size = 0.05
        for name, (chosen, test) in {"everything": ({}, lambda r: True), "low": ({"maxAlt": 9000}, lambda r: r["alt"] <= 9000)}.items():
            heat = self.good(self.a.call("heat", {"filter": HOME | chosen, "size": size}))
            cells, planes, recorded = defaultdict(set), defaultdict(set), set()
            for r in self.rows:
                hour = (r["local"].date(), r["local"].hour)
                recorded.add(hour)
                if test(r):
                    planes[hour].add(r["hex"])
                    if r["lat"] is not None:
                        cells[math.floor(r["lat"] / size), math.floor(r["lon"] / heat["width"])].add((r["hex"], hour[0]))
            hours = defaultdict(list)
            for date, hour in recorded:
                hours[date.isoweekday(), hour].append(len(planes[date, hour]))
            self.assertEqual({(c["y"], c["x"]): c["n"] for c in heat["cells"]}, {k: len(v) for k, v in cells.items()}, name)
            self.assertEqual({(h["day"], h["hour"]): h["planes"] for h in heat["hours"]}, {k: round(mean(v), 1) for k, v in hours.items()}, name)

    def test_refusals(self):
        for name, chosen in {"quote": {"text": "x' OR 1=1"}, "zone": {"days": [1], "timeZone": "x'; DROP"}, "kind": {"kind": "A7' --"}, "airline": {"airline": "U'L"}, "short airline": {"airline": "UA"}, "second airline": {"airline": "UAL,U'L"}, "airline comma": {"airline": "UAL,"}, "day": {"days": [9]}, "number": {"minAlt": "abc"}}.items():
            with self.subTest(name):
                self.refused(self.a.call("search", {"filter": HOME | chosen}))
        self.refused(self.a.call("search", {"filter": {}}, header=False))  # what another website could send
        self.refused(self.a.call("tracks", {"filter": HOME, "flights": [{"hex": "x'y", "from": 1, "to": 2}], "step": 1}))
        self.refused(self.a.call("heat", {"filter": HOME, "size": 0}))
        self.assertEqual(self.b.call("search", {"filter": HOME})[0], 503, "no history yet")

    def test_airlines(self):
        planes = defaultdict(set)
        for r in self.rows:
            if re.match("[A-Z]{3}[0-9]", r["flight"] or ""):
                planes[r["flight"][:3]].add(r["hex"])
        self.assertEqual(set(planes), {"UAL", "SWA", "DAL"}, "TEST1 and QUIET1 are not airlines")
        self.assertEqual({a["code"]: a["planes"] for a in self.good(self.a.call("airlines"))}, {k: len(v) for k, v in planes.items()})
        # A registration that starts with an airline's letters is not that airline.
        folder = self.folder / "letters"
        folder.mkdir()
        shutil.copy(self.a.database, folder)
        sql(folder / "flights.duckdb", "UPDATE aircraft SET flight = 'UALTA' WHERE hex = 'ae1234'")
        server = Server(folder)
        self.addCleanup(server.close)
        found = self.good(server.call("search", {"filter": HOME | {"airline": "UAL"}}))
        self.assertTrue(found and all(f["hex"] != "ae1234" for f in found))

    def test_summary(self):
        flights, days = self.expected(lambda r: True), defaultdict(set)
        for r in self.rows:
            days[r["local"].date().isoformat()].add(r["hex"])
        busiest = max(days, key=lambda d: (len(days[d]), d))
        names = {r["hex"]: r["flight"] or "" for r in self.rows if r["hex"] != "a10000"}
        airlines = defaultdict(int)
        for hexcode, _, _ in flights:
            airline = "UAL" if hexcode == "a10000" else names[hexcode][:3]
            if airline in ("UAL", "SWA", "DAL"):
                airlines[airline] += 1
        want = {"first": min(r["ts"] for r in self.rows), "last": max(r["ts"] for r in self.rows), "planes": len({r["hex"] for r in self.rows}),
                "flights": len(flights), "positions": sum(r["lat"] is not None for r in self.rows), "covered": len({r["ts"] // 60 for r in self.rows}),
                "days": len(days), "busiest": {"day": busiest, "planes": len(days[busiest])},
                "airlines": [{"code": c, "flights": n} for c, n in sorted(airlines.items(), key=lambda a: (-a[1], a[0]))]}
        own = self.good(self.a.call("summary", {"timeZone": ZONE}))[0]
        self.assertEqual(own.pop("bytes"), self.a.database.stat().st_size)
        self.assertEqual(own, want)
        self.assertEqual(self.b.call("summary", {"timeZone": ZONE})[0], 503, "no history yet")
        self.refused(self.a.call("summary", {"timeZone": "x'; DROP"}))
        # A shared file is counted by itself, and an empty history is not an error.
        full = self.folder / "summary.duckdb"
        self.good(self.a.export(full))
        new = Server(self.folder / "summary")
        self.addCleanup(new.close)
        self.good(new.bring(full, False))
        self.assertEqual(self.good(new.call("summary", {"importId": 1, "timeZone": ZONE}))[0], want | {"bytes": None})
        sql(new.database, SCHEMA)
        self.assertIsNone(self.good(new.call("summary", {"timeZone": ZONE}))[0]["first"])

    def test_saved_searches(self):
        self.assertEqual(self.b.call("saved"), (200, {}))
        document = {"searches": [{"name": "Café 'x'"}], "places": []}
        self.good(self.b.call("saved", document))
        for bad in b"{", b"[]", b'{"a":"' + b"x" * 1_100_000 + b'"}':
            self.refused(self.b.call("saved", bad))
        self.assertEqual(self.b.call("saved"), (200, document))

    def test_saving_while_reading(self):
        """Windows refuses to replace a file that is open, so the two must take turns."""
        end, codes = time.monotonic() + 2, defaultdict(int)

        def repeat(body):
            while time.monotonic() < end:
                codes[self.c.call("saved", body)[0]] += 1
        workers = [threading.Thread(target=repeat, args=(body,)) for body in (None, None, {"searches": [], "places": []})]
        for w in workers:
            w.start()
        for w in workers:
            w.join()
        self.assertEqual(list(codes), [200], dict(codes))


class Health(ApiTest):
    base = int(datetime.now(LOCAL).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()) - 4 * DAY

    def test_numbers(self):
        log = sql(self.a.database, "SELECT epoch(ts_utc) AS t, message AS m FROM diagnostics")
        stats = sql(self.a.database, "SELECT epoch(ts_utc) AS t, messages AS m, signal_db AS s FROM stats")
        for days, size in (7, 3600), (30, 14400):
            health = self.good(self.a.call("health", {"days": days, "offset": -28800, "lat": LAT, "lon": LON}))
            self.assertEqual((health["size"], health["end"] - health["start"], (health["end"] - 28800) % size), (size, days * DAY, 0))
            minutes, planes, reports, mlat, heard = defaultdict(list), defaultdict(list), defaultdict(list), defaultdict(list), defaultdict(list)

            def slot(t):
                return int((t - health["start"]) // size)

            for r in self.rows:
                minutes[r["ts"] // 60 * 60].append(r)
            for minute, rows in minutes.items():
                planes[slot(minute)].append((len({r["hex"] for r in rows}), max((r["nm"] for r in rows if r["nm"] is not None), default=None)))
            for r in stats:
                heard[slot(r["t"])].append((r["m"] / 60, r["s"]))
            for r in log:
                if found := re.search(r"\((\d+) in last 5m\)", r["m"]):
                    reports[slot(r["t"])].append(int(found[1]) / 5)
                if "Server status:" in r["m"]:
                    mlat[slot(r["t"])].append(0 if "not sync" in r["m"] else int(re.search(r"with (\d+)", r["m"])[1]))
            self.assertEqual({p["slot"] for p in health["planes"]}, set(planes))
            for p in health["planes"]:
                self.assertAlmostEqual(p["planes"], mean(n for n, _ in planes[p["slot"]]), delta=0.06)
                far = [f for _, f in planes[p["slot"]] if f is not None]
                self.assertAlmostEqual(p["far"] or 0, median(far) if far else 0, delta=0.06)
            for s in health["stats"]:
                self.assertAlmostEqual(s["messages"], mean(m for m, _ in heard[s["slot"]]), delta=0.006)
                self.assertAlmostEqual(s["signal"], mean(v for _, v in heard[s["slot"]]), delta=0.006)
            for entry in health["log"]:
                self.assertAlmostEqual(entry["reports"], mean(reports[entry["slot"]]), delta=0.06)
                self.assertAlmostEqual(entry["mlat"], mean(mlat[entry["slot"]]), delta=0.06)
            unusual = {n["message"] for n in health["notes"]}
            self.assertEqual(unusual, {"NOTICE from adept server: made-up warning", "mlat-client(1): Server status:   not synchronized with any nearby receivers"})
        self.refused(self.a.call("health", {"days": 2, "offset": 0}))

    def test_old_positions_do_not_count_as_range(self):
        folder = self.folder / "quiet"
        folder.mkdir()
        shutil.copy(self.a.database, folder)
        sql(folder / "flights.duckdb", "UPDATE aircraft SET seen_pos_s = 40, lat = 60 WHERE hex LIKE 'a1%'")
        server = Server(folder)
        self.addCleanup(server.close)
        far = [p["far"] for p in self.good(server.call("health", {"days": 7, "offset": 0, "lat": LAT, "lon": LON}))["planes"]]
        self.assertLess(max(f for f in far if f is not None), 100)


class Files(ApiTest):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.full = cls.folder / "full.duckdb"
        assert cls.a.export(cls.full)[0] == 200
        cls.count = len(cls.rows)
        cls.start, cls.end = WINTER + 9 * 3600, WINTER + DAY + 3600
        cls.part = {"from": cls.start, "to": cls.end, "hexes": ["ae1234", "~00abc1"]}

    def fresh(self):
        """An empty install."""
        server = Server(temp_folder(type(self)) / "data")
        self.addCleanup(server.close)
        return server

    def keys(self, database, where="true"):
        return {(r["t"], r["hex"]) for r in sql(database, f"SELECT epoch(ts_utc) AS t, hex FROM aircraft WHERE {where}")}

    def chosen(self, rows=None):
        return {(r["ts"], r["hex"]) for r in rows or self.rows if self.start <= r["ts"] < self.end and r["hex"] in self.part["hexes"]}

    def test_move_everything(self):
        self.assertEqual(differences(self.a.database, self.full), 0)
        new = self.fresh()
        self.assertEqual(self.good(new.bring(self.full, True)), [{"added": self.count, "skipped": 0}])
        self.assertEqual(self.good(new.bring(self.full, True)), [{"added": 0, "skipped": self.count}])
        self.assertEqual(differences(self.full, new.database), 0)

    def test_overlapping_files(self):
        half = self.folder / "half.duckdb"
        rows = self.good(self.a.export(half, {"to": WINTER + DAY}))["rows"]
        self.assertTrue(0 < rows < self.count)
        new = self.fresh()
        self.good(new.bring(half, True))
        self.assertEqual(self.good(new.bring(self.full, True)), [{"added": self.count - rows, "skipped": rows}])
        self.assertEqual(differences(self.full, new.database), 0)

    def test_chosen_range_and_planes(self):
        out = self.folder / "part.duckdb"
        self.good(self.a.export(out, self.part))
        new = self.fresh()
        self.good(new.bring(self.full, True, self.part))
        for database in out, new.database:
            self.assertEqual(self.keys(database), self.chosen())
            private = sql(database, "SELECT (SELECT count(*) FROM stats) + (SELECT count(*) FROM diagnostics) + (SELECT count(*) FROM receiver) AS n")
            self.assertEqual(private[0]["n"], 0, "chosen planes come without the receiver's details")

    def test_keep_separate(self):
        new = self.fresh()
        first = self.good(new.bring(self.full, False))
        self.good(new.bring(self.full, False, self.part))
        self.assertEqual(self.good(new.bring(self.full, False)), [first[0] | {"existing": True}])
        self.assertEqual([(i["title"], i["points"]) for i in self.good(new.call("imports"))], [("full (part)", len(self.chosen())), ("full", self.count)])
        self.assertFalse(new.database.exists(), "the user's own history is not touched")
        own = self.good(self.a.call("search", {"filter": HOME}))
        shared = self.good(new.call("search", {"filter": HOME | {"importId": 1}}))
        self.assertEqual([(f["hex"], f["from"]) for f in shared], [(f["hex"], f["from"]) for f in own])
        self.good(new.call("import/delete", {"id": 1}))
        self.assertEqual([i["id"] for i in self.good(new.call("imports"))], [2])
        self.assertEqual(self.good(new.call("search", {"filter": HOME | {"importId": 1}})), [])

    def test_plane_list(self):
        token = self.good(self.b.open(self.full))["token"]
        want = {r["hex"] for r in self.rows if self.start <= r["ts"] < self.end}
        for server, request in (self.a, {}), (self.b, {"token": token}):
            planes = self.good(server.call("planes", request | {"part": {"from": self.start, "to": self.end}}))
            self.assertEqual({p["hex"] for p in planes}, want)

    def test_share_file(self):
        out = self.folder / "s.flights.json"
        self.good(self.a.export(out, self.part, share=True, title="  My <b>plane</b>'; DROP TABLE imports;--", note="Line 1\nLine 2 é"))
        text = out.read_text(encoding="utf-8")
        shared = json.loads(text)
        points = {(f["hex"], p[0], p[1], p[2]) for f in shared["flights"] for p in f["points"]}
        want = {(r["hex"], round(r["ts"] - r["seen_pos"], 1), round(r["lat"], 5), round(r["lon"], 5)) for r in self.rows if (r["ts"], r["hex"]) in self.chosen()}
        self.assertEqual(points, want)
        self.assertNotIn(VERSION, text)
        self.assertEqual(set(shared), {"format", "version", "title", "note", "created", "columns", "flights"})
        self.assertEqual(set(shared["flights"][0]), {"hex", "flight", "category", "points"})
        new = self.fresh()
        about = self.good(new.open(out))["about"]
        self.assertEqual((about["title"], about["note"]), ("My <b>plane</b>'; DROP TABLE imports;--", "Line 1\nLine 2 é"))
        self.good(new.bring(out, False))
        self.assertEqual(self.good(new.call("imports"))[0]["note"], "Line 1\nLine 2 é")
        self.assertEqual(self.good(new.bring(out, True)), [{"added": len(want), "skipped": 0}])
        self.assertEqual(self.good(new.bring(out, True)), [{"added": 0, "skipped": len(want)}])
        own = self.folder / "a2"
        shutil.copytree(self.a.folder, own)
        copy = Server(own)
        self.addCleanup(copy.close)
        self.assertEqual(self.good(copy.bring(out, True))[0]["added"], 0, "my own flights shared back add nothing")

    def test_sample(self):
        opened = self.good(self.b.call("import/sample", {}))
        self.assertEqual((opened["about"]["kind"], opened["about"]["flights"]), ("share", 4))

    def test_history_without_a_log(self):
        old = self.folder / "old"
        old.mkdir()
        shutil.copy(self.a.database, old)
        sql(old / "flights.duckdb", "DROP TABLE diagnostics")
        server = Server(old)
        self.addCleanup(server.close)
        self.good(server.call("health", {"days": 30, "offset": 0}))
        self.good(server.export(self.folder / "old.duckdb"))
        self.assertEqual(self.good(server.bring(self.full, True))[0]["added"], 0)
        self.assertEqual(differences(self.full, server.database), 0, "the missing log is added")

    def test_cancel_and_own_database(self):
        self.assertEqual((self.good(self.a.export("")), self.good(self.a.open(""))), ({}, {}))
        self.refused(self.a.export(self.a.database))
        self.refused(self.a.open(self.a.database))
        self.refused(self.b.call("import", {"token": "made up", "mine": True}))

    def test_bad_choices_change_nothing(self):
        kept = self.folder / "kept.duckdb"
        self.good(self.a.export(kept, self.part))
        before, new = kept.read_bytes(), self.fresh()
        for name, part in {"no planes": {"hexes": []}, "SQL": {"hexes": ["a' OR 1=1 --"]}, "null": {"hexes": [None]}, "empty range": {"from": 1000, "to": 2000}, "unknown plane": {"hexes": ["000001"]}}.items():
            with self.subTest(name):
                self.refused(self.a.export(kept, part))
                self.refused(self.a.export(kept, part, share=True, title="x"))
                self.refused(new.bring(self.full, True, part))
                self.refused(new.bring(self.full, False, part))
        self.assertEqual(kept.read_bytes(), before)
        self.assertEqual((new.database.exists(), self.good(new.call("imports")), list(self.folder.glob("*.part*"))), (False, [], []))

    def test_bad_share_files(self):
        point = [WINTER, 42.9, -122.1, 1000, False, 80, 90, 0, "1200"]

        def share(points=(point,), hexcode="ae1234", **more):
            return json.dumps({"format": "flight-map-share", "version": 1, "title": "x", "flights": [{"hex": hexcode, "points": points}]} | more)

        def changed(index, value):
            return share([[*point[:index], value, *point[index + 1:]]])

        file, new = self.folder / "try.json", self.fresh()
        file.write_text(share())
        self.good(new.open(file))  # so the refusals below are for the reason given
        for name, text in {"not JSON": "hello", "empty": "", "a list": "[]", "other JSON": "{}", "newer version": share(version=2), "bad hex": share(hexcode="../../x"), "latitude": changed(1, 999),
                           "text as altitude": changed(3, "x"), "squawk": changed(8, "9'x"), "short point": share([[1, 2]]), "no flights": share(flights=[])}.items():
            with self.subTest(name):
                file.write_text(text)
                self.refused(new.open(file))

    def test_bad_history_files(self):
        secret = self.folder / "secret.txt"
        secret.write_text("do-not-leak")

        def made(name, text):
            sql(self.folder / name, text)
            return self.folder / name

        def one(hexcode="'abc123'", when="TIMESTAMP '2026-01-01'", lat="1.0"):
            return f"{SCHEMA} INSERT INTO aircraft (hex, ts_utc, lat, lon) VALUES ({hexcode}, {when}, {lat}, 2);"

        damaged = self.folder / "damaged.duckdb"
        damaged.write_bytes(b"\0" * 8 + b"DUCK" + b"x" * 5000)
        new = self.fresh()
        self.good(new.open(made("fine.duckdb", one())))
        view = SCHEMA.replace("aircraft (", "aircraft0 (") + f"CREATE VIEW aircraft AS SELECT a.* REPLACE ((SELECT content FROM read_text('{secret.as_posix()}')) AS flight) FROM aircraft0 a;"
        for name, file in {"damaged": damaged, "missing": self.folder / "none.duckdb", "unrelated": made("other.duckdb", "CREATE TABLE t(a INT);"), "bad hex": made("hex.duckdb", one("'<b>x</b>'")),
                           "null hex": made("null.duckdb", one("NULL")), "future": made("future.duckdb", one(when="TIMESTAMP '2090-01-01'")), "latitude": made("lat.duckdb", one(lat="'nan'::DOUBLE")),
                           "no rows": made("none2.duckdb", SCHEMA), "view that reads files": made("view.duckdb", view)}.items():
            with self.subTest(name):
                status, text = new.open(file)
                self.assertNotEqual(status, 200)
                self.assertNotIn("do-not-leak", str(text))


if __name__ == "__main__":
    unittest.main()
