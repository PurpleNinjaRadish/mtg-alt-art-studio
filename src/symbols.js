// Mana symbols drawn the way printed cards show them: a coloured disc with a
// small drop shadow and the symbol glyph on top. Glyphs come from the open-source
// Mana project (src/symbols/LICENSE.txt), bundled so the APK works offline.
import * as store from './store.js';
import { getJson, getText } from './net.js';
const files = import.meta.glob('./symbols/*.svg', { eager: true, query: '?url', import: 'default' });

export const DISC = {
  W: '#f0f2c0', U: '#b5cde3', B: '#aca29a', R: '#db8664', G: '#93b483', N: '#beb9b2',
};

export const symbolOpts = { shadow: true, source: 'scryfall' };
const glyphs = new Map();
let ready;
// Scryfall's own symbol images (https://api.scryfall.com/symbology), downloaded once and
// kept on the device. If they can't be fetched, the bundled Mana glyphs are used instead.
const scry = new Map();
let scryReady;
export function loadScryfallSymbols() {
  if (scryReady) return scryReady;
  scryReady = (async () => {
    let svgs = (await store.get('scry-svgs-v1').catch(() => null)) || {};
    if (Object.keys(svgs).length < 60) {
      const list = (await getJson('https://api.scryfall.com/symbology')).data.filter(s => s.svg_uri);
      const todo = list.filter(s => !svgs[s.symbol]);
      for (let i = 0; i < todo.length; i += 10) {
        await Promise.all(todo.slice(i, i + 10).map(async s => { try { svgs[s.symbol] = await getText(s.svg_uri); } catch { /* skip */ } }));
      }
      if (Object.keys(svgs).length) await store.set('scry-svgs-v1', svgs).catch(() => {});
    }
    await Promise.all(Object.entries(svgs).map(([sym, text]) => new Promise(res => {
      const img = new Image();
      img.onload = () => { scry.set(sym.toUpperCase(), img); res(); };
      img.onerror = () => res();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
    })));
    return scry.size;
  })().catch(e => { console.warn('Scryfall symbols unavailable, using built-in ones', e); scryReady = null; return 0; });
  return scryReady;
}
export const scryfallSymbolCount = () => scry.size;

export function loadSymbols() {
  if (symbolOpts.source === 'scryfall') {
    const s = loadScryfallSymbols();
    // first download can take a few seconds; don't hold up drawing for ever
    return Promise.all([loadMana(), Promise.race([s, new Promise(r => setTimeout(r, 12000))])]);
  }
  return loadMana();
}
function loadMana() {
  if (!ready) ready = Promise.all(Object.entries(files).map(([path, url]) => new Promise(res => {
    const name = path.split('/').pop().replace('.svg', '');
    const img = new Image();
    img.onload = () => { glyphs.set(name, img); res(); };
    img.onerror = () => res();
    img.src = url;
  })));
  return ready;
}

// Scryfall symbol code (inside the braces) -> glyph file name
function glyphFor(part) {
  const p = part.toUpperCase();
  if (/^\d+$/.test(p) && +p <= 20) return p;
  return ({
    W: 'w', U: 'u', B: 'b', R: 'r', G: 'g', C: 'c', X: 'x', Y: 'y', Z: 'z', S: 's', E: 'e', P: 'p',
    T: 'tap', Q: 'untap', '½': 'half', '∞': 'infinity', H: 'p',
  })[p] || null;
}
const discFor = part => DISC[part.toUpperCase()] || DISC.N;

function glyph(ctx, name, cx, cy, size) {
  const img = glyphs.get(name);
  if (!img) return false;
  ctx.drawImage(img, cx - size / 2, cy - size / 2, size, size);
  return true;
}

function textGlyph(ctx, text, cx, cy, size, color = '#111') {
  ctx.fillStyle = color;
  ctx.font = `700 ${size}px "EB Garamond"`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy + size * 0.05);
}

function disc(ctx, cx, cy, r, fill) {
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill();
}

// Returns false if glyphs are not loaded yet (caller can fall back).
export function drawManaSymbol(ctx, code, cx, cy, d) {
  const sc = symbolOpts.source === 'scryfall' && scry.get('{' + code.toUpperCase() + '}');
  if (sc) {
    ctx.save();
    if (symbolOpts.shadow) { ctx.beginPath(); ctx.arc(cx - d * 0.055, cy + d * 0.06, d / 2, 0, Math.PI * 2); ctx.fillStyle = 'rgba(0,0,0,.85)'; ctx.fill(); }
    ctx.drawImage(sc, cx - d / 2, cy - d / 2, d, d);
    ctx.restore();
    return true;
  }
  if (!glyphs.size) return false;
  const r = d / 2;
  const parts = code.toUpperCase().split('/');
  ctx.save();
  // printed-card style shadow: a dark disc nudged down-left
  if (symbolOpts.shadow) disc(ctx, cx - d * 0.055, cy + d * 0.06, r, 'rgba(0,0,0,.85)');

  const phyrexian = parts[parts.length - 1] === 'P';
  const colours = phyrexian ? parts.slice(0, -1) : parts;

  if (colours.length === 2) {
    // hybrid: diagonal split, first half top-left
    const [a, b2] = colours;
    disc(ctx, cx, cy, r, discFor(b2));
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, Math.PI * 0.75, Math.PI * 1.75); ctx.closePath();
    ctx.fillStyle = discFor(a); ctx.fill(); ctx.restore();
    const gs = d * 0.46;
    const ga = phyrexian ? 'p' : glyphFor(a), gb = phyrexian ? 'p' : glyphFor(b2);
    if (!glyph(ctx, ga, cx - r * 0.33, cy - r * 0.33, gs)) textGlyph(ctx, a, cx - r * 0.33, cy - r * 0.33, gs);
    if (!glyph(ctx, gb, cx + r * 0.35, cy + r * 0.35, gs)) textGlyph(ctx, b2, cx + r * 0.35, cy + r * 0.35, gs);
  } else {
    const p = colours[0] || 'P';
    const name = p === 'Q' ? 'untap' : glyphFor(phyrexian ? 'P' : p);
    disc(ctx, cx, cy, r, p === 'Q' ? '#111' : discFor(p));
    const size = d * 0.74;
    if (!name || !glyph(ctx, name, cx, cy + d * 0.01, size)) {
      // numbers above 20 or symbols without a glyph
      textGlyph(ctx, p, cx, cy, p.length > 2 ? d * 0.42 : p.length > 1 ? d * 0.52 : d * 0.62, p === 'Q' ? '#fff' : '#111');
    }
  }
  ctx.restore();
  return true;
}
