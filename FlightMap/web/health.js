"use strict";
// The Receiver tab: small charts that share one time axis, so changes can be compared.

const CHARTS = [
  { title: "Messages heard", unit: () => "per second", lines: [{ key: "messages", digits: 0 }] },
  { title: "Planes heard at once", unit: () => "average", lines: [{ key: "planes", digits: 0 }] },
  { title: "Farthest plane", unit: () => unit, lines: [{ key: "far", digits: 0, scale: () => UNITS.nm / UNITS[unit] }] },
  { title: "Signal strength", unit: () => "dBFS", floating: true, lines: [{ key: "signal", name: "Signal", digits: 1 }, { key: "noise", name: "Noise", digits: 1 }] },
  { title: "Reports to FlightAware", unit: () => "per minute", log: true, lines: [{ key: "reports", digits: 0 }] },
  { title: "MLAT: receivers in sync", unit: () => "nearby", log: true, lines: [{ key: "mlat", digits: 0 }] },
];
const WIDE = 364, HIGH = 74, LEFT = 34, TOP = 6;   // plot size in pixels, with room for the scale
let health = null, healthNumber = 0, pointed = null;

const svg = (name, attributes) => {
  const e = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v);
  return e;
};
const slotCount = () => (health.end - health.start) / health.size;
const slotX = slot => LEFT + (slot + .5) / slotCount() * (WIDE - LEFT - 2);

async function loadHealth() {
  const mine = ++healthNumber;
  if (!health) $("r-status").textContent = "Loading…";
  try {
    const days = Number($("r-days").value);
    const got = await (await post("health", { days, offset: -new Date().getTimezoneOffset() * 60, lat: receiver?.lat, lon: receiver?.lon })).json();
    if (mine !== healthNumber) return;
    if (health?.size !== got.size) pointed = null;
    health = got;
    health.slots = Array.from({ length: slotCount() }, () => ({}));
    for (const part of ["stats", "planes", "log"]) for (const row of got[part]) if (health.slots[row.slot]) Object.assign(health.slots[row.slot], row);
    drawHealth();
  } catch (error) { if (mine === healthNumber) $("r-status").textContent = error.message; }
}

/** A round number at or above v, for the top of a scale. */
function roundUp(v) {
  if (v <= 0) return 1;
  const ten = 10 ** Math.floor(Math.log10(v));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map(n => n * ten).find(n => n >= v - 1e-9);
}

const slotTime = slot => {
  const at = new Date((health.start + slot * health.size) * 1000);
  const time = d => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const day = at.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  return health.size >= 86400 ? day : `${day}, ${time(at)} – ${time(new Date(at.getTime() + health.size * 1000))}`;
};

function drawHealth() {
  const now = Date.now() / 1000, [newest] = health.newest, [mlat] = health.mlat;
  const ago = t => now - t < 5400 ? `${Math.max(0, Math.round((now - t) / 60))} min ago` : new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const late = !newest.aircraft || now - newest.aircraft > 300;
  $("r-status").textContent = late ? `Nothing saved since ${newest.aircraft ? ago(newest.aircraft) : "the start"}. Check that the collector is running and can reach the receiver.` : "";
  $("r-mlat").textContent = mlat ? `MLAT ${mlat.message.replace(/^.*Server status:\s*/, "")} (${ago(mlat.t)})` : "";
  $("r-log-note").hidden = health.log.length > 0;

  $("r-charts").replaceChildren(...CHARTS.filter(c => !c.log || health.log.length).map(c => {
    const box = document.createElement("figure"), head = document.createElement("figcaption"), title = document.createElement("b"), value = document.createElement("span");
    title.textContent = c.title;
    head.append(title, value);
    const values = c.lines.map(l => health.slots.map(s => s[l.key] == null ? null : s[l.key] * (l.scale?.() ?? 1)));
    const seen = values.flat().filter(v => v != null);
    const top = c.floating ? 0 : roundUp(Math.max(0, ...seen)), bottom = c.floating ? Math.floor(Math.min(-10, ...seen) / 10) * 10 : 0;
    const y = v => TOP + (top - v) / (top - bottom) * (HIGH - TOP - 2);
    const art = svg("svg", { viewBox: `0 0 ${WIDE} ${HIGH + 16}`, "aria-hidden": "true" });
    for (const v of [top, bottom]) {
      art.append(svg("line", { x1: LEFT, x2: WIDE - 2, y1: y(v), y2: y(v), class: "grid" }));
      const label = svg("text", { x: LEFT - 5, y: y(v) + 4, "text-anchor": "end" });
      label.textContent = number(v, v % 1 ? 1 : 0);
      art.append(label);
    }
    values.forEach((list, n) => {
      let path = "", before = null;
      list.forEach((v, slot) => {
        if (v == null) return;
        // One missing slot is bridged. A longer gap stays open, because nothing was recorded.
        const joined = before != null && slot - before <= 2;
        const alone = !joined && list[slot + 1] == null && list[slot + 2] == null;
        path += `${joined ? "L" : "M"}${slotX(slot).toFixed(1)} ${y(v).toFixed(1)}${alone ? "h.01" : ""}`;
        before = slot;
      });
      art.append(svg("path", { d: path, class: `series s${n}` }));
    });
    for (const part of [0, .25, .5, .75]) {
      const at = new Date((health.start + part * (health.end - health.start)) * 1000);
      const label = svg("text", { x: LEFT + part * (WIDE - LEFT - 2), y: HIGH + 13 });
      label.textContent = health.size === 900 ? at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : at.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      art.append(label);
    }
    const cross = svg("line", { y1: TOP, y2: HIGH - 2, class: "cross" }), dots = c.lines.map((_, n) => svg("circle", { r: 4, class: `s${n}` }));
    art.append(cross, ...dots);
    box.append(head, art);
    box.show = slot => {
      const at = slot ?? values[0].findLastIndex(v => v != null);
      value.replaceChildren(...c.lines.flatMap((l, n) => {
        const text = document.createElement("span"), v = at < 0 ? null : values[n][at];
        if (l.name) { const key = document.createElement("i"); key.className = `s${n}`; text.append(key, `${l.name} `); }
        text.append(number(v, l.digits));
        return [text, " "];
      }), c.unit());
      cross.style.display = slot == null ? "none" : "";
      dots.forEach((dot, n) => {
        const v = slot == null ? null : values[n][slot];
        dot.style.display = v == null ? "none" : "";
        if (v != null) { dot.setAttribute("cx", slotX(slot)); dot.setAttribute("cy", y(v)); }
      });
      if (slot != null) { cross.setAttribute("x1", slotX(slot)); cross.setAttribute("x2", slotX(slot)); }
    };
    return box;
  }));
  point(pointed);

  // The same message many times in a row becomes one line, unless there was an hour without it.
  const groups = [];
  for (const n of health.notes) {
    const group = groups.at(-1);
    if (group?.message === n.message && group.first - n.t <= 3600) { group.count++; group.first = n.t; }
    else groups.push({ message: n.message, count: 1, first: n.t, t: n.t });
  }
  const moment = t => new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  $("r-notes").replaceChildren(...groups.slice(0, 50).map(n => {
    const row = document.createElement("li"), when = document.createElement("span");
    when.textContent = moment(n.t) + (n.count > 1 ? ` (${number(n.count)} times since ${moment(n.first)})` : "");
    row.append(when, n.message);
    return row;
  }));
  $("r-no-notes").hidden = health.notes.length > 0 || !health.log.length;
}

/** Shows one moment on every chart, or the latest values without one. */
function point(slot) {
  pointed = slot;
  for (const box of $("r-charts").children) box.show(slot);
  $("r-time").textContent = slot == null ? "Latest values" : slotTime(slot);
}
$("r-charts").onpointermove = e => {
  const art = e.target.closest("svg");
  if (!art || !health) return;
  const box = art.getBoundingClientRect(), x = (e.clientX - box.left) / box.width * WIDE;
  const slot = Math.floor((x - LEFT) / (WIDE - LEFT - 2) * slotCount());
  point(Math.min(slotCount() - 1, Math.max(0, slot)));
};
$("r-charts").onpointerleave = () => point(null);
$("r-charts").onkeydown = e => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (e.key === "Escape") point(null);
  if (!step || !health) return;
  e.preventDefault();
  point(Math.min(slotCount() - 1, Math.max(0, (pointed ?? slotCount()) + step)));
};

$("r-csv").onclick = () => {
  if (!health) return;
  const keys = ["messages", "planes", "far", "signal", "noise", "reports", "mlat"];
  const lines = ["from_utc,messages_per_s,planes,farthest_nm,signal_dbfs,noise_dbfs,reports_per_min,mlat_receivers"];
  health.slots.forEach((s, i) => { if (keys.some(k => s[k] != null)) lines.push([new Date((health.start + i * health.size) * 1000).toISOString(), ...keys.map(k => s[k] ?? "")].join(",")); });
  save("receiver-health.csv", "text/csv", lines.join("\r\n") + "\r\n");
};
$("r-days").onchange = loadHealth;
$("unit").addEventListener("change", () => { if (health) drawHealth(); });
setInterval(() => { if (!$("tab-receiver").hidden && pointed == null) loadHealth(); }, 60000);
