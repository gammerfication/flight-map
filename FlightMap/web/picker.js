"use strict";
// Chooses part of a file or history: a range of time and, if wanted, only some planes.

const TYPE_NAMES = { A1: "light", A2: "small", A3: "large", A5: "heavy", A6: "high performance", A7: "helicopter", B1: "glider", B2: "balloon", B6: "drone" };
const isMilitary = hex => hex >= "adf7c8" && hex <= "afffff";   // block assigned to the US military
const MOST_LISTED = 200;

class Picker {
  /** @param load gets {from, to} and returns the reply that lists the planes. */
  constructor(host, load) {
    this.load = load;
    host.className = "picker";
    host.innerHTML = `
      <div class="range"><span>From</span><input type="datetime-local" aria-label="From date and time"><span>To</span><input type="datetime-local" aria-label="To date and time"></div>
      <label><input type="checkbox"> Only some planes</label>
      <div hidden>
        <div class="airline-filter"><span>Airline</span><div class="airlines"></div></div>
        <input type="search" placeholder="Flight, airline, hex, helicopter or military" aria-label="Find planes">
        <p class="count" role="status"></p>
        <ul></ul>
        <button type="button">Tick all listed</button> <button type="button">Untick all</button>
      </div>`;
    [this.fromBox, this.toBox] = host.querySelectorAll('[type="datetime-local"]');
    this.only = host.querySelector('[type="checkbox"]');
    this.panel = host.lastElementChild;
    this.find = host.querySelector('[type="search"]');
    this.count = host.querySelector(".count");
    this.list = host.querySelector("ul");
    const [all, none] = host.querySelectorAll("button");

    // Made last, because it adds its own list and buttons.
    this.airlines = new AirlineList(host.querySelector(".airlines"), () => this.draw());

    this.fromBox.onchange = this.toBox.onchange = this.only.onchange = () => { this.touched = true; if (this.some) this.loadPlanes(); this.panel.hidden = !this.some; };
    this.find.oninput = () => this.draw();
    this.find.onkeydown = e => { if (e.key === "Enter") e.preventDefault(); };   // not the form's Enter
    this.list.onchange = e => { if (e.target.checked) this.ticked.add(e.target.value); else this.ticked.delete(e.target.value); this.countTicked(); };
    all.onclick = () => { for (const p of this.found()) this.ticked.add(p.hex); this.draw(); };
    none.onclick = () => { this.ticked.clear(); this.draw(); };
  }

  get some() { return this.only.checked; }

  /** Offers the whole range, with every plane. */
  start(from, to) {
    // The boxes hold whole minutes, so round outward to keep the first and last moments.
    [this.first, this.last] = [Math.floor(from / 60) * 60, Math.floor(to / 60) * 60 + 60];
    const local = t => { const d = new Date(t * 1000); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
    this.wholeFrom = this.fromBox.value = local(this.first);
    this.wholeTo = this.toBox.value = local(this.last);
    this.touched = this.only.checked = false;
    this.panel.hidden = true;
    this.find.value = this.airlines.value = "";
    this.airlines.offer([]);
    this.planes = [];
    this.ticked = new Set();
    this.loading = (this.loading ?? 0) + 1;
  }

  /** The chosen times, or null where the whole range is wanted. */
  times() {
    const at = (box, whole) => !box.value || box.value === whole ? null : new Date(box.value).getTime() / 1000;
    const from = at(this.fromBox, this.wholeFrom), to = at(this.toBox, this.wholeTo);
    if ((from ?? this.first) >= (to ?? this.last)) throw new Error("The start must be before the end, and inside the range.");
    return { from, to };
  }

  read() {
    const times = this.times();
    if (!this.some) return { ...times, hexes: null };
    const hexes = this.planes.filter(p => this.ticked.has(p.hex)).map(p => p.hex);
    if (!hexes.length) throw new Error("Tick at least one plane.");
    return { ...times, hexes };
  }

  async loadPlanes() {
    const mine = ++this.loading;
    this.count.textContent = "Loading planes…";
    this.list.replaceChildren();
    this.planes = [];
    try {
      const planes = await (await this.load(this.times())).json();
      if (mine !== this.loading) return;
      const counts = new Map();
      for (const p of planes) {
        p.airlines = [...new Set((p.flights ?? "").split(" ").map(airlineCode).filter(Boolean))];
        for (const code of p.airlines) counts.set(code, (counts.get(code) ?? 0) + 1);
      }
      this.airlines.offer(counts.keys(), planeCount(counts));
      for (const p of planes) p.words = `${p.flights} ${p.airlines.map(airlineName).join(" ")} ${p.hex} ${TYPE_NAMES[p.category] ?? ""} ${isMilitary(p.hex) ? "military" : ""}`.toLowerCase();
      this.planes = planes;
      this.draw();
    } catch (error) { if (mine === this.loading) this.count.textContent = error.message; }
  }

  found() {
    const words = this.find.value.toLowerCase().split(",").map(w => w.trim()).filter(Boolean);
    return this.planes.filter(p => this.airlines.wants(...p.airlines) && (!words.length || words.some(w => p.words.includes(w))));
  }

  countTicked() {
    const ticked = this.planes.filter(p => this.ticked.has(p.hex)).length, found = this.found().length;
    this.count.textContent = `${number(ticked)} ticked. Listing ${found > MOST_LISTED ? `the first ${MOST_LISTED} of ${number(found)}; type to narrow it` : number(found)}.`;
  }

  draw() {
    const when = t => new Date(t * 1000).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
    this.list.replaceChildren(...this.found().slice(0, MOST_LISTED).map(p => {
      const row = document.createElement("li"), label = document.createElement("label"), box = document.createElement("input"), text = document.createElement("span"), small = document.createElement("small");
      box.type = "checkbox"; box.value = p.hex; box.checked = this.ticked.has(p.hex);
      const names = p.flights ? p.flights.split(" ") : [];
      text.textContent = names.slice(0, 4).join(", ") + (names.length > 4 ? ` and ${names.length - 4} more` : "") || p.hex.toUpperCase();
      const kind = [...p.airlines.map(airlineName), names.length ? p.hex.toUpperCase() : "", TYPE_NAMES[p.category], isMilitary(p.hex) ? "military" : ""].filter(Boolean).join(", ");
      small.textContent = `${kind ? `${kind} · ` : ""}${when(p.from)} – ${when(p.to)}`;
      text.append(small);
      label.append(box, text);
      row.append(label);
      return row;
    }));
    this.countTicked();
  }
}
