// Combos from Commander Spellbook (commanderspellbook.com): combos already in the deck,
// and combos that are one card away. Android: native HTTP. Docker server: /api/spellbook.
import { postJson } from './net.js';

export const SPELLBOOK = 'https://backend.commanderspellbook.com';

function simplify(v, have) {
  const cards = (v.uses || []).map(u => u.card?.name).filter(Boolean);
  return {
    id: v.id,
    cards,
    missing: cards.filter(n => !have.has(n.toLowerCase())),
    requires: (v.requires || []).map(r => r.template?.name || r.name).filter(Boolean),
    produces: (v.produces || []).map(p => p.feature?.name || p.name).filter(Boolean),
    prereq: [v.easyPrerequisites, v.notablePrerequisites].filter(Boolean).join(' '),
    steps: v.description || '',
    identity: v.identity || '',
    bracketTag: v.bracketTag || '',
    popularity: v.popularity ?? 0,
    url: `https://commanderspellbook.com/combo/${encodeURIComponent(v.id)}/`,
  };
}

export async function findCombos(deckParts, { native, serverOk, serverBase, token } = {}) {
  const body = {
    commanders: deckParts.commanders.map(d => ({ card: d.card.name, quantity: 1 })),
    main: deckParts.main.map(d => ({ card: d.card.name, quantity: d.entry.qty })),
  };
  let data;
  if (native) data = await postJson(`${SPELLBOOK}/find-my-combos`, body);
  else if (serverOk) {
    const r = await fetch(`${(serverBase || '').replace(/\/$/, '')}/api/spellbook/find-my-combos`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'x-studio-token': token } : {}) }, body: JSON.stringify(body) });
    if (!r.ok) { let m = `${r.status}`; try { m = (await r.json()).error?.message || m; } catch { /* not json */ } throw new Error(m); }
    data = await r.json();
  } else {
    try { const r = await fetch(`${SPELLBOOK}/find-my-combos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(r.status); data = await r.json(); }
    catch { throw new Error('The web version can’t reach Commander Spellbook directly. Use the Android app, or connect your Docker server in Settings.'); }
  }
  const res = data?.results || data || {};
  const have = new Set([...deckParts.commanders, ...deckParts.main].map(d => d.card.name.toLowerCase()));
  const map = list => (list || []).map(v => simplify(v, have));
  const included = map(res.included);
  const almost = map(res.almostIncluded).filter(v => v.missing.length === 1).sort((x, y) => y.popularity - x.popularity);
  const almostColors = map(res.almostIncludedByAddingColors).filter(v => v.missing.length === 1).sort((x, y) => y.popularity - x.popularity);
  return { included, almost, almostColors, at: Date.now() };
}
