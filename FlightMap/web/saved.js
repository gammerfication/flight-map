"use strict";
// Saved searches and places. They are kept in saved.json in the data folder.

let saved = { searches: [], places: [] };
const SAVED_FIELDS = ["s-text", "s-airline", "s-from", "s-to", "s-start", "s-end", "s-times", "s-min", "s-max", "s-near", "s-far", "s-lat", "s-lon", "s-kind", "s-period"];
const savedField = id => id === "s-airline" ? searchAirlines : $(id);
const DISTANCE_FIELDS = ["s-near", "s-far"];

async function loadSaved() {
  try {
    const got = await (await api("saved")).json();
    const named = list => (Array.isArray(list) ? list : []).filter(x => x && typeof x.name === "string");
    saved = { searches: named(got.searches), places: named(got.places).filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon)) };
  } catch (error) { $("v-status").textContent = error.message; }
  listSearches();
  listPlaces();
}

/** Stores a changed copy, and only keeps the change if it reached the disk. */
async function storeSaved(next) {
  await post("saved", next);
  saved = next;
}
const withItem = (list, item) => [...list.filter(x => x.name !== item.name), item].sort((a, b) => a.name.localeCompare(b.name));

/** Shows a small name box, and calls "save" with what was typed. */
function askName(row, suggestion, save) {
  const input = $(row).querySelector("input");
  $(row).hidden = false;
  input.value = suggestion;
  input.focus();
  const finish = async () => {
    const name = input.value.trim();
    if (!name) return;
    try { await save(name); $(row).hidden = true; $("v-status").textContent = `Saved "${name}".`; }
    catch (error) { $("v-status").textContent = error.message; }
  };
  $(row).querySelector("button").onclick = finish;
  input.onkeydown = e => {
    if (e.key === "Enter") { e.preventDefault(); finish(); }   // not the search form's Enter
    if (e.key === "Escape") $(row).hidden = true;
  };
}

// ---------- dates that move with the calendar ----------
const isoDay = daysAgo => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
};
function applyPeriod() {
  const range = { today: [0, 0], yesterday: [1, 1], week: [6, 0], month: [29, 0], year: [364, 0] }[$("s-period").value];
  if (range) [$("s-from").value, $("s-to").value] = range.map(isoDay);
  else if ($("s-period").value === "any") $("s-from").value = $("s-to").value = "";
}
$("s-period").onchange = applyPeriod;
$("s-from").oninput = $("s-to").oninput = () => { $("s-period").value = "custom"; };

// ---------- searches ----------
function listSearches(chosen = "") {
  $("v-list").replaceChildren(new Option(saved.searches.length ? "Choose…" : "None yet", ""), ...saved.searches.map(s => new Option(s.name, s.name)));
  $("v-list").value = chosen;
  $("v-delete").disabled = !chosen;
  $("v-delete").textContent = "Delete";
}

const captureSearch = name => ({
  name, unit,
  source: $("s-source").value ? $("s-source").selectedOptions[0].textContent : "",
  days: [...document.querySelectorAll("#s-days input:checked")].map(d => d.value),
  fields: Object.fromEntries(SAVED_FIELDS.map(id => [id, savedField(id).value])),
});

function fillSearch(s) {
  const fields = s.fields || {};
  for (const id of SAVED_FIELDS) {
    let value = String(fields[id] ?? "");
    // Distances were saved in whatever unit was chosen then.
    if (DISTANCE_FIELDS.includes(id) && value && s.unit in UNITS) value = String(+(Number(value) * UNITS[s.unit] / UNITS[unit]).toFixed(2));
    savedField(id).value = value;
    if ($(id).tagName === "SELECT" && $(id).selectedIndex < 0) $(id).selectedIndex = 0;
  }
  applyPeriod();
  for (const d of document.querySelectorAll("#s-days input")) d.checked = (s.days || []).includes(d.value);
  const source = [...$("s-source").options].find(o => o.textContent === s.source);
  $("s-source").value = source ? source.value : "";
  loadAirlines();
  loadSummary();
  drawPoint();
  if (s.source && !source) throw new Error(`"${s.source}" is no longer imported. Choose where to search.`);
}

$("v-list").onchange = () => {
  const s = saved.searches.find(x => x.name === $("v-list").value);
  $("v-delete").disabled = !s;
  $("v-delete").textContent = "Delete";
  $("v-status").textContent = "";
  if (!s) return;
  try { fillSearch(s); search(); } catch (error) { $("s-status").textContent = error.message; }
};
$("v-save").onclick = () => askName("v-name", $("v-list").value, async name => {
  await storeSaved({ ...saved, searches: withItem(saved.searches, captureSearch(name)) });
  listSearches(name);
});
$("v-delete").onclick = async () => {
  const name = $("v-list").value;
  if ($("v-delete").textContent === "Delete") { $("v-delete").textContent = "Delete for good?"; return; }
  try {
    await storeSaved({ ...saved, searches: saved.searches.filter(s => s.name !== name) });
    listSearches();
    $("v-status").textContent = `Deleted "${name}".`;
  } catch (error) { $("v-status").textContent = error.message; }
};

// ---------- places ----------
function listPlaces() {
  $("s-place").replaceChildren(new Option("my receiver", "home"), ...saved.places.map(p => new Option(p.name, `p:${p.name}`)), new Option("a point I choose", "custom"));
  syncPlace();
}
/** Makes the place list agree with the coordinates in the form. */
function syncPlace() {
  const lat = amount("s-lat"), lon = amount("s-lon");
  const place = saved.places.find(p => p.lat === lat && p.lon === lon);
  $("s-place").value = place ? `p:${place.name}` : lat == null && lon == null ? "home" : "custom";
  $("s-point").hidden = $("s-place").value === "home";
  $("p-save").hidden = !!place;
  $("p-delete").hidden = !place;
  $("p-delete").textContent = "Delete place";
}
$("s-place").onchange = () => {
  const value = $("s-place").value;
  if (value === "custom") { $("s-lat").value = $("s-lon").value = ""; $("s-point").hidden = false; $("p-save").hidden = false; $("p-delete").hidden = true; $("s-pick").click(); return; }
  const place = saved.places.find(p => `p:${p.name}` === value);
  $("s-lat").value = place?.lat ?? "";
  $("s-lon").value = place?.lon ?? "";
  drawPoint();
};
$("p-save").onclick = () => {
  const lat = amount("s-lat"), lon = amount("s-lon");
  if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) { $("v-status").textContent = ""; $("s-status").textContent = "Pick a point on the map first."; return; }
  askName("p-name", "", async name => {
    await storeSaved({ ...saved, places: withItem(saved.places, { name, lat, lon }) });
    listPlaces();
  });
};
$("p-delete").onclick = async () => {
  if ($("p-delete").textContent !== "Delete for good?") { $("p-delete").textContent = "Delete for good?"; return; }
  const lat = amount("s-lat"), lon = amount("s-lon");
  try { await storeSaved({ ...saved, places: saved.places.filter(p => p.lat !== lat || p.lon !== lon) }); listPlaces(); }
  catch (error) { $("s-status").textContent = error.message; }
};

listPlaces();
loadSaved();
