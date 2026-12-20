// Scryfall lookups: the single source of truth for every word printed on a card.
// Rules followed: ~100 ms between requests, results cached 24 h, no paywall.
const API = 'https://api.scryfall.com';
const CACHE_KEY = 'scryfall-cache-v3';
const DAY = 24 * 60 * 60 * 1000;
const DFC_LAYOUTS = new Set(['transform', 'modal_dfc', 'double_faced_token', 'reversible_card', 'battle', 'art_series']);

let last = 0;
async function throttle() {
  const wait = Math.max(0, last + 110 - Date.now());
  if (wait) await new Promise(r => setTimeout(r, wait));
  last = Date.now();
}

function loadCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { return {}; }
}
function saveCache(c) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch { /* storage full: skip cache */ }
}

async function sf(path, opts = {}) {
  await throttle();
  const res = await fetch(API + path, {
    ...opts,
    headers: { Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (res.status === 429) { await new Promise(r => setTimeout(r, 1000)); return sf(path, opts); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 404) throw new Error(json.details || `Scryfall error ${res.status}`);
  return { status: res.status, json };
}

// Reduce a Scryfall card object to the fields we print.
export function toCardData(c) {
  const isDfc = DFC_LAYOUTS.has(c.layout) && Array.isArray(c.card_faces) && c.card_faces.length > 1;
  const face = f => ({
    name: f.name,
    mana_cost: f.mana_cost || '',
    type_line: f.type_line || '',
    oracle_text: f.oracle_text || '',
    flavor_text: f.flavor_text || '',
    power: f.power ?? null,
    toughness: f.toughness ?? null,
    loyalty: f.loyalty ?? null,
    defense: f.defense ?? null,
    colors: f.colors || c.colors || c.color_identity || [],
  });
  let faces;
  if (isDfc) faces = c.card_faces.map(face);
  else if (Array.isArray(c.card_faces) && c.card_faces.length > 1) {
    // split / adventure / flip: one physical face carrying both halves
    faces = [{
      ...face(c),
      name: c.name,
      mana_cost: c.card_faces.map(f => f.mana_cost).filter(Boolean).join(' // '),
      type_line: c.card_faces.map(f => f.type_line).join(' // '),
      oracle_text: c.card_faces.map(f => `${f.name} ${f.mana_cost || ''}\n${f.oracle_text || ''}`).join('\n—\n'),
      power: c.card_faces[0].power ?? c.power ?? null,
      toughness: c.card_faces[0].toughness ?? c.toughness ?? null,
      colors: c.colors || c.color_identity || [],
    }];
  } else faces = [face(c)];
  return {
    id: c.id,
    oracle_id: c.oracle_id,
    name: c.name,
    layout: c.layout,
    dfc: isDfc,
    color_identity: c.color_identity || [],
    set: c.set, collector_number: c.collector_number,
    scryfall_uri: c.scryfall_uri,
    commander: c.legalities?.commander || null,   // legal | banned | not_legal
    legalities: c.legalities || {},
    cmc: c.cmc ?? 0,
    produced_mana: c.produced_mana || [],
    keywords: c.keywords || [],
    prices: { usd: c.prices?.usd ?? null, usd_foil: c.prices?.usd_foil ?? null },
    game_changer: !!c.game_changer,
    edhrec_rank: c.edhrec_rank ?? null,
    faces,
    verifiedAt: Date.now(),
  };
}

// entries: [{name,set,collector,qty}] -> { found: Map(name->card), notFound: [entry] }
export async function lookupDeck(entries, onProgress = () => {}) {
  const cache = loadCache();
  const found = new Map();
  const pending = [];
  for (const e of entries) {
    const hit = cache[e.name.toLowerCase()];
    if (hit && Date.now() - hit.verifiedAt < DAY) found.set(e.name.toLowerCase(), hit);
    else pending.push(e);
  }
  const notFound = [];
  for (let i = 0; i < pending.length; i += 75) {
    const batch = pending.slice(i, i + 75);
    onProgress(`Checking cards ${i + 1}–${i + batch.length} of ${pending.length} on Scryfall…`);
    const identifiers = batch.map(e => (e.set && e.collector)
      ? { set: e.set, collector_number: e.collector }
      : { name: e.name.split(' // ')[0] });
    const { json } = await sf('/cards/collection', { method: 'POST', body: JSON.stringify({ identifiers }) });
    const data = (json.data || []).map(toCardData);
    // match returned cards back to entries
    for (const e of batch) {
      const front = e.name.split(' // ')[0].toLowerCase();
      const card = data.find(c =>
        (e.set && e.collector && c.set === e.set && c.collector_number === e.collector) ||
        c.name.toLowerCase() === e.name.toLowerCase() ||
        c.name.toLowerCase().split(' // ')[0] === front);
      if (card) { found.set(e.name.toLowerCase(), card); cache[e.name.toLowerCase()] = card; }
      else notFound.push(e);
    }
  }
  // second chance: fuzzy name search for anything unmatched
  const stillMissing = [];
  for (const e of notFound) {
    onProgress(`Fuzzy-matching “${e.name}”…`);
    const { status, json } = await sf('/cards/named?fuzzy=' + encodeURIComponent(e.name));
    if (status === 200) {
      const card = toCardData(json);
      card.correctedFrom = e.name;
      found.set(e.name.toLowerCase(), card);
      cache[e.name.toLowerCase()] = card;
    } else stillMissing.push(e);
  }
  saveCache(cache);
  return { found, notFound: stillMissing };
}

export async function autocomplete(q) {
  if (q.length < 2) return [];
  const { json } = await sf('/cards/autocomplete?q=' + encodeURIComponent(q));
  return json.data || [];
}

// Best-effort name lookup used when converting card images. Returns card data or null.
const fuzzyMemo = new Map();
export async function fuzzyCard(q) {
  const key = q.trim().toLowerCase();
  if (key.length < 3) return null;
  if (fuzzyMemo.has(key)) return fuzzyMemo.get(key);
  const cache = loadCache();
  if (cache[key] && Date.now() - cache[key].verifiedAt < DAY) { fuzzyMemo.set(key, cache[key]); return cache[key]; }
  const { status, json } = await sf('/cards/named?fuzzy=' + encodeURIComponent(q));
  const card = status === 200 ? toCardData(json) : null;
  fuzzyMemo.set(key, card);
  if (card) { cache[card.name.toLowerCase()] = card; saveCache(cache); }
  return card;
}

export async function exactCard(name) {
  const { status, json } = await sf('/cards/named?exact=' + encodeURIComponent(name));
  return status === 200 ? toCardData(json) : null;
}

// Official rulings for a card (Scryfall gathers Wizards' Gatherer rulings).
const rulingsCache = new Map();
export async function cardRulings(card) {
  if (!card?.id || String(card.id).startsWith('mk-')) return [];
  if (rulingsCache.has(card.id)) return rulingsCache.get(card.id);
  try {
    const r = await fetch(`${API}/cards/${card.id}/rulings`);
    const j = r.ok ? await r.json() : { data: [] };
    const list = (j.data || []).map(x => ({ date: x.published_at, text: x.comment }));
    rulingsCache.set(card.id, list); return list;
  } catch { return []; }
}
