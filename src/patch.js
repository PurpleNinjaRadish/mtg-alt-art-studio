// "Patch text": keep a card image exactly as it is (border, frame, art, set and mana
// symbols, P/T) and replace only the words — the name, type line and rules text —
// with Scryfall's exact text, printed on the card's own bar and text-box colours.
import { W, H, DEFAULT_FRAME, fitLine, fitRules, drawRules, rr } from './render.js';
import { titleWeight, loadFonts } from './fonts.js';
import { matchFrame } from './frameMatch.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const hexToRgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
function median(list) {
  if (!list.length) return [0, 0, 0];
  return [0, 1, 2].map(k => { const v = list.map(p => p[k]).sort((a, b) => a - b); return v[v.length >> 1]; });
}

// Find the name bar, type bar and text box on a W×H card.
export function measureRegions(canvas, { hasStat = false } = {}) {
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
  const extent = (y0, y1, c, tol = 45) => {
    let l = Math.round(W * 0.45), r = Math.round(W * 0.55);
    while (l > B && colFrac(l - 1, y0, y1, c, tol) > 0.35) l--;
    while (r < W - B && colFrac(r + 1, y0, y1, c, tol) > 0.35) r++;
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

  // P/T / loyalty box in the bottom-right corner of the text box: find its outline
  let pt = null;
  if (box && hasStat) {
    const rx0 = Math.round(box.x + box.w * 0.55), ry0 = Math.round(box.y + box.h * 0.55);
    const rx1 = Math.round(box.x + box.w), ry1 = Math.min(H - 1, Math.round(box.y + box.h + 30));
    const inkCol = x => { let n = 0, k = 0; for (let y = ry0; y < ry1; y += 2) { k++; if (dist(px(x, y), boxC) > 60) n++; } return n / k; };
    let left = null;
    for (let x = rx0; x < rx1 - 20; x++) if (inkCol(x) > 0.3) { left = x; break; }
    if (left !== null) {
      const inkRow = y => { let n = 0, k = 0; for (let x = left; x < rx1 - 4; x += 2) { k++; if (dist(px(x, y), boxC) > 60) n++; } return n / k; };
      let top = null;
      for (let y = ry0; y < ry1; y++) if (inkRow(y) > 0.5) { top = y; break; }
      if (top !== null) pt = { x: left - 8, y: top - 8, w: rx1 - left + 16, h: ry1 - top + 16 };
    }
    // no outline found: keep a typical P/T corner clear anyway
    if (!pt) pt = { x: box.x + box.w - 150, y: box.y + box.h - 66, w: 160, h: 90 };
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

function fillPatch(ctx, r, color, noise, inset, radius, exclude) {
  const x = r.x + inset, y = r.y + inset, w = r.w - inset * 2, h = r.h - inset * 2;
  ctx.save();
  ctx.beginPath();
  rr(ctx, x, y, w, h, radius);
  if (exclude) ctx.rect(exclude.x + exclude.w, exclude.y, -exclude.w, exclude.h); // cut-out (opposite winding)
  ctx.clip('evenodd');
  ctx.fillStyle = `rgb(${color.join(',')})`;
  ctx.fillRect(x, y, w, h);
  if (noise > 1.5) {
    const img = ctx.getImageData(x, y, w, h);
    const a = img.data, amp = Math.min(18, noise * 0.9);
    for (let i = 0; i < a.length; i += 4) {
      const n = (Math.random() + Math.random() - 1) * amp;
      a[i] += n; a[i + 1] += n; a[i + 2] += n;
    }
    // keep the clip: draw noise through a temporary canvas
    const t = document.createElement('canvas'); t.width = w; t.height = h; t.getContext('2d').putImageData(img, 0, 0);
    ctx.drawImage(t, x, y);
  }
  ctx.restore();
}

// Returns { ok, canvas, report }. `frame` supplies fonts and text options.
export async function patchText(source, face, frame = {}) {
  const f = { ...DEFAULT_FRAME, ...frame };
  await loadFonts(f.titleFont, f.bodyFont, f.typeFont);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, W, H);
  const m = measureRegions(c, { hasStat: face.power != null || face.loyalty != null || face.defense != null });
  const done = [];
  if (m.box && m.solidity < 0.5) {
    return { ok: false, canvas: c, report: 'This card’s text box is see-through (art shows behind it), so it was rebuilt instead — Rebuild keeps the art and redraws the frame.' };
  }
  const tw = titleWeight(f.titleFont);
  const titleRGB = hexToRgb(m.values.titleColor), textHex = m.values.textColor;

  if (m.name) {
    fillPatch(ctx, m.name, hexToRgb(m.values.barColor), m.grain.name, 5, 6);
    const size = fitLine(ctx, face.name, m.name.w - 30, Math.min(f.titleSize, Math.round(m.name.h * 0.58)), f.titleFont, tw);
    ctx.fillStyle = `rgb(${titleRGB.join(',')})`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `${tw} ${size}px "${f.titleFont}"`;
    ctx.fillText(face.name, m.name.x + 14, m.name.y + m.name.h / 2 + 2);
    done.push('name');
  }
  if (m.type) {
    fillPatch(ctx, m.type, m.type.color, m.grain.type, 5, 6);
    const yFont = f.typeFont === 'same' ? f.titleFont : f.typeFont, yw = titleWeight(yFont);
    const size = fitLine(ctx, face.type_line, m.type.w - 30, Math.min(f.typeSize, Math.round(m.type.h * 0.56)), yFont, yw);
    const ink = dist(m.type.color, titleRGB) > 90 ? titleRGB : (m.type.color[0] + m.type.color[1] + m.type.color[2] > 380 ? [20, 18, 16] : [246, 242, 232]);
    ctx.fillStyle = `rgb(${ink.join(',')})`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `${yw} ${size}px "${yFont}"`;
    ctx.fillText(face.type_line, m.type.x + 14, m.type.y + m.type.h / 2 + 2);
    done.push('type line');
  }
  if (m.box) {
    fillPatch(ctx, m.box, hexToRgb(m.values.boxColor), m.grain.box, 6, 8, m.pt);
    const pad = 18;
    const usableH = (m.pt ? Math.max(m.box.h * 0.55, m.pt.y - m.box.y + 6) : m.box.h) - pad * 2;
    const fit = fitRules(ctx, face, { ...f, textColor: textHex }, m.box.w - pad * 2, usableH, 0);
    const top = m.box.y + pad + Math.max(0, (usableH - fit.h) / 2) * 0.4;
    drawRules(ctx, fit, m.box.x + pad, top, m.box.w - pad * 2, textHex, m.values.accent, f);
    done.push('rules text');
  }
  const ok = done.includes('rules text') || done.includes('name');
  return { ok, canvas: c, report: ok ? `Replaced the ${done.join(', ')}; frame, art, symbols and P/T kept.` : 'Couldn’t find this card’s text box — try Rebuild for this one.' };
}
