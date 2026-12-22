// Print layout: any page size, auto or fixed grid, optional bleed (mirrored, extended or
// black), gaps, corner marks or full cut lines, and mirrored back pages for duplex.
import { jsPDF } from 'jspdf';
import { CARD_MM } from './render.js';

export const PAGES = {
  letter: { w: 215.9, h: 279.4, label: 'US Letter' },
  a4: { w: 210, h: 297, label: 'A4' },
  legal: { w: 215.9, h: 355.6, label: 'US Legal' },
  tabloid: { w: 279.4, h: 431.8, label: 'Tabloid / Ledger' },
  a3: { w: 297, h: 420, label: 'A3' },
  custom: { w: 215.9, h: 279.4, label: 'Custom size' },
};

export const PRINT_BASE = {
  srcDeck: true, srcConvert: false, srcImages: false,   // where printed cards come from
  page: 'letter', pageW: 215.9, pageH: 279.4, orientation: 'portrait',
  cols: 0, rows: 0, margin: 3,               // 0 = as many as fit
  cardW: CARD_MM.w, cardH: CARD_MM.h, scale: 100,
  bleed: 0, bleedType: 'mirror',             // mm per side · mirror | extend | black
  gap: 0,
  marks: 'corners', guideColor: '#000000', guideWidth: 0.2,  // corners | lines | none
  duplex: true, backMode: 'all', offX: 0, offY: 0, flip: 'long',  // long | short edge duplex
  which: 'all', varyArt: true, proxyMode: 'all',   // proxyMode: all | missing (only copies I don't own)
  koOn: false, koColor: '#d4af37', koTol: 22, koSoft: 10, koLight: 0.35, koTarget: 'card', koBacks: false, paperColor: '#d4af37', // gold / coloured paper                // which cards: all | dfc | single · use every art version
  quality: 'high',                           // high = JPEG 92 % · max = PNG
};

export const BUILTIN_PRINT_PRESETS = {
  'Home printer · Letter 3×3': {},
  'Home printer · A4 3×3': { page: 'a4' },
  'Letter · 1 mm bleed + cut lines': { bleed: 1, bleedType: 'mirror', marks: 'lines', guideColor: '#39ff14', guideWidth: 0.25, margin: 2 },
  'Cutting machine · 2 mm gaps': { gap: 2, bleed: 0.5, bleedType: 'mirror', marks: 'corners', margin: 2 },
  'Legal · 3×4 sheets': { page: 'legal', margin: 1 },
  'A3 · 4×4 sheets': { page: 'a3' },
  'Fronts only (no backs)': { duplex: false },
};

export function pageSize(P) {
  const base = P.page === 'custom' ? { w: +P.pageW || 215.9, h: +P.pageH || 279.4 } : PAGES[P.page] || PAGES.letter;
  return P.orientation === 'landscape' ? { w: Math.max(base.w, base.h), h: Math.min(base.w, base.h) } : { w: Math.min(base.w, base.h), h: Math.max(base.w, base.h) };
}

// Where every card goes on a page.
export function layout(P) {
  const pg = pageSize(P);
  const s = (+P.scale || 100) / 100;
  const cw = (+P.cardW || CARD_MM.w) * s, ch = (+P.cardH || CARD_MM.h) * s;
  const b = +P.bleed || 0, gap = +P.gap || 0, m = +P.margin || 0;
  const cellW = cw + b * 2, cellH = ch + b * 2;
  const fitC = Math.max(1, Math.floor((pg.w - 2 * m + gap) / (cellW + gap)));
  const fitR = Math.max(1, Math.floor((pg.h - 2 * m + gap) / (cellH + gap)));
  const cols = +P.cols ? Math.min(+P.cols, fitC) : fitC, rows = +P.rows ? Math.min(+P.rows, fitR) : fitR;
  const gw = cols * cellW + (cols - 1) * gap, gh = rows * cellH + (rows - 1) * gap;
  const x0 = (pg.w - gw) / 2, y0 = (pg.h - gh) / 2;
  const cells = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = x0 + c * (cellW + gap), y = y0 + r * (cellH + gap);
    cells.push({ r, c, x, y, w: cellW, h: cellH, cut: { x: x + b, y: y + b, w: cw, h: ch } });
  }
  return { pg, cols, rows, per: cols * rows, cells, cellW, cellH, cw, ch, b, gap, x0, y0, gw, gh, fits: fitC >= 1 && fitR >= 1 && cellW <= pg.w && cellH <= pg.h };
}

// Add bleed around a card image (data URL) at its own resolution. Returns a data URL.
export async function addBleed(url, P, { type = 'image/jpeg', q = 0.92 } = {}) {
  const b = +P.bleed || 0;
  if (!b) return url;
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const pxPerMm = img.width / ((+P.cardW || CARD_MM.w));
  const e = Math.max(1, Math.round(b * pxPerMm));
  const c = document.createElement('canvas'); c.width = img.width + e * 2; c.height = img.height + e * 2;
  const x = c.getContext('2d');
  if (P.bleedType === 'black') { x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height); }
  else if (P.bleedType === 'extend') {
    const W = img.width, H = img.height;
    x.drawImage(img, 0, 0, W, 1, e, 0, W, e); x.drawImage(img, 0, H - 1, W, 1, e, e + H, W, e);
    x.drawImage(img, 0, 0, 1, H, 0, e, e, H); x.drawImage(img, W - 1, 0, 1, H, e + W, e, e, H);
    x.drawImage(img, 0, 0, 1, 1, 0, 0, e, e); x.drawImage(img, W - 1, 0, 1, 1, e + W, 0, e, e);
    x.drawImage(img, 0, H - 1, 1, 1, 0, e + H, e, e); x.drawImage(img, W - 1, H - 1, 1, 1, e + W, e + H, e, e);
  } else { // mirror the edges outwards
    const W = img.width, H = img.height;
    const flip = (sx, sy, sw, sh, dx, dy, fx, fy) => { x.save(); x.translate(dx + (fx ? sw : 0), dy + (fy ? sh : 0)); x.scale(fx ? -1 : 1, fy ? -1 : 1); x.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh); x.restore(); };
    flip(0, 0, W, e, e, 0, false, true); flip(0, H - e, W, e, e, e + H, false, true);
    flip(0, 0, e, H, 0, e, true, false); flip(W - e, 0, e, H, e + W, e, true, false);
    flip(0, 0, e, e, 0, 0, true, true); flip(W - e, 0, e, e, e + W, 0, true, true);
    flip(0, H - e, e, e, 0, e + H, true, true); flip(W - e, H - e, e, e, e + W, e + H, true, true);
  }
  x.drawImage(img, e, e);
  return c.toDataURL(type, q);
}

function hexRGB(h) { const n = parseInt((h || '#000').slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }

function guides(doc, L, P) {
  if (P.marks === 'none') return;
  const [r, g, b] = hexRGB(P.guideColor);
  doc.setDrawColor(r, g, b); doc.setLineWidth(+P.guideWidth || 0.2);
  const xs = new Set(), ys = new Set();
  for (const c of L.cells) { xs.add(+c.cut.x.toFixed(3)); xs.add(+(c.cut.x + c.cut.w).toFixed(3)); ys.add(+c.cut.y.toFixed(3)); ys.add(+(c.cut.y + c.cut.h).toFixed(3)); }
  const top = L.y0, bottom = L.y0 + L.gh, left = L.x0, right = L.x0 + L.gw;
  if (P.marks === 'lines') {
    for (const x of xs) doc.line(x, 0, x, L.pg.h);
    for (const y of ys) doc.line(0, y, L.pg.w, y);
    return;
  }
  // corner marks outside the grid, plus small ticks in the gaps
  const len = 4.5, off = 1;
  for (const x of xs) { doc.line(x, top - off - len, x, top - off); doc.line(x, bottom + off, x, bottom + off + len); }
  for (const y of ys) { doc.line(left - off - len, y, left - off, y); doc.line(right + off, y, right + off + len, y); }
  if (L.gap >= 2) for (const c of L.cells) {
    const t = Math.min(2, L.gap / 2), { x, y, w, h } = c.cut;
    for (const [cx, cy, dx, dy] of [[x, y, -1, -1], [x + w, y, 1, -1], [x, y + h, -1, 1], [x + w, y + h, 1, 1]]) {
      doc.line(cx, cy + dy * (L.b + 0.3), cx, cy + dy * (L.b + 0.3 + t)); doc.line(cx + dx * (L.b + 0.3), cy, cx + dx * (L.b + 0.3 + t), cy);
    }
  }
}

// slots: [{ front: dataURL, back: dataURL|null }] (images already have bleed if P.bleed)
export function buildPdf(slots, P, { onProgress = () => {} } = {}) {
  const L = layout(P);
  const doc = new jsPDF({ unit: 'mm', format: [L.pg.w, L.pg.h], orientation: L.pg.w > L.pg.h ? 'landscape' : 'portrait', compress: true });
  const fmt = P.quality === 'max' ? 'PNG' : 'JPEG';
  const sheets = Math.ceil(slots.length / L.per);
  for (let s = 0; s < sheets; s++) {
    const chunk = slots.slice(s * L.per, s * L.per + L.per);
    if (s) doc.addPage([L.pg.w, L.pg.h], L.pg.w > L.pg.h ? 'landscape' : 'portrait');
    chunk.forEach((slot, i) => { const c = L.cells[i]; doc.addImage(slot.front, fmt, c.x, c.y, c.w, c.h, undefined, 'FAST'); });
    guides(doc, L, P);
    onProgress(`Sheet ${s + 1} of ${sheets}: fronts`);
    if (P.duplex && chunk.some(sl => sl.back)) {
      doc.addPage([L.pg.w, L.pg.h], L.pg.w > L.pg.h ? 'landscape' : 'portrait');
      chunk.forEach((slot, i) => {
        if (!slot.back) return;
        const c = L.cells[i];
        const m = P.flip === 'short' ? L.cells.find(o => o.c === c.c && o.r === L.rows - 1 - c.r)   // short edge: mirror rows
          : L.cells.find(o => o.r === c.r && o.c === L.cols - 1 - c.c);                              // long edge: mirror columns
        doc.addImage(slot.back, fmt, m.x + (+P.offX || 0), m.y + (+P.offY || 0), m.w, m.h, undefined, 'FAST');
      });
      onProgress(`Sheet ${s + 1} of ${sheets}: backs`);
    }
  }
  return { doc, sheets, per: L.per };
}

// A small picture of the sheet for the settings panel.
export function previewSVG(P) {
  const L = layout(P), k = 160 / Math.max(L.pg.w, L.pg.h);
  const rects = L.cells.map(c => `<rect x="${c.x * k}" y="${c.y * k}" width="${c.w * k}" height="${c.h * k}" fill="#6b5aa6" opacity=".35"/><rect x="${c.cut.x * k}" y="${c.cut.y * k}" width="${c.cut.w * k}" height="${c.cut.h * k}" fill="#9d8be0"/>`).join('');
  return `<svg viewBox="0 0 ${L.pg.w * k} ${L.pg.h * k}" width="${L.pg.w * k}" height="${L.pg.h * k}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#fff"/>${rects}</svg>`;
}
