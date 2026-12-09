import { TITLE_FONTS, BODY_FONTS, loadFonts, registerCustomFont, customFonts } from './fonts.js';
import './style.css';
import { parseDecklist, countCards } from './deck.js';
import { lookupDeck } from './scryfall.js';
import { MODELS, buildPrompt, detectServer } from './gemini.js';
import { PROVIDERS, OPENAI_MODELS, OPENROUTER_DEFAULTS, generateImage, toDataUrl, listOpenRouterModels, startOpenRouterLogin, finishOpenRouterLogin } from './providers.js';
import { renderFace, renderBack, W, H, DEFAULT_FRAME, FRAME_PRESETS } from './render.js';
import { buildPdf } from './pdf.js';
import * as store from './store.js';
import { saveBlob, readFileAsDataURL, downscale, isNative } from './files.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- state ----------
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('storage', e); } },
};
const settings = Object.assign({
  apiKey: '', serverBase: '', token: '', provider: 'gemini', openaiKey: '', openrouterKey: '', oaModel: 'gpt-image-2', orModel: '', model: MODELS[0].id, stylePrompt: '', concurrency: 2,
  duplex: true, backMode: 'all', marks: true, gap: 0, offX: 0, offY: 0, includeSide: false,
}, LS.get('settings', {}));
const saveSettings = () => LS.set('settings', settings);

let frame = { ...DEFAULT_FRAME, ...LS.get('frame-v1', {}) };
let frameVer = 0;
let deck = LS.get('deck-v1', []);          // [{ key, entry, card }]
let extras = LS.get('extras', {});         // artKey -> direction text
let styleRef = null;                       // data URL
let backImage = null;                      // data URL
let conn = { useServer: false, base: '', ok: false, label: 'Checking…' };
let stopFlag = false;
const busy = new Set();                    // artKeys generating
const errors = new Map();                  // artKey -> message
const thumbs = new Map();                  // `${artKey}#${ver}` -> data URL

const artKey = (card, fi) => `art:${card.oracle_id || card.id}:${fi}`;

// ---------- rendering (one shared canvas, serialized) ----------
const canvas = document.createElement('canvas');
let renderChain = Promise.resolve();
function ensureFonts() {
  return Promise.all([loadFonts(frame.titleFont, frame.bodyFont, frame.typeFont), loadFonts('Cinzel', 'EB Garamond')]);
}
function serialized(fn) {
  const p = renderChain.then(fn, fn);
  renderChain = p.catch(() => {});
  return p;
}
async function getArt(key) {
  const rec = await store.get(key);
  if (!rec || !rec.versions?.length) return { url: null, rec: null };
  return { url: rec.versions[rec.cur ?? rec.versions.length - 1], rec };
}
function renderFaceURL(item, fi, { scale = 1, type = 'image/jpeg', q = 0.92 } = {}) {
  return serialized(async () => {
    await ensureFonts();
    const key = artKey(item.card, fi);
    const { url } = await getArt(key);
    await renderFace(canvas, { face: item.card.faces[fi], card: item.card, art: url, faceIndex: fi, frame });
    if (scale === 1) return canvas.toDataURL(type, q);
    const c = document.createElement('canvas');
    c.width = Math.round(W * scale); c.height = Math.round(H * scale);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  });
}
function renderBackURL() {
  return serialized(async () => { await ensureFonts(); await renderBack(canvas, backImage); return canvas.toDataURL('image/jpeg', 0.92); });
}
async function thumbFor(item, fi) {
  const key = artKey(item.card, fi);
  const rec = await store.get(key);
  const tk = `${key}#${rec ? rec.cur : 'none'}#${rec?.versions?.length || 0}#f${frameVer}`;
  if (!thumbs.has(tk)) thumbs.set(tk, await renderFaceURL(item, fi, { scale: 0.42 }));
  return thumbs.get(tk);
}

// ---------- tabs ----------
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
function showTab(t) {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + t));
  if (t === 'art') renderGrid();
  if (t === 'frame') initFramePreview();
  window.scrollTo({ top: 0 });
}

// ---------- connection ----------
const PROVIDER_NAME = { gemini: 'Nano Banana', openrouter: 'OpenRouter', openai: 'OpenAI' };
function ownKey(p = settings.provider) {
  return p === 'openai' ? settings.openaiKey : p === 'openrouter' ? settings.openrouterKey : settings.apiKey;
}
function currentModel() {
  return settings.provider === 'openai' ? settings.oaModel : settings.provider === 'openrouter' ? (settings.orModel || OPENROUTER_DEFAULTS[0]) : settings.model;
}
async function refreshConn() {
  const el = $('#conn');
  const p = settings.provider, name = PROVIDER_NAME[p];
  let s = null, base = '';
  if (settings.serverBase) { base = settings.serverBase; s = await detectServer(base); }
  else if (!isNative() && location.protocol.startsWith('http')) { s = await detectServer(''); }
  const serverHas = s && (s.providers ? s.providers[p] : (p === 'gemini' && s.gemini));
  // An OpenRouter sign-in on this device wins over the server's key.
  const preferOwn = p === 'openrouter' && settings.openrouterKey;
  if (serverHas && !preferOwn && s.tokenRequired && !settings.token) conn = { useServer: false, base, ok: !!ownKey(), label: ownKey() ? `Using your ${name} key` : 'Server needs its access code' };
  else if (serverHas && !preferOwn) conn = { useServer: true, base, ok: true, label: `Server · ${name} ready` };
  else if (ownKey()) conn = { useServer: false, base, ok: true, label: p === 'openrouter' ? 'Signed in · OpenRouter' : `Using your ${name} key` };
  else conn = { useServer: false, base, ok: false, label: p === 'openrouter' ? 'Sign in to OpenRouter (Style tab)' : `Add a ${name} key in ⚙` };
  el.textContent = conn.label;
  el.className = 'conn ' + (conn.ok ? 'ok' : 'bad');
  return conn;
}
function aiCtx(c) {
  return { provider: settings.provider, model: currentModel(), useServer: c.useServer, serverBase: c.base, token: settings.token,
    geminiKey: settings.apiKey, openaiKey: settings.openaiKey, openrouterKey: settings.openrouterKey };
}

// ---------- deck tab ----------
$('#deckText').value = LS.get('deckText', '');
$('#includeSide').checked = settings.includeSide;
$('#deckText').addEventListener('input', e => LS.set('deckText', e.target.value));
$('#includeSide').addEventListener('change', e => { settings.includeSide = e.target.checked; saveSettings(); });
$('#deckFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  $('#deckText').value = await f.text(); LS.set('deckText', $('#deckText').value); e.target.value = '';
});
$('#checkDeck').addEventListener('click', checkDeck);

async function checkDeck() {
  const st = $('#deckStatus');
  const { entries, errors: perr } = parseDecklist($('#deckText').value, { includeSideboard: settings.includeSide });
  if (!entries.length) { st.textContent = 'No cards found. Lines should look like “1 Sol Ring”.'; st.className = 'status err'; return; }
  st.className = 'status'; $('#checkDeck').disabled = true;
  try {
    const { found, notFound } = await lookupDeck(entries, m => (st.textContent = m));
    deck = entries.filter(e => found.has(e.name.toLowerCase())).map(e => ({ key: e.name.toLowerCase(), entry: e, card: found.get(e.name.toLowerCase()) }));
    LS.set('deck-v1', deck);
    const corrected = deck.filter(d => d.card.correctedFrom).length;
    st.textContent = `${countCards(deck.map(d => d.entry))} cards (${deck.length} unique) verified on Scryfall.` +
      (corrected ? `\n${corrected} name(s) were auto-corrected — check the yellow ones.` : '') +
      (notFound.length ? `\n${notFound.length} not found — fix the red ones and check again.` : '') +
      (perr.length ? `\n${perr.length} line(s) couldn't be read: ${perr.slice(0, 3).map(p => `line ${p.line}`).join(', ')}` : '');
    st.className = notFound.length ? 'status err' : 'status';
    renderDeckList(notFound);
  } catch (e) {
    st.textContent = 'Scryfall lookup failed: ' + e.message; st.className = 'status err';
  } finally { $('#checkDeck').disabled = false; }
}

function renderDeckList(notFound = []) {
  const list = $('#deckList');
  const bad = notFound.map(e => `<div class="dl-item"><span class="q">${e.qty}×</span>
      <input value="${esc(e.name)}" data-fix="${esc(e.name)}" aria-label="Fix card name" />
      <span class="badge bad">not on Scryfall</span></div>`).join('');
  const good = deck.map(d => `<div class="dl-item"><span class="q">${d.entry.qty}×</span>
      <span class="n"><a href="${esc(d.card.scryfall_uri)}" target="_blank" rel="noopener">${esc(d.card.name)}</a>
      ${d.card.correctedFrom ? `<small class="hint"> (you typed “${esc(d.card.correctedFrom)}”)</small>` : ''}</span>
      <span class="badge ${d.card.correctedFrom ? 'warn' : 'ok'}">${d.card.correctedFrom ? 'auto-matched' : '✓ Scryfall'}</span></div>`).join('');
  list.innerHTML = bad + good;
  list.querySelectorAll('input[data-fix]').forEach(inp => inp.addEventListener('change', () => {
    const t = $('#deckText');
    t.value = t.value.split('\n').map(l => l.includes(inp.dataset.fix) ? l.replace(inp.dataset.fix, inp.value.trim()) : l).join('\n');
    LS.set('deckText', t.value);
    inp.dataset.fix = inp.value.trim();
  }));
}
if (deck.length) { renderDeckList(); $('#deckStatus').textContent = `${countCards(deck.map(d => d.entry))} cards loaded from last session.`; }

// ---------- style tab ----------
const modelSel = $('#model');
modelSel.innerHTML = MODELS.map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join('');
modelSel.value = settings.model;
modelSel.addEventListener('change', () => { settings.model = modelSel.value; saveSettings(); });
// provider picker
$('#provider').innerHTML = PROVIDERS.map(p => `<option value="${p.id}">${esc(p.label)}</option>`).join('');
$('#provider').value = settings.provider;
function showProvider() {
  for (const p of PROVIDERS) $('#pv-' + p.id).hidden = p.id !== settings.provider;
  const signed = !!settings.openrouterKey;
  $('#orState').textContent = signed ? '✓ Signed in' : 'Not signed in';
  $('#orState').className = 'badge ' + (signed ? 'ok' : '');
  $('#orLogin').hidden = signed; $('#orLogout').hidden = !signed;
  refreshConn();
}
$('#provider').addEventListener('change', () => { settings.provider = $('#provider').value; saveSettings(); showProvider(); if (settings.provider === 'openrouter') loadOrModels(); });
$('#oaModels').innerHTML = OPENAI_MODELS.map(m => `<option value="${m}">`).join('');
$('#oaModel').value = settings.oaModel;
$('#oaModel').addEventListener('change', e => { settings.oaModel = e.target.value.trim() || OPENAI_MODELS[0]; saveSettings(); });
function fillOrModels(ids) {
  const sel = $('#orModel');
  if (!settings.orModel || !ids.includes(settings.orModel)) {
    settings.orModel = ids.find(i => /nano-banana/i.test(i)) || ids.find(i => /gemini.*image/i.test(i)) || ids[0];
    saveSettings();
  }
  sel.innerHTML = ids.map(i => `<option value="${esc(i)}">${esc(i)}${/nano-banana|gemini.*image/i.test(i) ? '  (Nano Banana)' : ''}</option>`).join('');
  sel.value = settings.orModel;
}
async function loadOrModels() {
  fillOrModels(LS.get('or-models', OPENROUTER_DEFAULTS));
  const c = await refreshConn();
  const ids = await listOpenRouterModels(aiCtx(c));
  LS.set('or-models', ids); fillOrModels(ids);
}
$('#orModel').addEventListener('change', e => { settings.orModel = e.target.value; saveSettings(); });
$('#orRefresh').addEventListener('click', loadOrModels);
$('#orLogin').addEventListener('click', async () => {
  try {
    const mode = await startOpenRouterLogin();
    if (mode === 'paste') { $('#orPaste').hidden = false; $('#orCode').focus(); }
  } catch (e) { alert('Could not start sign-in: ' + e.message); }
});
async function completeOr(code) {
  try {
    settings.openrouterKey = await finishOpenRouterLogin(code);
    settings.provider = 'openrouter'; $('#provider').value = 'openrouter';
    saveSettings(); $('#openrouterKey').value = settings.openrouterKey;
    $('#orPaste').hidden = true; $('#orCode').value = '';
    showProvider(); loadOrModels();
  } catch (e) { alert('Sign-in failed: ' + e.message); }
}
$('#orCodeGo').addEventListener('click', () => $('#orCode').value.trim() && completeOr($('#orCode').value));
$('#orLogout').addEventListener('click', () => { settings.openrouterKey = ''; saveSettings(); $('#openrouterKey').value = ''; showProvider(); });
$('#stylePrompt').value = settings.stylePrompt;
$('#stylePrompt').addEventListener('input', e => { settings.stylePrompt = e.target.value; saveSettings(); });
function showStyle() {
  const p = $('#stylePreview');
  if (styleRef) { p.style.backgroundImage = `url(${styleRef})`; p.textContent = ''; p.classList.remove('empty'); }
  else { p.style.backgroundImage = ''; p.textContent = 'No style image'; p.classList.add('empty'); }
}
$('#styleFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  styleRef = await downscale(await readFileAsDataURL(f), 1024);
  await store.set('styleRef', styleRef); showStyle(); e.target.value = '';
});
$('#styleClear').addEventListener('click', async () => { styleRef = null; await store.del('styleRef'); showStyle(); });

// ---------- art tab ----------
$('#concurrency').value = String(settings.concurrency);
$('#concurrency').addEventListener('change', e => { settings.concurrency = +e.target.value; saveSettings(); });

let gridToken = 0;
async function renderGrid() {
  const grid = $('#grid');
  const token = ++gridToken;
  if (!deck.length) { grid.innerHTML = '<p class="hint">Check a decklist on the Deck tab first.</p>'; updateArtStatus(); return; }
  grid.innerHTML = deck.map((d, i) => `<div class="tile" data-i="${i}">
    <img alt="${esc(d.card.name)}" />
    <div class="state"><div class="spin"></div></div>
    <div class="acts"><span class="qty">${d.entry.qty}×</span><button class="btn ghost" data-act="reroll" data-i="${i}">Reroll</button></div>
  </div>`).join('');
  updateArtStatus();
  for (let i = 0; i < deck.length; i++) {
    if (token !== gridToken) return;
    await refreshTile(i);
  }
}
async function refreshTile(i) {
  const tile = document.querySelector(`.tile[data-i="${i}"]`);
  if (!tile) return;
  const d = deck[i];
  const keys = d.card.faces.map((_, fi) => artKey(d.card, fi));
  tile.querySelector('img').src = await thumbFor(d, 0);
  const st = tile.querySelector('.state');
  const b = keys.some(k => busy.has(k));
  const err = keys.map(k => errors.get(k)).find(Boolean);
  const missing = (await Promise.all(keys.map(k => store.get(k)))).some(r => !r?.versions?.length);
  if (b) { st.className = 'state'; st.innerHTML = '<div class="spin"></div>'; st.hidden = false; }
  else if (err) { st.className = 'state err'; st.textContent = err; st.hidden = false; }
  else st.hidden = true;
  tile.querySelector('[data-act=reroll]').textContent = missing ? 'Generate' : 'Reroll';
}
$('#grid').addEventListener('click', e => {
  const btn = e.target.closest('[data-act]');
  if (btn) { e.stopPropagation(); const i = +btn.dataset.i; const d = deck[i]; d.card.faces.forEach((_, fi) => queue([{ i, fi }])); return; }
  const tile = e.target.closest('.tile');
  if (tile) openViewer(+tile.dataset.i, 0);
});

async function updateArtStatus(extra = '') {
  let total = 0, done = 0;
  for (const d of deck) for (let fi = 0; fi < d.card.faces.length; fi++) {
    total++; const r = await store.get(artKey(d.card, fi)); if (r?.versions?.length) done++;
  }
  $('#artStatus').textContent = deck.length ? `${done} of ${total} faces have art.${busy.size ? ` Generating ${busy.size}…` : ''}${extra ? '\n' + extra : ''}` : '';
  return { total, done };
}

async function generateOne(i, fi) {
  const d = deck[i]; const key = artKey(d.card, fi);
  if (busy.has(key)) return;
  const c = await refreshConn();
  if (!c.ok) throw new Error(`No ${PROVIDER_NAME[settings.provider]} access — ${settings.provider === 'openrouter' ? 'sign in on the Style tab' : 'add a key or server in ⚙ Settings'}.`);
  busy.add(key); errors.delete(key); refreshTile(i); updateArtStatus();
  try {
    const prompt = buildPrompt(d.card.faces[fi], d.card, settings.stylePrompt, extras[key], !!styleRef);
    const raw = await generateImage({ prompt, refImage: styleRef }, aiCtx(c));
    const img = await downscale(await toDataUrl(raw), 1400, 'image/jpeg', 0.92);
    const rec = (await store.get(key)) || { versions: [], cur: 0 };
    rec.versions.push(img);
    if (rec.versions.length > 4) rec.versions.shift();
    rec.cur = rec.versions.length - 1;
    await store.set(key, rec);
  } catch (e) {
    errors.set(key, e.message);
    throw e;
  } finally {
    busy.delete(key); refreshTile(i); updateArtStatus();
  }
}

let running = 0; const pending = [];
function queue(jobs) {
  pending.push(...jobs);
  pump();
}
function pump() {
  $('#genStop').hidden = !(pending.length || running);
  while (!stopFlag && running < settings.concurrency && pending.length) {
    const { i, fi, resolve } = pending.shift();
    running++;
    generateOne(i, fi).catch(e => {
      if (/API key|PERMISSION|401|403|billing|quota|credits|No (Nano Banana|OpenRouter|OpenAI) access|Unauthorized|Incorrect/i.test(e.message)) { stopFlag = true; pending.length = 0; updateArtStatus('Stopped: ' + e.message); }
    }).finally(() => { running--; resolve?.(); if (viewer.i === i) refreshViewer(); pump(); });
  }
  if (stopFlag && !running) { stopFlag = false; pending.length = 0; $('#genStop').hidden = true; }
}
$('#genMissing').addEventListener('click', async () => {
  stopFlag = false;
  const jobs = [];
  for (let i = 0; i < deck.length; i++) for (let fi = 0; fi < deck[i].card.faces.length; fi++) {
    const r = await store.get(artKey(deck[i].card, fi));
    if (!r?.versions?.length) jobs.push({ i, fi });
  }
  if (!jobs.length) { updateArtStatus('Every card already has art. Use Reroll on any card you want to change.'); return; }
  queue(jobs);
});
$('#genStop').addEventListener('click', () => { stopFlag = true; pending.length = 0; updateArtStatus('Stopping after the cards in progress…'); });

// ---------- viewer ----------
const viewer = { i: -1, fi: 0 };
const dlg = $('#viewer');
async function openViewer(i, fi) {
  viewer.i = i; viewer.fi = fi;
  dlg.showModal();
  await refreshViewer();
}
async function refreshViewer() {
  if (viewer.i < 0 || !dlg.open) return;
  const d = deck[viewer.i]; const fi = viewer.fi; const key = artKey(d.card, fi);
  $('#viewerName').textContent = d.card.faces[fi].name;
  $('#viewerLink').href = d.card.scryfall_uri;
  $('#viewerExtra').value = extras[key] || '';
  $('#vFlip').hidden = d.card.faces.length < 2;
  $('#viewerImg').src = await renderFaceURL(d, fi, { scale: 0.6 });
  const { rec } = await getArt(key);
  $('#vVer').textContent = rec ? `${rec.cur + 1}/${rec.versions.length}` : '0/0';
  $('#vReroll').textContent = rec ? 'Reroll art' : 'Generate art';
  $('#vReroll').disabled = busy.has(key);
  const st = $('#vStatus');
  st.textContent = busy.has(key) ? 'Generating…' : (errors.get(key) || '');
  st.className = 'status' + (errors.get(key) ? ' err' : '');
}
$('#viewerExtra').addEventListener('input', e => {
  const key = artKey(deck[viewer.i].card, viewer.fi);
  extras[key] = e.target.value; LS.set('extras', extras);
});
$('#vReroll').addEventListener('click', () => { stopFlag = false; queue([{ i: viewer.i, fi: viewer.fi }]); setTimeout(refreshViewer, 50); });
async function step(dir) {
  const key = artKey(deck[viewer.i].card, viewer.fi);
  const rec = await store.get(key); if (!rec) return;
  rec.cur = (rec.cur + dir + rec.versions.length) % rec.versions.length;
  await store.set(key, rec); await refreshViewer(); refreshTile(viewer.i);
}
$('#vPrev').addEventListener('click', () => step(-1));
$('#vNext').addEventListener('click', () => step(1));
$('#vFlip').addEventListener('click', () => { viewer.fi = viewer.fi ? 0 : 1; refreshViewer(); });
$('#vUpload').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  const key = artKey(deck[viewer.i].card, viewer.fi);
  const img = await downscale(await readFileAsDataURL(f), 1400);
  const rec = (await store.get(key)) || { versions: [], cur: 0 };
  rec.versions.push(img); if (rec.versions.length > 4) rec.versions.shift();
  rec.cur = rec.versions.length - 1;
  await store.set(key, rec); e.target.value = '';
  await refreshViewer(); refreshTile(viewer.i); updateArtStatus();
});
$('#vPng').addEventListener('click', async () => {
  const d = deck[viewer.i];
  const url = await renderFaceURL(d, viewer.fi, { type: 'image/png' });
  const blob = await (await fetch(url)).blob();
  await saveBlob(blob, `${d.card.faces[viewer.fi].name.replace(/[^\w\- ]+/g, '').trim()}.png`);
});
$('#vClose').addEventListener('click', () => dlg.close());
dlg.addEventListener('close', () => { viewer.i = -1; });

// ---------- frame tab ----------
const AUTO_DEFAULTS = { textColor: '#1d1a14', boxColor: '#f1e4b8', accent: '#c9a227', typeColor: '#fbf7ec' };
let userPresets = LS.get('frame-user-presets', {});
let userFonts = []; // [{ name }]

function fillFontSelects() {
  const builtIn = [...new Map([...TITLE_FONTS, ...BODY_FONTS].map(f => [f.family, f])).values()];
  const opt = f => `<option value="${esc(f)}" style="font-family:'${esc(f)}'">${esc(f)}</option>`;
  document.querySelectorAll('#tab-frame .font-sel').forEach(sel => {
    const same = sel.dataset.same ? `<option value="same">${esc(sel.dataset.same)}</option>` : '';
    const mine = [...customFonts];
    sel.innerHTML = same + `<optgroup label="Built-in">${builtIn.map(f => opt(f.family)).join('')}</optgroup>` +
      (mine.length ? `<optgroup label="Your fonts">${mine.map(opt).join('')}</optgroup>` : '');
    sel.value = frame[sel.dataset.k];
  });
}
function renderPresetButtons() {
  $('#fPresets').innerHTML = Object.entries(FRAME_PRESETS).map(([k, p]) => `<button class="btn ghost" data-preset="${k}">${esc(p.label)}</button>`).join('');
  $('#fUserPresets').innerHTML = Object.keys(userPresets).map(n =>
    `<span class="chip"><button class="btn ghost" data-upreset="${esc(n)}">★ ${esc(n)}</button><button class="x" data-del="${esc(n)}" title="Delete preset" aria-label="Delete ${esc(n)}">×</button></span>`).join('');
}
function renderFontList() {
  $('#fFontList').innerHTML = userFonts.map(f =>
    `<span class="chip"><span class="badge" style="font-family:'${esc(f.name)}';font-size:15px">${esc(f.name)}</span><button class="x" data-delfont="${esc(f.name)}" aria-label="Remove ${esc(f.name)}">×</button></span>`).join('');
}
const fview = { i: 0, fi: 0 };
function showVal(el) {
  let v = el.parentElement.querySelector('.val');
  if (!v) { v = document.createElement('span'); v.className = 'val'; el.parentElement.insertBefore(v, el); }
  const n = Number(el.value);
  v.textContent = ['boxOpacity', 'barOpacity', 'textureStrength'].includes(el.dataset.k) ? `${Math.round(n * 100)}%`
    : ['artZoom', 'artY', 'artX', 'boxHeight'].includes(el.dataset.k) ? `${n}%` : String(n);
}
function syncFrameControls() {
  document.querySelectorAll('#tab-frame [data-k]').forEach(el => {
    const k = el.dataset.k, v = frame[k];
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.type === 'color') el.value = (v === 'auto' || v === 'same') ? (AUTO_DEFAULTS[k] || '#888888') : v;
    else el.value = String(v);
    if (el.type === 'range') showVal(el);
  });
  document.querySelectorAll('#tab-frame [data-auto]').forEach(el => {
    el.checked = frame[el.dataset.auto] === (el.dataset.autoValue || 'auto');
    el.closest('.autoc').querySelector('input[type=color]').disabled = el.checked;
  });
}
let frameTimer;
function frameChanged() {
  LS.set('frame-v1', frame);
  frameVer++;
  clearTimeout(frameTimer);
  frameTimer = setTimeout(renderFramePreview, 90);
}
function setFrame(values) { frame = { ...DEFAULT_FRAME, ...values }; fillFontSelects(); syncFrameControls(); frameChanged(); }
document.querySelectorAll('#tab-frame [data-k]').forEach(el => el.addEventListener('input', () => {
  const k = el.dataset.k;
  frame[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value;
  if (el.type === 'range') showVal(el);
  frameChanged();
}));
document.querySelectorAll('#tab-frame [data-auto]').forEach(el => el.addEventListener('change', () => {
  const k = el.dataset.auto;
  const color = el.closest('.autoc').querySelector('input[type=color]');
  frame[k] = el.checked ? (el.dataset.autoValue || 'auto') : color.value;
  color.disabled = el.checked;
  frameChanged();
}));
$('#fPresets').addEventListener('click', e => {
  const b = e.target.closest('[data-preset]'); if (b) setFrame(FRAME_PRESETS[b.dataset.preset].values);
});
$('#fUserPresets').addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del) {
    if (!confirm(`Delete preset “${del.dataset.del}”?`)) return;
    delete userPresets[del.dataset.del]; LS.set('frame-user-presets', userPresets); renderPresetButtons(); return;
  }
  const b = e.target.closest('[data-upreset]'); if (b) setFrame(userPresets[b.dataset.upreset]);
});
$('#fSave').addEventListener('click', () => {
  const name = (prompt('Name this preset:', 'My frame') || '').trim().slice(0, 40);
  if (!name) return;
  if (userPresets[name] && !confirm(`Replace your preset “${name}”?`)) return;
  userPresets[name] = { ...frame }; LS.set('frame-user-presets', userPresets); renderPresetButtons();
});
$('#fExport').addEventListener('click', async () => {
  const data = { app: 'mtg-alt-art-studio', kind: 'frame-presets', current: frame, presets: userPresets };
  await saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'alt-art-frames.json');
});
$('#fImport').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try {
    const j = JSON.parse(await file.text());
    const clean = o => Object.fromEntries(Object.entries(o || {}).filter(([k]) => k in DEFAULT_FRAME));
    const incoming = j.presets || {};
    for (const [n, v] of Object.entries(incoming)) userPresets[String(n).slice(0, 40)] = clean(v);
    if (j.current) setFrame(clean(j.current));
    LS.set('frame-user-presets', userPresets); renderPresetButtons();
    alert(`Imported ${Object.keys(incoming).length} preset(s).`);
  } catch (err) { alert('That file isn’t a frame preset export: ' + err.message); }
});
$('#fReset').addEventListener('click', () => setFrame({}));
$('#fCard').addEventListener('change', e => { fview.i = +e.target.value; fview.fi = 0; renderFramePreview(); });
$('#fFlip').addEventListener('click', () => { fview.fi = fview.fi ? 0 : 1; renderFramePreview(); });

// custom fonts
async function loadUserFonts() {
  const list = (await store.get('user-fonts')) || [];
  userFonts = [];
  for (const f of list) {
    try { await registerCustomFont(f.name, f.data); userFonts.push({ name: f.name }); } catch { /* skip broken font */ }
  }
  renderFontList(); fillFontSelects();
}
$('#fFontFile').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  const base = file.name.replace(/\.(ttf|otf|woff2?)$/i, '').replace(/[^\w\- ]+/g, ' ').trim().slice(0, 40) || 'My font';
  let name = base, n = 2;
  while (customFonts.has(name) || [...TITLE_FONTS, ...BODY_FONTS].some(f => f.family === name)) name = `${base} ${n++}`;
  try {
    const data = await file.arrayBuffer();
    await registerCustomFont(name, data);
    const list = (await store.get('user-fonts')) || [];
    list.push({ name, data }); await store.set('user-fonts', list);
    userFonts.push({ name }); renderFontList(); fillFontSelects();
    alert(`Added “${name}”. Pick it in any font list above.`);
  } catch (err) { alert('Could not read that font file: ' + err.message); }
});
$('#fFontList').addEventListener('click', async e => {
  const b = e.target.closest('[data-delfont]'); if (!b) return;
  const name = b.dataset.delfont;
  if (!confirm(`Remove the font “${name}” from this device?`)) return;
  const list = ((await store.get('user-fonts')) || []).filter(f => f.name !== name);
  await store.set('user-fonts', list);
  userFonts = userFonts.filter(f => f.name !== name);
  customFonts.delete(name);
  for (const k of ['titleFont', 'bodyFont', 'typeFont']) if (frame[k] === name) frame[k] = DEFAULT_FRAME[k];
  renderFontList(); fillFontSelects(); syncFrameControls(); frameChanged();
});

// sample card so the tab works before a deck is loaded
const SAMPLE = { key: 'sample', entry: { qty: 1 }, card: { id: 'sample', oracle_id: 'sample', name: 'Sample Card', dfc: false, color_identity: ['G', 'W'],
  faces: [{ name: 'Verdant Sentinel', mana_cost: '{2}{G}{W}', type_line: 'Creature — Elf Knight', colors: ['G', 'W'], power: '3', toughness: '4',
    oracle_text: 'Vigilance\nWhen Verdant Sentinel enters, you gain 3 life. (Life gained is added to your total.)\n{T}: Add {G} or {W}.',
    flavor_text: 'The forest remembers every promise.' }] } };
function previewItem() { return deck[fview.i] || SAMPLE; }
function initFramePreview() {
  fillFontSelects(); renderPresetButtons(); syncFrameControls();
  $('#fCard').innerHTML = deck.length ? deck.map((d, i) => `<option value="${i}">${esc(d.card.name)}</option>`).join('') : '<option>Sample card</option>';
  if (fview.i >= deck.length) fview.i = 0;
  $('#fCard').value = String(fview.i);
  renderFramePreview();
}
async function renderFramePreview() {
  const item = previewItem();
  $('#fFlip').hidden = item.card.faces.length < 2;
  if (fview.fi >= item.card.faces.length) fview.fi = 0;
  $('#fPreview').src = await renderFaceURL(item, fview.fi, { scale: 0.6 });
}

// ---------- print tab ----------
const bind = (id, key, prop = 'value', cast = v => v) => {
  const el = $(id); el[prop] = settings[key];
  el.addEventListener('change', () => { settings[key] = cast(el[prop]); saveSettings(); });
};
bind('#duplex', 'duplex', 'checked');
bind('#marks', 'marks', 'checked');
bind('#backMode', 'backMode');
bind('#gap', 'gap', 'value', Number);
bind('#offX', 'offX', 'value', Number);
bind('#offY', 'offY', 'value', Number);
async function showBack() { $('#backPreview').style.backgroundImage = `url(${await renderBackURL()})`; }
$('#backFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  backImage = await downscale(await readFileAsDataURL(f), 1100);
  await store.set('backImage', backImage); e.target.value = ''; showBack();
});
$('#backClear').addEventListener('click', async () => { backImage = null; await store.del('backImage'); showBack(); });

async function makePdf(limit) {
  const st = $('#printStatus');
  if (!deck.length) { st.textContent = 'Check a decklist first.'; st.className = 'status err'; return; }
  st.className = 'status';
  $('#buildPdf').disabled = $('#testPdf').disabled = true;
  try {
    const { total, done } = await updateArtStatus();
    if (done < total) st.textContent = `Note: ${total - done} face(s) have no art yet and will print with a placeholder.`;
    const fronts = new Map(), backs = new Map();
    const cardBack = settings.duplex && settings.backMode === 'all' ? await renderBackURL() : null;
    const slots = [];
    for (const d of deck) for (let n = 0; n < d.entry.qty; n++) slots.push(d);
    const use = limit ? slots.slice(0, limit) : slots;
    let k = 0;
    const out = [];
    for (const d of use) {
      k++;
      if (!fronts.has(d.key)) {
        st.textContent = `Rendering ${k} of ${use.length}: ${d.card.name}`;
        fronts.set(d.key, await renderFaceURL(d, 0));
        if (d.card.dfc && settings.duplex) backs.set(d.key, await renderFaceURL(d, 1));
      }
      out.push({ front: fronts.get(d.key), back: backs.get(d.key) || cardBack });
    }
    st.textContent = 'Assembling PDF…';
    await new Promise(r => setTimeout(r, 30));
    const doc = buildPdf(out, {
      duplex: settings.duplex, gap: settings.gap, marks: settings.marks,
      backOffsetX: settings.offX, backOffsetY: settings.offY, onProgress: m => (st.textContent = m),
    });
    const blob = doc.output('blob');
    const sheets = Math.ceil(out.length / 9);
    await saveBlob(blob, limit ? 'alt-art-test-sheet.pdf' : 'alt-art-deck.pdf');
    st.textContent = `PDF ready: ${out.length} cards on ${sheets} sheet(s)${settings.duplex ? ` (${sheets * 2} pages with backs)` : ''}. Print at 100% / Actual size${settings.duplex ? ', two-sided, flip on long edge' : ''}.`;
  } catch (e) {
    st.textContent = 'PDF failed: ' + e.message; st.className = 'status err';
  } finally { $('#buildPdf').disabled = $('#testPdf').disabled = false; }
}
$('#buildPdf').addEventListener('click', () => makePdf());
$('#testPdf').addEventListener('click', () => makePdf(9));

// ---------- settings tab ----------
$('#serverBase').value = settings.serverBase;
$('#apiKey').value = settings.apiKey;
$('#token').value = settings.token;
$('#openaiKey').value = settings.openaiKey;
$('#openrouterKey').value = settings.openrouterKey;
$('#openaiKey').addEventListener('change', e => { settings.openaiKey = e.target.value.trim(); saveSettings(); refreshConn(); });
$('#openrouterKey').addEventListener('change', e => { settings.openrouterKey = e.target.value.trim(); saveSettings(); showProvider(); });
$('#token').addEventListener('change', e => { settings.token = e.target.value.trim(); saveSettings(); });
$('#serverBase').addEventListener('change', e => { settings.serverBase = e.target.value.trim(); saveSettings(); refreshConn(); });
$('#apiKey').addEventListener('change', e => { settings.apiKey = e.target.value.trim(); saveSettings(); refreshConn(); });
$('#testConn').addEventListener('click', async () => {
  const st = $('#settingsStatus'); st.className = 'status'; st.textContent = 'Checking…';
  const c = await refreshConn();
  if (!c.ok) { st.textContent = c.label; st.className = 'status err'; return; }
  const p = settings.provider;
  try {
    if (c.useServer) {
      const j = await (await fetch(c.base.replace(/\/$/, '') + '/api/health')).json();
      const list = Object.entries(j.providers || { gemini: j.gemini }).filter(([, v]) => v).map(([k]) => PROVIDER_NAME[k]);
      st.textContent = `Server OK · version ${j.version} · keys for: ${list.join(', ') || 'none'}`;
    } else if (p === 'gemini') {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': settings.apiKey } });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message || r.status);
      const ids = (j.models || []).map(m => m.name.replace('models/', ''));
      const avail = MODELS.filter(m => ids.includes(m.id)).map(m => m.label);
      st.textContent = `Key works. Image models on this key: ${avail.length ? avail.join(', ') : 'none of the Nano Banana models were listed — check billing'}`;
    } else if (p === 'openai') {
      const r = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${settings.openaiKey}` } });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message || r.status);
      const ids = (j.data || []).map(m => m.id).filter(i => i.startsWith('gpt-image'));
      st.textContent = `OpenAI key works. Image models: ${ids.join(', ') || 'none listed — your org may need verification for GPT Image'}`;
    } else {
      const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${settings.openrouterKey}` } });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message || r.status);
      const d = j.data || {};
      st.textContent = `Signed in to OpenRouter${d.label ? ` (${d.label})` : ''}.${d.limit_remaining != null ? ` Credit left on this key: $${Number(d.limit_remaining).toFixed(2)}.` : ''}`;
    }
  } catch (e) { st.textContent = 'Connection failed: ' + e.message; st.className = 'status err'; }
});
$('#clearArt').addEventListener('click', async () => {
  if (!confirm('Delete all generated art on this device? This cannot be undone.')) return;
  for (const d of deck) for (let fi = 0; fi < d.card.faces.length; fi++) await store.del(artKey(d.card, fi));
  thumbs.clear(); $('#settingsStatus').textContent = 'Generated art deleted.';
});
$('#clearCache').addEventListener('click', () => { localStorage.removeItem('scryfall-cache-v1'); $('#settingsStatus').textContent = 'Scryfall cache cleared.'; });

// ---------- boot ----------
(async () => {
  await loadUserFonts();
  styleRef = (await store.get('styleRef')) || null;
  backImage = (await store.get('backImage')) || null;
  showStyle();
  showProvider();
  const q = new URLSearchParams(location.search);
  if (q.get('code') && localStorage.getItem('or-pkce')) {
    history.replaceState(null, '', location.pathname);
    showTab('style');
    await completeOr(q.get('code'));
  }
  if (settings.provider === 'openrouter') loadOrModels();
  showBack();
})();
