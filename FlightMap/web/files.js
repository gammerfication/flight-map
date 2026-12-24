"use strict";
// The Files tab: exporting the user's history, and choosing where an imported file goes.

let opened = null;   // the file being considered: {token, name, about}
const longTime = t => new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const importPart = new Picker($("i-part"), part => post("planes", { token: opened.token, part }));
const exportPart = new Picker($("x-part"), part => post("planes", { part }));

/** Runs a slow job with its button off, so it cannot be started twice. */
async function busy(button, output, text, work) {
  button.disabled = true;
  output.textContent = text;
  try { output.textContent = await work() ?? ""; }
  catch (error) { output.textContent = error.message; }
  button.disabled = false;
}

function closeChoice() { opened = null; $("i-choice").hidden = true; }

$("i-open").onclick = () => busy($("i-open"), $("i-status"), "Choose a file, then wait while it is checked…", async () => {
  closeChoice();
  const file = await (await post("import/open", {})).json();
  if (!file.token) return "";
  opened = file;
  const { kind, title, note, rows, planes, flights, from, to, apart } = file.about;
  $("i-name").textContent = title || file.name;
  $("i-note").textContent = note || "";
  const days = `from ${longTime(from)} to ${longTime(to)}`;
  importPart.start(from, to);
  $("i-about").textContent = kind === "history" ? `History file: ${number(planes)} aircraft, ${number(rows)} rows, ${days}`
    : `Share file: ${number(flights)} flight${flights === 1 ? "" : "s"}, ${number(rows)} points, ${days}`;
  $("i-warning").textContent = kind === "share" ? "If someone else recorded this, adding it to your history mixes their flights with yours."
    : apart > 1 ? `This was recorded by a receiver ${number(apart * UNITS.nm / UNITS[unit])} ${unit} from yours. Adding it mixes both in your searches and heat maps.` : "";
  document.querySelector('[name="i-into"][value="apart"]').checked = true;
  $("i-warning").hidden = true;
  $("i-choice").hidden = false;
});
$("i-sample").onclick = () => busy($("i-sample"), $("i-status"), "Opening the sample…", async () => {
  closeChoice();
  const { token } = await (await post("import/sample", {})).json();
  const [{ id }] = await (await post("import", { token, mine: false })).json();
  await loadImports();
  await openShared(imports.find(i => i.id === id));
});
const addToMine = () => document.querySelector('[name="i-into"]:checked').value === "mine";
$("i-choice").onchange = () => { $("i-warning").hidden = !$("i-warning").textContent || !addToMine(); };
$("i-cancel").onclick = () => { closeChoice(); $("i-status").textContent = ""; };
$("i-choice").onsubmit = e => {
  e.preventDefault();
  const mine = addToMine(), token = opened.token, isShare = opened.about.kind === "share";
  let part;
  try { part = importPart.read(); } catch (error) { $("i-status").textContent = error.message; return; }
  busy($("i-go"), $("i-status"), "Importing… A long history can take a few minutes.", async () => {
    const [done] = await (await post("import", { token, mine, part })).json();
    closeChoice();
    if (!mine) {
      await loadImports();
      const item = imports.find(i => i.id === done.id);
      // A share file tells a story, so replay it. A whole history is easier to use as a list.
      if (isShare && item) await openShared(item); else await viewImport(done.id);
      return done.existing ? "You already had this file, so it wasn't added again." : "";
    }
    return `Added ${number(done.added)} rows to your history.` + (done.skipped ? ` Skipped ${number(done.skipped)} you already had.` : "");
  });
};

/** Fills in the export range from what is saved so far, unless the user has started choosing. */
async function refreshExport() {
  if (exportPart.touched) return;
  try {
    const [{ first, last }] = await (await api("range?from=0&to=0")).json();
    if (first != null && !exportPart.touched) exportPart.start(first, last);
    $("x-form").hidden = first == null;
    if (first != null) $("x-status").textContent = "";
  } catch (error) { $("x-form").hidden = true; $("x-status").textContent = error.message; }
}
const sharing = () => document.querySelector('[name="x-for"]:checked').value === "share";
$("x-form").onchange = () => {
  $("x-words").hidden = !sharing();
  $("x-title").required = sharing();
  // A few planes are exported without the receiver's own details.
  $("x-private").textContent = exportPart.some ? "With chosen planes, your receiver's location, statistics and log are left out." : "Includes your receiver's exact location.";
};
$("x-form").onchange();
$("x-form").onsubmit = e => {
  e.preventDefault();
  let part;
  try { part = exportPart.read(); } catch (error) { $("x-status").textContent = error.message; return; }
  const share = sharing();
  busy($("x-go"), $("x-status"), "Choose where to save it, then wait while it is written…", async () => {
    const made = await (await post("export", { part, share, title: $("x-title").value, note: $("x-note").value })).json();
    if (!made.name) return "";
    const what = share ? `${number(made.planes)} plane${made.planes === 1 ? "" : "s"} (${number(made.rows)} positions)` : `${number(made.rows)} rows`;
    return `Saved ${what}, from ${longTime(made.from)} to ${longTime(made.to)}, in ${made.name} (${made.bytes < 1e6 ? `${number(Math.ceil(made.bytes / 1000))} KB` : `${number(made.bytes / 1e6, 1)} MB`}).`;
  });
};
