// Find existing art for a card: every unique printing on Scryfall, and community card
// images on an MPC Autofill server. Images come back as data URLs ready to use.
import { getJson, postJson, getBlob, blobToDataURL } from './net.js';
import { Capacitor } from '@capacitor/core';

const native = () => Capacitor.isNativePlatform();

// ctx: { serverBase, serverOk, serverMpc, token, mpcServer (address the app calls directly) }
function viaServer(ctx) { return !native() && ctx.serverOk && ctx.serverMpc; }

// ---------- Scryfall ----------
export async function scryfallArts(card, faceIndex = 0) {
  const q = `!"${card.name.split(' // ')[0]}" include:extras`;
  const url = `https://api.scryfall.com/cards/search?unique=art&order=released&dir=desc&q=${encodeURIComponent(q)}`;
  const out = [];
  let next = url;
  for (let page = 0; next && page < 3; page++) {
    const j = await getJson(next);
    for (const c of j.data || []) {
      const f = c.card_faces?.[faceIndex]?.image_uris ? c.card_faces[faceIndex] : c;
      const iu = f.image_uris || c.image_uris;
      if (!iu) continue;
      out.push({ source: 'scryfall', id: c.id, label: `${c.set_name} · ${f.artist || c.artist || ''}`.trim(), artist: f.artist || c.artist || '',
        thumb: iu.small || iu.normal, preview: iu.normal, full: iu.png || iu.large, art: iu.art_crop, bleed: false });
    }
    next = j.has_more ? j.next_page : null;
  }
  return out;
}

// ---------- MPC Autofill ----------
function mpcUrl(ctx, ep) {
  if (viaServer(ctx)) return `${ctx.serverBase.replace(/\/$/, '')}/api/mpc/${ep}`;
  if (!ctx.mpcServer) throw new Error('Add your MPC Autofill server address in ⚙ Settings (or set MPC_SERVER on the Docker server).');
  return `${ctx.mpcServer.replace(/\/+$/, '')}/2/${ep}/`;
}
const hdr = ctx => (ctx.token ? { 'X-Studio-Token': ctx.token } : {});
let sourcesCache = null;
async function mpcSources(ctx) {
  if (sourcesCache) return sourcesCache;
  const j = await getJson(mpcUrl(ctx, 'sources'), { headers: hdr(ctx) });
  const list = Array.isArray(j.results) ? j.results : Object.values(j.results || {});
  sourcesCache = list.map(s => [s.pk, true]);
  return sourcesCache;
}
const searchable = n => n.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
export async function mpcArts(card, faceIndex = 0, ctx = {}) {
  const name = card.faces?.[faceIndex]?.name || card.name;
  const query = searchable(name);
  const searchSettings = {
    searchTypeSettings: { fuzzySearch: false, filterCardbacks: false },
    sourceSettings: { sources: await mpcSources(ctx) },
    filterSettings: { minimumDPI: 0, maximumDPI: 1500, maximumSize: 30, languages: [], includesTags: [], excludesTags: [] },
  };
  const r = await postJson(mpcUrl(ctx, 'editorSearch'), { queries: [{ query, cardType: 'CARD' }], searchSettings }, { headers: hdr(ctx) });
  const per = r.results?.[query] || Object.values(r.results || {})[0] || {};
  const ids = (per.CARD || per.card || []).slice(0, 60);
  if (!ids.length) return [];
  const cards = await postJson(mpcUrl(ctx, 'cards'), { cardIdentifiers: ids }, { headers: hdr(ctx) });
  const map = cards.results || {};
  return ids.map(id => map[id]).filter(Boolean).map(c => ({
    source: 'mpc', id: c.identifier, label: `${c.sourceName || c.source} · ${c.dpi} DPI`, artist: c.sourceName || c.source || '',
    thumb: c.smallThumbnailUrl, preview: c.mediumThumbnailUrl || c.smallThumbnailUrl,
    full: c.sourceType === 'Google Drive' || !c.sourceType ? `https://drive.google.com/thumbnail?sz=w1800-h1800&id=${encodeURIComponent(c.identifier)}` : (c.mediumThumbnailUrl || c.smallThumbnailUrl),
    art: null, bleed: true,
  }));
}

// ---------- images ----------
export async function imageData(url, ctx = {}) {
  if (url.startsWith('data:')) return url;
  if (native()) return blobToDataURL(await getBlob(url));
  try {
    const r = await fetch(url, { mode: 'cors' });
    if (r.ok) return blobToDataURL(await r.blob());
  } catch { /* fall through to the server */ }
  if (ctx.serverOk) {
    const r = await fetch(`${ctx.serverBase.replace(/\/$/, '')}/api/img?u=${encodeURIComponent(url)}`, { headers: hdr(ctx) });
    if (r.ok) return blobToDataURL(await r.blob());
  }
  throw new Error('This image can’t be downloaded in the web version without the Docker server. The Android app can.');
}

// Cut a full card image to the 63×88 card (dropping MPC-style bleed when present).
export async function toCardImage(url, W, H) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not open the image')); i.src = url; });
  const ar = img.width / img.height;
  let sx = 0, sy = 0, sw = img.width, sh = img.height;
  // with ⅛" bleed a card is 69.35 × 94.35 mm (ratio ≈ 0.735); without it, 63 × 88 (≈ 0.716)
  if (ar > 0.726) { sx = img.width * (3.175 / 69.35); sy = img.height * (3.175 / 94.35); sw = img.width - sx * 2; sh = img.height - sy * 2; }
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
  x.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
  return c.toDataURL('image/png');
}
