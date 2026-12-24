"use strict";
// Opens a shared file as a replay, with its title and note beside the map.

const LONGEST_REPLAY = 24 * 3600;
const FINE_POINTS = 100000;     // files up to this size replay in full detail
let story = null;               // the shared file whose note is showing

const sourceOf = item => ({ id: item.id, title: item.title, fine: item.points <= FINE_POINTS });

/** Moves the map to the planes in the replay. Unless "always", only when none of them are in view. */
function fitArchive(always = true) {
  const places = [...archive.tracks.values()].flat().map(p => [p.lat, p.lon]);
  if (!places.length) return;
  const bounds = L.latLngBounds(places);
  if (!always && map.getBounds().intersects(bounds)) return;
  // Keeps clear of the note: beside it on a wide map, below it on a narrow one.
  map.invalidateSize({ pan: false });   // the replay bar may just have made the map shorter
  const size = map.getSize(), wide = size.x > 800;
  const corner = wide ? [390, 30] : [30, Math.min($("story").offsetHeight + 25, size.y * 0.6)];
  map.fitBounds(bounds, { paddingTopLeft: corner, paddingBottomRight: [30, 30], maxZoom: 13 });
}

/** Loads a shared file from its start, paused and ready to play. */
async function openShared(item) {
  const from = Math.floor(item.from), span = Math.min(Math.ceil(item.to) + 1 - from, LONGEST_REPLAY);
  $("h-span").value = String([1, 3, 6, 12, 24].find(h => h * 3600 >= span));
  if (!await showHistory(from, span, false, sourceOf(item))) return false;
  story = item;
  selected = archive.tracks.size === 1 ? [...archive.tracks.keys()][0] : null;
  // Pick a speed that plays the busy part in about a minute or two.
  const busySeconds = archive.frames.filter(f => f.aircraft.length).length * archive.step;
  const speeds = [...$("speed").options].map(o => Number(o.value));
  $("speed").value = String(speeds.filter(s => busySeconds / s >= 45).at(-1) ?? speeds[0]);
  const day = t => new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  $("y-title").textContent = item.title;
  $("y-about").textContent = `${number(item.flights)} flight${item.flights === 1 ? "" : "s"}, ${day(item.from)} to ${day(item.to)}`;
  $("y-note").textContent = item.note || "";
  $("y-note").scrollTop = 0;
  showTab("planes");
  render();
  fitArchive();
  $("y-play").focus({ preventScroll: true });
  return true;
}

const finished = () => archive.next == null && viewTime >= archive.to;

/** Called on every redraw: the note shows only while its own file is on the map. */
function drawStory() {
  const on = !!story && archive?.source?.id === story.id && !overlay;
  $("story").hidden = !on;
  if (on) $("y-play").textContent = playing ? "Pause" : finished() ? "Play again" : "Play";
}

$("y-play").onclick = async () => {
  // A long file is loaded a day at a time, so playing again starts from its first day.
  if (!playing && finished() && archive.from > story.from && !await openShared(story)) return;
  $("play").click();
};
$("y-list").onclick = () => viewImport(story.id);
$("y-close").onclick = () => { story = null; render(); };
