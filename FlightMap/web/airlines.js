"use strict";
// Airline names, found from the three-letter code that starts a callsign: ASA123 is Alaska Airlines.
// Airlines without a name here still work, and show their code.
const AIRLINES = {
  // United States and Canada
  AAL: "American Airlines", AAY: "Allegiant Air", ACA: "Air Canada", ASA: "Alaska Airlines",
  ASH: "Mesa Airlines", AWI: "Air Wisconsin", DAL: "Delta Air Lines",
  EDV: "Endeavor Air", ENY: "Envoy Air", FFT: "Frontier Airlines", GJS: "GoJet Airlines",
  HAL: "Hawaiian Airlines", JBU: "JetBlue", JIA: "PSA Airlines", JZA: "Jazz Aviation",
  MXY: "Breeze Airways", NKS: "Spirit Airlines", PDT: "Piedmont Airlines", POE: "Porter Airlines",
  QXE: "Horizon Air", ROU: "Air Canada Rouge", RPA: "Republic Airways", SCX: "Sun Country Airlines",
  SKW: "SkyWest Airlines", SWA: "Southwest Airlines", TSC: "Air Transat", UAL: "United Airlines",
  UCA: "CommuteAir", VXP: "Avelo Airlines", WJA: "WestJet",
  // Private jets, medical couriers and government
  EJA: "NetJets", LBQ: "Quest Diagnostics", LXJ: "Flexjet", RCH: "US Air Force (Reach)",
  SKQ: "Labcorp", TLK: "Starlink Aviation",
  // Cargo
  ABX: "ABX Air", ATN: "Air Transport International", CKS: "Kalitta Air", CLX: "Cargolux",
  FDX: "FedEx Express", GEC: "Lufthansa Cargo", GTI: "Atlas Air", UPS: "UPS Airlines",
  // Latin America and the Caribbean
  AMX: "Aeromexico", ARG: "Aerolineas Argentinas", AVA: "Avianca", BMA: "BermudAir", BWA: "Caribbean Airlines",
  CMP: "Copa Airlines", GLO: "Gol", LAN: "LATAM Airlines", TAM: "LATAM Brasil",
  VOI: "Volaris",
  // Europe
  AEE: "Aegean Airlines", AFR: "Air France", AUA: "Austrian Airlines", ITY: "ITA Airways",
  CFG: "Condor", BAW: "British Airways", BEL: "Brussels Airlines", DLH: "Lufthansa", EIN: "Aer Lingus",
  EWG: "Eurowings", EXS: "Jet2", EZY: "easyJet", FIN: "Finnair",
  IBE: "Iberia", ICE: "Icelandair", KLM: "KLM", LOT: "LOT Polish Airlines",
  RYR: "Ryanair", SAS: "SAS", SWR: "Swiss", TAP: "TAP Air Portugal",
  THY: "Turkish Airlines", VIR: "Virgin Atlantic", VLG: "Vueling", WZZ: "Wizz Air",
  // Middle East and Africa
  ELY: "El Al", ETD: "Etihad Airways", ETH: "Ethiopian Airlines", KAC: "Kuwait Airways",
  MSR: "EgyptAir", QTR: "Qatar Airways", RAM: "Royal Air Maroc", RJA: "Royal Jordanian",
  SVA: "Saudia", UAE: "Emirates",
  // Asia and the Pacific
  AIC: "Air India", ANA: "All Nippon Airways", ANZ: "Air New Zealand", AAR: "Asiana Airlines",
  CAL: "China Airlines", CCA: "Air China", CES: "China Eastern Airlines", CPA: "Cathay Pacific",
  CSN: "China Southern Airlines", EVA: "EVA Air", JAL: "Japan Airlines", KAL: "Korean Air",
  PAL: "Philippine Airlines", QFA: "Qantas", SIA: "Singapore Airlines", THA: "Thai Airways",
};

/** The airline code in a callsign, or null for a registration such as N123AB. */
const airlineCode = flight => /^\s*([A-Z]{3})\d/i.exec(flight || "")?.[1].toUpperCase() ?? null;
const airlineName = code => Object.hasOwn(AIRLINES, code) ? AIRLINES[code] : null;
const airlineTitle = code => airlineName(code) ? `${airlineName(code)} (${code})` : code;
/** Sorts airline codes by name. Airlines without a name go last. */
const byAirlineName = (a, b) => !airlineName(a) - !airlineName(b) || airlineTitle(a).localeCompare(airlineTitle(b));

/** The text that adds a number of planes to an airline, from a Map of counts. */
const planeCount = counts => code => counts.has(code) ? `: ${number(counts.get(code))} plane${counts.get(code) === 1 ? "" : "s"}` : "";

/** A drop-down list where any number of airlines can be ticked. None ticked means any airline. */
class AirlineList {
  /** @param changed is called when the user changes the choice. */
  constructor(host, changed = () => {}) {
    this.picked = new Set();
    this.codes = [];
    this.extra = () => "";
    const make = (tag, props) => Object.assign(document.createElement(tag), props);
    this.button = make("button", { type: "button", className: "airline-open" });
    this.menu = make("div", { className: "airline-menu", hidden: true });
    this.any = make("button", { type: "button", textContent: "Any airline" });
    this.list = make("ul", {});
    this.none = make("p", { textContent: "No airlines to list." });
    this.menu.setAttribute("role", "group");
    this.menu.setAttribute("aria-label", "Airlines");
    this.menu.append(this.any, this.list, this.none);
    host.replaceChildren(this.button, this.menu);

    this.button.onclick = () => this.open(this.menu.hidden);
    this.any.onclick = () => { this.value = ""; this.button.focus(); changed(); };
    this.list.oninput = e => {
      if (e.target.checked) this.picked.add(e.target.value); else this.picked.delete(e.target.value);
      this.listed = null;       // the rows no longer show the choice they were made with
      this.show();
      changed();
    };
    host.onkeydown = e => {
      if (e.key === "Escape" && !this.menu.hidden) { this.open(false); this.button.focus(); }
    };
    // Clicking or tabbing anywhere else closes the list.
    for (const type of ["pointerdown", "focusin"]) document.addEventListener(type, e => {
      if (!this.menu.hidden && !host.contains(e.target)) this.open(false);
    }, true);
    this.open(false);
  }

  /** The ticked codes with commas between them, which is also how a search is saved. */
  get value() { return [...this.picked].sort().join(","); }
  set value(text) {
    this.picked = new Set(String(text ?? "").split(",").filter(code => /^[A-Z]{3}$/.test(code)));
    this.open(false);
  }

  /** Whether any of these codes is wanted. */
  wants(...codes) { return !this.picked.size || codes.some(code => this.picked.has(code)); }

  /** Sets which airlines to list. "extra" adds text such as a count. */
  offer(codes, extra = () => "") {
    this.codes = [...codes];
    this.extra = extra;
    this.show();
  }

  open(on) {
    this.menu.hidden = !on;
    this.button.setAttribute("aria-expanded", on);
    this.show();
    if (on) this.menu.scrollIntoView({ block: "nearest" });
  }

  show() {
    const picked = [...this.picked].sort(byAirlineName);
    const text = !picked.length ? "Any airline" : picked.length === 1 ? airlineTitle(picked[0])
      : picked.length === 2 ? picked.map(code => airlineName(code) ?? code).join(", ") : `${picked.length} airlines`;
    if (this.button.textContent !== text) this.button.textContent = text;
    this.button.title = picked.map(airlineTitle).join("\n");
    this.button.setAttribute("aria-label", `Airline: ${text}`);
    // Rows must not move under the pointer, so a list that is open stays as it is.
    if (!this.menu.hidden && this.list.children.length) return;
    // Ticked airlines stay listed even when they have no planes here.
    const rows = [...new Set([...this.codes, ...picked])].sort(byAirlineName).map(code => [code, airlineTitle(code) + this.extra(code), this.picked.has(code)]);
    const now = JSON.stringify(rows);
    if (now === this.listed) return;
    this.listed = now;
    this.none.hidden = rows.length > 0;
    this.list.replaceChildren(...rows.map(([code, title, ticked]) => {
      const row = document.createElement("li"), label = document.createElement("label"), box = document.createElement("input");
      box.type = "checkbox"; box.value = code; box.checked = ticked;
      label.append(box, title);
      row.append(label);
      return row;
    }));
  }
}
