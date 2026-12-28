"use strict";

const $ = id => document.getElementById(id);
const POLL_MS = 2000;
const STALE_S = 60;             // hide planes not heard from for this long
const KEEP_S = 3 * 3600;        // how much history to hold in memory
const FRAME_GAP_S = 5;          // spacing of live frames kept for replay

let receiver = null;
// A store holds frames [{now, aircraft}] and tracks hex -> [{t, lat, lon, alt}], oldest first.
const liveStore = { frames: [], tracks: new Map(), step: 0 };
let archive = null;             // the period loaded from the database, when viewing history
const store = () => archive || liveStore;
let latest = null;              // newest live snapshot
let overlay = null;             // search results on the map: {flights, step, point, chosen}, plus "heat" for a heat map
let live = true, playing = false, viewTime = 0;
let selected = null;
let sort = { key: "dist", up: true };
let rate = null;

// ---------- helpers ----------
const UNITS = { mi: 1609.344, nm: 1852, km: 1000 };   // metres in each
let unit = localStorage.getItem("unit") in UNITS ? localStorage.getItem("unit") : "mi";

/** Calls the app's own server. The header proves the request is from this page. */
const api = async (path, options = {}) => {
  const reply = await fetch(`api/${path}`, { ...options, headers: { "X-Flight-Map": "1" } });
  if (!reply.ok) throw new Error(await reply.text() || "Could not read the saved data.");
  return reply;
};
const load = async name => {
  const reply = await fetch(`data/${name}.json`);
  if (!reply.ok) throw new Error(`${name}: ${reply.status}`);
  return reply.json();
};
const altitude = a => a.alt_baro === "ground" ? 0 : a.alt_baro ?? a.alt_geom ?? null;
const nameOf = a => (a.flight || "").trim() || a.hex.toUpperCase();
const color = alt => alt == null ? "#9aa7b1"
  : `hsl(${Math.round(20 + Math.min(Math.max(alt, 0), 40000) / 40000 * 280)} 85% 58%)`;
const number = (v, digits = 0) => v == null ? "–"
  : v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });

function distanceFromReceiver(lat, lon) {
  if (receiver?.lat == null) return null;
  return map.distance([receiver.lat, receiver.lon], [lat, lon]) / UNITS[unit];
}

function lastIndexAtOrBefore(list, key, t) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid][key] <= t) lo = mid + 1; else hi = mid; }
  return lo - 1;
}

// Saved periods are thinned out, so allow longer gaps between their points.
const allow = seconds => Math.max(seconds, store().step * 2.5);

function say(text) { $("message").textContent = text || ""; $("message").hidden = !text; }

// ---------- map ----------
const map = L.map("map", { zoomControl: true }).setView([39, -98], 4);   // until the receiver says where it is
map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank">Leaflet</a>');
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 18,
  attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors',
}).addTo(map);

// The map also changes size when the replay bar opens or closes.
new ResizeObserver(() => map.invalidateSize({ pan: false })).observe(map.getContainer());

// Trails are drawn on one canvas, which stays fast with thousands of segments.
const TrailLayer = L.Layer.extend({
  onAdd(m) {
    this.canvas = L.DomUtil.create("canvas", "leaflet-zoom-hide", m.getPane("overlayPane"));
    this.canvas.style.pointerEvents = "none";
    m.on("moveend zoomend resize", this.draw, this);
  },
  onRemove(m) { this.canvas.remove(); m.off("moveend zoomend resize", this.draw, this); },
  draw() {
    const size = map.getSize(), dpr = window.devicePixelRatio || 1, c = this.canvas;
    L.DomUtil.setPosition(c, map.containerPointToLayerPoint([0, 0]));
    c.width = size.x * dpr; c.height = size.y * dpr;
    c.style.width = size.x + "px"; c.style.height = size.y + "px";
    const g = c.getContext("2d");
    g.scale(dpr, dpr);
    g.lineCap = "round";
    if (overlay) { if (overlay.heat) drawHeat(g); else drawOverlay(g); return; }
    if (archive?.source) drawRoutes(g);
    const mode = $("trails").value;
    for (const a of shown) {
      if (!a.pos) continue;
      const chosen = a.hex === selected;
      if (mode === "0" || (mode === "sel" && !chosen)) continue;
      const since = mode === "sel" || chosen ? -Infinity : viewTime - Number(mode) * 60;
      const points = store().tracks.get(a.hex) || [];
      g.lineWidth = chosen ? 3.5 : 1.8;
      g.globalAlpha = chosen ? 1 : 0.65;
      let before = null;
      for (const p of [...points.filter(p => p.t >= since && p.t < viewTime), { ...a.pos, t: viewTime, alt: a.alt }]) {
        const xy = map.latLngToContainerPoint([p.lat, p.lon]);
        // A long silence means we did not see the path, so leave a gap.
        if (before && p.t - before.t < allow(180)) {
          g.strokeStyle = color(p.alt);
          g.beginPath(); g.moveTo(before.x, before.y); g.lineTo(xy.x, xy.y); g.stroke();
        }
        before = { x: xy.x, y: xy.y, t: p.t };
      }
    }
  },
});
const MOST_ROUTE_POINTS = 20000;  // more would slow the replay down
/** Draws the whole routes of a shared file in white, so it is clear where to look before playing. */
function drawRoutes(g) {
  if (archive.points > MOST_ROUTE_POINTS) return;
  g.beginPath();
  for (const points of archive.tracks.values()) {
    let before = null;
    for (const p of points) {
      const xy = map.latLngToContainerPoint([p.lat, p.lon]);
      if (before && p.t - before.t < allow(180)) g.lineTo(xy.x, xy.y); else g.moveTo(xy.x, xy.y);
      before = p;
    }
  }
  // A dark edge keeps the line clear of roads on both the light and dark map.
  g.globalAlpha = 0.5; g.lineWidth = 5; g.strokeStyle = "#10181f"; g.stroke();
  g.globalAlpha = 0.75; g.lineWidth = 1.8; g.strokeStyle = "#fff"; g.stroke();
}

/** Draws every search result at once, joining stretches of similar altitude to stay fast. */
function drawOverlay(g) {
  const gap = Math.max(180, overlay.step * 2.5);
  const track = f => {
    const strong = f.id === overlay.chosen;
    g.lineWidth = strong ? 4 : 1.8;
    g.globalAlpha = strong ? 1 : overlay.chosen == null ? 0.75 : 0.35;
    let before = null, band = null;
    for (const p of f.points) {
      const xy = map.latLngToContainerPoint([p.lat, p.lon]);
      if (before && p.t - before.t < gap) {
        const next = p.alt == null ? -1 : Math.round(p.alt / 1000);
        if (next !== band) {
          if (band != null) g.stroke();
          band = next;
          g.strokeStyle = color(p.alt);
          g.beginPath(); g.moveTo(before.x, before.y);
        }
        g.lineTo(xy.x, xy.y);
      } else if (band != null) { g.stroke(); band = null; }
      if (!before && f.points.length === 1) { g.fillStyle = color(p.alt); g.beginPath(); g.arc(xy.x, xy.y, 3, 0, 7); g.fill(); }
      before = { x: xy.x, y: xy.y, t: p.t };
    }
    if (band != null) g.stroke();
    if (before && (strong || $("labels").checked)) {
      g.globalAlpha = 1; g.font = "12px Segoe UI, sans-serif"; g.lineWidth = 3; g.strokeStyle = "#10181f"; g.fillStyle = "#fff";
      g.strokeText(f.name, before.x + 7, before.y + 4); g.fillText(f.name, before.x + 7, before.y + 4);
    }
  };
  for (const f of overlay.flights) if (f.id !== overlay.chosen) track(f);
  for (const f of overlay.flights) if (f.id === overlay.chosen) track(f);
}

const circles = L.layerGroup().addTo(map);
function setOverlay(next) {
  overlay = next;
  circles.clearLayers();
  if (overlay) { playing = false; selected = null; }
  for (const nm of overlay?.point?.radii || [])
    L.circle(overlay.point, { radius: nm * 1852, color: "#ffb000", weight: 2, dashArray: "6 6", fill: false, interactive: false }).addTo(circles);
  render();
}
/** Leaves the search results without redrawing; the caller does that. */
function leaveOverlay() { overlay = null; circles.clearLayers(); }

const trailLayer = new TrailLayer();
const markers = new Map();

function planeIcon(a) {
  // With no heading, a circle avoids suggesting a direction.
  const shape = a.track == null ? '<circle cx="12" cy="12" r="5"/>'
    : '<path d="M12 1.5c1 0 1.6 1.3 1.6 3v4.2l8.4 5v2.2l-8.4-2.5v4.7l2.5 2v1.7L12 20.7l-4.1 1.1v-1.7l2.5-2v-4.7L2 15.9v-2.2l8.4-5V4.500c0-1.700.6-3 1.600-3z"/>';
  return L.divIcon({
    className: "plane" + (a.hex === selected ? " selected" : ""), iconSize: [26, 26],
    html: `<svg viewBox="0 0 24 24" fill="${color(a.alt)}" style="transform:rotate(${Number(a.track) || 0}deg)">${shape}</svg>`,
  });
}

function drawMarkers() {
  const keep = new Set();
  const labels = $("labels").checked;
  for (const a of shown) {
    if (!a.pos) continue;
    keep.add(a.hex);
    const look = [Math.round(a.track ?? -1), color(a.alt), a.hex === selected].join();
    let m = markers.get(a.hex);
    if (!m) {
      m = L.marker(a.pos, { icon: planeIcon(a), keyboard: false }).addTo(map);
      m.on("click", () => select(a.hex));
      markers.set(a.hex, m);
    } else {
      m.setLatLng(a.pos);
      if (m.look !== look) m.setIcon(planeIcon(a));
    }
    m.look = look;
    const text = document.createElement("span");
    text.textContent = `${nameOf(a)}  ${number(a.alt)}`;
    const airline = airlineName(airlineCode(a.flight));
    if (airline && !labels) text.textContent += `  ${airline}`;
    if (m.permanent !== labels) {
      m.unbindTooltip();
      m.bindTooltip(text, { permanent: labels, direction: "right", offset: [12, 0], className: "tag" });
      m.permanent = labels;
    } else m.setTooltipContent(text);
    m.setZIndexOffset(a.hex === selected ? 1000 : 0);
  }
  for (const [hex, m] of markers) if (!keep.has(hex)) { m.remove(); markers.delete(hex); }
}

// ---------- data ----------
function addPoint(tracks, a, now) {
  if (a.lat == null) return;
  const t = now - (a.seen_pos || 0);
  let list = tracks.get(a.hex);
  if (!list) tracks.set(a.hex, list = []);
  const last = list[list.length - 1];
  if (last && (t - last.t < 3 || (last.lat === a.lat && last.lon === a.lon))) return;
  list.push({ t, lat: a.lat, lon: a.lon, alt: altitude(a) });
}

function remember(snap) {
  const { frames, tracks } = liveStore;
  for (const a of snap.aircraft) addPoint(tracks, a, snap.now);
  if (!frames.length || snap.now - frames[frames.length - 1].now >= FRAME_GAP_S) frames.push(snap);
  if (frames[0].now < snap.now - KEEP_S - 300) {
    const cut = snap.now - KEEP_S;
    liveStore.frames = frames.filter(f => f.now >= cut);
    for (const [hex, list] of tracks) {
      const rest = list.filter(p => p.t >= cut);
      if (rest.length) tracks.set(hex, rest); else tracks.delete(hex);
    }
  }
}

/** Where a plane was at time t, estimated between two known points. */
function positionAt(hex, t, plane) {
  const list = store().tracks.get(hex);
  const i = list ? lastIndexAtOrBefore(list, "t", t) : -1;
  if (i < 0) return plane.lat == null ? null : { lat: plane.lat, lon: plane.lon };
  const p = list[i], q = list[i + 1];
  if (q && q.t - p.t < allow(90)) {
    const f = (t - p.t) / (q.t - p.t);
    return { lat: p.lat + (q.lat - p.lat) * f, lon: p.lon + (q.lon - p.lon) * f };
  }
  return t - p.t <= Math.max(STALE_S, store().step * 1.5) ? { lat: p.lat, lon: p.lon } : null;
}

/** While one flight is played alone: its plane, and those of any flights ticked in the results. Otherwise null. */
const onlyPlanes = () => archive?.flight && $("h-only").checked
  ? new Set([archive.flight, ...results.filter(f => f.ticked)].map(f => f.hex)) : null;

let current = [], shown = [];
function buildCurrent() {
  if (overlay) { current = []; return; }
  const { frames } = store();
  const snap = live ? latest : frames[Math.max(0, lastIndexAtOrBefore(frames, "now", viewTime))];
  if (!snap) { current = []; return; }
  const only = onlyPlanes();
  // Saved frames already leave out planes that had gone quiet.
  current = snap.aircraft.filter(a => !only || only.has(a.hex)).filter(a => archive || (a.seen ?? 0) <= STALE_S).map(a => {
    const pos = live
      ? (a.lat != null && (a.seen_pos ?? 0) <= STALE_S ? { lat: a.lat, lon: a.lon } : null)
      : positionAt(a.hex, viewTime, a);
    return { ...a, alt: altitude(a), pos, dist: pos ? distanceFromReceiver(pos.lat, pos.lon) : null };
  });
}

function applyFilters() {
  const text = $("f-text").value.trim().toLowerCase();
  const limit = id => $(id).value === "" ? null : Number($(id).value);
  const min = limit("f-min"), max = limit("f-max"), far = limit("f-dist"), onMap = $("f-pos").checked;
  shown = current.filter(a =>
    (!text || `${a.flight || ""} ${a.hex} ${a.squawk || ""} ${airlineName(airlineCode(a.flight)) ?? ""}`.toLowerCase().includes(text)) &&
    liveAirlines.wants(airlineCode(a.flight)) &&
    (min == null || (a.alt != null && a.alt >= min)) &&
    (max == null || (a.alt != null && a.alt <= max)) &&
    (far == null || (a.dist != null && a.dist <= far)) &&
    (!onMap || a.pos));
  const value = a => sort.key === "name" ? nameOf(a) : a[sort.key];
  shown.sort((a, b) => {
    const x = value(a), y = value(b);
    if (x == null || y == null) return (x == null) - (y == null) || a.hex.localeCompare(b.hex);
    const order = typeof x === "string" ? x.localeCompare(y) : x - y;
    return (sort.up ? order : -order) || a.hex.localeCompare(b.hex);
  });
}

// ---------- side panel ----------
const liveAirlines = new AirlineList($("f-airline"), () => render());

function drawTable() {
  const rows = shown.map(a => {
    const row = document.createElement("tr");
    row.dataset.hex = a.hex;
    row.className = (a.hex === selected ? "selected " : "") + (a.pos ? "" : "nopos");
    const cells = [nameOf(a), a.alt_baro === "ground" ? "ground" : number(a.alt), number(a.gs), number(a.dist, 1), a.squawk || "–"];
    cells.forEach((text, i) => {
      const cell = row.insertCell();
      if (i === 0) {
        const dot = document.createElement("span");
        dot.className = "dot"; dot.style.background = color(a.alt);
        cell.append(dot);
      }
      cell.append(text);
    });
    return row;
  });
  $("rows").replaceChildren(...rows);
  $("empty").hidden = rows.length > 0;
  $("empty").textContent = overlay ? "The map is showing search results. Press Live to see planes now." : "No planes match.";
  for (const b of document.querySelectorAll("th button")) {
    const on = b.dataset.sort === sort.key;
    b.setAttribute("aria-pressed", on);
    b.parentElement.setAttribute("aria-sort", on ? (sort.up ? "ascending" : "descending") : "none");
  }
}

function drawDetails() {
  const a = current.find(x => x.hex === selected);
  $("details").hidden = !selected;
  if (!selected) return;
  const code = airlineCode(a?.flight);
  $("d-title").textContent = a ? nameOf(a) : selected.toUpperCase();
  const vertical = a?.baro_rate ?? a?.geom_rate;
  const fields = !a ? [["Status", "Not in range at this time"]] : [
    ["Hex", a.hex.toUpperCase()], ["Squawk", a.squawk || "–"],
    ["Altitude", a.alt_baro === "ground" ? "On ground" : `${number(a.alt)} ft`], ["Climb", vertical == null ? "–" : `${number(vertical)} ft/min`],
    ["Speed", `${number(a.gs)} kt`], ["Heading", a.track == null ? "–" : `${number(a.track)}°`],
    ["Distance", a.dist == null ? "–" : `${number(a.dist, 1)} ${unit}`], ["Signal", `${number(a.rssi, 1)} dBFS`],
    ...(code ? [["Airline", airlineName(code) ?? code]] : []),
    ["Set altitude", a.nav_altitude_mcp == null ? "–" : `${number(a.nav_altitude_mcp)} ft`], ["Messages", number(a.messages)],
  ];
  // These two are not saved in the database.
  const known = archive ? fields.filter(([k]) => k !== "Set altitude" && k !== "Messages") : fields;
  $("d-fields").replaceChildren(...known.flatMap(([k, v]) => {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = k; dd.textContent = v;
    return [dt, dd];
  }));
}

function render() {
  buildCurrent();
  liveAirlines.offer(new Set(current.map(a => airlineCode(a.flight)).filter(Boolean)));
  applyFilters();
  drawMarkers();
  trailLayer.draw();
  drawTable();
  drawDetails();
  const placed = current.filter(a => a.pos);
  $("n-total").textContent = current.length;
  $("n-map").textContent = placed.length;
  $("n-rate").textContent = live && rate != null ? number(rate) : "–";
  $("n-far").textContent = placed.length && receiver?.lat != null ? number(Math.max(...placed.map(a => a.dist ?? 0))) : "–";
  const { frames } = store();
  if (frames.length) {
    $("slider").min = Math.floor(archive ? archive.from : frames[0].now);
    $("slider").max = Math.ceil(archive ? archive.to : latest ? latest.now : frames[frames.length - 1].now);
    $("slider").value = viewTime;
  }
  $("clock").textContent = viewTime ? new Date(viewTime * 1000).toLocaleString() : "Loading…";
  if (overlay) $("clock").textContent = overlay.heat ? "Heat map" : "Search results";
  $("legend").hidden = !!overlay?.heat;
  $("heat-legend").hidden = !overlay?.heat;
  $("live").classList.toggle("on", live && !overlay);
  $("h-open").classList.toggle("on", !!archive);
  $("h-only-box").hidden = !archive?.flight;
  $("h-only-text").textContent = results.some(f => f.ticked && f.hex !== archive?.flight?.hex) ? "Only this and ticked flights" : "Only this flight";
  $("play").textContent = playing ? "Pause" : "Play";
  drawStory();
}

function select(hex) {
  selected = selected === hex ? null : hex;
  render();
}

// ---------- live and replay ----------
const goHome = () => map.setView([receiver.lat, receiver.lon], 8);
function goLive() {
  const returning = archive || overlay;
  leaveOverlay(); closeHistory();
  live = true; playing = false;
  if (latest) viewTime = latest.now;
  render();
  // A shared file can be far away. Come back if no live plane is in view.
  if (returning && receiver?.lat != null && !shown.some(a => a.pos && map.getBounds().contains(a.pos))) goHome();
}
function goTo(t) { leaveOverlay(); live = false; viewTime = t; render(); }

/** In a shared file, jumps over time when no plane was seen. */
function skipEmpty(t) {
  const { frames } = archive;
  let i = Math.max(0, lastIndexAtOrBefore(frames, "now", t));
  if (frames[i].aircraft.length) return t;
  while (i < frames.length && !frames[i].aircraft.length) i++;
  return i < frames.length ? frames[i].now : archive.to;
}

/** Picks a speed that plays this many seconds in about a minute or two. */
function fitSpeed(seconds) {
  const speeds = [...$("speed").options].map(o => Number(o.value));
  $("speed").value = String(speeds.filter(s => seconds / s >= 45).at(-1) ?? speeds[0]);
}

let lastTick = 0, timer = 0;
function tick() {
  if (!playing) return;
  // About 10 redraws a second, using real elapsed time so the speed stays true.
  const at = performance.now();
  const step = Math.min((at - lastTick) / 1000, 2) * Number($("speed").value);
  lastTick = at;
  if (archive && viewTime + step >= archive.to) {
    // One flight stops at its end. Only a very long one needs loading in parts.
    if (archive.flight?.to > archive.to) playFlight(archive.flight, archive.to);
    // Otherwise carry on into the next saved period, skipping any time with no data.
    else if (archive.next != null && !archive.flight) showHistory(later(), archive.to - archive.from, true, archive.source);
    else { playing = false; goTo(archive.to); }
    return;
  }
  if (!archive && latest && viewTime + step >= latest.now) { goLive(); return; }
  goTo(archive?.source ? skipEmpty(viewTime + step) : viewTime + step);
  timer = setTimeout(tick, 100);
}

$("live").onclick = goLive;
$("play").onclick = () => {
  if (playing) { playing = false; render(); return; }
  if (overlay?.flights?.length) { playResult(); return; }   // not the past hour, which has nothing to do with the search
  leaveOverlay();
  const { frames } = store();
  if (!frames.length) return;
  if (live) { live = false; viewTime = frames[0].now; }
  else if (archive && viewTime >= archive.to) viewTime = archive.begin ?? archive.from;
  playing = true;
  lastTick = performance.now();
  render();
  clearTimeout(timer);
  timer = setTimeout(tick, 100);
};
$("slider").oninput = e => { playing = false; goTo(Number(e.target.value)); };
for (const id of ["f-text", "f-min", "f-max", "f-dist", "f-pos", "trails", "labels", "h-only"]) $(id).oninput = render;
$("f-clear").onclick = () => {
  for (const id of ["f-text", "f-min", "f-max", "f-dist"]) $(id).value = "";
  $("f-pos").checked = false;
  liveAirlines.value = "";
  render();
};
$("dark").oninput = e => document.body.classList.toggle("dark", e.target.checked);
$("d-close").onclick = () => select(selected);
$("rows").onclick = e => {
  const hex = e.target.closest("tr")?.dataset.hex;
  if (!hex) return;
  select(hex);
  const a = current.find(x => x.hex === hex);
  if (selected && a?.pos && !map.getBounds().contains(a.pos)) map.panTo(a.pos);
};
for (const b of document.querySelectorAll("th button")) b.onclick = () => {
  sort = { key: b.dataset.sort, up: sort.key === b.dataset.sort ? !sort.up : true };
  render();
};

// ---------- saved history ----------
let request = 0;                // newest history request; older replies are ignored

/** Extra seconds loaded before a period, so planes already in range show from the start. */
const leadIn = step => Math.ceil(STALE_S / step) * step;

/** Turns the CSV of thinned-out rows into the same frames and tracks the live view uses. */
function buildArchive(csv, from, to, step) {
  const frames = [], tracks = new Map(), seen = new Map();
  const lines = csv.split(/\r?\n/);
  const number = v => v === "" || v === undefined ? null : Number(v);
  const keep = Math.max(STALE_S, step * 1.5);
  const start = from - leadIn(step);
  let row = 1, rows = 0;        // line 0 is the header
  for (let slot = 0; slot < Math.ceil((to - start) / step); slot++) {
    const now = Math.min(start + (slot + 1) * step, to);
    for (; row < lines.length && lines[row] && Number(lines[row].split(",", 1)[0]) <= slot; row++) {
      const c = lines[row].split(",");
      const plane = {
        ts: Number(c[1]), hex: c[2], flight: c[3], lat: number(c[4]), lon: number(c[5]),
        alt_baro: c[6] === "1" ? "ground" : number(c[7]), gs: number(c[8]), track: number(c[9]),
        baro_rate: number(c[10]), squawk: c[11], rssi: number(c[12]), seen_pos: number(c[13]),
      };
      addPoint(tracks, plane, plane.ts);
      seen.set(plane.hex, plane);
      if (plane.ts >= from) rows++;
    }
    for (const [hex, plane] of seen) if (now - plane.ts > keep) seen.delete(hex);
    if (now >= from) frames.push({ now, aircraft: [...seen.values()] });
  }
  const points = [...tracks.values()].reduce((n, list) => n + list.length, 0);
  return { frames, tracks, step, from, to, planes: tracks.size, rows, points };
}

/** Start of the saved period before or after the one on screen, skipping empty time. */
const later = () => archive.next >= archive.to + (archive.to - archive.from) ? Math.floor(archive.next) : archive.to;
const earlier = () => {
  const span = archive.to - archive.from;
  return archive.prev < archive.from - span ? Math.ceil(archive.prev) - span + 1 : archive.from - span;
};

const localInput = t => {
  const d = new Date(t * 1000);
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** Opens a saved period. "source" is null for the user's own flights, or {id, title, fine} for a shared file. */
async function showHistory(from, span, keepPlaying = false, source = null) {
  const mine = ++request;
  const loadHistory = path => api(path + (source ? `&import=${source.id}` : ""));
  playing = false;
  $("history").hidden = false;
  $("h-title").textContent = source ? `Shared: ${source.title}` : "Saved flights";
  $("h-status").textContent = "Loading…";
  try {
    if (from == null) {         // first opening: the most recent saved period
      const all = await (await loadHistory("range?from=0&to=0")).json();
      if (all[0]?.last == null) throw new Error("No saved data yet. To begin, choose File, Settings, and tick Save flights in the background.");
      from = Math.max(Math.floor(all[0].first), Math.ceil(all[0].last) - span);
    }
    let to = from + span;
    // Longer periods use wider steps, so a full day stays quick to load.
    // A small shared file keeps its detail, so tight circles still look like circles.
    const step = source?.fine ? 5 : Math.max(5, Math.ceil(span / 1440));
    const range = (await (await loadHistory(`range?from=${from}&to=${to}`)).json())[0];
    // A shared file ends with its last flight, not with an empty map.
    if (source && range.last >= from) to = Math.min(to, Math.ceil(range.last) + 1);
    const csv = await (await loadHistory(`window?from=${Math.max(0, from - leadIn(step))}&to=${to}&step=${step}`)).text();
    if (mine !== request) return;
    archive = { ...buildArchive(csv, from, to, step), prev: range.prev, next: range.next, source };
    live = false;
    $("h-from").value = localInput(from);
    $("h-earlier").disabled = range.prev == null;
    $("h-later").disabled = range.next == null;
    const day = t => new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    $("h-status").textContent = (archive.rows ? `${number(archive.planes)} plane${archive.planes === 1 ? "" : "s"} with positions, every ${step} s` : "Nothing saved in this period")
      + (range.first == null ? "" : `. Saved: ${day(range.first)} to ${day(range.last)}`);
    // Start at the first plane, not at an empty map.
    goTo(archive.frames.find(f => f.aircraft.length)?.now ?? from);
    if (source && keepPlaying) fitArchive(false);
    if (keepPlaying) $("play").click();
    return true;
  } catch (error) {
    if (mine === request) $("h-status").textContent = error.message;
    return false;
  }
}

function closeHistory() {
  request++;
  archive = null;
  $("history").hidden = true;
}

$("h-open").onclick = () => {
  if (!$("history").hidden) { goLive(); return; }
  $("h-earlier").disabled = $("h-later").disabled = true;
  showHistory(null, Number($("h-span").value) * 3600);
};
$("h-show").onclick = () => {
  const from = new Date($("h-from").value).getTime() / 1000;
  if (Number.isFinite(from) && from >= 0) showHistory(Math.floor(from), Number($("h-span").value) * 3600, false, archive?.source);
  else $("h-status").textContent = "Choose a date and time.";
};
$("h-earlier").onclick = () => showHistory(earlier(), archive.to - archive.from, false, archive.source);
$("h-later").onclick = () => showHistory(later(), archive.to - archive.from, false, archive.source);

async function poll() {
  try {
    const snap = await load("aircraft");
    if (!latest || snap.now > latest.now) {
      if (latest) rate = Math.max(0, (snap.messages - latest.messages) / (snap.now - latest.now));
      latest = snap;
      remember(snap);
      if (live) viewTime = snap.now;
      if (!playing && !archive && !overlay) render();
    }
    say(Date.now() / 1000 - snap.now > 120 ? "The receiver's data is not updating." : "");
  } catch {
    say("Can't reach the receiver. Retrying… You can check its address with File, Settings.");
  }
  setTimeout(poll, POLL_MS);
}

const rings = L.layerGroup();
function setUnit(next) {
  unit = next;
  localStorage.setItem("unit", unit);
  for (const e of document.querySelectorAll(".unit")) e.textContent = unit;
  rings.clearLayers();
  if (receiver?.lat != null) for (const n of [50, 100, 150, 200])
    L.circle([receiver.lat, receiver.lon], { radius: n * UNITS[unit], color: "#7f95a5", weight: 1, opacity: .6, fill: false, interactive: false }).addTo(rings);
}
$("unit").onchange = e => { setUnit(e.target.value); render(); drawResults(); };

async function start() {
  rings.addTo(map);
  $("unit").value = unit;
  setUnit(unit);
  $("legend-bar").style.background = `linear-gradient(90deg, ${[0, 10000, 20000, 30000, 40000].map(color).join(", ")})`;
  trailLayer.addTo(map);
  while (!receiver) {
    try { receiver = await load("receiver"); }
    catch { say("Can't reach the receiver. Retrying… You can check its address with File, Settings."); await new Promise(r => setTimeout(r, POLL_MS)); }
  }
  if (receiver.lat != null) {
    const home = [receiver.lat, receiver.lon];
    if (!archive && !overlay) goHome();   // the user may already be watching a shared file
    setUnit(unit);
    L.circleMarker(home, { radius: 5, color: "#fff", weight: 2, fillColor: "#e2483d", fillOpacity: 1 }).bindTooltip("Receiver").addTo(map);
  }
  poll();                       // show live planes now; the past hour follows
  // Six at a time keeps the small receiver from being flooded.
  const names = Array.from({ length: receiver.history || 0 }, (_, i) => `history_${i}`), past = [];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (names.length) try { past.push(await load(names.pop())); } catch { /* slot not written yet */ }
  }));
  // Rebuild in time order, including what arrived live in the meantime.
  const all = [...past, ...liveStore.frames].sort((a, b) => a.now - b.now);
  liveStore.frames = [];
  liveStore.tracks.clear();
  all.forEach(remember);
  if (!playing && !archive && !overlay) render();
}
start();
