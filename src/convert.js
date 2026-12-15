// Convert printed/generated card sheets back into individual, print-ready cards:
// PDF/image pages → card grid detection → crop & bleed trim → upscale to 300 DPI
// → on-device OCR → Scryfall match → text-match score.
import Pica from 'pica';
import { W, H } from './render.js';
import { fuzzyCard } from './scryfall.js';
import { measureRegions } from './patch.js';

const CARD_ASPECT = 63 / 88;
let pica;
const getPica = () => (pica ||= new Pica({ features: ['js', 'wasm', 'ww'] }));

// ---------- loading pages ----------
let pdfjs;
async function loadPdfJs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.js', document.baseURI).href;
  return pdfjs;
}

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

// Returns [{ canvas, dpi, label }]. PDFs are rendered at `dpi` (capped so pages stay under ~4800px).
export async function loadPages(file, { dpi = 300, onProgress = () => {} } = {}) {
  const pages = [];
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    const lib = await loadPdfJs();
    const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    const doc = await task.promise;
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress(`Rendering page ${n} of ${doc.numPages}…`);
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      let scale = dpi / 72;
      const maxSide = 4800;
      if (Math.max(base.width, base.height) * scale > maxSide) scale = maxSide / Math.max(base.width, base.height);
      const vp = page.getViewport({ scale });
      const c = canvasOf(vp.width, vp.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
      pages.push({ canvas: c, dpi: scale * 72, label: `${file.name} · p${n}` });
      page.cleanup();
    }
    await task.destroy?.();
  } else {
    const url = URL.createObjectURL(file);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read image ' + file.name)); i.src = url; });
    const c = canvasOf(img.naturalWidth, img.naturalHeight);
    c.getContext('2d').drawImage(img, 0, 0);
    URL.revokeObjectURL(url);
    pages.push({ canvas: c, dpi: null, label: file.name });
  }
  return pages;
}

// ---------- grid detection ----------
function inkProfile(canvas) {
  const scale = Math.min(1, 1000 / Math.max(canvas.width, canvas.height));
  const w = Math.round(canvas.width * scale), h = Math.round(canvas.height * scale);
  const c = canvasOf(w, h); const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  // background = average of the four corners
  const px = (x, y) => { const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const corners = [px(2, 2), px(w - 3, 2), px(2, h - 3), px(w - 3, h - 3)];
  const bg = [0, 1, 2].map(k => corners.reduce((a, c2) => a + c2[k], 0) / 4);
  const cols = new Float32Array(w), rows = new Float32Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const diff = Math.max(Math.abs(d[i] - bg[0]), Math.abs(d[i + 1] - bg[1]), Math.abs(d[i + 2] - bg[2]));
    if (diff > 38) { cols[x]++; rows[y]++; }
  }
  for (let x = 0; x < w; x++) cols[x] /= h;
  for (let y = 0; y < h; y++) rows[y] /= w;
  return { cols, rows, scale, w, h, bg };
}

function contentRange(prof, thresh) {
  let a = 0, b = prof.length - 1;
  while (a < b && prof[a] < thresh) a++;
  while (b > a && prof[b] < thresh) b--;
  return [a, b + 1];
}

// Split [a,b) at gaps (runs of near-empty lines) — returns segments.
function segments(prof, a, b, minRun) {
  const segs = []; let start = null, gap = 0;
  const local = Math.max(0.03, 0.12 * Math.max(...prof.slice(a, b)));
  for (let i = a; i < b; i++) {
    if (prof[i] > local) { if (start === null) start = i; gap = 0; }
    else if (start !== null && ++gap >= minRun) { segs.push([start, i - gap + 1]); start = null; gap = 0; }
  }
  if (start !== null) segs.push([start, b]);
  return segs.filter(s => s[1] - s[0] > (b - a) * 0.08);
}

// Sharpen an edge of the content box at full resolution (the profile is downscaled).
function refineEdge(canvas, bg, pos, axis, dir, from, to) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const span = 10;
  const a = Math.max(0, Math.round(pos - span)), len = span * 2;
  const isX = axis === 'x';
  const along0 = Math.round(from), alongLen = Math.max(1, Math.round(to - from));
  const img = isX ? ctx.getImageData(a, along0, Math.min(len, canvas.width - a), alongLen) : ctx.getImageData(along0, a, alongLen, Math.min(len, canvas.height - a));
  const d = img.data, iw = img.width, ih = img.height;
  const fracAt = k => {
    let ink = 0, n = 0;
    for (let t = 0; t < (isX ? ih : iw); t += 3) {
      const x = isX ? k : t, y = isX ? t : k;
      const i = (y * iw + x) * 4;
      if (Math.max(Math.abs(d[i] - bg[0]), Math.abs(d[i + 1] - bg[1]), Math.abs(d[i + 2] - bg[2])) > 38) ink++;
      n++;
    }
    return ink / n;
  };
  const max = isX ? iw : ih;
  if (dir > 0) { for (let k = 0; k < max; k++) if (fracAt(k) > 0.5) return a + k; }
  else { for (let k = max - 1; k >= 0; k--) if (fracAt(k) > 0.5) return a + k + 1; }
  return pos;
}

// When cards are separated by gaps, card centres sit halfway between gap centres —
// this stays right even when a card's light border or footer blends into the page.
function centersFromGaps(segs) {
  if (segs.length < 2) return null;
  const gaps = segs.slice(0, -1).map((sg, i) => (sg[1] + segs[i + 1][0]) / 2);
  const pitch = gaps.length > 1 ? (gaps[gaps.length - 1] - gaps[0]) / (gaps.length - 1) : (segs[1][0] - segs[0][0]);
  return segs.map((_, i) => i < gaps.length ? gaps[i] - pitch / 2 : gaps[gaps.length - 1] + pitch / 2);
}

function bestGrid(bw, bh) {
  let best = { r: 3, c: 3, err: Infinity };
  for (let r = 1; r <= 5; r++) for (let c = 1; c <= 5; c++) {
    const asp = (bw / c) / (bh / r);
    const err = Math.min(Math.abs(asp - CARD_ASPECT), Math.abs(asp - 69 / 94)) + (r === 3 && c === 3 ? -0.004 : 0);
    if (err < best.err) best = { r, c, err };
  }
  return best;
}

// Returns { cells:[{x,y,w,h}], rows, cols, auto:boolean, warn }
export function detectGrid(canvas, { rows = 0, cols = 0, dpi = null, bleed = 0, edge = 0 } = {}) {
  const p = inkProfile(canvas);
  const [x0, x1] = contentRange(p.cols, 0.2);
  const [y0, y1] = contentRange(p.rows, 0.2);
  const inv = 1 / p.scale;
  let xs = [[x0, x1]], ys = [[y0, y1]];
  let cx = null, cy = null;
  if (!rows && !cols) {
    const gx = segments(p.cols, x0, x1, 2), gy = segments(p.rows, y0, y1, 2);
    if (gx.length > 1) { xs = gx; cx = centersFromGaps(gx); }
    if (gy.length > 1) { ys = gy; cy = centersFromGaps(gy); }
  }
  const bw = x1 - x0, bh = y1 - y0;
  let R = rows, C = cols;
  if (!R || !C) {
    const g = bestGrid(xs.length > 1 ? (xs[0][1] - xs[0][0]) * xs.length : bw, ys.length > 1 ? (ys[0][1] - ys[0][0]) * ys.length : bh);
    if (!R) R = ys.length > 1 ? ys.length : g.r;
    if (!C) C = xs.length > 1 ? xs.length : g.c;
  }
  // full-resolution outer edges for cards that touch (uniform split)
  let fx0 = x0 * inv, fx1 = x1 * inv, fy0 = y0 * inv, fy1 = y1 * inv;
  try {
    fx0 = refineEdge(canvas, p.bg, fx0, 'x', 1, fy0 + (fy1 - fy0) * 0.1, fy0 + (fy1 - fy0) * 0.9);
    fx1 = refineEdge(canvas, p.bg, fx1, 'x', -1, fy0 + (fy1 - fy0) * 0.1, fy0 + (fy1 - fy0) * 0.9);
    fy0 = refineEdge(canvas, p.bg, fy0, 'y', 1, fx0 + (fx1 - fx0) * 0.1, fx0 + (fx1 - fx0) * 0.9);
    fy1 = refineEdge(canvas, p.bg, fy1, 'y', -1, fx0 + (fx1 - fx0) * 0.1, fx0 + (fx1 - fx0) * 0.9);
  } catch { /* keep coarse edges */ }
  const sx = v => v * p.scale;
  const uniform = (segs, n, a, b) => segs.length === n ? segs : Array.from({ length: n }, (_, i) => [a + (b - a) * i / n, a + (b - a) * (i + 1) / n]);
  if (xs.length !== C) { xs = uniform([], C, sx(fx0), sx(fx1)); cx = null; }
  if (ys.length !== R) { ys = uniform([], R, sx(fy0), sx(fy1)); cy = null; }
  const raw = [];
  ys.forEach(([ya, yb], r) => xs.forEach(([xa, xb], c) => raw.push({
    x: xa * inv, y: ya * inv, w: (xb - xa) * inv, h: (yb - ya) * inv,
    cx: cx ? cx[c] * inv : null, cy: cy ? cy[r] * inv : null,
    pitchW: cx && cx.length > 1 ? (cx[1] - cx[0]) * inv : null, pitchH: cy && cy.length > 1 ? (cy[1] - cy[0]) * inv : null,
  })));
  const asp = raw.length ? raw[0].w / raw[0].h : 0;
  const solved = solveGrid({ cx, cy, inv, R, C, dpi, bleed, edge, pageW: canvas.width, pageH: canvas.height, box: [fx0, fy0, fx1, fy1] });
  const cells = solved || raw.map(c => fitCard(c, { dpi, bleed, edge, pageW: canvas.width, pageH: canvas.height }));
  const warn = asp && Math.abs(asp - CARD_ASPECT) > 0.08 ? `Cells are ${asp.toFixed(2)} wide-to-tall (cards are 0.72). Try setting rows/columns by hand.` : '';
  return { cells, rows: R, cols: C, auto: !rows && !cols, warn };
}

// Cards laid out with gaps: from the spacing in both directions we can solve the true card
// size and gap (cards are 63:88), then place the grid centred on the page — this finds
// borders that are the same colour as the paper. Only used when the result contains
// everything that was detected.
function solveGrid({ cx, cy, inv, R, C, dpi, bleed, edge, pageW, pageH, box }) {
  if (!cx || !cy || cx.length !== C || cy.length !== R || C < 2 || R < 2) return null;
  const pX = (cx[cx.length - 1] - cx[0]) / (C - 1) * inv, pY = (cy[cy.length - 1] - cy[0]) / (R - 1) * inv;
  const A = (63 + 2 * bleed) / (88 + 2 * bleed);
  let cw, ch;
  if (dpi) { cw = (63 + 2 * bleed) * dpi / 25.4; ch = (88 + 2 * bleed) * dpi / 25.4; }
  else { const g = (pX - A * pY) / (1 - A); cw = pX - g; ch = pY - g; }
  const gx = pX - cw, gy = pY - ch;
  if (!(cw > 0 && ch > 0) || gx < -2 || gy < -2 || Math.abs(gx - gy) > Math.max(6, 0.02 * cw)) return null;
  const gridW = C * cw + (C - 1) * gx, gridH = R * ch + (R - 1) * gy;
  const ox = (pageW - gridW) / 2, oy = (pageH - gridH) / 2;
  const [bx0, by0, bx1, by1] = box, tol = 3;
  if (bx0 < ox - tol || by0 < oy - tol || bx1 > ox + gridW + tol || by1 > oy + gridH + tol) return null;
  const cells = [];
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    let x = ox + c * pX, y = oy + r * pY, w = cw, h = ch;
    if (edge) { const e = edge * (w / (63 + 2 * bleed)); x -= e; y -= e; w += 2 * e; h += 2 * e; }
    cells.push({ x: Math.max(0, x), y: Math.max(0, y), w: Math.min(w, pageW), h: Math.min(h, pageH) });
  }
  return cells;
}

// Grow a detected cell back out to the full card so light borders that blend into the
// page aren't cut off: exact size when the PDF is printed at true scale, otherwise the
// 63×88 (+bleed) shape, then an optional manual edge adjustment.
export function fitCard(c, { dpi, bleed = 0, edge = 0, pageW, pageH }) {
  const cw = 63 + 2 * bleed, ch = 88 + 2 * bleed, A = cw / ch;
  let { x, y, w, h } = c;
  const cx = c.cx ?? x + w / 2, cy = c.cy ?? y + h / 2;
  const ew = dpi ? cw * dpi / 25.4 : 0, eh = dpi ? ch * dpi / 25.4 : 0;
  if (dpi && w > ew * 0.8 && w < ew * 1.03 && h > eh * 0.8 && h < eh * 1.03) { w = ew; h = eh; }
  else if (w / h < A) w = h * A;
  else h = w / A;
  if (edge) { const g = edge * (w / cw); w += 2 * g; h += 2 * g; }
  x = cx - w / 2; y = cy - h / 2;
  // keep inside the page
  x = Math.max(0, Math.min(x, pageW - w)); y = Math.max(0, Math.min(y, pageH - h));
  w = Math.min(w, pageW); h = Math.min(h, pageH);
  return { x, y, w, h };
}

// ---------- crop, trim, upscale ----------
export function cropCell(page, cell, bleedMm = 0) {
  const pxPerMm = cell.w / (63 + 2 * bleedMm);
  const t = bleedMm * pxPerMm;
  const c = canvasOf(cell.w - 2 * t, cell.h - 2 * t);
  c.getContext('2d').drawImage(page.canvas, cell.x + t, cell.y + t, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

// High-quality resize to exactly 63×88 mm at 300 DPI with light sharpening.
export async function upscaleCard(src, { sharpen = true } = {}) {
  const out = canvasOf(W, H);
  // squeeze any small aspect difference instead of cropping text off
  await getPica().resize(src, out, sharpen ? { unsharpAmount: 110, unsharpRadius: 0.7, unsharpThreshold: 2 } : {});
  return out;
}

export async function upscaleRegion(src, region, maxSide = 1400) {
  const { x, y, w, h } = region;
  const crop = canvasOf(w, h);
  crop.getContext('2d').drawImage(src, x, y, w, h, 0, 0, w, h);
  const s = maxSide / Math.max(w, h);
  if (s <= 1) return crop;
  const out = canvasOf(w * s, h * s);
  await getPica().resize(crop, out, { unsharpAmount: 90, unsharpRadius: 0.8, unsharpThreshold: 2 });
  return out;
}

export const ART_CROPS = {
  standard: { label: 'Art box (standard frame)', x: 0.075, y: 0.11, w: 0.85, h: 0.45 },
  tall: { label: 'Tall art (top 2/3)', x: 0.05, y: 0.08, w: 0.9, h: 0.6 },
  full: { label: 'Whole card (full art)', x: 0, y: 0, w: 1, h: 1 },
};

// Adds the proxy marking along the bottom edge of an imported card image.
export function stampProxy(canvas) {
  const ctx = canvas.getContext('2d');
  const h = Math.round(canvas.height * 0.018);
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,.55)';
  ctx.font = `400 ${h}px "EB Garamond"`;
  const text = 'PLAYTEST PROXY · NOT FOR SALE';
  const tw = ctx.measureText(text).width + h;
  ctx.fillRect((canvas.width - tw) / 2, canvas.height - h * 1.9, tw, h * 1.4);
  ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height - h * 1.2);
  ctx.restore();
  return canvas;
}

// ---------- OCR ----------
let workerP;
async function ocrWorker() {
  if (!workerP) workerP = (async () => {
    const { createWorker } = await import('tesseract.js');
    const base = new URL('./tesseract/', document.baseURI).href;
    return createWorker('eng', 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base + 'lang', gzip: false, workerBlobURL: false });
  })();
  return workerP;
}
// Free the OCR engine once it has been idle for a bit (never while a read is running).
let idleTimer = null, reading = 0;
export function terminateOcr() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    if (reading || !workerP) return;
    const p = workerP; workerP = null;
    try { (await p).terminate(); } catch { /* already gone */ }
  }, 15000);
}

// Light preprocessing: grayscale + contrast stretch helps on dark frames.
function ocrPrep(canvas, scale = 1.6) {
  const c = canvasOf(canvas.width * scale, canvas.height * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.filter = 'grayscale(1) contrast(1.35)';
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

// The OCR engine is shared, so reads take turns (settings change between kinds of reads).
let ocrChain = Promise.resolve();
function exclusive(fn) { const p = ocrChain.then(fn, fn); ocrChain = p.catch(() => {}); return p; }
export function readCard(cardCanvas) {
  clearTimeout(idleTimer);
  return exclusive(async () => { reading++; try { return await readCardInner(cardCanvas); } finally { reading--; } });
}
// ---- keeping only real card text ----
// Words the reader isn't sure of, lines that are mostly symbols (art, mana symbols, set
// icons read as letters) and the collector / copyright line are dropped.
const WORDISH = /^[("'“‘[]?([A-Za-z][A-Za-z'’\-]*|[+\-−]?\d+(\/[+\-−]?\d+)?|[XYZ]|\{[^}]+\})[)"'”’\].,:;!?—–-]*$/;
const FOOTER = /wizards of the coast|™|©|\billus\b|\b(19|20)\d\d\b.*(wizards|coast)|^\s*\d{1,4}\s*\/\s*\d{1,4}\s*[A-Z]?\s*$|\b[A-Z]{2,4}\s*[•·.]\s*EN\b|\bEN\b\s*[•·]|playtest proxy|not for sale/i;
function keepLines(lines) {
  const out = [];
  for (const ln of lines) {
    // lone punctuation (| ' : etc.) is just dropped, it doesn't count against the line
    const ws = ln.words.filter(w2 => /[A-Za-z0-9{}]/.test(w2.text) || /^[—–]$/.test(w2.text));
    if (!ws.length) continue;
    const text = ws.map(w2 => w2.text).join(' ');
    if (FOOTER.test(text)) continue;
    const good = ws.filter(w2 => /^[—–]$/.test(w2.text) || (WORDISH.test(w2.text) && w2.conf >= 45));
    const letters = good.reduce((n, w2) => n + w2.text.replace(/[^A-Za-z]/g, '').length, 0);
    const conf = ws.reduce((n, w2) => n + w2.conf, 0) / ws.length;
    // mostly junk, or nothing real in it → drop the whole line
    if (good.length / ws.length < 0.6 || conf < 50 || letters < 3) continue;
    // inside a good line, drop single unsure junk tokens
    out.push(ws.filter(w2 => (w2.conf >= 35 || WORDISH.test(w2.text)) && (/[A-Za-z0-9]/.test(w2.text) || /^[—–\-:"“”]$/.test(w2.text))).map(w2 => w2.text).join(' '));
  }
  return out;
}
function linesOf(data) {
  const lines = [];
  lines.text = data.text || '';
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || [])
    lines.push({ words: (l.words || []).map(w2 => ({ text: w2.text, conf: w2.confidence })) });
  if (!lines.length && data.text) for (const t of data.text.split('\n')) lines.push({ words: t.split(/\s+/).filter(Boolean).map(x => ({ text: x, conf: 70 })) });
  return lines;
}
async function readLines(w, canvas, psm, scale = 1.6) {
  if (psm == null) return linesOf((await w.recognize(ocrPrep(canvas, scale), {}, { text: true, blocks: true })).data);
  await w.setParameters({ tessedit_pageseg_mode: String(psm) });
  try { return linesOf((await w.recognize(ocrPrep(canvas, scale), {}, { text: true, blocks: true })).data); }
  finally { await w.setParameters({ tessedit_pageseg_mode: '6' }); }
}
function cropOf(src, r, mask) {
  const c = canvasOf(r.w, r.h), x = c.getContext('2d');
  x.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  if (mask) { x.fillStyle = mask.color; x.fillRect(mask.x - r.x, mask.y - r.y, mask.w, mask.h); }
  return c;
}

async function readCardInner(cardCanvas) {
  const w = await ocrWorker();
  // 1) whole card (backup, and for cards whose layout isn't found)
  const letters = t => (t || '').replace(/[^A-Za-z]/g, '').length;
  let full = await readLines(w, cardCanvas, null);
  let rawAll = full.text;
  // cards with little text can confuse the page-layout step: retry in sparse-text mode
  if (letters(full.text) < 25) {
    const sparse = await readLines(w, cardCanvas, 11);
    rawAll += '\n' + sparse.text;
    if (letters(sparse.text) > letters(full.text)) full = sparse;
  }
  const fullText = keepLines(full).join('\n');
  // 2) the name bar on its own — big text, best odds for matching
  const band = canvasOf(cardCanvas.width, cardCanvas.height * 0.11);
  band.getContext('2d').drawImage(cardCanvas, 0, cardCanvas.height * 0.025, cardCanvas.width, band.height, 0, 0, band.width, band.height);
  const topLines = await readLines(w, band, null);
  const top = topLines.map(l => l.words.map(x => x.text).join(' ')).join('\n');
  // 3) only the name bar, type line and text box (no art, symbols or footer)
  let sections = null;
  try {
    const std = canvasOf(W, H); std.getContext('2d').drawImage(cardCanvas, 0, 0, W, H);
    const m = measureRegions(std, { hasStat: true });
    if (m.box) {
      const k = cardCanvas.width / W, sc = r => r && { x: Math.round(r.x * k), y: Math.round(r.y * k), w: Math.round(r.w * k), h: Math.round(r.h * k) };
      const pt = m.pt && !m.pt.guess ? { ...sc(m.pt), color: m.values.boxColor } : null;
      const one = async r => (r ? keepLines(await readLines(w, cropOf(cardCanvas, sc(r)), 7, 1.8)).join(' ') : '');
      const name = await one(m.name);
      let type = await one(m.type);
      // type bar not recognised (showcase frames): try the strip just above the text box
      if (!type) {
        const guess = { x: m.box.x, y: Math.max(0, m.box.y - Math.round(H * 0.068)), w: m.box.w, h: Math.round(H * 0.062) };
        const t = await one(guess);
        if (/—|-|\b(creature|instant|sorcery|artifact|enchantment|land|planeswalker|legendary|battle|kindred|tribal|token)\b/i.test(t)) type = t;
      }
      const rules = keepLines(await readLines(w, cropOf(cardCanvas, sc(m.box), pt), 6, 1.8)).join('\n');
      if (rules.replace(/[^A-Za-z]/g, '').length >= 4) sections = { name, type, rules };
    }
  } catch { /* fall back to the whole-card reading */ }
  const text = sections ? [sections.name, sections.type, sections.rules].filter(Boolean).join('\n') : fullText;
  const raw = rawAll; // unfiltered, only for finding the card's name
  return { text, top, full: fullText, sections, raw };
}

const cleanLine = l => l.replace(/[|_~=<>{}[\]@#$%^*+\\/]+/g, ' ').replace(/[^A-Za-z0-9',\- ]+/g, ' ').replace(/\s+/g, ' ').trim();

export function nameCandidates(ocr) {
  const lines = [...ocr.top.split('\n'), ...ocr.text.split('\n').slice(0, 5), ...(ocr.raw || '').split('\n').slice(0, 5)].map(cleanLine).filter(l => /[A-Za-z]{3}/.test(l));
  const out = [];
  for (const l of lines) {
    // drop trailing short junk (mana-symbol misreads) and leading single letters
    const words = l.split(' ').filter((w2, i, a) => !(w2.length <= 2 && (i === a.length - 1 || i === 0) && !/^(of|to|in|on|the|a)$/i.test(w2)));
    const s = words.join(' ').trim();
    if (s.length >= 3 && !out.includes(s)) out.push(s);
    if (out.length >= 8) break;
  }
  return out;
}

export async function identify(ocr) {
  for (const cand of nameCandidates(ocr)) {
    const card = await fuzzyCard(cand);
    if (card) return { card, from: cand };
  }
  return { card: null, from: null };
}

const words = s => (s || '').toLowerCase().replace(/\{[^}]+\}/g, ' ').replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(w2 => w2.length >= 3 || /\d/.test(w2));

// A card naming itself ("put two counters on Ygra") means the same as "this creature" /
// "this card" — newer printings use the second form. Both become one placeholder word.
const SELF_PHRASE = 'this (?:card|creature|permanent|artifact|enchantment|land|planeswalker|spell|aura|equipment|vehicle|battle|saga|class|case|room|siege|token|object)';
const reEsc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function selfPattern(card) {
  const names = new Set();
  for (const f of card?.faces || [card]) {
    const n = String(f?.name || '').trim(); if (!n) continue;
    names.add(n);
    const short = n.split(',')[0].trim(); if (short.length >= 3 && short !== n) names.add(short);
  }
  const alts = [...names].sort((a, b) => b.length - a.length).map(reEsc);
  return new RegExp(`\\b(?:${[...alts, SELF_PHRASE].join('|')})\\b`, 'gi');
}
export const selfNorm = (card, t) => String(t || '').replace(selfPattern(card), ' selfref ');
// on the card side the name line must still count word by word, so keep the words and add the marker
const selfMark = (card, t) => String(t || '').replace(selfPattern(card), m => (/^this /i.test(m) ? ' selfref ' : `${m} selfref `));

// Share of the Scryfall words (rules text + type line + name) that the OCR found.
export function textMatch(card, ocrText) { return textCompare(card, ocrText).score; }
// Reminder text = the explanation in parentheses after a keyword, e.g. "(This creature can't be blocked…)".
export const stripReminder = t => String(t || '').replace(/\s*\([^()]*\)/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
export const compareOpts = { ignoreReminder: true, ignoreFlavor: true };
export function textCompare(card, ocrText) {
  const face = card.faces[0];
  const rules = compareOpts.ignoreReminder ? stripReminder(face.oracle_text) : face.oracle_text;
  const flav = compareOpts.ignoreFlavor ? '' : (face.flavor_text || '');
  if (compareOpts.ignoreReminder) ocrText = stripReminder(ocrText);
  const want = [...words(face.name), ...words(selfNorm(card, `${face.type_line} ${rules} ${flav}`))];
  ocrText = selfMark(card, ocrText);
  if (!want.length) return { score: 1, missing: [] };
  const have = new Map();
  const missing = [];
  for (const w2 of words(ocrText)) have.set(w2, (have.get(w2) || 0) + 1);
  let hit = 0;
  for (const w2 of want) {
    let n = have.get(w2);
    if (!n) { // tolerate one-letter OCR slips on longer words
      let ok = false;
      for (const [k, v] of have) if (v > 0 && Math.abs(k.length - w2.length) <= 1 && w2.length > 4 && editDistance1(k, w2)) { have.set(k, v - 1); hit++; ok = true; break; }
      if (!ok) missing.push(w2);
      continue;
    }
    have.set(w2, n - 1); hit++;
  }
  return { score: hit / want.length, missing };
}
// Words read on the card that Scryfall's text doesn't have (leftovers, typos).
const FRAME_WORDS = new Set(['playtest', 'proxy', 'not', 'for', 'sale', 'art', 'text', 'scryfall', 'nano', 'banana', 'front', 'back']);
export function textExtras(card, ocrText) {
  const face = card.faces[0];
  const rules = compareOpts.ignoreReminder ? stripReminder(face.oracle_text) : face.oracle_text;
  const flav = face.flavor_text || '';
  const known = new Set([...words(face.name), ...words(selfNorm(card, `${face.type_line} ${rules} ${flav} ${face.power ?? ''} ${face.toughness ?? ''} ${face.loyalty ?? ''}`)), 'selfref']);
  const read = words(selfMark(card, compareOpts.ignoreReminder ? stripReminder(ocrText) : ocrText)).filter(w2 => /[a-z]/.test(w2) && w2.length >= 4 && !FRAME_WORDS.has(w2));
  return read.filter(w2 => !known.has(w2) && ![...known].some(k => k.length > 4 && editDistance1(k, w2)));
}
function editDistance1(a, b) {
  if (a === b) return true;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

export function fixPrompt(face, { reminder = true, flavor = true } = {}) {
  const pt = face.power != null ? `\nPower/toughness: ${face.power}/${face.toughness}` : face.loyalty != null ? `\nLoyalty: ${face.loyalty}` : '';
  return [
    'This is a trading card image. Recreate it as a sharp, high-resolution, clean version of the SAME card:',
    'keep the same frame, layout, colors, illustration and composition.',
    'Fix the printed text so it reads EXACTLY as below — every word, symbol and line break. Do not add any other text.',
    `Name: ${face.name}`,
    face.mana_cost ? `Mana cost (as symbols in the top right): ${face.mana_cost}` : '',
    `Type line: ${face.type_line}`,
    `Rules text:\n${reminder ? face.oracle_text : stripReminder(face.oracle_text)}`,
    flavor && face.flavor_text ? `Flavor text (italic): ${face.flavor_text}` : 'No flavor text.',
    reminder ? '' : 'Do not include reminder text in parentheses.',
    pt,
    'Portrait card, aspect 63:88, no extra borders around the card.',
  ].filter(Boolean).join('\n');
}

// Read the text inside one area of a card (used to check a patch).
export async function readRegion(canvas, r) {
  if (!r || r.w < 10 || r.h < 10) return '';
  const crop = canvasOf(r.w, r.h);
  crop.getContext('2d').drawImage(canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  clearTimeout(idleTimer);
  return exclusive(async () => {
    reading++;
    try {
      const w = await ocrWorker();
      await w.setParameters({ tessedit_pageseg_mode: '6' });
      const { data } = await w.recognize(ocrPrep(crop, 1.8));
      await w.setParameters({ tessedit_pageseg_mode: '6' });
      return data.text || '';
    } finally { reading--; }
  });
}
