// Draws a 63×88 mm card at 300 DPI (744×1039 px) on a canvas.
// The frame is an original full-art design marked as a playtest proxy;
// every word on it comes from the Scryfall data passed in.
export const DPI = 300;
export const CARD_MM = { w: 63, h: 88 };
export const W = Math.round(CARD_MM.w / 25.4 * DPI); // 744
export const H = Math.round(CARD_MM.h / 25.4 * DPI); // 1039

const TITLE_FONT = 'Cinzel';
const BODY_FONT = 'EB Garamond';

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

// ---------- rules text ----------
function tokenize(text) {
  const out = [];
  let italic = false;
  const re = /(\{[^}]+\})|(\n)|(\s+)|([^\s{]+)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) out.push({ t: 'sym', v: m[1].slice(1, -1), italic });
    else if (m[2]) out.push({ t: 'br' });
    else if (m[3]) out.push({ t: 'sp' });
    else {
      // reminder text in parentheses is italic
      let w = m[4];
      let segs = [];
      let cur = '';
      for (const ch of w) {
        if (ch === '(') { if (cur) segs.push({ v: cur, italic }); cur = ch; italic = true; }
        else if (ch === ')') { cur += ch; segs.push({ v: cur, italic: true }); cur = ''; italic = false; }
        else cur += ch;
      }
      if (cur) segs.push({ v: cur, italic });
      out.push({ t: 'word', segs });
    }
  }
  return out;
}

function layoutText(ctx, tokens, maxW, size) {
  const symD = size * 0.86;
  const font = it => `${it ? 'italic ' : ''}400 ${size}px ${BODY_FONT}`;
  const lines = [[]];
  let x = 0;
  const spaceW = (ctx.font = font(false), ctx.measureText(' ').width);
  let pendingSpace = false;
  let paragraphs = 1;
  for (const tk of tokens) {
    if (tk.t === 'br') { lines.push({ br: true }); lines.push([]); x = 0; pendingSpace = false; paragraphs++; continue; }
    if (tk.t === 'sp') { pendingSpace = true; continue; }
    let w;
    if (tk.t === 'sym') w = symD + size * 0.04;
    else w = tk.segs.reduce((a, s) => (ctx.font = font(s.italic), a + ctx.measureText(s.v).width), 0);
    const add = (pendingSpace && x > 0 ? spaceW : 0) + w;
    let line = lines[lines.length - 1];
    if (x + add > maxW && x > 0) { line = []; lines.push(line); x = 0; }
    else if (pendingSpace && x > 0) x += spaceW;
    line.push({ ...tk, x, w });
    x += w;
    pendingSpace = false;
  }
  return { lines, symD, font, paragraphs };
}

function measureBlock(layout, size) {
  const lh = size * 1.12;
  let h = 0;
  for (const l of layout.lines) h += l.br ? size * 0.32 : lh;
  return h;
}

function drawLayout(ctx, layout, x, y, size, ink) {
  const lh = size * 1.12;
  let cy = y;
  for (const l of layout.lines) {
    if (l.br) { cy += size * 0.32; continue; }
    const base = cy + size * 0.85;
    for (const tk of l) {
      if (tk.t === 'sym') drawSymbol(ctx, tk.v, x + tk.x + layout.symD / 2, base - size * 0.3, layout.symD);
      else {
        let ox = x + tk.x;
        for (const s of tk.segs) {
          ctx.font = layout.font(s.italic); ctx.fillStyle = ink;
          ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
          ctx.fillText(s.v, ox, base);
          ox += ctx.measureText(s.v).width;
        }
      }
    }
    cy += lh;
  }
  return cy;
}

function fitName(ctx, name, maxW, start) {
  let s = start;
  do { ctx.font = `700 ${s}px ${TITLE_FONT}`; if (ctx.measureText(name).width <= maxW) break; s -= 1; } while (s > 18);
  return s;
}

// ---------- full card ----------
export async function renderFace(canvas, { face, card, art, faceIndex = 0 }) {
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const th = themeFor(face, card);
  const B = 30; // black border
  ctx.fillStyle = '#0b0b0d'; ctx.fillRect(0, 0, W, H);

  // art area
  const ax = B, ay = B, aw = W - 2 * B, ah = H - 2 * B - 34;
  ctx.save(); rr(ctx, ax, ay, aw, ah, 18); ctx.clip();
  const img = await loadImage(art);
  if (img) cover(ctx, img, ax, ay, aw, ah);
  else {
    const g = ctx.createLinearGradient(0, ay, 0, ay + ah);
    g.addColorStop(0, th.accent); g.addColorStop(1, '#111');
    ctx.fillStyle = g; ctx.fillRect(ax, ay, aw, ah);
    ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.font = `400 34px ${BODY_FONT}`;
    ctx.textAlign = 'center'; ctx.fillText('Art not generated yet', W / 2, H * 0.36);
  }
  ctx.restore();

  const px = B + 14, pw = W - 2 * (B + 14);

  // title bar
  const ty = B + 14, tH = 74;
  ctx.save();
  rr(ctx, px, ty, pw, tH, 16);
  ctx.fillStyle = 'rgba(12,12,16,.72)'; ctx.fill();
  ctx.lineWidth = 4; ctx.strokeStyle = th.accent; ctx.stroke();
  ctx.restore();
  const d = 44;
  const cw = costWidth(face.mana_cost, d);
  drawCost(ctx, face.mana_cost, px + pw - 16, ty + tH / 2, d);
  const nameMax = pw - 36 - cw - (cw ? 14 : 0);
  const ns = fitName(ctx, face.name, nameMax, 40);
  ctx.fillStyle = '#fbf7ec'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.font = `700 ${ns}px ${TITLE_FONT}`;
  ctx.fillText(face.name, px + 20, ty + tH / 2 + 2);

  // stat box value
  let stat = null;
  if (face.power != null && face.toughness != null) stat = `${face.power}/${face.toughness}`;
  else if (face.loyalty != null) stat = `◆ ${face.loyalty}`;
  else if (face.defense != null) stat = `⛨ ${face.defense}`;

  // text panel sizing: grow upward to fit text
  const bottom = H - B - 34 - 14;
  const innerPad = 24;
  const tokens = tokenize(face.oracle_text || '');
  const flavor = face.flavor_text ? tokenize(face.flavor_text) : null;
  const maxPanelH = H * 0.46, minPanelH = H * 0.25;
  const textW = pw - innerPad * 2;
  let size = 36, layout, flayout = null, blockH;
  for (; size >= 17; size -= 1) {
    layout = layoutText(ctx, tokens, textW, size);
    blockH = measureBlock(layout, size);
    flayout = null;
    if (flavor && size >= 25) {
      const fl = layoutText(ctx, flavor.map(t => t.t === 'word' ? { ...t, segs: t.segs.map(s => ({ ...s, italic: true })) } : t), textW, size * 0.92);
      const fh = measureBlock(fl, size * 0.92) + size * 0.7;
      if (blockH + fh + innerPad * 2 + (stat ? 30 : 0) <= maxPanelH) { flayout = fl; blockH += fh; }
    }
    if (blockH + innerPad * 2 + (stat ? 30 : 0) <= maxPanelH) break;
  }
  const panelH = Math.max(minPanelH, blockH + innerPad * 2 + (stat ? 30 : 0));
  const tpY = bottom - panelH;

  // type bar
  const tyH = 60, tyY = tpY - tyH - 10;
  ctx.save(); rr(ctx, px, tyY, pw, tyH, 14);
  ctx.fillStyle = 'rgba(12,12,16,.72)'; ctx.fill();
  ctx.lineWidth = 4; ctx.strokeStyle = th.accent; ctx.stroke(); ctx.restore();
  let ts = 32; ctx.font = `700 ${ts}px ${TITLE_FONT}`;
  while (ctx.measureText(face.type_line).width > pw - 40 && ts > 16) { ts--; ctx.font = `700 ${ts}px ${TITLE_FONT}`; }
  ctx.fillStyle = '#fbf7ec'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(face.type_line, px + 20, tyY + tyH / 2 + 2);

  // text panel
  ctx.save(); rr(ctx, px, tpY, pw, panelH, 16);
  ctx.globalAlpha = 0.9; ctx.fillStyle = th.panel; ctx.fill(); ctx.globalAlpha = 1;
  ctx.lineWidth = 4; ctx.strokeStyle = th.accent; ctx.stroke(); ctx.restore();
  let cy = tpY + innerPad;
  if (!tokens.length && !flayout) cy = tpY + innerPad;
  cy = drawLayout(ctx, layout, px + innerPad, cy, size, th.ink);
  if (flayout) {
    cy += size * 0.25;
    ctx.strokeStyle = th.accent; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px + pw * 0.2, cy); ctx.lineTo(px + pw * 0.8, cy); ctx.stroke();
    cy += size * 0.45;
    drawLayout(ctx, flayout, px + innerPad, cy, size * 0.92, th.ink);
  }

  // P/T or loyalty
  if (stat) {
    ctx.font = `700 40px ${TITLE_FONT}`;
    const sw = Math.max(120, ctx.measureText(stat).width + 44), sh = 62;
    const sx = px + pw - sw + 6, sy = bottom - sh + 22;
    ctx.save(); rr(ctx, sx, sy, sw, sh, 14);
    ctx.fillStyle = '#16161a'; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = th.accent; ctx.stroke(); ctx.restore();
    ctx.fillStyle = '#fbf7ec'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(stat, sx + sw / 2, sy + sh / 2 + 2);
  }

  // footer
  ctx.fillStyle = '#a7a39a'; ctx.font = `400 19px ${BODY_FONT}`; ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText('PLAYTEST PROXY · NOT FOR SALE', B + 8, H - B - 15);
  ctx.textAlign = 'right';
  const side = card?.dfc ? (faceIndex === 0 ? 'Front · ' : 'Back · ') : '';
  ctx.fillText(`${side}Art: Nano Banana (AI) · Text: Scryfall`, W - B - 8 - (stat ? 0 : 0), H - B - 15);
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
