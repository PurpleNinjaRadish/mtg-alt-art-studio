// "Patch text": keep a card image exactly as it is (border, frame, art, set and mana
// symbols, P/T) and replace only the words — the name, type line and rules text —
// with Scryfall's exact text, printed on the card's own bar and text-box colours.
import { W, H, DEFAULT_FRAME, fitLine, fitRules, drawRules, rr } from './render.js';
import { titleWeight, loadFonts } from './fonts.js';
import { loadSymbols, symbolOpts } from './symbols.js';
import { matchFrame } from './frameMatch.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const hexToRgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
function median(list) {
  if (!list.length) return [0, 0, 0];
  return [0, 1, 2].map(k => { const v = list.map(p => p[k]).sort((a, b) => a - b); return v[v.length >> 1]; });
}

// Find the name bar, type bar and text box on a W×H card.
export function measureRegions(canvas, { hasStat = false, override = null } = {}) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const d = ctx.getImageData(0, 0, W, H).data;
  const px = (x, y) => { x = Math.max(0, Math.min(W - 1, Math.round(x))); y = Math.max(0, Math.min(H - 1, Math.round(y))); const i = (y * W + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const rowMed = (y, x0, x1, step = 4) => { const a = []; for (let x = x0; x < x1; x += step) a.push(px(x, y)); return median(a); };
  // share of a row / column that is the background colour (letters don't break it)
  const rowFrac = (y, x0, x1, c, tol) => { let n = 0, k = 0; for (let x = x0; x < x1; x += 3) { k++; if (dist(px(x, y), c) < tol) n++; } return n / k; };
  const colFrac = (x, y0, y1, c, tol) => { let n = 0, k = 0; for (let y = y0; y < y1; y += 2) { k++; if (dist(px(x, y), c) < tol) n++; } return n / Math.max(1, k); };
  const { values } = matchFrame(canvas);
  const B = values.borderWidth;
  const barC = hexToRgb(values.barColor), boxC = hexToRgb(values.boxColor);

  // band of rows around y whose colour stays close to c
  const band = (y, c, x0, x1, tol = 40, maxRun = 120) => {
    let a = y, b = y;
    while (a > 0 && y - a < maxRun && rowFrac(a - 1, x0, x1, c, tol) > 0.22) a--;
    while (b < H - 1 && b - y < maxRun && rowFrac(b + 1, x0, x1, c, tol) > 0.22) b++;
    return [a, b];
  };
  // horizontal extent of a band
  // letters can fill whole columns, so only stop after a run of non-background columns
  const extent = (y0, y1, c, tol = 45, gap = 14) => {
    const ok = x => colFrac(x, y0, y1, c, tol) > 0.35;
    let l = Math.round(W * 0.45), miss = 0, x = l;
    while (x > B && miss < gap) { x--; if (ok(x)) { l = x; miss = 0; } else miss++; }
    let r = Math.round(W * 0.55); miss = 0; x = r;
    while (x < W - B && miss < gap) { x++; if (ok(x)) { r = x; miss = 0; } else miss++; }
    return [l, r];
  };

  // name bar
  // the row inside the name bar that shows the most bar colour (long names cover a lot of it)
  let nameY = B + H * 0.047, bestF = 0;
  for (let y = B + H * 0.02; y < B + H * 0.08; y += 2) { const fr = rowFrac(y, W * 0.12, W * 0.55, barC, 40); if (fr > bestF) { bestF = fr; nameY = y; } }
  let name = null;
  if (bestF > 0.3) {
    const [t, b] = band(nameY, barC, W * 0.12, W * 0.55);
    const [l, r] = extent(t + 2, b - 1, barC);
    if (b - t > 24 && r - l > W * 0.35) name = { x: l, y: t, w: r - l, h: b - t };
  }

  // text box
  let box = null;
  const boxY = H * 0.78;
  if (rowFrac(boxY, W * 0.2, W * 0.8, boxC, 42) > 0.4) {
    const [t, b] = band(boxY, boxC, W * 0.2, W * 0.8, 42, 420);
    const [l, r] = extent(t + 4, t + (b - t) * 0.6, boxC, 48);
    if (b - t > H * 0.12 && r - l > W * 0.5) box = { x: l, y: t, w: r - l, h: b - t };
  }

  if (override?.box) {
    const o = override.box;
    box = { x: Math.round(o.l * W), y: Math.round(o.t * H), w: Math.round((o.r - o.l) * W), h: Math.round((o.b - o.t) * H), manual: true };
  }
  // type bar: a uniform band just above the text box
  let type = null;
  if (box) {
    for (let y = box.y - 3; y > box.y - H * 0.14; y--) {
      const c = rowMed(y, W * 0.12, W * 0.55);
      const isBar = rowFrac(y, W * 0.12, W * 0.55, barC, 45) > 0.5;
      if (isBar || (dist(c, boxC) > 40 && dist(rowMed(y - 6, W * 0.12, W * 0.55), c) < 25 && dist(rowMed(y + 6, W * 0.12, W * 0.55), c) < 25)) {
        const bc = isBar ? barC : c;
        const [t, b] = band(y, bc, W * 0.12, W * 0.55, 40, 70);
        const [l, r] = extent(t + 2, b - 1, bc);
        if (b - t > 22 && r - l > W * 0.35) { type = { x: l, y: t, w: r - l, h: b - t, color: bc }; }
        break;
      }
    }
  }

  // P/T / loyalty box in the bottom-right corner of the text box. Its top edge (outline or
  // filled plate) is a long unbroken run of non-paper pixels that reaches the right side of
  // the box, with plain paper to its left. Lines of rules text never look like that.
  let pt = null;
  if (box && hasStat) {
    const nb = (x, y) => dist(px(x, y), boxC) > 55;
    const xR = box.x + box.w, xMin = Math.round(box.x + box.w * 0.5), xMax = Math.min(W - 1, xR + 24);
    const y0 = Math.round(box.y + box.h * 0.45), y1 = Math.min(H - 1, Math.round(box.y + box.h + 10));
    for (let y = y0; y < y1 && !pt; y++) {
      let start = -1, end = -1, gap = 0, best = null;
      const close = () => { if (start >= 0 && end - start + 1 >= 60 && (!best || end - start > best.e - best.s)) best = { s: start, e: end }; start = -1; gap = 0; };
      for (let x = xMin; x <= xMax; x++) {
        if (nb(x, y)) { if (start < 0) start = x; end = x; gap = 0; }
        else if (start >= 0 && ++gap > 3) close();
      }
      close();
      if (!best || best.e < xR - 60 || best.s < xMin + 10) continue;   // too short, or a full-width edge
      if (best.e - best.s > box.w * 0.42) continue;                     // a frame line, not a P/T plate
      if (rowFrac(y, box.x + 15, best.s - 12, boxC, 55) < 0.5) continue; // paper to its left
      // the plate should continue below this edge on both sides
      const side = (xa, xb) => [8, 14].every(dy => { for (let x = xa; x <= xb; x++) if (nb(x, y + dy)) return true; return false; });
      const below = side(best.s - 12, best.s + 6) && side(best.e - 6, Math.min(W - 1, best.e + 12));
      if (!below) continue;
      // its sides run straight down for a good while (letters stop after one line)
      const tall = (xa, xb) => { let n = 0, k = 0; for (let dy = 4; dy <= 40; dy += 2) { if (y + dy >= H) break; k++; for (let x = xa; x <= xb; x++) if (nb(x, y + dy)) { n++; break; } } return k ? n / k : 0; };
      if (tall(best.s - 10, best.s + 4) < 0.85 || tall(best.e - 4, Math.min(W - 1, best.e + 10)) < 0.85) continue;
      const bottom = Math.max(y + 56, y1 + 16);
      pt = { x: best.s - 8, y: y - 8, w: Math.max(best.e, xR) - best.s + 20, h: Math.min(H - (y - 8), bottom - y + 8) };
    }
    // no outline found: keep a typical P/T corner clear anyway
    if (!pt) pt = { x: box.x + box.w - 150, y: box.y + box.h - 66, w: 160, h: 90, guess: true };
  }

  // background noise levels so the repaint isn't flatter than the card
  const grain = (r, c) => {
    if (!r) return 0;
    const s = []; for (let i = 0; i < 300; i++) { const p = px(r.x + 6 + Math.random() * (r.w - 12), r.y + 6 + Math.random() * (r.h - 12)); if (dist(p, c) < 30) s.push(dist(p, c)); }
    return s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
  };
  // how solid is the text box? see-through panels over art can't be patched cleanly
  let solidity = 0;
  if (box) {
    let sum = 0, n = 0;
    for (let y = box.y + 8; y < box.y + box.h - 8; y += 6) { sum += rowFrac(y, box.x + 10, box.x + box.w - 10, boxC, 30); n++; }
    solidity = n ? sum / n : 0;
  }
  return {
    values, name, type, box, pt, solidity,
    grain: { name: grain(name, barC), type: grain(type, type?.color || barC), box: grain(box, boxC) },
  };
}

// Erase the old letters inside a region but keep the paper/bar texture: every "ink" pixel
// (far from the local background colour) is replaced by the nearest background pixel.
function erasePatch(ctx, r, color, inset, exclude, { leftTextOnly = false, solid = false } = {}) {
  const x0 = Math.max(0, Math.round(r.x + inset)), y0 = Math.max(0, Math.round(r.y + inset));
  const w = Math.min(W - x0, Math.round(r.w - inset * 2)), h = Math.min(H - y0, Math.round(r.h - inset * 2));
  if (w < 8 || h < 8) return;
  const img = ctx.getImageData(x0, y0, w, h), a = img.data;
  const ink = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < a.length; i += 4, p++) {
    const d = Math.hypot(a[i] - color[0], a[i + 1] - color[1], a[i + 2] - color[2]);
    if (d > 52) ink[p] = 1;
  }
  // keep anything in the exclusion box (P/T) untouched
  if (exclude) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const gx = x0 + x, gy = y0 + y;
    if (gx >= exclude.x && gx < exclude.x + exclude.w && gy >= exclude.y && gy < exclude.y + exclude.h) ink[y * w + x] = 2;
  }
  // name / type line: only erase the words on the left, not symbols further right
  if (leftTextOnly) {
    const colInk = x => { for (let y = 0; y < h; y++) if (ink[y * w + x] === 1) return true; return false; };
    let start = -1, end = -1, gap = 0;
    for (let x = 0; x < w; x++) {
      if (colInk(x)) { if (start < 0) start = x; end = x; gap = 0; }
      else if (start >= 0 && ++gap > 30) break;
    }
    const stop = end < 0 ? -1 : end + 4;
    for (let y = 0; y < h; y++) for (let x = stop + 1; x < w; x++) if (ink[y * w + x] === 1) ink[y * w + x] = 2;
    if (solid) var solidLimit = stop < 0 ? -1 : Math.min(w - 1, stop + 6);
  }
  // blank out: paint the whole area (left text part for bars) in one flat colour
  if (solid) {
    const lim = leftTextOnly ? solidLimit : w - 1;
    if (lim < 0) return;
    for (let y = 0; y < h; y++) for (let x = 0; x <= lim; x++) {
      const p = y * w + x; if (ink[p] === 2) continue;
      a[p * 4] = color[0]; a[p * 4 + 1] = color[1]; a[p * 4 + 2] = color[2];
    }
    ctx.putImageData(img, x0, y0);
    return;
  }
  // grow the ink mask by 2 px to catch anti-aliased edges
  const grow = new Uint8Array(ink);
  for (let pass = 0; pass < 2; pass++) {
    const src = pass ? grow.slice() : ink;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (src[p] === 1) continue;
      if (src[p] !== 2 && (src[p - 1] === 1 || src[p + 1] === 1 || src[p - w] === 1 || src[p + w] === 1)) grow[p] = 1;
    }
  }
  const out = new Uint8ClampedArray(a);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (grow[p] !== 1) continue;
    let src = -1;
    for (let k = 1; k <= 26 && src < 0; k++) {
      for (const [dx, dy] of [[-k, 0], [k, 0], [0, -k], [0, k], [-k, -k], [k, k], [-k, k], [k, -k]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        if (grow[yy * w + xx] === 0) { src = yy * w + xx; break; }
      }
    }
    const o = p * 4;
    if (src >= 0) { const q = src * 4; out[o] = a[q]; out[o + 1] = a[q + 1]; out[o + 2] = a[q + 2]; }
    else { out[o] = color[0]; out[o + 1] = color[1]; out[o + 2] = color[2]; }
  }
  // soften the filled spots so they blend in
  const res = new Uint8ClampedArray(out);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x; if (grow[p] !== 1) continue;
    for (let c = 0; c < 3; c++) {
      let s2 = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s2 += out[((y + dy) * w + x + dx) * 4 + c];
      res[p * 4 + c] = s2 / 9;
    }
  }
  img.data.set(res);
  ctx.putImageData(img, x0, y0);
}

// Style for patched text. Empty values mean "use the card style from the Frame tab".
export const PATCH_BASE = {
  titleFont: '', typeFont: '', bodyFont: '',
  nameSize: 0, typeSize: 0, textSize: 0,   // 0 = automatic
  fit: 'auto',                             // auto = normal card size, shrink if needed · fill = as big as fits the box
  color: '', align: '', lineSpacing: 0,   // color: '' = black or white, whichever reads best · 'match' = like the card · #hex
  fill: 'auto', fillColor: '#efe6cf',      // auto = blank out in the card's colour · color = my colour · keep = keep the box texture
  reminder: null, flavor: null,            // null = Frame tab setting
};

// The face as it will be written: Scryfall text, with the user's edits and show/hide options.
export function patchFace(face, text = {}, style = {}, frame = {}) {
  const pick = (k, v) => (text && text[k] != null ? text[k] : v);
  const f = { ...face, name: pick('name', face.name), type_line: pick('type', face.type_line),
    oracle_text: pick('rules', face.oracle_text || ''), flavor_text: pick('flavor', face.flavor_text || '') };
  const showRem = style.reminder ?? frame.showReminder ?? true, showFl = style.flavor ?? frame.showFlavor ?? true;
  if (!showRem) f.oracle_text = String(f.oracle_text).replace(/\s*\([^()]*\)/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
  if (!showFl) f.flavor_text = '';
  return f;
}

// Returns { ok, canvas, report }. `frame` supplies fonts and text options; `style` overrides them.
export async function patchText(source, face0, frame = {}, { override = null, name: doName = true, type: doType = true, style = {}, text = null } = {}) {
  const st = { ...PATCH_BASE, ...style };
  const f = { ...DEFAULT_FRAME, ...frame };
  if (st.titleFont) f.titleFont = st.titleFont;
  if (st.bodyFont) f.bodyFont = st.bodyFont;
  if (st.typeFont) f.typeFont = st.typeFont;
  if (st.align) f.align = st.align;
  if (st.lineSpacing) f.lineSpacing = st.lineSpacing;
  f.showReminder = true; f.showFlavor = true;             // patchFace already removed what's hidden
  const face = patchFace(face0, text, st, frame);
  await loadFonts(f.titleFont, f.bodyFont, f.typeFont === 'same' ? f.titleFont : f.typeFont);
  symbolOpts.source = f.symbolSource || 'scryfall';
  await loadSymbols();
  symbolOpts.shadow = f.symbolShadow;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, W, H);
  const m = measureRegions(c, { hasStat: face.power != null || face.loyalty != null || face.defense != null, override });
  const done = [];

  const tw = titleWeight(f.titleFont);
  const titleRGB = hexToRgb(m.values.titleColor);
  const lum = c => (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
  const contrast = bg => (lum(bg) > 0.5 ? '#0b0a09' : '#f8f5ee');           // dark, crisp text
  const inkFor = (bg, matchHex) => (st.color === 'match' ? matchHex : st.color || contrast(bg));
  const solid = st.fill !== 'keep';

  if (m.name && doName) {
    erasePatch(ctx, m.name, hexToRgb(m.values.barColor), 4, null, { leftTextOnly: true, solid });
    const size = fitLine(ctx, face.name, m.name.w - 30, st.nameSize || Math.min(f.titleSize, Math.round(m.name.h * 0.58)), f.titleFont, tw);
    ctx.fillStyle = inkFor(hexToRgb(m.values.barColor), `rgb(${titleRGB.join(',')})`); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `${tw} ${size}px "${f.titleFont}"`;
    ctx.fillText(face.name, m.name.x + 14, m.name.y + m.name.h / 2 + 2);
    done.push('name');
  }
  if (m.type && doType) {
    erasePatch(ctx, m.type, m.type.color, 4, null, { leftTextOnly: true, solid });
    const yFont = f.typeFont === 'same' ? f.titleFont : f.typeFont, yw = titleWeight(yFont);
    const size = fitLine(ctx, face.type_line, m.type.w - 30, st.typeSize || Math.min(f.typeSize, Math.round(m.type.h * 0.56)), yFont, yw);
    const ink = dist(m.type.color, titleRGB) > 90 ? titleRGB : (m.type.color[0] + m.type.color[1] + m.type.color[2] > 380 ? [20, 18, 16] : [246, 242, 232]);
    ctx.fillStyle = inkFor(m.type.color, `rgb(${ink.join(',')})`); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `${yw} ${size}px "${yFont}"`;
    ctx.fillText(face.type_line, m.type.x + 14, m.type.y + m.type.h / 2 + 2);
    done.push('type line');
  }
  if (m.box) {
    const boxRGB = st.fill === 'color' ? hexToRgb(st.fillColor) : hexToRgb(m.values.boxColor);
    erasePatch(ctx, m.box, boxRGB, 4, m.pt, { solid });
    const textHex = inkFor(boxRGB, m.values.textColor);
    const pad = 14, tx = m.box.x + pad, ty = m.box.y + pad, tw2 = m.box.w - pad * 2, th2 = m.box.h - pad * 2;
    // wrap the last lines beside the P/T box instead of shrinking everything
    const wrap = m.pt && m.pt.y < m.box.y + m.box.h - 4
      ? { narrowY: m.pt.y - ty - 2, narrowW: Math.max(tw2 * 0.45, m.pt.x - tx - 8) } : {};
    const maxSize = st.fit === 'fill' ? 64 : (st.textSize || Math.max(f.textSize, 40));
    const fit = fitRules(ctx, face, { ...f, textColor: textHex }, tw2, th2, 0, { ...wrap, center: true, maxSize });
    drawRules(ctx, fit, tx, ty + fit.offset, tw2, textHex, m.values.accent, f);
    done.push('rules text');
  }
  const ok = done.includes('rules text');
  const regions = { name: doName ? m.name : null, type: doType ? m.type : null, box: m.box, pt: m.pt };
  return { ok, canvas: c, regions, face, auto: m.box && !m.box.manual ? { l: m.box.x / W, t: m.box.y / H, r: (m.box.x + m.box.w) / W, b: (m.box.y + m.box.h) / H } : null,
    report: ok ? `Replaced the ${done.join(', ')}; frame, art, symbols and P/T kept.` : 'Couldn’t find this card’s text box. Set the text area by hand below.' };
}
