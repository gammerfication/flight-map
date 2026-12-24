"use strict";
// "Saved data" at the top of the Search tab: what is stored in the flights being searched.

let summaryRequest = 0;

const sizeText = bytes => bytes >= 1e9 ? `${number(bytes / 1e9, 1)} GB` : `${number(bytes / 1e6, 1)} MB`;
const countText = (n, one) => `${number(n)} ${one}${n === 1 ? "" : "s"}`;

/** Reads the totals again. They grow while the collector runs, so this happens each time the tab opens. */
async function loadSummary() {
  const mine = ++summaryRequest, source = $("s-source").value;
  let found = null, problem = "";
  try {
    found = (await (await post("summary", {
      importId: source ? Number(source) : null, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })).json())[0];
    if (found?.first == null) { found = null; problem = "Nothing is saved here yet."; }
  } catch (error) { problem = error.message; }
  if (mine === summaryRequest) drawSummary(found, problem);
}

function drawSummary(s, problem) {
  $("a-title").textContent = $("s-source").value ? "Shared data" : "Saved data";
  $("a-line").textContent = s ? `${countText(s.planes, "plane")}, ${countText(s.flights, "flight")}` : "";
  $("a-status").textContent = problem;
  $("a-tiles").hidden = $("a-fields").hidden = !s;
  if (!s) return;
  for (const [id, value, one] of [["a-planes", s.planes, "plane"], ["a-flights", s.flights, "flight"], ["a-positions", s.positions, "position"], ["a-days", s.days, "day"]]) {
    $(id).textContent = number(value);
    $(id).nextElementSibling.textContent = value === 1 ? one : `${one}s`;
  }
  const hours = s.covered / 60;
  const when = t => new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  // Noon keeps the date the same in every time zone.
  const day = text => new Date(`${text}T12:00`).toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
  const fields = [
    ["First", when(s.first)], ["Latest", when(s.last)],
    ["Time covered", s.covered < 60 ? countText(s.covered, "minute") : `${number(hours, hours < 10 ? 1 : 0)} hours`],
    ["Busiest day", `${day(s.busiest.day)}: ${countText(s.busiest.planes, "plane")}`],
    ...(s.airlines?.length ? [["Top airlines", s.airlines.map(a => `${airlineName(a.code) ?? a.code}: ${countText(a.flights, "flight")}`).join("\n")]] : []),
    ...(s.bytes ? [["Database size", sizeText(s.bytes)]] : []),
  ];
  $("a-fields").replaceChildren(...fields.flatMap(([name, value]) => {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = name; dd.textContent = value;
    return [dt, dd];
  }));
}

$("a-box").open = localStorage.getItem("summary") !== "closed";
$("a-box").ontoggle = () => localStorage.setItem("summary", $("a-box").open ? "open" : "closed");
