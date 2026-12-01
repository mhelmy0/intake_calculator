/* ============================================================
   Module: Automations (Tools › Automations) — browser port of the
   legacy "Plant Automation" Flask app. Keeps its task pattern: each task
   declares id, name, description, fields and run(params, log); the form is
   generated from the fields. Files are processed in the browser — nothing is
   uploaded; the filled workbook is offered as a download (the original file
   is never changed). Form values (not files) and a short run history are kept
   in this browser.
   ============================================================ */
(function (RO) {
"use strict";

const { escHtml: esc } = RO.util;
const PREF_KEY = "rocalc.automate.params", HIST_KEY = "rocalc.automate.runs";

/* ---------- task registry ---------- */
const TASKS = [{
  id: "lab_report_filler",
  name: "Lab report → Excel filler",
  description: "Reads the daily lab report PDFs (Old Jabal / New Jabal water quality) and fills the matching date rows of the monthly summary workbook.",
  fields: [
    { key: "pdfs", label: "Daily lab report PDFs (one per day)", type: "files", accept: ".pdf,application/pdf", folder: true, hint: "Choose the files, or a whole month folder (sub-folders are ignored, like the original tool)" },
    { key: "xlsx", label: "Monthly summary workbook (.xlsx)", type: "file", accept: ".xlsx", hint: "Your file is not changed — the filled copy is downloaded" },
    { key: "sheet_name", label: "Sheet name", type: "text", default: "Sheet1", remember: true },
    { key: "overwrite", label: "Overwrite rows that already have data", type: "checkbox", default: false, remember: true },
    { key: "new_month", label: "New month: if the workbook still has last month's dates, re-date it to the PDFs' month and clear the old readings", type: "checkbox", default: true, remember: true }
  ],
  async run(params, log) {
    const read = async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
    const pdfs = await Promise.all((params.pdfs || []).map(read));
    const xlsx = params.xlsx ? await read(params.xlsx) : null;
    const res = await RO.labFiller.run({ pdfs, xlsx, sheet_name: params.sheet_name, overwrite: params.overwrite, new_month: params.new_month }, log);
    return Object.assign(res, { downloadName: xlsx && xlsx.name });
  }
}];
const byId = id => TASKS.find(t => t.id === id);

let ROOT = null, META = null, TABS = null, ACTIONS = null;
let current = null;                          // task id or null (list)
let files = {};                              // key → File[] | File
let last = null;                             // { result, log, error, output, downloadName }
let running = false;

const prefs = () => { try { return JSON.parse(localStorage.getItem(PREF_KEY) || "{}"); } catch (e) { return {}; } };
const savePrefs = (id, vals) => { try { const p = prefs(); p[id] = vals; localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch (e) { /* not persisted */ } };
const history = () => { try { return JSON.parse(localStorage.getItem(HIST_KEY) || "[]"); } catch (e) { return []; } };
const addHistory = h => { try { localStorage.setItem(HIST_KEY, JSON.stringify([h].concat(history()).slice(0, 10))); } catch (e) { /* ignore */ } };
const corners = () => '<i class="corner tl"></i><i class="corner tr"></i><i class="corner bl"></i><i class="corner br"></i>';

/* ---------- pages ---------- */
function renderList() {
  META.textContent = "Repetitive plant paperwork, automated — files are processed in your browser, nothing is uploaded";
  ROOT.innerHTML = `<div class="in-page"><div class="am-cards">${TASKS.map(t => `
    <a class="blueprint in-sec am-card" href="#/automate/${t.id}">${corners()}<h2>${esc(t.name)}</h2><p class="dim">${esc(t.description)}</p><span class="am-open">Open →</span></a>`).join("")}</div></div>`;
}

function fieldHtml(t, f, vals) {
  if (f.type === "files" || f.type === "file") {
    const cur = files[f.key], n = Array.isArray(cur) ? cur.length : cur ? 1 : 0;
    const names = Array.isArray(cur) ? cur.map(x => x.name) : cur ? [cur.name] : [];
    return `<div class="field in-field am-file" data-drop="${f.key}"><label><span>${esc(f.label)}</span></label>
      <div class="am-file-row">
        <label class="btn btn-secondary btn-sm">${f.type === "files" ? "Choose files" : "Choose file"}<input type="file" data-file="${f.key}" accept="${esc(f.accept || "")}"${f.type === "files" ? " multiple" : ""} hidden></label>
        ${f.folder ? `<label class="btn btn-secondary btn-sm">Choose folder<input type="file" data-file="${f.key}" data-folder="1" webkitdirectory hidden></label>` : ""}
        <span class="${n ? "" : "dim"}" data-count="${f.key}">${n ? (f.type === "files" ? `${n} PDF${n > 1 ? "s" : ""} selected` : esc(names[0])) : "nothing selected — or drop here"}</span></div>
      ${n && f.type === "files" ? `<div class="am-names dim">${esc(names.slice(0, 40).join(" · "))}${names.length > 40 ? ` · +${names.length - 40} more` : ""}</div>` : ""}
      <div class="in-help">${esc(f.hint || "")}</div></div>`;
  }
  if (f.type === "checkbox") return `<label class="pl-check"><input type="checkbox" data-key="${f.key}"${vals[f.key] ? " checked" : ""}><span>${esc(f.label)}</span></label>`;
  return `<div class="field in-field"><label for="am_${f.key}"><span>${esc(f.label)}</span></label><div class="in-wrap"><input class="input" id="am_${f.key}" data-key="${f.key}" value="${esc(vals[f.key] ?? f.default ?? "")}" placeholder="${esc(f.placeholder || "")}"></div><div class="in-help">${esc(f.hint || "")}</div></div>`;
}

function renderTask() {
  const t = byId(current);
  if (!t) { current = null; renderList(); return; }
  META.textContent = t.description;
  const vals = Object.assign(Object.fromEntries(t.fields.map(f => [f.key, f.default])), prefs()[t.id] || {});
  const res = last && last.task === t.id ? last : null;
  const logHtml = res && res.log.length ? `<div class="am-log">${res.log.map(l => {
      const k = /^FILLED/.test(l) ? "ok" : /^SKIPPED/.test(l) ? "skip" : /^ERROR/.test(l) ? "err" : "info";
      return `<div class="am-line am-${k}">${k !== "info" ? `<span class="tag ${k === "ok" ? "tag-accent" : k === "skip" ? "tag-outline" : "tag-solid"}">${l.slice(0, 7).trim()}</span>` : ""}<span>${esc(k === "info" ? l : l.slice(8))}</span></div>`; }).join("")}</div>` : "";
  const resultHtml = !res ? `<p class="dim">Choose the files and press Run.</p>`
    : res.error ? `<div class="res-check"><span class="tag tag-solid">ERROR</span><span>${esc(res.error)}</span></div>${logHtml}`
    : `<div class="kpis"><div class="kpi"><div class="kpi-l">Filled</div><div class="kpi-v">${res.result.filled}</div><div class="kpi-u">rows</div></div>
        <div class="kpi"><div class="kpi-l">Skipped</div><div class="kpi-v">${res.result.skipped}</div><div class="kpi-u">files</div></div>
        <div class="kpi"><div class="kpi-l">Errors</div><div class="kpi-v">${res.result.errors}</div><div class="kpi-u">files</div></div></div>
      <div class="am-download">${res.output ? `<button class="btn btn-primary" data-act="download">Download filled workbook</button><span class="dim">${esc(res.downloadName)}</span>` : `<span class="dim">Nothing was filled, so there is nothing to download.</span>`}</div>${logHtml}`;
  const hist = history().filter(h => h.task === t.id);
  ROOT.innerHTML = `<div class="in-page"><div class="in-cols">
    <div class="in-left"><section class="blueprint in-sec">${corners()}<div class="sec-head"><span class="sec-num">01</span><h2>Inputs</h2><a class="sec-aside" href="#/automate">All automations</a></div>
      <form class="am-form" novalidate>${t.fields.map(f => fieldHtml(t, f, vals)).join("")}
      <div class="am-run"><button class="btn btn-primary" data-act="run" type="submit"${running ? " disabled" : ""}>${running ? "Running…" : "Run"}</button><span class="dim">Processed in your browser — nothing is uploaded.</span></div></form></section>
      ${hist.length ? `<section class="blueprint in-sec">${corners()}<div class="sec-head"><span class="sec-num">02</span><h2>Recent runs</h2><span class="sec-aside">this browser</span></div>
        <table class="table"><thead><tr><th>When</th><th>Workbook</th><th class="r">PDFs</th><th class="r">Filled</th><th class="r">Skipped</th><th class="r">Errors</th></tr></thead><tbody>
        ${hist.map(h => `<tr><td>${esc(h.at)}</td><td>${esc(h.xlsx || "")}</td><td class="r">${h.pdfs}</td>${h.error ? `<td colspan="3" class="dim">${esc(h.error)}</td>` : `<td class="r">${h.filled}</td><td class="r">${h.skipped}</td><td class="r">${h.errors}</td>`}</tr>`).join("")}</tbody></table>
        <p class="dim">Filled workbooks are not kept — download them after each run.</p></section>` : ""}</div>
    <aside class="in-right"><section class="blueprint in-sec in-results">${corners()}<div class="res-head"><h2>Result</h2></div>${resultHtml}</section></aside></div></div>`;
}
function render() { if (!ROOT) return; if (current) renderTask(); else renderList(); RO.app.refresh(); }

/* ---------- actions ---------- */
function collect(t) {
  const out = {};
  t.fields.forEach(f => {
    if (f.type === "files" || f.type === "file") out[f.key] = files[f.key] || (f.type === "files" ? [] : null);
    else if (f.type === "checkbox") { const el = ROOT.querySelector(`[data-key="${f.key}"]`); out[f.key] = !!(el && el.checked); }
    else { const el = ROOT.querySelector(`[data-key="${f.key}"]`); out[f.key] = el ? el.value.trim() : ""; }
  });
  return out;
}
async function runTask() {
  const t = byId(current);
  if (!t || running) return;
  const params = collect(t);
  savePrefs(t.id, Object.fromEntries(t.fields.filter(f => f.remember).map(f => [f.key, params[f.key]])));   // saved before the run, like the original
  running = true; render();
  const log = [];
  const at = new Date().toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  try {
    const r = await t.run(params, m => log.push(m));
    last = { task: t.id, result: r.result, output: r.output, downloadName: r.downloadName, log };
    addHistory({ task: t.id, at, xlsx: r.downloadName, pdfs: (params.pdfs || []).length, filled: r.result.filled, skipped: r.result.skipped, errors: r.result.errors });
  } catch (e) {
    last = { task: t.id, error: (e && e.message) || String(e), log };
    addHistory({ task: t.id, at, xlsx: params.xlsx && params.xlsx.name, pdfs: (params.pdfs || []).length, error: last.error });
  } finally { running = false; render(); }
}
function download() {
  if (!last || !last.output) return;
  const url = URL.createObjectURL(new Blob([last.output], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a"); a.href = url; a.download = last.downloadName || "filled.xlsx";
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function takeFiles(key, list, folder) {
  const t = byId(current), f = t && t.fields.find(x => x.key === key);
  if (!f) return;
  let arr = Array.from(list || []);
  if (folder) arr = arr.filter(x => !x.webkitRelativePath || x.webkitRelativePath.split("/").length === 2);   // top level only
  if (f.type === "files") files[key] = arr.filter(x => /\.pdf$/i.test(x.name));
  else files[key] = arr.find(x => /\.xlsx$/i.test(x.name)) || null;
  last = null; render();
}

RO.registerModule({
  id: "automate",
  title: "Automations",
  pageTitle: () => (current ? byId(current).name : "Automations"),
  mount(ctx) {
    ROOT = ctx.root; META = ctx.meta; TABS = ctx.tabs; ACTIONS = ctx.actions;
    ROOT.classList.remove("mod-layout"); ROOT.classList.add("mod-scroll");
    ROOT.addEventListener("click", e => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      if (b.dataset.act === "run") { e.preventDefault(); runTask(); }
      if (b.dataset.act === "download") download();
    });
    ROOT.addEventListener("submit", e => { e.preventDefault(); runTask(); });
    ROOT.addEventListener("change", e => { const el = e.target; if (el.dataset.file) { takeFiles(el.dataset.file, el.files, !!el.dataset.folder); el.value = ""; } });
    ROOT.addEventListener("dragover", e => { if (e.target.closest("[data-drop]")) { e.preventDefault(); e.target.closest("[data-drop]").classList.add("over"); } });
    ROOT.addEventListener("dragleave", e => { const d = e.target.closest("[data-drop]"); if (d) d.classList.remove("over"); });
    ROOT.addEventListener("drop", e => {
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      const all = Array.from(e.dataTransfer.files);
      if (all.some(x => /\.pdf$/i.test(x.name))) takeFiles("pdfs", all);
      if (all.some(x => /\.xlsx$/i.test(x.name))) takeFiles("xlsx", all);
    });
    render();
  },
  onRoute(sub) { const nx = sub && byId(sub) ? sub : null; if (nx !== current) { current = nx; files = {}; last = null; } render(); },
  onShow() { render(); },
  reset() { files = {}; last = null; render(); },
  api: { TASKS, takeFiles: (k, l) => takeFiles(k, l), run: runTask, last: () => last, files: () => files }
});
})(window.RO = window.RO || {});
