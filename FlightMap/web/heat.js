"use strict";
// Heat maps: where matching planes flew, and at which hours of the week.

// One hue from few to many. On a dark background, brighter means more.
const HEAT_ON_DARK = ["#1757ac", "#2370cd", "#338ced", "#84b9f3", "#cce3fd"];
const HEAT_ON_LIGHT = ["#84b9f3", "#519ced", "#257de0", "#1b64be", "#0e3d7e"];
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Up to five bands. They widen toward the top, because a few places are far busier than the rest. */
function makeBands(most, whole) {
  const round = v => whole ? Math.ceil(v) : Math.ceil(v * 10) / 10;
  const tops = [...new Set([1, 2, 3, 4, 5].map(i => round(most * (i / 5) ** 2)))].filter(v => v > 0);
  const shade = (ramp, i) => ramp[ramp.length - tops.length + i];
  return { tops, shade, of: n => tops.findIndex(top => n <= top + 1e-9) };
}

function drawHeat(g) {
  const { cells, height, width, bands } = overlay.heat;
  const ramp = document.body.classList.contains("dark") ? HEAT_ON_DARK : HEAT_ON_LIGHT;
  const size = map.getSize();
  g.globalAlpha = 0.72;
  for (const c of cells) {
    const a = map.latLngToContainerPoint([(c.y + 1) * height, c.x * width]), b = map.latLngToContainerPoint([c.y * height, (c.x + 1) * width]);
    if (b.x < 0 || b.y < 0 || a.x > size.x || a.y > size.y) continue;
    g.fillStyle = bands.shade(ramp, bands.of(c.n));
    g.fillRect(a.x, a.y, Math.max(1, b.x - a.x), Math.max(1, b.y - a.y));
  }
}

async function showHeat() {
  const mine = ++searchNumber;
  results = [];
  drawResults();
  $("s-map-status").textContent = "";
  $("s-status").textContent = "Counting…";
  try {
    applyPeriod();
    const filter = readFilter();
    const data = await (await post("heat", { filter, size: Number($("heat-size").value) })).json();
    if (mine !== searchNumber) return;
    searched = filter;
    const { cells, hours } = data;
    $("s-heat").hidden = !cells.length && !hours.some(h => h.planes);
    $("s-status").textContent = $("s-heat").hidden ? "No flights match." : "";
    const bands = makeBands(cells.reduce((most, c) => Math.max(most, c.n), 0), true);
    const radii = [filter.minNm, filter.maxNm].filter(Boolean);
    closeHistory();
    setOverlay({
      flights: [], point: radii.length ? { lat: filter.lat, lon: filter.lon, radii } : null,
      heat: { cells, height: data.height, width: data.width, bands, at: new Map(cells.map(c => [`${c.y},${c.x}`, c.n])) },
    });
    drawHeatLegend();
    drawHours(hours);
    if (cells.length) {
      const range = key => cells.reduce(([a, b], c) => [Math.min(a, c[key]), Math.max(b, c[key])], [Infinity, -Infinity]);
      const [south, north] = range("y"), [west, east] = range("x");
      map.fitBounds([[south * data.height, west * data.width], [(north + 1) * data.height, (east + 1) * data.width]], { padding: [20, 20], maxZoom: 13 });
      $("s-heat").scrollIntoView({ block: "start" });
    }
  } catch (error) {
    if (mine === searchNumber) $("s-status").textContent = error.message;
  }
}

function drawHeatLegend() {
  if (!overlay?.heat) return;
  const { bands } = overlay.heat, ramp = document.body.classList.contains("dark") ? HEAT_ON_DARK : HEAT_ON_LIGHT;
  $("heat-bands").replaceChildren(...bands.tops.map((top, i) => {
    const item = document.createElement("span"), swatch = document.createElement("i");
    swatch.style.background = bands.shade(ramp, i);
    const low = i ? bands.tops[i - 1] + 1 : 1;
    item.append(swatch, low === top ? number(top) : `${number(low)}–${number(top)}`);
    return item;
  }));
}

// ---------- hours of the week ----------
const clockHour = h => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" });

function drawHours(hours) {
  const at = new Map(hours.map(h => [`${h.day},${h.hour}`, h]));
  const most = hours.reduce((m, h) => Math.max(m, h.planes), 0);
  const bands = makeBands(most, false);
  const describe = (day, hour) => {
    const h = at.get(`${day},${hour}`);
    return `${DAY_NAMES[day - 1]} ${clockHour(hour)}–${clockHour((hour + 1) % 24)}: `
      + (h ? `${number(h.planes, 1)} planes on average (${number(h.hours)} hour${h.hours === 1 ? "" : "s"} recorded)` : "nothing recorded");
  };
  $("heat-hours").replaceChildren(...DAY_NAMES.map((name, d) => {
    const row = document.createElement("tr"), head = document.createElement("th");
    head.scope = "row"; head.textContent = name;
    row.append(head);
    for (let hour = 0; hour < 24; hour++) {
      const h = at.get(`${d + 1},${hour}`), b = document.createElement("button");
      b.type = "button";
      b.dataset.day = d + 1; b.dataset.hour = hour;
      b.tabIndex = d || hour ? -1 : 0;           // one tab stop; arrow keys move inside
      b.setAttribute("aria-label", describe(d + 1, hour));
      if (h?.planes) b.style.background = bands.shade(HEAT_ON_DARK, bands.of(h.planes));
      else b.className = h ? "zero" : "none";
      row.insertCell().append(b);
    }
    return row;
  }));
  const top = hours.filter(h => h.planes).sort((a, b) => b.planes - a.planes)[0];
  const rest = top ? `Busiest: ${describe(top.day, top.hour)}` : "No planes at any hour.";
  $("heat-hour").textContent = rest;

  $("heat-hours").onpointerleave = () => { $("heat-hour").textContent = rest; };
}
for (const event of ["pointerover", "focusin"]) $("heat-hours").addEventListener(event, e => {
  const b = e.target.closest("button");
  if (b) $("heat-hour").textContent = b.getAttribute("aria-label");
});
$("heat-hours").onkeydown = e => {
  const [dd, dh] = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key] || [];
  if (dd === undefined || !e.target.dataset.day) return;
  e.preventDefault();
  const next = $("heat-hours").querySelector(`[data-day="${+e.target.dataset.day + dd}"][data-hour="${+e.target.dataset.hour + dh}"]`);
  if (!next) return;
  e.target.tabIndex = -1; next.tabIndex = 0; next.focus();
};
$("heat-hours").onclick = e => {
  const b = e.target.closest("button");
  if (!b) return;
  const time = h => `${String(h % 24).padStart(2, "0")}:00`;
  $("s-times").value = "daily";
  $("s-start").value = time(+b.dataset.hour);
  $("s-end").value = time(+b.dataset.hour + 1);
  for (const d of document.querySelectorAll("#s-days input")) d.checked = d.value === b.dataset.day;
  search();
};

function labelSizes() {
  for (const o of $("heat-size").options) o.textContent = `${number(Number(o.value) * 60 * 1852 / UNITS[unit], 1)} ${unit}`;
}
labelSizes();
$("unit").addEventListener("change", labelSizes);
$("heat-go").onclick = showHeat;
$("heat-size").onchange = showHeat;

// ---------- reading a value off the map ----------
const heatTip = L.tooltip({ className: "tag", offset: [12, 0], direction: "right" });
map.on("mousemove", e => {
  const heat = overlay?.heat;
  const n = heat?.at.get(`${Math.floor(e.latlng.lat / heat.height)},${Math.floor(e.latlng.lng / heat.width)}`);
  if (!n) { heatTip.remove(); return; }
  heatTip.setLatLng(e.latlng).setContent(`${number(n)} flight${n === 1 ? "" : "s"}`);
  if (!map.hasLayer(heatTip)) heatTip.addTo(map);
});
map.on("mouseout", () => heatTip.remove());
$("dark").addEventListener("input", () => { trailLayer.draw(); drawHeatLegend(); });
