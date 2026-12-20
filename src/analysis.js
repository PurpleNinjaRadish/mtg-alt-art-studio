// Deck analysis: everything here runs on the card data already loaded from Scryfall,
// so it is instant and free. Combos (Commander Spellbook) and the AI review live elsewhere.

// ---------- formats ----------
export const FORMATS = {
  commander: { label: 'Commander', size: 100, exact: true, copies: 1, legal: 'commander', commander: true },
  brawl: { label: 'Brawl (60)', size: 60, exact: true, copies: 1, legal: 'standardbrawl', commander: true },
  historicbrawl: { label: 'Historic Brawl (100)', size: 100, exact: true, copies: 1, legal: 'brawl', commander: true },
  oathbreaker: { label: 'Oathbreaker', size: 60, exact: true, copies: 1, legal: 'oathbreaker', commander: true },
  standard: { label: 'Standard', size: 60, copies: 4, legal: 'standard' },
  pioneer: { label: 'Pioneer', size: 60, copies: 4, legal: 'pioneer' },
  modern: { label: 'Modern', size: 60, copies: 4, legal: 'modern' },
  legacy: { label: 'Legacy', size: 60, copies: 4, legal: 'legacy' },
  vintage: { label: 'Vintage', size: 60, copies: 4, legal: 'vintage' },
  pauper: { label: 'Pauper', size: 60, copies: 4, legal: 'pauper' },
  casual: { label: 'Casual 60-card', size: 60, copies: 4, legal: null },
};

// The deck's main cards (no sideboard), with the commander(s) split out.
export function partsOf(deck) {
  const real = deck.filter(d => !d.custom && d.card?.faces);
  const commanders = real.filter(d => d.entry.section === 'commander');
  const main = real.filter(d => d.entry.section !== 'side' && d.entry.section !== 'commander');
  return { commanders, main, all: [...commanders, ...main] };
}

export function guessFormat(deck) {
  const { commanders, all } = partsOf(deck);
  const n = all.reduce((t, d) => t + d.entry.qty, 0);
  if (commanders.length || n >= 95) return 'commander';
  const leg = f => all.every(d => ['legal', 'restricted'].includes(d.card.legalities?.[f]));
  for (const f of ['standard', 'pioneer', 'modern', 'pauper', 'legacy', 'vintage']) if (all.length && leg(f)) return f;
  return 'casual';
}

// ---------- reading cards ----------
const front = c => c.faces[0];
const typeOf = c => c.faces.map(f => f.type_line).join(' // ');
const textOf = c => c.faces.map(f => f.oracle_text || '').join('\n');
export const isLand = c => /\bLand\b/.test(front(c).type_line);
const mv = c => c.cmc ?? 0;

const PRIMARY_TYPES = ['Creature', 'Planeswalker', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Battle', 'Land'];
export function mainType(c) {
  const t = front(c).type_line;
  for (const k of PRIMARY_TYPES) if (new RegExp(`\\b${k}\\b`).test(t)) return k;
  return 'Other';
}

// What job a card does. Read from its rules text; you can override any card in the app.
const ROLE_RULES = {
  ramp: [/\{T\}(?:, [^:]*)?: Add \{/, /Add (?:one|two|three) mana/i, /search your library for (?:up to (?:one|two|three) )?(?:a |an )?(?:basic )?(?:land|Forest|Plains|Island|Swamp|Mountain)[^.]*(?:onto the battlefield|put (?:it|them) onto)/i,
    /put (?:a|up to one|two) land cards? from your hand onto the battlefield/i, /you may play an additional land/i, /Treasure token/i],
  draw: [/draws? (?:a|two|three|four|X|that many|\w+) cards?/i, /draw cards equal/i, /look at the top [^.]*put [^.]*into your hand/i, /exile the top [\s\S]{0,120}?you may (?:play|cast)/i, /investigate/i],
  removal: [/destroy target (?:creature|artifact|enchantment|planeswalker|permanent|nonland|nonartifact|noncreature|attacking|tapped)/i, /exile target (?:creature|artifact|enchantment|planeswalker|permanent|nonland|nontoken|card from a graveyard)?/i,
    /deals? (?:\d+|X|that much) damage to (?:any target|target creature|target planeswalker|(?:target |each )?creature)/i, /target creature gets -\d+\/-\d+|target creature gets -X\/-X/i, /return target (?:creature|nonland permanent|permanent)[^.]*to its owner's hand/i, /fights? (?:target|another target|up to one target)/i, /target player sacrifices/i, /each opponent sacrifices/i],
  counter: [/counter target/i],
  wipe: [/destroy all (?:creatures|nonland permanents|permanents|artifacts|enchantments|other creatures)/i, /exile all (?:creatures|nonland|other|permanents)/i, /all creatures get -\d+\/-\d+|all creatures get -X\/-X|each creature gets -/i, /deals? (?:\d+|X) damage to each creature/i, /return all (?:creatures|nonland permanents) to their owners' hands/i],
  protection: [/hexproof|indestructible|protection from/i, /phase out/i, /can't be countered/i, /ward \{/i],
  tutor: [/search your library for (?:a|an|up to one|two)? ?(?!basic|land|Forest|Plains|Island|Swamp|Mountain)[^.]*card/i],
  recursion: [/return (?:target|up to one target|a|another target)? ?(?:\w+ )?(?:creature |permanent |artifact |enchantment |instant or sorcery |nonland )?card[^.]*from (?:your|a) graveyard to (?:your hand|the battlefield)/i, /from your graveyard to the battlefield/i],
};
export const ROLE_LABEL = { ramp: 'Ramp', draw: 'Card draw', removal: 'Removal', counter: 'Counterspells', wipe: 'Board wipes', protection: 'Protection', tutor: 'Tutors', recursion: 'Recursion' };

export function rolesOf(c) {
  if (isLand(c) && !/\bCreature\b/.test(front(c).type_line)) {
    // lands only count as ramp when they make extra mana or fetch more lands
    const t = textOf(c);
    return /Add \{[^}]+\}\{[^}]+\}|Add (?:two|three)|search your library for (?:a |up to two )?basic land[^.]*onto the battlefield[^.]*\. [^.]*another/i.test(t) ? ['ramp'] : [];
  }
  const t = textOf(c).replace(/\([^)]*\)/g, '');
  const out = [];
  for (const [role, res] of Object.entries(ROLE_RULES)) if (res.some(r => r.test(t))) out.push(role);
  // a wipe is also removal; a "tutor" that only finds lands is ramp, not a tutor
  if (out.includes('wipe') && !out.includes('removal')) out.push('removal');
  if (out.includes('protection') && /\bCreature\b/.test(front(c).type_line) && !/(?:creatures you control|target (?:creature|permanent) you control|other creatures) (?:gain|have|get)/i.test(t)) out.splice(out.indexOf('protection'), 1);
  return out;
}

// ---------- colors ----------
const COLORS = ['W', 'U', 'B', 'R', 'G'];
export const COLOR_NAME = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' };
function pipsOf(c) {
  const p = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const f of c.faces) for (const m of (f.mana_cost || '').matchAll(/\{([^}]+)\}/g)) for (const k of COLORS) if (m[1].includes(k)) p[k]++;
  return p;
}
function sourcesOf(c) {
  const out = new Set(c.produced_mana || []);
  if (!out.size) {
    const t = textOf(c);
    if (/Add (?:one mana of )?any (?:one )?color|any type of mana/i.test(t)) COLORS.forEach(k => out.add(k));
    for (const m of t.matchAll(/Add ((?:\{[WUBRGC]\})+)/g)) for (const k of COLORS) if (m[1].includes(k)) out.add(k);
    const sub = front(c).type_line;
    if (/Plains/.test(sub)) out.add('W'); if (/Island/.test(sub)) out.add('U'); if (/Swamp/.test(sub)) out.add('B'); if (/Mountain/.test(sub)) out.add('R'); if (/Forest/.test(sub)) out.add('G');
    if (/search your library for a (?:basic )?land card|any basic land/i.test(t) && isLand(c)) COLORS.forEach(k => out.add(k));
  }
  return [...out].filter(k => COLORS.includes(k));
}

// ---------- stats ----------
export function analyze(deck, fmtKey, overrides = {}) {
  const fmt = FORMATS[fmtKey] || FORMATS.casual;
  const { commanders, main, all } = partsOf(deck);
  const libraryCards = fmt.commander ? main : all;
  const n = libraryCards.reduce((t, d) => t + d.entry.qty, 0);
  const total = all.reduce((t, d) => t + d.entry.qty, 0);
  const rows = all.map(d => {
    const c = d.card;
    const roles = overrides[c.name] || rolesOf(c);
    return { d, c, name: c.name, qty: d.entry.qty, cmd: d.entry.section === 'commander', land: isLand(c), type: mainType(c), mv: mv(c), roles, pips: pipsOf(c), sources: sourcesOf(c) };
  });
  const lib = rows.filter(r => !r.cmd || !fmt.commander);
  const sum = f => lib.reduce((t, r) => t + (f(r) ? r.qty : 0), 0);
  const curve = Array(8).fill(0);    // 0..6, 7+
  let mvSum = 0, spells = 0;
  for (const r of lib) if (!r.land) { curve[Math.min(7, Math.floor(r.mv))] += r.qty; mvSum += r.mv * r.qty; spells += r.qty; }
  const types = {};
  for (const r of lib) types[r.type] = (types[r.type] || 0) + r.qty;
  const roles = {}; const roleCards = {};
  for (const k of Object.keys(ROLE_LABEL)) { roles[k] = 0; roleCards[k] = []; }
  for (const r of lib) for (const k of r.roles) { roles[k] += r.qty; roleCards[k].push(r.name); }
  const pips = { W: 0, U: 0, B: 0, R: 0, G: 0 }, sources = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const r of rows) { for (const k of COLORS) pips[k] += r.pips[k] * r.qty; if (r.land || r.roles.includes('ramp')) for (const k of r.sources) sources[k] += r.qty; }
  const lands = sum(r => r.land);
  return { fmtKey, fmt, rows, lib, commanders: commanders.map(d => d.card.name), n, total, lands, spells, avgMv: spells ? mvSum / spells : 0,
    curve, types, roles, roleCards, pips, sources, creatures: sum(r => /\bCreature\b/.test(typeOf(r.c)) && !r.land), instants: sum(r => /\b(Instant|Sorcery)\b/.test(typeOf(r.c))) };
}

// ---------- legality ----------
export function legality(a) {
  const { fmt, rows } = a; const issues = [];
  const total = a.total;
  if (fmt.exact && total !== fmt.size) issues.push(`${total} cards; ${fmt.label} decks are exactly ${fmt.size}.`);
  if (!fmt.exact && total < fmt.size) issues.push(`${total} cards; ${fmt.label} needs at least ${fmt.size}.`);
  const unlimited = r => /\bBasic\b/.test(front(r.c).type_line) || /any number of cards named|deck can have up to/i.test(textOf(r.c));
  const over = rows.filter(r => !unlimited(r) && r.qty > fmt.copies).map(r => `${r.qty}× ${r.name}`);
  if (over.length) issues.push(`${fmt.copies === 1 ? 'Singleton: only 1 copy allowed' : `Max ${fmt.copies} copies`}: ${over.join(', ')}.`);
  if (fmt.legal) {
    const bad = st => rows.filter(r => r.c.legalities && r.c.legalities[fmt.legal] === st).map(r => r.name);
    const banned = bad('banned'); const nl = bad('not_legal');
    const restricted = rows.filter(r => r.c.legalities?.[fmt.legal] === 'restricted' && r.qty > 1).map(r => r.name);
    if (banned.length) issues.push(`Banned: ${banned.join(', ')}.`);
    if (nl.length) issues.push(`Not legal in ${fmt.label}: ${nl.join(', ')}.`);
    if (restricted.length) issues.push(`Restricted (1 copy max): ${restricted.join(', ')}.`);
    if (rows.some(r => !r.c.legalities || !Object.keys(r.c.legalities).length)) issues.push('Some cards have no legality data yet. Tap “Refresh card data”.');
  }
  if (fmt.commander) {
    const cmd = rows.filter(r => r.cmd);
    if (!cmd.length) issues.push('No commander marked. Put it under a “Commander” heading in the deck list.');
    else {
      const ci = new Set(cmd.flatMap(r => r.c.color_identity || []));
      const off = rows.filter(r => !r.cmd && (r.c.color_identity || []).some(k => !ci.has(k))).map(r => r.name);
      if (off.length) issues.push(`Outside the commander’s colors: ${off.join(', ')}.`);
    }
  }
  return issues;
}

// ---------- health check: what the deck has against typical targets ----------
export function targets(a) {
  const { fmt, avgMv } = a;
  if (fmt.commander && fmt.size === 100) return {
    lands: [35, 38], ramp: [10, 14], draw: [10, 15], removal: [8, 12], wipe: [2, 4], protection: [2, 6], counter: [0, 99], tutor: [0, 99], recursion: [0, 99],
  };
  // 60-card decks: lands follow the curve; roles scale down
  const [lo, hi] = avgMv <= 1.8 ? [17, 20] : avgMv <= 2.1 ? [19, 21] : avgMv <= 2.5 ? [21, 23] : avgMv <= 3 ? [23, 25] : [24, 27];
  return { lands: [lo, hi], ramp: [0, 99], draw: [2, 99], removal: [4, 99], wipe: [0, 6], protection: [0, 99], counter: [0, 99], tutor: [0, 99], recursion: [0, 99] };
}
export function health(a, custom = {}) {
  const t = { ...targets(a), ...custom };
  const row = (key, label, have, why) => {
    const [lo, hi] = t[key];
    const status = have < lo ? (have < lo * 0.7 ? 'bad' : 'warn') : have > hi ? 'warn' : 'ok';
    return { key, label, have, lo, hi, status, why, need: have < lo ? lo - have : 0, extra: have > hi ? have - hi : 0 };
  };
  const out = [row('lands', 'Lands', a.lands, 'so you can cast your spells on curve')];
  const want = a.fmt.commander ? ['ramp', 'draw', 'removal', 'wipe', 'protection'] : ['draw', 'removal', 'wipe'];
  for (const k of want) out.push(row(k, ROLE_LABEL[k], a.roles[k], {
    ramp: 'to get ahead on mana', draw: 'so you don’t run out of gas', removal: 'to answer threats', wipe: 'to reset a losing board', protection: 'to keep your key pieces alive',
  }[k]));
  // curve: too many expensive spells
  const top = a.curve.slice(5).reduce((x, y) => x + y, 0);
  const share = a.spells ? top / a.spells : 0;
  out.push({ key: 'curve', label: 'Spells costing 5+', have: top, lo: 0, hi: Math.round(a.spells * (a.fmt.commander ? 0.22 : 0.12)), status: share > (a.fmt.commander ? 0.3 : 0.18) ? 'bad' : share > (a.fmt.commander ? 0.22 : 0.12) ? 'warn' : 'ok', why: 'a top-heavy deck stumbles early', need: 0, extra: 0 });
  // colors: share of symbols vs share of sources
  for (const k of COLORS) {
    const p = a.pips[k]; if (!p) continue;
    const pipShare = p / Object.values(a.pips).reduce((x, y) => x + y, 0);
    const s = a.sources[k];
    const wantSrc = Math.round((a.fmt.commander ? 12 : 8) + pipShare * (a.fmt.commander ? 16 : 8));
    out.push({ key: 'color-' + k, label: `${COLOR_NAME[k]} sources`, have: s, lo: wantSrc, hi: 999, status: s < wantSrc * 0.75 ? 'bad' : s < wantSrc ? 'warn' : 'ok', why: `${Math.round(pipShare * 100)}% of your mana symbols are ${COLOR_NAME[k].toLowerCase()}`, need: Math.max(0, wantSrc - s), extra: 0 });
  }
  return out;
}

// ---------- odds ----------
function logC(n, k) { if (k < 0 || k > n) return -Infinity; let s = 0; for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i); return s; }
// chance of at least k hits when you see `drawn` cards from a library of N with K hits
export function atLeast(N, K, drawn, k = 1) {
  drawn = Math.min(drawn, N); let p = 0;
  for (let i = k; i <= Math.min(K, drawn); i++) p += Math.exp(logC(K, i) + logC(N - K, drawn - i) - logC(N, drawn));
  return Math.max(0, Math.min(1, p));
}
export const seenBy = (turn, onPlay) => 7 + (turn - 1) + (onPlay ? 0 : 1);
export function oddsCategories(a) {
  const c = (label, f) => ({ label, count: a.lib.reduce((t, r) => t + (f(r) ? r.qty : 0), 0) });
  const cats = {
    land: c('Land', r => r.land), creature: c('Creature', r => /\bCreature\b/.test(typeOf(r.c)) && !r.land), instsorc: c('Instant or sorcery', r => /\b(Instant|Sorcery)\b/.test(typeOf(r.c))),
    artifact: c('Artifact', r => /\bArtifact\b/.test(typeOf(r.c)) && !r.land), enchantment: c('Enchantment', r => /\bEnchantment\b/.test(typeOf(r.c))), planeswalker: c('Planeswalker', r => /\bPlaneswalker\b/.test(typeOf(r.c))),
    cheap: c('Spell costing 2 or less', r => !r.land && r.mv <= 2),
  };
  for (const [k, l] of Object.entries(ROLE_LABEL)) cats['role-' + k] = c(l, r => r.roles.includes(k));
  return cats;
}
// chance the opening 7 has between lo and hi lands
export function landHand(a, lo = 2, hi = 4) {
  const N = a.n, K = a.lands; let p = 0;
  for (let i = lo; i <= hi; i++) p += Math.exp(logC(K, i) + logC(N - K, 7 - i) - logC(N, 7));
  return p;
}

// ---------- sample hand ----------
export function library(a) { const out = []; for (const r of a.lib) for (let i = 0; i < r.qty; i++) out.push(r); return out; }
export function shuffle(arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---------- Commander brackets (Commander Format Panel update of December 14, 2026) ----------
export const BRACKETS_UPDATED = 'December 14, 2026';
export const BRACKET_NAMES = { 1: 'Exhibition', 2: 'Battlecruiser', 3: 'Clash', 4: 'High-Power', 5: 'Unlimited' };
export const GAME_CHANGERS = {
  'Disruption': ['Aura Shards', 'Braids, Cabal Minion', 'Cyclonic Rift', 'Drannith Magistrate', 'Farewell', 'Fierce Guardianship', 'Force of Will', 'Glacial Chasm', 'Grand Arbiter Augustin IV', 'Humility', 'Narset, Parter of Veils', 'Notion Thief', 'Opposition Agent', 'Orcish Bowmasters', "Teferi's Protection", 'Tergrid, God of Fright', 'The Tabernacle at Pendrell Vale'],
  'Tutors': ['Crop Rotation', 'Demonic Consultation', 'Demonic Tutor', 'Enlightened Tutor', 'Entomb', 'Gamble', 'Gifts Ungiven', 'Imperial Seal', 'Intuition', 'Mystical Tutor', 'Natural Order', 'Survival of the Fittest', 'Tainted Pact', 'Vampiric Tutor', 'Worldly Tutor'],
  'Resource Advantage': ["Bolas's Citadel", 'Field of the Dead', 'Griselbrand', "Jeska's Will", 'Mana Drain', 'Necropotence', 'Rhystic Study', 'Seedborn Muse', 'Smothering Tithe', 'Sylvan Primordial', 'The One Ring'],
  'Permanent Fast Mana': ['Ancient Tomb', 'Chrome Mox', "Gaea's Cradle", 'Gemstone Caverns', 'Grim Monolith', "Lion's Eye Diamond", 'Mana Vault', "Mishra's Workshop", 'Mox Amber', 'Mox Diamond', 'Mox Opal', "Serra's Sanctum"],
  'Combo Pieces': ['Ad Nauseam', 'Displacer Kitten', "Thassa's Oracle", 'Underworld Breach'],
};
const GC_CAT = new Map(); for (const [cat, list] of Object.entries(GAME_CHANGERS)) for (const n of list) GC_CAT.set(n.toLowerCase(), cat);
const MLD = /destroy all lands|destroy all nonbasic lands|each player sacrifices (?:all|half|a|two|three|five|\w+) lands|lands don't untap|lands? (?:you control )?don't untap|players can't untap more than|exile all lands|return all lands/i;
const EXTRA_TURN = /take an extra turn|takes an extra turn/i;

export function bracket(a, combos = null) {
  const gcs = [];
  for (const r of a.rows) {
    const cat = GC_CAT.get(r.name.toLowerCase()) || (r.c.game_changer ? 'Other' : null);
    if (cat) gcs.push({ name: r.name, cat });
  }
  const fast = gcs.filter(g => g.cat === 'Permanent Fast Mana');
  const mld = a.rows.filter(r => MLD.test(textOf(r.c))).map(r => r.name);
  const turns = a.rows.filter(r => EXTRA_TURN.test(textOf(r.c))).map(r => r.name);
  const twoCard = (combos?.included || []).filter(v => v.cards.length <= 2 && !v.requires.length);
  const reasons = []; let b = 2;
  if (gcs.length) { b = 3; reasons.push(`${gcs.length} Game Changer${gcs.length > 1 ? 's' : ''}: ${gcs.map(g => g.name).join(', ')}`); }
  if (gcs.length > 3 || fast.length) { b = 4; if (fast.length) reasons.push(`Fast mana Game Changers are Bracket 4+ (${fast.map(g => g.name).join(', ')})`); else reasons.push('More than 3 Game Changers is Bracket 4+'); }
  if (twoCard.length) { b = Math.max(b, 4); reasons.push(`Two-card combo${twoCard.length > 1 ? 's' : ''}: ${twoCard.map(v => v.cards.join(' + ')).join('; ')}`); }
  if (turns.length > 1) { b = Math.max(b, 4); reasons.push(`Several extra-turn cards (${turns.join(', ')}) — chaining extra turns is Bracket 4+`); }
  else if (turns.length) reasons.push(`One extra-turn card (${turns[0]}) is fine below Bracket 4 if you don’t chain turns`);
  if (gcs.length > 6 || fast.length > 3) { b = 5; reasons.push('More than 6 Game Changers, or more than 3 fast mana, is Bracket 5'); }
  if (mld.length) { b = 5; reasons.push(`Mass land denial (${mld.join(', ')}) is only allowed in Bracket 5`); }
  if (b === 2) reasons.push('No Game Changers, two-card combos, mass land denial or extra-turn chains.');
  return { bracket: b, name: BRACKET_NAMES[b], reasons, gcs, mld, turns, twoCard, combosChecked: !!combos,
    note: b === 2 ? 'Bracket 1 (Exhibition) and 2 (Battlecruiser) have the same card rules; Exhibition is about theme over power.' : '' };
}

// ---------- win conditions ----------
const WIN_RULES = [
  ['Wins the game outright', /you win the game|each opponent loses the game|target player loses the game/i],
  ['Drains every opponent', /each opponent loses (?:\d+|X|that much|life equal)/i],
  ['Poison / infect', /\binfect\b|toxic \d|poison counter/i],
  ['Mills opponents out', /(?:each opponent|target (?:player|opponent)) mills (?:\d{2,}|X|half)/i],
  ['Pumps your whole team', /creatures you control (?:gain [a-z ]+ and )?get \+(?:X|[2-9]\d*)\/\+(?:X|[0-9]\d*)|double the power of each creature you control/i],
  ['Big damage to players', /deals? (?:\d{2,}|X|damage equal to)[^.]*to (?:each opponent|target player|any target|each player)/i],
];
export function winCons(a, combos = null) {
  const found = [];
  for (const r of a.rows) {
    const t = textOf(r.c);
    for (const [why, re] of WIN_RULES) if (re.test(t)) { found.push({ name: r.name, why }); break; }
    const p = parseInt(front(r.c).power, 10);
    if (/\bCreature\b/.test(front(r.c).type_line) && p >= 6 && /flying|trample|can't be blocked|menace|shadow|unblockable/i.test(t) && !found.some(f => f.name === r.name)) found.push({ name: r.name, why: `Big evasive threat (${p} power)` });
  }
  const cmd = a.rows.filter(r => r.cmd);
  if (cmd.some(r => parseInt(front(r.c).power, 10) >= 5)) {
    const voltron = a.rows.filter(r => /\bEquipment\b|\bAura\b/.test(typeOf(r.c)) && /equipped creature gets|enchanted creature gets/i.test(textOf(r.c))).length;
    if (voltron >= 6) found.push({ name: cmd.map(r => r.name).join(' + '), why: `Commander damage (${voltron} equipment/auras)` });
  }
  let bonus = 0;
  if (!a.fmt.commander) {
    // 60-card decks win by pressure: count burn that hits players and the creature count
    const reach = a.rows.filter(r => !r.land && /damage to (?:any target|target player|target opponent|each opponent|that player|target player or planeswalker)/i.test(textOf(r.c)));
    const n = reach.reduce((t, r) => t + r.qty, 0);
    if (n >= 8) bonus += n >= 14 ? 3 : 2;
    if (n >= 8) found.push({ name: `${n} cards`, why: `Burn that can hit players (${reach.slice(0, 4).map(r => r.name).join(', ')}${reach.length > 4 ? '…' : ''})` });
    if (a.creatures >= 14) { bonus += a.creatures >= 20 ? 3 : 2; found.push({ name: `${a.creatures} creatures`, why: 'Creature beatdown' }); }
  }
  const winCombos = (combos?.included || []).filter(v => v.produces.some(p => /win the game|lose the game|infinite (?:damage|lifeloss|life loss|mill)|infinite combat/i.test(p)));
  const score = found.length + winCombos.length * 2 + bonus;
  const verdict = score >= 4 ? { level: 'clear', text: 'Clear win plan: the deck has several real ways to close out a game.' }
    : score >= 2 ? { level: 'some', text: 'Some ways to win, but they rely on a few key cards. One or two more finishers would make games end on your terms.' }
    : { level: 'none', text: 'No clear win condition. This plays like a fun / value deck: it makes good plays but may struggle to actually finish opponents.' };
  return { found, winCombos, verdict };
}

// ---------- suggestions: Scryfall searches for cards that fill a weak role ----------
const ROLE_TAG = { ramp: 'ramp', draw: 'card-advantage', removal: 'removal', wipe: 'sweeper', protection: 'protects-permanent', counter: 'counterspell', tutor: 'tutor', recursion: 'reanimate' };
const ROLE_ORACLE = {
  ramp: '(o:"search your library" o:"land" o:"battlefield" -t:land) or (o:"{T}: Add" -t:land)',
  draw: '(o:"draw two cards" or o:"draw three cards" or o:"draw cards equal" or o:"whenever" o:"draw a card")',
  removal: '(o:"destroy target" or o:"exile target") (o:creature or o:permanent)',
  wipe: '(o:"destroy all creatures" or o:"exile all creatures" or o:"destroy all nonland")',
  protection: '(o:"hexproof" or o:"indestructible") o:"you control"',
  counter: 'o:"counter target"', tutor: 'o:"search your library for a card"', recursion: 'o:"from your graveyard" o:"return"',
};
export function suggestQuery(role, a, { useTags = true } = {}) {
  const fmt = a.fmt;
  const ci = fmt.commander ? [...new Set(a.rows.filter(r => r.cmd).flatMap(r => r.c.color_identity || []))] : [...new Set(a.rows.flatMap(r => r.c.color_identity || []))];
  const id = ci.length ? `id<=${ci.join('').toLowerCase()}` : 'id:c';
  const legal = fmt.legal ? `legal:${fmt.legal}` : '';
  const core = useTags ? `otag:${ROLE_TAG[role] || role}` : `(${ROLE_ORACLE[role]})`;
  const land = role === 'lands' ? '' : '-t:land';
  if (role === 'lands') return `t:land -t:basic ${id} ${legal} (${ci.length > 1 ? 'o:"add {"' : 'o:"add"'})`.replace(/\s+/g, ' ').trim();
  return `${core} ${id} ${legal} ${land}`.replace(/\s+/g, ' ').trim();
}

// A short text summary for the AI review.
export function summaryForAI(a, h, br, wc, combos, extras = {}) {
  const lines = [];
  lines.push(`Format: ${a.fmt.label}. ${a.total} cards. Commander: ${a.commanders.join(' + ') || 'none'}.`);
  lines.push(`Lands ${a.lands}, average mana value ${a.avgMv.toFixed(2)}, curve 0-7+: ${a.curve.join('/')}.`);
  lines.push(`Roles: ${Object.entries(a.roles).map(([k, v]) => `${ROLE_LABEL[k]} ${v}`).join(', ')}.`);
  lines.push(`Weak spots: ${h.filter(x => x.status !== 'ok').map(x => `${x.label} ${x.have} (want ${x.lo}${x.hi < 90 ? '-' + x.hi : '+'})`).join('; ') || 'none'}.`);
  if (br) lines.push(`Bracket estimate: ${br.bracket} (${br.name}). ${br.reasons.join(' ')}`);
  lines.push(`Win plan: ${wc.verdict.text} Finishers: ${wc.found.map(f => `${f.name} (${f.why})`).join(', ') || 'none found'}.`);
  if (combos) {
    lines.push(`Combos in deck: ${combos.included.map(v => `${v.cards.join(' + ')} → ${v.produces.slice(0, 2).join(', ')}`).join('; ') || 'none'}.`);
    lines.push(`One card away: ${combos.almost.slice(0, 8).map(v => `add ${v.missing.join(' + ')} for ${v.cards.join(' + ')}`).join('; ') || 'none'}.`);
  }
  if (extras.owned) lines.push(`Cards the player owns but isn't using are welcome as adds. Owned cards: ${extras.owned}.`);
  return lines.join('\n');
}
