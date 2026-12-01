/* ============================================================
   Lab Report → Excel Filler — browser port of
   legacy/Plant Automation/tasks/lab_report_filler.py (Flask + pdfplumber + openpyxl).
   Spec: legacy/Plant Automation/PRD.md §3–4 (quirks kept on purpose — identical output).

   Three parts, no DOM:
     1. pdfTables(bytes)  — pdfplumber's default "lines" table finder re-implemented on
        pdf.js (ruling edges → snap/join → intersections → cells → tables → rows → cell text).
     2. Xlsx              — reads / patches an .xlsx in place (JSZip + DOM): only the target
        cells change, so formulas, styles, merges, charts and conditional formats survive.
        Cell values follow openpyxl (data_only=False) rules: formula cells read as "=…" text,
        date-formatted numbers read as dates.
     3. run(input, log)   — the task, line for line from the Python version.
   ============================================================ */
(function (RO) {
"use strict";

const FIELD_KEYS = ["PH", "TDS", "FRC", "Conductivity", "Turbitity", "Temperature"];
const DESC_TO_KEY = { "PH": "PH", "TDS (mg/l)": "TDS", "Free Residual Chlorine": "FRC", "Conductivity": "Conductivity", "Turbitity": "Turbitity", "Temperature": "Temperature" };

/* ============================================================ 1. PDF tables (pdfplumber "lines" strategy) */
const TOL = 3;                  // snap / join / intersection / text tolerances (pdfplumber defaults)
const EDGE_MIN = 3;

async function loadPdfjs() {
  if (RO.pdftoolsLibs) return RO.pdftoolsLibs();
  throw new Error("PDF library not available");
}

const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Straight path segments of painted paths on page 1, in top-left page coordinates. */
function pathSegments(opList, OPS, view) {
  const H = view[3], X0 = view[0];
  const segs = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  let pending = [];
  const paintOps = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i], args = opList.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = mul(args, ctm);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (args && args[0]) ctm = mul(args[0], ctm); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.constructPath) {
      const [ops, coords] = args;
      let k = 0, cur = null, start = null;
      for (const op of ops) {
        if (op === OPS.moveTo) { cur = apply(ctm, coords[k], coords[k + 1]); start = cur; k += 2; }
        else if (op === OPS.lineTo) { const p = apply(ctm, coords[k], coords[k + 1]); if (cur) pending.push([cur, p]); cur = p; k += 2; }
        else if (op === OPS.rectangle) {
          const [x, y, w, h] = coords.slice(k, k + 4); k += 4;
          const a = apply(ctm, x, y), b = apply(ctm, x + w, y), c = apply(ctm, x + w, y + h), d = apply(ctm, x, y + h);
          pending.push([a, b], [b, c], [c, d], [d, a]); cur = a; start = a;
        }
        else if (op === OPS.curveTo) { cur = apply(ctm, coords[k + 4], coords[k + 5]); k += 6; }
        else if (op === OPS.curveTo2 || op === OPS.curveTo3) { cur = apply(ctm, coords[k + 2], coords[k + 3]); k += 4; }
        else if (op === OPS.closePath) { if (cur && start) pending.push([cur, start]); cur = start; }
      }
    } else if (paintOps.has(fn)) { segs.push(...pending); pending = []; }
    else if (fn === OPS.endPath) pending = [];
  }
  return segs.map(([p, q]) => [[p[0] - X0, H - p[1]], [q[0] - X0, H - q[1]]]);
}

/** Axis-aligned edges: v {x, top, bottom}, h {y, x0, x1} (diagonals ignored, like pdfplumber). */
function toEdges(segs) {
  const v = [], h = [];
  segs.forEach(([p, q]) => {
    if (Math.abs(p[0] - q[0]) < 1e-6) v.push({ x: p[0], top: Math.min(p[1], q[1]), bottom: Math.max(p[1], q[1]) });
    else if (Math.abs(p[1] - q[1]) < 1e-6) h.push({ y: p[1], x0: Math.min(p[0], q[0]), x1: Math.max(p[0], q[0]) });
  });
  return { v, h };
}
/** cluster_list: sorted values, a new cluster when the gap to the previous value > tol. */
function snap(list, key) {
  const idx = list.map((e, i) => i).sort((a, b) => list[a][key] - list[b][key]);
  let group = [];
  const flush = () => { if (!group.length) return; const m = group.reduce((a, i) => a + list[i][key], 0) / group.length; group.forEach(i => { list[i][key] = m; }); group = []; };
  let last = null;
  idx.forEach(i => { const val = list[i][key]; if (last !== null && val > last + TOL) flush(); group.push(i); last = val; });
  flush();
}
function join(list, key, lo, hi) {
  const out = [];
  const groups = {};
  list.forEach(e => { (groups[e[key]] = groups[e[key]] || []).push(e); });
  Object.values(groups).forEach(g => {
    g.sort((a, b) => a[lo] - b[lo]);
    let cur = Object.assign({}, g[0]);
    for (let i = 1; i < g.length; i++) {
      if (g[i][lo] <= cur[hi] + TOL) { if (g[i][hi] > cur[hi]) cur[hi] = g[i][hi]; }
      else { out.push(cur); cur = Object.assign({}, g[i]); }
    }
    out.push(cur);
  });
  return out;
}
function tablesFromEdges(E) {
  snap(E.v, "x"); snap(E.h, "y");
  const v = join(E.v, "x", "top", "bottom").filter(e => e.bottom - e.top >= EDGE_MIN);
  const h = join(E.h, "y", "x0", "x1").filter(e => e.x1 - e.x0 >= EDGE_MIN);
  // intersections
  const inter = new Map();
  const K = (x, y) => x + "," + y;
  v.forEach((ve, vi) => h.forEach((he, hi) => {
    if (ve.top <= he.y + TOL && ve.bottom >= he.y - TOL && ve.x >= he.x0 - TOL && ve.x <= he.x1 + TOL) {
      const k = K(ve.x, he.y);
      const it = inter.get(k) || { x: ve.x, y: he.y, v: new Set(), h: new Set() };
      it.v.add(vi); it.h.add(hi); inter.set(k, it);
    }
  }));
  const pts = [...inter.values()].sort((a, b) => a.x - b.x || a.y - b.y);
  const share = (a, b, t) => { for (const e of a[t]) if (b[t].has(e)) return true; return false; };
  const connects = (a, b) => (a.x === b.x && share(a, b, "v")) || (a.y === b.y && share(a, b, "h"));
  const cells = [];
  pts.forEach((pt, i) => {
    const rest = pts.slice(i + 1), below = rest.filter(p => p.x === pt.x), right = rest.filter(p => p.y === pt.y);
    outer: for (const b of below) {
      if (!connects(pt, b)) continue;
      for (const r of right) {
        if (!connects(pt, r)) continue;
        const br = inter.get(K(r.x, b.y));
        if (br && connects(br, r) && connects(br, b)) { cells.push([pt.x, pt.y, br.x, br.y]); break outer; }
      }
    }
  });
  // cells → tables (cells sharing a corner)
  const corners = c => [K(c[0], c[1]), K(c[0], c[3]), K(c[2], c[1]), K(c[2], c[3])];
  let remaining = cells.slice();
  const tables = [];
  while (remaining.length) {
    const tbl = [remaining.shift()];
    const seen = new Set(corners(tbl[0]));
    let grew = true;
    while (grew) {
      grew = false;
      remaining = remaining.filter(c => { if (corners(c).some(k => seen.has(k))) { tbl.push(c); corners(c).forEach(k => seen.add(k)); grew = true; return false; } return true; });
    }
    if (tbl.length > 1) tables.push(tbl);
  }
  tables.sort((a, b) => Math.min(...a.map(c => c[1])) - Math.min(...b.map(c => c[1])) || Math.min(...a.map(c => c[0])) - Math.min(...b.map(c => c[0])));
  return tables;
}

/** Characters (approximated from pdf.js text runs) in top-left coordinates. */
function textChars(tc, view) {
  const H = view[3], X0 = view[0], chars = [];
  tc.items.forEach(it => {
    if (!it.str) return;
    const t = it.transform, size = Math.hypot(t[2], t[3]) || it.height || 10;
    const x = t[4] - X0, base = H - t[5];
    const n = it.str.length, w = it.width || size * 0.5 * n;
    for (let i = 0; i < n; i++) {
      const x0 = x + w * i / n, x1 = x + w * (i + 1) / n;
      chars.push({ c: it.str[i], x0, x1, top: base - size * 0.75, bottom: base + size * 0.25 });
    }
  });
  return chars;
}
const inBox = (ch, b) => { const hm = (ch.x0 + ch.x1) / 2, vm = (ch.top + ch.bottom) / 2; return hm >= b[0] && hm < b[2] && vm >= b[1] && vm < b[3]; };
/** pdfplumber extract_text (layout off): words by gap / whitespace, lines by top, " " and "\n". */
function charsText(chars) {
  const cs = chars.slice().sort((a, b) => a.top - b.top || a.x0 - b.x0);
  const lines = [];
  cs.forEach(ch => { const ln = lines.find(l => Math.abs(l.top - ch.top) <= TOL); if (ln) ln.cs.push(ch); else lines.push({ top: ch.top, cs: [ch] }); });
  lines.sort((a, b) => a.top - b.top);
  return lines.map(l => {
    const words = [];
    let cur = null, last = null;
    l.cs.sort((a, b) => a.x0 - b.x0).forEach(ch => {
      if (/\s/.test(ch.c)) { cur = null; last = ch; return; }
      if (cur && last && !/\s/.test(last.c) && ch.x0 - last.x1 <= TOL) cur.t += ch.c;
      else { cur = { t: ch.c }; words.push(cur); }
      last = ch;
    });
    return words.map(w => w.t).join(" ");
  }).filter(s => s !== "").join("\n");
}
function extractTable(cells, chars) {
  const xs = [...new Set(cells.map(c => c[0]))].sort((a, b) => a - b);
  const sorted = cells.slice().sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const rows = [];
  sorted.forEach(c => { let r = rows.find(r => r.top === c[1]); if (!r) { r = { top: c[1], cells: {} }; rows.push(r); } r.cells[c[0]] = c; });
  return rows.map(r => {
    const rc = Object.values(r.cells);
    const bbox = [Math.min(...rc.map(c => c[0])), Math.min(...rc.map(c => c[1])), Math.max(...rc.map(c => c[2])), Math.max(...rc.map(c => c[3]))];
    const rowChars = chars.filter(ch => inBox(ch, bbox));
    return xs.map(x => { const c = r.cells[x]; if (!c) return null; const cc = rowChars.filter(ch => inBox(ch, c)); return cc.length ? charsText(cc) : ""; });
  });
}
let sharedWorker = null;
/** All tables on page 1 as arrays of rows of cells (string | "" | null), like pdfplumber extract_tables(). */
async function pdfTables(bytes) {
  const pdfjsLib = await loadPdfjs();
  if (!sharedWorker && pdfjsLib.PDFWorker && location.protocol !== "file:") sharedWorker = new pdfjsLib.PDFWorker();   // one worker for all files
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice ? bytes.slice() : bytes, isEvalSupported: false, worker: sharedWorker || undefined }).promise;
  try {
    const page = await pdf.getPage(1);
    const view = page.view;
    const [tc, ol] = await Promise.all([page.getTextContent({ disableCombineTextItems: true }), page.getOperatorList()]);
    const tables = tablesFromEdges(toEdges(pathSegments(ol, pdfjsLib.OPS, view)));
    const chars = textChars(tc, view);
    return tables.map(t => extractTable(t, chars));
  } finally { await pdf.destroy(); }
}
/** _parse_pdf: (date string | null, {key: [old, new]}). */
function parseTables(tables) {
  const data = {};
  let date = null;
  tables.forEach(t => t.forEach(row => {
    if (row && row[0] === "Date:") date = row[row.length - 1];
    if (row && ["1", "2", "3", "4", "5", "6"].includes(row[0])) {
      const key = DESC_TO_KEY[(row[1] || "").trim()];
      if (key) {
        if (row.length < 5) throw new Error("list index out of range");        // Python IndexError on row[3] / row[4]
        data[key] = [row[3], row[4]];
      }
    }
  }));
  return { date, data };
}
async function parsePdf(bytes) { return parseTables(await pdfTables(bytes)); }

/* ============================================================ helpers matching Python */
/** Python float(str(v).strip()) — number, or the stripped text when it isn't one. */
function toNum(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  const u = s.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6F0))
    .replace(/(\d)_(?=\d)/g, "$1");
  if (/^[+-]?((\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)$/.test(u)) return Number(u);
  return s;                     // incl. nan / inf: written as text (Excel cannot store them)
}
/** datetime.strptime(s.strip(), "%d.%m.%Y").date() → {y, m, d} or null. */
function parseDate(s) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(String(s).trim());
  if (!m) return null;
  const d = +m[1], mo = +m[2], y = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}
const isoDate = o => `${o.y}-${String(o.m).padStart(2, "0")}-${String(o.d).padStart(2, "0")}`;

/* ============================================================ 2. XLSX (JSZip + DOM) */
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const BUILTIN = { 14: "mm-dd-yy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "m/d/yy h:mm", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0" };
/** openpyxl is_date_format / is_timedelta_format. */
function isDateFormat(fmt) {
  if (!fmt) return false;
  let f = fmt.split(";")[0].replace(/".*?"|\[(?!hh?\]|mm?\]|ss?\])[^\]]*\]/g, "");
  return /(?<![_\\])[dmhysDMHYS]/.test(f);
}
const isTimedelta = fmt => !!fmt && /\[hh?\](:mm(:ss(\.0*)?)?)?|\[mm?\](:ss(\.0*)?)?|\[ss?\](\.0*)?/i.test(fmt.split(";")[0]);
function colIndex(ref) { let n = 0; for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + ch.charCodeAt(0) - 64; return n; }
function colName(n) { let s = ""; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; }
const XDECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

async function openXlsx(bytes) {
  const JSZip = await loadJsZip();
  const zip = await JSZip.loadAsync(bytes);
  const read = async p => { const f = zip.file(p); return f ? new DOMParser().parseFromString(await f.async("string"), "application/xml") : null; };
  const wbDoc = await read("xl/workbook.xml");
  if (!wbDoc) throw new Error("Not an Excel .xlsx workbook");
  const rels = await read("xl/_rels/workbook.xml.rels");
  const relMap = {};
  [...rels.getElementsByTagName("Relationship")].forEach(r => { relMap[r.getAttribute("Id")] = r.getAttribute("Target"); });
  const sheets = [...wbDoc.getElementsByTagNameNS(NS, "sheet")].map(s => {
    const t = relMap[s.getAttributeNS(RNS, "id")] || "";
    return { name: s.getAttribute("name"), path: t.startsWith("/") ? t.slice(1) : "xl/" + t.replace(/^\.\//, "") };
  });
  const pr = wbDoc.getElementsByTagNameNS(NS, "workbookPr")[0];
  const date1904 = !!pr && /^(1|true)$/.test(pr.getAttribute("date1904") || "");
  const ssDoc = await read("xl/sharedStrings.xml");
  const shared = ssDoc ? [...ssDoc.getElementsByTagNameNS(NS, "si")].map(si => [...si.getElementsByTagNameNS(NS, "t")].filter(t => t.parentNode.localName !== "rPh").map(t => t.textContent).join("")) : [];
  const stDoc = await read("xl/styles.xml");
  const fmts = Object.assign({}, BUILTIN);
  let xfs = [];
  if (stDoc) {
    [...stDoc.getElementsByTagNameNS(NS, "numFmt")].forEach(n => { fmts[+n.getAttribute("numFmtId")] = n.getAttribute("formatCode"); });
    const cx = stDoc.getElementsByTagNameNS(NS, "cellXfs")[0];
    if (cx) xfs = [...cx.getElementsByTagNameNS(NS, "xf")].map(x => fmts[+(x.getAttribute("numFmtId") || 0)] || "General");
  }
  return { zip, sheets, shared, xfs, date1904, docs: {} };
}
let jszipP = null;
function loadJsZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  if (!jszipP) jszipP = new Promise((res, rej) => { const s = document.createElement("script"); s.src = "assets/vendor/jszip/jszip.min.js"; s.onload = () => res(window.JSZip); s.onerror = () => rej(new Error("Could not load the zip library")); document.head.appendChild(s); });
  return jszipP;
}
async function sheetDoc(wb, name) {
  const s = wb.sheets.find(x => x.name === name);
  if (!wb.docs[name]) wb.docs[name] = new DOMParser().parseFromString(await wb.zip.file(s.path).async("string"), "application/xml");
  return wb.docs[name];
}
/** Worksheet view with openpyxl-like cell values. */
function worksheet(wb, doc) {
  const sd = doc.getElementsByTagNameNS(NS, "sheetData")[0];
  const cells = new Map();                  // "r,c" → <c>
  let maxRow = 1, maxCol = 1;
  [...sd.getElementsByTagNameNS(NS, "c")].forEach(c => {
    const ref = c.getAttribute("r"); if (!ref) return;
    const r = +ref.replace(/^[A-Z]+/, ""), col = colIndex(ref);
    cells.set(r + "," + col, c); if (r > maxRow) maxRow = r; if (col > maxCol) maxCol = col;
  });
  const epoch = wb.date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  function value(r, col) {
    const c = cells.get(r + "," + col);
    if (!c) return null;
    const t = c.getAttribute("t") || "n";
    const f = c.getElementsByTagNameNS(NS, "f")[0], v = c.getElementsByTagNameNS(NS, "v")[0];
    if (f) return "=" + (f.textContent || "");                                    // data_only=False
    if (t === "inlineStr") { const is = c.getElementsByTagNameNS(NS, "is")[0]; return is ? [...is.getElementsByTagNameNS(NS, "t")].map(x => x.textContent).join("") : ""; }
    if (!v) return null;
    const txt = v.textContent;
    if (t === "s") return wb.shared[+txt] ?? "";
    if (t === "str" || t === "e") return txt;
    if (t === "b") return txt === "1";
    if (t === "d") { const d = new Date(txt); return isNaN(d) ? txt : { date: { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() } }; }
    const num = Number(txt);
    const fmt = wb.xfs[+(c.getAttribute("s") || 0)] || "General";
    if (isDateFormat(fmt) && !isTimedelta(fmt)) {
      if (num > 0 && num < 1) return { time: num };                                // openpyxl → datetime.time (not a date)
      let days = num;
      if (!wb.date1904 && days > 0 && days < 60) days += 1;
      const d = new Date(epoch + Math.floor(days + 1e-9) * 86400000);
      return { date: { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() } };
    }
    return num;
  }
  /** Overwriting the master of a shared formula: give every dependent cell its own formula first
      (what openpyxl does on load), so the other cells keep working. */
  function expandShared(master, mr, mc) {
    const si = master.getAttribute("si"), text = master.textContent || "";
    cells.forEach((cell, key) => {
      const fe = cell.getElementsByTagNameNS(NS, "f")[0];
      if (!fe || fe === master || fe.getAttribute("t") !== "shared" || fe.getAttribute("si") !== si) return;
      const [r, c] = key.split(",").map(Number);
      ["t", "si", "ref"].forEach(a => fe.removeAttribute(a));
      fe.textContent = shiftFormula(text, r - mr, c - mc);
    });
  }
  const isFormula = (r, col) => { const c = cells.get(r + "," + col); return !!c && c.getElementsByTagNameNS(NS, "f").length > 0; };
  function set(r, col, val) {
    const ref = colName(col) + r;
    let c = cells.get(r + "," + col);
    if (!c) {
      let row = [...sd.getElementsByTagNameNS(NS, "row")].find(x => +x.getAttribute("r") === r);
      if (!row) {
        row = doc.createElementNS(NS, "row"); row.setAttribute("r", String(r));
        const next = [...sd.getElementsByTagNameNS(NS, "row")].find(x => +x.getAttribute("r") > r);
        sd.insertBefore(row, next || null);
      }
      row.removeAttribute("spans");
      c = doc.createElementNS(NS, "c"); c.setAttribute("r", ref);
      const after = [...row.getElementsByTagNameNS(NS, "c")].find(x => colIndex(x.getAttribute("r")) > col);
      row.insertBefore(c, after || null);
      cells.set(r + "," + col, c);
    }
    const f = c.getElementsByTagNameNS(NS, "f")[0];
    if (f) {
      if (f.getAttribute("t") === "shared" && f.getAttribute("ref")) expandShared(f, r, col);
      wb.formulaRemoved = true;
    }
    while (c.firstChild) c.removeChild(c.firstChild);
    c.removeAttribute("t");
    if (val === null) return;
    if (typeof val === "number") { const v = doc.createElementNS(NS, "v"); v.textContent = String(val); c.appendChild(v); return; }
    c.setAttribute("t", "inlineStr");
    const is = doc.createElementNS(NS, "is"), t = doc.createElementNS(NS, "t");
    t.setAttribute("xml:space", "preserve"); t.textContent = String(val);
    is.appendChild(t); c.appendChild(is);
  }
  return { value, set, isFormula, epoch, get maxRow() { return maxRow; }, get maxCol() { return maxCol; } };
}
/** Move the relative A1 references of a formula by dr rows / dc columns (text in quotes untouched). */
function shiftFormula(f, dr, dc) {
  return f.split(/("(?:[^"]|"")*")/).map((part, i) => i % 2 ? part : part.replace(
    /(^|[^A-Za-z0-9_.$])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/g,
    (m, pre, ca, col, ra, row) => pre + ca + (ca ? col : colName(colIndex(col) + dc)) + ra + (ra ? row : String(+row + dr)))).join("");
}
async function saveXlsx(wb) {
  for (const [name, doc] of Object.entries(wb.docs)) {
    const s = wb.sheets.find(x => x.name === name);
    wb.zip.file(s.path, XDECL + new XMLSerializer().serializeToString(doc).replace(/^<\?xml[^>]*\?>\s*/, ""));
  }
  // new readings feed formulas (TDS = 0.55 × conductivity, averages…): have Excel recalculate on open, like openpyxl does
  const wbx = await wb.zip.file("xl/workbook.xml").async("string");
  let wbx2 = /<calcPr\b/.test(wbx)
    ? wbx.replace(/<calcPr\b([^>]*?)(\/?)>/, (m, a, sl) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, "")} fullCalcOnLoad="1"${sl}>`)
    : wbx.replace(/(<\/definedNames>|<\/sheets>)(?![\s\S]*(<\/definedNames>))/, `$1<calcPr fullCalcOnLoad="1"/>`);
  if (wbx2 !== wbx) wb.zip.file("xl/workbook.xml", wbx2);
  if (wb.formulaRemoved && wb.zip.file("xl/calcChain.xml")) {             // Excel rebuilds it; a stale chain triggers "repair"
    wb.zip.remove("xl/calcChain.xml");
    const ct = await wb.zip.file("[Content_Types].xml").async("string");
    wb.zip.file("[Content_Types].xml", ct.replace(/<Override[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ""));
    const rl = await wb.zip.file("xl/_rels/workbook.xml.rels").async("string");
    wb.zip.file("xl/_rels/workbook.xml.rels", rl.replace(/<Relationship[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/, ""));
  }
  return wb.zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

/* ============================================================ 3. the task */
function findLayout(ws) {
  let headerRow = null, dateCol = null;
  for (let r = 1; r <= Math.min(30, ws.maxRow) && headerRow === null; r++) {
    for (let c = 1; c <= ws.maxCol; c++) {
      const v = ws.value(r, c);
      if (typeof v === "string" && v.trim().toLowerCase() === "date") { headerRow = r; dateCol = c; break; }
    }
  }
  if (headerRow === null) throw new Error('Could not find a header cell containing "Date" in the first 30 rows.');
  const ph = [];
  for (let c = 1; c <= ws.maxCol; c++) { const v = ws.value(headerRow, c); if (typeof v === "string" && v.trim().toUpperCase() === "PH") ph.push(c); }
  if (ph.length < 2) throw new Error(`Expected 2 "PH" header columns (Old/New Jabal) on row ${headerRow}, found ${ph.length}.`);
  const blocks = ph.sort((a, b) => a - b).slice(0, 2).map(start => Object.fromEntries(FIELD_KEYS.map((k, i) => [k, start + i])));
  return { headerRow, dateCol, blocks };
}
const pyCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);                   // Python sorts by code point
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthLabel = ym => `${MONTHS[ym.m - 1]} ${ym.y}`;
/** The table's date block: the first run of consecutive rows below the header whose Date cell is a date. */
function dateBlock(ws, headerRow, dateCol) {
  const rows = [];
  for (let r = headerRow + 1; r <= ws.maxRow; r++) {
    const v = ws.value(r, dateCol);
    if (v && v.date) rows.push({ r, date: v.date });
    else if (rows.length) break;
  }
  return rows;
}
/**
 * New month: the workbook is last month's summary (copied and renamed) — no date row is in the PDFs' month.
 * Re-date the block to day 1, 2, … of that month, clear the old readings (formulas kept), blank the
 * rows past the month's last day, and update a "… October 2026" title above the header.
 */
function rollover(ws, headerRow, dateCol, blocks, target, log) {
  const rows = dateBlock(ws, headerRow, dateCol);
  if (!rows.length || rows.some(x => x.date.y === target.y && x.date.m === target.m)) return false;
  const from = rows[0].date, days = new Date(Date.UTC(target.y, target.m, 0)).getUTCDate();
  const cols = blocks.flatMap(b => FIELD_KEYS.map(k => b[k]));
  rows.forEach(({ r }, i) => {
    if (i < days) {
      ws.set(r, dateCol, (Date.UTC(target.y, target.m - 1, i + 1) - ws.epoch) / 86400000);
      cols.forEach(c => { if (!ws.isFormula(r, c)) ws.set(r, c, null); });
    } else [dateCol, ...cols].forEach(c => ws.set(r, c, null));        // e.g. the 31st row of a 30-day month
  });
  const re = new RegExp(`\\b(${MONTHS.join("|")})([\\s\\-,]+)(\\d{4})\\b`, "i");
  for (let r = 1; r < headerRow; r++) for (let c = 1; c <= ws.maxCol; c++) {
    const v = ws.value(r, c);
    if (typeof v === "string" && !v.startsWith("=") && re.test(v)) { const nv = v.replace(re, (m, mo, sep) => MONTHS[target.m - 1] + sep + target.y); ws.set(r, c, nv); log(`Title updated: "${v.trim()}" -> "${nv.trim()}"`); }
  }
  log(`New month: the sheet had ${monthLabel(from)} dates - re-dated rows ${rows[0].r}-${rows[Math.min(rows.length, days) - 1].r} to ${monthLabel(target)} and cleared last month's readings` +
      (rows.length > days ? `; row ${rows.slice(days).map(x => x.r).join(", ")} blanked (${MONTHS[target.m - 1]} has ${days} days).` : "."));
  return true;
}

/**
 * input: { pdfs: [{ name, bytes }], xlsx: { name, bytes }, sheet_name, overwrite }
 * returns { result: {filled, skipped, errors}, output: Uint8Array | null }; throws on fatal errors.
 */
async function run(input, log, parser = parsePdf) {
  const sheetName = (input.sheet_name || "").trim() || "Sheet1";
  const overwrite = !!input.overwrite;
  if (!input.xlsx) throw new Error("Choose the Excel file to fill.");
  const wb = await openXlsx(input.xlsx.bytes);
  if (!wb.sheets.some(s => s.name === sheetName)) throw new Error(`Sheet "${sheetName}" not found. Available: ${wb.sheets.map(s => s.name).join(", ")}`);
  const ws = worksheet(wb, await sheetDoc(wb, sheetName));
  const { headerRow, dateCol, blocks } = findLayout(ws);
  const [oldCols, newCols] = blocks;
  log(`Detected header row ${headerRow}; Old Jabal columns start at ${oldCols.PH}, New Jabal columns start at ${newCols.PH}.`);
  const pdfs = (input.pdfs || []).filter(f => /\.pdf$/i.test(f.name)).sort((a, b) => pyCmp(a.name, b.name));
  if (!pdfs.length) throw new Error("No PDF files found in that folder.");
  const parsedAll = [];
  for (const f of pdfs) {
    try { parsedAll.push({ f, parsed: await parser(f.bytes) }); }
    catch (e) { parsedAll.push({ f, error: e }); }
  }
  // the PDFs' month = the most common month among their dates
  const tally = {};
  parsedAll.forEach(p => { const d = p.parsed && p.parsed.date && parseDate(p.parsed.date); if (d) { const k = d.y + "-" + d.m; tally[k] = (tally[k] || 0) + 1; } });
  const topKey = Object.keys(tally).sort((a, b) => tally[b] - tally[a])[0];
  const target = topKey ? { y: +topKey.split("-")[0], m: +topKey.split("-")[1] } : null;
  const rolled = !!(input.new_month && target && rollover(ws, headerRow, dateCol, blocks, target, log));
  const dateToRow = {};
  for (let r = headerRow + 1; r <= ws.maxRow; r++) { const v = ws.value(r, dateCol); if (v && v.date) dateToRow[isoDate(v.date)] = r; }
  const filled = [], skipped = [], errors = [], kept = [];
  for (const { f, parsed, error } of parsedAll) {
    if (error) { errors.push(`${f.name}: failed to read PDF (${(error && error.message) || error})`); continue; }
    const { date, data } = parsed;
    if (!date) { skipped.push(`${f.name}: no date found in PDF`); continue; }
    const dt = parseDate(date);
    if (!dt) { skipped.push(`${f.name}: unrecognized date format '${date}'`); continue; }
    const row = dateToRow[isoDate(dt)];
    if (row === undefined) { skipped.push(`${f.name}: date ${isoDate(dt)} has no matching row in the sheet`); continue; }
    const existing = ws.value(row, oldCols.PH);
    if (existing !== null && existing !== "" && !overwrite) { skipped.push(`${f.name}: row ${row} already has data (enable overwrite to replace)`); continue; }
    FIELD_KEYS.forEach(k => {
      if (!(k in data)) return;
      const [o, n] = data[k];
      [[oldCols[k], o], [newCols[k], n]].forEach(([c, v]) => {
        if (ws.isFormula(row, c)) kept.push(colName(c) + row);           // calculated in the workbook (e.g. TDS = 0.55 × conductivity): keep it
        else ws.set(row, c, toNum(v));
      });
    });
    filled.push(`${f.name} -> row ${row} (${isoDate(dt)})`);
  }
  let output = null;
  if (filled.length || rolled) { output = await saveXlsx(wb); log(`Saved ${input.xlsx.name}`); }
  else log("Nothing to save - no rows were filled.");
  if (kept.length) log(`Kept ${kept.length} formula cell${kept.length > 1 ? "s" : ""} (not overwritten with the PDF value): ${kept.length > 8 ? kept.slice(0, 4).join(", ") + " ... " + kept.slice(-2).join(", ") : kept.join(", ")}`);
  if (!filled.length && !rolled && target) {
    const block = dateBlock(ws, headerRow, dateCol);
    if (block.length && !block.some(x => x.date.y === target.y && x.date.m === target.m))
      log(`HINT    The workbook's Date column is for ${monthLabel(block[0].date)} but the PDFs are for ${monthLabel(target)}. ` +
          `Tick "New month" to re-date the sheet and clear last month's readings, or fix the dates in Excel.`);
  }
  filled.forEach(l => log("FILLED  " + l));
  skipped.forEach(l => log("SKIPPED " + l));
  errors.forEach(l => log("ERROR   " + l));
  return { result: { filled: filled.length, skipped: skipped.length, errors: errors.length }, output };
}

RO.labFiller = { FIELD_KEYS, DESC_TO_KEY, pdfTables, parseTables, parsePdf, toNum, parseDate, isDateFormat, openXlsx, sheetDoc, worksheet, saveXlsx, findLayout, run, colIndex, colName, loadJsZip };
})(window.RO = window.RO || {});
