"""Makes FlightMap/web/sample.flights.json, the made-up flights behind "Try a sample".

You only need this to change the sample. It also shows how another program can
write a share file; the README describes the format.
"""
import json
import math
from datetime import datetime, timezone
from pathlib import Path

OUTPUT = Path(__file__).parent / "FlightMap" / "web" / "sample.flights.json"
LAT, LON = 42.941, -122.106  # Crater Lake, Oregon: the origin for distances below
START = datetime(2026, 6, 20, 17, 0, tzinfo=timezone.utc).timestamp()
STEP = 5  # seconds between positions
METRES_PER_DEGREE = 111_320
KNOT = 0.514444  # metres per second

# A path is a list of (metres east, metres north, altitude in feet, speed in knots).


def arc(x, y, radius, first, last, altitude, speed):
    """Part of a circle around x, y. Angles are compass degrees; increasing is clockwise."""
    count = max(2, round(abs(last - first) / 5))
    angles = [math.radians(first + (last - first) * i / count) for i in range(count + 1)]
    return [(x + radius * math.sin(a), y + radius * math.cos(a), altitude, speed) for a in angles]


def fly(path, begin):
    """Moves along a path, giving a share file point every STEP seconds."""
    places, time = [], 0.0  # (time, east, north, altitude) at each corner
    for i, (x, y, altitude, speed) in enumerate(path):
        if i:
            before = path[i - 1]
            time += math.dist((x, y), before[:2]) / ((speed + before[3]) / 2 * KNOT)
        places.append((time, x, y, altitude))

    def at(t):
        i = next((i for i in range(1, len(places)) if places[i][0] >= t), len(places) - 1)
        a, b = places[i - 1], places[i]
        part = min(1, (t - a[0]) / (b[0] - a[0]))
        return [a[k] + (b[k] - a[k]) * part for k in (1, 2, 3)]

    points = []
    for n in range(int(time // STEP)):
        t = n * STEP
        (x, y, altitude), (x2, y2, altitude2) = at(t), at(t + STEP)
        points.append([
            START + begin + t,
            round(LAT + y / METRES_PER_DEGREE, 5),
            round(LON + x / METRES_PER_DEGREE / math.cos(math.radians(LAT)), 5),
            round(altitude / 25) * 25,
            False,
            round(math.dist((x, y), (x2, y2)) / STEP / KNOT),
            round(math.degrees(math.atan2(x2 - x, y2 - y)) % 360),
            round((altitude2 - altitude) / STEP * 60 / 64) * 64,
            None,
        ])
    return points


helicopter = [
    (-4000, -14000, 7500, 100), (-4000, -3000, 9200, 90),
    *arc(0, 0, 4000, -90, 270, 9200, 75),        # once around the lake
    *arc(-3300, 0, 700, -90, 1350, 8400, 50),    # four times around Wizard Island
    *arc(-3300, 0, 700, 1350, 1530, 8400, 50),   # and half a turn more, to face south
    (-2600, -14000, 7500, 100),
]
flights = [
    ("~000001", "HELO1", "A7", fly(helicopter, 0)),
    ("~000002", "LIGHT1", "A1", fly([(-12500, 7000, 10500, 115), (12500, 3000, 11500, 115)], 300)),
    ("~000003", "JET1", "A3", fly([(5000, -16000, 36000, 450), (9000, 16000, 36000, 450)], 420)),
    ("~000004", "JET2", "A5", fly([(-11000, 16000, 33000, 430), (12500, -14000, 28000, 420)], 1100)),
]
share = {
    "format": "flight-map-share",
    "version": 1,
    "title": "Sample: Crater Lake tour (made up)",
    "note": "These flights are invented, so you can try a replay.\n\n"
            "A helicopter flies once around Crater Lake in Oregon, then circles Wizard Island four times. "
            "A light plane and two jets pass by.\n\n"
            "Press Play. Click a plane for its details, drag the slider to jump, or change the speed at the bottom.",
    "columns": ["time", "lat", "lon", "altitude_ft", "on_ground", "ground_speed_kt", "heading_deg", "climb_ft_min", "squawk"],
    "flights": [{"hex": h, "flight": f, "category": c, "points": p} for h, f, c, p in flights],
}
if __name__ == "__main__":
    OUTPUT.write_text(json.dumps(share, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    print(f"Wrote {sum(len(f[3]) for f in flights)} positions to {OUTPUT}")
