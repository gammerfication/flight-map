"""Runs page_checks.js inside the real map page, in a hidden Microsoft Edge window."""
import json
import os
import re
import shutil
import struct
import subprocess
import time
import unittest
from datetime import datetime
from pathlib import Path

from support import LOCAL, ROOT, WINTER, FakeReceiver, Server, live_files, make_history, temp_folder

EDGE = next((p for p in (Path(os.environ.get(v, "")) / "Microsoft" / "Edge" / "Application" / "msedge.exe" for v in ("ProgramFiles(x86)", "ProgramFiles")) if p.is_file()), None)
COLLECT_ERRORS = """window.pageErrors = [];
addEventListener("error", e => pageErrors.push(e.message || "failed to load"));
addEventListener("unhandledrejection", e => pageErrors.push(String(e.reason?.stack ?? e.reason)));
"""


@unittest.skipUnless(EDGE, "Microsoft Edge was not found, so the page was NOT tested")
class Page(unittest.TestCase):
    def test_page(self):
        folder = temp_folder(type(self))
        midnight = datetime.now(LOCAL).replace(hour=0, minute=0, second=0, microsecond=0)
        make_history(folder / "data", int(midnight.timestamp()) - 4 * 86400)

        # A copy of the page, with the checks added.
        web = folder / "web"
        shutil.copytree(ROOT / "FlightMap" / "web", web)
        (web / "collect_errors.js").write_text(COLLECT_ERRORS)
        shutil.copy(Path(__file__).with_name("page_checks.js"), web)
        page = (web / "index.html").read_text(encoding="utf-8")
        page = page.replace("</head>", '<script src="collect_errors.js"></script></head>').replace("</body>", '<script src="page_checks.js"></script></body>')
        (web / "index.html").write_text(page, encoding="utf-8")

        share = folder / "tricky.flights.json"
        points = [[WINTER + i * 5, 51.5 + i / 1000, -0.1, 1200, False, 80, 0, 0, "1200"] for i in range(100)]
        points += [[WINTER + 8 * 3600 + i * 5, 51.5 + i / 1000, -0.2, 1200, False, 80, 0, 0, "1200"] for i in range(100)]
        share.write_text(json.dumps({"format": "flight-map-share", "version": 1, "title": "Tricky <img src=x onerror=window.injected=1>", "note": "<b>Plain</b> text",
                                     "flights": [{"hex": "ae9999", "flight": "TRICKY", "category": "A7", "points": points}]}))

        receiver = FakeReceiver()
        self.addCleanup(receiver.close)
        receiver.files = live_files()
        server = Server(folder / "data", receiver.url, web)
        self.addCleanup(server.close)
        server.next_file(share)

        # The map background is blocked, so the test makes no internet requests.
        edge = subprocess.Popen([str(EDGE), "--headless=new", "--disable-gpu", "--no-first-run", "--window-size=1300,1000", f"--user-data-dir={folder / 'edge'}",
                                 "--enable-logging", f"--log-file={folder / 'edge.log'}",
                                 "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost", server.address], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            limit = time.monotonic() + 90
            results = None
            while not results and time.monotonic() < limit:
                time.sleep(0.5)
                results = server.call("saved")[1].get("testResults")
        finally:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(edge.pid)], capture_output=True)
            edge.wait()
        if not results:
            log = (folder / "edge.log").read_text(encoding="utf-8", errors="replace") if (folder / "edge.log").exists() else ""
            steps = [line for line in log.splitlines() if "CONSOLE" in line]
            self.fail("the page never finished its checks. Its last messages:\n" + ("\n".join(steps[-8:]) or "none, so it may not have opened"))
        for result in results:
            with self.subTest(result["name"]):
                self.assertTrue(result["good"], result["detail"])
        self.assertGreaterEqual(len(results), 23)


class Icon(unittest.TestCase):
    def test_icon(self):
        """The app uses icon.ico, and it holds a sharp picture for each size Windows asks for."""
        self.assertIn("<ApplicationIcon>icon.ico</ApplicationIcon>", (ROOT / "FlightMap" / "FlightMap.csproj").read_text(encoding="utf-8"))
        data = (ROOT / "FlightMap" / "icon.ico").read_bytes()
        sizes = set()
        for i in range(struct.unpack_from("<HHH", data)[2]):
            width, _, _, _, _, _, length, start = struct.unpack_from("<BBBBHHII", data, 6 + 16 * i)
            picture = data[start:start + length]
            self.assertTrue(picture.startswith(b"\x89PNG"))
            self.assertEqual(struct.unpack_from(">II", picture, 16), (width or 256,) * 2)
            sizes.add(width or 256)
        self.assertLessEqual({16, 24, 32, 48, 256}, sizes)


class Links(unittest.TestCase):
    def test_menu_links_lead_to_a_part_of_the_readme(self):
        window = (ROOT / "FlightMap" / "MainWindow.xaml.cs").read_text(encoding="utf-8")
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        parts = {re.sub(r"[^\w -]", "", h.lower()).replace(" ", "-") for h in re.findall(r"^#+ (.+)$", readme, re.M)} | {"readme"}
        links = re.findall(r'Visit\("#([\w-]+)"\)', window)
        self.assertEqual(len(links), 3)
        funding = (ROOT / ".github" / "FUNDING.yml").read_text(encoding="utf-8")
        self.assertIn("https://ko-fi.com/" + re.search(r"^ko_fi: (\S+)$", funding, re.M)[1] + ")", readme, "both say the same place")
        self.assertLessEqual(set(links + re.findall(r"\]\(#([\w-]+)\)", readme)), parts)


if __name__ == "__main__":
    unittest.main()
