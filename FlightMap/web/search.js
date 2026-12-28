"use strict";
// Search, results on the map, export, and flights shared by other people.
// Loaded after app.js and uses its map, store and drawing helpers.

let results = [];               // flights found by the last search
let searched = null;            // the filter that found them
let imports = [];
let picking = false;            // waiting for a click on the map to set the distance point

const post = (path, body) => api(path, { method: "POST", body: body instanceof Blob ? body : JSON.stringify(body) });

// ---------- tabs ----------
function showTab(name) {
  for (const b of document.querySelectorAll("#tabs button")) {
    const on = b.dataset.tab === name;
    b.setAttribute("aria-selected", on);
    $(`tab-${b.dataset.tab}`).hidden = !on;
  }
  if (name === "shared") { loadImports(); refreshExport(); }
  if (name === "search") { loadAirlines(); loadSummary(); }
  if (name === "receiver") loadHealth();
}
for (const b of document.querySelectorAll("#tabs button")) b.onclick = () => showTab(b.dataset.tab);

// ---------- reading the form ----------
const minutes = id => {
  const [h, m] = $(id).value.split(":").map(Number);
  return $(id).value ? h * 60 + m : null;
};
const amount = (id, factor = 1) => $(id).value === "" ? null : Number($(id).value) * factor;

/** The point distances are measured from: the one entered, or the receiver. */
function centre() {
  const lat = amount("s-lat"), lon = amount("s-lon");
  if (lat != null && lon != null) return { lat, lon };
  return receiver?.lat == null ? null : { lat: receiver.lat, lon: receiver.lon };
}

function readFilter() {
  const at = (date, minute) => {
    const [y, m, d] = date.split("-").map(Number);
    return Math.floor(new Date(y, m - 1, d, 0, minute).getTime() / 1000);
  };
  const first = $("s-from").value, last = $("s-to").value;
  const start = minutes("s-start"), end = minutes("s-end");
  const throughout = $("s-times").value === "range";
  if (first && last && last < first) throw new Error("The end date is before the start date.");
  if (throughout && (start != null || end != null) && !(first && last)) throw new Error("Choose both dates to search one continuous period.");
  const point = centre(), toNm = UNITS[unit] / 1852;
  const days = [...document.querySelectorAll("#s-days input:checked")].map(d => Number(d.value));
  const filter = {
    importId: $("s-source").value ? Number($("s-source").value) : null,
    from: first ? at(first, throughout ? start ?? 0 : 0) : null,
    to: last ? at(last, throughout && end != null ? end : 1440) : null,
    timeFrom: throughout ? null : start,
    timeTo: throughout ? null : end || (end === 0 ? 1440 : null),   // "to 12:00 AM" means the end of the day
    days: days.length ? days : null,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    text: $("s-text").value.trim() || null, airline: searchAirlines.value || null,
    minAlt: amount("s-min"), maxAlt: amount("s-max"),
    kind: $("s-kind").value || null,
    lat: point?.lat ?? null, lon: point?.lon ?? null,
    minNm: amount("s-near", toNm), maxNm: amount("s-far", toNm),
  };
  if (filter.from != null && filter.to != null && filter.to <= filter.from) throw new Error("The end is before the start.");
  return filter;
}

const searchAirlines = new AirlineList($("s-airline"));
let airlineRequest = 0;
/** Offers the airlines in the flights being searched. */
async function loadAirlines() {
  const mine = ++airlineRequest, source = $("s-source").value;
  let found = [];
  try { found = await (await api(`airlines${source ? `?import=${source}` : ""}`)).json(); } catch { /* nothing saved yet */ }
  if (mine !== airlineRequest) return;
  const planes = new Map(found.map(a => [a.code, a.planes]));
  searchAirlines.offer(planes.keys(), planeCount(planes));
}

// ---------- searching ----------
/** Rows from the server, grouped by which requested flight they belong to. */
async function fetchTracks(flights, { matchingOnly = false, positionsOnly = true, step = 1 } = {}) {
  const csv = await (await post("tracks", {
    filter: searched, matchingOnly, positionsOnly, step,
    flights: flights.map(f => ({ hex: f.hex, from: Math.floor(f.from), to: Math.ceil(f.to) })),
  })).text();
  const groups = flights.map(() => []);
  const value = v => v === "" || v === undefined ? null : Number(v);
  for (const line of csv.split(/\r?\n/).slice(1)) {
    if (!line) continue;
    const c = line.split(",");
    groups[Number(c[0])].push({
      ts: Number(c[1]), lat: value(c[2]), lon: value(c[3]), ground: c[4] === "1", alt: value(c[5]), gs: value(c[6]),
      track: value(c[7]), rate: value(c[8]), squawk: c[9] || null, seen_pos: value(c[10]) ?? 0, dist: value(c[11]),
    });
  }
  return groups;
}

/** Drops repeated positions, so each point is a place the plane really reported. */
function cleanTrack(rows) {
  const points = [];
  for (const r of rows) {
    const t = Math.round((r.ts - r.seen_pos) * 10) / 10, last = points[points.length - 1];
    if (r.lat == null || (last && (t <= last.t || (r.lat === last.lat && r.lon === last.lon)))) continue;
    points.push({ ...r, t, alt: r.ground ? 0 : r.alt });
  }
  return points;
}

let searchNumber = 0;
async function search(event) {
  event?.preventDefault();
  const mine = ++searchNumber;
  $("s-status").textContent = "Searching…";
  $("s-heat").hidden = true;
  try {
    applyPeriod();
    const filter = readFilter();
    const found = await (await post("search", { filter, order: $("s-order").value })).json();
    if (mine !== searchNumber) return;
    searched = filter;
    results = found.map((f, i) => ({ ...f, id: i, ticked: false }));
    const total = results[0]?.total ?? 0;
    $("s-status").textContent = !total ? "No flights match."
      : total > results.length ? `Showing ${number(results.length)} of ${number(total)} flights. Add filters to narrow it down.`
      : `${number(total)} flight${total === 1 ? "" : "s"}`;
    drawResults();
    if (results.length) $("s-results").scrollIntoView({ block: "start" });
    await drawTracks(true);
  } catch (error) {
    if (mine === searchNumber) $("s-status").textContent = error.message;
  }
}

/** Puts every result on the map at once. */
async function drawTracks(fit) {
  const mine = searchNumber;
  if (!results.length) { closeHistory(); setOverlay({ flights: [], point: null }); return; }
  $("s-map-status").textContent = "Drawing tracks…";
  try {
    const step = results.length > 200 ? 60 : results.length > 50 ? 20 : 5;
    const groups = await fetchTracks(results, { matchingOnly: $("s-part").value === "match", step });
    if (mine !== searchNumber) return;
    const flights = results.map((f, i) => ({ id: f.id, name: nameOf(f), points: cleanTrack(groups[i]) })).filter(f => f.points.length);
    const missing = results.length - flights.length;
    $("s-map-status").textContent = missing ? `${number(missing)} can't be drawn: no position, or part of another result.` : "";
    const radii = [searched.minNm, searched.maxNm].filter(Boolean);
    closeHistory();
    setOverlay({ flights, step, point: radii.length ? { lat: searched.lat, lon: searched.lon, radii } : null });
    const all = flights.flatMap(f => f.points);
    if (fit && all.length) map.fitBounds(L.latLngBounds(all.map(p => [p.lat, p.lon])), { padding: [30, 30], maxZoom: 12 });
  } catch (error) {
    if (mine === searchNumber) $("s-map-status").textContent = error.message;
  }
}

function drawResults() {
  const when = t => new Date(t * 1000).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  $("s-rows").replaceChildren(...results.map(f => {
    const row = document.createElement("li");
    row.dataset.id = f.id;
    const tick = document.createElement("input");
    tick.type = "checkbox"; tick.checked = f.ticked; tick.setAttribute("aria-label", `Choose ${nameOf(f)}`);
    const open = document.createElement("button");
    open.type = "button";
    const title = document.createElement("b"), detail = document.createElement("span");
    const airline = airlineName(airlineCode(f.flight));
    title.textContent = nameOf(f) + (airline ? ` · ${airline}` : "") + (f.flight ? ` · ${f.hex.toUpperCase()}` : "");
    const length = Math.max(1, Math.round((f.to - f.from) / 60));
    const alt = f.low == null ? "altitude unknown" : f.low === f.high ? `${number(f.low)} ft` : `${number(f.low)}–${number(f.high)} ft`;
    detail.textContent = `${when(f.from)} · ${length} min · ${alt}` + (f.near == null ? "" : ` · closest ${number(f.near * 1852 / UNITS[unit], 1)} ${unit}`);
    open.append(title, detail);
    const play = document.createElement("button");
    play.type = "button"; play.className = "play"; play.textContent = "Play";
    play.setAttribute("aria-label", `Play ${nameOf(f)}`);
    play.title = "Play this flight from start to end";
    open.title = "Open an hour or more of traffic around this flight";
    row.append(tick, open, play);
    return row;
  }));
  $("s-results").hidden = !results.length;
  countTicked();
}

function countTicked() {
  const n = results.filter(f => f.ticked).length;
  $("s-chosen").textContent = n ? `${number(n)} ticked` : `All ${number(results.length)}`;
}

function highlight(id, scroll) {
  if (overlay) { overlay.chosen = id; trailLayer.draw(); }
  for (const row of $("s-rows").children) {
    const on = Number(row.dataset.id) === id;
    row.classList.toggle("selected", on);
    if (on && scroll) row.scrollIntoView({ block: "nearest" });
  }
}

/** Opens the replay just before a found flight, with that plane selected. */
async function replayFlight(f) {
  const minutesLong = (f.to - f.from) / 60 + 4;
  const hours = [1, 3, 6, 12, 24].find(h => h * 60 >= minutesLong) ?? 24;
  $("h-span").value = String(hours);
  const shared = imports.find(i => i.id === searched.importId);
  if (await showHistory(Math.floor(f.from) - 120, hours * 3600, false, shared ? sourceOf(shared) : null)) {
    selected = f.hex;
    goTo(Math.min(f.from + archive.step + 1, archive.to));   // the first moment it is on the map
    const plane = current.find(a => a.hex === f.hex && a.pos);
    if (plane && !map.getBounds().contains(plane.pos)) map.panTo(plane.pos);
  }
}

/** Plays a found flight for exactly the time it was tracked, or the rest of it from "from". */
async function playFlight(f, from = Math.floor(f.from)) {
  const span = Math.min(Math.ceil(f.to) + 1 - from, LONGEST_REPLAY);
  $("h-span").value = String([1, 3, 6, 12, 24].find(h => h * 3600 >= span));
  const shared = imports.find(i => i.id === searched?.importId);
  const source = from > f.from ? archive.source : shared ? sourceOf(shared) : null;   // a later part keeps its source
  if (!await showHistory(from, span, false, source)) return;
  $("h-title").textContent = `Flight ${nameOf(f)}`;
  selected = f.hex;
  // Start when the plane first has a position, not on a map without it.
  const begin = archive.frames.find(x => x.aircraft.some(a => a.hex === f.hex && a.lat != null))?.now;
  if (begin == null) { render(); $("h-status").textContent = `${nameOf(f)} sent no position in this period, so it can't be shown on the map.`; return; }
  Object.assign(archive, { flight: f, begin });
  if (from === Math.floor(f.from)) fitSpeed(archive.to - begin);
  goTo(begin);
  const track = L.latLngBounds(archive.tracks.get(f.hex).map(p => [p.lat, p.lon]));
  if (!map.getBounds().contains(track)) map.fitBounds(track, { padding: [30, 30], maxZoom: 12 });
  $("play").click();
}

/** The Play button at the bottom, while search results are on the map. */
function playResult() {
  const f = results.length === 1 ? results[0] : results.find(r => r.id === overlay.chosen);
  if (f) { highlight(f.id); playFlight(f); return; }
  showTab("search");
  $("s-map-status").textContent = "Press Play beside the flight you want to watch.";
  $("s-results").scrollIntoView({ block: "start" });
}

$("s-rows").onclick = e => {
  const f = results[Number(e.target.closest("li")?.dataset.id)];
  if (!f) return;
  if (e.target.type === "checkbox") { f.ticked = e.target.checked; countTicked(); if (archive?.flight) render(); return; }
  if (!e.target.closest("button")) return;
  highlight(f.id);
  if (e.target.closest(".play")) playFlight(f); else replayFlight(f);
};
$("s-rows").onmouseover = e => {
  const row = e.target.closest("li");
  if (row && overlay) highlight(Number(row.dataset.id));
};

// Clicking near a track finds it in the list.
map.on("click", e => {
  if (picking) {
    picking = false;
    map.getContainer().classList.remove("picking");
    $("s-lat").value = e.latlng.lat.toFixed(5);
    $("s-lon").value = e.latlng.lng.toFixed(5);
    $("s-status").textContent = "Point set. Enter a distance and search.";
    drawPoint();
    return;
  }
  if (!overlay) return;
  let best = null, nearest = 12;
  for (const f of overlay.flights) for (const p of f.points) {
    const d = map.latLngToContainerPoint([p.lat, p.lon]).distanceTo(e.containerPoint);
    if (d < nearest) { nearest = d; best = f.id; }
  }
  if (best != null) highlight(best, true);
});

// ---------- form buttons ----------
let pointMarker = null;
function drawPoint() {
  syncPlace();
  pointMarker?.remove();
  pointMarker = null;
  const lat = amount("s-lat"), lon = amount("s-lon");
  if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
  pointMarker = L.circleMarker([lat, lon], { radius: 6, color: "#fff", weight: 2, fillColor: "#ffb000", fillOpacity: 1 })
    .bindTooltip("Search point").addTo(map);
}
$("s-lat").onchange = $("s-lon").onchange = drawPoint;
$("s-pick").onclick = () => {
  picking = true;
  map.getContainer().classList.add("picking");
  $("s-status").textContent = "Click the map to set the point.";
};
$("s-form").onsubmit = search;
$("s-form").onreset = () => { searchAirlines.value = ""; setTimeout(() => { drawPoint(); $("s-status").textContent = ""; }); };
$("s-source").onchange = () => { $("s-status").textContent = ""; loadAirlines(); loadSummary(); };
$("s-part").onchange = () => drawTracks(false);
$("s-show").onclick = () => drawTracks(true);
$("s-order").onchange = () => { if (searched) search(); };

// ---------- export ----------
const chosen = () => results.some(f => f.ticked) ? results.filter(f => f.ticked) : results;

function save(name, type, text) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
const fileName = text => text.replace(/[^A-Za-z0-9 _-]/g, "").trim().replace(/ +/g, "-").slice(0, 60) || "flights";

function makeCsv(flights, groups) {
  const lines = ["time_utc,hex,flight,lat,lon,altitude_ft,on_ground,ground_speed_kt,heading_deg,climb_ft_min,squawk"];
  flights.forEach((f, i) => {
    for (const r of groups[i]) lines.push([new Date(r.ts * 1000).toISOString(), f.hex, (f.flight || "").trim(),
      r.lat, r.lon, r.alt, r.ground, r.gs, r.track, r.rate, r.squawk].map(v => v ?? "").join(","));
  });
  return lines.join("\r\n") + "\r\n";
}

function makeShare(flights, groups, title, note) {
  return JSON.stringify({
    format: "flight-map-share", version: 1, title, note, created: new Date().toISOString(),
    columns: ["time", "lat", "lon", "altitude_ft", "on_ground", "ground_speed_kt", "heading_deg", "climb_ft_min", "squawk"],
    flights: flights.map((f, i) => ({
      hex: f.hex, flight: (f.flight || "").trim().toUpperCase() || null, category: f.category || null,
      points: cleanTrack(groups[i]).map(p => [p.t, p.lat, p.lon, p.ground ? null : p.alt, p.ground, p.gs, p.track, p.rate, p.squawk]),
    })).filter(f => f.points.length),
  });
}

async function exporting(work) {
  $("s-export-status").textContent = "Preparing…";
  try { $("s-export-status").textContent = await work(chosen()); }
  catch (error) { $("s-export-status").textContent = error.message; }
}
$("s-csv").onclick = () => exporting(async flights => {
  const groups = await fetchTracks(flights, { matchingOnly: $("s-part").value === "match", positionsOnly: false });
  save("flights.csv", "text/csv", makeCsv(flights, groups));
  return `Saved ${number(groups.reduce((n, g) => n + g.length, 0))} rows to your Downloads folder.`;
});
$("s-share").onclick = () => { $("share-form").hidden = !$("share-form").hidden; if (!$("share-form").hidden) $("share-title").focus(); };
$("share-form").onsubmit = e => {
  e.preventDefault();
  exporting(async flights => {
    // Always whole flights: tracks cut off at a distance would reveal the centre of the circle.
    const groups = await fetchTracks(flights);
    const title = $("share-title").value.trim();
    const text = makeShare(flights, groups, title, $("share-note").value.trim());
    const count = JSON.parse(text).flights.length;
    if (!count) throw new Error("These flights have no positions to share.");
    save(`${fileName(title)}.flights.json`, "application/json", text);
    $("share-form").hidden = true;
    return `Saved ${number(count)} flight${count === 1 ? "" : "s"} to your Downloads folder.`;
  });
};

// ---------- shared files ----------
async function loadImports() {
  try { imports = await (await api("imports")).json(); }
  catch (error) { $("i-status").textContent = error.message; return; }
  const source = $("s-source").value;
  $("s-source").replaceChildren(new Option("My saved flights", ""), ...imports.map(i => new Option(`Shared: ${i.title}`, i.id)));
  $("s-source").value = imports.some(i => String(i.id) === source) ? source : "";
  $("i-empty").hidden = $("i-sample").hidden = imports.length > 0;
  const day = t => new Date(t * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });
  $("i-rows").replaceChildren(...imports.map(i => {
    const row = document.createElement("li");
    row.dataset.id = i.id;
    const title = document.createElement("b"), detail = document.createElement("span"), note = document.createElement("p");
    title.textContent = i.title;
    detail.textContent = `${number(i.flights)} flight${i.flights === 1 ? "" : "s"} from ${day(i.from)} · added ${day(i.imported)}`;
    note.textContent = i.note || "";
    const replay = document.createElement("button"), view = document.createElement("button"), remove = document.createElement("button");
    replay.type = view.type = remove.type = "button";
    replay.textContent = "Replay"; replay.dataset.do = "replay";
    view.textContent = "List flights"; view.dataset.do = "view";
    remove.textContent = "Remove"; remove.dataset.do = "remove";
    row.append(title, detail, note, replay, view, remove);
    return row;
  }));
}

function viewImport(id) {
  $("s-form").reset();
  $("s-source").value = String(id);
  showTab("search");
  return search();
}

$("i-rows").onclick = async e => {
  const row = e.target.closest("li"), action = e.target.dataset.do;
  const item = imports.find(i => i.id === Number(row?.dataset.id));
  if (!item || !action) return;
  if (action === "view") { viewImport(item.id); return; }
  if (action === "replay") {
    $("i-status").textContent = "Opening…";
    $("i-status").textContent = await openShared(item) ? "" : $("h-status").textContent;
    return;
  }
  if (e.target.textContent === "Remove") { e.target.textContent = "Remove for good?"; return; }
  try {
    await post("import/delete", { id: item.id });
    if (archive?.source?.id === item.id || searched?.importId === item.id) {
      results = []; searched = null; drawResults(); $("s-status").textContent = ""; goLive();
    }
    $("i-status").textContent = `Removed "${item.title}".`;
    await loadImports();
  } catch (error) { $("i-status").textContent = error.message; }
};

loadImports();
