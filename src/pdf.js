// 3×3 US Letter sheets, 63×88 mm cards, corner crop marks, and mirrored
// back pages for long-edge duplex printing.
import { jsPDF } from 'jspdf';
import { CARD_MM } from './render.js';

const PAGE = { w: 215.9, h: 279.4 };
const COLS = 3, ROWS = 3, PER = COLS * ROWS;

function origin(gap) {
  const gw = COLS * CARD_MM.w + (COLS - 1) * gap;
  const gh = ROWS * CARD_MM.h + (ROWS - 1) * gap;
  return { x: (PAGE.w - gw) / 2, y: (PAGE.h - gh) / 2, gw, gh };
}

function cropMarks(doc, gap) {
  const o = origin(gap);
  doc.setDrawColor(0); doc.setLineWidth(0.2);
  const len = 4.5, off = 1;
  const xs = [], ys = [];
  for (let c = 0; c < COLS; c++) { const x = o.x + c * (CARD_MM.w + gap); xs.push(x, x + CARD_MM.w); }
  for (let r = 0; r < ROWS; r++) { const y = o.y + r * (CARD_MM.h + gap); ys.push(y, y + CARD_MM.h); }
  for (const x of [...new Set(xs.map(v => +v.toFixed(3)))]) {
    doc.line(x, o.y - off - len, x, o.y - off);
    doc.line(x, o.y + o.gh + off, x, o.y + o.gh + off + len);
  }
  for (const y of [...new Set(ys.map(v => +v.toFixed(3)))]) {
    doc.line(o.x - off - len, y, o.x - off, y);
    doc.line(o.x + o.gw + off, y, o.x + o.gw + off + len, y);
  }
}

// slots: [{ front: dataURL, back: dataURL|null }]
// opts: { duplex, gap, backOffsetX, backOffsetY, onProgress }
export function buildPdf(slots, opts = {}) {
  const { duplex = true, gap = 0, backOffsetX = 0, backOffsetY = 0, marks = true, onProgress = () => {} } = opts;
  const doc = new jsPDF({ unit: 'mm', format: 'letter', orientation: 'portrait', compress: true });
  const o = origin(gap);
  const sheets = Math.ceil(slots.length / PER);
  let first = true;
  for (let s = 0; s < sheets; s++) {
    const chunk = slots.slice(s * PER, s * PER + PER);
    if (!first) doc.addPage(); first = false;
    chunk.forEach((slot, i) => {
      const r = Math.floor(i / COLS), c = i % COLS;
      doc.addImage(slot.front, 'JPEG', o.x + c * (CARD_MM.w + gap), o.y + r * (CARD_MM.h + gap), CARD_MM.w, CARD_MM.h, undefined, 'FAST');
    });
    if (marks) cropMarks(doc, gap);
    onProgress(`Sheet ${s + 1} of ${sheets}: fronts`);
    if (duplex) {
      doc.addPage();
      chunk.forEach((slot, i) => {
        if (!slot.back) return;
        const r = Math.floor(i / COLS), c = COLS - 1 - (i % COLS); // mirror columns for long-edge flip
        doc.addImage(slot.back, 'JPEG', o.x + c * (CARD_MM.w + gap) + backOffsetX, o.y + r * (CARD_MM.h + gap) + backOffsetY, CARD_MM.w, CARD_MM.h, undefined, 'FAST');
      });
      onProgress(`Sheet ${s + 1} of ${sheets}: backs`);
    }
  }
  return doc;
}
