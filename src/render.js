// Draws a 63×88 mm card at 300 DPI (744×1039 px) on a canvas.
// The frame is an original full-art design marked as a playtest proxy;
// every word on it comes from the Scryfall data passed in.
export const DPI = 300;
export const CARD_MM = { w: 63, h: 88 };
export const W = Math.round(CARD_MM.w / 25.4 * DPI); // 744
export const H = Math.round(CARD_MM.h / 25.4 * DPI); // 1039

import { titleWeight, bodyWeight } from './fonts.js';
import { drawManaSymbol, loadSymbols } from './symbols.js';
const TITLE_FONT = 'Cinzel';
const BODY_FONT = '"EB Garamond"';

const THEMES = {
  W: { panel: '#f4eedb', accent: '#cdb977', ink: '#1d1a14' },
  U: { panel: '#d4e6f4', accent: '#2f74b5', ink: '#0f1b26' },
  B: { panel: '#dcd6d6', accent: '#4f4450', ink: '#141114' },
  R: { panel: '#f6d9cc', accent: '#c0432f', ink: '#25110c' },
  G: { panel: '#d6eacf', accent: '#3d8747', ink: '#0f1e10' },
  M: { panel: '#f1e4b8', accent: '#c9a227', ink: '#1f1a08' },
  C: { panel: '#e4e5e8', accent: '#8d96a0', ink: '#16181b' },
  L: { panel: '#e9dfcd', accent: '#8b6d4a', ink: '#1d160d' },
};
const PIP = {
  W: ['#f8f2d4', '#2b2615'], U: ['#a9d3f0', '#0d2a40'], B: ['#b8acae', '#120e10'],
  R: ['#f0a184', '#3b0f05'], G: ['#9fd3a4', '#0b2a10'], C: ['#ccc8c6', '#222'],
  N: ['#cfc9c4', '#1a1a1a'],
};

export function themeFor(face, card) {
  const cols = (face.colors && face.colors.length ? face.colors : []);
  if (cols.length > 1) return THEMES.M;
  if (cols.length === 1) return THEMES[cols[0]] || THEMES.C;
  if (/\bLand\b/.test(face.type_line)) {
    const ci = card?.color_identity || [];
    return ci.length === 1 ? THEMES[ci[0]] : ci.length > 1 ? THEMES.M : THEMES.L;
  }
  return THEMES.C;
}

const imgCache = new Map();
export function loadImage(src) {
  if (!src) return Promise.resolve(null);
  if (imgCache.has(src)) return imgCache.get(src);
  const p = new Promise((res) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => res(null);
    im.src = src;
  });
  imgCache.set(src, p);
  if (imgCache.size > 60) imgCache.delete(imgCache.keys().next().value);
  return p;
}

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function cover(ctx, img, x, y, w, h) {
  const s = Math.max(w / img.width, h / img.height);
  const iw = img.width * s, ih = img.height * s;
  ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}

// ---------- mana symbols ----------
export function drawSymbol(ctx, code, cx, cy, d) {
  if (drawManaSymbol(ctx, code, cx, cy, d)) return;
  const r = d / 2;
  const c = code.toUpperCase();
  const parts = c.split('/');
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.45)';
  ctx.shadowOffsetY = d * 0.05;
  ctx.shadowBlur = d * 0.06;
  const fillFor = s => (PIP[s] || PIP.N)[0];
  const inkFor = s => (PIP[s] || PIP.N)[1];
  if (parts.length === 2 && parts[1] !== 'P') {
    // hybrid: diagonal split
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = fillFor(parts[1]); ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, Math.PI * 0.75, Math.PI * 1.75); ctx.closePath();
    ctx.fillStyle = fillFor(parts[0]); ctx.fill(); ctx.restore();
    ctx.fillStyle = inkFor(parts[0]);
    ctx.font = `700 ${d * 0.42}px ${BODY_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(parts[0], cx - r * 0.33, cy - r * 0.3);
    ctx.fillStyle = inkFor(parts[1]);
    ctx.fillText(parts[1], cx + r * 0.33, cy + r * 0.32);
  } else {
    const base = parts[0];
    const colored = 'WUBRGC'.includes(base) && base.length === 1;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = colored ? fillFor(base) : PIP.N[0]; ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = colored ? inkFor(base) : PIP.N[1];
    ctx.strokeStyle = ctx.fillStyle;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (base === 'T' || base === 'Q') {
      // tap / untap arrow
      ctx.lineWidth = d * 0.11;
      ctx.beginPath(); ctx.arc(cx, cy + d * 0.04, r * 0.5, Math.PI * 1.05, Math.PI * 0.35, false); ctx.stroke();
      const ax = cx + r * 0.5 * Math.cos(Math.PI * 0.35), ay = cy + d * 0.04 + r * 0.5 * Math.sin(Math.PI * 0.35);
      ctx.beginPath(); ctx.moveTo(ax + d * 0.15, ay - d * 0.02); ctx.lineTo(ax - d * 0.05, ay + d * 0.14); ctx.lineTo(ax - d * 0.07, ay - d * 0.12); ctx.closePath(); ctx.fill();
      if (base === 'Q') { ctx.font = `700 ${d * 0.3}px ${BODY_FONT}`; ctx.fillText('U', cx, cy - d * 0.02); }
    } else if (parts[1] === 'P') {
      ctx.font = `700 ${d * 0.5}px ${BODY_FONT}`; ctx.fillText('Φ', cx, cy + d * 0.03);
    } else {
      const label = base === 'S' ? '❄' : base === '½' ? '½' : base;
      const size = label.length > 1 ? d * 0.5 : d * 0.62;
      ctx.font = `700 ${size}px ${BODY_FONT}`;
      ctx.fillText(label, cx, cy + d * 0.04);
    }
  }
  ctx.restore();
}

export function costSymbols(cost) {
  return (cost.match(/\{[^}]+\}|\/\//g) || []).map(s => s === '//' ? '//' : s.slice(1, -1));
}

function drawCost(ctx, cost, rightX, cy, d) {
  const syms = costSymbols(cost);
  const gap = d * 0.12;
  let x = rightX;
  for (let i = syms.length - 1; i >= 0; i--) {
    const s = syms[i];
    if (s === '//') {
      ctx.save(); ctx.fillStyle = '#fff'; ctx.font = `700 ${d * 0.6}px ${BODY_FONT}`;
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText('//', x, cy);
      x -= ctx.measureText('//').width + gap; ctx.restore(); continue;
    }
    drawSymbol(ctx, s, x - d / 2, cy, d);
    x -= d + gap;
  }
  return rightX - x;
}

export function costWidth(cost, d) {
  const n = costSymbols(cost).length;
  return n ? n * d + (n - 1) * d * 0.12 : 0;
}

// ---------- frame options ----------
export const DEFAULT_FRAME = {
  layout: 'fullart',          // fullart | classic | minimal
  border: '#0b0b0d',          // outer border color
  accent: 'auto',             // panel outline color: auto = card color
  barColor: '#0c0c10',        // title & type bar fill
  barOpacity: 0.72,
  titleFont: 'Cinzel',
  titleColor: '#fbf7ec',
  titleSize: 40,
  boxColor: 'auto',           // text box fill: auto = card color tint
  boxOpacity: 0.9,
  boxRadius: 16,
  boxHeight: 46,              // max % of card height the text box may grow to
  outline: 4,                 // panel outline width
  bodyFont: 'EB Garamond',
  textColor: 'auto',
  textSize: 36,               // starting size; shrinks to fit
  lineSpacing: 1.12,
  align: 'left',              // left | center
  reminderItalic: true,
  showFlavor: true,
  footer: true,
};

export const FRAME_PRESETS = {
  fullart: { label: 'Full art', values: {} },
  classic: { label: 'Classic window', values: { layout: 'classic', barOpacity: 0.95, boxOpacity: 1, boxRadius: 10 } },
  minimal: { label: 'Minimal / borderless', values: { layout: 'minimal', border: '#000000', barOpacity: 0, boxOpacity: 0.55, boxColor: '#000000', textColor: '#f4f1ea', outline: 0, boxRadius: 12 } },
  parchment: { label: 'Parchment', values: { layout: 'fullart', accent: '#8b6d4a', boxColor: '#efe3c4', boxOpacity: 0.96, barColor: '#3a2a18', barOpacity: 0.85, titleFont: 'Marcellus', bodyFont: 'Libre Baskerville', textSize: 32 } },
  modern: { label: 'Modern clean', values: { layout: 'fullart', accent: '#ffffff', barColor: '#111111', barOpacity: 0.6, boxColor: '#ffffff', boxOpacity: 0.82, boxRadius: 24, outline: 2, titleFont: 'Inter', bodyFont: 'Inter', textSize: 32, titleSize: 36 } },
};

function hexA(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
}

// ---------- rules text ----------
function tokenize(text, reminderItalic) {
  const out = [];
  let italic = false;
  const re = /(\{[^}]+\})|(\n)|(\s+)|([^\s{]+)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) out.push({ t: 'sym', v: m[1].slice(1, -1) });
    else if (m[2]) out.push({ t: 'br' });
    else if (m[3]) out.push({ t: 'sp' });
    else {
      const segs = [];
      let cur = '';
      for (const ch of m[4]) {
        if (ch === '(') { if (cur) segs.push({ v: cur, italic }); cur = ch; italic = reminderItalic; }
        else if (ch === ')') { cur += ch; segs.push({ v: cur, italic }); cur = ''; italic = false; }
        else cur += ch;
      }
      if (cur) segs.push({ v: cur, italic });
      out.push({ t: 'word', segs });
    }
  }
  return out;
}

function layoutText(ctx, tokens, maxW, size, family, weight) {
  const symD = size * 0.86;
  const font = it => `${it ? 'italic ' : ''}${weight} ${size}px "${family}"`;
  const lines = [[]];
  let x = 0;
  ctx.font = font(false);
  const spaceW = ctx.measureText(' ').width;
  let pendingSpace = false;
  for (const tk of tokens) {
    if (tk.t === 'br') { lines.push({ br: true }); lines.push([]); x = 0; pendingSpace = false; continue; }
    if (tk.t === 'sp') { pendingSpace = true; continue; }
    let w;
    if (tk.t === 'sym') w = symD + size * 0.04;
    else w = tk.segs.reduce((acc, sg) => (ctx.font = font(sg.italic), acc + ctx.measureText(sg.v).width), 0);
    const add = (pendingSpace && x > 0 ? spaceW : 0) + w;
    let line = lines[lines.length - 1];
    if (x + add > maxW && x > 0) { line = []; lines.push(line); x = 0; }
    else if (pendingSpace && x > 0) x += spaceW;
    line.push({ ...tk, x, w });
    x += w;
    pendingSpace = false;
  }
  // record each line's width for centering
  for (const l of lines) if (Array.isArray(l)) l.width = l.length ? l[l.length - 1].x + l[l.length - 1].w : 0;
  return { lines, symD, font };
}

function measureBlock(layout, size, ls) {
  let h = 0;
  for (const l of layout.lines) h += l.br ? size * 0.32 : size * ls;
  return h;
}

function drawLayout(ctx, layout, x, y, size, ink, ls, align, maxW) {
  let cy = y;
  for (const l of layout.lines) {
    if (l.br) { cy += size * 0.32; continue; }
    const base = cy + size * 0.85;
    const ox0 = align === 'center' ? x + (maxW - l.width) / 2 : x;
    for (const tk of l) {
      if (tk.t === 'sym') drawSymbol(ctx, tk.v, ox0 + tk.x + layout.symD / 2, base - size * 0.3, layout.symD);
      else {
        let ox = ox0 + tk.x;
        for (const sg of tk.segs) {
          ctx.font = layout.font(sg.italic); ctx.fillStyle = ink;
          ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
          ctx.fillText(sg.v, ox, base);
          ox += ctx.measureText(sg.v).width;
        }
      }
    }
    cy += size * ls;
  }
  return cy;
}

function fitLine(ctx, text, maxW, start, family, weight, min = 16) {
  let s = start;
  for (; s > min; s--) { ctx.font = `${weight} ${s}px "${family}"`; if (ctx.measureText(text).width <= maxW) break; }
  ctx.font = `${weight} ${s}px "${family}"`;
  return s;
}

// Fit rules + flavor text into a box. Returns { size, layout, flayout, h }.
function fitRules(ctx, face, f, textW, maxH, reserve) {
  const bw = bodyWeight(f.bodyFont);
  const tokens = tokenize(face.oracle_text || '', f.reminderItalic);
  const flavor = f.showFlavor && face.flavor_text
    ? tokenize(face.flavor_text, false).map(t => t.t === 'word' ? { ...t, segs: t.segs.map(sg => ({ ...sg, italic: true })) } : t) : null;
  let size = f.textSize, layout, flayout = null, h = 0;
  for (; size >= 14; size -= 1) {
    layout = layoutText(ctx, tokens, textW, size, f.bodyFont, bw);
    h = measureBlock(layout, size, f.lineSpacing);
    flayout = null;
    if (flavor && size >= Math.min(25, f.textSize * 0.75)) {
      const fl = layoutText(ctx, flavor, textW, size * 0.92, f.bodyFont, bw);
      const fh = measureBlock(fl, size * 0.92, f.lineSpacing) + size * 0.7;
      if (h + fh + reserve <= maxH) { flayout = fl; h += fh; }
    }
    if (h + reserve <= maxH) break;
  }
  return { size, layout, flayout, h };
}

function drawRules(ctx, fit, x, y, w, ink, accent, f) {
  let cy = drawLayout(ctx, fit.layout, x, y, fit.size, ink, f.lineSpacing, f.align, w);
  if (fit.flayout) {
    cy += fit.size * 0.25;
    ctx.strokeStyle = accent; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x + w * 0.15, cy); ctx.lineTo(x + w * 0.85, cy); ctx.stroke();
    cy += fit.size * 0.45;
    drawLayout(ctx, fit.flayout, x, cy, fit.size * 0.92, ink, f.lineSpacing, f.align, w);
  }
}

function panel(ctx, x, y, w, h, r, fill, alpha, stroke, lw) {
  ctx.save(); rr(ctx, x, y, w, h, r);
  if (alpha > 0) { ctx.globalAlpha = alpha; ctx.fillStyle = fill; ctx.fill(); ctx.globalAlpha = 1; }
  if (lw > 0) { ctx.lineWidth = lw; ctx.strokeStyle = stroke; ctx.stroke(); }
  ctx.restore();
}

function shadowText(ctx, on) {
  if (on) { ctx.shadowColor = 'rgba(0,0,0,.85)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2; }
  else { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0; }
}

// ---------- full card ----------
export async function renderFace(canvas, { face, card, art, faceIndex = 0, frame = {} }) {
  const f = { ...DEFAULT_FRAME, ...frame };
  await loadSymbols();
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const th = themeFor(face, card);
  const accent = f.accent === 'auto' ? th.accent : f.accent;
  const boxFill = f.boxColor === 'auto' ? th.panel : f.boxColor;
  const ink = f.textColor === 'auto' ? th.ink : f.textColor;
  const tw = titleWeight(f.titleFont);
  const minimal = f.layout === 'minimal', classic = f.layout === 'classic';
  const B = minimal ? 18 : 30;
  const footerH = f.footer ? 34 : 0;
  ctx.fillStyle = f.border; ctx.fillRect(0, 0, W, H);

  const ax = B, ay = B, aw = W - 2 * B, ah = H - 2 * B - footerH;
  const px = B + 14, pw = W - 2 * (B + 14);
  const bottom = H - B - footerH - 14;
  const img = await loadImage(art);
  const paintArt = (x, y, w, h, r) => {
    ctx.save(); rr(ctx, x, y, w, h, r); ctx.clip();
    if (img) cover(ctx, img, x, y, w, h);
    else {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, accent); g.addColorStop(1, '#111');
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.font = `400 30px "EB Garamond"`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('Art not generated yet', x + w / 2, y + h * 0.4);
    }
    ctx.restore();
  };

  // stat box text
  let stat = null;
  if (face.power != null && face.toughness != null) stat = `${face.power}/${face.toughness}`;
  else if (face.loyalty != null) stat = `◆ ${face.loyalty}`;
  else if (face.defense != null) stat = `⛨ ${face.defense}`;
  const statReserve = stat ? 30 : 0;
  const pad = 24, textW = pw - pad * 2;

  const tH = 74, ty = B + 14, tyH = 60;
  let tpY, panelH, fit, tyY;

  if (classic) {
    // solid frame body, art in a window, fixed text box
    ctx.save(); rr(ctx, ax, ay, aw, ah, 18); ctx.fillStyle = hexA(accent, 1); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill(); ctx.restore();
    panelH = H * (Math.min(f.boxHeight, 40) / 100);
    tpY = bottom - panelH;
    tyY = tpY - tyH - 10;
    const winY = ty + tH + 8, winH = tyY - 8 - winY;
    paintArt(px, winY, pw, winH, 8);
    ctx.save(); rr(ctx, px, winY, pw, winH, 8); ctx.lineWidth = Math.max(2, f.outline); ctx.strokeStyle = accent; ctx.stroke(); ctx.restore();
    fit = fitRules(ctx, face, f, textW, panelH - pad * 2, statReserve);
  } else {
    paintArt(ax, ay, aw, ah, minimal ? 10 : 18);
    fit = fitRules(ctx, face, f, textW, H * (f.boxHeight / 100) - pad * 2, statReserve);
    panelH = Math.max(H * 0.2, fit.h + pad * 2 + statReserve);
    tpY = bottom - panelH;
    tyY = tpY - tyH - 10;
    if (minimal) {
      // dark fade behind the text so it stays readable without boxes
      const g = ctx.createLinearGradient(0, tyY - 60, 0, H);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.35, hexA(boxFill, f.boxOpacity)); g.addColorStop(1, hexA(boxFill, Math.min(1, f.boxOpacity + 0.25)));
      ctx.save(); rr(ctx, ax, ay, aw, ah, 10); ctx.clip(); ctx.fillStyle = g; ctx.fillRect(ax, tyY - 60, aw, H); 
      const g2 = ctx.createLinearGradient(0, ay, 0, ay + 160);
      g2.addColorStop(0, 'rgba(0,0,0,.65)'); g2.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g2; ctx.fillRect(ax, ay, aw, 160); ctx.restore();
    }
  }

  // title bar
  panel(ctx, px, ty, pw, tH, 16, f.barColor, f.barOpacity, accent, f.outline);
  const d = 44;
  const cw = costWidth(face.mana_cost, d);
  drawCost(ctx, face.mana_cost, px + pw - 16, ty + tH / 2, d);
  shadowText(ctx, f.barOpacity < 0.4);
  fitLine(ctx, face.name, pw - 36 - cw - (cw ? 14 : 0), f.titleSize, f.titleFont, tw);
  ctx.fillStyle = f.titleColor; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(face.name, px + 20, ty + tH / 2 + 2);
  shadowText(ctx, false);

  // type bar
  panel(ctx, px, tyY, pw, tyH, 14, f.barColor, f.barOpacity, accent, f.outline);
  shadowText(ctx, f.barOpacity < 0.4);
  fitLine(ctx, face.type_line, pw - 40, Math.round(f.titleSize * 0.8), f.titleFont, tw);
  ctx.fillStyle = f.titleColor; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(face.type_line, px + 20, tyY + tyH / 2 + 2);
  shadowText(ctx, false);

  // text box
  if (!minimal) panel(ctx, px, tpY, pw, panelH, f.boxRadius, boxFill, f.boxOpacity, accent, f.outline);
  const textTop = classic ? tpY + pad + Math.max(0, (panelH - pad * 2 - statReserve - fit.h) / 2) : tpY + pad;
  shadowText(ctx, minimal);
  drawRules(ctx, fit, px + pad, textTop, textW, ink, accent, f);
  shadowText(ctx, false);

  // P/T or loyalty
  if (stat) {
    ctx.font = `${tw} 40px "${f.titleFont}"`;
    const sw = Math.max(120, ctx.measureText(stat).width + 44), sh = 62;
    const sx = px + pw - sw + 6, sy = bottom - sh + 22;
    panel(ctx, sx, sy, sw, sh, 14, '#16161a', 1, accent, Math.max(2, f.outline));
    ctx.fillStyle = '#fbf7ec'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(stat, sx + sw / 2, sy + sh / 2 + 2);
  }

  // footer
  if (f.footer) {
    ctx.fillStyle = '#a7a39a'; ctx.font = `400 19px "EB Garamond"`; ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText('PLAYTEST PROXY · NOT FOR SALE', B + 8, H - B - 15);
    ctx.textAlign = 'right';
    const side = card?.dfc ? (faceIndex === 0 ? 'Front · ' : 'Back · ') : '';
    ctx.fillText(`${side}AI art · Text: Scryfall`, W - B - 8, H - B - 15);
  } else {
    // keep the proxy marking even when the footer strip is hidden
    ctx.save(); ctx.translate(B / 2 + 2, H / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = 'rgba(200,200,200,.75)'; ctx.font = `400 13px "EB Garamond"`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('PLAYTEST PROXY · NOT FOR SALE', 0, 0); ctx.restore();
  }
  return canvas;
}

export async function renderBack(canvas, backImage) {
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0b0b0d'; ctx.fillRect(0, 0, W, H);
  const img = await loadImage(backImage);
  if (img) { cover(ctx, img, 0, 0, W, H); return canvas; }
  const B = 30;
  ctx.save(); rr(ctx, B, B, W - 2 * B, H - 2 * B, 22); ctx.clip();
  const g = ctx.createRadialGradient(W / 2, H / 2, 40, W / 2, H / 2, H * 0.7);
  g.addColorStop(0, '#3a2a5c'); g.addColorStop(0.55, '#1b1530'); g.addColorStop(1, '#07060c');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const cols = ['#f8f2d4', '#a9d3f0', '#b8acae', '#f0a184', '#9fd3a4'];
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + i * Math.PI * 2 / 5;
    ctx.beginPath(); ctx.arc(W / 2 + Math.cos(a) * 190, H / 2 + Math.sin(a) * 190, 46, 0, Math.PI * 2);
    ctx.fillStyle = cols[i]; ctx.globalAlpha = 0.85; ctx.fill(); ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = '#c9a227'; ctx.lineWidth = 6;
  ctx.beginPath(); ctx.arc(W / 2, H / 2, 280, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(W / 2, H / 2, 120, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#efe6c8'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `700 44px ${TITLE_FONT}`; ctx.fillText('ALT-ART', W / 2, H / 2 - 18);
  ctx.font = `700 30px ${TITLE_FONT}`; ctx.fillText('STUDIO', W / 2, H / 2 + 26);
  ctx.font = `400 24px ${BODY_FONT}`; ctx.fillStyle = '#a7a39a';
  ctx.fillText('playtest proxy · not for sale', W / 2, H - B - 40);
  ctx.restore();
  return canvas;
}
