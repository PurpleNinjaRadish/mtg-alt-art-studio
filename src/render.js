// Draws a 63×88 mm card at 300 DPI (744×1039 px) on a canvas.
// The frame is an original full-art design marked as a playtest proxy;
// every word on it comes from the Scryfall data passed in.
export const DPI = 300;
export const CARD_MM = { w: 63, h: 88 };
export const W = Math.round(CARD_MM.w / 25.4 * DPI); // 744
export const H = Math.round(CARD_MM.h / 25.4 * DPI); // 1039

import { titleWeight, bodyWeight } from './fonts.js';
import { drawManaSymbol, loadSymbols, symbolOpts } from './symbols.js';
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

export function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function cover(ctx, img, x, y, w, h, zoom = 1, focusY = 50, focusX = 50) {
  const s = Math.max(w / img.width, h / img.height) * zoom;
  const iw = img.width * s, ih = img.height * s;
  ctx.drawImage(img, x + (w - iw) * (focusX / 100), y + (h - ih) * (focusY / 100), iw, ih);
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
  // layout & border
  layout: 'fullart',          // fullart | classic | minimal
  borderMode: 'solid',        // solid | card (tinted by card colour) | gradient (two colours)
  border: '#0b0b0d',
  border2: '#3a3a44',
  borderWidth: 30,
  texture: 'none',            // none | grain | stone | linen  (border & classic body)
  textureStrength: 0.35,
  accent: 'auto',             // outline colour: auto = card colour
  outline: 4,
  bodyColor: 'auto',          // classic layout frame body: auto = darkened outline colour
  // bars
  barStyle: 'flat',           // flat | gradient | glass | metal
  barColor: '#0c0c10',
  barOpacity: 0.72,
  barHeight: 74,
  barRadius: 16,
  // name
  titleFont: 'Cinzel',
  titleColor: '#fbf7ec',
  titleSize: 40,
  titleAlign: 'left',         // left | center
  titleCase: 'normal',        // normal | upper
  titleTracking: 0,           // letter spacing in px
  titleEffect: 'none',        // none | shadow | glow | outline | outline-shadow
  titleFxColor: 'auto', titleFxWidth: 2.5,     // effect colour (auto: black, or the outline colour for glow) · width / strength in px
  typeEffect: 'auto',         // auto = like the name · none | shadow | glow | outline | outline-shadow
  typeFxColor: 'auto', typeFxWidth: 2,
  rulesEffect: 'auto',        // auto = soft shadow only when the text sits on the art
  rulesFxColor: 'auto', rulesFxWidth: 1.5,
  statEffect: 'none', statFxColor: 'auto', statFxWidth: 2,
  originalName: 'under',      // reskinned cards: under = real name in small type below the name bar | off
  reskinRules: true,          // reskinned cards: rules text uses the reskin name too
  // type line
  typeFont: 'same',
  typeSize: 32,
  typeColor: 'same',
  // text box
  boxColor: 'auto',
  boxOpacity: 0.9,
  boxRadius: 16,
  boxHeight: 46,
  boxStyle: 'single',         // single | double | none
  boxPadding: 24,
  boxTexture: 'none',         // none | paper | grain
  textBox: 'on',              // on | off (text straight on the art, with a soft shade)
  typePosition: 'above',      // above the text box | bottom of the card
  sideLayout: 'auto',         // auto = Sagas and Classes get a tall text box on the left | off
  pwAbilities: true,          // planeswalkers: loyalty cost badges beside each ability
  // rules text
  bodyFont: 'EB Garamond',
  textColor: 'auto',
  textSize: 36,
  lineSpacing: 1.12,
  paraSpacing: 0.32,
  align: 'left',
  reminderItalic: true,
  showFlavor: true,
  showReminder: true,         // keyword explanations in parentheses
  flavorDivider: true,
  // mana & P/T
  manaSize: 44,
  textSymbolScale: 1,         // size of symbols inside rules text
  symbolShadow: true,
  symbolSource: 'scryfall',
  statColor: '#16161a',
  statTextColor: '#fbf7ec',
  // art
  artZoom: 100,
  artY: 50,
  artX: 50,
  // footer
  footer: true,
  footerColor: '#a7a39a',
};

// Original looks inspired by different eras and moods — not copies of any official frame.
export const FRAME_PRESETS = {
  fullart: { label: 'Full art', values: {} },
  classic: { label: 'Classic window', values: { layout: 'classic', barOpacity: 0.95, boxOpacity: 1, boxRadius: 10 } },
  oldschool: { label: 'Old school', values: {
    layout: 'classic', borderMode: 'card', borderWidth: 40, texture: 'stone', textureStrength: 0.5,
    barStyle: 'flat', barColor: '#2a2118', barOpacity: 0.92, barHeight: 64, barRadius: 6, outline: 3,
    titleFont: 'Libre Baskerville', titleSize: 34, typeSize: 27, titleColor: '#f3ead2',
    boxColor: '#e9dfc6', boxOpacity: 1, boxRadius: 6, boxTexture: 'paper', bodyFont: 'Libre Baskerville', textSize: 30,
    textColor: '#1d160d', statColor: '#2a2118', footerColor: '#d9cfb8' } },
  gilded: { label: 'Gilded', values: {
    borderMode: 'gradient', border: '#1a1206', border2: '#6b4f12', texture: 'grain', accent: '#d4af37', outline: 3,
    barStyle: 'metal', barColor: '#8a6a1c', barOpacity: 0.95, titleFont: 'Cormorant Garamond', titleSize: 44, titleTracking: 1,
    titleColor: '#fff6da', titleEffect: 'shadow', boxStyle: 'double', boxColor: '#f6edd3', boxOpacity: 0.94,
    bodyFont: 'Cormorant Garamond', textSize: 38, statColor: '#5c430e' } },
  gothic: { label: 'Gothic', values: {
    border: '#050304', accent: '#8e1b22', texture: 'stone', barStyle: 'gradient', barColor: '#1a0d10', barOpacity: 0.92,
    titleFont: 'Uncial Antiqua', titleColor: '#efe1d6', titleEffect: 'glow', titleSize: 38,
    boxColor: '#160e10', boxOpacity: 0.86, textColor: '#eadbd2', bodyFont: 'EB Garamond', boxRadius: 4, statColor: '#3a0c12' } },
  borderless: { label: 'Borderless', values: {
    layout: 'minimal', borderWidth: 12, border: '#000000', barOpacity: 0, outline: 0, titleEffect: 'shadow',
    boxColor: '#000000', boxOpacity: 0.55, textColor: '#f4f1ea', boxRadius: 12 } },
  minimal: { label: 'Minimal', values: { layout: 'minimal', borderWidth: 18, border: '#000000', barOpacity: 0, boxOpacity: 0.55, boxColor: '#000000', textColor: '#f4f1ea', outline: 0, boxRadius: 12 } },
  parchment: { label: 'Parchment', values: { accent: '#8b6d4a', boxColor: '#efe3c4', boxOpacity: 0.96, boxTexture: 'paper', barColor: '#3a2a18', barOpacity: 0.85, titleFont: 'Marcellus', bodyFont: 'Libre Baskerville', textSize: 32 } },
  storybook: { label: 'Storybook', values: {
    border: '#f3ead7', borderWidth: 26, accent: '#b48a5a', outline: 3, barStyle: 'flat', barColor: '#fdf8ee', barOpacity: 0.92,
    titleColor: '#4a3222', titleFont: 'Lora', titleAlign: 'center', barRadius: 30, boxColor: '#fffaf0', boxOpacity: 0.93,
    boxRadius: 30, bodyFont: 'Lora', align: 'center', textColor: '#3b2a1e', footerColor: '#8f7b66', statColor: '#b48a5a' } },
  ink: { label: 'Ink sketch', values: {
    border: '#f5f1e6', borderWidth: 24, texture: 'linen', textureStrength: 0.25, accent: '#1a1a1a', outline: 2,
    barStyle: 'flat', barColor: '#f5f1e6', barOpacity: 0.95, titleColor: '#111111', titleFont: 'Cormorant Garamond', titleSize: 44,
    boxColor: '#fbf9f3', boxOpacity: 0.95, boxStyle: 'double', boxRadius: 2, barRadius: 2, bodyFont: 'Cormorant Garamond', textSize: 37,
    textColor: '#111111', statColor: '#f5f1e6', statTextColor: '#111111', footerColor: '#6d6a62', symbolShadow: false } },
  neon: { label: 'Neon', values: {
    border: '#05060a', accent: '#22e4ff', outline: 3, barStyle: 'glass', barColor: '#0a0f1e', barOpacity: 0.7,
    titleFont: 'Inter', titleCase: 'upper', titleTracking: 2, titleSize: 34, titleEffect: 'glow', titleColor: '#e8fbff',
    typeSize: 26, boxColor: '#0a0f1e', boxOpacity: 0.78, textColor: '#e8fbff', bodyFont: 'Inter', textSize: 31, boxRadius: 20, statColor: '#0a0f1e' } },
  stainedglass: { label: 'Stained glass', values: {
    borderMode: 'card', borderWidth: 34, texture: 'grain', outline: 8, accent: '#1c1c1c', barStyle: 'gradient', barOpacity: 0.85,
    boxStyle: 'single', boxOpacity: 0.88, titleFont: 'Marcellus', bodyFont: 'Lora', boxRadius: 22, barRadius: 22 } },
  planeswalker: { label: 'Planeswalker', values: {
    layout: 'fullart', boxHeight: 58, boxOpacity: 0.86, boxRadius: 14, barStyle: 'gradient', barOpacity: 0.85,
    titleFont: 'Cinzel', titleEffect: 'shadow', textSize: 34, pwAbilities: true, statColor: '#16161a' } },
  saga: { label: 'Saga / Class (side box)', values: { sideLayout: 'auto', typePosition: 'bottom', boxOpacity: 0.9 } },
  typebottom: { label: 'Type line at bottom', values: { typePosition: 'bottom' } },
  textonart: { label: 'Text on art (no box)', values: { textBox: 'off', barOpacity: 0.55, textColor: '#f4f1ea', titleEffect: 'shadow' } },
  modern: { label: 'Modern clean', values: { accent: '#ffffff', barColor: '#111111', barOpacity: 0.6, boxColor: '#ffffff', boxOpacity: 0.82, boxRadius: 24, outline: 2, titleFont: 'Inter', bodyFont: 'Inter', textSize: 32, titleSize: 36 } },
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

// wrap (optional): { y0, ls, ps, narrowY, narrowW } — lines whose bottom passes narrowY
// (measured from the top of the text area) are limited to narrowW, e.g. beside a P/T box.
function layoutText(ctx, tokens, maxW, size, family, weight, wrap = null, symScale = 1) {
  let top = wrap ? wrap.y0 : 0;
  const widthNow = () => (wrap && wrap.narrowY != null && top + size * wrap.ls > wrap.narrowY ? wrap.narrowW : maxW);
  const symD = size * 0.86 * symScale;
  const font = it => `${it ? 'italic ' : ''}${weight} ${size}px "${family}"`;
  const lines = [[]];
  let x = 0;
  ctx.font = font(false);
  const spaceW = ctx.measureText(' ').width;
  let pendingSpace = false;
  for (const tk of tokens) {
    if (tk.t === 'br') { lines.push({ br: true }); lines.push([]); x = 0; pendingSpace = false; if (wrap) top += size * wrap.ls + size * wrap.ps; continue; }
    if (tk.t === 'sp') { pendingSpace = true; continue; }
    let w;
    if (tk.t === 'sym') w = symD + size * 0.06;
    else w = tk.segs.reduce((acc, sg) => (ctx.font = font(sg.italic), acc + ctx.measureText(sg.v).width), 0);
    const add = (pendingSpace && x > 0 ? spaceW : 0) + w;
    let line = lines[lines.length - 1];
    if (x + add > widthNow() && x > 0) { line = []; lines.push(line); x = 0; if (wrap) top += size * wrap.ls; }
    else if (pendingSpace && x > 0) x += spaceW;
    line.push({ ...tk, x, w });
    x += w;
    pendingSpace = false;
  }
  // record each line's width for centering
  for (const l of lines) if (Array.isArray(l)) l.width = l.length ? l[l.length - 1].x + l[l.length - 1].w : 0;
  return { lines, symD, font };
}

function measureBlock(layout, size, ls, ps = 0.32) {
  let h = 0;
  for (const l of layout.lines) h += l.br ? size * ps : size * ls;
  return h;
}

function drawLayout(ctx, layout, x, y, size, ink, ls, align, maxW, ps = 0.32) {
  let cy = y;
  for (const l of layout.lines) {
    if (l.br) { cy += size * ps; continue; }
    const base = cy + size * 0.85;
    const ox0 = align === 'center' ? x + (maxW - l.width) / 2 : x;
    for (const tk of l) {
      if (tk.t === 'sym') drawSymbol(ctx, tk.v, ox0 + tk.x + layout.symD / 2, base - size * 0.32, layout.symD);
      else {
        let ox = ox0 + tk.x;
        for (const sg of tk.segs) {
          ctx.font = layout.font(sg.italic); ctx.fillStyle = ink;
          if (layoutFx) { ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; fxText(ctx, sg.v, ox, base, ink, layoutFx.fx, layoutFx.accent); ox += ctx.measureText(sg.v).width; continue; }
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

export function fitLine(ctx, text, maxW, start, family, weight, min = 16) {
  let s = start;
  for (; s > min; s--) { ctx.font = `${weight} ${s}px "${family}"`; if (ctx.measureText(text).width <= maxW) break; }
  ctx.font = `${weight} ${s}px "${family}"`;
  return s;
}

// Fit rules + flavor text into a box. Returns { size, layout, flayout, h }.
// opts: { narrowY, narrowW } wrap lines beside a box in the corner; { center } centre the
// text block vertically; { maxSize } start size (default f.textSize).
export function fitRules(ctx, face, f, textW, maxH, reserve, opts = {}) {
  const bw = bodyWeight(f.bodyFont);
  const rules = f.showReminder ? (face.oracle_text || '') : String(face.oracle_text || '').replace(/\s*\([^()]*\)/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
  const tokens = tokenize(rules, f.reminderItalic);
  const flavor = f.showFlavor && face.flavor_text
    ? tokenize(face.flavor_text, false).map(t => t.t === 'word' ? { ...t, segs: t.segs.map(sg => ({ ...sg, italic: true })) } : t) : null;
  const ps = f.paraSpacing ?? 0.32;
  const useWrap = opts.narrowY != null;
  const mk = y0 => (useWrap ? { y0, ls: f.lineSpacing, ps, narrowY: opts.narrowY, narrowW: opts.narrowW } : null);
  const build = (size, y0) => {
    const layout = layoutText(ctx, tokens, textW, size, f.bodyFont, bw, mk(y0), f.textSymbolScale || 1);
    let h = measureBlock(layout, size, f.lineSpacing, ps), flayout = null;
    if (flavor && size >= Math.min(25, f.textSize * 0.75)) {
      const fs = size * 0.92;
      const fl = layoutText(ctx, flavor, textW, fs, f.bodyFont, bw, useWrap ? { ...mk(y0 + h + size * 0.7), } : null, f.textSymbolScale || 1);
      const fh = measureBlock(fl, fs, f.lineSpacing, ps) + size * 0.7;
      if (h + fh + reserve <= maxH - y0) { flayout = fl; h += fh; }
    }
    return { layout, flayout, h };
  };
  let size = Math.round(opts.maxSize || f.textSize), r;
  for (; size >= 14; size -= 1) { r = build(size, 0); if (r.h + reserve <= maxH) break; }
  let offset = 0;
  if (opts.center) {
    const off = Math.floor((maxH - reserve - r.h) / 2);
    if (off > 2) {
      const r2 = build(size, off);
      if (r2.h + off + reserve <= maxH && (!!r2.flayout === !!r.flayout)) { r = r2; offset = off; }
    }
  }
  return { size, layout: r.layout, flayout: r.flayout, h: r.h, offset };
}

// ---- planeswalkers: each loyalty ability gets a cost badge on the left ----
const PW_RE = /^([+−\-–]?(?:\d+|X)):\s*([\s\S]*)$/;
export function isPlaneswalkerFace(face) { return /planeswalker/i.test(face.type_line || '') && String(face.oracle_text || '').split('\n').some(l => PW_RE.test(l.trim())); }
export function fitPlaneswalker(ctx, face, f, textW, maxH, opts = {}) {
  const bw = bodyWeight(f.bodyFont);
  const strip = t => (f.showReminder ? t : t.replace(/\s*\([^()]*\)/g, ''));
  const paras = String(face.oracle_text || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const m = l.match(PW_RE);
    return m ? { cost: m[1].replace('-', '−').replace('–', '−'), text: strip(m[2]) } : { cost: null, text: strip(l) };
  });
  const build = size => {
    const badge = Math.round(size * 2.1);
    const items = paras.map(p => {
      const w = p.cost ? textW - badge - size * 0.5 : textW;
      const layout = layoutText(ctx, tokenize(p.text, f.reminderItalic), w, size, f.bodyFont, bw, null, f.textSymbolScale || 1);
      const h = Math.max(measureBlock(layout, size, f.lineSpacing, f.paraSpacing), p.cost ? size * 1.5 : 0);
      return { ...p, layout, h, w };
    });
    const gap = size * 0.55;
    return { items, badge, gap, h: items.reduce((t, it) => t + it.h, 0) + gap * Math.max(0, items.length - 1) };
  };
  let size = Math.round(opts.maxSize || f.textSize), r;
  for (; size >= 14; size--) { r = build(size); if (r.h <= maxH) break; }
  return { pw: true, size, ...r, offset: Math.max(0, Math.floor((maxH - r.h) / 2)) * (opts.center ? 1 : 0) };
}
function drawPlaneswalker(ctx, fit, x, y, w, ink, accent, f) {
  let cy = y;
  fit.items.forEach((it, i) => {
    if (it.cost) {
      const bx = x, bh = fit.size * 1.45, bwid = fit.badge, by = cy + Math.min(it.h, fit.size * 1.6) / 2 - bh / 2;
      const up = it.cost.startsWith('+'), down = it.cost.startsWith('−');
      ctx.save(); ctx.beginPath();
      const tip = bh * 0.28;
      if (up) { ctx.moveTo(bx, by + tip); ctx.lineTo(bx + bwid / 2, by - tip * 0.2); ctx.lineTo(bx + bwid, by + tip); ctx.lineTo(bx + bwid, by + bh); ctx.lineTo(bx, by + bh); }
      else if (down) { ctx.moveTo(bx, by); ctx.lineTo(bx + bwid, by); ctx.lineTo(bx + bwid, by + bh - tip); ctx.lineTo(bx + bwid / 2, by + bh + tip * 0.2); ctx.lineTo(bx, by + bh - tip); }
      else { ctx.moveTo(bx, by); ctx.lineTo(bx + bwid, by); ctx.lineTo(bx + bwid, by + bh); ctx.lineTo(bx, by + bh); }
      ctx.closePath(); ctx.fillStyle = f.statColor || '#16161a'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = accent; ctx.stroke(); ctx.restore();
      ctx.fillStyle = f.statTextColor || '#fbf7ec'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `${titleWeight(f.titleFont)} ${Math.round(fit.size * 0.95)}px "${f.titleFont}"`;
      ctx.fillText(it.cost, bx + bwid / 2, by + bh / 2 + 2);
      drawLayout(ctx, it.layout, x + fit.badge + fit.size * 0.5, cy, fit.size, ink, f.lineSpacing, 'left', it.w, f.paraSpacing);
    } else drawLayout(ctx, it.layout, x, cy, fit.size, ink, f.lineSpacing, f.align, w, f.paraSpacing);
    cy += it.h;
    if (i < fit.items.length - 1) {
      cy += fit.gap / 2;
      ctx.save(); ctx.globalAlpha = 0.35; ctx.strokeStyle = ink; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x + w * 0.05, cy); ctx.lineTo(x + w * 0.95, cy); ctx.stroke(); ctx.restore();
      cy += fit.gap / 2;
    }
  });
}

export function drawRules(ctx, fit, x, y, w, ink, accent, f) {
  const mode = f.rulesEffect || 'auto';
  if (mode !== 'auto') { shadowText(ctx, false); layoutFx = mode === 'none' ? null : { fx: { mode, color: f.rulesFxColor, width: f.rulesFxWidth }, accent }; }
  try { return drawRulesInner(ctx, fit, x, y, w, ink, accent, f); } finally { layoutFx = null; }
}
function drawRulesInner(ctx, fit, x, y, w, ink, accent, f) {
  if (fit.pw) return drawPlaneswalker(ctx, fit, x, y, w, ink, accent, f);
  let cy = drawLayout(ctx, fit.layout, x, y, fit.size, ink, f.lineSpacing, f.align, w, f.paraSpacing);
  if (fit.flayout) {
    cy += fit.size * 0.25;
    if (f.flavorDivider) {
      ctx.strokeStyle = accent; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x + w * 0.15, cy); ctx.lineTo(x + w * 0.85, cy); ctx.stroke();
    }
    cy += fit.size * 0.45;
    drawLayout(ctx, fit.flayout, x, cy, fit.size * 0.92, ink, f.lineSpacing, f.align, w, f.paraSpacing);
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

function shade(hex, amt) { // amt -1..1: darken/lighten
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  const ch = v => Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt);
  return `rgb(${ch(n >> 16 & 255)},${ch(n >> 8 & 255)},${ch(n & 255)})`;
}

// Procedural textures, made once and reused as canvas patterns.
const texCache = new Map();
function texture(kind) {
  if (texCache.has(kind)) return texCache.get(kind);
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const t = c.getContext('2d');
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  if (kind === 'grain' || kind === 'paper') {
    const img = t.createImageData(256, 256);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = kind === 'paper' ? 200 + rnd() * 55 : rnd() * 255;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = kind === 'paper' ? 60 : 90;
    }
    t.putImageData(img, 0, 0);
    if (kind === 'paper') for (let i = 0; i < 40; i++) { t.fillStyle = `rgba(120,90,50,${rnd() * 0.08})`; t.beginPath(); t.arc(rnd() * 256, rnd() * 256, 6 + rnd() * 30, 0, 7); t.fill(); }
  } else if (kind === 'stone') {
    for (let i = 0; i < 260; i++) {
      const g = Math.round(rnd() * 255);
      t.fillStyle = `rgba(${g},${g},${g},${0.05 + rnd() * 0.12})`;
      t.beginPath(); t.arc(rnd() * 256, rnd() * 256, 3 + rnd() * 26, 0, 7); t.fill();
    }
    for (let i = 0; i < 18; i++) { t.strokeStyle = `rgba(0,0,0,${0.1 + rnd() * 0.2})`; t.lineWidth = 1; t.beginPath(); t.moveTo(rnd() * 256, rnd() * 256); t.lineTo(rnd() * 256, rnd() * 256); t.stroke(); }
  } else if (kind === 'linen') {
    for (let y = 0; y < 256; y += 2) { t.fillStyle = `rgba(0,0,0,${0.03 + rnd() * 0.05})`; t.fillRect(0, y, 256, 1); }
    for (let x = 0; x < 256; x += 2) { t.fillStyle = `rgba(0,0,0,${0.02 + rnd() * 0.04})`; t.fillRect(x, 0, 1, 256); }
  }
  texCache.set(kind, c);
  return c;
}
function applyTexture(ctx, kind, strength, clip) {
  if (!kind || kind === 'none' || strength <= 0) return;
  ctx.save(); clip(); ctx.clip();
  ctx.globalAlpha = Math.min(1, strength);
  ctx.globalCompositeOperation = kind === 'paper' ? 'multiply' : 'overlay';
  ctx.fillStyle = ctx.createPattern(texture(kind), 'repeat');
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

function drawBar(ctx, f, x, y, w, h, accent) {
  const a = f.barOpacity;
  ctx.save(); rr(ctx, x, y, w, h, f.barRadius);
  if (a > 0) {
    ctx.globalAlpha = a;
    if (f.barStyle === 'gradient') {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, shade(f.barColor, 0.25)); g.addColorStop(1, shade(f.barColor, -0.25)); ctx.fillStyle = g;
    } else if (f.barStyle === 'metal') {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, shade(f.barColor, 0.55)); g.addColorStop(0.45, shade(f.barColor, 0.1)); g.addColorStop(0.55, shade(f.barColor, -0.2)); g.addColorStop(1, shade(f.barColor, 0.25));
      ctx.fillStyle = g;
    } else ctx.fillStyle = f.barColor;
    ctx.fill();
    if (f.barStyle === 'glass') {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, 'rgba(255,255,255,.28)'); g.addColorStop(0.5, 'rgba(255,255,255,.04)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.globalAlpha = 1; ctx.fillStyle = g; ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  if (f.outline > 0) { ctx.lineWidth = f.outline; ctx.strokeStyle = accent; ctx.stroke(); }
  ctx.restore();
}

// One text effect, used by every text area. fx = { mode, color, width }
let layoutFx = null;                       // effect for rules text inside drawLayout
function fxColor(fx, accent) { return fx.color && fx.color !== 'auto' ? fx.color : fx.mode === 'glow' ? accent : '#000000'; }
export function fxText(ctx, text, x, y, fill, fx, accent) {
  const mode = fx?.mode || 'none', w = Math.max(0, +fx?.width || 0), col = fxColor(fx || {}, accent);
  ctx.save();
  if (mode === 'shadow' || mode === 'outline-shadow') { ctx.shadowColor = hexA(col, 0.85); ctx.shadowBlur = Math.max(2, w * 3.2); ctx.shadowOffsetY = Math.max(1.5, w * 1.2); }
  if (mode === 'glow') { ctx.shadowColor = col; ctx.shadowBlur = Math.max(4, w * 7); ctx.fillStyle = fill; ctx.fillText(text, x, y); ctx.fillText(text, x, y); }
  if ((mode === 'outline' || mode === 'outline-shadow') && w > 0) {
    ctx.lineJoin = 'round'; ctx.miterLimit = 2; ctx.lineWidth = w * 2; ctx.strokeStyle = col; ctx.strokeText(text, x, y);
    ctx.shadowColor = 'transparent';
  }
  ctx.fillStyle = fill; ctx.fillText(text, x, y);
  ctx.restore();
}

function titleText(ctx, f, text, x, y, color, effect, accent) {
  if (effect === 'none' && f.barOpacity < 0.4) effect = 'shadow';
  return fxText(ctx, text, x, y, color, { mode: effect, color: f.titleFxColor, width: f.titleFxWidth }, accent);
}
function typeText(ctx, f, text, x, y, color, accent) {
  const auto = f.typeEffect === 'auto' || !f.typeEffect;
  const mode = auto ? (f.titleEffect === 'glow' ? 'glow' : f.titleEffect === 'none' ? (f.barOpacity < 0.4 ? 'shadow' : 'none') : f.titleEffect) : f.typeEffect;
  return fxText(ctx, text, x, y, color, { mode, color: auto ? f.titleFxColor : f.typeFxColor, width: auto ? f.titleFxWidth * 0.8 : f.typeFxWidth }, accent);
}

// ---------- full card ----------
const reEsc2 = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A reskin shows a new name on the card; the real name can stay in small type.
export function reskinFace(face, reskin, f = {}) {
  const nn = String(reskin || '').trim();
  if (!nn || nn === face.name) return face;
  let text = face.oracle_text || '';
  if (f.reskinRules !== false) {
    const full = face.name, short = full.split(',')[0].trim(), nshort = nn.split(',')[0].trim();
    text = text.replace(new RegExp(`\\b${reEsc2(full)}\\b`, 'g'), nn);
    if (short.length >= 3 && short !== full) text = text.replace(new RegExp(`\\b${reEsc2(short)}\\b`, 'g'), nshort);
  }
  return { ...face, name: nn, oracle_text: text, originalName: face.name };
}

export async function renderFace(canvas, { face: face0, card, art, faceIndex = 0, frame = {}, reskin = '' }) {
  const f = { ...DEFAULT_FRAME, ...frame };
  const face = reskinFace(face0, reskin, f);
  symbolOpts.source = f.symbolSource || 'scryfall';
  await loadSymbols();
  symbolOpts.shadow = f.symbolShadow;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const th = themeFor(face, card);
  const accent = f.accent === 'auto' ? th.accent : f.accent;
  const boxFill = f.boxColor === 'auto' ? th.panel : f.boxColor;
  const ink = f.textColor === 'auto' ? th.ink : f.textColor;
  const tFont = f.titleFont, tw = titleWeight(tFont);
  const yFont = f.typeFont === 'same' ? tFont : f.typeFont, yw = titleWeight(yFont);
  const yColor = f.typeColor === 'same' ? f.titleColor : f.typeColor;
  const minimal = f.layout === 'minimal', classic = f.layout === 'classic';
  const B = f.borderWidth;
  const footerH = f.footer ? Math.max(28, Math.min(34, B)) : 0;

  // border
  if (f.borderMode === 'card' || f.borderMode === 'gradient') {
    const c1 = f.borderMode === 'card' ? shade(th.accent, -0.15) : f.border;
    const c2 = f.borderMode === 'card' ? shade(th.accent, -0.6) : f.border2;
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, c1); g.addColorStop(0.5, c2); g.addColorStop(1, c1);
    ctx.fillStyle = g;
  } else ctx.fillStyle = f.border;
  ctx.fillRect(0, 0, W, H);
  applyTexture(ctx, f.texture, f.textureStrength, () => { ctx.beginPath(); ctx.rect(0, 0, W, H); });

  const ax = B, ay = B, aw = W - 2 * B, ah = H - 2 * B - footerH;
  const px = B + 14, pw = W - 2 * (B + 14);
  const bottom = H - B - footerH - 14;
  const img = await loadImage(art);
  const paintArt = (x, y, w, h, r) => {
    ctx.save(); rr(ctx, x, y, w, h, r); ctx.clip();
    if (img) cover(ctx, img, x, y, w, h, f.artZoom / 100, f.artY, f.artX);
    else {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, accent); g.addColorStop(1, '#111');
      ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.font = `400 30px "EB Garamond"`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('Art not generated yet', x + w / 2, y + h * 0.4);
    }
    ctx.restore();
  };

  let stat = null;
  if (face.power != null && face.toughness != null) stat = `${face.power}/${face.toughness}`;
  else if (face.loyalty != null) stat = `◆ ${face.loyalty}`;
  else if (face.defense != null) stat = `⛨ ${face.defense}`;
  const statReserve = stat ? 30 : 0;
  const pad = f.boxPadding, textW = pw - pad * 2;

  const tH = f.barHeight, ty = B + 14, tyH = Math.round(f.barHeight * 0.81);
  const tl = face.type_line || '';
  const side = f.sideLayout !== 'off' && /\b(Saga|Class)\b/.test(tl) && !minimal;   // tall box on the left
  const typeBottom = side || f.typePosition === 'bottom';
  const noBox = f.textBox === 'off' && !minimal;
  const pwFace = f.pwAbilities !== false && isPlaneswalkerFace(face);
  const textInk = noBox && f.textColor === 'auto' ? '#f6f2e8' : ink;
  const fitText = (w, h, reserve, opts = {}) => (pwFace ? fitPlaneswalker(ctx, face, f, w, h - reserve, { center: opts.center }) : fitRules(ctx, face, f, w, h, reserve, opts));
  const statOnType = typeBottom && !!stat;          // P/T sits at the end of the type bar when that's at the bottom
  const reserve = statOnType ? 0 : statReserve;
  let tpY, panelH, fit, tyY, tpX = px, tpW = pw, artBox;

  if (side) {
    tyY = bottom - tyH;
    const top = ty + tH + 10, h = tyY - 10 - top;
    tpW = Math.round(pw * 0.5); tpY = top; panelH = h;
    if (classic) {
      ctx.save(); rr(ctx, ax, ay, aw, ah, 18); ctx.fillStyle = f.bodyColor === 'auto' ? accent : f.bodyColor; ctx.fill();
      if (f.bodyColor === 'auto') { ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill(); } ctx.restore();
      artBox = [px + tpW + 10, top, pw - tpW - 10, h];
      paintArt(...artBox, 8);
      ctx.save(); rr(ctx, ...artBox, 8); ctx.lineWidth = Math.max(2, f.outline); ctx.strokeStyle = accent; ctx.stroke(); ctx.restore();
    } else paintArt(ax, ay, aw, ah, 18);
    fit = fitText(tpW - pad * 2, h - pad * 2, 0, { center: false });
  } else if (classic) {
    ctx.save(); rr(ctx, ax, ay, aw, ah, 18);
    if (f.bodyColor === 'auto') { ctx.fillStyle = accent; ctx.fill(); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill(); }
    else { ctx.fillStyle = f.bodyColor; ctx.fill(); }
    ctx.restore();
    applyTexture(ctx, f.texture, f.textureStrength, () => rr(ctx, ax, ay, aw, ah, 18));
    panelH = H * (Math.min(f.boxHeight, pwFace ? 56 : 40) / 100);
    if (typeBottom) { tyY = bottom - tyH; tpY = tyY - 10 - panelH; }
    else { tpY = bottom - panelH; tyY = tpY - tyH - 10; }
    const winY = ty + tH + 8, winH = (typeBottom ? tpY : tyY) - 8 - winY;
    paintArt(px, winY, pw, winH, 8);
    ctx.save(); rr(ctx, px, winY, pw, winH, 8); ctx.lineWidth = Math.max(2, f.outline); ctx.strokeStyle = accent; ctx.stroke(); ctx.restore();
    fit = fitText(textW, panelH - pad * 2, reserve);
  } else {
    paintArt(ax, ay, aw, ah, minimal ? 10 : 18);
    const maxBox = H * (f.boxHeight / 100);
    fit = fitText(textW, maxBox - pad * 2, reserve);
    panelH = Math.max(H * 0.2, fit.h + pad * 2 + reserve);
    if (typeBottom) { tyY = bottom - tyH; tpY = tyY - 10 - panelH; }
    else { tpY = bottom - panelH; tyY = tpY - tyH - 10; }
    if (minimal || noBox) {
      const top = Math.min(tyY, tpY) - 60;
      const g = ctx.createLinearGradient(0, top, 0, H);
      const sc = minimal ? boxFill : '#000000', op = minimal ? f.boxOpacity : 0.62;
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.3, hexA(sc, op)); g.addColorStop(1, hexA(sc, Math.min(1, op + 0.25)));
      ctx.save(); rr(ctx, ax, ay, aw, ah, 10); ctx.clip(); ctx.fillStyle = g; ctx.fillRect(ax, top, aw, H);
      const g2 = ctx.createLinearGradient(0, ay, 0, ay + 160);
      g2.addColorStop(0, 'rgba(0,0,0,.65)'); g2.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g2; ctx.fillRect(ax, ay, aw, 160); ctx.restore();
    }
  }

  // title bar
  drawBar(ctx, f, px, ty, pw, tH, accent);
  const d = f.manaSize;
  const cw = costWidth(face.mana_cost, d);
  drawCost(ctx, face.mana_cost, px + pw - 16, ty + tH / 2, d);
  const name = f.titleCase === 'upper' ? face.name.toUpperCase() : face.name;
  ctx.letterSpacing = `${f.titleTracking}px`;
  const nameArea = pw - 36 - cw - (cw ? 14 : 0);
  fitLine(ctx, name, nameArea, f.titleSize, tFont, tw);
  ctx.textBaseline = 'middle';
  if (f.titleAlign === 'center') { ctx.textAlign = 'center'; titleText(ctx, f, name, px + 20 + nameArea / 2, ty + tH / 2 + 2, f.titleColor, f.titleEffect, accent); }
  else { ctx.textAlign = 'left'; titleText(ctx, f, name, px + 20, ty + tH / 2 + 2, f.titleColor, f.titleEffect, accent); }
  // reskin: the real card name in small type under the name bar
  if (face.originalName && f.originalName !== 'off') {
    ctx.letterSpacing = '0px';
    const os = Math.round(f.titleSize * 0.5), oy = ty + tH + 6;
    fitLine(ctx, face.originalName, pw - 40, os, f.bodyFont, 600, 12);
    const ow = ctx.measureText(face.originalName).width + 24, oh = Math.round(os * 1.35);
    const ox = f.titleAlign === 'center' ? px + (pw - ow) / 2 : px + 14;
    ctx.save(); rr(ctx, ox, oy, ow, oh, oh / 2); ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fill(); ctx.restore();
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    fxText(ctx, face.originalName, ox + 12, oy + oh / 2 + 1, f.titleColor, { mode: 'none' }, accent);
    ctx.letterSpacing = `${f.titleTracking}px`;
  }

  // P/T or loyalty size (needed for the type bar when it sits there)
  let sw = 0, sh = 62;
  if (stat) { ctx.font = `${tw} 40px "${tFont}"`; sw = Math.max(120, ctx.measureText(stat).width + 44); }

  // type bar
  drawBar(ctx, f, px, tyY, pw, tyH, accent);
  const tline = f.titleCase === 'upper' ? face.type_line.toUpperCase() : face.type_line;
  fitLine(ctx, tline, pw - 40 - (statOnType ? sw : 0), f.typeSize, yFont, yw);
  ctx.textBaseline = 'middle';
  if (f.titleAlign === 'center') { ctx.textAlign = 'center'; typeText(ctx, f, tline, px + (pw - (statOnType ? sw : 0)) / 2, tyY + tyH / 2 + 2, yColor, accent); }
  else { ctx.textAlign = 'left'; typeText(ctx, f, tline, px + 20, tyY + tyH / 2 + 2, yColor, accent); }
  ctx.letterSpacing = '0px';

  // text box
  if (!minimal && !noBox) {
    panel(ctx, tpX, tpY, tpW, panelH, f.boxRadius, boxFill, f.boxOpacity, accent, f.boxStyle === 'none' ? 0 : f.outline);
    applyTexture(ctx, f.boxTexture, 0.9, () => rr(ctx, tpX, tpY, tpW, panelH, f.boxRadius));
    if (f.boxStyle === 'double' && f.outline > 0) {
      const ins = Math.max(5, f.outline + 3);
      ctx.save(); rr(ctx, tpX + ins, tpY + ins, tpW - ins * 2, panelH - ins * 2, Math.max(0, f.boxRadius - ins));
      ctx.lineWidth = Math.max(1, f.outline / 2); ctx.strokeStyle = accent; ctx.stroke(); ctx.restore();
    }
  }
  const tw2 = tpW - pad * 2;
  const textTop = side ? tpY + pad
    : classic ? tpY + pad + Math.max(0, (panelH - pad * 2 - reserve - fit.h) / 2) : tpY + pad;
  shadowText(ctx, minimal || noBox);
  drawRules(ctx, fit, tpX + pad, textTop, side ? tw2 : textW, textInk, accent, f);
  shadowText(ctx, false);

  // P/T or loyalty
  if (stat) {
    const sx = px + pw - sw + 6;
    const sy = statOnType ? tyY + (tyH - sh) / 2 : bottom - sh + 22;
    panel(ctx, sx, sy, sw, sh, Math.min(14, f.boxRadius + 4), f.statColor, 1, accent, Math.max(2, f.outline));
    ctx.font = `${tw} 40px "${tFont}"`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    fxText(ctx, stat, sx + sw / 2, sy + sh / 2 + 2, f.statTextColor, { mode: f.statEffect, color: f.statFxColor, width: f.statFxWidth }, accent);
  }

  // footer — the proxy marking always stays on the card
  ctx.fillStyle = f.footerColor; ctx.textBaseline = 'middle';
  if (f.footer) {
    ctx.font = `400 19px "EB Garamond"`;
    const fy = H - B - footerH / 2;
    ctx.textAlign = 'left'; ctx.fillText('PLAYTEST PROXY · NOT FOR SALE', B + 8, fy);
    ctx.textAlign = 'right';
    const side = card?.dfc ? (faceIndex === 0 ? 'Front · ' : 'Back · ') : '';
    ctx.fillText(`${side}${card?.custom ? 'Custom card' : 'AI art · Text: Scryfall'}`, W - B - 8, fy);
  } else {
    ctx.save(); ctx.translate(Math.max(9, B / 2), H / 2); ctx.rotate(-Math.PI / 2);
    ctx.globalAlpha = 0.85; ctx.font = `400 13px "EB Garamond"`; ctx.textAlign = 'center';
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
