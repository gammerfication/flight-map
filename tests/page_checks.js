"use strict";
// Added to a copy of the map page by test_page.py. Uses the page like a person would, then
// saves the results through the page's own server, where the test reads them.
(async () => {
  const outcomes = [];
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (test, what) => {
    for (let i = 0; i < 200; i++) { if (test()) return; await wait(50); }
    throw new Error(`Timed out: ${what ?? test}`);
  };
  const expect = (good, detail) => { if (!good) throw new Error(detail); };
  const same = (got, want, what = "") => expect(JSON.stringify(got) === JSON.stringify(want), `${what} got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
  const check = async (name, work) => {
    console.log(`Checking: ${name}`);   // shown if the page never finishes
    try { await work(); outcomes.push({ name, good: true, detail: "" }); }
    catch (error) { outcomes.push({ name, good: false, detail: String(error.stack ?? error) }); console.log(`Failed: ${error}`); }
  };
  const change = (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event("input", { bubbles: true })); $(id).dispatchEvent(new Event("change", { bubbles: true })); };
  const press = (id, key) => $(id).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

  const box = (airlines, code) => airlines.list.querySelector(`[value="${code}"]`);

  await check("live map lists the planes", async () => {
    await until(() => receiver && latest && $("rows").children.length === 4);
    same([$("n-total").textContent, $("n-map").textContent, markers.size], ["4", "3", 3]);
    expect(map.getBounds().contains([receiver.lat, receiver.lon]), "the map is not at the receiver");
  });
  await check("live filters, sorting and details", async () => {
    change("f-text", "live1"); same($("rows").children.length, 1, "text filter");
    $("f-clear").click();
    change("f-max", "5000"); same(shown.map(nameOf), ["LIVE2"], "altitude filter");
    $("f-clear").click();
    document.querySelector('[data-sort="alt"]').click(); same(shown[0].alt, 4000, "sorting");
    $("rows").querySelector('[data-hex="a00010"]').click();
    expect(!$("details").hidden && $("d-title").textContent === "LIVE1", "no details");
    $("d-close").click(); expect($("details").hidden, "details stayed open");
  });
  await check("live airline filter", async () => {
    const label = () => liveAirlines.button.textContent;
    same([label(), liveAirlines.list.textContent], ["Any airline", "Alaska Airlines (ASA)"]);
    liveAirlines.button.click(); expect(!liveAirlines.menu.hidden, "the list did not open");
    box(liveAirlines, "ASA").click(); same([shown.map(nameOf), label()], [["ASA123"], "Alaska Airlines (ASA)"], "airline filter"); same(markers.size, 1);
    press("f-airline", "Escape"); expect(liveAirlines.menu.hidden, "Escape did not close the list");
    $("f-clear").click(); same([shown.length, label(), box(liveAirlines, "ASA").checked], [4, "Any airline", false], "clear");
  });
  await check("live filter with several airlines", async () => {
    // Give two other planes an airline for a moment.
    const flights = { a00010: "UAL10", a00011: "SWA11" }, real = latest;
    latest = { ...real, aircraft: real.aircraft.map(a => ({ ...a, flight: flights[a.hex] ?? a.flight })) }; render();
    const label = () => liveAirlines.button.textContent;
    const names = () => shown.map(nameOf).sort();
    liveAirlines.button.click(); same([...liveAirlines.list.querySelectorAll("input")].map(b => b.value), ["ASA", "SWA", "UAL"], "list");
    box(liveAirlines, "ASA").click(); box(liveAirlines, "UAL").click(); same([names(), label()], [["ASA123", "UAL10"], "Alaska Airlines, United Airlines"], "two");
    box(liveAirlines, "SWA").click(); same([names(), label()], [["ASA123", "SWA11", "UAL10"], "3 airlines"], "three");
    box(liveAirlines, "ASA").click(); same(names(), ["SWA11", "UAL10"], "one unticked");
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); expect(liveAirlines.menu.hidden, "clicking elsewhere did not close it");
    latest = real; render(); same([shown.length, box(liveAirlines, "UAL").checked], [0, true], "ticked airlines out of range stay listed");
    liveAirlines.button.click(); box(liveAirlines, "SWA").click(); box(liveAirlines, "SWA").click(); liveAirlines.any.click(); same([shown.length, label(), liveAirlines.menu.hidden], [4, "Any airline", true], "any airline");
    expect(!box(liveAirlines, "UAL"), "airlines out of range stayed after clearing");
    liveAirlines.button.click(); box(liveAirlines, "ASA").click(); liveAirlines.any.click(); expect(!box(liveAirlines, "ASA").checked, "a tick stayed after Any airline");
  });
  await check("airline by name, and in details", async () => {
    change("f-text", "alaska"); same(shown.map(nameOf), ["ASA123"], "airline name typed"); $("f-clear").click();
    $("rows").querySelector('[data-hex="a00013"]').click(); expect(/Alaska Airlines/.test($("d-fields").textContent), "not in details"); $("d-close").click();
  });
  await check("distance unit", async () => {
    const miles = shown.find(a => a.hex === "a00011").dist;
    change("unit", "km"); const km = shown.find(a => a.hex === "a00011").dist;
    change("unit", "mi"); expect(Math.abs(km / miles - 1.609) < .01, `${miles} mi, ${km} km`);
  });
  await check("saved history opens, plays and returns to live", async () => {
    $("h-open").click(); await until(() => archive?.rows);
    $("h-earlier").click(); await wait(100); await until(() => archive?.rows && !$("h-status").textContent.startsWith("Loading"));
    const from = viewTime; $("play").click(); await wait(700);
    expect(playing && viewTime > from, "it did not play"); $("play").click(); expect(!playing, "it did not pause");
    change("slider", String(archive.from + 600)); expect(Math.abs(viewTime - archive.from - 600) < 2, "the slider did not move it");
    $("live").click(); expect(live && !archive && $("history").hidden, "not live again");
  });
  await check("search, tracks and replaying a result", async () => {
    showTab("search"); change("s-text", "TEST1"); $("s-form").requestSubmit();
    await until(() => overlay?.flights?.length === 1);
    same([results.length, $("s-status").textContent], [1, "1 flight"]);
    $("s-rows").querySelector("button").click(); await until(() => archive && selected === "ae1234");
    expect(current.some(a => a.hex === "ae1234" && a.pos), "the plane is not on the map");
    goLive();
  });
  await check("playing one found flight from start to end", async () => {
    showTab("search"); change("s-text", "TEST1"); $("s-form").requestSubmit();
    await until(() => overlay?.flights?.length === 1); const f = results[0];
    const ready = () => until(() => archive?.flight && playing, "the flight did not start");
    const onlyThisFlight = () => {
      same([archive.from, archive.to, selected], [Math.floor(f.from), Math.ceil(f.to) + 1, "ae1234"], "period");
      expect(current.some(a => a.hex === "ae1234" && a.pos), "the plane is not on the map");
    };
    $("s-rows").querySelector(".play").click(); await ready(); onlyThisFlight();
    expect(viewTime < f.from + 60, "did not start at the beginning"); expect(/TEST1/.test($("h-title").textContent), "no name");
    const at = viewTime; await wait(400); expect(viewTime > at, "it did not move");
    archive.next = archive.to + 60;   // other flights were saved later, and it must still stop
    change("speed", "300"); change("slider", String(archive.to - 5)); $("play").click(); await until(() => !playing);
    same([viewTime, archive.flight.hex], [archive.to, "ae1234"], "the end"); onlyThisFlight();
    $("play").click(); expect(playing && viewTime === archive.begin, "did not play again from the start"); $("play").click();
    $("s-show").click(); await until(() => overlay?.flights); $("play").click(); await ready(); onlyThisFlight();
    goLive(); expect(!playing && !archive, "not live again");
  });
  await check("other planes show only when asked for", async () => {
    showTab("search"); change("s-text", ""); $("s-form").requestSubmit();
    await until(() => overlay?.flights?.length > 1); const f = results.find(r => r.hex === "ae1234");
    await playFlight(f); await until(() => archive?.flight && playing); $("play").click();
    const others = results.filter(r => r.hex !== f.hex), friend = others[0], stranger = others.find(r => r.hex !== friend.hex);
    for (const x of archive.frames) x.aircraft = [...x.aircraft.filter(a => a.hex === f.hex), ...[friend, stranger].map(o => ({ hex: o.hex, flight: o.flight, lat: 43, lon: -122, alt_baro: 9000, seen_pos: 0 }))];
    const seen = want => { same([current.map(a => a.hex).sort(), markers.size], [want.map(o => o.hex).sort(), want.length]); };
    render(); expect($("h-only").checked && !$("h-only-box").hidden, "it should start ticked"); seen([f]);
    $("h-only").click(); seen([f, friend, stranger]);
    $("h-only").click(); seen([f]); same($("h-only-text").textContent, "Only this flight");
    const tick = () => $("s-rows").querySelector(`[data-id="${friend.id}"] input`).click();
    tick(); seen([f, friend]); same($("h-only-text").textContent, "Only this and ticked flights"); tick(); seen([f]);
    $("s-rows").querySelector(`[data-id="${f.id}"] button`).click(); await until(() => archive && !archive.flight);
    expect($("h-only-box").hidden && !onlyPlanes(), "the view of all traffic was limited"); goLive(); same(current.length, 4, "live");
  });
  await check("the bottom Play button with several results", async () => {
    change("s-text", "UAL"); $("s-form").requestSubmit(); await until(() => overlay?.flights?.length > 1);
    overlay.chosen = null; $("play").click(); await wait(100);
    expect(overlay && !playing && /Press Play beside/.test($("s-map-status").textContent), "it should ask which flight");
    const f = results[1]; highlight(f.id); $("play").click(); await until(() => archive?.flight && playing); same(archive.flight.id, f.id);
    goLive(); $("s-form").reset(); await wait(50);
  });
  await check("a very long flight loads in parts", async () => {
    const f = results[0];
    await playFlight(f); archive.flight = { ...f, to: archive.to + 600 };
    const end = archive.to; change("speed", "300"); change("slider", String(end - 5)); $("play").click();
    await until(() => archive?.from === end, "the next part did not load"); goLive();
  });
  await check("summary of the saved data", async () => {
    showTab("search"); await until(() => !$("a-tiles").hidden);
    const truth = (await (await post("summary", { timeZone: "America/Los_Angeles" })).json())[0];
    same($("a-planes").textContent, String(truth.planes)); same($("a-flights").textContent, String(truth.flights));
    expect(/Busiest day.*planes/.test($("a-fields").textContent) && /United Airlines: \d+ flights/.test($("a-fields").textContent) && /MB/.test($("a-fields").textContent), $("a-fields").textContent);
    $("a-box").open = false; await wait(100); same([localStorage.getItem("summary"), $("a-line").textContent], ["closed", `${truth.planes} planes, ${truth.flights} flights`]);
    drawSummary({ ...truth, days: 1, covered: 222 }, ""); expect($("a-days").parentElement.textContent === "1day" && /3\.7 hours/.test($("a-fields").textContent), "one day, or part of an hour");
    $("a-box").open = true; drawSummary(null, "Nothing is saved here yet."); expect($("a-tiles").hidden && $("a-fields").hidden && $("a-status").textContent, "old numbers stayed");
    loadSummary(); await until(() => !$("a-tiles").hidden && !$("a-status").textContent);
  });
  await check("searching by several airlines", async () => {
    const label = () => searchAirlines.button.textContent, rows = () => searchAirlines.list.children.length;
    showTab("search"); await until(() => rows() === 3);
    expect(/United Airlines \(UAL\): \d+ planes/.test(searchAirlines.list.textContent), searchAirlines.list.textContent);
    $("s-form").reset(); await wait(50); searchAirlines.button.click(); box(searchAirlines, "UAL").click(); $("s-form").requestSubmit();
    await until(() => /flights$/.test($("s-status").textContent) && results.length > 1);
    expect(results.every(f => f.flight.startsWith("UAL")), "wrong flights for one"); const one = results.length;
    expect(/United Airlines/.test($("s-rows").textContent), "no name");
    box(searchAirlines, "SWA").click(); same([readFilter().airline, label()], ["SWA,UAL", "Southwest Airlines, United Airlines"]); $("s-form").requestSubmit();
    await until(() => results.length > one); same([...new Set(results.map(f => f.flight.slice(0, 3)))].sort(), ["SWA", "UAL"], "two airlines");
    $("heat-go").click(); await until(() => overlay?.heat); goLive();
    $("v-save").click(); $("v-name").querySelector("input").value = "By airline"; $("v-name").querySelector("button").click();
    await until(() => saved.searches.length === 1); searchAirlines.value = ""; searchAirlines.offer([]); same([rows(), searchAirlines.none.hidden], [0, false], "empty list");
    change("v-list", "By airline"); same(readFilter().airline, "SWA,UAL", "saved search");
    await until(() => rows() === 3); same([box(searchAirlines, "UAL").checked, box(searchAirlines, "DAL").checked], [true, false], "after the list loads");
    fillSearch({ fields: { "s-airline": "UAL" } }); same(readFilter().airline, "UAL", "a search saved before several could be ticked");
    $("v-delete").click(); $("v-delete").click(); await until(() => !saved.searches.length);
    $("s-form").reset(); same([readFilter().airline, label()], [null, "Any airline"], "reset"); await wait(50);
  });
  await check("saved searches", async () => {
    change("s-text", "UAL"); $("v-save").click(); $("v-name").querySelector("input").value = "United"; $("v-name").querySelector("button").click();
    await until(() => saved.searches.length === 1); change("s-text", ""); results = [];   // so old results can't pass
    change("v-list", [...$("v-list").options].find(o => o.textContent === "United").value);
    await until(() => $("s-text").value === "UAL"); await until(() => results.length > 1);
    expect(results.every(f => f.flight.startsWith("UAL")), "wrong flights");
  });
  await check("heat map", async () => {
    $("s-form").reset(); await wait(50); $("heat-go").click(); await until(() => overlay?.heat);
    expect(!$("heat-legend").hidden && !$("s-heat").hidden && $("heat-hours").querySelectorAll("button").length === 168, "legend or hours missing");
    goLive(); expect($("heat-legend").hidden, "legend stayed");
  });
  await check("receiver tab", async () => {
    showTab("receiver"); change("r-days", "7"); await until(() => health?.size === 3600 && $("r-charts").children.length === 6);
    same($("r-charts").querySelectorAll("svg").length, 6);
    expect($("r-charts").querySelectorAll(".series").length >= 7, "lines missing");
    expect(/made-up warning/.test($("r-notes").textContent), "unusual messages missing");
    press("r-charts", "ArrowLeft"); expect($("r-time").textContent !== "Latest values", "arrow key did nothing");
  });
  await check("choosing planes and times to export", async () => {
    showTab("shared"); await until(() => exportPart.fromBox.value);
    same(exportPart.read(), { from: null, to: null, hexes: null }, "default");
    exportPart.only.click(); await until(() => exportPart.planes.length > 30);
    exportPart.find.value = "helicopter"; exportPart.find.oninput(); same(exportPart.found().map(p => p.hex), ["ae1234"]);
    exportPart.list.querySelector("input").click(); same(exportPart.read().hexes, ["ae1234"]);
    exportPart.list.querySelector("input").click(); exportPart.find.value = ""; const flown = exportPart.airlines; box(flown, "SWA").click();
    same(exportPart.found().length, 12, "airline"); expect(/Southwest Airlines/.test(exportPart.list.textContent), "no name");
    [...exportPart.panel.querySelectorAll("button")].find(b => b.textContent === "Tick all listed").click(); same(exportPart.read().hexes.length, 12, "tick all listed");
    box(flown, "UAL").click(); same([exportPart.found().length, flown.button.textContent], [exportPart.planes.filter(p => /SWA|UAL/.test(p.flights)).length, "Southwest Airlines, United Airlines"], "two airlines");
    expect(exportPart.found().length > 12, "the second airline added nothing");
    flown.any.click(); exportPart.find.value = "southwest"; exportPart.find.oninput(); same(exportPart.found().length, 12, "name typed");
    document.querySelector('[name="x-for"][value="share"]').click(); expect(!$("x-words").hidden && $("x-title").required, "no title box");
  });
  await check("a shared file shows its title and note as plain text", async () => {
    $("i-open").click(); await until(() => !$("i-choice").hidden); same($("i-note").textContent, "<b>Plain</b> text");
    $("i-go").click(); await until(() => !$("story").hidden);
    expect($("y-title").textContent.startsWith("Tricky <img"), "title changed"); same($("y-note").textContent, "<b>Plain</b> text");
    await wait(300); expect(!window.injected && !$("story").querySelector("img, b"), "markup from the file was used");
    expect(!playing && viewTime < archive.from + 60 && selected === "ae9999", "not ready to play");
  });
  await check("a shared replay skips empty hours and plays again", async () => {
    change("speed", "300"); $("y-play").click(); let jumped = 0, before = viewTime;
    for (let i = 0; i < 200 && (playing || i < 5); i++) { jumped = Math.max(jumped, viewTime - before); before = viewTime; await wait(50); }
    expect(jumped > 7 * 3600, `longest jump ${jumped} s`); same($("y-play").textContent, "Play again");
    expect(current.some(a => a.pos), "ended on an empty map");
    $("y-play").click(); await wait(200); expect(playing && viewTime < archive.from + 600, "did not start again"); $("y-play").click();
    $("live").click(); expect($("story").hidden && map.getBounds().contains([receiver.lat, receiver.lon]), "did not come home");
  });
  await check("opening it again does not add a copy", async () => {
    showTab("shared"); $("i-open").click(); await until(() => !$("i-choice").hidden); $("i-go").click();
    await until(() => /already had/.test($("i-status").textContent)); same(imports.length, 1); goLive();
  });
  await check("removing it, then trying the sample", async () => {
    showTab("shared"); await wait(300);
    const remove = () => $("i-rows").querySelector('[data-do="remove"]').click();
    remove(); same(imports.length, 1, "one click must not remove"); remove(); await until(() => !$("i-sample").hidden);
    $("i-sample").click(); await until(() => !$("story").hidden && /made up/.test($("y-title").textContent)); same(archive.planes, 4);
    $("y-list").click(); await until(() => results.length === 4); goLive();
  });
  await check("no script errors", async () => same(pageErrors, []));

  await post("saved", { testResults: outcomes });
})();
