/* ============================================================
   Module: PDF toolkit (Tools › PDF toolkit) — browser port of
   legacy/pdf_modifier (Flask + PyMuPDF). Everything runs in the browser:
   files never leave the user's computer; works for guests and offline.
     · add PDFs and images (choose or drop) → page thumbnails (pdf.js / canvas)
     · images become pages (A4 / Letter fit, full page or image size; EXIF orientation applied)
     · reorder by drag and drop, rotate, delete, select
     · download all pages as one PDF, extract selected, split to pages (.zip)
     · compress: re-encode embedded JPEG / Flate images (text stays vector) or flatten pages to JPEG
   Libraries are bundled in assets/vendor (pdf-lib 1.17.1, pdf.js 3.11.174)
   and loaded only when this page is first opened.
   Security: pdf.js documents are opened with isEvalSupported: false
   (mitigation for CVE-2024-4367 in pdf.js < 4.2.67).
   ============================================================ */
(function (RO) {
"use strict";

const { escHtml: esc } = RO.util;
const THUMB_WIDTH = 260;
const MAX_PAGES_PER_FILE = 800;          // as the legacy app
const MAX_FILE_MB = 300;

let ROOT = null, META = null, ACTIONS = null;
let libs = null;                          // Promise of { PDFLib, pdfjsLib }
let sources = [];                         // { id, name, bytes, pageCount, kind: "pdf" | "image", fmt?: "jpg" | "png", w?, h? }
let pages = [];                           // { uid, src, page, rotation, thumb (object URL), w, h, selected }
let uid = 0, srcId = 0, busy = false, dragUid = null;

/* ---------- lazy library loading ---------- */
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}
function ensureLibs() {
  if (!libs) {
    libs = (async () => {
      if (!window.PDFLib) await loadScript("assets/vendor/pdf-lib/pdf-lib.min.js");
      if (!window.pdfjsLib) await loadScript("assets/vendor/pdfjs/pdf.min.js");
      // Web workers cannot start from file:// — load the worker in the page instead (pdf.js "fake worker").
      if (location.protocol === "file:") { if (!window.pdfjsWorker) await loadScript("assets/vendor/pdfjs/pdf.worker.min.js"); }
      else window.pdfjsLib.GlobalWorkerOptions.workerSrc = "assets/vendor/pdfjs/pdf.worker.min.js";
      return { PDFLib: window.PDFLib, pdfjsLib: window.pdfjsLib };
    })();
    libs.catch(() => { libs = null; });
  }
  return libs;
}

/** Shared with other tools (e.g. Automations › Lab report filler): resolves to pdfjsLib. */
RO.pdftoolsLibs = () => ensureLibs().then(l => l.pdfjsLib);

/* ---------- status / busy ---------- */
function status(msg, kind) {
  const el = ROOT && ROOT.querySelector("#pdf-status");
  if (el) { el.textContent = msg || ""; el.className = "pdf-status" + (kind ? " " + kind : ""); }
}
function setBusy(b) { busy = b; if (ROOT) ROOT.querySelectorAll("[data-act], .pdf-add input").forEach(x => { x.disabled = b; }); }

/* ---------- add files ---------- */
async function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const isImg = f => /^image\//.test(f.type) || IMG_RE.test(f.name);
  const pdfs = files.filter(f => f.type === "application/pdf" || /\.pdf$/i.test(f.name) || isImg(f));
  const errors = files.filter(f => !pdfs.includes(f)).map(f => `${f.name}: not a PDF or image file.`);
  if (!pdfs.length) { status(errors.join(" ") || "Please choose PDF or image files.", "error"); return; }
  setBusy(true);
  let added = 0;
  try {
    const { PDFLib, pdfjsLib } = await ensureLibs();
    for (const f of pdfs) {
      if (f.size > MAX_FILE_MB * 1024 * 1024) { errors.push(`${f.name}: larger than ${MAX_FILE_MB} MB.`); continue; }
      status(`Reading ${f.name}…`);
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (isImg(f) && !/\.pdf$/i.test(f.name)) {
        try { await addImage(f, bytes); added++; } catch (e) { errors.push(`${f.name}: ${e.message || "image could not be read"}.`); }
        continue;
      }
      let doc;
      try { doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false }); }
      catch (e) { errors.push(`${f.name}: ${/encrypt/i.test(e && e.message) ? "password-protected PDFs are not supported" : "could not be read (corrupt or password-protected)"}.`); continue; }
      const n = doc.getPageCount();
      if (n === 0) { errors.push(`${f.name}: contains no pages.`); continue; }
      if (n > MAX_PAGES_PER_FILE) { errors.push(`${f.name}: exceeds the ${MAX_PAGES_PER_FILE} page limit.`); continue; }
      const src = { id: srcId++, name: f.name, bytes, pageCount: n, kind: "pdf" };
      let pdf;
      try { pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise; }
      catch (e) { errors.push(`${f.name}: pages could not be rendered.`); continue; }
      sources.push(src);
      for (let i = 0; i < n; i++) {
        status(`Rendering ${f.name} — page ${i + 1} of ${n}…`);
        const pg = await pdf.getPage(i + 1);
        const v1 = pg.getViewport({ scale: 1, rotation: 0 });
        const vp = pg.getViewport({ scale: THUMB_WIDTH / v1.width, rotation: 0 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
        await pg.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
        const blob = await new Promise(r => canvas.toBlob(r, "image/png"));
        pages.push({ uid: "p" + (uid++), src: src.id, page: i, rotation: 0, base: pg.rotate || 0, thumb: URL.createObjectURL(blob), w: canvas.width, h: canvas.height, selected: false });
        pg.cleanup();
      }
      await pdf.destroy();
      added++;
    }
    status(errors.length ? errors.join(" ") : `Added ${added} file${added === 1 ? "" : "s"}.`, errors.length ? "error" : "ok");
  } catch (e) {
    status("The PDF libraries could not be loaded: " + (e.message || e), "error");
  } finally {
    setBusy(false);
    render();
  }
}

/* ---------- images → pages ---------- */
const IMG_RE = /\.(jpe?g|png|gif|webp|bmp)$/i;
/** EXIF orientation of a JPEG (1 = upright / unknown). */
function jpegOrientation(b) {
  if (b[0] !== 0xFF || b[1] !== 0xD8) return 1;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xFF) return 1;
    const marker = b[i + 1], len = dv.getUint16(i + 2);
    if (marker === 0xE1 && dv.getUint32(i + 4) === 0x45786966) {          // "Exif"
      const t = i + 10, le = dv.getUint16(t) === 0x4949;
      const ifd = t + dv.getUint32(t + 4, le), n = dv.getUint16(ifd, le);
      for (let k = 0; k < n; k++) { const e = ifd + 2 + k * 12; if (dv.getUint16(e, le) === 0x0112) return dv.getUint16(e + 8, le); }
      return 1;
    }
    if (marker === 0xDA) return 1;
    i += 2 + len;
  }
  return 1;
}
const canvasBlob = (c, type, q) => new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error("encoding failed"))), type, q));
const blobBytes = async b => new Uint8Array(await b.arrayBuffer());
async function addImage(f, bytes) {
  const mime = f.type || ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" })[(f.name.split(".").pop() || "").toLowerCase()];
  let bmp;
  try { bmp = await createImageBitmap(new Blob([bytes], { type: mime }), { imageOrientation: "from-image" }); }
  catch (e) { throw new Error("this image format cannot be read by the browser"); }
  const isJpg = mime === "image/jpeg", isPng = mime === "image/png";
  let data = bytes, fmt = isJpg ? "jpg" : "png";
  // Keep the original bytes when they can be embedded as they are (no quality loss); otherwise re-encode upright.
  if (!(isJpg && jpegOrientation(bytes) === 1) && !isPng) {
    const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext("2d");
    if (mime !== "image/gif" && mime !== "image/bmp") { g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); }
    g.drawImage(bmp, 0, 0);
    if (mime === "image/gif" || mime === "image/bmp") { data = await blobBytes(await canvasBlob(c, "image/png")); fmt = "png"; }
    else { data = await blobBytes(await canvasBlob(c, "image/jpeg", 0.92)); fmt = "jpg"; }
  }
  const tw = Math.min(THUMB_WIDTH, bmp.width), th = Math.round(bmp.height * tw / bmp.width);
  const tc = document.createElement("canvas"); tc.width = tw; tc.height = th;
  tc.getContext("2d").drawImage(bmp, 0, 0, tw, th);
  const src = { id: srcId++, name: f.name, bytes: data, pageCount: 1, kind: "image", fmt, w: bmp.width, h: bmp.height };
  if (bmp.close) bmp.close();
  sources.push(src);
  pages.push({ uid: "p" + (uid++), src: src.id, page: 0, rotation: 0, base: 0, thumb: URL.createObjectURL(await canvasBlob(tc, "image/png")), w: tw, h: th, selected: false });
}
const PT_MM = 72 / 25.4;
const PAPER = { a4: [210 * PT_MM, 297 * PT_MM], letter: [612, 792] };
/** Page size and image box for an image page. mode: a4 | a4full | letter | image */
function imageLayout(w, h, mode) {
  if (mode === "image") { const s = 72 / 150; return { pw: w * s, ph: h * s, x: 0, y: 0, iw: w * s, ih: h * s }; }   // 150 dpi
  const [a, b] = mode === "letter" ? PAPER.letter : PAPER.a4;
  const land = w > h, pw = land ? b : a, ph = land ? a : b;
  const m = mode === "a4full" ? 0 : 10 * PT_MM;
  const s = Math.min((pw - 2 * m) / w, (ph - 2 * m) / h);
  const iw = w * s, ih = h * s;
  return { pw, ph, x: (pw - iw) / 2, y: (ph - ih) / 2, iw, ih };
}
function opt(id, def) { const el = ROOT && ROOT.querySelector("#" + id); return el ? el.value : def; }

/* ---------- build output (pdf-lib) ---------- */
async function buildPdf(list, imgMode = opt("pdf-imgpage", "a4")) {
  const { PDFLib } = await ensureLibs();
  const out = await PDFLib.PDFDocument.create();
  const loaded = {}, embedded = {};
  for (const p of list) {
    const src = sources.find(s => s.id === p.src);
    let page;
    if (src.kind === "image") {
      if (!embedded[src.id]) embedded[src.id] = src.fmt === "jpg" ? await out.embedJpg(src.bytes) : await out.embedPng(src.bytes);
      const L = imageLayout(src.w, src.h, imgMode);
      page = out.addPage([L.pw, L.ph]);
      page.drawImage(embedded[src.id], { x: L.x, y: L.y, width: L.iw, height: L.ih });
    } else {
      if (!loaded[src.id]) loaded[src.id] = await PDFLib.PDFDocument.load(src.bytes, { updateMetadata: false });
      const [cp] = await out.copyPages(loaded[src.id], [p.page]);
      page = out.addPage(cp);
    }
    page.setRotation(PDFLib.degrees(((page.getRotation().angle || 0) + p.rotation) % 360));
  }
  return out.save({ useObjectStreams: true });
}

/* ---------- compression ---------- */
const LEVELS = {
  none:   null,
  light:  { kind: "images", maxPx: 2000, q: 0.80 },
  strong: { kind: "images", maxPx: 1400, q: 0.60 },
  max:    { kind: "flatten", dpi: 110, q: 0.55 }
};
async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
/** Undo PNG row predictors (Predictor >= 10), 8 bits per component. */
function unpredict(data, colors, columns) {
  const bpr = colors * columns, rows = Math.floor(data.length / (bpr + 1)), out = new Uint8Array(bpr * rows);
  for (let r = 0, i = 0; r < rows; r++) {
    const ft = data[i++], o = r * bpr, prev = o - bpr;
    for (let x = 0; x < bpr; x++, i++) {
      const a = x >= colors ? out[o + x - colors] : 0, b = r ? out[prev + x] : 0, c = r && x >= colors ? out[prev + x - colors] : 0;
      let v = data[i];
      if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[o + x] = v & 255;
    }
  }
  return out;
}
/** Re-encode embedded images (JPEG, or 8-bit RGB / gray Flate) as smaller JPEGs. Text and vectors are untouched. */
async function compressImages(bytes, L) {
  const { PDFLib } = await ensureLibs();
  const { PDFName, PDFNumber, PDFRawStream, PDFArray } = PDFLib;
  const doc = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context, N = s => PDFName.of(s);
  let done = 0, seen = 0;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.get(N("Subtype")) !== N("Image") || d.get(N("ImageMask")) || d.get(N("Decode"))) continue;
    let filter = ctx.lookup(d.get(N("Filter")));
    if (filter instanceof PDFArray) { if (filter.size() !== 1) continue; filter = ctx.lookup(filter.get(0)); }
    const fname = filter ? filter.asString() : "";
    const bpc = ctx.lookup(d.get(N("BitsPerComponent")));
    if (bpc && bpc.asNumber && bpc.asNumber() !== 8) continue;
    const cs = ctx.lookup(d.get(N("ColorSpace")));
    let comps = 0;
    if (cs === N("DeviceRGB")) comps = 3; else if (cs === N("DeviceGray")) comps = 1;
    else if (cs instanceof PDFArray && ctx.lookup(cs.get(0)) === N("ICCBased")) { const icc = ctx.lookup(cs.get(1)); const n = icc && icc.dict && ctx.lookup(icc.dict.get(N("N"))); comps = n ? n.asNumber() : 0; }
    if (comps !== 1 && comps !== 3) continue;                          // CMYK, Lab, Indexed… left as they are
    const w = ctx.lookup(d.get(N("Width"))).asNumber(), h = ctx.lookup(d.get(N("Height"))).asNumber();
    if (w * h < 64 * 64) continue;
    seen++;
    let bmp;
    try {
      if (fname === "/DCTDecode") bmp = await createImageBitmap(new Blob([obj.contents], { type: "image/jpeg" }));
      else if (fname === "/FlateDecode") {
        let px = await inflate(obj.contents);
        const dp = ctx.lookup(d.get(N("DecodeParms")));
        const pred = dp && dp.get ? ctx.lookup(dp.get(N("Predictor"))) : null;
        if (pred && pred.asNumber() >= 10) px = unpredict(px, comps, w);
        else if (pred && pred.asNumber() > 1) continue;                  // TIFF predictor — left as it is
        if (px.length < w * h * comps) continue;
        const id = new ImageData(w, h);
        for (let i = 0, j = 0; i < w * h; i++, j += comps) {
          const k = i * 4;
          id.data[k] = px[j]; id.data[k + 1] = comps === 3 ? px[j + 1] : px[j]; id.data[k + 2] = comps === 3 ? px[j + 2] : px[j]; id.data[k + 3] = 255;
        }
        bmp = await createImageBitmap(id);
      } else continue;
    } catch (e) { continue; }
    const s = Math.min(1, L.maxPx / Math.max(w, h)), nw = Math.max(1, Math.round(w * s)), nh = Math.max(1, Math.round(h * s));
    const c = document.createElement("canvas"); c.width = nw; c.height = nh;
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, nw, nh); g.drawImage(bmp, 0, 0, nw, nh);
    const jpg = await blobBytes(await canvasBlob(c, "image/jpeg", L.q));
    if (jpg.length >= obj.contents.length * 0.95) continue;             // not worth it
    d.set(N("Width"), PDFNumber.of(nw)); d.set(N("Height"), PDFNumber.of(nh));
    d.set(N("Filter"), N("DCTDecode")); d.set(N("ColorSpace"), N("DeviceRGB")); d.set(N("BitsPerComponent"), PDFNumber.of(8));
    d.delete(N("DecodeParms")); d.set(N("Length"), PDFNumber.of(jpg.length));
    ctx.assign(ref, PDFRawStream.of(d, jpg));
    done++;
  }
  return { bytes: await doc.save({ useObjectStreams: true }), images: done, found: seen };
}
/** Render every page to a JPEG and rebuild the PDF from those images (smallest; text is no longer selectable). */
async function flattenPages(bytes, L) {
  const { PDFLib, pdfjsLib } = await ensureLibs();
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  const out = await PDFLib.PDFDocument.create();
  const n = pdf.numPages;
  try {
    for (let i = 1; i <= n; i++) {
      status(`Compressing page ${i} of ${n}…`);
      const pg = await pdf.getPage(i), v1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: L.dpi / 72 });
      const c = document.createElement("canvas"); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      await pg.render({ canvasContext: g, viewport: vp }).promise;
      const img = await out.embedJpg(await blobBytes(await canvasBlob(c, "image/jpeg", L.q)));
      out.addPage([v1.width, v1.height]).drawImage(img, { x: 0, y: 0, width: v1.width, height: v1.height });
      pg.cleanup();
    }
  } finally { await pdf.destroy(); }
  return { bytes: await out.save({ useObjectStreams: true }), pages: n };
}
/** Apply the chosen compression; never returns a larger file. */
async function compress(bytes, level) {
  const L = LEVELS[level];
  if (!L) return { bytes, before: bytes.length, after: bytes.length, note: "" };
  const r = L.kind === "flatten" ? await flattenPages(bytes, L) : await compressImages(bytes, L);
  if (r.bytes.length >= bytes.length) return { bytes, before: bytes.length, after: bytes.length, note: L.kind === "images" && !r.found ? "no images to compress" : "already compact — kept as it was" };
  return { bytes: r.bytes, before: bytes.length, after: r.bytes.length, note: L.kind === "images" ? `${r.images} image${r.images === 1 ? "" : "s"} re-compressed` : "pages flattened to images" };
}
const fmtSize = n => (n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 1 : 2) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");

/* ---------- minimal ZIP writer (stored entries; PDFs are already compressed) ---------- */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes) { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
/** entries: [{ name, data: Uint8Array }] → Uint8Array of a .zip file */
function zip(entries) {
  const enc = new TextEncoder(), chunks = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  entries.forEach(e => {
    const name = enc.encode(e.name), crc = crc32(e.data), size = e.data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    chunks.push(new Uint8Array(lh.buffer), name, e.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + size;
  });
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = chunks.concat(central, [new Uint8Array(end.buffer)]);
  const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
  let p = 0; all.forEach(c => { out.set(c, p); p += c.length; });
  return out;
}

function saveBlob(name, data, mime) {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const safeName = (s, def) => ((s || "").trim().replace(/[\\/:*?"<>|]+/g, "_") || def);
function outName(def) { let n = safeName(ROOT.querySelector("#pdf-name").value, def); if (!/\.pdf$/i.test(n)) n += ".pdf"; return n; }

async function run(kind) {
  if (busy) return;
  const sel = pages.filter(p => p.selected);
  let list = pages;
  if (kind === "extract") { if (!sel.length) { status("Select the pages you want to extract.", "error"); return; } list = sel; }
  if (kind === "split" && sel.length) list = sel;
  if (!list.length) { status("Add some pages first.", "error"); return; }
  setBusy(true); status("Building your file…");
  const level = opt("pdf-compress", "none");
  try {
    if (kind === "split") {
      const base = outName("page").replace(/\.pdf$/i, "");
      const entries = [];
      let before = 0, after = 0;
      for (let i = 0; i < list.length; i++) {
        status(`Building page ${i + 1} of ${list.length}…`);
        const c = await compress(await buildPdf([list[i]]), level);
        before += c.before; after += c.after;
        entries.push({ name: `${base}_${String(i + 1).padStart(3, "0")}.pdf`, data: c.bytes });
      }
      saveBlob(`${base}_pages.zip`, zip(entries), "application/zip");
      status(level === "none" ? "Done." : `Done — ${fmtSize(before)} → ${fmtSize(after)} (${Math.round((1 - after / before) * 100)} % smaller).`, "ok");
    } else {
      const c = await compress(await buildPdf(list), level);
      saveBlob(outName(kind === "extract" ? "extracted.pdf" : "merged.pdf"), c.bytes, "application/pdf");
      status(level === "none" ? `Done — ${fmtSize(c.after)}.` : c.after < c.before ? `Done — ${fmtSize(c.before)} → ${fmtSize(c.after)} (${Math.round((1 - c.after / c.before) * 100)} % smaller; ${c.note}).` : `Done — ${fmtSize(c.after)} (${c.note}).`, "ok");
    }
  } catch (e) {
    status("Something went wrong: " + (e.message || e), "error");
  } finally { setBusy(false); }
}

/* ---------- page grid ---------- */
function render() {
  if (!ROOT) return;
  const has = pages.length > 0;
  ROOT.querySelector("#pdf-drop").hidden = has;
  ROOT.querySelector("#pdf-work").hidden = !has;
  ACTIONS.querySelector('[data-act="clear"]').hidden = !has;
  const nSel = pages.filter(p => p.selected).length;
  META.textContent = has ? `${pages.length} page${pages.length === 1 ? "" : "s"} from ${new Set(pages.map(p => p.src)).size} file${sources.length === 1 ? "" : "s"}${nSel ? ` · ${nSel} selected` : ""} · processed in your browser — nothing is uploaded`
    : "Merge PDFs and images, reorder, rotate, extract, split and compress — processed in your browser, nothing is uploaded";
  const src = id => sources.find(s => s.id === id) || { name: "?" };
  ROOT.querySelector("#pdf-grid").innerHTML = pages.map((p, i) => `
    <div class="pdf-card${p.selected ? " selected" : ""}" draggable="true" data-uid="${p.uid}">
      <div class="pdf-thumb"><img src="${p.thumb}" alt="${esc(src(p.src).name)} page ${p.page + 1}" draggable="false" style="transform:rotate(${p.rotation}deg)${p.rotation % 180 ? `;max-width:${Math.min(100, 100 * p.h / p.w).toFixed(0)}%` : ""}">
        <span class="pdf-index">${i + 1}</span>
        <input type="checkbox" class="pdf-select" data-sel="${p.uid}"${p.selected ? " checked" : ""} aria-label="Select page ${i + 1}">
        <div class="pdf-controls"><button class="icon-btn" data-pact="left" data-uid="${p.uid}" title="Rotate left">⟲</button><button class="icon-btn" data-pact="right" data-uid="${p.uid}" title="Rotate right">⟳</button><button class="icon-btn del" data-pact="del" data-uid="${p.uid}" title="Delete page">×</button></div></div>
      <div class="pdf-meta" title="${esc(src(p.src).name)}">${esc(src(p.src).name)}${src(p.src).kind === "image" ? " · image" : ` · p.${p.page + 1}`}${p.rotation ? ` · ${p.rotation}°` : ""}</div>
    </div>`).join("");
}

function clearAll() {
  pages.forEach(p => URL.revokeObjectURL(p.thumb));
  pages = []; sources = [];
  status(""); render();
}

/* ---------- events ---------- */
function onClick(e) {
  const b = e.target.closest("[data-act], [data-pact]");
  if (!b || busy) return;
  if (b.dataset.pact) {
    const p = pages.find(x => x.uid === b.dataset.uid);
    if (b.dataset.pact === "left") p.rotation = (p.rotation + 270) % 360;
    if (b.dataset.pact === "right") p.rotation = (p.rotation + 90) % 360;
    if (b.dataset.pact === "del") pages = pages.filter(x => x !== p);
    render(); return;
  }
  const a = b.dataset.act, sel = pages.filter(p => p.selected);
  if (a === "all" || a === "none") pages.forEach(p => { p.selected = a === "all"; });
  if (a === "rotl" || a === "rotr") { if (!sel.length) { status("Select one or more pages first.", "error"); return; } sel.forEach(p => { p.rotation = (p.rotation + (a === "rotl" ? 270 : 90)) % 360; }); }
  if (a === "delsel") { if (!sel.length) { status("Select one or more pages first.", "error"); return; } pages = pages.filter(p => !p.selected); }
  if (a === "merge") { run("merge"); return; }
  if (a === "extract") { run("extract"); return; }
  if (a === "split") { run("split"); return; }
  if (a === "clear") { RO.ui.confirm("Clear all", "Remove all files and pages and start over?", "Clear all", true).then(ok => { if (ok) clearAll(); }); return; }
  render();
}
function onChange(e) {
  const el = e.target;
  if (el.dataset.sel) { const p = pages.find(x => x.uid === el.dataset.sel); p.selected = el.checked; render(); return; }
  if (el.type === "file") { addFiles(el.files); el.value = ""; }
}
function onDragStart(e) { const c = e.target.closest(".pdf-card"); if (!c) return; dragUid = c.dataset.uid; c.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", dragUid); }
function onDragOver(e) {
  if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files")) { e.preventDefault(); ROOT.querySelector(".pdf-droparea").classList.add("over"); return; }
  const c = e.target.closest(".pdf-card");
  if (!dragUid || !c || c.dataset.uid === dragUid) return;
  e.preventDefault();
  const r = c.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
  const from = pages.findIndex(p => p.uid === dragUid);
  const [moved] = pages.splice(from, 1);
  let to = pages.findIndex(p => p.uid === c.dataset.uid) + (after ? 1 : 0);
  pages.splice(to, 0, moved);
  render();
  const d = ROOT.querySelector(`.pdf-card[data-uid="${dragUid}"]`); if (d) d.classList.add("dragging");
}
function onDrop(e) {
  ROOT.querySelector(".pdf-droparea").classList.remove("over");
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); }
}
function onDragEnd() { dragUid = null; render(); }

/** Move a page (keyboard / tests): from index → to index. */
function move(from, to) { const [m] = pages.splice(from, 1); pages.splice(to, 0, m); render(); }

RO.registerModule({
  id: "pdftools",
  title: "PDF toolkit",
  pageTitle: () => "PDF toolkit",
  mount(ctx) {
    ROOT = ctx.root; META = ctx.meta; ACTIONS = ctx.actions;
    ROOT.classList.remove("mod-layout"); ROOT.classList.add("mod-scroll");
    ROOT.innerHTML = `<div class="in-page pdf-page">
      <section class="blueprint in-sec pdf-droparea" id="pdf-drop"><i class="corner tl"></i><i class="corner tr"></i><i class="corner bl"></i><i class="corner br"></i>
        <div class="pdf-drop-inner"><h2>Merge, organize, compress &amp; convert</h2>
          <p class="dim">Drop PDFs or images (JPG, PNG, WebP, GIF, BMP) here or choose them. Images become pages you can merge with PDF pages. Everything is processed in your browser — nothing is uploaded to the server.</p>
          <label class="btn btn-primary pdf-add">Choose PDFs or images<input type="file" accept="application/pdf,.pdf,image/*" multiple hidden></label></div></section>
      <div id="pdf-work" hidden>
        <div class="pdf-toolbar">
          <label class="btn btn-secondary btn-sm pdf-add">+ Add PDFs or images<input type="file" accept="application/pdf,.pdf,image/*" multiple hidden></label>
          <button class="btn btn-secondary btn-sm" data-act="all">Select all</button><button class="btn btn-secondary btn-sm" data-act="none">Deselect</button>
          <span class="spacer"></span>
          <button class="btn btn-secondary btn-sm" data-act="rotl" title="Rotate selected left">⟲ Rotate</button><button class="btn btn-secondary btn-sm" data-act="rotr" title="Rotate selected right">⟳ Rotate</button>
          <button class="btn btn-secondary btn-sm" data-act="delsel">Delete selected</button></div>
        <div class="pdf-grid pdf-droparea" id="pdf-grid"></div>
        <div class="pdf-output"><input class="input" id="pdf-name" value="merged.pdf" spellcheck="false" aria-label="Output file name">
          <label class="pdf-opt"><span>Image pages</span><select class="input" id="pdf-imgpage">
            <option value="a4">A4, fit with margin</option><option value="a4full">A4, fill page</option><option value="letter">Letter, fit with margin</option><option value="image">Image size (150 dpi)</option></select></label>
          <label class="pdf-opt"><span>Compression</span><select class="input" id="pdf-compress">
            <option value="none">None</option><option value="light">Light — images ≤ 2000 px, 80 %</option><option value="strong">Strong — images ≤ 1400 px, 60 %</option><option value="max">Maximum — pages to images, 110 dpi (text not selectable)</option></select></label>
          <button class="btn btn-secondary" data-act="extract">Extract selected</button>
          <button class="btn btn-secondary" data-act="split">Split to pages (.zip)</button>
          <button class="btn btn-primary" data-act="merge">Download PDF</button></div>
      </div>
      <p class="pdf-status" id="pdf-status" role="status"></p></div>`;
    ACTIONS.innerHTML = `<button class="btn btn-secondary" data-act="clear" hidden>Clear all</button>`;
    ROOT.addEventListener("click", onClick); ACTIONS.addEventListener("click", onClick);
    ROOT.addEventListener("change", onChange);
    ROOT.addEventListener("dragstart", onDragStart); ROOT.addEventListener("dragover", onDragOver);
    ROOT.addEventListener("drop", onDrop); ROOT.addEventListener("dragend", onDragEnd);
    ROOT.addEventListener("dragleave", e => { if (e.target.classList && e.target.classList.contains("pdf-droparea")) e.target.classList.remove("over"); });
    render();
  },
  onShow() { ensureLibs().catch(e => status("The PDF libraries could not be loaded: " + e.message, "error")); render(); },
  reset() { clearAll(); },
  // for tests / other modules
  api: { addFiles, buildPdf, compress, compressImages, flattenPages, imageLayout, jpegOrientation, zip, crc32, move, run, pages: () => pages, sources: () => sources, ensureLibs }
});
})(window.RO = window.RO || {});
