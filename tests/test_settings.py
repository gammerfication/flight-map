"""The code behind the Settings window: finding, reading, checking and saving config.json."""
import json
import os
import shutil
import subprocess
import sys
import unittest

from support import ROOT, FakeReceiver, build_server, live_files, temp_folder

GOOD = {"ReceiverUrl": "http://receiver.test", "MapPort": 5178, "DataFolder": "data", "AircraftSeconds": 5, "StatsSeconds": 60,
        "DiagnosticsSeconds": 0, "ImportSeconds": 60, "KeepAwake": False}
ADDRESS = "http://receiver.test/skyaware/data"


def ask(*args):
    return subprocess.run([build_server(), "settings", *map(str, args)], capture_output=True, encoding="utf-8", timeout=60).stdout.strip()


class Settings(unittest.TestCase):
    def setUp(self):
        self.folder = temp_folder(type(self))
        self.file = self.folder / "config.json"

    def load(self):
        return json.loads(ask("load", self.file))

    def save(self, **changes):
        return ask("save", self.file, json.dumps(GOOD | changes))

    def test_saved_settings_can_be_read_again(self):
        changes = {"MapPort": 5200, "DataFolder": "my flights é", "AircraftSeconds": 2.5, "DiagnosticsSeconds": 840, "KeepAwake": True}
        self.save(**changes)
        now = self.load()
        self.assertEqual({k: now[k] for k in GOOD}, GOOD | changes | {"ReceiverUrl": ADDRESS})
        self.assertTrue(now["HasReceiver"])
        self.assertTrue((self.folder / "my flights é").is_dir())
        self.assertEqual(json.loads(self.file.read_text(encoding="utf-8"))["receiverUrl"], ADDRESS, "the collector reads the same file")

    def test_settings_edited_by_hand_are_shown_and_kept(self):
        self.file.write_text('{"note": "mine", "receiverUrl": "http://one.test/x", "keepAwake": true}', encoding="utf-8")
        now = self.load()
        self.assertEqual((now["ReceiverUrl"], now["KeepAwake"], now["MapPort"]), ("http://one.test/x", True, 5178))
        self.save()
        saved = json.loads(self.file.read_text(encoding="utf-8"))
        self.assertEqual((saved["note"], saved["receiverUrl"], saved["keepAwake"]), ("mine", ADDRESS, False))

    def test_example_file_asks_for_an_address(self):
        shutil.copy(ROOT / "config.example.json", self.file)
        now = self.load()
        self.assertFalse(now["HasReceiver"])
        self.assertEqual({k: now[k] for k in GOOD if k != "ReceiverUrl"}, {k: v for k, v in GOOD.items() if k != "ReceiverUrl"}, "the example holds the defaults")

    def test_broken_file(self):
        for text in '{"receiverUrl": ', "[]", '{"mapPort": "many"}', '{"mapPort": 1, "mapPort": 2}', '{"dataFolder": null}':
            with self.subTest(text):
                self.file.write_text(text, encoding="utf-8")
                self.assertTrue(ask("load", self.file).startswith("Refused: "))
        self.file.write_text("oops", encoding="utf-8")
        self.save()
        self.assertEqual((self.folder / "config.json.old").read_text(encoding="utf-8"), "oops")
        self.assertEqual(self.load()["ReceiverUrl"], ADDRESS)

    def test_bad_values_change_nothing(self):
        self.save()
        before = self.file.read_bytes()
        (self.folder / "a file").touch()
        for bad in {"MapPort": 80}, {"AircraftSeconds": 0}, {"StatsSeconds": -1}, {"ImportSeconds": 9999}, {"DiagnosticsSeconds": 5}, {"DataFolder": " "}, {"DataFolder": "a file"}, {"ReceiverUrl": ""}:
            with self.subTest(bad):
                self.assertTrue(self.save(**bad).startswith("Refused: "))
        self.assertEqual(self.file.read_bytes(), before)

    def test_addresses(self):
        for typed in "receiver.test", " receiver.test/ ", "http://receiver.test/skyaware/", "http://receiver.test/skyaware/index.html", "http://receiver.test/skyaware/data/aircraft.json?x=1", ADDRESS:
            with self.subTest(typed):
                self.assertEqual(ask("address", typed), ADDRESS)
        self.assertEqual(ask("address", "receiver.test:8080"), "http://receiver.test:8080/skyaware/data")
        self.assertEqual(ask("address", "https://receiver.test/tar1090/data/"), "https://receiver.test/tar1090/data")
        for typed in " ", "http://RECEIVER-IP/skyaware/data", "ftp://receiver.test", "two words", "http://me:secret@receiver.test", "file:///c:/x":
            with self.subTest(typed):
                self.assertTrue(ask("address", typed).startswith("Refused: "))

    def test_trying_a_receiver(self):
        receiver = FakeReceiver()
        self.addCleanup(receiver.close)
        self.assertIn("no plane data (error 404)", ask("try", receiver.url))
        receiver.files = live_files()
        self.assertIn("hears 4 planes", ask("try", receiver.url))
        receiver.files["aircraft"] = ["something else"]
        self.assertIn("doesn't look like a receiver", ask("try", receiver.url))
        self.assertIn("Nothing answered", ask("try", "http://127.0.0.1:9/skyaware/data"))

    def test_where_the_file_goes(self):
        app, kept = self.folder / "project" / "bin" / "app", self.folder / "kept"
        app.mkdir(parents=True)
        kept.mkdir()
        self.assertEqual(ask("find", app, kept), str(kept / "config.json"))
        (app / "collector.py").touch()
        self.assertEqual(ask("find", f"{app}\\", kept), str(kept / "config.json"), "a downloaded app can be replaced without losing it")
        (app / "collector.py").unlink()
        (self.folder / "project" / "collector.py").touch()
        self.assertEqual(ask("find", app, kept), str(self.folder / "project" / "config.json"), "where the collector looks")
        self.file.write_text("{}")
        self.assertEqual(ask("find", app, kept), str(self.file), "one that exists is used")

    def test_the_downloaded_collector_finds_its_own_files(self):
        app, local = self.folder / "app", self.folder / "local"
        (local / "FlightMap").mkdir(parents=True)
        app.mkdir()
        for name in "collector.py", "schema.sql":
            shutil.copy(ROOT / name, app)

        def found():
            code = f"import sys; sys.path.insert(0, {str(app)!r}); import collector; print(collector.default_config()); print(collector.find_duckdb())"
            return subprocess.run([sys.executable, "-B", "-c", code], capture_output=True, text=True, env=os.environ | {"LOCALAPPDATA": str(local)}).stdout.split("\n")[:2]

        (app / "duckdb.exe").touch()
        self.assertEqual(found(), [str(app / "config.json"), str(app / "duckdb.exe")])
        (local / "FlightMap" / "config.json").touch()
        self.assertEqual(found()[0], str(local / "FlightMap" / "config.json"))
        (app / "config.json").touch()
        self.assertEqual(found()[0], str(app / "config.json"))


if __name__ == "__main__":
    unittest.main()
