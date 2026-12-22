import { Capacitor } from '@capacitor/core';
import { TITLE_FONTS, BODY_FONTS, loadFonts, registerCustomFont, customFonts } from './fonts.js';
import './style.css';
import { parseDecklist, countCards, csvToDecklist, looksLikeCsv } from './deck.js';
import { lookupDeck, fuzzyCard, exactCard, autocomplete, cardRulings } from './scryfall.js';
import { loadPages, detectGrid, cropCell, upscaleCard, upscaleRegion, ART_CROPS, stampProxy, readCard, readRegion, identify, textMatch, textCompare, textExtras, fixPrompt, terminateOcr, compareOpts, stripReminder, selfPattern } from './convert.js';
import { MODELS, buildPrompt, editPrompt, detectServer, geminiOptions } from './gemini.js';
import { estimate, spent, resetMonth, money, canBatch, priceFor } from './cost.js';
import { submitBatch, checkJob, pendingJobs, jobs as batchJobs, cancelJob, clearFinished } from './batch.js';
import { PROVIDERS, OPENAI_MODELS, OPENROUTER_DEFAULTS, generateImage, toDataUrl, listOpenRouterModels, startOpenRouterLogin, finishOpenRouterLogin } from './providers.js';
import { renderFace, renderBack, W, H, DEFAULT_FRAME, FRAME_PRESETS } from './render.js';
import { knockoutURL, onPaper } from './knockout.js';
import { buildPdf, layout as printLayout, addBleed, previewSVG, PRINT_BASE, BUILTIN_PRINT_PRESETS, pageSize } from './pdf.js';
import { matchFrame } from './frameMatch.js';
import { patchText, patchFace, PATCH_BASE } from './patch.js';
import { scryfallArts, mpcArts, imageData, toCardImage } from './artfind.js';
import { parseCollection, looksLikeCollection, normName, scryfallCheapest, cardKingdomPrices, ckSearchUrl, tcgMassEntry, fetchCollectionLink, linkToDownload } from './collection.js';
import { chat, CHAT_MODELS, DECK_SYSTEM, JUDGE_SYSTEM, extractDeck } from './chat.js';
import { listen, speak, stopSpeaking, canListen } from './voice.js';
import * as store from './store.js';
import { getText, getJson } from './net.js';
import * as AN from './analysis.js';
import * as LOG from './log.js';
import { findCombos } from './combos.js';
import { saveBlob, saveFiles, readFileAsDataURL, downscale, isNative, configureExport, describeLocation, recentExports, shareRecent, pickWebFolder, forgetWebFolder, canPickFolder, webFolder, safeName, saveQuiet, listDir, readFileURL, deletePath, sharePath } from './files.js';

LOG.installErrorLogging();
LOG.installFetchLogging();
LOG.log('info', 'app', `Azorize started (${Capacitor.isNativePlatform() ? 'Android app' : 'web'})`);
let myImgs = [];   // Print → My images: [{ id, name, img, qty, hash }]

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- dialogs ----------
// Open a dialog so it also closes with the phone's Back button/gesture, a tap outside it, or Esc.
const modalStack = [];
let ignorePop = false;
function openModal(d) {
  if (d.open) return;
  d.showModal(); modalStack.push(d);
  try { history.pushState({ modal: d.id }, ''); } catch { /* ignore */ }
}
function closeModal(d) {
  if (!d.open) return;
  d.close();
}
document.querySelectorAll('dialog').forEach(d => {
  d.addEventListener('close', () => {
    const i = modalStack.lastIndexOf(d); if (i >= 0) modalStack.splice(i, 1);
    if (history.state?.modal === d.id) { ignorePop = true; history.back(); }
  });
  // tap on the dark backdrop (outside the content) closes
  d.addEventListener('click', e => { if (e.target === d) closeModal(d); });
});
// the phone's Back gesture closes only the top window
window.addEventListener('popstate', () => {
  if (ignorePop) { ignorePop = false; return; }
  const top = modalStack.pop() || [...document.querySelectorAll('dialog[open]')].pop();
  if (top?.open) top.close();
});

// ---------- tap any card picture to see it full size ----------
function zoomSrc(el) {
  if (el.tagName === 'IMG') return el.currentSrc || el.src;
  if (el.tagName === 'CANVAS') return el.toDataURL('image/png');
  const svg = el.querySelector?.('svg');
  if (svg) return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.outerHTML);
  const m = getComputedStyle(el).backgroundImage.match(/url\(["']?(.*?)["']?\)/);
  return m ? m[1] : null;
}
document.addEventListener('click', e => {
  const el = e.target.closest('.zoomable'); if (!el) return;
  const src = zoomSrc(el); if (!src) return;
  const z = $('#zoomDlg'); $('#zoomImg').src = src; z.classList.remove('big'); openModal(z);
});
onTap($('#zoomX'), () => closeModal($('#zoomDlg')));
// Android Back: close the top window, else go to the previous tab, else leave the app
import('@capacitor/app').then(({ App }) => {
  if (!Capacitor.isNativePlatform()) return;
  App.addListener('backButton', () => {
    const top = modalStack[modalStack.length - 1] || [...document.querySelectorAll('dialog[open]')].pop();
    if (top?.open) { top.close(); return; }
    if (document.querySelector('.zoom-dlg[open]')) return;
    const prev = tabTrail.pop();
    if (prev) { showTab(prev, { fromBack: true }); return; }
    const cur = document.querySelector('.tab.active')?.id;
    if (cur && cur !== 'tab-home') { showTab('home', { fromBack: true }); return; }
    App.minimizeApp();
  });
}).catch(() => {});
$('#zoomDlg').addEventListener('click', e => { if (e.target.classList.contains('zoom-wrap')) closeModal($('#zoomDlg')); });
$('#zoomFit').addEventListener('click', () => { const z = $('#zoomDlg'); z.classList.toggle('big'); $('#zoomFit').textContent = z.classList.contains('big') ? 'Fit to screen' : 'Actual size'; });
// close on finger-up so a tap never needs repeating
function onTap(el, fn) {
  let handled = false;
  el.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') { handled = true; e.preventDefault(); fn(); setTimeout(() => { handled = false; }, 400); } });
  el.addEventListener('click', () => { if (!handled) fn(); });
}

// ---------- state ----------
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('storage', e); } },
};
const settings = Object.assign({
  apiKey: '', serverBase: '', token: '', provider: 'gemini', openaiKey: '', openrouterKey: '', oaModel: 'gpt-image-2', orModel: '', model: MODELS[0].id, stylePrompt: '', concurrency: 2,
  duplex: true, backMode: 'all', marks: true, gap: 0, offX: 0, offY: 0, includeSide: false,
  exportMode: '', exportFolder: 'Azorize', cvFormat: 'images', imageType: 'png', autoSaveArt: true,
  cvIgnoreFlavor: true, cvIgnoreReminder: true, cvMismatchMode: 'patch',
  patchStyle: {}, patchAutoApply: true, patchReminder: true, patchFlavor: true,
  aiBudget: 10, imageSize: '1K', thinking: 'minimal', useBatch: true, fixRetries: 2,
}, LS.get('settings', {}));
if (!settings.exportMode) settings.exportMode = isNative() ? 'documents' : 'download';
configureExport(settings);
compareOpts.ignoreFlavor = settings.cvIgnoreFlavor; compareOpts.ignoreReminder = settings.cvIgnoreReminder;
geminiOptions.imageSize = settings.imageSize; geminiOptions.thinking = settings.thinking;
const saveSettings = () => { LS.set('settings', settings); configureExport(settings); geminiOptions.imageSize = settings.imageSize; geminiOptions.thinking = settings.thinking; };

let frame = { ...DEFAULT_FRAME, ...LS.get('frame-v1', {}) };
let frameVer = 0;
let deck = LS.get('deck-v1', []);          // [{ key, entry, card }]
let extras = LS.get('extras', {});         // artKey -> direction text
let styleRef = null;                       // data URL
let backImage = null;                      // data URL
let conn = { useServer: false, base: '', ok: false, label: 'Checking…' };
let stopFlag = false;
let studio = { base: '', info: null };     // the Docker server, if one answered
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
async function getArt(key, version = null) {
  const rec = await store.get(key);
  if (!rec || !rec.versions?.length) return { url: null, rec: null };
  const i = version == null ? (rec.cur ?? rec.versions.length - 1) : version % rec.versions.length;
  return { url: rec.versions[i], rec };
}
// ---------- art versions: keep the first image forever, and save every new one as a file ----------
const stamp = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}`; };
const artFileName = (name, face, kind) => `${safeName(name || 'card')}${face ? ' (back)' : ''} - ${kind} ${stamp()}.jpg`;
const artFolder = () => `Art/${safeName(projCur?.name || 'Unsaved project')}`;
async function addArtVersion(key, img, { name = '', face = 0, kind = 'generated', autosave = true } = {}) {
  const rec = (await store.get(key)) || { versions: [], cur: 0 };
  if (name) rec.name = name;
  if (!rec.original) rec.original = rec.versions[0] || img;   // the first art this card ever had
  if (!rec.originalAt) rec.originalAt = Date.now();
  rec.versions.push(img); if (rec.versions.length > 4) rec.versions.shift();
  rec.cur = rec.versions.length - 1;
  await store.set(key, rec);
  if (autosave && settings.autoSaveArt !== false) autoSaveArt(img, artFileName(name, face, kind));
  return rec;
}
let autoSaveWarned = false;
async function autoSaveArt(dataUrl, fileName) {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const where = await saveQuiet(fileName, blob, artFolder());
    if (where) LOG.log('info', 'files', `Saved ${fileName} to ${where}`);
    else if (!autoSaveWarned) { autoSaveWarned = true; LOG.log('warn', 'files', 'Art is not being saved as files: in the web version, pick a folder in Settings → Saving files (Chrome or Edge on a computer), or use “Save all art” in Art.'); }
  } catch (e) { LOG.log('warn', 'files', `Could not save ${fileName}: ${e.message}`); }
}
// per-card frame tweaks: { "<card id>:<face>": { ...only the settings that differ } }
let cardFrames = LS.get('frame-card-v1', {});
const cardFrameKey = (card, fi) => `${card.oracle_id || card.id}:${fi}`;
const frameFor = (item, fi) => ({ ...frame, ...(cardFrames[cardFrameKey(item.card, fi)] || {}) });
function renderFaceURL(item, fi, { scale = 1, type = 'image/jpeg', q = 0.92, version = null, artFilter = null } = {}) {
  return serialized(async () => {
    await ensureFonts();
    const key = artKey(item.card, fi);
    const printImg = fi === 0 && item.printMode === 'image' ? await store.get(printKey(item.card)) : null;
    if (printImg) {
      const im = await new Promise(res => { const i2 = new Image(); i2.onload = () => res(i2); i2.onerror = () => res(null); i2.src = printImg; });
      canvas.width = W; canvas.height = H;
      const cx = canvas.getContext('2d'); cx.fillStyle = '#000'; cx.fillRect(0, 0, W, H);
      if (im) cx.drawImage(im, 0, 0, W, H);
      stampProxy(canvas);
    } else {
      let { url } = await getArt(key, version);
      if (url && artFilter) url = await artFilter(url);
      const fr = frameFor(item, fi);
      await loadFonts(fr.titleFont, fr.bodyFont, fr.typeFont);
      await renderFace(canvas, { face: item.card.faces[fi], card: item.card, art: url, faceIndex: fi, frame: fr, reskin: item.reskin?.[fi] || '' });
    }
    if (scale === 1) return canvas.toDataURL(type, q);
    const c = document.createElement('canvas');
    c.width = Math.round(W * scale); c.height = Math.round(H * scale);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  });
}
const printKey = card => `print:${card.oracle_id || card.id}`;
const usesImage = (item, fi) => fi === 0 && item.printMode === 'image';
function renderBackURL() {
  return serialized(async () => { await ensureFonts(); await renderBack(canvas, backImage); return canvas.toDataURL('image/jpeg', 0.92); });
}
async function thumbFor(item, fi) {
  const key = artKey(item.card, fi);
  const rec = await store.get(key);
  const tk = `${key}#${rec ? rec.cur : 'none'}#${rec?.versions?.length || 0}#f${frameVer}#${usesImage(item, fi) ? 'img' + (item.printVer || 0) : 'fr'}#${item.reskin?.[fi] || ''}`;
  if (!thumbs.has(tk)) thumbs.set(tk, await renderFaceURL(item, fi, { scale: 0.42 }));
  return thumbs.get(tk);
}

// ---------- modes and sections ----------
// Home picks a mode; inside a mode the pills switch sections and the bottom bar switches modes.
const MODES = {
  build: { label: 'Build', sections: [['ai-deck', 'AI builder'], ['deck', 'Deck list'], ['analysis', 'Analysis']] },
  create: { label: 'Create', sections: [['art', 'Art'], ['style', 'Style'], ['frame', 'Frame'], ['maker', 'Single card'], ['convert', 'Convert']] },
  print: { label: 'Print', sections: [['print', 'Print']] },
  collection: { label: 'Collection', sections: [['collection', 'Collection']] },
  judge: { label: 'Judge', sections: [['ai-judge', 'Rules judge']] },
};
const PAGE_CLEAR_KEYS = new Set(['ai-deck', 'deck', 'analysis', 'art', 'style', 'frame', 'maker', 'convert', 'print', 'collection', 'ai-judge', 'console']);
const SECTION_MODE = {};
for (const [m, d] of Object.entries(MODES)) for (const [k] of d.sections) SECTION_MODE[k] = m;
let aiSub = 'deck';
const navMem = LS.get('nav-v1', {});      // last section per mode, and the last place worked in
function goMode(m) { showTab(navMem[m] && SECTION_MODE[navMem[m]] === m ? navMem[m] : MODES[m].sections[0][0]); }
function curKey() {
  const t = document.querySelector('.tab.active')?.id?.replace('tab-', '');
  return t === 'ai' ? 'ai-' + aiSub : t;
}
function updateChrome(key) {
  const mode = SECTION_MODE[key] || null;
  const home = key === 'home';
  document.body.dataset.mode = mode || (key === 'settings' || key === 'console' ? 'settings' : 'home');
  $('#modeHeader').hidden = home; $('#modeBar').hidden = home || key === 'settings' || key === 'console';
  $('#hdrMode').textContent = mode ? MODES[mode].label : key === 'settings' ? 'Settings' : key === 'console' ? 'Console' : '';
  $('#clearPage').hidden = !PAGE_CLEAR_KEYS.has(key);
  try { $('#hdrProject').textContent = projCur?.name || 'Untitled'; } catch { /* projects not set up yet */ }
  const secs = mode ? MODES[mode].sections : [];
  $('#modePills').hidden = secs.length < 2;
  $('#modePills').innerHTML = secs.length < 2 ? '' : secs.map(([k, l]) => `<button role="tab" data-sec="${k}" class="${k === key ? 'on' : ''}" aria-selected="${k === key}">${l}</button>`).join('');
  document.querySelectorAll('#modeBar [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  if (mode) { navMem[mode] = key; navMem.last = key; LS.set('nav-v1', navMem); }
}
$('#modePills').addEventListener('click', e => { const b = e.target.closest('[data-sec]'); if (b) showTab(b.dataset.sec); });
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => goMode(b.dataset.mode)));
document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.go)));
$('#goHome').addEventListener('click', () => showTab('home'));
$('#goSettings').addEventListener('click', () => showTab('settings'));
$('#homeContinue').addEventListener('click', () => showTab(deck.length ? (navMem.last || 'art') : 'deck'));
function renderHome() {
  $('#hcName').textContent = projCur?.name || (deck.length ? 'Untitled (not saved)' : 'New project');
  const n = deck.reduce((t, d) => t + d.entry.qty, 0);
  const need = coll.sources.length ? deck.reduce((t, d) => t + needOf(d), 0) : null;
  $('#hcSub').textContent = deck.length ? `${n} cards${need != null ? ` · need ${need}` : ''}` : 'Start by pasting a decklist';
}
const tabTrail = [];   // places visited, for the Android Back button
function showTab(t, { fromBack = false } = {}) {
  if (t === 'ai') t = 'ai-' + aiSub;
  const cur = curKey();
  if (!fromBack && cur && cur !== t) { tabTrail.push(cur); if (tabTrail.length > 30) tabTrail.shift(); }
  if (t.startsWith('ai-')) { aiSub = t.slice(3); setAiSub(aiSub); }
  const sec = t.startsWith('ai-') ? 'ai' : t;
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + sec));
  updateChrome(t);
  try { if (t === 'print') renderPrintUI(); if (t === 'home') renderHome(); if (t === 'maker') mkLater(); if (t === 'analysis') renderAnalysis(); if (t === 'console') { LOG.markSeen(); renderConsole(); } } catch (e) { if (t === 'analysis') console.error(e); }
  if (t === 'art') renderGrid();
  if (t === 'frame') initFramePreview();
  if (t === 'convert') { renderCvList(); refreshExportUI(); }
  if (t === 'settings') refreshExportUI();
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
  studio = { base, info: s };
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
    const prev = new Map(deck.map(d => [d.card.oracle_id || d.key, d]));
    deck = entries.filter(e => found.has(e.name.toLowerCase())).map(e => {
      const card = found.get(e.name.toLowerCase());
      const old = prev.get(card.oracle_id || e.name.toLowerCase());
      return { key: e.name.toLowerCase(), entry: e, card, ...(old?.printMode ? { printMode: old.printMode, printVer: old.printVer } : {}) };
    }).concat([...prev.values()].filter(d => d.custom));   // cards from the card maker stay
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
  try { renderCollection(); } catch { /* not ready yet */ }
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

// ---------- convert tab ----------
let cvFiles = [];
let cv = [];            // converted cards
let cvStop = false;
let cvBusy = false;
let cvBusyProcess = false;
const cvSave = () => store.set('cv-session', cv.map(({ canvas: _c, _building: _b, ...e }) => e)).catch(() => {});
const MODE_LABEL = { patch: 'Patch text (keep original frame)', rebuild: 'Rebuild with Scryfall text', original: 'Keep original (upscaled)', aifix: 'AI-fixed image (API or Gemini app)' };
function urlToCanvas(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => { const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); res(c); };
    im.onerror = () => rej(new Error('Image failed to load'));
    im.src = url;
  });
}
const cvStatus = (m, err) => { const st = $('#cvStatus'); st.textContent = m; st.className = 'status' + (err ? ' err' : ''); };
const bestMode = e => !e.card ? 'original' : (e.score ?? 0) >= 0.95 ? 'original' : (settings.cvMismatchMode || 'patch');
function autoMode(e) { if (e.modeUser) return; const m = bestMode(e); if (m !== e.mode) { e.mode = m; e.result = null; } }
function scoreCv(e) {
  if (!e.card || !e.ocr) { e.score = null; e.missing = []; return; }
  // the text-areas-only reading is shown when it's at least about as good as the whole-card one
  let r = textCompare(e.card, `${e.ocr.top}\n${e.ocr.text}`); e.ocrUse = 'text';
  if (e.ocr.sections && e.ocr.full) { const f = textCompare(e.card, `${e.ocr.top}\n${e.ocr.full}`); if (f.score > r.score + 0.03) { r = f; e.ocrUse = 'full'; } }
  e.score = r.score; e.missing = r.missing.slice(0, 30);
}

// ---------- duplicate detection for Convert ----------
async function fileHash(file) {
  try { const b = await crypto.subtle.digest('SHA-256', await file.arrayBuffer()); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
  catch { return `${file.name}:${file.size}`; }
}
// Card fingerprints for duplicate checks: small blurred grayscale thumbnails of the whole card,
// its name bar and its text box, compared with a few pixels of shift allowed (crops from
// different scans never line up exactly). Two crops only count as the same card when all three match.
function thumbGray(src, sx, sy, sw, sh, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.filter = 'blur(0.6px)';
  x.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data; const g = new Array(w * h);
  let mean = 0;
  for (let i = 0, j = 0; i < d.length; i += 4, j++) { g[j] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114; mean += g[j]; }
  mean /= g.length; let sd = 0; for (const v of g) sd += (v - mean) ** 2; sd = Math.sqrt(sd / g.length) || 1;
  return { w, h, px: g.map(v => Math.max(-127, Math.min(127, Math.round((v - mean) / sd * 40)))) };   // brightness/contrast-neutral
}
function dHash(src) {
  const W = src.naturalWidth || src.width, H = src.naturalHeight || src.height;
  return {
    v: 2,
    full: thumbGray(src, 0, 0, W, H, 30, 42),
    name: thumbGray(src, W * 0.04, H * 0.025, W * 0.92, H * 0.095, 72, 8),
    text: thumbGray(src, W * 0.06, H * 0.6, W * 0.88, H * 0.3, 44, 16),
  };
}
// mean absolute difference (0–1), best over small shifts
function thumbDiff(a, b, shift = 2) {
  if (!a || !b || a.w !== b.w || a.h !== b.h) return 1;
  let best = Infinity;
  for (let dy = -shift; dy <= shift; dy++) for (let dx = -shift; dx <= shift; dx++) {
    let sum = 0, n = 0;
    for (let y = Math.max(0, dy); y < Math.min(a.h, a.h + dy); y++) for (let x = Math.max(0, dx); x < Math.min(a.w, a.w + dx); x++) { sum += Math.abs(a.px[y * a.w + x] - b.px[(y - dy) * b.w + (x - dx)]); n++; }
    if (n) best = Math.min(best, sum / n / 80);
  }
  return best;
}
const DUP = { full: 0.035, name: 0.12, text: 0.12 };   // only true copies: the same scan of the same card
const sameCard = (a, b) => !!(a?.v === 2 && b?.v === 2) && thumbDiff(a.full, b.full) <= DUP.full && thumbDiff(a.name, b.name, 3) <= DUP.name && thumbDiff(a.text, b.text) <= DUP.text;
const loadImg = src => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });

$('#cvFiles').addEventListener('change', e => {
  cvFiles = [...e.target.files];
  $('#cvFileNames').textContent = cvFiles.map(f => f.name).join(', ');
  $('#cvSplit').disabled = !cvFiles.length;
});
let cvPageCache = { sig: '', pages: [] };
$('#cvSplit').addEventListener('click', async () => {
  if (cvBusy) return;
  cvBusy = true; $('#cvSplit').disabled = true; cvStop = false;
  const rows = +$('#cvRows').value, cols = +$('#cvCols').value, bleed = +$('#cvBleed').value, dpi = +$('#cvDpi').value, edge = +$('#cvEdge').value;
  const pagesBox = $('#cvPages'); pagesBox.innerHTML = '';
  let added = 0; const warns = [];
  try {
    // reuse already-rendered pages so changing the grid/edge settings re-splits instantly
    const skipDup = $('#cvSkipDup').checked;
    let dupFiles = 0, dupCards = 0;
    let files = cvFiles;
    if (skipDup) {
      const seenF = new Set(); files = [];
      for (const f of cvFiles) { const h = await fileHash(f); if (seenF.has(h)) { dupFiles++; LOG.log('info', 'convert', `Skipped duplicate file: ${f.name}`); continue; } seenF.add(h); files.push(f); }
    }
    const sig = files.map(f => `${f.name}:${f.size}:${f.lastModified}`).join('|') + `@${dpi}`;
    if (cvPageCache.sig !== sig) {
      const pages = [];
      for (const file of files) pages.push(...await loadPages(file, { dpi, onProgress: m => cvStatus(m) }));
      cvPageCache = { sig, pages };
    }
    const labels = new Set(cvPageCache.pages.map(pg => pg.label));
    const before = cv.length;
    cv = cv.filter(e => !labels.has(e.source));   // re-splitting replaces cards from the same pages
    const replaced = before - cv.length;
    if (skipDup) for (const e of cv) if (e.hash?.v !== 2) { try { e.hash = dHash(await loadImg(e.img)); } catch { /* unreadable */ } }
    for (const page of cvPageCache.pages) {
      const grid = detectGrid(page.canvas, { rows, cols, dpi: page.dpi, bleed, edge });
      if (grid.warn) warns.push(`${page.label}: ${grid.warn}`);
      const th = document.createElement('canvas');
      const sc = 170 / page.canvas.height;
      th.width = page.canvas.width * sc; th.height = 170;
      const tc = th.getContext('2d'); tc.drawImage(page.canvas, 0, 0, th.width, th.height);
      tc.strokeStyle = '#e0457b'; tc.lineWidth = 1.5;
      grid.cells.forEach(c => tc.strokeRect(c.x * sc, c.y * sc, c.w * sc, c.h * sc));
      th.title = `${page.label} — ${grid.rows}×${grid.cols}`;
      pagesBox.appendChild(th);
      for (const cell of grid.cells) {
        const crop = cropCell(page, cell, bleed);
        const hash = dHash(crop);
        if (skipDup) {
          const twin = cv.find(x => sameCard(x.hash, hash));
          if (twin) { dupCards++; LOG.log('info', 'convert', `Skipped duplicate card on ${page.label} (same as ${twin.card?.name || twin.name || 'a card from ' + twin.source})`); continue; }
        }
        cvStatus(`Upscaling card ${added + 1} (${page.label})…`);
        const up = await upscaleCard(crop);
        cv.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), img: up.toDataURL('image/jpeg', 0.93), source: page.label, hash,
          name: '', card: null, score: null, mode: 'original', crop: 'standard', status: 'new' });
        added++;
      }
    }
    await cvSave(); renderCvList();
    const dups = [dupFiles && `${dupFiles} duplicate file${dupFiles > 1 ? 's' : ''}`, dupCards && `${dupCards} duplicate card${dupCards > 1 ? 's' : ''}`].filter(Boolean);
    cvStatus(`Split ${added} card(s) from ${files.length} file(s)${replaced ? ` (replaced ${replaced} from an earlier split)` : ''}.${dups.length ? ` Skipped ${dups.join(', ')}.` : ''} Pink boxes show each crop — change Edge adjust and split again if a border is cut.${warns.length ? '\n' + warns.join('\n') : ''}`, warns.length > 0);
    if ($('#cvAutoRead').checked && added) await cvReadAll();
  } catch (err) { cvStatus('Could not split: ' + err.message, true); }
  finally { cvBusy = false; $('#cvSplit').disabled = !cvFiles.length; }
});
$('#cvClear').addEventListener('click', () => { cvPageCache = { sig: '', pages: [] }; });

function cvTile(e) {
  const miss = e.missing?.length ? ` title="Not found on the card: ${esc(e.missing.join(', '))}"` : '';
  const scoreBadge = e.score == null ? '' : e.score >= 0.95
    ? `<span class="badge ok"${miss}>Text ${Math.round(e.score * 100)}% ✓ matches</span>`
    : e.score >= 0.8 ? `<span class="badge warn"${miss}>Text ${Math.round(e.score * 100)}% — check</span>`
    : `<span class="badge bad"${miss}>Text ${Math.round(e.score * 100)}% — differs</span>`;
  const missLine = e.score != null && e.score < 0.95 && e.missing?.length ? `<div class="hint small miss">Missing or different: ${esc(e.missing.slice(0, 8).join(', '))}${e.missing.length > 8 ? '…' : ''}</div>` : '';
  const fixBadge = e.fixScore == null ? '' : `<span class="badge ${e.fixScore >= 0.9 ? 'ok' : 'warn'}">AI fix ${Math.round(e.fixScore * 100)}%</span>`;
  const st = e.status === 'reading' ? '<span class="badge">Reading…</span>' : e.status === 'fixing' ? '<span class="badge">AI fixing…</span>'
    : e.err ? `<span class="badge bad" title="${esc(e.err)}">${esc(e.err.slice(0, 40))}</span>` : '';
  return `<div class="cv-item ${e.card ? '' : 'bad'}" data-id="${e.id}">
    <img src="${e.result || e.img}" alt="${esc(e.name || 'card')}" data-act="open" title="Open: compare text and preview" />
    <div class="side">
      <input value="${esc(e.card ? e.card.name : e.name)}" list="cvNames" data-act="name" placeholder="Card name" aria-label="Card name" />
      <div class="badges">${e.card ? `<a class="badge ok" href="${esc(e.card.scryfall_uri)}" target="_blank" rel="noopener">✓ Scryfall</a>` : (e.status === 'done' ? '<span class="badge bad">Not matched — type the name</span>' : '')}${scoreBadge}${fixBadge}${e.result ? '<span class="badge ok">Processed</span>' : ''}${e.result && e.mode === 'patch' ? (e.patchState === 'nobox' ? '<span class="badge bad" title="Open the card and set the text area">Text box not found</span>' : e.patchState === 'check' ? `<span class="badge warn" title="${esc(e.patchNote || '')}">Patched — check ${Math.round((e.patchScore || 0) * 100)}%</span>` : `<span class="badge ok">Patched ${Math.round((e.patchScore || 0) * 100)}%</span>`) : ''}${e.geminiPending ? '<span class="badge gem">Waiting for Gemini</span>' : ''}${e.batchPending ? '<span class="badge gem">In half-price batch</span>' : ''}${e.fixNote ? `<span class="badge ${e.fixScore >= 0.95 ? 'ok' : 'warn'}" title="${esc(e.fixNote)}">${e.fixScore >= 0.95 ? 'AI fix ✓' : 'AI fix → Patch'}</span>` : ''}${e.fixedBy === 'gemini-app' ? '<span class="badge gem">Fixed in Gemini</span>' : ''}${st}</div>${missLine}
      <select data-act="mode">${Object.entries(MODE_LABEL).map(([k, v]) => `<option value="${k}" ${e.mode === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <select data-act="crop" ${e.mode === 'rebuild' ? '' : 'hidden'}>${Object.entries(ART_CROPS).map(([k, v]) => `<option value="${k}" ${e.crop === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
      <div class="mini"><button class="btn ghost" data-act="open">Compare</button><button class="btn ghost" data-act="read">Re-read</button><button class="btn ghost" data-act="gemini" title="Fix the text in the Gemini app">Gemini</button><button class="btn ghost" data-act="match" title="Make a Frame preset from this card's border and colors">Match frame</button></div>
    </div>
    <button class="x" data-act="remove" aria-label="Remove card">×</button>
  </div>`;
}
function cvRepeats() {
  const seen = new Set(), rep = [];
  for (const e of cv) { if (!e.card) continue; const k = e.card.name.toLowerCase(); if (seen.has(k)) rep.push(e); else seen.add(k); }
  return rep;
}
function renderCvList() {
  $('#cvList').innerHTML = cv.length ? cv.map(cvTile).join('') : '<p class="hint">No converted cards yet.</p>';
  const n = cvRepeats().length;
  $('#cvDedupe').hidden = !n; $('#cvDedupe').textContent = `Remove repeats (${n})`;
}
$('#cvDedupe').addEventListener('click', async () => {
  const rep = cvRepeats(); if (!rep.length) return;
  if (!confirm(`Remove ${rep.length} card${rep.length > 1 ? 's' : ''} matched to a name that's already in the list? The first copy of each stays.\n\n${[...new Set(rep.map(e => e.card.name))].join('\n')}`)) return;
  const drop = new Set(rep.map(e => e.id)); cv = cv.filter(e => !drop.has(e.id));
  LOG.log('info', 'convert', `Removed ${rep.length} repeated card(s)`);
  await cvSave(); renderCvList();
});
function updateCvTile(e) {
  const el = document.querySelector(`.cv-item[data-id="${e.id}"]`);
  if (el) el.outerHTML = cvTile(e);
  const n = cvRepeats().length; $('#cvDedupe').hidden = !n; $('#cvDedupe').textContent = `Remove repeats (${n})`;
}
async function cvReadOne(e) {
  e.status = 'reading'; e.err = null; updateCvTile(e);
  try {
    const c = await urlToCanvas(e.img);
    e.ocr = await readCard(c);
    if (!e.card) {
      const { card } = await identify(e.ocr);
      if (card) { e.card = card; e.name = card.name; }
    }
    scoreCv(e);
    autoMode(e);
  } catch (err) { e.err = 'Read failed: ' + err.message; }
  e.status = 'done'; e.result = null; updateCvTile(e);
}
async function cvReadAll() {
  cvStop = false; $('#cvStop').hidden = false;
  const todo = cv.filter(e => e.status !== 'done');
  let n = 0;
  for (const e of todo) {
    if (cvStop) break;
    cvStatus(`Reading card ${++n} of ${todo.length} on this device…`);
    await cvReadOne(e);
    if (n % 5 === 0) cvSave();
  }
  await cvSave();
  $('#cvStop').hidden = !cvBusyProcess;
  const matched = cv.filter(e => e.card).length, differs = cv.filter(e => e.card && e.score < 0.95).length;
  cvStatus(`${matched} of ${cv.length} matched on Scryfall. ${differs ? `${differs} don't fully match Scryfall's text and are set to ${MODE_LABEL[settings.cvMismatchMode || 'patch']}.` : 'All text matches.'} ${cv.length - matched ? `${cv.length - matched} need a name typed in.` : ''}`);
  terminateOcr();
}
$('#cvStop').addEventListener('click', () => { cvStop = true; });
$('#cvClear').addEventListener('click', async () => {
  if (cv.length && !confirm('Remove all converted cards from this list? Cards already added to your deck stay.')) return;
  cv = []; await cvSave(); renderCvList(); $('#cvPages').innerHTML = ''; cvStatus('');
});
$('#cvModeAll').addEventListener('change', e => {
  const v = e.target.value; if (!v) return;
  cv.forEach(x => { x.modeUser = v !== 'auto'; x.mode = v === 'auto' ? bestMode(x) : v; x.result = null; });
  e.target.value = ''; cvSave(); renderCvList();
});
$('#cvIgnoreFlavor').checked = settings.cvIgnoreFlavor;
$('#cvIgnoreReminder').checked = settings.cvIgnoreReminder;
function cvRescore() {
  compareOpts.ignoreFlavor = settings.cvIgnoreFlavor; compareOpts.ignoreReminder = settings.cvIgnoreReminder;
  cv.forEach(e => { scoreCv(e); autoMode(e); });
  cvSave(); renderCvList();
  if (cvvDlg.open) renderCvView();
  const differs = cv.filter(e => e.card && e.score < 0.95).length;
  if (cv.length) cvStatus(`Rescored: ${differs} card(s) don't fully match Scryfall${settings.cvIgnoreReminder ? ' (reminder text ignored)' : ''}${settings.cvIgnoreFlavor ? '' : ', flavor text counted'}.`);
}
$('#cvIgnoreFlavor').addEventListener('change', e => { settings.cvIgnoreFlavor = e.target.checked; saveSettings(); cvRescore(); });
$('#cvIgnoreReminder').addEventListener('change', e => { settings.cvIgnoreReminder = e.target.checked; saveSettings(); cvRescore(); });
let cvAcTimer;
$('#cvList').addEventListener('input', ev => {
  if (ev.target.dataset.act !== 'name') return;
  clearTimeout(cvAcTimer);
  const q = ev.target.value;
  cvAcTimer = setTimeout(async () => { try { $('#cvNames').innerHTML = (await autocomplete(q)).map(n => `<option value="${esc(n)}">`).join(''); } catch { /* offline */ } }, 250);
});
async function cvSetName(e, name) {
  e.name = name.trim();
  e.card = e.name ? (await exactCard(e.name)) || (await fuzzyCard(e.name)) : null;
  scoreCv(e); e.status = 'done'; e.result = null;
  if (e.card) { e.name = e.card.name; autoMode(e); }
}
function cvSetMode(e, mode) { e.mode = mode; e.modeUser = true; e.result = null; e.patchChecked = null; }
function cvSetCrop(e, crop) { e.crop = crop; e.result = null; }
$('#cvList').addEventListener('change', async ev => {
  const el = ev.target, item = el.closest('.cv-item'); if (!item) return;
  const e = cv.find(x => x.id === item.dataset.id); if (!e) return;
  const act = el.dataset.act;
  if (act === 'name') await cvSetName(e, el.value);
  if (act === 'mode') cvSetMode(e, el.value);
  if (act === 'crop') cvSetCrop(e, el.value);
  cvSave(); updateCvTile(e);
});
$('#cvList').addEventListener('click', async ev => {
  const el = ev.target.closest('[data-act]'); if (!el || !['open', 'read', 'remove', 'match', 'gemini'].includes(el.dataset.act)) return;
  const e = cv.find(x => x.id === el.closest('.cv-item').dataset.id); if (!e) return;
  if (el.dataset.act === 'open') { openCvView(cv.indexOf(e)); return; }
  if (el.dataset.act === 'gemini') { openCvView(cv.indexOf(e)); sendToGemini(e); return; }
  if (el.dataset.act === 'match') {
    const name = await matchAndSave(await urlToCanvas(e.img), `Matched · ${e.card?.name || e.source || 'card'}`);
    if (name) {
      cv.forEach(x => { if (x.mode === 'rebuild') x.result = null; });
      renderCvList();
      cvStatus(`Saved frame preset “${name}” and switched to it. Cards set to Rebuild now use it — tap “Show result” to compare, or fine-tune it on the Frame tab.`);
    }
    return;
  }
  if (el.dataset.act === 'remove') { cv = cv.filter(x => x !== e); cvSave(); renderCvList(); return; }
  if (el.dataset.act === 'read') { e.card = null; await cvReadOne(e); cvSave(); terminateOcr(); return; }
});

// The finished card image for one converted entry (W×H data URL).
async function cvOutput(e, { stamp = true, type = 'image/jpeg' } = {}) {
  const q = type === 'image/png' ? undefined : 0.93;
  if (e.mode === 'patch') {
    if (!e.card) throw new Error('Needs a Scryfall match to patch the text');
    const face = e.card.faces[0];
    const src = await urlToCanvas(e.img);
    const style = patchStyleOf(e);
    const res = await patchText(src, face, frame, { override: e.patchArea ? { box: e.patchArea } : null, name: e.patchName !== false, type: e.patchType !== false, style, text: e.patchText });
    e.patchAuto = res.auto || e.patchAuto || null;
    e.patchRegions = res.regions;
    if (!res.ok) {
      // never swap the frame: keep the card as it was and ask for the text area
      e.patchState = 'nobox'; e.patchNote = res.report; e.patchScore = null; e.patchExtras = [];
      const c = await urlToCanvas(e.img); if (stamp) stampProxy(c);
      return c.toDataURL(type, q);
    }
    const key = `${frameVer}|${JSON.stringify(e.patchArea || null)}|${e.patchName !== false}|${e.patchType !== false}|${JSON.stringify(style)}|${JSON.stringify(e.patchText || null)}`;
    if (e.patchChecked !== key) {
      // check only what was patched: read those areas back and compare with Scryfall
      const rg = res.regions;
      const read = [await readRegion(res.canvas, rg.name), await readRegion(res.canvas, rg.type), await readRegion(res.canvas, rg.box)].join('\n');
      const wf = res.face; // what was actually written (edits + reminder/flavor choices)
      const want = { ...e.card, faces: [{ ...wf, name: rg.name ? wf.name : '', type_line: rg.type ? wf.type_line : '' }] };
      e.patchRead = read;
      e.patchScore = textMatch(want, read);
      e.patchExtras = textExtras(want, read);
      e.patchChecked = key;
      terminateOcr();
    }
    const leftovers = e.patchExtras || [];
    e.patchState = e.patchScore >= 0.9 && leftovers.length <= 2 ? 'ok' : 'check';
    const like = e.patchText && Object.keys(e.patchText).length ? 'your text' : 'Scryfall';
    e.patchNote = e.patchState === 'ok'
      ? `${res.report} Patched text reads ${Math.round(e.patchScore * 100)}% like ${like}.`
      : `Patched, but please check it: the new text reads ${Math.round(e.patchScore * 100)}% like ${like}${leftovers.length ? `, and some old words may still show (${leftovers.slice(0, 5).join(', ')})` : ''}. Adjust the text area below if part of the old text was missed.`;
    if (stamp) stampProxy(res.canvas);
    return res.canvas.toDataURL(type, q);
  }
  if (e.mode === 'rebuild') {
    if (!e.card) throw new Error('Needs a Scryfall match to rebuild');
    const src = await urlToCanvas(e.img);
    const c = ART_CROPS[e.crop] || ART_CROPS.standard;
    const art = await upscaleRegion(src, { x: c.x * src.width, y: c.y * src.height, w: c.w * src.width, h: c.h * src.height });
    const artUrl = art.toDataURL('image/jpeg', 0.92);
    return serialized(async () => {
      await ensureFonts();
      await renderFace(canvas, { face: e.card.faces[0], card: e.card, art: artUrl, faceIndex: 0, frame });
      return canvas.toDataURL(type, q);
    });
  }
  let base = e.img;
  if (e.mode === 'aifix') {
    if (!e.card) throw new Error('Needs a Scryfall match to fix the text');
    if (!e.fixed) await cvAiFix(e);
    base = e.fixed;
  }
  const c = await urlToCanvas(base);
  if (stamp) stampProxy(c);
  return c.toDataURL(type, q);
}
function fixPromptFor(e) {
  let p = fixPrompt(e.card.faces[0], { reminder: frame.showReminder !== false, flavor: frame.showFlavor !== false });
  if (e.fixMissing?.length) p += `\nThe previous attempt got these words wrong or left them out: ${e.fixMissing.slice(0, 20).join(', ')}. Every word must match the text above exactly.`;
  return p;
}
// After a fixed image arrives: score it, then retry with feedback or fall back to Patch text (free).
async function judgeFix(e) {
  const r = textCompare(e.card, e.fixOcr || '');
  e.fixScore = r.score; e.fixMissing = r.missing;
  if (e.fixScore >= 0.95) { e.fixNote = `AI fix matched Scryfall ${Math.round(e.fixScore * 100)}%${e.fixAttempts > 1 ? ` on try ${e.fixAttempts}` : ''}.`; return 'ok'; }
  if ((e.fixAttempts || 1) <= (settings.fixRetries ?? 2)) return 'retry';
  e.mode = 'patch'; e.result = null; e.patchChecked = null;
  e.fixNote = `AI fix reached only ${Math.round(e.fixScore * 100)}% after ${e.fixAttempts} tries, so this card was switched to Patch text (free, exact text).`;
  return 'fallback';
}
async function cvAiFix(e) {
  const c = await refreshConn();
  if (!c.ok) throw new Error(`Connect an image AI first (${c.label})`);
  e.status = 'fixing'; updateCvTile(e);
  try {
    e.fixAttempts = 0; e.fixMissing = null;
    for (;;) {
      e.fixAttempts++;
      const raw = await generateImage({ prompt: fixPromptFor(e), refImage: e.img }, aiCtx(c));
      const up = await upscaleCard(await urlToCanvas(await toDataUrl(raw)));
      e.fixed = up.toDataURL('image/jpeg', 0.93); e.fixedBy = 'api';
      const ocr = await readCard(up);
      e.fixOcr = `${ocr.top}\n${ocr.text}`;
      const verdict = await judgeFix(e);
      if (verdict !== 'retry') break;
      if (!(await spendGuard(1, 1, false, true))) break;
    }
  } finally { e.status = 'done'; }
}
function useBatchNow() {
  return settings.useBatch && settings.provider === 'gemini' && canBatch(settings.model);
}
async function cvRunFixes(list) {
  const need = list.filter(e => e.mode === 'aifix' && e.card && !e.fixed && !e.batchPending);
  if (!need.length) return true;
  const batch = useBatchNow();
  if (!(await spendGuard(need.length, 1, batch))) return false;
  if (batch) {
    const c = await refreshConn();
    if (!c.ok) { cvStatus(`Connect an image AI first (${c.label})`, true); return false; }
    await submitFixBatch(need, c);
    return true;
  }
  let n = 0;
  for (const e of need) {
    if (cvStop) return false;
    cvStatus(`AI fixing text ${++n} of ${need.length}: ${e.card.name}…`);
    try { await cvAiFix(e); } catch (err) { e.err = err.message; }
    updateCvTile(e);
  }
  await cvSave(); terminateOcr();
  return true;
}
async function submitFixBatch(list, c) {
  const items = list.map(e => {
    e.fixAttempts = (e.fixAttempts || 0) + 1;
    return { key: `${e.id}#${e.fixAttempts}`, prompt: fixPromptFor(e), refImages: [e.img], target: { kind: 'fix', id: e.id } };
  });
  const recs = await submitBatch(items, { model: settings.model, kind: 'fix', ctx: batchCtx(c), label: `${items.length} AI fix${items.length > 1 ? 'es' : ''}` });
  list.forEach(e => { e.batchPending = true; e.status = 'done'; updateCvTile(e); });
  await cvSave();
  cvStatus(`Sent ${items.length} AI fix(es) to Google as a half-price batch (${recs.length} job${recs.length > 1 ? 's' : ''}). They fill in as they finish — usually minutes, at most 24 h. You can close the app.`);
  renderBatchBars(); scheduleBatchPoll(5000);
}
$('#cvAdd').addEventListener('click', async () => {
  const ready = cv.filter(e => e.card);
  if (!ready.length) { cvStatus('No matched cards yet. Read & match, or type names in.', true); return; }
  cvStop = false;
  if (!(await cvRunFixes(ready))) return;
  const lines = [];
  let n = 0;
  for (const e of ready) {
    cvStatus(`Adding ${++n} of ${ready.length}: ${e.card.name}`);
    const key = e.card.name.toLowerCase();
    let item = deck.find(d => (d.card.oracle_id || d.key) === (e.card.oracle_id || key));
    if (item) item.entry.qty++;
    else { item = { key, entry: { qty: 1, name: e.card.name, set: null, collector: null, foil: false, section: 'main' }, card: e.card }; deck.push(item); }
    lines.push(`1 ${e.card.name}`);
    if (e.mode === 'rebuild') {
      const src = await urlToCanvas(e.img);
      const c = ART_CROPS[e.crop] || ART_CROPS.standard;
      const art = await upscaleRegion(src, { x: c.x * src.width, y: c.y * src.height, w: c.w * src.width, h: c.h * src.height });
      const ak = artKey(e.card, 0);
      await addArtVersion(ak, art.toDataURL('image/jpeg', 0.92), { name: e.card.name, kind: 'from scan' });
      delete item.printMode;
    } else {
      const img = e.mode === 'aifix' && e.fixed ? e.fixed : e.img;
      await store.set(printKey(e.card), img);
      item.printMode = 'image'; item.printVer = (item.printVer || 0) + 1;
    }
  }
  LS.set('deck-v1', deck);
  const t = $('#deckText');
  t.value = (t.value.trim() ? t.value.trim() + '\n' : '') + '\n// Converted cards\n' + lines.join('\n');
  LS.set('deckText', t.value);
  renderDeckList();
  cvStatus(`Added ${ready.length} card(s) to your deck. They're on the Art tab and in the Print PDF.${cv.length - ready.length ? ` ${cv.length - ready.length} unmatched card(s) were skipped.` : ''}`);
});

// 1 · Process: read & match anything not read yet, run AI fixes, build every finished card.
async function cvProcess({ quiet = false } = {}) {
  if (!cv.length) { cvStatus('Split some sheets first.', true); return false; }
  cvStop = false; cvBusyProcess = true; $('#cvStop').hidden = false; $('#cvProcess').disabled = $('#cvExport').disabled = true;
  try {
    const unread = cv.filter(e => e.status !== 'done' || !e.ocr);
    if (unread.length) await cvReadAll();
    if (cvStop) return false;
    if (!(await cvRunFixes(cv))) return false;
    let n = 0;
    for (const e of cv) {
      if (cvStop) return false;
      cvStatus(`Building finished card ${++n} of ${cv.length}…`);
      if (!e.result && !(e.mode === 'aifix' && e.batchPending && !e.fixed)) {
        try { e.result = await cvOutput(e); e.err = null; }
        catch (err) { e.err = err.message; e.result = await cvOutput({ ...e, mode: 'original' }); }
      }
      updateCvTile(e);
    }
    await cvSave();
    const issues = cv.filter(e => !e.card).length;
    if (!quiet) cvStatus(`Processed ${cv.length} card(s).${issues ? ` ${issues} without a Scryfall match were kept as originals.` : ''} Tap any card to compare its text, then Export.`);
    return true;
  } finally { cvBusyProcess = false; $('#cvStop').hidden = true; $('#cvProcess').disabled = $('#cvExport').disabled = false; }
}
$('#cvProcess').addEventListener('click', () => cvProcess());

// 2 · Export: save the finished cards where ⚙ Settings says.
$('#cvExport').addEventListener('click', async () => {
  if (!cv.length) { cvStatus('Nothing to export yet.', true); return; }
  if (cv.some(e => !e.result) && !(await cvProcess({ quiet: true }))) return;
  $('#cvExport').disabled = true;
  try {
    const png = settings.imageType === 'png';
    const type = png ? 'image/png' : 'image/jpeg', ext = png ? 'png' : 'jpg';
    const now = new Date(), two = v => String(v).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}${two(now.getMinutes())}`;
    const batch = `Converted ${stamp}`;
    let r;
    if (settings.cvFormat === 'pdf') {
      const back0 = P.duplex !== false && P.backMode === 'all' ? await renderBackURL() : null;
      cvStatus('Building PDF…');
      const back = back0 ? await addBleed(back0, P) : null;
      const slots = [];
      for (const e of cv) slots.push({ front: await addBleed(e.result, P), back });
      const { doc } = buildPdf(slots, P);
      r = await saveBlob(doc.output('blob'), `${batch}.pdf`, { title: `${batch}.pdf` });
    } else {
      const files = [];
      let n = 0;
      for (const e of cv) {
        n++;
        cvStatus(`Preparing ${n} of ${cv.length}…`);
        const url = png ? await cvOutput(e, { type }).catch(() => e.result) : e.result;
        const blob = await (await fetch(url)).blob();
        files.push({ name: `${String(n).padStart(3, '0')} ${safeName(e.card?.name || e.name || 'card')}.${ext}`, blob });
      }
      if (settings.cvFormat === 'zip') {
        cvStatus('Zipping…');
        const { default: JSZip } = await import('jszip');
        const zip = new JSZip();
        files.forEach(f => zip.file(f.name, f.blob));
        r = await saveBlob(await zip.generateAsync({ type: 'blob', compression: 'STORE' }), `${batch}.zip`, { title: `${batch}.zip` });
      } else {
        cvStatus(`Saving ${files.length} files…`);
        r = await saveFiles(files, { sub: batch, title: batch });
      }
    }
    cvStatus(`Saved to ${r.where}${settings.cvFormat === 'images' ? ` (${r.count} files)` : ''}. Change where files go in ⚙ Settings › Export & files.`);
    refreshExportUI();
  } catch (err) { cvStatus('Export failed: ' + err.message, true); }
  finally { $('#cvExport').disabled = false; }
});

// ---------- compare view ----------
let cvvIdx = -1, cvvShow = 'original', cvvCmp = 'orig';
const cvvDlg = $('#cvView');
$('#cvvCrop').innerHTML = Object.entries(ART_CROPS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');

let dispSelf = null;   // card whose own name counts the same as "this creature"
function dispTokens(text, { soft = false, self = true } = {}) {
  const str = String(text || '');
  // reminder text = properly paired parentheses only (a stray "(" from a misread is ignored)
  const spans = [];
  if (compareOpts.ignoreReminder) for (const m of str.matchAll(/\([^()]*\)/g)) spans.push([m.index, m.index + m[0].length]);
  const inSpan = i => spans.some(([a2, b2]) => i >= a2 && i < b2);
  const selfSpans = dispSelf && self ? [...str.matchAll(selfPattern(dispSelf))].map(m => [m.index, m.index + m[0].length]) : [];
  const selfAt = i => selfSpans.find(([a2, b2]) => i >= a2 && i < b2);
  const out = [];
  const seenSelf = new Set();
  for (const m of str.matchAll(/\n|[^\s]+/g)) {
    if (m[0] === '\n') { out.push({ nl: true }); continue; }
    const t = m[0], ignored = soft || inSpan(m.index);
    const sp = selfAt(m.index);
    let k = ignored || t.includes('{') ? '' : t.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (sp && !ignored) { k = seenSelf.has(sp) ? '' : 'selfref'; seenSelf.add(sp); }   // the whole phrase counts once
    out.push({ t, k, soft: ignored, self: sp ? selfSpans.indexOf(sp) : -1 });
  }
  return out;
}
// Word-level diff (longest common subsequence on normalised words).
function diffMark(a, b) {
  const A = a.filter(x => x.k), B = b.filter(x => x.k);
  const n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i].k === B[j].k ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i].k === B[j].k) { A[i].same = B[j].same = true; i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
}
const renderTokens = (toks, cls) => {
  // a self-reference phrase ("this creature" / "Ygra") is marked as a whole
  const bad = new Set(toks.filter(x => x.self >= 0 && x.k && !x.same).map(x => x.self));
  return toks.map(x => x.nl ? '\n' : x.soft ? `<span class="dx-soft">${esc(x.t)}</span>`
    : x.self >= 0 ? (bad.has(x.self) ? `<span class="${cls}">${esc(x.t)}</span>` : `<span class="dx-self" title="Counts the same as the card's name / “this card”">${esc(x.t)}</span>`)
    : (x.k && !x.same ? `<span class="${cls}">${esc(x.t)}</span>` : esc(x.t))).join(' ').replace(/ \n /g, '\n');
};

function scryfallBlocks(face) {
  const pt = face.power != null ? `${face.power}/${face.toughness}` : face.loyalty != null ? `Loyalty ${face.loyalty}` : face.defense != null ? `Defense ${face.defense}` : '';
  return [['Name', `${face.name}${face.mana_cost ? '  ' + face.mana_cost : ''}`], ['Type', face.type_line], ['Rules text', face.oracle_text], ['Flavor', face.flavor_text], ['P/T', pt]].filter(([, v]) => v);
}

async function renderCvView() {
  const e = cv[cvvIdx]; if (!e) return;
  $('#cvvTitle').textContent = e.card?.name || e.name || 'Unmatched card';
  $('#cvvPos').textContent = `${cvvIdx + 1} / ${cv.length}`;
  $('#cvvName').value = e.card?.name || e.name || '';
  $('#cvvMode').value = e.mode;
  $('#cvvCrop').value = e.crop || 'standard';
  $('#cvvCropWrap').hidden = e.mode !== 'rebuild';
  $('#cvvPatchBox').hidden = e.mode !== 'patch';
  if (e.mode === 'patch') syncPatchControls(e);
  if (cvvShow === 'result' && e.mode === 'patch' && e.patchNote) { $('#cvvStatus').className = 'status'; $('#cvvStatus').textContent = e.patchNote; }
  $('#cvvLink').hidden = !e.card; if (e.card) $('#cvvLink').href = e.card.scryfall_uri;
  const segFixed = document.querySelector('#cvView [data-show=fixed]'); segFixed.hidden = !e.fixed;
  if (cvvShow === 'fixed' && !e.fixed) cvvShow = 'original';
  document.querySelectorAll('#cvView [data-show]').forEach(b => b.classList.toggle('on', b.dataset.show === cvvShow));
  const pct = v => `${Math.round(v * 100)}%`;
  $('#cvvBadges').innerHTML = (e.card ? '<span class="badge ok">✓ Scryfall match</span>' : '<span class="badge bad">No Scryfall match — type the name</span>') +
    (e.score != null ? `<span class="badge ${e.score >= 0.95 ? 'ok' : e.score >= 0.8 ? 'warn' : 'bad'}">Text ${pct(e.score)}</span>` : '') +
    (e.fixScore != null ? `<span class="badge ${e.fixScore >= 0.95 ? 'ok' : 'warn'}">AI fixed ${pct(e.fixScore)}</span>` : '');
  // text comparison
  $('#cvvCmpTabs').hidden = !e.fixOcr;
  if (!e.fixOcr) cvvCmp = 'orig';
  document.querySelectorAll('#cvvCmpTabs [data-cmp]').forEach(b => b.classList.toggle('on', b.dataset.cmp === cvvCmp));
  const readText = cvvCmp === 'fixed' ? e.fixOcr : e.ocr?.text;
  if (!readText) $('#cvvRead').innerHTML = '<em>Not read yet — tap Re-read text.</em>';
  if (!e.card) $('#cvvSf').innerHTML = '<em>Type the card name above to compare.</em>';
  if (readText && e.card) {
    dispSelf = e.card;
    const blocks = scryfallBlocks(e.card.faces[0]);
    const sfToks = blocks.map(([lab, v]) => ({ lab, toks: dispTokens(v, { soft: lab === 'Flavor' && compareOpts.ignoreFlavor, self: lab !== 'Name' }) }));
    const secs = cvvCmp !== 'fixed' && e.ocr?.sections && e.ocrUse !== 'full'
      ? [['Name', e.ocr.sections.name], ['Type', e.ocr.sections.type], ['Rules text', e.ocr.sections.rules]].filter(([, v]) => v)
      : [['Read from the card', cvvCmp === 'fixed' ? readText : (e.ocr?.full ?? readText)]];
    const rdSecs = secs.map(([lab, v]) => ({ lab, toks: dispTokens(String(v).trim(), { self: lab !== 'Name' }) }));
    diffMark(rdSecs.flatMap(b => b.toks), sfToks.flatMap(b => b.toks));
    $('#cvvRead').innerHTML = rdSecs.map(b => `<span class="lbl2">${b.lab}</span>${renderTokens(b.toks, 'dx-extra')}`).join('');
    $('#cvvSf').innerHTML = sfToks.map(b => `<span class="lbl2">${b.lab}${b.lab === 'Flavor' && compareOpts.ignoreFlavor ? ' — ignored' : ''}</span>${renderTokens(b.toks, 'dx-miss')}`).join('');
    dispSelf = null;
  } else if (readText) $('#cvvRead').textContent = readText.trim();
  // picture
  const img = $('#cvvImg');
  if (cvvShow === 'original') img.src = e.img;
  else if (cvvShow === 'fixed') img.src = e.fixed;
  else {
    if (e.mode === 'aifix' && !e.fixed) { img.src = e.img; $('#cvvStatus').textContent = 'AI fix hasn’t run yet — press Process, or switch Output.'; return; }
    try {
      if (e.mode === 'patch' && !e.result) { $('#cvvStatus').className = 'status'; $('#cvvStatus').textContent = 'Patching and checking the text…'; }
      if (!e.result) { e._building = e._building || cvOutput(e).finally(() => { e._building = null; }); e.result = await e._building; }
      img.src = e.mode === 'patch' && $('#cvvPShow').checked ? await drawAreas(e.result, e.patchRegions) : e.result;
      updateCvTile(e);
      if (e.mode === 'patch') { syncPatchControls(e); $('#cvvStatus').className = 'status' + (e.patchState === 'ok' ? '' : ' err'); $('#cvvStatus').textContent = e.patchNote || ''; }
    }
    catch (err) { $('#cvvStatus').textContent = err.message; img.src = e.img; }
  }
}
// ----- Patch text: manual text area -----
async function drawAreas(url, rg) {
  if (!rg) return url;
  const c = await urlToCanvas(url), x = c.getContext('2d');
  x.lineWidth = 4; x.setLineDash([12, 8]);
  for (const [r, col] of [[rg.box, '#ff3d8b'], [rg.name, '#33b5ff'], [rg.type, '#33b5ff'], [rg.pt, '#ffd23d']]) {
    if (!r) continue; x.strokeStyle = col; x.strokeRect(r.x, r.y, r.w, r.h);
  }
  return c.toDataURL('image/jpeg', 0.9);
}
function patchAreaOf(e) { return e.patchArea || e.patchAuto || { l: 0.07, t: 0.64, r: 0.93, b: 0.92 }; }
function syncPatchControls(e) {
  const a = patchAreaOf(e);
  const set = (id, v) => { $('#cvvP' + id).value = (v * 100).toFixed(1); $('#vP' + id).textContent = `${(v * 100).toFixed(1)}%`; };
  set('l', a.l); set('r', a.r); set('t', a.t); set('b', a.b);
  $('#cvvPName').checked = e.patchName !== false; $('#cvvPType').checked = e.patchType !== false;
  syncPatchStyle(e);
}
let patchTimer;
function patchAreaChanged() {
  const e = cv[cvvIdx]; if (!e) return;
  const v = id => +$('#cvvP' + id).value / 100;
  e.patchArea = { l: v('l'), r: v('r'), t: v('t'), b: Math.max(v('b'), v('t') + 0.05) };
  ['l', 'r', 't', 'b'].forEach(id => { $('#vP' + id).textContent = `${(+$('#cvvP' + id).value).toFixed(1)}%`; });
  e.result = null; clearTimeout(patchTimer);
  patchTimer = setTimeout(() => { cvvShow = 'result'; cvSave(); renderCvView(); }, 350);
}
['l', 'r', 't', 'b'].forEach(id => $('#cvvP' + id).addEventListener('input', patchAreaChanged));
$('#cvvPName').addEventListener('change', ev => { const e = cv[cvvIdx]; e.patchName = ev.target.checked; e.result = null; cvvShow = 'result'; cvSave(); renderCvView(); });
$('#cvvPType').addEventListener('change', ev => { const e = cv[cvvIdx]; e.patchType = ev.target.checked; e.result = null; cvvShow = 'result'; cvSave(); renderCvView(); });
$('#cvvPShow').addEventListener('change', () => { cvvShow = 'result'; renderCvView(); });
$('#cvvPAuto').addEventListener('click', () => { const e = cv[cvvIdx]; e.patchArea = null; e.patchAuto = null; e.result = null; cvvShow = 'result'; cvSave(); renderCvView(); });

// ---------- patch text: text edits and style ----------
// v2 defaults: blank out + dark text. Styles saved before that kept the old texture mode by default.
if (!settings.patchStyleV2) {
  if (settings.patchStyle?.fill === 'keep') delete settings.patchStyle.fill;
  if (settings.patchStyle?.fit === 'fit') delete settings.patchStyle.fit;
  settings.patchStyleV2 = true; saveSettings();
}
// ---------- simple / advanced ----------
function applyAdv() { document.body.classList.toggle('adv-on', !!settings.advanced); $('#advMode').checked = !!settings.advanced; }
$('#advMode').addEventListener('change', e => { settings.advanced = e.target.checked; saveSettings(); applyAdv(); });
applyAdv();

function patchBaseStyle() { return { ...PATCH_BASE, reminder: settings.patchReminder, flavor: settings.patchFlavor }; }
function patchStyleOf(e) {
  return { ...patchBaseStyle(), ...(settings.patchAutoApply ? settings.patchStyle : {}), ...(e.patchStyle || {}) };
}
function invalidatePatches(list = cv) {
  for (const x of list) if (x.mode === 'patch') { x.result = null; x.patchChecked = null; }
  cvSave(); renderCvList();
}
function fillPatchFonts() {
  const builtIn = [...new Map([...TITLE_FONTS, ...BODY_FONTS].map(f => [f.family, f])).values()];
  const opt = f => `<option value="${esc(f)}" style="font-family:'${esc(f)}'">${esc(f)}</option>`;
  const mine = [...customFonts];
  document.querySelectorAll('#cvvPStyle .pfont').forEach(sel => {
    const v = sel.value;
    sel.innerHTML = '<option value="">Card style (Frame tab)</option>' + `<optgroup label="Built-in">${builtIn.map(f => opt(f.family)).join('')}</optgroup>` +
      (mine.length ? `<optgroup label="Your fonts">${mine.map(opt).join('')}</optgroup>` : '');
    sel.value = v;
  });
}
function syncPatchStyle(e) {
  const st = patchStyleOf(e), face = e.card?.faces?.[0];
  fillPatchFonts();
  document.querySelectorAll('#cvvPStyle .pfont').forEach(sel => { sel.value = st[sel.dataset.k] || ''; if (sel.value !== (st[sel.dataset.k] || '')) sel.value = ''; });
  const rng = (id, v, fmt) => { $('#cvvS' + id).value = v; $('#vS' + id).textContent = fmt(v); };
  const px = v => (+v ? `${v}px` : 'auto');
  rng('Text', st.textSize, px); rng('Name', st.nameSize, px); rng('Type', st.typeSize, px);
  rng('Line', st.lineSpacing, v => (+v ? (+v).toFixed(2) : 'auto'));
  $('#cvvSText').disabled = st.fit === 'fill';
  $('#cvvSFit').value = st.fit; $('#cvvSAlign').value = st.align || '';
  const isHex = /^#/.test(st.color || '');
  $('#cvvSColorMode').value = isHex ? 'mine' : st.color === 'match' ? 'match' : ''; if (isHex) $('#cvvSColor').value = st.color;
  $('#cvvSColor').hidden = !isHex;
  $('#cvvSFill').value = st.fill; $('#cvvSFillColor').value = st.fillColor; $('#cvvSFillColor').hidden = st.fill !== 'color';
  $('#cvvSReminder').checked = st.reminder !== false; $('#cvvSFlavor').checked = st.flavor !== false;
  const own = e.patchStyle && Object.keys(e.patchStyle).length;
  $('#cvvPStyleTag').textContent = own ? 'this card only' : settings.patchAutoApply && Object.keys(settings.patchStyle).length ? 'my style' : 'card style';
  // text fields: show what will be written (edits or Scryfall)
  const t = e.patchText || {};
  const val = (id, k, sf) => { const el = $(id); if (document.activeElement !== el) el.value = t[k] != null ? t[k] : (sf || ''); };
  val('#cvvTName', 'name', face?.name); val('#cvvTType', 'type', face?.type_line);
  val('#cvvTRules', 'rules', face?.oracle_text); val('#cvvTFlavor', 'flavor', face?.flavor_text);
  $('#cvvPTextEdited').hidden = !Object.keys(t).length;
}
let styleTimer;
function rebuildPatch(e, now = false) {
  e.result = null; clearTimeout(styleTimer);
  const go = () => { cvvShow = 'result'; cvSave(); renderCvView(); };
  if (now) go(); else styleTimer = setTimeout(go, 450);
}
function setCardStyle(k, v) {
  const e = cv[cvvIdx]; if (!e) return;
  e.patchStyle = { ...(e.patchStyle || {}), [k]: v };
  syncPatchStyle(e); rebuildPatch(e);
}
document.querySelectorAll('#cvvPStyle .pfont').forEach(sel => sel.addEventListener('change', () => setCardStyle(sel.dataset.k, sel.value)));
[['Text', 'textSize'], ['Name', 'nameSize'], ['Type', 'typeSize'], ['Line', 'lineSpacing']].forEach(([id, k]) =>
  $('#cvvS' + id).addEventListener('input', ev => setCardStyle(k, +ev.target.value)));
$('#cvvSFit').addEventListener('change', ev => setCardStyle('fit', ev.target.value));
$('#cvvSAlign').addEventListener('change', ev => setCardStyle('align', ev.target.value));
$('#cvvSColorMode').addEventListener('change', ev => setCardStyle('color', ev.target.value === 'mine' ? $('#cvvSColor').value : ev.target.value));
$('#cvvSColor').addEventListener('input', ev => setCardStyle('color', ev.target.value));
$('#cvvSFill').addEventListener('change', ev => setCardStyle('fill', ev.target.value));
$('#cvvSFillColor').addEventListener('input', ev => setCardStyle('fillColor', ev.target.value));
$('#cvvSReminder').addEventListener('change', ev => setCardStyle('reminder', ev.target.checked));
$('#cvvSFlavor').addEventListener('change', ev => setCardStyle('flavor', ev.target.checked));
$('#cvvSSave').addEventListener('click', () => {
  const e = cv[cvvIdx]; if (!e) return;
  const st = patchStyleOf(e); delete st.reminder; delete st.flavor;
  settings.patchStyle = st; saveSettings();
  $('#cvvStatus').className = 'status'; $('#cvvStatus').textContent = settings.patchAutoApply
    ? 'Saved as your style. Cards you haven’t changed by hand will use it.' : 'Saved as your style. Turn on “Auto-apply my patch style” in the Convert tab to use it on every card.';
  invalidatePatches(cv.filter(x => x !== e)); syncPatchStyle(e);
});
$('#cvvSAll').addEventListener('click', () => {
  const e = cv[cvvIdx]; if (!e) return;
  const st = patchStyleOf(e); delete st.reminder; delete st.flavor;
  settings.patchStyle = st; settings.patchAutoApply = true; $('#cvPatchAuto').checked = true; saveSettings();
  // drop per-card font/size tweaks so every card follows my style (per-card reminder/flavor choices stay)
  for (const x of cv) if (x.patchStyle) {
    const keep = {}; for (const k of ['reminder', 'flavor']) if (k in x.patchStyle) keep[k] = x.patchStyle[k];
    x.patchStyle = Object.keys(keep).length ? keep : null;
  }
  invalidatePatches(); rebuildPatch(e, true);
  redoPatchedCards(e);
});
// redo every other Patch-text card now with the new style (no AI, no cost)
let redoing = false;
async function redoPatchedCards(skip) {
  if (redoing) return; redoing = true;
  const list = cv.filter(x => x !== skip && x.mode === 'patch' && x.card);
  const say = t => { cvStatus(t); if ($('#cvView').open) { $('#cvvStatus').className = 'status'; $('#cvvStatus').textContent = t; } };
  try {
    let n = 0;
    for (const x of list) {
      say(`Applying your style to all patched cards: ${++n} of ${list.length}…`);
      try { x.result = await cvOutput(x); x.err = null; } catch (err) { x.err = err.message; }
      updateCvTile(x);
    }
    await cvSave();
    say(list.length ? `Your style is now on all ${list.length + 1} patched cards.` : 'Your style is saved. No other cards are set to Patch text.');
  } finally { redoing = false; }
}
$('#cvvSReset').addEventListener('click', () => { const e = cv[cvvIdx]; if (!e) return; e.patchStyle = null; e.patchText = null; syncPatchStyle(e); rebuildPatch(e, true); });
// text edits
[['#cvvTName', 'name', 'name'], ['#cvvTType', 'type', 'type_line'], ['#cvvTRules', 'rules', 'oracle_text'], ['#cvvTFlavor', 'flavor', 'flavor_text']].forEach(([id, k, sk]) =>
  $(id).addEventListener('input', ev => {
    const e = cv[cvvIdx]; if (!e?.card) return;
    const sf = e.card.faces[0][sk] || '';
    const t = { ...(e.patchText || {}) };
    if (ev.target.value === sf) delete t[k]; else t[k] = ev.target.value;
    e.patchText = Object.keys(t).length ? t : null;
    $('#cvvPTextEdited').hidden = !e.patchText; rebuildPatch(e);
  }));
$('#cvvTReset').addEventListener('click', () => { const e = cv[cvvIdx]; if (!e) return; e.patchText = null; syncPatchStyle(e); rebuildPatch(e, true); });
// Convert-tab switches
$('#cvPatchAuto').checked = settings.patchAutoApply;
$('#cvPatchReminder').checked = settings.patchReminder;
$('#cvPatchFlavor').checked = settings.patchFlavor;
$('#cvPatchAuto').addEventListener('change', ev => { settings.patchAutoApply = ev.target.checked; saveSettings(); invalidatePatches(); });
$('#cvPatchReminder').addEventListener('change', ev => { settings.patchReminder = ev.target.checked; saveSettings(); invalidatePatches(); });
$('#cvPatchFlavor').addEventListener('change', ev => { settings.patchFlavor = ev.target.checked; saveSettings(); invalidatePatches(); });

function openCvView(i) { $('#cvvGemSteps').hidden = !cv[i]?.geminiPending; cvvIdx = i; cvvShow = cv[i]?.result ? 'result' : 'original'; cvvCmp = 'orig'; $('#cvvStatus').textContent = ''; openModal(cvvDlg); renderCvView(); }
onTap($('#cvvClose'), () => closeModal(cvvDlg));
onTap($('#cvvBack'), () => closeModal(cvvDlg));
$('#cvvPrev').addEventListener('click', () => { if (cvvIdx > 0) { cvvIdx--; cvvShow = cv[cvvIdx].result ? 'result' : 'original'; renderCvView(); } });
$('#cvvNext').addEventListener('click', () => { if (cvvIdx < cv.length - 1) { cvvIdx++; cvvShow = cv[cvvIdx].result ? 'result' : 'original'; renderCvView(); } });
document.querySelectorAll('#cvView [data-show]').forEach(b => b.addEventListener('click', () => { cvvShow = b.dataset.show; renderCvView(); }));
document.querySelectorAll('#cvvCmpTabs [data-cmp]').forEach(b => b.addEventListener('click', () => { cvvCmp = b.dataset.cmp; renderCvView(); }));
$('#cvvName').addEventListener('input', ev => {
  clearTimeout(cvAcTimer);
  const q = ev.target.value;
  cvAcTimer = setTimeout(async () => { try { $('#cvNames').innerHTML = (await autocomplete(q)).map(n => `<option value="${esc(n)}">`).join(''); } catch { /* offline */ } }, 250);
});
$('#cvvName').addEventListener('change', async ev => { const e = cv[cvvIdx]; await cvSetName(e, ev.target.value); cvSave(); updateCvTile(e); renderCvView(); });
$('#cvvMode').addEventListener('change', ev => { const e = cv[cvvIdx]; cvSetMode(e, ev.target.value); cvvShow = 'result'; cvSave(); updateCvTile(e); renderCvView(); });
$('#cvvCrop').addEventListener('change', ev => { const e = cv[cvvIdx]; cvSetCrop(e, ev.target.value); cvvShow = 'result'; cvSave(); updateCvTile(e); renderCvView(); });
$('#cvvReread').addEventListener('click', async () => { const e = cv[cvvIdx]; $('#cvvStatus').textContent = 'Reading…'; e.card = null; await cvReadOne(e); cvSave(); terminateOcr(); $('#cvvStatus').textContent = ''; renderCvView(); });
$('#cvvMatch').addEventListener('click', async () => {
  const e = cv[cvvIdx];
  const name = await matchAndSave(await urlToCanvas(e.img), `Matched · ${e.card?.name || e.source || 'card'}`);
  if (name) { cv.forEach(x => { if (x.mode === 'rebuild') x.result = null; }); renderCvList(); cvvShow = 'result'; $('#cvvStatus').textContent = `Saved preset “${name}”.`; renderCvView(); }
});

// ---------- Fix in the Gemini app (free with a Gemini subscription) ----------
function geminiPromptFor(e) {
  return fixPrompt(e.card.faces[0], { reminder: frame.showReminder !== false, flavor: frame.showFlavor !== false })
    + '\nEdit the attached image. Reply with only the finished card image.';
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { /* fall through */ }
  try {
    const ta = Object.assign(document.createElement('textarea'), { value: t }); document.body.appendChild(ta);
    ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}
async function sendToGemini(e) {
  const st = $('#cvvStatus');
  if (!e.card) { st.textContent = 'Type the card name first so the prompt has the right Scryfall text.'; st.className = 'status err'; return; }
  const prompt = geminiPromptFor(e);
  const copied = await copyText(prompt);
  e.geminiPending = Date.now(); cvSave(); updateCvTile(e);
  $('#cvvGemSteps').hidden = false;
  const blob = await (await fetch(e.img)).blob();
  const fname = `${safeName(e.card.name)} - fix text.jpg`;
  try {
    if (isNative()) {
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const { Share } = await import('@capacitor/share');
      const { uri } = await Filesystem.writeFile({ path: `gemini/${fname}`, data: e.img.split(',')[1], directory: Directory.Cache, recursive: true });
      await Share.share({ title: `Fix ${e.card.name}`, text: prompt, files: [uri], dialogTitle: 'Send to Gemini' });
    } else {
      const file = new File([blob], fname, { type: 'image/jpeg' });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text: prompt, title: `Fix ${e.card.name}` });
      else { await saveBlob(blob, fname); window.open('https://gemini.google.com/app', '_blank', 'noopener'); }
    }
    st.className = 'status';
    st.textContent = `${copied ? 'Prompt copied. ' : ''}Sent “${e.card.name}” to Gemini. Bring the fixed image back with Share › Azorize, Load fixed image, or Paste image.`;
  } catch (err) {
    if (/cancel|abort/i.test(err.message || err.name)) { st.textContent = 'Share cancelled.'; return; }
    st.textContent = 'Could not open the share sheet: ' + err.message; st.className = 'status err';
  }
}
// Use an image coming back from Gemini (or anywhere) as this card's fixed version.
async function applyFixedImage(e, dataUrl, by = 'gemini-app') {
  e.status = 'fixing'; updateCvTile(e);
  try {
    const up = await upscaleCard(await urlToCanvas(dataUrl));
    e.fixed = up.toDataURL('image/jpeg', 0.93);
    e.fixedBy = by;
    const ocr = await readCard(up);
    e.fixOcr = ocr.text;
    e.fixScore = e.card ? textMatch(e.card, `${ocr.top}\n${ocr.text}`) : null;
    e.mode = 'aifix'; e.modeUser = true; e.result = null; e.geminiPending = null; e.err = null;
  } catch (err) { e.err = 'Could not use that image: ' + err.message; }
  finally { e.status = 'done'; await cvSave(); updateCvTile(e); terminateOcr(); }
  if (cvvDlg.open && cv[cvvIdx] === e) { cvvShow = 'fixed'; cvvCmp = 'fixed'; $('#cvvGemSteps').hidden = true; renderCvView(); }
  const pct = e.fixScore != null ? ` Its text now matches Scryfall ${Math.round(e.fixScore * 100)}%.` : '';
  cvStatus(`Fixed image added to “${e.card?.name || 'card'}”.${pct}`);
  if (cvvDlg.open) { $('#cvvStatus').className = 'status'; $('#cvvStatus').textContent = `Fixed image added.${pct}`; }
  return e;
}
// Decide which card an incoming image belongs to.
const pickDlg = $('#pickCard');
let pickResolve = null;
function chooseCard(dataUrl, { allowNew = false } = {}) {
  const pending = cv.filter(x => x.geminiPending).sort((a, b) => b.geminiPending - a.geminiPending);
  const list = pending.length ? pending : cv;
  $('#pickImg').src = dataUrl;
  $('#pickList').innerHTML = (allowNew ? `<button data-new="1"><span style="font-size:26px;width:40px;text-align:center">＋</span><span>Split it as a new card sheet<small>add it to Convert instead</small></span></button>` : '') + list.map(x => `<button data-id="${x.id}"><img src="${x.img}" alt="" /><span>${esc(x.card?.name || x.name || 'Unmatched card')}<small>${x.geminiPending ? 'waiting for Gemini' : esc(x.source || '')}</small></span></button>`).join('');
  return new Promise(res => { pickResolve = res; openModal(pickDlg); });
}
$('#pickList').addEventListener('click', ev => {
  const b = ev.target.closest('[data-id],[data-new]'); if (!b) return;
  const e = b.dataset.new ? 'new' : cv.find(x => x.id === b.dataset.id);
  const r = pickResolve; pickResolve = null; closeModal(pickDlg); r?.(e);
});
onTap($('#pickClose'), () => closeModal(pickDlg));
pickDlg.addEventListener('close', () => { const r = pickResolve; pickResolve = null; r?.(null); });
async function routeIncoming(dataUrl, { allowNew = false } = {}) {
  if (!cv.length) { alert('Got an image, but there are no converted cards yet. Split a sheet first, then use Load fixed image.'); return; }
  showTab('convert');
  let target = null;
  const pending = cv.filter(x => x.geminiPending);
  if (cvvDlg.open && cv[cvvIdx] && !allowNew) target = cv[cvvIdx];
  else if (pending.length === 1 && !allowNew) target = pending[0];
  else target = await chooseCard(dataUrl, { allowNew });
  if (target === 'new') return 'new';
  if (!target) return;
  if (!cvvDlg.open || cv[cvvIdx] !== target) openCvView(cv.indexOf(target));
  await applyFixedImage(target, dataUrl);
}
$('#cvvGemini').addEventListener('click', () => sendToGemini(cv[cvvIdx]));
$('#cvvLoadFixed').addEventListener('change', async ev => {
  const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  await applyFixedImage(cv[cvvIdx], await readFileAsDataURL(f));
});
$('#cvvPaste').addEventListener('click', async () => {
  const st = $('#cvvStatus');
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const t = it.types.find(x => x.startsWith('image/'));
      if (t) { await applyFixedImage(cv[cvvIdx], await readFileAsDataURL(await it.getType(t))); return; }
    }
    st.textContent = 'No image on the clipboard. In Gemini, long-press the image and choose Copy, then try again.'; st.className = 'status err';
  } catch {
    st.textContent = 'The app wasn’t allowed to read the clipboard. Save the image and use Load fixed image instead.'; st.className = 'status err';
  }
});
// ---------- Share to Azorize ----------
// Anything shared or opened into the app: decklists (.txt/.csv/plain text) go to Deck,
// PDFs and images go to Convert, and an image can also be a fix for a card waiting on Gemini.
const DECK_EXT = /\.(txt|csv|dek|dec|mwdeck|text)$/i, IMG_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
function sniffKind(name, bytes) {
  if (/\.pdf$/i.test(name) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) return 'pdf';
  if (IMG_EXT.test(name) || (bytes[0] === 0x89 && bytes[1] === 0x50) || (bytes[0] === 0xff && bytes[1] === 0xd8) || (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57)) return 'image';
  if (DECK_EXT.test(name)) return 'deck';
  // unknown: treat readable text as a decklist
  const sample = bytes.slice(0, 2000);
  const printable = sample.filter(c => c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127) || c >= 160).length;
  return sample.length && printable / sample.length > 0.95 ? 'deck' : 'other';
}
const mimeFor = (name, kind) => kind === 'pdf' ? 'application/pdf' : /png$/i.test(name) ? 'image/png' : /webp$/i.test(name) ? 'image/webp' : /gif$/i.test(name) ? 'image/gif' : 'image/jpeg';

async function applyDecklist(text, label) {
  if (looksLikeCollection(text) && confirm(`“${label}” looks like a collection export.\n\nOK = add it to My collection\nCancel = use it as a decklist`)) {
    await importCollection(text, label); showTab('collection'); return;
  }
  const isCsv = looksLikeCsv(text, label);
  const conv = isCsv ? csvToDecklist(text) : { text: text.trim(), count: text.trim().split(/\n/).length, format: 'text' };
  if (!conv.text) { alert(`“${label}” doesn't look like a decklist.`); return; }
  const t = $('#deckText');
  let replace = true;
  if (t.value.trim()) replace = confirm(`Replace your current deck list with “${label}”?\n\nOK = replace it\nCancel = add these cards to it`);
  t.value = replace ? conv.text : `${t.value.trim()}\n\n// From ${label}\n${conv.text}`;
  LS.set('deckText', t.value);
  showTab('deck');
  $('#deckStatus').className = 'status';
  $('#deckStatus').textContent = `${replace ? 'Loaded' : 'Added'} ${label}${isCsv ? ' (CSV)' : ''}. Checking with Scryfall…`;
  await checkDeck();
}

async function sendToConvert(files) {
  cvFiles = files;
  $('#cvFileNames').textContent = files.map(f => f.name).join(', ');
  $('#cvSplit').disabled = false;
  showTab('convert');
  while (cvBusy) await new Promise(r => setTimeout(r, 300));
  cvStatus(`Received ${files.length} file(s) — splitting…`);
  $('#cvSplit').click();
}

// files: [{ name, bytes: Uint8Array }]
async function receiveFiles(files) {
  const decks = [], sheets = [], images = [];
  for (const f of files) {
    const kind = sniffKind(f.name, f.bytes);
    if (kind === 'deck') decks.push(f);
    else if (kind === 'pdf') sheets.push(new File([f.bytes], f.name.replace(/\.bin$/, '.pdf'), { type: 'application/pdf' }));
    else if (kind === 'image') images.push(f);
  }
  const skipped = files.length - decks.length - sheets.length - images.length;
  if (decks.length) {
    const text = decks.map(d => new TextDecoder('utf-8').decode(d.bytes)).join('\n');
    await applyDecklist(text, decks.length === 1 ? decks[0].name : `${decks.length} files`);
  }
  // a single image while a card waits on Gemini (or is open) might be its fixed version
  if (images.length === 1 && !sheets.length && cv.length && (cv.some(x => x.geminiPending) || cvvDlg.open)) {
    const img = images[0];
    const url = await readFileAsDataURL(new Blob([img.bytes], { type: mimeFor(img.name, 'image') }));
    const waiting = cv.filter(x => x.geminiPending);
    const r = await routeIncoming(url, { allowNew: !(waiting.length === 1 && !cvvDlg.open) });
    if (r !== 'new') return;
  }
  for (const img of images) sheets.push(new File([img.bytes], img.name, { type: mimeFor(img.name, 'image') }));
  if (sheets.length) await sendToConvert(sheets);
  if (skipped && !decks.length && !sheets.length) alert('That file type isn’t supported. Share a .txt/.csv decklist, a PDF or an image.');
}
window.altArtReceiveFiles = async list => receiveFiles(await Promise.all([...list].map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));

// Android: shared/opened files land in files/incoming/ as "<time>-<n>__<name>"
let incomingBusy = false;
async function checkIncoming() {
  if (!isNative() || incomingBusy) return;
  incomingBusy = true;
  try {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    let names = [];
    try { names = (await Filesystem.readdir({ path: 'incoming', directory: Directory.Data })).files || []; } catch { return; }
    names = names.map(f => (typeof f === 'string' ? f : f.name)).sort();
    if (!names.length) return;
    const files = [];
    for (const n of names) {
      const { data } = await Filesystem.readFile({ path: `incoming/${n}`, directory: Directory.Data });
      await Filesystem.deleteFile({ path: `incoming/${n}`, directory: Directory.Data }).catch(() => {});
      const b64 = typeof data === 'string' ? data : await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(data); });
      const bin = atob(b64); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      files.push({ name: n.includes('__') ? n.slice(n.indexOf('__') + 2) : n, bytes });
    }
    await receiveFiles(files);
  } finally { incomingBusy = false; }
}
// Desktop: drop files anywhere on the page
window.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
window.addEventListener('drop', e => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  window.altArtReceiveFiles(e.dataTransfer.files);
});
window.addEventListener('altart-shared-image', () => checkIncoming());
window.altArtReceiveImage = routeIncoming; // same path the Android share uses (handy for testing)
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkIncoming(); });

// ---------- AI spending & batch jobs ----------
const batchArt = new Set(); // art keys waiting on a batch
function batchCtx(c) { return { useServer: c.useServer, serverBase: c.base, token: settings.token, apiKey: settings.apiKey }; }
// Check the monthly budget and confirm bigger runs. quiet = no confirm (used for retries).
async function spendGuard(n, inputs = 1, batch = false, quiet = false) {
  if (settings.provider !== 'gemini') {
    return quiet || n < 5 || confirm(`This makes ${n} images with ${PROVIDER_NAME[settings.provider]}. Each one is billed by them. Continue?`);
  }
  const est = estimate(settings.model, n, { inputs, size: settings.imageSize, thinking: settings.thinking, batch });
  const s2 = spent(), budget = +settings.aiBudget || 0;
  if (est != null && budget > 0 && s2.total + est > budget) {
    alert(`That would take this month's AI spending to about ${money(s2.total + est)}, over your ${money(budget)} budget (spent so far: ${money(s2.total)}).\n\nUse Patch text (free), fewer cards, batch mode, or raise the budget in ⚙ Settings › AI spending.`);
    return false;
  }
  if (quiet || n < 3) return true;
  return confirm(`Make ${n} image${n > 1 ? 's' : ''} with ${MODELS.find(m => m.id === settings.model)?.label || settings.model}${batch ? ' as a half-price batch' : ''}?\n\nEstimated cost: about ${money(est)}\nSpent this month: ${money(s2.total)} of your ${money(budget)} budget`);
}
let batchTimer = null, batchChecking = false;
function scheduleBatchPoll(ms = 30000) {
  clearTimeout(batchTimer);
  if (pendingJobs().length) batchTimer = setTimeout(pollBatches, ms);
}
async function pollBatches() {
  if (batchChecking || document.hidden) { scheduleBatchPoll(); return; }
  const list = pendingJobs(); if (!list.length) return;
  batchChecking = true;
  const retries = [];
  try {
    const c = await refreshConn();
    if (!c.ok) return;
    for (const rec of list) {
      try {
        await checkJob(rec, batchCtx(c), async (item, res) => {
          const t = item.target || {};
          if (t.kind === 'art') {
            batchArt.delete(t.key);
            if (res.image) {
              const img = await downscale(await toDataUrl(res.image), 1400, 'image/jpeg', 0.92);
              const face = +t.key.split(':').pop() || 0;
              const bd = deck.find(x => artKey(x.card, face) === t.key);
              await addArtVersion(t.key, img, { name: bd?.card.name || t.name || 'card', face, kind: 'batch' }); errors.delete(t.key);
            } else errors.set(t.key, res.error);
            const i = deck.findIndex(d => d.card.faces.some((_, fi) => artKey(d.card, fi) === t.key));
            if (i >= 0) refreshTile(i);
          } else if (t.kind === 'fix') {
            const e = cv.find(x => x.id === t.id); if (!e) return;
            e.batchPending = false;
            if (res.image) {
              const up = await upscaleCard(await urlToCanvas(await toDataUrl(res.image)));
              e.fixed = up.toDataURL('image/jpeg', 0.93); e.fixedBy = 'batch';
              const ocr = await readCard(up);
              e.fixOcr = `${ocr.top}\n${ocr.text}`;
              const v = await judgeFix(e);
              e.result = null;
              if (v === 'retry') retries.push(e);
            } else { e.err = res.error; }
            updateCvTile(e);
          }
        });
      } catch (err) { console.warn('batch check', err); }
    }
    if (retries.length && await spendGuard(retries.length, 1, true, true)) await submitFixBatch(retries, c);
    await cvSave(); terminateOcr(); updateArtStatus();
  } finally {
    batchChecking = false; renderBatchBars(); scheduleBatchPoll();
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && pendingJobs().length) pollBatches(); });
function renderBatchBars() {
  const p = pendingJobs();
  const n = p.reduce((a, j) => a + j.count, 0);
  document.querySelectorAll('.batch-bar').forEach(el => {
    el.hidden = !p.length;
    if (!p.length) return;
    const oldest = Math.min(...p.map(j => j.created));
    const mins = Math.round((Date.now() - oldest) / 60000);
    el.innerHTML = `⏳ <b>${n}</b> image${n > 1 ? 's' : ''} in ${p.length} half-price batch job${p.length > 1 ? 's' : ''} · sent ${mins < 1 ? 'just now' : mins + ' min ago'} · checking every 30 s <button class="btn ghost" data-batch="check">Check now</button>`;
  });
  renderSpend();
}
document.addEventListener('click', ev => { if (ev.target.closest('[data-batch="check"]')) pollBatches(); });
function renderSpend() {
  const box = $('#spendBox'); if (!box) return;
  const s2 = spent(), budget = +settings.aiBudget || 0;
  const pct = budget ? Math.min(100, s2.total / budget * 100) : 0;
  box.innerHTML = `This month: <b>${money(s2.total)}</b>${budget ? ` of ${money(budget)}` : ''} · ${s2.images} image${s2.images === 1 ? '' : 's'}${s2.batchImages ? ` (${s2.batchImages} batch)` : ''}` +
    (budget ? `<div class="spend-meter"><span style="width:${pct}%"></span></div>` : '');
  const all = batchJobs();
  $('#batchList').innerHTML = all.length ? all.slice(0, 10).map((j, i) => `<div class="item"><span>${esc(j.label || j.kind)}<small>${esc(j.state.replace('JOB_STATE_', '').toLowerCase())}${j.finished ? ` · ${j.ok || 0} done${j.failed ? `, ${j.failed} failed` : ''}` : ''} · ${new Date(j.created).toLocaleString()}</small></span>${j.finished ? '' : `<button class="btn ghost" data-cancel="${i}">Cancel</button>`}</div>`).join('') + (all.some(j => j.finished) ? '<button class="btn ghost" id="clearJobs">Clear finished</button>' : '')
    : '<p class="hint small">No batch jobs yet.</p>';
  const p = priceFor(settings.model);
  const est1 = estimate(settings.model, 1, { inputs: 1, size: settings.imageSize, thinking: settings.thinking });
  const estB = canBatch(settings.model) ? estimate(settings.model, 1, { inputs: 1, size: settings.imageSize, thinking: settings.thinking, batch: true }) : null;
  if ($('#modelPrice')) $('#modelPrice').textContent = p ? `≈ ${money(est1)} per image${estB != null ? ` · ${money(estB)} with half-price batch` : ' · no batch price for this model'} (at ${settings.imageSize}, ${settings.thinking} thinking).` : '';
}
$('#batchList').addEventListener('click', async ev => {
  if (ev.target.id === 'clearJobs') { clearFinished(); renderSpend(); return; }
  const b = ev.target.closest('[data-cancel]'); if (!b) return;
  const rec = batchJobs()[+b.dataset.cancel];
  if (!rec || !confirm('Cancel this batch job? Images already made are still charged.')) return;
  const c = await refreshConn();
  try { await cancelJob(rec, batchCtx(c)); } catch (err) { alert('Could not cancel: ' + err.message); }
  rec.items.forEach(it => { if (it.target?.kind === 'fix') { const e = cv.find(x => x.id === it.target.id); if (e) { e.batchPending = false; updateCvTile(e); } } if (it.target?.kind === 'art') batchArt.delete(it.target.key); });
  renderBatchBars();
});
window.addEventListener('ai-spend', renderSpend);
window.addEventListener('batch-jobs', renderBatchBars);
// settings controls
document.querySelectorAll('.useBatch').forEach(el => {
  el.checked = settings.useBatch;
  el.addEventListener('change', () => { settings.useBatch = el.checked; saveSettings(); document.querySelectorAll('.useBatch').forEach(x => { x.checked = settings.useBatch; }); renderSpend(); });
});
$('#aiBudget').value = settings.aiBudget;
$('#aiBudget').addEventListener('change', e => { settings.aiBudget = Math.max(0, +e.target.value || 0); saveSettings(); renderSpend(); });
$('#imageSize').value = settings.imageSize;
$('#imageSize').addEventListener('change', e => { settings.imageSize = e.target.value; saveSettings(); renderSpend(); });
$('#thinking').value = settings.thinking;
$('#thinking').addEventListener('change', e => { settings.thinking = e.target.value; saveSettings(); renderSpend(); });
$('#fixRetries').value = String(settings.fixRetries);
$('#fixRetries').addEventListener('change', e => { settings.fixRetries = +e.target.value; saveSettings(); });
$('#resetSpend').addEventListener('click', () => { if (confirm('Reset this month’s spending count to $0? (This only resets the app’s estimate, not Google’s billing.)')) resetMonth(); });
$('#cvMismatchMode').value = settings.cvMismatchMode;
$('#cvMismatchMode').addEventListener('change', e => { settings.cvMismatchMode = e.target.value; saveSettings(); cv.forEach(x => autoMode(x)); cvSave(); renderCvList(); });

// ---------- export settings ----------
const EXPORT_MODES = isNative()
  ? [['documents', 'Documents folder (find it in the Files app)'], ['both', 'Documents folder, then open the share sheet'], ['share', 'Share sheet only (Drive, email, …)']]
  : [['download', 'Browser Downloads folder'], ...(canPickFolder() ? [['folder', 'A folder I choose']] : [])];
$('#exportMode').innerHTML = EXPORT_MODES.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
if (!EXPORT_MODES.some(([v]) => v === settings.exportMode)) settings.exportMode = EXPORT_MODES[0][0];
$('#exportMode').value = settings.exportMode;
$('#exportFolder').value = settings.exportFolder;
$('#autoSaveArt').checked = settings.autoSaveArt !== false;
$('#autoSaveArt').addEventListener('change', e => { settings.autoSaveArt = e.target.checked; saveSettings(); refreshExportUI(); });
async function autoSaveNote() {
  const el = $('#autoSaveWhere'); if (!el) return;
  if (settings.autoSaveArt === false) { el.textContent = 'Off. Art stays inside the app only (4 versions per card, plus the first one).'; return; }
  const sub = ` › Art › ${safeName(projCur?.name || 'Unsaved project')}`;
  if (isNative()) el.textContent = `Saved to Documents › ${safeName(settings.exportFolder || 'Azorize')}${sub}, one file per image.`;
  else if (await webFolder()) el.textContent = `Saved to your chosen folder › ${safeName(settings.exportFolder || 'Azorize')}${sub}.`;
  else el.textContent = 'In the web version, choose a folder below (Chrome or Edge on a computer) to save art automatically. Otherwise use “Save all art” in Art.';
}
$('#cvFormat').value = settings.cvFormat;
$('#imageType').value = settings.imageType;
async function refreshExportUI() {
  autoSaveNote().catch(() => {});
  const loc = await describeLocation();
  const html = `Files are saved to <b>${esc(loc.label)}</b>${loc.path ? `<code>${esc(loc.path)}</code>` : ''}`;
  $('#exportWhere').innerHTML = html;
  $('#cvWhere').innerHTML = `Export saves ${settings.cvFormat === 'images' ? 'individual card images' : settings.cvFormat === 'zip' ? 'one ZIP' : 'a print PDF'} to <b>${esc(loc.label)}</b> · change in ⚙ Settings`;
  $('#webFolderRow').hidden = !(canPickFolder() && settings.exportMode === 'folder');
  if (!$('#webFolderRow').hidden) {
    const h = await webFolder();
    $('#pickFolder').textContent = h ? `Folder: ${h.name} — change…` : 'Choose folder…';
  }
  const rec = recentExports();
  $('#recentList').innerHTML = rec.length ? rec.map((r, i) => `<div class="item"><span>${esc(r.title)}<small>${r.count} file(s) · ${esc(r.where)} · ${new Date(r.at).toLocaleString()}</small></span>${isNative() && r.uris?.length ? `<button class="btn ghost" data-share="${i}">Share</button>` : ''}</div>`).join('')
    : '<p class="hint small">Nothing exported yet.</p>';
}
$('#recentList').addEventListener('click', async ev => {
  const b = ev.target.closest('[data-share]'); if (!b) return;
  try { await shareRecent(recentExports()[+b.dataset.share]); } catch (err) { alert('Could not share: ' + err.message); }
});
$('#exportMode').addEventListener('change', async e => {
  settings.exportMode = e.target.value; saveSettings();
  if (settings.exportMode === 'folder' && !(await webFolder())) { try { await pickWebFolder(); } catch { /* cancelled */ } }
  refreshExportUI();
});
$('#exportFolder').addEventListener('change', e => { settings.exportFolder = safeName(e.target.value) || 'Azorize'; e.target.value = settings.exportFolder; saveSettings(); refreshExportUI(); });
$('#cvFormat').addEventListener('change', e => { settings.cvFormat = e.target.value; saveSettings(); refreshExportUI(); });
$('#imageType').addEventListener('change', e => { settings.imageType = e.target.value; saveSettings(); });
$('#pickFolder').addEventListener('click', async () => { try { await pickWebFolder(); } catch { /* cancelled */ } refreshExportUI(); });
$('#forgetFolder').addEventListener('click', async () => { await forgetWebFolder(); settings.exportMode = 'download'; $('#exportMode').value = 'download'; saveSettings(); refreshExportUI(); });

// ---------- style tab ----------
const modelSel = $('#model');
modelSel.innerHTML = MODELS.map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join('');
modelSel.value = settings.model;
modelSel.addEventListener('change', () => { settings.model = modelSel.value; saveSettings(); renderSpend(); });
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
  if (!deck.length) { grid.innerHTML = '<p class="hint">Looking for saved art…</p>'; updateArtStatus(); renderArtLibrary().catch(e => { grid.innerHTML = '<p class="hint">Check a decklist on the Deck tab first.</p>'; LOG.log('warn', 'app', 'Art library: ' + e.message); }); return; }
  grid.innerHTML = deck.map((d, i) => `<div class="tile" data-i="${i}">
    <img alt="${esc(d.card.name)}" />
    <div class="state"><div class="spin"></div></div>
    <div class="acts"><span class="qty">${d.entry.qty}×</span><button class="btn ghost" data-act="reroll" data-i="${i}">Reroll</button></div>
    <button class="tile-x" data-x="${i}" aria-label="Delete or remove ${esc(d.card.name)}">✕</button>
    <span class="tile-check" aria-hidden="true">✓</span>
  </div>`).join('');
  grid.classList.toggle('selecting', artSel !== null);
  if (artSel) for (const i of artSel) grid.querySelector(`.tile[data-i="${i}"]`)?.classList.add('sel');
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
  const b = keys.some(k => busy.has(k) || batchArt.has(k));
  const err = keys.map(k => errors.get(k)).find(Boolean);
  const missing = (await Promise.all(keys.map((k, fi) => usesImage(d, fi) ? { versions: [1] } : store.get(k)))).some(r => !r?.versions?.length);
  if (b) { st.className = 'state'; st.innerHTML = '<div class="spin"></div>'; st.hidden = false; }
  else if (err) { st.className = 'state err'; st.textContent = err; st.hidden = false; }
  else st.hidden = true;
  tile.querySelector('[data-act=reroll]').textContent = missing ? 'Generate' : 'Reroll';
}
$('#grid').addEventListener('click', e => {
  const x = e.target.closest('[data-x]');
  if (x) { e.stopPropagation(); artItemSheet(+x.dataset.x); return; }
  if (artSel) { const t = e.target.closest('.tile'); if (t) { const i = +t.dataset.i; artSel.has(i) ? artSel.delete(i) : artSel.add(i); t.classList.toggle('sel', artSel.has(i)); artSelUpdate(); } return; }
  const btn = e.target.closest('[data-act]');
  if (btn) { e.stopPropagation(); const i = +btn.dataset.i; const d = deck[i]; d.card.faces.forEach((_, fi) => queue([{ i, fi }])); return; }
  const tile = e.target.closest('.tile');
  if (tile) openViewer(+tile.dataset.i, 0);
});

async function updateArtStatus(extra = '') {
  let total = 0, done = 0;
  for (const d of deck) for (let fi = 0; fi < d.card.faces.length; fi++) {
    total++; if (usesImage(d, fi)) { done++; continue; } const r = await store.get(artKey(d.card, fi)); if (r?.versions?.length) done++;
  }
  let eta = '';
  if ((busy.size || pending.length) && genTimes.length) {
    const avg = genTimes.reduce((x, y) => x + y, 0) / genTimes.length;
    const left = Math.ceil((pending.length + busy.size) / Math.max(1, settings.concurrency)) * avg / 1000;
    eta = ` About ${left >= 90 ? Math.round(left / 60) + ' min' : Math.round(left) + ' s'} left (≈${Math.round(avg / 1000)} s per image, ${settings.concurrency} at a time).`;
  }
  $('#artStatus').textContent = deck.length ? `${done} of ${total} faces have art.${busy.size ? ` Generating ${busy.size}` : ''}${pending.length ? `, ${pending.length} waiting` : ''}${busy.size ? '…' : ''}${eta}${extra ? '\n' + extra : ''}` : '';
  return { total, done };
}

async function generateOne(i, fi, edit = null) {
  const d = deck[i]; const key = artKey(d.card, fi);
  if (busy.has(key)) return;
  const cur = edit ? (await getArt(key)).url : null;
  if (edit && !cur) throw new Error('This card has no art to edit yet.');
  const c = await refreshConn();
  if (!c.ok) throw new Error(`No ${PROVIDER_NAME[settings.provider]} access — ${settings.provider === 'openrouter' ? 'sign in on the Style tab' : 'add a key or server in ⚙ Settings'}.`);
  busy.add(key); errors.delete(key); refreshTile(i); updateArtStatus();
  const t0 = Date.now();
  try {
    const prompt = edit ? editPrompt(edit) : buildPrompt(d.card.faces[fi], d.card, settings.stylePrompt, extras[key], !!styleRef);
    let raw;
    for (let attempt = 1; ; attempt++) {
      try { raw = await generateImage({ prompt, refImage: edit ? cur : styleRef }, aiCtx(c)); break; }
      catch (e) {
        const kind = errKind(e);
        if (kind !== 'retry' || attempt >= 3) throw e;
        const wait = Math.min(90, Math.max(e.retryAfter || 0, [0, 8, 25][attempt]));
        LOG.log('warn', 'AI', `${d.card.name}: ${e.message.slice(0, 120)} — trying again in ${wait} s (attempt ${attempt + 1} of 3)`);
        errors.set(key, `Retrying in ${wait} s…`); refreshTile(i);
        await new Promise(r => setTimeout(r, wait * 1000));
        if (stopFlag) throw e;
      }
    }
    genTimes.push(Date.now() - t0); if (genTimes.length > 12) genTimes.shift();
    LOG.log('ai', 'AI', `Art done: ${d.card.name}${d.card.faces.length > 1 ? ` (face ${fi + 1})` : ''} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    const img = await downscale(await toDataUrl(raw), 1400, 'image/jpeg', 0.92);
    const had = await store.get(key);
    const rec = await addArtVersion(key, img, { name: d.card.name, face: fi, kind: edit ? 'edit' : had?.versions?.length ? 'reroll' : 'original' });
    await store.set(key, rec);
  } catch (e) {
    errors.set(key, e.message);
    LOG.log('error', 'AI', `Art failed: ${d.card.name} — ${e.message}`);
    throw e;
  } finally {
    busy.delete(key); refreshTile(i); updateArtStatus();
  }
}
// retry: try again later (busy, rate limit, timeout). fatal: stop the whole queue (bad key, billing). card: only this card failed.
function errKind(e) {
  const m = e?.message || '';
  if (e?.timeout || [429, 500, 502, 503, 504].includes(e?.status) || /overloaded|try again|RESOURCE_EXHAUSTED|exhausted|rate.?limit|too many requests|UNAVAILABLE|INTERNAL|deadline|timed out|Failed to fetch|NetworkError|network error|Load failed/i.test(m)) {
    if (/billing|per day|daily|PerDay|free tier|limit: 0\b/i.test(m)) return 'fatal';
    return 'retry';
  }
  if (/API key|PERMISSION|\b401\b|\b403\b|billing|credits|No (Nano Banana|OpenRouter|OpenAI) access|Unauthorized|Incorrect|invalid.*key/i.test(m)) return 'fatal';
  return 'card';
}

let running = 0, pauseUntil = 0; const pending = []; const genTimes = [];
function queue(jobs) {
  pending.push(...jobs);
  pump();
}
function pump() {
  $('#genStop').hidden = !(pending.length || running);
  if (Date.now() < pauseUntil) return;
  while (!stopFlag && running < settings.concurrency && pending.length) {
    const { i, fi, resolve, edit, requeued } = pending.shift();
    running++;
    const job = { i, fi, resolve, edit, requeued };
    generateOne(i, fi, edit).catch(e => {
      const kind = errKind(e);
      if (kind === 'fatal') { stopFlag = true; pending.length = 0; updateArtStatus('Stopped: ' + e.message); LOG.log('error', 'AI', 'Queue stopped: ' + e.message); }
      else if (kind === 'retry' && (job.requeued || 0) < 2 && !stopFlag) {
        // still busy after 3 tries: put it back at the end and slow the queue down for a minute
        job.requeued = (job.requeued || 0) + 1; pending.push(job); job.resolve = resolve; pauseUntil = Date.now() + 60000;
        errors.set(artKey(deck[i].card, fi), 'Waiting to try again…');
        updateArtStatus('Google is busy or rate-limiting. Pausing new cards for 60 s, then continuing.');
        LOG.log('warn', 'AI', `Rate-limited or busy; ${deck[i]?.card.name} goes back in line. Pausing 60 s.`);
        setTimeout(pump, 60500);
        return 'requeued';
      }
    }).then(r => { running--; if (r !== 'requeued') resolve?.(); if (viewer.i === i) refreshViewer(); pump(); });
  }
  if (stopFlag && !running) { stopFlag = false; pending.length = 0; $('#genStop').hidden = true; }
}
$('#genMissing').addEventListener('click', async () => {
  stopFlag = false;
  const jobs = [];
  for (let i = 0; i < deck.length; i++) for (let fi = 0; fi < deck[i].card.faces.length; fi++) {
    if (usesImage(deck[i], fi)) continue;
    const r = await store.get(artKey(deck[i].card, fi));
    if (!r?.versions?.length) jobs.push({ i, fi });
  }
  if (!jobs.length) { updateArtStatus('Every card already has art. Use Reroll on any card you want to change.'); return; }
  const batch = useBatchNow();
  if (!(await spendGuard(jobs.length, styleRef ? 1 : 0, batch))) return;
  if (batch) {
    const c = await refreshConn();
    if (!c.ok) { updateArtStatus(c.label); return; }
    const items = jobs.map(({ i, fi }) => {
      const d = deck[i], key = artKey(d.card, fi);
      return { key, prompt: buildPrompt(d.card.faces[fi], d.card, settings.stylePrompt, extras[key], !!styleRef), refImages: styleRef ? [styleRef] : [], target: { kind: 'art', key } };
    });
    try {
      const recs = await submitBatch(items, { model: settings.model, kind: 'art', ctx: batchCtx(c), label: `${items.length} card art` });
      items.forEach(it => batchArt.add(it.key));
      renderGrid(); renderBatchBars(); scheduleBatchPoll(5000);
      updateArtStatus(`Sent ${items.length} images to Google as a half-price batch (${recs.length} job${recs.length > 1 ? 's' : ''}). Art appears as it finishes — usually minutes, at most 24 h.`);
    } catch (err) { updateArtStatus('Batch failed: ' + err.message); }
    return;
  }
  queue(jobs);
});
$('#genStop').addEventListener('click', () => { stopFlag = true; pending.length = 0; updateArtStatus('Stopping after the cards in progress…'); });

// ---------- viewer ----------
const viewer = { i: -1, fi: 0 };
const dlg = $('#viewer');
async function openViewer(i, fi) {
  viewer.i = i; viewer.fi = fi;
  openModal(dlg);
  await refreshViewer();
}
async function refreshViewer() {
  if (viewer.i < 0 || !dlg.open) return;
  refreshRestore().catch(() => {});
  const d = deck[viewer.i]; const fi = viewer.fi; const key = artKey(d.card, fi);
  $('#viewerName').textContent = d.card.faces[fi].name;
  $('#viewerLink').href = d.card.scryfall_uri;
  $('#viewerExtra').value = extras[key] || '';
  $('#vFlip').hidden = d.card.faces.length < 2;
  const hasImport = fi === 0 && !!(await store.get(printKey(d.card)));
  $('#vPrintWrap').hidden = !hasImport;
  $('#vCheck').hidden = !(hasImport && d.printMode === 'image');
  $('#vSwapWrap').hidden = !d.card.dfc; $('#vSwap').checked = !!d.swapFaces;
  const fromColl = d.custom ? 0 : collOwned(d.card);
  $('#vOwn').value = ownedOf(d); $('#vOwnReset').hidden = d.ownOverride == null;
  $('#vOwnHint').textContent = `of ${d.entry.qty} in the deck${coll.sources.length ? ` · collection says ${fromColl}` : ''}`;
  $('#vReskin').value = d.reskin?.[fi] || ''; $('#vReskin').placeholder = `e.g. a new name instead of “${d.card.faces[fi].name}”`;
  if (hasImport) $('#vPrintMode').value = d.printMode === 'image' ? 'image' : 'frame';
  $('#viewerImg').src = await renderFaceURL(d, fi, { scale: 0.6 });
  const { rec } = await getArt(key);
  $('#vVer').textContent = rec ? `${rec.cur + 1}/${rec.versions.length}` : '0/0';
  $('#vReroll').textContent = rec ? 'Reroll art' : 'Generate art';
  $('#vReroll').disabled = busy.has(key);
  const st = $('#vStatus');
  st.textContent = busy.has(key) ? 'Generating…' : (errors.get(key) || '');
  st.className = 'status' + (errors.get(key) ? ' err' : '');
}
$('#vPrintMode').addEventListener('change', e => {
  const d = deck[viewer.i];
  d.printMode = e.target.value === 'image' ? 'image' : undefined;
  LS.set('deck-v1', deck); refreshViewer(); refreshTile(viewer.i); updateArtStatus();
});
$('#viewerExtra').addEventListener('input', e => {
  const key = artKey(deck[viewer.i].card, viewer.fi);
  extras[key] = e.target.value; LS.set('extras', extras);
});
// ---------- edit art (tweak, don't reroll) ----------
$('#vEditText').value = settings.lastEdit || '';
$('#vEditText').addEventListener('input', e => { settings.lastEdit = e.target.value; saveSettings(); });
$('#vEditOne').addEventListener('click', async () => {
  const ins = $('#vEditText').value.trim(); if (!ins) { vMsg('Type what to change first.', true); return; }
  const key = artKey(deck[viewer.i].card, viewer.fi);
  if (!(await getArt(key)).url) { vMsg('This card has no art yet. Generate it first, then edit.', true); return; }
  if (!(await spendGuard(1, 1, false, true))) return;
  stopFlag = false; queue([{ i: viewer.i, fi: viewer.fi, edit: ins }]); setTimeout(refreshViewer, 50);
  vMsg('Editing… the result is added as a new version (‹ goes back to the old one).');
});
$('#vEditAll').addEventListener('click', async () => {
  const ins = $('#vEditText').value.trim(); if (!ins) { vMsg('Type what to change first.', true); return; }
  const jobs = [];
  for (let i = 0; i < deck.length; i++) for (let fi = 0; fi < deck[i].card.faces.length; fi++) {
    if (usesImage(deck[i], fi)) continue;
    if ((await getArt(artKey(deck[i].card, fi))).url) jobs.push({ i, fi, edit: ins });
  }
  if (!jobs.length) { vMsg('No cards have art to edit yet.', true); return; }
  if (!confirm(`Apply “${ins}” to the art of ${jobs.length} card face(s)? Each gets a new version; the old art stays one tap back.`)) return;
  const batch = useBatchNow();
  if (!(await spendGuard(jobs.length, 1, batch))) return;
  if (batch) {
    const c = await refreshConn(); if (!c.ok) { vMsg(c.label, true); return; }
    const items = [];
    for (const { i, fi } of jobs) { const key = artKey(deck[i].card, fi); items.push({ key, prompt: editPrompt(ins), refImages: [(await getArt(key)).url], target: { kind: 'art', key } }); }
    try {
      const recs = await submitBatch(items, { model: settings.model, kind: 'art', ctx: batchCtx(c), label: `edit ${items.length} card art` });
      items.forEach(it => batchArt.add(it.key)); renderGrid(); renderBatchBars(); scheduleBatchPoll(5000);
      vMsg(`Sent ${items.length} edits as a half-price batch (${recs.length} job${recs.length > 1 ? 's' : ''}). New versions appear as they finish.`);
    } catch (err) { vMsg('Batch failed: ' + err.message, true); }
    return;
  }
  stopFlag = false; queue(jobs);
  vMsg(`Editing ${jobs.length} card face(s)… each result is added as a new version.`);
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
  await addArtVersion(key, img, { name: deck[viewer.i].card.name, face: viewer.fi, kind: 'upload', autosave: false }); e.target.value = '';
  await refreshViewer(); refreshTile(viewer.i); updateArtStatus();
});
$('#vPng').addEventListener('click', async () => {
  const d = deck[viewer.i];
  const url = await renderFaceURL(d, viewer.fi, { type: 'image/png' });
  const blob = await (await fetch(url)).blob();
  await saveBlob(blob, `${d.card.faces[viewer.fi].name.replace(/[^\w\- ]+/g, '').trim()}.png`);
});
onTap($('#vClose'), () => closeModal(dlg));

// ---------- find art ----------
const findCtx = () => ({ serverBase: studio.base || '', serverOk: !!studio.info, serverMpc: !!studio.info?.mpc, token: settings.token, mpcServer: settings.mpcServer });
let findResults = [], findSel = null;
function vMsg(t, err = false) { const st = $('#vStatus'); st.textContent = t; st.className = 'status' + (err ? ' err' : ''); }
$('#vFindGo').addEventListener('click', async () => {
  const d = deck[viewer.i]; if (!d) return;
  const src = $('#vSrc').value;
  $('#vResults').innerHTML = '<div class="spin"></div>'; $('#vPick').hidden = true; findSel = null;
  try {
    findResults = src === 'mpc' ? await mpcArts(d.card, viewer.fi, findCtx()) : await scryfallArts(d.card, viewer.fi);
    $('#vResults').innerHTML = findResults.length
      ? findResults.map((r, n) => `<img loading="lazy" data-n="${n}" src="${esc(r.thumb)}" alt="${esc(r.label)}" title="${esc(r.label)}" referrerpolicy="no-referrer" />`).join('')
      : '<p class="hint small">Nothing found for this card.</p>';
    vMsg(findResults.length ? `${findResults.length} image(s). Tap one to choose it.` : '');
  } catch (e) { $('#vResults').innerHTML = ''; vMsg('Search failed: ' + e.message, true); }
});
$('#vResults').addEventListener('click', e => {
  const im = e.target.closest('img[data-n]'); if (!im) return;
  findSel = findResults[+im.dataset.n];
  $('#vResults').querySelectorAll('img').forEach(x => x.classList.toggle('sel', x === im));
  $('#vPick').hidden = false; $('#vPickImg').src = findSel.preview;
  $('#vPickInfo').textContent = findSel.label;
  $('#vUseArt').hidden = !findSel.art;
  $('#vUseCard').disabled = viewer.fi !== 0;
  $('#vUseCard').title = viewer.fi !== 0 ? 'Whole-card images are used for the front face' : '';
});
$('#vUseCard').addEventListener('click', async () => {
  const d = deck[viewer.i]; if (!d || !findSel) return;
  vMsg('Downloading the full image…');
  try {
    const img = await toCardImage(await imageData(findSel.full, findCtx()), W, H);
    await store.set(printKey(d.card), img);
    d.printMode = 'image'; d.printVer = (d.printVer || 0) + 1; d.printFrom = findSel.source;
    LS.set('deck-v1', deck);
    await refreshViewer(); refreshTile(viewer.i); updateArtStatus();
    vMsg('Using this card image. Tap “Check this card’s text” to compare it with Scryfall.');
  } catch (e) { vMsg(e.message, true); }
});
$('#vUseArt').addEventListener('click', async () => {
  const d = deck[viewer.i]; if (!d || !findSel?.art) return;
  vMsg('Downloading the art…');
  try {
    const key = artKey(d.card, viewer.fi);
    const img = await downscale(await imageData(findSel.art, findCtx()), 1400);
    await addArtVersion(key, img, { name: d.card.name, face: viewer.fi, kind: 'found art' });
    if (viewer.fi === 0 && d.printMode === 'image') { delete d.printMode; LS.set('deck-v1', deck); }
    await refreshViewer(); refreshTile(viewer.i); updateArtStatus();
    vMsg('Art added to this card in your frame.');
  } catch (e) { vMsg(e.message, true); }
});

// send card images to Convert to compare their text with Scryfall (and patch it there)
async function checkCardImages(list) {
  if (!list.length) return false;
  const files = [];
  for (const { name, url } of list) files.push(new File([await (await fetch(url)).blob()], `${fileSafe(name)}.png`, { type: 'image/png' }));
  const keep = [$('#cvRows').value, $('#cvCols').value];
  $('#cvRows').value = '1'; $('#cvCols').value = '1';
  const before = cv.length;
  await sendToConvert(files);
  await new Promise(r => setTimeout(r, 400));
  while (cvBusy) await new Promise(r => setTimeout(r, 300));
  [$('#cvRows').value, $('#cvCols').value] = keep;
  // we already know which card each image is: use that where the reader couldn't tell
  const added = cv.slice(before);
  for (let k = 0; k < added.length && k < list.length; k++) if (!added[k].card || added[k].card.name !== list[k].name) await cvSetName(added[k], list[k].name);
  cvSave(); renderCvList();
  cvStatus(`Checked ${added.length} card image(s) against Scryfall. Open a card to compare, then use Patch text to fix it and “Add to deck”.`);
  return true;
}
$('#vOwn').addEventListener('change', e => {
  const d = deck[viewer.i]; if (!d) return;
  d.ownOverride = Math.max(0, Math.min(99, parseInt(e.target.value, 10) || 0)); LS.set('deck-v1', deck);
  $('#vOwnReset').hidden = false; renderCollection(); renderPrintUI();
});
$('#vOwnReset').addEventListener('click', () => { const d = deck[viewer.i]; if (!d) return; delete d.ownOverride; LS.set('deck-v1', deck); refreshViewer(); renderCollection(); renderPrintUI(); });
let reskinTimer;
$('#vReskin').addEventListener('input', e => {
  const d = deck[viewer.i]; if (!d) return;
  const v = e.target.value; d.reskin = { ...(d.reskin || {}) };
  if (v.trim()) d.reskin[viewer.fi] = v; else delete d.reskin[viewer.fi];
  if (!Object.keys(d.reskin).length) delete d.reskin;
  LS.set('deck-v1', deck);
  clearTimeout(reskinTimer); reskinTimer = setTimeout(() => { refreshViewer(); refreshTile(viewer.i); }, 400);
});
$('#vSwap').addEventListener('change', e => { const d = deck[viewer.i]; if (!d) return; d.swapFaces = e.target.checked; LS.set('deck-v1', deck); vMsg(e.target.checked ? 'This card will print with its faces swapped.' : 'Faces print in the normal order.'); });
$('#vFrameEdit').addEventListener('click', () => {
  fview.i = viewer.i; fview.fi = viewer.fi; fScope = 'card';
  closeModal(dlg); showTab('frame');
});
$('#vCheck').addEventListener('click', async () => {
  const d = deck[viewer.i]; const url = d && await store.get(printKey(d.card)); if (!url) return;
  closeModal(dlg); await checkCardImages([{ name: d.card.name, url }]);
});
$('#checkImages').addEventListener('click', async () => {
  const list = [];
  for (const d of deck) if (d.printMode === 'image') { const url = await store.get(printKey(d.card)); if (url) list.push({ name: d.card.name, url }); }
  if (!list.length) { $('#artStatus').textContent = 'No cards print from a card image yet. Use “Find art” on a card and pick “Use this whole card” first.'; return; }
  await checkCardImages(list);
});
onTap($('#vX'), () => closeModal(dlg));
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
// "Only this card": edits go to that card face's own profile instead of the all-cards frame
let fScope = 'all';
const scopeKey = () => { const it = previewItem(); return it.key === 'sample' ? null : cardFrameKey(it.card, fview.fi); };
const effFrame = () => (fScope === 'card' && scopeKey() ? { ...frame, ...(cardFrames[scopeKey()] || {}) } : frame);
function setFrameValue(k, v) {
  if (fScope === 'card' && scopeKey()) { const ck = scopeKey(); cardFrames[ck] = { ...(cardFrames[ck] || {}), [k]: v }; }
  else frame[k] = v;
}
function syncScopeUI() {
  const ck = scopeKey(), own = ck && cardFrames[ck] && Object.keys(cardFrames[ck]).length;
  $('#fScope').value = fScope; $('#fScope').disabled = !ck;
  $('#fCardReset').hidden = !(fScope === 'card' && own);
  $('#fCardAll').hidden = !own;
  $('#fScopeNote').textContent = !ck ? 'Check a decklist to give single cards their own settings.'
    : fScope === 'card' ? `Editing only ${previewItem().card.faces[fview.fi].name}.${own ? ' It has its own settings.' : ''}`
    : own ? 'This card has its own settings (switch to “Only this card” to change them).' : '';
}
function syncFrameControls() {
  const fr = effFrame();
  syncScopeUI();
  document.querySelectorAll('#tab-frame [data-k]').forEach(el => {
    const k = el.dataset.k, v = fr[k];
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.type === 'color') el.value = (v === 'auto' || v === 'same') ? (AUTO_DEFAULTS[k] || '#888888') : v;
    else el.value = String(v);
    if (el.type === 'range') showVal(el);
  });
  document.querySelectorAll('#tab-frame [data-auto]').forEach(el => {
    el.checked = fr[el.dataset.auto] === (el.dataset.autoValue || 'auto');
    el.closest('.autoc').querySelector('input[type=color]').disabled = el.checked;
  });
}
let frameTimer;
function frameChanged() {
  LS.set('frame-v1', frame); LS.set('frame-card-v1', cardFrames);
  frameVer++;
  clearTimeout(frameTimer);
  frameTimer = setTimeout(renderFramePreview, 90);
}
function setFrame(values) {
  if (fScope === 'card' && scopeKey()) cardFrames[scopeKey()] = { ...DEFAULT_FRAME, ...values };
  else frame = { ...DEFAULT_FRAME, ...values };
  fillFontSelects(); syncFrameControls(); frameChanged();
}
document.querySelectorAll('#tab-frame [data-k]').forEach(el => el.addEventListener('input', () => {
  const k = el.dataset.k;
  setFrameValue(k, el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value);
  syncScopeUI();
  if (el.type === 'range') showVal(el);
  frameChanged();
}));
document.querySelectorAll('#tab-frame [data-auto]').forEach(el => el.addEventListener('change', () => {
  const k = el.dataset.auto;
  const color = el.closest('.autoc').querySelector('input[type=color]');
  setFrameValue(k, el.checked ? (el.dataset.autoValue || 'auto') : color.value);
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
  userPresets[name] = { ...effFrame() }; LS.set('frame-user-presets', userPresets); renderPresetButtons();
});
$('#fExport').addEventListener('click', async () => {
  const data = { app: 'mtg-alt-art-studio', kind: 'frame-presets', current: frame, presets: userPresets };
  await saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'azorize-frames.json');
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
$('#fScope').addEventListener('change', e => { fScope = e.target.value; syncFrameControls(); });
$('#fCardAll').addEventListener('click', () => {
  const ck = scopeKey(); if (!ck || !cardFrames[ck]) return;
  if (!confirm('Use this card’s frame settings on every card?')) return;
  frame = { ...frame, ...cardFrames[ck] };
  delete cardFrames[ck];
  fScope = 'all'; fillFontSelects(); syncFrameControls(); frameChanged();
  $('#fScopeNote').textContent = 'Applied to all cards.';
});
$('#fCardReset').addEventListener('click', () => { const ck = scopeKey(); if (ck) delete cardFrames[ck]; syncFrameControls(); frameChanged(); });
$('#fCard').addEventListener('change', e => { fview.i = +e.target.value; fview.fi = 0; syncFrameControls(); renderFramePreview(); });
$('#fFlip').addEventListener('click', () => { fview.fi = fview.fi ? 0 : 1; syncFrameControls(); renderFramePreview(); });

// Build a preset from a card image's border and colours, apply it, and save it.
async function matchAndSave(sourceCanvas, defaultName) {
  const { values, report } = matchFrame(sourceCanvas);
  const previous = { ...frame };
  frame = { ...frame, ...values };
  frameChanged();
  let name = (prompt(`Frame matched: ${report}\n\nName this preset to save it:`, defaultName.slice(0, 40)) || '').trim().slice(0, 40);
  if (!name) { frame = previous; frameChanged(); return null; }
  if (userPresets[name] && !confirm(`Replace your preset “${name}”?`)) { frame = previous; frameChanged(); return null; }
  userPresets[name] = { ...frame };
  LS.set('frame-user-presets', userPresets);
  renderPresetButtons();
  if (document.querySelector('#tab-frame.active')) { fillFontSelects(); syncFrameControls(); }
  return name;
}
$('#fMatchFile').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try {
    const c = await urlToCanvas(await readFileAsDataURL(file));
    const name = await matchAndSave(c, `Matched · ${file.name.replace(/\.[^.]+$/, '')}`);
    if (name) { fillFontSelects(); syncFrameControls(); }
  } catch (err) { alert('Could not read that image: ' + err.message); }
});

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
// settings.print = the current print settings (kept automatically); userPrintPresets = your library
if (!settings.print) settings.print = { ...PRINT_BASE, duplex: settings.duplex ?? true, backMode: settings.backMode || 'all',
  marks: settings.marks === false ? 'none' : 'corners', gap: +settings.gap || 0, offX: +settings.offX || 0, offY: +settings.offY || 0 };
let P = { ...PRINT_BASE, ...settings.print };
let userPrintPresets = LS.get('print-presets-v1', {});
function allPrintPresets() { return { ...Object.fromEntries(Object.entries(BUILTIN_PRINT_PRESETS).map(([k, v]) => [k, { ...PRINT_BASE, ...v }])), ...userPrintPresets }; }
const presetEq = (a, b2) => Object.keys(PRINT_BASE).every(k => String(a[k] ?? PRINT_BASE[k]) === String(b2[k] ?? PRINT_BASE[k]));
function renderPrintUI() {
  const all = allPrintPresets(), cur = Object.keys(all).find(k => presetEq(all[k], P));
  const mine = Object.keys(userPrintPresets);
  $('#pPreset').innerHTML = (cur ? '' : '<option value="">Last used (edited)</option>') +
    `<optgroup label="Built-in">${Object.keys(BUILTIN_PRINT_PRESETS).map(k => `<option>${esc(k)}</option>`).join('')}</optgroup>` +
    (mine.length ? `<optgroup label="My presets">${mine.map(k => `<option>${esc(k)}</option>`).join('')}</optgroup>` : '');
  $('#pPreset').value = cur || '';
  $('#pDelete').disabled = !cur || !(cur in userPrintPresets);
  document.querySelectorAll('[data-p]').forEach(el => { const v = P[el.dataset.p] ?? PRINT_BASE[el.dataset.p]; if (el.type === 'checkbox') el.checked = v !== false; else el.value = v ?? ''; });
  document.querySelectorAll('.p-custom').forEach(el => (el.hidden = P.page !== 'custom'));
  $('#pBackMode').value = P.duplex === false ? 'none' : P.backMode;
  const L = printLayout(P), pg = pageSize(P);
  $('#pPreview').innerHTML = previewSVG(P);
  const nDeck = P.srcDeck === false ? 0 : deck.filter(d => (P.which === 'dfc' ? d.card.dfc : P.which === 'single' ? !d.card.dfc : true)).reduce((t, d) => t + (P.proxyMode === 'missing' ? needOf(d) : d.entry.qty), 0);
  const nCv = !P.srcConvert || P.which === 'dfc' ? 0 : cvPrintItems().length;
  const nMy = !P.srcImages || P.which === 'dfc' ? 0 : myImgs.reduce((t, m) => t + (m.qty ?? 1), 0);
  const n = nDeck + nCv + nMy;
  $('#pSummary').textContent = `${(PAGES_LABEL[P.page] || 'Custom')} ${P.orientation}, ${Math.round(pg.w)}×${Math.round(pg.h)} mm · ${L.cols}×${L.rows} = ${L.per} cards per page` +
    (P.bleed ? ` · ${P.bleed} mm bleed` : '') + (P.gap ? ` · ${P.gap} mm gaps` : '') + (n ? ` · ${[nDeck && `${nDeck} deck`, nCv && `${nCv} converted`, nMy && `${nMy} of my images`].filter(Boolean).join(' + ')}${[nDeck, nCv, nMy].filter(Boolean).length > 1 ? ` = ${n}` : ''} cards on ${Math.ceil(n / L.per)} page(s)` : ' · nothing selected to print');
}
const PAGES_LABEL = { letter: 'US Letter', a4: 'A4', legal: 'US Legal', tabloid: 'Tabloid', a3: 'A3', custom: 'Custom' };
// older settings used one "source" value
if (P.source) { if (P.source === 'convert') { P.srcDeck = false; P.srcConvert = true; } else if (P.source === 'both') { P.srcDeck = true; P.srcConvert = true; } delete P.source; }
function printChanged() { settings.print = { ...P }; saveSettings(); renderPrintUI(); if ($('#koBox')?.open) koLater(); }
document.querySelectorAll('[data-p]').forEach(el => el.addEventListener('change', () => {
  const k = el.dataset.p, num = el.type === 'number' || el.type === 'range' || ['cols', 'rows'].includes(k);
  P[k] = el.type === 'checkbox' ? el.checked : num ? (el.value === '' ? PRINT_BASE[k] : +el.value) : el.value;
  printChanged();
}));
$('#pPreset').addEventListener('change', e => { const pr = allPrintPresets()[e.target.value]; if (pr) { P = { ...PRINT_BASE, ...pr }; printChanged(); } });
$('#pBackMode').addEventListener('change', e => { if (e.target.value === 'none') P.duplex = false; else { P.duplex = true; P.backMode = e.target.value; } printChanged(); });
$('#pSave').addEventListener('click', () => {
  const name = (prompt('Name for this print preset:', 'My printer') || '').trim(); if (!name) return;
  if (name in BUILTIN_PRINT_PRESETS) { alert('That name is used by a built-in preset.'); return; }
  userPrintPresets[name] = { ...P }; LS.set('print-presets-v1', userPrintPresets); renderPrintUI();
});
$('#pDelete').addEventListener('click', () => {
  const name = $('#pPreset').value; if (!(name in userPrintPresets) || !confirm(`Delete the preset “${name}”?`)) return;
  delete userPrintPresets[name]; LS.set('print-presets-v1', userPrintPresets); renderPrintUI();
});
$('#pExport').addEventListener('click', async () => {
  const data = { app: 'mtg-alt-art-studio', kind: 'print-presets', current: P, presets: userPrintPresets };
  await saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), 'azorize-print-presets.json');
});
$('#pImport').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try {
    const j = JSON.parse(await file.text());
    const clean = o => Object.fromEntries(Object.entries(o || {}).filter(([k]) => k in PRINT_BASE));
    const got = Object.entries(j.presets || {}).filter(([k]) => !(k in BUILTIN_PRINT_PRESETS));
    for (const [k, v] of got) userPrintPresets[k] = { ...PRINT_BASE, ...clean(v) };
    LS.set('print-presets-v1', userPrintPresets);
    $('#printStatus').className = 'status'; $('#printStatus').textContent = `Imported ${got.length} print preset(s).`;
    renderPrintUI();
  } catch { $('#printStatus').className = 'status err'; $('#printStatus').textContent = 'That file isn’t a print preset file.'; }
});
renderPrintUI();
async function showBack() { $('#backPreview').style.backgroundImage = `url(${await renderBackURL()})`; }
$('#backFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  backImage = await downscale(await readFileAsDataURL(f), 1100);
  await store.set('backImage', backImage); e.target.value = ''; showBack();
});
$('#backClear').addEventListener('click', async () => { backImage = null; await store.del('backImage'); showBack(); });

// ---------- gold / coloured paper: print one colour as white ----------
const koOpts = () => ({ color: P.koColor, tol: +P.koTol, soft: +P.koSoft, lightness: +P.koLight });
async function koFace(d, fi, opts, on) {
  if (!on) return renderFaceURL(d, fi, opts);
  if (P.koTarget === 'art' && !usesImage(d, fi)) return renderFaceURL(d, fi, { ...opts, artFilter: async u => (await knockoutURL(u, koOpts(), { type: 'image/png' })).url });
  return (await knockoutURL(await renderFaceURL(d, fi, opts), koOpts(), { type: 'image/png' })).url;
}
let koSrc = null, koTimer;
async function renderKoPreview() {
  const cvs = $('#koCanvas'), info = $('#koInfo');
  $('#koTag').textContent = P.koOn ? 'on' : '';
  if (!deck.length) { info.textContent = 'Check a decklist to preview your cards here.'; cvs.hidden = true; return; }
  cvs.hidden = false;
  const i = Math.min(+$('#koCard').value || 0, deck.length - 1), d = deck[i];
  koSrc = await renderFaceURL(d, 0, { type: 'image/png' });            // original, for picking colours
  const out = await koFace(d, 0, { type: 'image/png' }, true);
  const share = (await knockoutURL(koSrc, koOpts())).share;
  const im = await new Promise(r => { const x = new Image(); x.onload = () => r(x); x.src = out; });
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; c.getContext('2d').drawImage(im, 0, 0);
  const show = $('#koSim').checked ? onPaper(c, P.paperColor) : c;
  cvs.width = 372; cvs.height = 520; const x = cvs.getContext('2d'); x.clearRect(0, 0, 372, 520); x.drawImage(show, 0, 0, 372, 520);
  info.textContent = `${Math.round(share * 100)}% of this card prints as white (paper shows through).` + (P.koOn ? '' : ' Turn the option on to use it when you print.');
}
function koLater() { clearTimeout(koTimer); koTimer = setTimeout(() => renderKoPreview().catch(() => {}), 250); }
function fillKoCards() { $('#koCard').innerHTML = deck.map((d, i) => `<option value="${i}">${esc(d.card.name)}</option>`).join(''); }
$('#koBox').addEventListener('toggle', () => { if ($('#koBox').open) { fillKoCards(); koLater(); } });
$('#koCard').addEventListener('change', koLater);
$('#koSim').addEventListener('change', koLater);
// live preview while sliding
document.querySelectorAll('#koBox [data-p]').forEach(el => el.addEventListener('input', () => {
  P[el.dataset.p] = el.type === 'range' ? +el.value : el.type === 'checkbox' ? el.checked : el.value; koLater();
}));
// tap the card to pick the colour to remove
$('#koCanvas').addEventListener('click', async e => {
  if (!koSrc) return;
  e.stopPropagation();
  const r = e.target.getBoundingClientRect(), im = await new Promise(res => { const x = new Image(); x.onload = () => res(x); x.src = koSrc; });
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d'); x.drawImage(im, 0, 0);
  const px = Math.round((e.clientX - r.left) / r.width * im.width), py = Math.round((e.clientY - r.top) / r.height * im.height);
  const d = x.getImageData(Math.max(0, px - 2), Math.max(0, py - 2), 5, 5).data; let R = 0, G = 0, B = 0;
  for (let k = 0; k < d.length; k += 4) { R += d[k]; G += d[k + 1]; B += d[k + 2]; }
  const n = d.length / 4, hx = v => Math.round(v / n).toString(16).padStart(2, '0');
  P.koColor = `#${hx(R)}${hx(G)}${hx(B)}`; printChanged(); koLater();
});

// every printed copy of every card: [{ d, front, back }] (images at 300 DPI, no bleed)
// every printed copy of every card: [{ d, front, back }] (images at 300 DPI, no bleed)
// Copies of a card with several art versions use each version before repeating one,
// unless "selected art only" is on. Double-faced cards can have their faces swapped.
// Converted cards as print items: their finished image (or the upscaled scan) prints as-is.
function cvPrintItems() {
  return cv.filter(e => e.result || e.img).filter(e => {
    if (P.proxyMode !== 'missing' || !e.card || !coll.sources.length) return true;
    return collOwned(e.card) < 1;
  }).map(e => {
    const name = e.card?.name || e.name || 'Converted card';
    return { key: 'cv:' + e.id, entry: { qty: 1, name }, card: { name, faces: [{ name: e.card?.faces?.[0]?.name || name }], dfc: false, custom: true }, cvImg: e.result || e.img, converted: true };
  });
}
async function deckSlots(st, limit = 0, forPdf = false) {
  const imgs = new Map();
  const wantBack = P.duplex !== false;
  const cardBack = wantBack && P.backMode === 'all' ? await renderBackURL() : null;
  const which = P.which || 'all';
  const slots = [];
  if (P.srcDeck !== false) for (const d of deck) {
    if (which === 'dfc' && !d.card.dfc) continue;
    if (which === 'single' && d.card.dfc) continue;
    const copies = P.proxyMode === 'missing' ? needOf(d) : d.entry.qty;
    for (let n = 0; n < copies; n++) slots.push({ d, n });
  }
  if (P.srcConvert && which !== 'dfc') for (const d of cvPrintItems()) slots.push({ d, n: 0 });
  if (P.srcImages && which !== 'dfc') for (const d of await myPrintItems()) for (let n = 0; n < d.entry.qty; n++) slots.push({ d, n });
  const use = limit ? slots.slice(0, limit) : slots;
  const face = async (d, fi, n, k, isBack = false) => {
    let version = null;
    if (P.varyArt !== false && !d.cvImg && !usesImage(d, fi)) {
      const rec = await store.get(artKey(d.card, fi));
      const cnt = rec?.versions?.length || 0;
      if (cnt > 1) version = ((rec.cur ?? cnt - 1) + n) % cnt;
    }
    const ko = forPdf && P.koOn && (!isBack || P.koBacks);
    const id = `${d.key}|${fi}|${version}|${ko}`;
    if (!imgs.has(id) && d.cvImg) { st.textContent = `Adding ${k} of ${use.length}: ${d.card.name}`; imgs.set(id, ko && !d.raw ? (await knockoutURL(d.cvImg, koOpts(), { type: 'image/png' })).url : d.cvImg); }
    if (!imgs.has(id)) { st.textContent = `Rendering ${k} of ${use.length}: ${d.card.name}`; imgs.set(id, await koFace(d, fi, { type: 'image/png', version }, ko)); }
    return imgs.get(id);
  };
  const out = [];
  let k = 0;
  for (const { d, n } of use) {
    k++;
    const fFront = d.card.dfc && d.swapFaces ? 1 : 0, fBack = 1 - fFront;
    const front = await face(d, fFront, n, k);
    const dfcBack = d.card.dfc ? await face(d, fBack, n, k, true) : null;
    out.push({ d, front, back: wantBack ? (dfcBack || cardBack) : null, dfcBack, cardBack, frontFace: fFront, backFace: fBack });
  }
  return out;
}
const fileBase = () => (projCur?.name ? safeName(projCur.name).replace(/\s+/g, '-').toLowerCase() : 'azorize');
function printEmpty(st) {
  if ((P.srcDeck !== false && deck.length) || (P.srcConvert && cv.length) || (P.srcImages && myImgs.length)) return false;
  st.textContent = !P.srcDeck && !P.srcConvert && !P.srcImages ? 'Tick at least one place under “Cards from”.'
    : 'Nothing to print yet: ' + [P.srcDeck !== false && 'check a deck list', P.srcConvert && 'split cards in Convert', P.srcImages && 'add images under My images'].filter(Boolean).join(', or ') + '.';
  st.className = 'status err'; return true;
}
async function makePdf(limit) {
  const st = $('#printStatus');
  if (printEmpty(st)) return;
  st.className = 'status';
  $('#buildPdf').disabled = $('#testPdf').disabled = true;
  try {
    const L = printLayout(P);
    const { total, done } = await updateArtStatus();
    const raw = await deckSlots(st, limit ? L.per : 0, true);
    const q = P.quality === 'max' ? { type: 'image/png' } : { type: 'image/jpeg', q: 0.92 };
    const bled = new Map();
    const bleedOf = async url => { if (!url) return null; if (!bled.has(url)) bled.set(url, await addBleed(url, P, q).then(u => (P.bleed ? u : toFmt(u, q)))); return bled.get(url); };
    const out = [];
    // short-edge duplex: backs are turned upside down so they land the right way up
    if (P.koOn && P.koBacks) for (const sl of raw) if (sl.back && sl.back === sl.cardBack) sl.back = (await knockoutURL(sl.back, koOpts())).url;
    const turned = new Map();
    const turn = async url => {
      if (!url || P.flip !== 'short') return url;
      if (!turned.has(url)) {
        const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
        const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
        const x = c.getContext('2d'); x.translate(c.width, c.height); x.rotate(Math.PI); x.drawImage(im, 0, 0);
        turned.set(url, c.toDataURL('image/png'));
      }
      return turned.get(url);
    };
    for (const sl of raw) out.push({ front: await bleedOf(sl.front), back: await bleedOf(await turn(sl.back)) });
    st.textContent = 'Assembling PDF…';
    await new Promise(r => setTimeout(r, 30));
    const { doc, sheets } = buildPdf(out, P, { onProgress: m => (st.textContent = m) });
    const blob = doc.output('blob');
    const saved = await saveBlob(blob, `${fileBase()}-${limit ? 'test-sheet' : 'cards'}.pdf`);
    refreshExportUI();
    const hasBacks = out.some(o => o.back);
    st.textContent = `Saved to ${saved.where}. PDF: ${out.length} cards on ${sheets} sheet(s)${hasBacks ? ' with back pages' : ''}. Print at 100% / Actual size${hasBacks ? `, two-sided, flip on ${P.flip === 'short' ? 'short' : 'long'} edge` : ''}.` +
      (done < total ? ` Note: ${total - done} face(s) had no art yet and printed with a placeholder.` : '');
  } catch (e) {
    st.textContent = 'PDF failed: ' + e.message; st.className = 'status err';
  } finally { $('#buildPdf').disabled = $('#testPdf').disabled = false; }
}
async function toFmt(url, { type, q }) {
  if (url.startsWith(`data:${type}`)) return url;
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; c.getContext('2d').drawImage(img, 0, 0);
  return c.toDataURL(type, q);
}
const dataToBlob = async url => (await fetch(url)).blob();
const fileSafe = t => String(t).replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim() || 'card';

// Card images with bleed, one per card (and back), named “Card Name (Artist).png”.
async function exportBleedZip() {
  const st = $('#printStatus'); st.className = 'status';
  if (printEmpty(st)) return;
  try {
    const raw = await deckSlots(st);
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip(), seen = new Set(), names = new Set();
    const put = async (url, name) => {
      if (seen.has(url)) return; seen.add(url);
      let nm = fileSafe(name), n = 2; while (names.has(nm)) nm = `${fileSafe(name)} ${n++}`; names.add(nm);
      zip.file(`${nm}.png`, await dataToBlob(await addBleed(url, P, { type: 'image/png' })));
    };
    for (const sl of raw) {
      st.textContent = `Adding ${sl.d.card.name}…`;
      await put(sl.front, sl.d.card.faces[sl.frontFace].name);
      if (sl.dfcBack) await put(sl.dfcBack, sl.d.card.faces[sl.backFace].name);
    }
    if (raw[0]?.cardBack) zip.file('card back.png', await dataToBlob(await addBleed(raw[0].cardBack, P, { type: 'image/png' })));
    const blob = await zip.generateAsync({ type: 'blob' });
    const saved = await saveBlob(blob, `${fileBase()}-bleed.zip`); refreshExportUI();
    st.textContent = `Saved ${names.size} card image(s)${P.bleed ? ` with ${P.bleed} mm bleed` : ' (no bleed — set one in Advanced)'} to ${saved.where}.`;
  } catch (e) { st.textContent = 'Export failed: ' + e.message; st.className = 'status err'; }
}

// MPC Autofill order: order.xml + cards/… images. The desktop tool accepts a local file path as
// the image id, so it uploads these files to MakePlayingCards without any Google Drive.
async function exportMpcOrder() {
  const st = $('#printStatus'); st.className = 'status';
  if (printEmpty(st)) return;
  try {
    const raw = await deckSlots(st);
    if (raw.length > 612) { st.textContent = 'MakePlayingCards orders hold at most 612 cards.'; st.className = 'status err'; return; }
    const MP = { ...P, bleed: 3.175, bleedType: P.bleedType === 'black' ? 'black' : 'mirror' }; // ⅛ inch, as MPC expects
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip(), files = new Map(), fronts = new Map(), backs = new Map();
    const addImg = async (url, name) => {
      if (files.has(url)) return files.get(url);
      let path = `cards/${fileSafe(name)}.png`, n = 2;
      while ([...files.values()].includes(path)) path = `cards/${fileSafe(name)} ${n++}.png`;
      zip.file(path, await dataToBlob(await addBleed(url, MP, { type: 'image/png' })));
      files.set(url, path); return path;
    };
    for (let i = 0; i < raw.length; i++) {
      const sl = raw[i];
      st.textContent = `Preparing ${i + 1} of ${raw.length}: ${sl.d.card.name}`;
      const fn = sl.d.card.faces[sl.frontFace].name, bn = sl.d.card.faces[sl.backFace]?.name;
      const fp = await addImg(sl.front, fn);
      if (!fronts.has(fp)) fronts.set(fp, { name: fn, slots: [] }); fronts.get(fp).slots.push(i);
      if (sl.dfcBack) { const bp = await addImg(sl.dfcBack, bn); if (!backs.has(bp)) backs.set(bp, { name: bn, slots: [] }); backs.get(bp).slots.push(i); }
    }
    const cardBackPath = raw[0].cardBack ? await addImg(raw[0].cardBack, 'card back') : (await addImg(await renderBackURL(), 'card back'));
    const x = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const cardXml = m => [...m.entries()].map(([path, v]) => `    <card>\n      <id>${x(path)}</id>\n      <sourceType>Local File</sourceType>\n      <slots>${v.slots.join(',')}</slots>\n      <name>${x(path.split('/').pop())}</name>\n      <query>${x(v.name.toLowerCase())}</query>\n    </card>`).join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<order>\n  <details>\n    <quantity>${raw.length}</quantity>\n    <stock>(S30) Standard Smooth</stock>\n    <foil>false</foil>\n  </details>\n  <fronts>\n${cardXml(fronts)}\n  </fronts>\n  <backs>\n${cardXml(backs)}\n  </backs>\n  <cardback>${x(cardBackPath)}</cardback>\n</order>\n`;
    zip.file('order.xml', xml);
    zip.file('READ ME.txt', `MPC Autofill order made by Azorize\n\n1. Unzip this folder.\n2. Put the MPC Autofill desktop tool (autofill.exe / autofill) in this folder.\n3. Run it and pick order.xml. It uploads the images in "cards" to MakePlayingCards and fills your project.\n\nCards: ${raw.length}. Images include a 1/8 inch bleed. Every card is marked as a playtest proxy, not for sale.\n`);
    const blob = await zip.generateAsync({ type: 'blob' });
    const saved = await saveBlob(blob, `${fileBase()}-mpc-order.zip`); refreshExportUI();
    st.textContent = `Saved an MPC Autofill order (${raw.length} cards, ${files.size} images) to ${saved.where}.`;
  } catch (e) { st.textContent = 'Export failed: ' + e.message; st.className = 'status err'; }
}
$('#exBleedZip').addEventListener('click', exportBleedZip);
$('#exMpc').addEventListener('click', exportMpcOrder);
$('#buildPdf').addEventListener('click', () => makePdf());
$('#testPdf').addEventListener('click', () => makePdf(true));

// ---------- settings tab ----------
$('#mpcServer').value = settings.mpcServer || '';
$('#mpcServer').addEventListener('change', e => { settings.mpcServer = e.target.value.trim(); saveSettings(); });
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
// ---------- single card maker ----------
let maker = LS.get('maker-v1', { mode: 'custom', id: null, name: '', cost: '', type: '', rules: '', flavor: '', pow: '', tou: '', loy: '', prompt: '', preset: '', qty: 1 });
const MK_ART = 'maker-art';
const mkFields = { reskin: '#mkReskin', name: '#mkName', cost: '#mkCost', type: '#mkType', rules: '#mkRules', flavor: '#mkFlavor', pow: '#mkPow', tou: '#mkTou', loy: '#mkLoy', prompt: '#mkPrompt' };
const COLOR_OF = { W: 'W', U: 'U', B: 'B', R: 'R', G: 'G' };
function mkCard() {
  const cols = [...new Set([...(maker.cost || '').toUpperCase().matchAll(/\{([^}]+)\}/g)].flatMap(m => m[1].split('/')).filter(x => COLOR_OF[x]))];
  const id = 'mk-' + (maker.id || 'draft');
  const face = { name: maker.name || 'Untitled card', mana_cost: maker.cost || '', type_line: maker.type || '', oracle_text: maker.rules || '', flavor_text: maker.flavor || '',
    power: maker.pow !== '' ? maker.pow : null, toughness: maker.tou !== '' ? maker.tou : null, loyalty: maker.loy !== '' ? maker.loy : null, defense: null, colors: cols };
  return { id, oracle_id: id, name: face.name, layout: 'normal', dfc: false, color_identity: cols, set: '', collector_number: '', faces: [face], custom: true };
}
function mkFrame() {
  if (!maker.preset) return frame;
  if (maker.preset.startsWith('u:')) return { ...DEFAULT_FRAME, ...(userPresets[maker.preset.slice(2)] || {}) };
  return { ...DEFAULT_FRAME, ...(FRAME_PRESETS[maker.preset]?.values || {}) };
}
function mkSave() { LS.set('maker-v1', maker); }
function mkSay(t, err = false) { $('#mkStatus').textContent = t; $('#mkStatus').className = 'status' + (err ? ' err' : ''); }
let mkCanvas = document.createElement('canvas'), mkTimer;
async function mkRender() {
  const rec = await store.get(MK_ART);
  const art = rec?.versions?.[rec.cur ?? 0] || null;
  $('#mkVer').textContent = rec?.versions?.length ? `${(rec.cur ?? 0) + 1}/${rec.versions.length}` : 'no art yet';
  const fr = mkFrame(); await ensureFonts(); await loadFonts(fr.titleFont, fr.bodyFont, fr.typeFont);
  const card = mkCard();
  await renderFace(mkCanvas, { face: card.faces[0], card, art, faceIndex: 0, frame: fr, reskin: maker.reskin || '' });
  $('#mkPreview').src = mkCanvas.toDataURL('image/jpeg', 0.9);
}
const mkLater = () => { clearTimeout(mkTimer); mkTimer = setTimeout(() => mkRender().catch(e => mkSay(e.message, true)), 250); };
function mkFill() {
  $('#mkMode').value = maker.mode; $('#mkSf').hidden = maker.mode !== 'scryfall';
  for (const [k, sel] of Object.entries(mkFields)) $(sel).value = maker[k] ?? '';
  $('#mkQty').value = maker.qty || 1;
  $('#mkPreset').innerHTML = '<option value="">My current frame (Frame tab)</option>' +
    Object.entries(FRAME_PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join('') +
    Object.keys(userPresets).map(k => `<option value="u:${esc(k)}">${esc(k)} (mine)</option>`).join('');
  $('#mkPreset').value = maker.preset || '';
}
for (const [k, sel] of Object.entries(mkFields)) $(sel).addEventListener('input', e => { maker[k] = e.target.value; mkSave(); if (k !== 'prompt') mkLater(); });
$('#mkMode').addEventListener('change', e => { maker.mode = e.target.value; mkSave(); $('#mkSf').hidden = maker.mode !== 'scryfall'; });
$('#mkPreset').addEventListener('change', e => { maker.preset = e.target.value; mkSave(); mkLater(); });
$('#mkQty').addEventListener('change', e => { maker.qty = Math.max(1, Math.min(99, +e.target.value || 1)); mkSave(); });
let mkAc;
$('#mkSearch').addEventListener('input', e => {
  clearTimeout(mkAc); const q = e.target.value.trim(); if (q.length < 2) return;
  mkAc = setTimeout(async () => { try { $('#mkNames').innerHTML = (await autocomplete(q)).map(n => `<option value="${esc(n)}">`).join(''); } catch { /* offline */ } }, 250);
});
$('#mkLoad').addEventListener('click', async () => {
  const q = $('#mkSearch').value.trim(); if (!q) return;
  mkSay('Looking it up on Scryfall…');
  try {
    const c = await fuzzyCard(q); if (!c) throw new Error('No card found with that name.');
    const f = c.faces[0];
    Object.assign(maker, { name: f.name, cost: f.mana_cost, type: f.type_line, rules: f.oracle_text, flavor: f.flavor_text || '', pow: f.power ?? '', tou: f.toughness ?? '', loy: f.loyalty ?? '' });
    if (!maker.prompt) maker.prompt = '';
    mkSave(); mkFill(); mkLater();
    mkSay(`Loaded ${f.name}${c.dfc ? ' (front face)' : ''}. Change anything you like.`);
  } catch (e) { mkSay('Lookup failed: ' + e.message, true); }
});
async function mkAddVersion(url) {
  const rec = (await store.get(MK_ART)) || { versions: [], cur: 0 };
  rec.versions.push(url); if (rec.versions.length > 6) rec.versions.shift();
  rec.cur = rec.versions.length - 1; await store.set(MK_ART, rec); mkLater();
}
$('#mkUpload').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  await mkAddVersion(await downscale(await readFileAsDataURL(f), 1600, 'image/jpeg', 0.92)); mkSay('Art added.');
});
const mkStep = d => async () => { const rec = await store.get(MK_ART); if (!rec?.versions?.length) return; rec.cur = (rec.cur + d + rec.versions.length) % rec.versions.length; await store.set(MK_ART, rec); mkLater(); };
$('#mkPrevV').addEventListener('click', mkStep(-1));
$('#mkNextV').addEventListener('click', mkStep(1));
async function mkAI(edit) {
  const c = await refreshConn(); if (!c.ok) { mkSay(c.label, true); return; }
  if (!(await spendGuard(1, 1, false, true))) return;
  const rec = await store.get(MK_ART), cur = rec?.versions?.[rec.cur ?? 0];
  if (edit && !cur) { mkSay('Add or generate art first, then edit it.', true); return; }
  const card = mkCard();
  const prompt = edit ? editPrompt(edit) : buildPrompt(card.faces[0], card, settings.stylePrompt, maker.prompt, $('#mkUseStyle').checked && !!styleRef);
  const ref = edit ? cur : ($('#mkUseStyle').checked ? styleRef : null);
  $('#mkGen').disabled = $('#mkEdit').disabled = true;
  mkSay(edit ? 'Editing the art…' : 'Painting the art… (about 10–30 seconds)');
  try {
    const raw = await generateImage({ prompt, refImage: ref }, aiCtx(c));
    await mkAddVersion(await downscale(await toDataUrl(raw), 1400, 'image/jpeg', 0.92));
    mkSay(edit ? 'Edited. ‹ goes back to the earlier version.' : 'Done. Generate again for another take; ‹ › switch versions.');
  } catch (e) { mkSay('AI failed: ' + e.message, true); }
  finally { $('#mkGen').disabled = $('#mkEdit').disabled = false; }
}
$('#mkGen').addEventListener('click', () => mkAI(null));
$('#mkEdit').addEventListener('click', () => { const t = $('#mkEditText').value.trim(); if (!t) { mkSay('Type what to change first.', true); return; } mkAI(t); });
$('#mkDownload').addEventListener('click', async () => {
  await mkRender();
  const blob = await (await fetch(mkCanvas.toDataURL('image/png'))).blob();
  const saved = await saveBlob(blob, `${fileSafe(maker.name || 'card')}.png`); refreshExportUI();
  mkSay(`Saved to ${saved.where} (63×88 mm at 300 DPI).`);
});
$('#mkAdd').addEventListener('click', async () => {
  if (!maker.name.trim()) { mkSay('Give the card a name first.', true); return; }
  if (!maker.id) maker.id = Date.now().toString(36);
  const card = mkCard();
  const rec = await store.get(MK_ART);
  if (rec?.versions?.length) await store.set(artKey(card, 0), { versions: [...rec.versions], cur: rec.cur ?? 0 });
  if (maker.preset) cardFrames[cardFrameKey(card, 0)] = { ...mkFrame() };
  else delete cardFrames[cardFrameKey(card, 0)];
  LS.set('frame-card-v1', cardFrames);
  const item = { key: 'custom:' + maker.id, custom: true, entry: { name: card.name, qty: maker.qty || 1 }, card, ...(maker.reskin?.trim() ? { reskin: { 0: maker.reskin.trim() } } : {}) };
  const at = deck.findIndex(d => d.key === item.key);
  if (at >= 0) deck[at] = { ...deck[at], ...item }; else deck.push(item);
  LS.set('deck-v1', deck); frameVer++;
  renderDeckList(); renderGrid(); updateArtStatus();
  mkSave();
  mkSay(at >= 0 ? `Updated “${card.name}” in your deck.` : `Added ${maker.qty || 1}× “${card.name}” to your deck. It prints with the rest; Add to deck again after changes to update it.`);
});
$('#mkClear').addEventListener('click', async () => {
  if (!confirm('Start a new card? (Cards you added to the deck stay there.)')) return;
  maker = { mode: maker.mode, id: null, reskin: '', name: '', cost: '', type: '', rules: '', flavor: '', pow: '', tou: '', loy: '', prompt: '', preset: maker.preset, qty: 1 };
  await store.del(MK_ART); mkSave(); mkFill(); mkLater(); mkSay('');
});
mkFill();

// ---------- my collection & what to buy ----------
let coll = { sources: [] };          // [{ id, label, kind, at, total, map: { normName: qty } }]
let collPrices = {};                 // normName -> { sf, ck }
function collOwned(card) {
  const keys = [normName(card.name), normName(card.faces?.[0]?.name)];
  let best = 0;
  for (const src of coll.sources) for (const k of keys) best = Math.max(best, src.map[k] || 0);
  return best;
}
const ownedOf = d => (d.ownOverride != null ? d.ownOverride : d.custom ? 0 : collOwned(d.card));
const needOf = d => Math.max(0, d.entry.qty - ownedOf(d));
async function saveColl() { await store.set('collection-v1', coll); }
async function importCollection(text, label) {
  const r = parseCollection(text, label);
  if (!r.total) { alert(`Couldn’t find any cards in “${label}”.`); return; }
  coll.sources = coll.sources.filter(x => x.label !== label);
  coll.sources.push({ id: Date.now().toString(36), label, kind: r.kind, at: Date.now(), total: r.total, map: r.map });
  await saveColl(); renderCollection(); renderPrintUI();
  $('#collSummary').insertAdjacentHTML('afterbegin', `<p class="hint small">Imported ${r.total} cards from ${esc(label)} (${r.kind}).</p>`);
}
function renderCollection() {
  $('#collSources').innerHTML = coll.sources.map((x, i) => `<span class="chip">${esc(x.kind)}: ${esc(x.label)} · ${x.total} cards<button data-rmc="${i}" aria-label="Remove">×</button></span>`).join('');
  const total = deck.reduce((t, d) => t + d.entry.qty, 0);
  if (!deck.length) { $('#collSummary').textContent = coll.sources.length ? 'Check a decklist to see what you own and what you need.' : ''; $('#collTable').innerHTML = ''; $('#collTag').textContent = ''; return; }
  const own = deck.reduce((t, d) => t + Math.min(d.entry.qty, ownedOf(d)), 0);
  const needed = deck.filter(d => needOf(d) > 0);
  const needN = needed.reduce((t, d) => t + needOf(d), 0);
  $('#collTag').textContent = coll.sources.length || deck.some(d => d.ownOverride != null) ? `need ${needN}` : '';
  let sfSum = 0, ckSum = 0, sfAll = true, ckAll = true;
  const rows = needed.map(d => {
    const p = collPrices[normName(d.card.name)] || {}, q = needOf(d);
    if (p.sf?.usd) sfSum += p.sf.usd * q; else sfAll = false;
    if (p.ck?.usd) ckSum += p.ck.usd * q; else ckAll = false;
    const sf = p.sf === undefined ? '—' : p.sf?.usd ? `$${p.sf.usd.toFixed(2)}` : 'n/a';
    const ck = p.ck === undefined ? `<a href="${ckSearchUrl(d.card.name)}" target="_blank" rel="noopener">search</a>` : p.ck?.usd ? `<a href="${esc(p.ck.url)}" target="_blank" rel="noopener">$${p.ck.usd.toFixed(2)}</a>` : `<a href="${ckSearchUrl(d.card.name)}" target="_blank" rel="noopener">n/a</a>`;
    const tcg = p.sf?.tcg ? `<a href="${esc(p.sf.tcg)}" target="_blank" rel="noopener">${sf}</a>` : sf;
    return `<tr><td>${esc(d.card.name)}${d.custom ? ' <span class="hint small">(custom)</span>' : ''}</td><td class="num">${q}</td><td class="num">${tcg}</td><td class="num">${ck}</td></tr>`;
  }).join('');
  const priced = Object.keys(collPrices).length > 0;
  $('#collSummary').innerHTML = `You own <strong>${own}</strong> of <strong>${total}</strong> cards. You need <strong>${needN}</strong> more (${needed.length} different).` +
    (priced ? ` Estimated cost: <strong>$${sfSum.toFixed(2)}</strong> (Scryfall / TCGplayer)${ckSum ? ` · <strong>$${ckSum.toFixed(2)}</strong> (Card Kingdom)` : ''}${!sfAll || (ckSum && !ckAll) ? ' · some prices missing' : ''}.` : '');
  $('#collTable').innerHTML = needed.length ? `<table class="coll-table"><thead><tr><th>Card</th><th class="num">Need</th><th class="num">Scryfall</th><th class="num">Card Kingdom</th></tr></thead><tbody>${rows}</tbody></table>` : (coll.sources.length ? '<p>You own every card in this deck. 🎉</p>' : '');
  const items = needed.filter(d => !d.custom).map(d => ({ qty: needOf(d), name: d.card.name }));
  $('#collTcg').href = items.length ? tcgMassEntry(items) : '#';
  $('#collTcg').hidden = $('#collCopy').hidden = $('#collPrice').hidden = !items.length;
}
$('#collFile').addEventListener('change', async e => {
  for (const f of e.target.files) await importCollection(await f.text(), f.name);
  e.target.value = '';
});
$('#collPasteBtn').addEventListener('click', () => { $('#collPasteWrap').hidden = !$('#collPasteWrap').hidden; });
$('#collPasteAdd').addEventListener('click', async () => { const t = $('#collPaste').value.trim(); if (!t) return; await importCollection(t, 'Pasted list'); $('#collPaste').value = ''; $('#collPasteWrap').hidden = true; });
$('#collSources').addEventListener('click', async e => { const b = e.target.closest('[data-rmc]'); if (!b) return; coll.sources.splice(+b.dataset.rmc, 1); await saveColl(); renderCollection(); renderPrintUI(); });
$('#collPrice').addEventListener('click', async () => {
  const needed = deck.filter(d => needOf(d) > 0 && !d.custom);
  if (!needed.length) return;
  const btn = $('#collPrice'); btn.disabled = true;
  try {
    let i = 0;
    for (const d of needed) {
      btn.textContent = `Pricing ${++i} of ${needed.length}…`;
      const k = normName(d.card.name);
      collPrices[k] = { ...(collPrices[k] || {}), sf: await scryfallCheapest(d.card.name) };
      await new Promise(r => setTimeout(r, 110));          // stay under Scryfall's rate limit
    }
    btn.textContent = 'Card Kingdom prices…';
    try {
      const ck = await cardKingdomPrices(needed.map(d => d.card.name), { serverBase: studio.base, serverOk: !!studio.info?.ck, token: settings.token, store });
      if (ck) for (const d of needed) { const k = normName(d.card.name); collPrices[k].ck = ck[k] || null; }
    } catch (err) { console.warn(err); }
    renderCollection();
  } finally { btn.disabled = false; btn.textContent = 'Price what I need'; }
});
$('#collCopy').addEventListener('click', async () => {
  const text = deck.filter(d => needOf(d) > 0 && !d.custom).map(d => `${needOf(d)} ${d.card.name}`).join('\n');
  try { await navigator.clipboard.writeText(text); $('#collCopy').textContent = 'Copied ✓'; setTimeout(() => ($('#collCopy').textContent = 'Copy buy list'), 1800); }
  catch { prompt('Copy your buy list:', text); }
});
// ---- collection from a shared Google Drive / Sheets link, refreshed once a day ----
const LINK_LABEL = 'Shared link';
const DAY = 20 * 3600 * 1000;        // "daily": refresh if the last good copy is over 20 hours old
let linkBusy = false;
function renderLink() {
  const L = coll.link || {};
  $('#collLink').value = L.url || '';
  const when = t => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const parts = [];
  if (L.okAt) parts.push(`Last updated ${when(L.okAt)} · ${L.total ?? '?'} cards`);
  if (L.error) parts.push(`<span class="warn">Last try ${when(L.tryAt)} failed: ${esc(L.error)}${L.okAt ? ' Still using the last good copy.' : ''}</span>`);
  if (L.url && !parts.length) parts.push('Not downloaded yet.');
  if (L.url) parts.push(L.auto === false ? 'Daily refresh is off.' : 'Refreshes once a day when you open the app.');
  $('#collLinkStatus').innerHTML = parts.join('<br>');
  $('#collLinkAuto').checked = L.auto !== false;
  $('#collLinkRefresh').hidden = $('#collLinkForget').hidden = !L.url;
}
async function refreshLink({ quiet = false } = {}) {
  const L = coll.link;
  if (!L?.url || linkBusy) return;
  linkBusy = true; const btn = $('#collLinkRefresh'); btn.disabled = true; btn.textContent = 'Downloading…';
  L.tryAt = Date.now();
  try {
    const { text, kind } = await fetchCollectionLink(L.url, { serverBase: studio.base, serverOk: !!studio.info?.link, token: settings.token, native: Capacitor.isNativePlatform(), getText });
    const r = parseCollection(text, 'collection.csv');
    if (!r.total) throw new Error('The file downloaded, but no cards were found in it. Is it your ManaBox CSV export?');
    coll.sources = coll.sources.filter(x => x.label !== LINK_LABEL);
    coll.sources.push({ id: 'link', label: LINK_LABEL, kind: `${r.kind} via ${kind}`, at: Date.now(), total: r.total, map: r.map, link: true });
    Object.assign(L, { okAt: Date.now(), total: r.total, error: '' });
    await saveColl(); renderCollection(); renderPrintUI();
  } catch (e) {
    L.error = e.message || String(e); await saveColl();
    if (!quiet) alert(L.error);
  } finally { linkBusy = false; btn.disabled = false; btn.textContent = 'Refresh now'; renderLink(); }
}
function maybeAutoRefresh() {
  const L = coll.link;
  if (L?.url && L.auto !== false && Date.now() - (L.okAt || 0) > DAY && Date.now() - (L.tryAt || 0) > 15 * 60 * 1000) refreshLink({ quiet: true });
}
$('#collLinkUse').addEventListener('click', async () => {
  const url = $('#collLink').value.trim();
  if (!url) return;
  if (!linkToDownload(url)) { alert('That doesn’t look like a link. In Google Drive, tap ⋮ → Share → Copy link, then paste it here.'); return; }
  coll.link = { url, auto: coll.link?.auto !== false };
  await saveColl(); renderLink(); refreshLink();
});
$('#collLinkRefresh').addEventListener('click', () => refreshLink());
$('#collLinkAuto').addEventListener('change', async e => { if (!coll.link) return; coll.link.auto = e.target.checked; await saveColl(); renderLink(); });
$('#collLinkForget').addEventListener('click', async () => {
  if (!confirm('Stop using this link? Cards from it are removed from your collection.')) return;
  delete coll.link; coll.sources = coll.sources.filter(x => x.label !== LINK_LABEL);
  await saveColl(); renderLink(); renderCollection(); renderPrintUI();
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') maybeAutoRefresh(); });
if (Capacitor.isNativePlatform()) import('@capacitor/app').then(({ App }) => App.addListener('resume', maybeAutoRefresh)).catch(() => {});

store.get('collection-v1').then(c => { if (c?.sources) coll = c; renderCollection(); renderPrintUI(); renderLink(); setTimeout(maybeAutoRefresh, 2500); }).catch(() => {});

// ---------- AI: deck builder chat and rules judge ----------
function md(text) {
  const e = esc(String(text || ''));
  const blocks = [];
  let h = e.replace(/```(\w*)\n?([\s\S]*?)```/g, (m, lang, code) => { blocks.push(`<pre>${code}</pre>`); return `\u0000${blocks.length - 1}\u0000`; });
  h = h.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const out = []; let list = null;
  for (const line of h.split('\n')) {
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line), ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      const t = ul ? 'ul' : 'ol';
      if (list !== t) { if (list) out.push(`</${list}>`); out.push(`<${t}>`); list = t; }
      out.push(`<li>${(ul || ol)[1]}</li>`); continue;
    }
    if (list) { out.push(`</${list}>`); list = null; }
    if (/^#{1,4}\s+/.test(line)) { out.push(`<p><strong>${line.replace(/^#{1,4}\s+/, '')}</strong></p>`); continue; }
    if (line.trim()) out.push(`<p>${line}</p>`);
  }
  if (list) out.push(`</${list}>`);
  return out.join('').replace(/\u0000(\d+)\u0000/g, (m, i) => blocks[+i]);
}
async function chatCtx() {
  await refreshConn().catch(() => {});
  const p = settings.chatProvider || 'gemini';
  const has = studio.info && (studio.info.providers ? studio.info.providers[p] : (p === 'gemini' && studio.info.gemini));
  return { provider: p, model: settings.chatModel || (p === 'gemini' ? CHAT_MODELS.gemini[0] : ''), useServer: !!has, serverBase: studio.base,
    token: settings.token, geminiKey: settings.apiKey, openaiKey: settings.openaiKey, openrouterKey: settings.openrouterKey };
}
function msgHTML(m, i, kind) {
  if (m.role === 'user') return `<div class="msg user">${esc(m.shown ?? m.text).replace(/\n/g, '<br>')}</div>`;
  let extra = '';
  if (kind === 'deck') {
    const dk = extractDeck(m.text);
    if (dk) extra = `<div class="deck-found">Deck list: <strong>${dk.total} cards</strong>${dk.commanders.length ? ` · Commander: ${esc(dk.commanders.join(' + '))}` : ''}
      <div class="row tight"><button class="btn primary" data-usedeck="${i}">Put this deck in my build</button></div></div>`;
  }
  const src = m.sources?.length ? `<div class="src">Sources: ${m.sources.slice(0, 5).map(x => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>`).join(' · ')}</div>` : '';
  const speakBtn = kind === 'judge' ? `<div class="row tight"><button class="btn ghost" data-say="${i}">🔊 Read aloud</button></div>` : '';
  return `<div class="msg ai">${md(m.text)}${extra}${src}${speakBtn}</div>`;
}
// settings
$('#chatProvider').value = settings.chatProvider || 'gemini';
function fillChatModels() {
  const p = $('#chatProvider').value;
  $('#chatModels').innerHTML = (CHAT_MODELS[p] || []).map(m => `<option value="${m}">`).join('');
  $('#chatModel').placeholder = p === 'gemini' ? CHAT_MODELS.gemini[0] : p === 'openai' ? 'e.g. the OpenAI chat model you use' : 'e.g. google/gemini-3.8-flash';
  $('#chatModel').value = settings.chatModel || '';
}
fillChatModels();
$('#chatProvider').addEventListener('change', e => { settings.chatProvider = e.target.value; settings.chatModel = ''; saveSettings(); fillChatModels(); });
$('#chatModel').addEventListener('change', e => { settings.chatModel = e.target.value.trim(); saveSettings(); });
function setAiSub(v) {
  document.querySelectorAll('[data-ai]').forEach(x => x.classList.toggle('active', x.dataset.ai === v));
  $('#aiDeck').hidden = v !== 'deck'; $('#aiJudge').hidden = v !== 'judge';
}
document.querySelectorAll('[data-ai]').forEach(b => b.addEventListener('click', () => showTab('ai-' + b.dataset.ai)));

// ----- deck builder -----
let dbHist = LS.get('ai-deck-chat', []);
function renderDb(thinking = false) {
  $('#dbLog').innerHTML = (dbHist.length ? '' : '<p class="hint">Tell it your commander, budget and how strong you want the deck. It can also suggest a commander.</p>') +
    dbHist.map((m, i) => msgHTML(m, i, 'deck')).join('') + (thinking ? '<div class="msg ai think">Thinking…</div>' : '');
  $('#dbLog').scrollTop = $('#dbLog').scrollHeight;
}
async function dbSend() {
  const q = $('#dbInput').value.trim(); if (!q) return;
  $('#dbInput').value = ''; dbHist.push({ role: 'user', text: q }); renderDb(true);
  $('#dbSend').disabled = true;
  try {
    const ctx = await chatCtx();
    const r = await chat({ system: DECK_SYSTEM, messages: dbHist.map(m => ({ role: m.role, text: m.text })), search: $('#dbSearch').checked && ctx.provider === 'gemini', thinking: 'low' }, ctx);
    dbHist.push({ role: 'assistant', text: r.text, sources: r.sources });
  } catch (e) { dbHist.push({ role: 'assistant', text: `⚠️ ${e.message}` }); }
  finally { LS.set('ai-deck-chat', dbHist.slice(-40)); renderDb(); $('#dbSend').disabled = false; }
}
$('#dbSend').addEventListener('click', dbSend);
$('#dbInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); dbSend(); } });
$('#dbNew').addEventListener('click', () => { if (dbHist.length && !confirm('Start a new deck chat?')) return; dbHist = []; LS.set('ai-deck-chat', dbHist); renderDb(); });
$('#dbLog').addEventListener('click', async e => {
  const b = e.target.closest('[data-usedeck]'); if (!b) return;
  const dk = extractDeck(dbHist[+b.dataset.usedeck].text); if (!dk) return;
  if ($('#deckText').value.trim() && !confirm('Replace the decklist on the Deck tab with this one?\n\n(Save your current project first if you want to keep it.)')) return;
  const cmd = new Set(dk.commanders.map(n => n.toLowerCase()));
  const lines = [];
  if (dk.commanders.length) { lines.push('Commander'); for (const c of dk.cards) if (cmd.has(c.name.toLowerCase())) lines.push(`${c.qty} ${c.name}`); lines.push('', 'Deck'); }
  for (const c of dk.cards) if (!cmd.has(c.name.toLowerCase())) lines.push(`${c.qty} ${c.name}`);
  $('#deckText').value = lines.join('\n'); LS.set('deckText', $('#deckText').value);
  showTab('deck');
  await checkDeck();
  const report = commanderReport(dk.commanders);
  $('#deckStatus').textContent = report.summary;
  dbHist.push({ role: 'assistant', text: `**Deck check:** ${report.summary}${report.issues.length ? '\n' + report.issues.map(x => '- ' + x).join('\n') + '\n\nAsk me to fix these and I’ll send a corrected list.' : ''}` });
  LS.set('ai-deck-chat', dbHist.slice(-40)); renderDb();
});
function commanderReport(commanderNames) {
  const cmd = new Set(commanderNames.map(n => n.toLowerCase()));
  const total = deck.reduce((t, d) => t + d.entry.qty, 0);
  const commanders = deck.filter(d => cmd.has(d.card.name.toLowerCase()) || d.entry.section === 'commander');
  const ci = new Set(commanders.flatMap(d => d.card.color_identity || []));
  const issues = [];
  if (total !== 100) issues.push(`${total} cards instead of 100.`);
  const basic = d => /\bBasic\b/.test(d.card.faces[0].type_line) || /any number of cards named/i.test(d.card.faces[0].oracle_text);
  const dup = deck.filter(d => d.entry.qty > 1 && !basic(d)).map(d => `${d.entry.qty}× ${d.card.name}`);
  if (dup.length) issues.push(`More than one copy (singleton): ${dup.join(', ')}.`);
  if (commanders.length) {
    const off = deck.filter(d => (d.card.color_identity || []).some(c => !ci.has(c))).map(d => d.card.name);
    if (off.length) issues.push(`Outside the commander’s colors: ${off.join(', ')}.`);
  } else issues.push('No commander found in the list.');
  const banned = deck.filter(d => d.card.commander === 'banned').map(d => d.card.name);
  if (banned.length) issues.push(`Banned in Commander: ${banned.join(', ')}.`);
  const nl = deck.filter(d => d.card.commander === 'not_legal').map(d => d.card.name);
  if (nl.length) issues.push(`Not legal in Commander: ${nl.join(', ')}.`);
  return { issues, summary: issues.length ? `Loaded ${total} cards. Some things to fix:` : `Loaded ${total} cards. Looks Commander-legal (100 cards, singleton, in color identity, nothing banned).` };
}
renderDb();

// ----- rules judge -----
let jgCards = LS.get('judge-cards', []);          // [{ name, card }]
let jgHist = LS.get('judge-chat', []);            // [{ role, text, shown, sources }]
let jgSig = LS.get('judge-sig', '');
function renderJgCards() {
  $('#jgCards').innerHTML = jgCards.length ? jgCards.map((c, i) => `<span class="chip" title="${esc(c.card.faces.map(f => f.oracle_text).join(' // '))}">${esc(c.name)}<button data-rm="${i}" aria-label="Remove">×</button></span>`).join('')
    : '<span class="hint small">No cards added yet.</span>';
  LS.set('judge-cards', jgCards);
}
function renderJg(thinking = false) {
  $('#jgLog').innerHTML = jgHist.map((m, i) => msgHTML(m, i, 'judge')).join('') + (thinking ? '<div class="msg ai think">The judge is thinking…</div>' : '');
  $('#jgLog').scrollTop = $('#jgLog').scrollHeight;
}
async function jgAddName(name) {
  const c = await fuzzyCard(name);
  if (!c) throw new Error(`No card called “${name}”.`);
  if (!jgCards.some(x => x.card.id === c.id)) jgCards.push({ name: c.name, card: c });
  renderJgCards(); return c.name;
}
let jgAc;
$('#jgAdd').addEventListener('input', e => {
  clearTimeout(jgAc); const q = e.target.value.trim(); if (q.length < 2) return;
  jgAc = setTimeout(async () => { try { $('#jgNames').innerHTML = (await autocomplete(q)).map(n => `<option value="${esc(n)}">`).join(''); } catch { /* offline */ } }, 250);
});
async function jgAddFromInput() { const v = $('#jgAdd').value.trim(); if (!v) return; try { await jgAddName(v); $('#jgAdd').value = ''; } catch (e) { alert(e.message); } }
$('#jgAddBtn').addEventListener('click', jgAddFromInput);
$('#jgAdd').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); jgAddFromInput(); } });
$('#jgCards').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (!b) return; jgCards.splice(+b.dataset.rm, 1); renderJgCards(); });
$('#jgCam').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  jgHist.push({ role: 'assistant', text: '📷 Reading the cards in your photo…' }); renderJg();
  try {
    const img = await downscale(await readFileAsDataURL(f), 1600, 'image/jpeg', 0.9);
    const ctx = await chatCtx();
    const r = await chat({ messages: [{ role: 'user', images: [img], text: 'List the exact English names of every Magic: The Gathering card visible in this photo (read the title of each card; include tokens or emblems only if clearly visible). Answer only with JSON: {"cards": ["Name", ...]}' }], json: true, thinking: 'low' }, ctx);
    const names = (JSON.parse(r.text.replace(/^```(json)?|```$/g, '')).cards || []).slice(0, 12);
    const got = [], miss = [];
    for (const n of names) { try { got.push(await jgAddName(n)); } catch { miss.push(n); } }
    jgHist[jgHist.length - 1] = { role: 'assistant', text: got.length ? `📷 Added: ${got.join(', ')}.${miss.length ? ` Couldn’t find: ${miss.join(', ')}.` : ''}` : '📷 I couldn’t read any card names in that photo. Try closer, with the titles in focus.' };
  } catch (err) { jgHist[jgHist.length - 1] = { role: 'assistant', text: `⚠️ Scan failed: ${err.message}` }; }
  LS.set('judge-chat', jgHist.slice(-40)); renderJg();
});
async function judgeContext() {
  const parts = [];
  for (const { card } of jgCards) {
    const faces = card.faces.map(f => `${f.name} ${f.mana_cost || ''}\nType: ${f.type_line}\nOracle text: ${f.oracle_text || '(none)'}` +
      (f.power != null ? `\nP/T: ${f.power}/${f.toughness}` : '') + (f.loyalty != null ? `\nLoyalty: ${f.loyalty}` : '')).join('\n// ');
    const rul = await cardRulings(card);
    parts.push(`### ${card.name}\n${faces}` + (rul.length ? `\nOfficial rulings:\n${rul.slice(0, 25).map(r => `- (${r.date}) ${r.text}`).join('\n')}` : '\nOfficial rulings: none'));
  }
  return parts.join('\n\n');
}
let jgBusy = false;
async function jgSend() {
  const q = $('#jgInput').value.trim(); if (!q || jgBusy) return;
  jgBusy = true; $('#jgSend').disabled = true; $('#jgInput').value = '';
  const sig = jgCards.map(c => c.card.id).join(',');
  let sent = q;
  if (sig && sig !== jgSig) sent = `CARDS INVOLVED (exact Oracle text and official rulings):\n${await judgeContext()}\n\nSITUATION / QUESTION:\n${q}`;
  else if (!jgHist.some(m => m.role === 'user')) sent = `No specific cards were added.\n\nSITUATION / QUESTION:\n${q}`;
  jgHist.push({ role: 'user', text: sent, shown: q }); renderJg(true);
  let answer = '';
  try {
    const ctx = await chatCtx();
    const r = await chat({ system: JUDGE_SYSTEM, messages: jgHist.map(m => ({ role: m.role, text: m.text })), search: $('#jgSearch').checked && ctx.provider === 'gemini', thinking: 'medium' }, ctx);
    answer = r.text; jgHist.push({ role: 'assistant', text: r.text, sources: r.sources }); jgSig = sig; LS.set('judge-sig', jgSig);
  } catch (e) { jgHist.push({ role: 'assistant', text: `⚠️ ${e.message}` }); }
  finally { LS.set('judge-chat', jgHist.slice(-40)); renderJg(); jgBusy = false; $('#jgSend').disabled = false; }
  if (answer && ($('#jgSpeak').checked || $('#jgHands').checked)) {
    await speak(answer).catch(() => {});
    if ($('#jgHands').checked) jgListen(true);
  }
}
$('#jgSend').addEventListener('click', jgSend);
$('#jgNew').addEventListener('click', () => { jgHist = []; jgSig = ''; LS.set('judge-chat', jgHist); LS.set('judge-sig', ''); stopSpeaking(); renderJg(); });
$('#jgLog').addEventListener('click', e => { const b = e.target.closest('[data-say]'); if (b) speak(jgHist[+b.dataset.say].text).catch(err => alert(err.message)); });
$('#jgSpeak').checked = !!settings.judgeSpeak; $('#jgHands').checked = !!settings.judgeHands;
$('#jgSpeak').addEventListener('change', e => { settings.judgeSpeak = e.target.checked; saveSettings(); if (!e.target.checked) stopSpeaking(); });
$('#jgHands').addEventListener('change', e => { settings.judgeHands = e.target.checked; saveSettings(); });

// ----- voice -----
async function voiceInto(input, btn, send) {
  if (!canListen()) { alert('Voice input isn’t available here. In a browser, use Chrome; or use the Android app.'); return false; }
  btn.classList.add('mic-on');
  try {
    const t = await listen({ onPartial: p => { input.value = p; } });
    if (t) { input.value = t; await send(); return true; }
    return false;
  } catch (e) { alert(e.message); return false; }
  finally { btn.classList.remove('mic-on'); }
}
async function jgListen(auto = false) {
  const ok = await voiceInto($('#jgInput'), $('#jgMic'), jgSend);
  if (!ok && auto) { /* silence ends hands-free mode for this round */ }
}
$('#jgMic').addEventListener('click', () => jgListen(false));
$('#dbMic').addEventListener('click', () => voiceInto($('#dbInput'), $('#dbMic'), dbSend));
renderJgCards(); renderJg();

// ---------- projects ----------
// The working project lives in the usual places; saving copies it into one record
// ("project:<id>") that can be opened again later or exported as a file.
const PROJ_LS = ['deck-v1', 'deckText', 'extras', 'frame-v1', 'frame-card-v1', 'maker-v1', 'ai-deck-chat', 'an-format', 'an-roles', 'an-combos', 'an-review', 'an-ai-opts'];
const isProjKey = k => typeof k === 'string' && (k.startsWith('art:') || k.startsWith('print:') || k === 'cv-session' || k === 'styleRef' || k === 'maker-art' || k === 'my-images');
let projCur = LS.get('project-cur', null);            // { id, name } of the open project
let projIndex = LS.get('projects-index', []);         // [{ id, name, savedAt, cards }]
function showProjName() { $('#projName').textContent = projCur?.name || 'Untitled (not saved)'; $('#hdrProject').textContent = projCur?.name || 'Untitled'; }
showProjName();
async function snapshot(name, id) {
  const idb = {};
  for (const k of await store.keys()) if (isProjKey(k)) idb[k] = await store.get(k);
  const ls = {}; for (const k of PROJ_LS) { const v = localStorage.getItem(k); if (v != null) ls[k] = v; }
  return { app: 'mtg-alt-art-studio', kind: 'project', v: 1, id, name, savedAt: Date.now(), ls, idb, stylePrompt: settings.stylePrompt || '',
    cards: deck.reduce((t, d) => t + d.entry.qty, 0) };
}
function indexProject(rec) {
  projIndex = projIndex.filter(p => p.id !== rec.id);
  projIndex.unshift({ id: rec.id, name: rec.name, savedAt: rec.savedAt, cards: rec.cards });
  LS.set('projects-index', projIndex);
}
async function saveProject(asNew = false) {
  let name = projCur?.name, id = projCur?.id;
  if (asNew || !id) {
    name = (prompt('Name this project:', name || (deck[0]?.card?.name ? `${deck[0].card.name} deck` : 'My deck')) || '').trim();
    if (!name) return false;
    id = 'p' + Date.now().toString(36);
  }
  const rec = await snapshot(name, id);
  await store.set('project:' + id, rec);
  indexProject(rec);
  projCur = { id, name }; LS.set('project-cur', projCur); showProjName();
  $('#deckStatus').textContent = `Saved “${name}”.`;
  return true;
}
async function clearWorking({ keepFrame = false } = {}) {
  for (const k of await store.keys()) if (isProjKey(k)) await store.del(k);
  for (const k of PROJ_LS) if (!(keepFrame && k === 'frame-v1')) localStorage.removeItem(k);
}
async function loadProject(rec) {
  await clearWorking();
  for (const [k, v] of Object.entries(rec.ls || {})) localStorage.setItem(k, v);
  for (const [k, v] of Object.entries(rec.idb || {})) await store.set(k, v);
  settings.stylePrompt = rec.stylePrompt || ''; saveSettings();
  projCur = { id: rec.id, name: rec.name }; LS.set('project-cur', projCur);
  location.reload();
}
async function offerSave() {
  if (!deck.length && !(await store.keys()).some(isProjKey)) return true;
  if (confirm(`Save “${projCur?.name || 'this project'}” first?\n\nOK = save it, Cancel = don’t save.`)) return saveProject();
  return true;
}
function renderProjects() {
  const when = t => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  $('#projList').innerHTML = projIndex.length ? projIndex.map(p => `
    <div class="proj-item${projCur?.id === p.id ? ' cur' : ''}">
      <div><strong>${esc(p.name)}</strong><small>${p.cards} cards · saved ${when(p.savedAt)}${projCur?.id === p.id ? ' · open now' : ''}</small></div>
      <div class="row tight">
        <button class="btn" data-proj="open" data-id="${p.id}">Open</button>
        <button class="btn ghost" data-proj="export" data-id="${p.id}">Export</button>
        <button class="btn ghost danger" data-proj="delete" data-id="${p.id}">Delete</button>
      </div>
    </div>`).join('') : '<p class="hint">No saved projects yet. Use Save on the Deck tab.</p>';
}
async function saveThenAsk(asNew) {
  if (!(await saveProject(asNew))) return;
  const v = await sheet(`Saved “${projCur.name}”`, 'Your deck, art, converted cards, AI builder chat and analysis are saved in this project.', [
    { label: 'Keep working on it', value: 'keep', cls: 'primary' },
    { label: 'Start a new project (clear every page)', value: 'fresh' },
  ]);
  if (v === 'fresh') await startFresh();
}
async function startFresh() {
  await clearWorking({ keepFrame: true });
  settings.stylePrompt = ''; saveSettings();
  projCur = null; LS.set('project-cur', null);
  LOG.log('info', 'app', 'Started a new project');
  location.reload();
}
$('#projSave').addEventListener('click', () => saveThenAsk(false));
$('#projSaveAs').addEventListener('click', () => saveThenAsk(true));
$('#projOpen').addEventListener('click', () => { renderProjects(); $('#projStatus').textContent = ''; openModal($('#projDlg')); });
onTap($('#projX'), () => closeModal($('#projDlg')));
$('#projList').addEventListener('click', async e => {
  const b = e.target.closest('[data-proj]'); if (!b) return;
  const id = b.dataset.id, meta = projIndex.find(p => p.id === id);
  const st = $('#projStatus'); st.className = 'status';
  if (b.dataset.proj === 'open') {
    if (projCur?.id === id && !confirm('This project is already open. Reload its last saved version (unsaved changes are lost)?')) return;
    if (projCur?.id !== id && !(await offerSave())) return;
    st.textContent = 'Opening…';
    const rec = await store.get('project:' + id);
    if (!rec) { st.textContent = 'That project’s data is missing.'; st.className = 'status err'; return; }
    await loadProject(rec);
  } else if (b.dataset.proj === 'export') {
    st.textContent = 'Preparing the file…';
    const rec = await store.get('project:' + id);
    const saved = await saveBlob(new Blob([JSON.stringify(rec)], { type: 'application/json' }), `${fileSafe(meta.name)}.altart.json`);
    refreshExportUI(); st.textContent = `Exported to ${saved.where}. Import it on another device to keep working.`;
  } else if (b.dataset.proj === 'delete') {
    if (!confirm(`Delete the saved project “${meta.name}”? This can’t be undone.`)) return;
    await store.del('project:' + id);
    projIndex = projIndex.filter(p => p.id !== id); LS.set('projects-index', projIndex);
    if (projCur?.id === id) { projCur = null; LS.set('project-cur', null); showProjName(); }
    renderProjects();
  }
});
$('#projImport').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const st = $('#projStatus');
  try {
    const rec = JSON.parse(await f.text());
    if (rec.kind !== 'project' || !rec.ls) throw new Error('bad');
    rec.id = 'p' + Date.now().toString(36);
    if (projIndex.some(p => p.name === rec.name)) rec.name += ' (imported)';
    await store.set('project:' + rec.id, rec); indexProject(rec); renderProjects();
    st.className = 'status'; st.textContent = `Imported “${rec.name}”. Tap Open to work on it.`;
  } catch { st.className = 'status err'; st.textContent = 'That file isn’t an Azorize project.'; }
});

// ---------- new project ----------
async function newProject() {
  if (!confirm('Start a new project?\n\nThis clears the decklist, card art and card images, converted cards and style reference from the workspace.\n\nKept: settings, keys, frame and print presets, fonts and card back.')) return;
  if (!(await offerSave())) return;
  await clearWorking({ keepFrame: true });
  settings.stylePrompt = ''; saveSettings();
  projCur = null; LS.set('project-cur', null);
  location.reload();
}
$('#newProject').addEventListener('click', newProject);
$('#newProject2').addEventListener('click', newProject);

$('#clearArt').addEventListener('click', async () => {
  if (!confirm('Delete all generated art on this device? This cannot be undone.')) return;
  for (const d of deck) for (let fi = 0; fi < d.card.faces.length; fi++) await store.del(artKey(d.card, fi));
  thumbs.clear(); $('#settingsStatus').textContent = 'Generated art deleted.';
});
$('#clearCache').addEventListener('click', () => { localStorage.removeItem('scryfall-cache-v1'); $('#settingsStatus').textContent = 'Scryfall cache cleared.'; });

// ---------- boot ----------
(async () => {
  await loadUserFonts();
  cv = (await store.get('cv-session')) || [];
  styleRef = (await store.get('styleRef')) || null;
  backImage = (await store.get('backImage')) || null;
  showStyle();
  showProvider();
  refreshExportUI();
  setTimeout(checkIncoming, 600);
  pendingJobs().forEach(j => j.items.forEach(it => { if (it.target?.kind === 'art') batchArt.add(it.target.key); }));
  renderBatchBars();
  if (pendingJobs().length) setTimeout(pollBatches, 2500);
  const q = new URLSearchParams(location.search);
  if (q.get('code') && localStorage.getItem('or-pkce')) {
    history.replaceState(null, '', location.pathname);
    showTab('style');
    await completeOr(q.get('code'));
  }
  if (settings.provider === 'openrouter') loadOrModels();
  showBack();
})();

// ---------- art library: every card that has art stored, whether or not it's in the deck list ----------
async function artNameMap() {
  const map = {};
  for (const k of ['scryfall-cache-v3', 'scryfall-cache-v2', 'scryfall-cache-v1']) {
    try { for (const c of Object.values(JSON.parse(localStorage.getItem(k) || '{}'))) if (c?.name) map[c.oracle_id || c.id] = c.name; } catch { /* ignore */ }
  }
  for (const d of deck) map[d.card.oracle_id || d.card.id] = d.card.name;
  try {   // saved projects remember their cards too
    for (const k of (await store.keys()).filter(k => String(k).startsWith('project:'))) {
      const p = await store.get(k); const dk = p?.ls?.['deck-v1'];
      const list = typeof dk === 'string' ? JSON.parse(dk) : dk;
      for (const d of list || []) if (d?.card?.name) map[d.card.oracle_id || d.card.id] = d.card.name;
    }
  } catch { /* ignore */ }
  return map;
}
async function artLibrary() {
  const names = await artNameMap();
  const out = [];
  for (const k of (await store.keys()).filter(k => String(k).startsWith('art:'))) {
    const rec = await store.get(k); if (!rec?.versions?.length) continue;
    const [, oid, fi] = String(k).split(':');
    out.push({ key: k, oid, fi: +fi || 0, name: rec.name || names[oid] || null, rec });
  }
  return out;
}
async function renderArtLibrary() {
  const grid = $('#grid');
  const lib = await artLibrary();
  if (deck.length) return;
  if (!lib.length) { grid.innerHTML = '<p class="hint">No cards yet. Check a decklist on the Deck tab first.</p>'; return; }
  const cards = new Map(); for (const a of lib) if (!cards.has(a.oid)) cards.set(a.oid, a);
  const named = [...cards.values()].filter(a => a.name);
  const imgs = lib.reduce((t, a) => t + a.rec.versions.length + (a.rec.original && !a.rec.versions.includes(a.rec.original) ? 1 : 0), 0);
  grid.innerHTML = `<div class="art-lib">
    <p><strong>Your deck list is empty, but your art is still saved.</strong> ${cards.size} card${cards.size === 1 ? '' : 's'} (${imgs} image${imgs === 1 ? '' : 's'}, no text) are stored in the app.</p>
    <p class="hint small">Art is matched to the card itself, so it comes back as soon as the card is in a deck list again.</p>
    <div class="row tight">
      ${named.length ? `<button class="btn primary" id="libRestore">Put ${named.length} card${named.length === 1 ? '' : 's'} back in the list</button>` : ''}
      <button class="btn" id="libSave">Save all ${imgs} images</button>
    </div>
    <div class="lib-grid">${[...cards.values()].slice(0, 60).map(a => `<figure><img src="${a.rec.versions[a.rec.cur ?? a.rec.versions.length - 1]}" alt="" loading="lazy"><figcaption>${esc(a.name || 'Unknown card')}</figcaption></figure>`).join('')}</div>
    ${cards.size > 60 ? `<p class="hint small">…and ${cards.size - 60} more.</p>` : ''}
  </div>`;
  $('#libSave').addEventListener('click', () => saveAllArt('all'));
  $('#libRestore')?.addEventListener('click', async () => {
    const t = $('#deckText');
    t.value = [...new Set(named.map(a => a.name))].map(n => `1 ${n}`).join('\n') + '\n';
    LS.set('deckText', t.value);
    $('#artStatus').textContent = 'Looking the cards up again…';
    await checkDeck(); showTab('art'); renderGrid();
  });
}

// ---------- viewer: save the art itself, restore the first version ----------
async function refreshRestore() {
  const d = deck[viewer.i]; if (!d) return;
  const rec = await store.get(artKey(d.card, viewer.fi));
  $('#vRestore').hidden = !rec?.original || rec.versions[rec.cur] === rec.original;
  $('#vSaveArt').hidden = !rec?.versions?.length;
}
$('#vRestore').addEventListener('click', async () => {
  const d = deck[viewer.i]; if (!d) return;
  const key = artKey(d.card, viewer.fi);
  const rec = await store.get(key); if (!rec?.original) return;
  const at = rec.versions.indexOf(rec.original);
  if (at >= 0) rec.cur = at; else { rec.versions.push(rec.original); if (rec.versions.length > 4) rec.versions.shift(); rec.cur = rec.versions.length - 1; }
  await store.set(key, rec); thumbs.clear();
  vMsg('Original art restored. Your other versions are still there (use ‹ ›).');
  refreshViewer(); refreshTile(viewer.i);
});
$('#vSaveArt').addEventListener('click', async () => {
  const d = deck[viewer.i]; if (!d) return;
  const { url } = await getArt(artKey(d.card, viewer.fi)); if (!url) return;
  const blob = await (await fetch(url)).blob();
  const r = await saveFiles([{ name: artFileName(d.card.name, viewer.fi, 'art'), blob }], { sub: artFolder(), title: `${d.card.name} art` });
  vMsg(`Saved to ${r.where}.`);
});
async function saveAllArt(scope) {
  const b = $('#artSaveAll'); b.disabled = true; const st = $('#artStatus');
  try {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip(); let n = 0; const used = new Set();
    const items = scope === 'deck'
      ? deck.flatMap(d => d.card.faces.map((_, fi) => ({ key: artKey(d.card, fi), name: d.card.name, fi })))
      : (await artLibrary()).map(a => ({ key: a.key, name: a.name || `Unknown card ${a.oid.slice(0, 8)}`, fi: a.fi }));
    for (const it of items) {
      const rec = await store.get(it.key); if (!rec?.versions?.length) continue;
      let base = `${safeName(it.name)}${it.fi ? ' (back)' : ''}`; while (used.has(base)) base += '+'; used.add(base);
      const add = (url, label) => { zip.file(`${base} - ${label}.jpg`, url.split(',')[1], { base64: true }); n++; };
      if (rec.original && !rec.versions.includes(rec.original)) add(rec.original, 'original');
      rec.versions.forEach((v, k) => add(v, v === rec.original ? 'original' : k === rec.cur ? 'current' : `version ${k + 1}`));
      st.textContent = `Collecting art… ${n} images`;
    }
    if (!n) { st.textContent = 'No art saved yet.'; return; }
    const blob = await zip.generateAsync({ type: 'blob' });
    const r = await saveBlob(blob, `${scope === 'deck' ? fileBase() : 'azorize-all'}-art.zip`);
    st.textContent = `Saved ${n} images (no text) to ${r.where}.`;
    LOG.log('info', 'files', `Saved ${scope === 'deck' ? 'deck' : 'all stored'} art: ${n} images to ${r.where}`);
  } catch (e) { st.textContent = 'Could not save: ' + e.message; LOG.log('error', 'files', 'Save all art failed: ' + e.message); }
  finally { b.disabled = false; }
}
$('#artSaveAll').addEventListener('click', async () => {
  if (!deck.length) return saveAllArt('all');
  const lib = await artLibrary();
  const inDeck = new Set(deck.flatMap(d => d.card.faces.map((_, fi) => artKey(d.card, fi))));
  const extra = new Set(lib.filter(a => !inDeck.has(a.key)).map(a => a.oid)).size;
  if (!extra) return saveAllArt('deck');
  const v = await sheet('Save art (no text)', `You also have art saved for ${extra} card${extra === 1 ? '' : 's'} that aren’t in this deck.`, [
    { label: 'Just this deck', value: 'deck', cls: 'primary' },
    { label: `Everything saved in the app (${new Set(lib.map(a => a.oid)).size} cards)`, value: 'all' },
  ]);
  if (v) saveAllArt(v);
});

// ---------- deleting art and removing cards (Art section) ----------
let artSel = null;   // Set of deck indexes while selecting
function sheet(title, text, buttons) {
  return new Promise(res => {
    const dlg = $('#sheetDlg');
    $('#sheetTitle').textContent = title; $('#sheetText').textContent = text || '';
    $('#sheetBtns').innerHTML = buttons.map((b, i) => `<button class="btn ${b.cls || ''}" data-sb="${i}">${esc(b.label)}</button>`).join('');
    let picked = null;
    $('#sheetBtns').querySelectorAll('[data-sb]').forEach(el => el.addEventListener('click', () => { picked = buttons[+el.dataset.sb].value; closeModal(dlg); }));
    dlg.addEventListener('close', () => res(picked), { once: true });
    openModal(dlg);
  });
}
$('#sheetX').addEventListener('click', () => closeModal($('#sheetDlg')));
async function deleteArtFor(indexes) {
  let n = 0;
  for (const i of indexes) {
    const d = deck[i]; if (!d) continue;
    for (let fi = 0; fi < d.card.faces.length; fi++) {
      const key = artKey(d.card, fi);
      if (busy.has(key)) continue;
      if (await store.get(key)) { await store.del(key); n++; }
      errors.delete(key);
    }
  }
  thumbs.clear();
  LOG.log('info', 'app', `Deleted art for ${indexes.length} card${indexes.length === 1 ? '' : 's'}`);
  return n;
}
function removeFromList(indexes) {
  const names = new Set(indexes.map(i => deck[i]?.card.name.toLowerCase()).filter(Boolean));
  const fronts = new Set(indexes.map(i => deck[i]?.card.faces[0]?.name?.toLowerCase()).filter(Boolean));
  const t = $('#deckText');
  t.value = t.value.split('\n').filter(line => {
    const m = line.match(/^\s*(?:\d+\s*x?\s+)?(.+?)(?:\s+[([].*)?(?:\s+\*\w+\*)?\s*$/i);
    if (!m) return true;
    const n = m[1].trim().toLowerCase();
    return !(names.has(n) || fronts.has(n));
  }).join('\n');
  LS.set('deckText', t.value);
  const drop = new Set(indexes);
  deck = deck.filter((_, i) => !drop.has(i));
  LS.set('deck-v1', deck);
  LOG.log('info', 'app', `Removed ${indexes.length} card${indexes.length === 1 ? '' : 's'} from the list`);
}
async function artItemSheet(i) {
  const d = deck[i]; if (!d) return;
  const v = await sheet(d.card.name, 'Deleting art removes every generated version of this card’s art. Removing it from the list takes the card out of your deck list too.', [
    { label: 'Delete this card’s art', value: 'art' },
    { label: 'Remove card from the list', value: 'remove', cls: 'danger' },
    { label: 'Cancel', value: null, cls: 'ghost' },
  ]);
  if (v === 'art') { await deleteArtFor([i]); refreshTile(i); updateArtStatus(); }
  if (v === 'remove') { removeFromList([i]); renderGrid(); renderHome?.(); }
}
function artSelUpdate() {
  $('#artSelN').textContent = `${artSel.size} selected`;
  $('#artSelDelArt').disabled = $('#artSelRemove').disabled = !artSel.size;
}
function artSelect(on) {
  artSel = on ? new Set() : null;
  $('#artSelBar').hidden = !on; $('#artSelect').hidden = on;
  $('#grid').classList.toggle('selecting', on);
  $('#grid').querySelectorAll('.tile.sel').forEach(t => t.classList.remove('sel'));
  if (on) artSelUpdate();
}
$('#artSelect').addEventListener('click', () => artSelect(true));
$('#artSelDone').addEventListener('click', () => artSelect(false));
$('#artSelAll').addEventListener('click', () => { artSel = new Set(deck.map((_, i) => i)); $('#grid').querySelectorAll('.tile').forEach(t => t.classList.add('sel')); artSelUpdate(); });
$('#artSelDelArt').addEventListener('click', async () => {
  const list = [...artSel]; if (!confirm(`Delete the art for ${list.length} card${list.length === 1 ? '' : 's'}? This can’t be undone.`)) return;
  await deleteArtFor(list); artSelect(false); renderGrid();
});
$('#artSelRemove').addEventListener('click', () => {
  const list = [...artSel]; if (!confirm(`Remove ${list.length} card${list.length === 1 ? '' : 's'} from the deck list?`)) return;
  removeFromList(list); artSelect(false); renderGrid();
});
$('#artClear').addEventListener('click', async () => {
  if (!deck.length) return;
  const v = await sheet('Clear', 'Choose what to clear. Neither can be undone, so save the project first if you might want it back.', [
    { label: `Delete all art in this deck (${deck.length} cards)`, value: 'art' },
    { label: 'Clear the whole list (remove every card)', value: 'list', cls: 'danger' },
    { label: 'Both: delete all art and clear the list', value: 'both', cls: 'danger' },
    { label: 'Cancel', value: null, cls: 'ghost' },
  ]);
  if (!v) return;
  if (!confirm(v === 'art' ? 'Delete all generated art for this deck?' : v === 'list' ? 'Remove every card from the deck list?' : 'Delete all art AND remove every card?')) return;
  stopFlag = true; pending.length = 0;
  if (v === 'art' || v === 'both') await deleteArtFor(deck.map((_, i) => i));
  if (v === 'list' || v === 'both') { $('#deckText').value = ''; LS.set('deckText', ''); deck = []; LS.set('deck-v1', deck); LOG.log('info', 'app', 'Cleared the deck list'); }
  stopFlag = false; renderGrid(); updateArtStatus();
});

// ---------- My images: the user's own card images, printed as-is ----------
const fitCache = new Map();
store.get('my-images').then(v => { if (Array.isArray(v)) myImgs = v; renderMyImgs(); renderPrintUI(); }).catch(() => {});
const saveMyImgs = () => store.set('my-images', myImgs);
// geometry only: an image that's already card-shaped is used untouched
async function fitToCard(m) {
  const mode = settings.myImgFit || 'cover';
  const id = `${m.id}|${mode}`; if (fitCache.has(id)) return fitCache.get(id);
  const im = await loadImg(m.img);
  const W = im.naturalWidth, H = im.naturalHeight, want = 63 / 88;
  let out = m.img;
  if (Math.abs(W / H - want) / want > 0.015) {
    const c = document.createElement('canvas');
    if (mode === 'contain') {
      c.width = Math.max(W, Math.round(H * want)); c.height = Math.max(H, Math.round(W / want));
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, (c.width - W) / 2, (c.height - H) / 2);
    } else {
      const cw = W / H > want ? Math.round(H * want) : W, ch = W / H > want ? H : Math.round(W / want);
      c.width = cw; c.height = ch;
      if (mode === 'stretch') c.getContext('2d').drawImage(im, 0, 0, cw, ch);
      else c.getContext('2d').drawImage(im, (W - cw) / 2, (H - ch) / 2, cw, ch, 0, 0, cw, ch);
    }
    out = c.toDataURL('image/png');
  }
  fitCache.set(id, out); return out;
}
async function myPrintItems() {
  const out = [];
  for (const m of myImgs) if ((m.qty ?? 1) > 0) out.push({ key: 'my:' + m.id, entry: { qty: m.qty ?? 1, name: m.name }, card: { name: m.name || 'My image', faces: [{ name: m.name || 'My image' }], dfc: false, custom: true }, cvImg: await fitToCard(m), raw: true });
  return out;
}
function renderMyImgs() {
  const n = myImgs.reduce((t, m) => t + (m.qty ?? 1), 0);
  $('#myImgTag').textContent = myImgs.length ? `${myImgs.length} image${myImgs.length === 1 ? '' : 's'} · ${n} to print` : '';
  $('#myImgClear').hidden = !myImgs.length;
  $('#myImgFit').value = settings.myImgFit || 'cover';
  $('#myImgList').innerHTML = myImgs.map((m, i) => `<div class="myimg" data-mi="${i}">
      <img src="${m.img}" alt="">
      <div class="myimg-f">
        <input type="text" data-mf="name" value="${esc(m.name || '')}" placeholder="Card name (optional)" aria-label="Card name">
        <div class="row tight">
          <label class="small">Copies <input type="number" data-mf="qty" min="0" max="99" value="${m.qty ?? 1}" aria-label="Copies"></label>
          <button class="btn small ghost" data-mact="text">Add frame &amp; text</button>
          <button class="btn small ghost" data-mact="rm" aria-label="Remove ${esc(m.name || 'image')}">✕</button>
        </div>
        <span class="hint small" data-mmsg>${m.note ? esc(m.note) : ''}</span>
      </div></div>`).join('');
}
$('#myImgFiles').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  const have = new Set(myImgs.map(m => m.hash).filter(Boolean));
  let added = 0, dups = 0;
  for (const f of files) {
    const hash = await fileHash(f);
    if (have.has(hash)) { dups++; continue; } have.add(hash);
    const img = await readFileAsDataURL(f);                      // the file exactly as it is
    const name = f.name.replace(/\.[a-z0-9]+$/i, '').replace(/_+/g, ' ').replace(/\s*\(\d+\)$/, '').trim();
    myImgs.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, img, qty: 1, hash });
    added++;
  }
  await saveMyImgs();
  if (added && !P.srcImages) { P.srcImages = true; printChanged(); }
  renderMyImgs(); renderPrintUI();
  LOG.log('info', 'print', `Added ${added} of my images${dups ? `, skipped ${dups} duplicate${dups > 1 ? 's' : ''}` : ''}`);
  $('#printStatus').textContent = `Added ${added} image${added === 1 ? '' : 's'}${dups ? ` (skipped ${dups} already in the list)` : ''}.`;
});
$('#myImgFit').addEventListener('change', e => { settings.myImgFit = e.target.value; saveSettings(); fitCache.clear(); renderPrintUI(); });
$('#myImgClear').addEventListener('click', async () => {
  if (!confirm('Remove all of your images from the print list?')) return;
  myImgs = []; fitCache.clear(); await saveMyImgs(); renderMyImgs(); renderPrintUI();
});
$('#myImgList').addEventListener('change', async e => {
  const row = e.target.closest('[data-mi]'); if (!row) return; const m = myImgs[+row.dataset.mi];
  if (e.target.dataset.mf === 'name') m.name = e.target.value.trim();
  if (e.target.dataset.mf === 'qty') m.qty = Math.max(0, Math.min(99, +e.target.value || 0));
  await saveMyImgs(); renderMyImgs(); renderPrintUI();
});
$('#myImgList').addEventListener('click', async e => {
  const b = e.target.closest('[data-mact]'); if (!b) return;
  const row = b.closest('[data-mi]'); const i = +row.dataset.mi; const m = myImgs[i];
  if (b.dataset.mact === 'rm') { myImgs.splice(i, 1); fitCache.clear(); await saveMyImgs(); renderMyImgs(); renderPrintUI(); return; }
  // with text: look the card up, put it in the deck list and use this picture as its art
  const msg = row.querySelector('[data-mmsg]');
  if (!m.name) { msg.textContent = 'Type the card’s name first.'; return; }
  b.disabled = true; msg.textContent = 'Looking up the card…';
  try {
    const card = (await exactCard(m.name).catch(() => null)) || (await fuzzyCard(m.name));
    if (!card) throw new Error('no card by that name');
    const t = $('#deckText');
    if (!deck.some(d => d.card.name.toLowerCase() === card.name.toLowerCase())) { t.value = t.value.replace(/\s*$/, '') + `\n${Math.max(1, m.qty ?? 1)} ${card.name}\n`; LS.set('deckText', t.value); }
    await addArtVersion(artKey(card, 0), m.img, { name: card.name, kind: 'my image', autosave: false });
    await checkDeck(); thumbs.clear();
    if (P.srcDeck === false) { P.srcDeck = true; printChanged(); }
    m.qty = 0; m.note = `In the deck list as ${card.name}, with frame and text. Copies here set to 0 so it doesn’t print twice.`;
    await saveMyImgs(); renderMyImgs(); renderPrintUI();
    LOG.log('info', 'print', `My image used as art for ${card.name}`);
  } catch (err) { msg.textContent = 'Could not find that card: ' + err.message; b.disabled = false; }
});

// ---------- Clear this page (trash button in the header) ----------
// own: the page's button already asks, so don't ask twice
const PAGE_CLEAR = {
  'ai-deck': { what: 'the AI builder chat', run: () => { dbHist = []; LS.set('ai-deck-chat', dbHist); renderDb(); } },
  deck: { what: 'every card from the deck list (art stays saved for the cards)', run: async () => { $('#deckText').value = ''; LS.set('deckText', ''); deck = []; LS.set('deck-v1', deck); $('#deckStatus').textContent = 'Deck list cleared.'; renderGrid(); renderDeckList(); } },
  analysis: { what: 'the analysis: format choice, role fixes, combos and the AI review', run: () => { for (const k of ['an-format', 'an-roles', 'an-combos', 'an-review']) localStorage.removeItem(k); anFmt = ''; anOverrides = {}; anCombos = null; anComboSig = ''; $('#anSuggest').hidden = true; $('#anHand').innerHTML = ''; renderAnalysis(); showReview(); } },
  art: { own: true, run: () => $('#artClear').click() },
  style: { what: 'the style prompt, style reference image and per-card art notes', run: async () => { settings.stylePrompt = ''; saveSettings(); $('#stylePrompt').value = ''; styleRef = null; await store.del('styleRef'); extras = {}; LS.set('extras', extras); showStyle(); } },
  frame: { what: 'the frame and text settings back to default, including per-card frames', run: () => { cardFrames = {}; LS.set('frame-card-v1', cardFrames); $('#fReset').click(); } },
  maker: { own: true, run: () => $('#mkClear').click() },
  convert: { own: true, run: () => $('#cvClear').click() },
  print: { what: 'the print options back to default (your saved presets stay)', run: () => { P = { ...PRINT_BASE }; printChanged(); } },
  collection: { what: 'your collection: every imported list and the Google Drive link', run: async () => { coll.sources = []; delete coll.link; await saveColl(); renderCollection(); renderLink(); renderPrintUI(); } },
  'ai-judge': { what: 'the judge chat and its cards', run: () => $('#jgNew').click() },
  console: { own: true, run: () => $('#conClear').click() },
};
$('#clearPage').addEventListener('click', async () => {
  const k = curKey(), c = PAGE_CLEAR[k]; if (!c) return;
  if (!c.own && !confirm(`Clear ${c.what}?\n\nThis can’t be undone. Save the project first if you might want it back.`)) return;
  await c.run();
  LOG.log('info', 'app', `Cleared page: ${k}`);
});

// ---------- console ----------
let conFilter = 'all', conTimer = 0;
const conLevelOk = e => conFilter === 'all' || (conFilter === 'ai' ? e.level === 'ai' || e.source === 'AI' : conFilter === 'error' ? e.level === 'error' || e.level === 'warn' : e.level === 'net' || e.source === 'network');
function renderConsole() {
  const list = LOG.getEntries().filter(conLevelOk).slice(-300).reverse();
  $('#conList').innerHTML = list.length ? list.map(e => `<details class="con-e ${e.level}"><summary><span class="con-t">${new Date(e.t).toLocaleTimeString()}</span><span class="con-l">${e.level === 'ai' ? 'AI' : e.level === 'net' ? 'NET' : e.level.toUpperCase()}</span><span class="con-m">${esc(e.msg)}</span></summary>${e.detail ? `<pre>${esc(e.detail)}</pre>` : '<p class="hint small">No more detail.</p>'}</details>`).join('')
    : '<p class="hint small">Nothing logged yet.</p>';
}
function conBadge() {
  const n = LOG.errorCount();
  document.querySelectorAll('.con-badge').forEach(b => { b.hidden = !n; b.textContent = n > 9 ? '9+' : String(n); });
}
LOG.onLog(() => {
  conBadge();
  if (curKey() === 'console' && $('#conFollow').checked) { clearTimeout(conTimer); conTimer = setTimeout(renderConsole, 250); }
});
document.querySelectorAll('[data-cf]').forEach(b => b.addEventListener('click', () => {
  conFilter = b.dataset.cf; document.querySelectorAll('[data-cf]').forEach(x => x.classList.toggle('on', x === b)); renderConsole();
}));
$('#goConsole').addEventListener('click', () => showTab('console'));
function bugContext() {
  return {
    App: `Azorize ${__BUILD__} (${Capacitor.isNativePlatform() ? 'Android app' : 'web'})`,
    Screen: curKey(),
    'Art AI': `${PROVIDER_NAME[settings.provider] || settings.provider} · model ${settings.provider === 'openai' ? settings.oaModel : settings.provider === 'openrouter' ? settings.orModel : settings.model} · ${settings.concurrency} at a time · half price batch ${settings.useBatch ? 'on' : 'off'}`,
    Connection: `${settings.apiKey ? 'own Gemini key set' : 'no Gemini key'}; server ${studio.base || (studio.info ? 'same site' : 'none')}${studio.info ? ' (connected)' : ''}`,
    Deck: `${deck.length} unique cards, project ${projCur?.name || 'unsaved'}`,
    Queue: `${busy.size} generating, ${pending.length} waiting`,
  };
}
$('#conCopy').addEventListener('click', async () => {
  const text = LOG.report(bugContext());
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { /* fall back below */ }
  if (!ok) { const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); try { ok = document.execCommand('copy'); } catch { /* ignore */ } ta.remove(); }
  $('#conCopy').textContent = ok ? 'Copied ✓ — paste it to Claude' : 'Copy failed — use Save as file';
  setTimeout(() => { $('#conCopy').textContent = 'Copy bug report'; }, 3500);
});
$('#conSave').addEventListener('click', async () => {
  const text = LOG.report(bugContext());
  try { await saveBlob(new Blob([text], { type: 'text/plain' }), `azorize-bug-report-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`); }
  catch (e) { alert('Could not save: ' + e.message); }
});
$('#conClear').addEventListener('click', () => { if (confirm('Clear the console log?')) { LOG.clearLog(); renderConsole(); } });
conBadge();

// ---------- Console: App storage and Files ----------
const fmtBytes = n => n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
function sizeOf(v) {
  if (v == null) return 0;
  if (typeof v === 'string') return v.length;
  if (typeof FileSystemHandle !== 'undefined' && v instanceof FileSystemHandle) return 0;
  if (v.versions) return v.versions.reduce((t, x) => t + (x?.length || 0), 0) + (v.original && !v.versions.includes(v.original) ? v.original.length : 0) + 200;
  try { return JSON.stringify(v).length; } catch { return 0; }
}
// never show secrets, even in the storage browser
function maskSecrets(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = /key|token|secret|password/i.test(k) && typeof x === 'string' && x ? (x.length > 8 ? `${x.slice(0, 4)}…(hidden)` : '(hidden)') : maskSecrets(x);
    return o;
  }
  if (Array.isArray(v)) return v.map(maskSecrets);
  return v;
}
const ST_GROUPS = [
  ['art:', 'Card art (no text)'], ['print:', 'Card images (real printings)'], ['project:', 'Saved projects'],
  ['cv-session', 'Converted cards'], ['styleRef', 'Style reference image'], ['maker-art', 'Single card art'],
  ['collection-v1', 'Collection'], ['ck-prices', 'Card Kingdom prices (cache)'], ['export-dir', 'Chosen save folder'],
];
const groupOf = k => (ST_GROUPS.find(([p]) => String(k).startsWith(p)) || [null, 'Other app data'])[1];
let stItems = [];
async function renderStorage() {
  $('#stList').innerHTML = '<p class="hint small">Reading storage…</p>';
  try {
    const est = await navigator.storage?.estimate?.();
    $('#stUsage').textContent = est ? `Using ${fmtBytes(est.usage || 0)} of about ${fmtBytes(est.quota || 0)} available to the app.` : '';
  } catch { /* not supported */ }
  const names = await artNameMap().catch(() => ({}));
  stItems = [];
  for (const k of await store.keys()) {
    const v = await store.get(k);
    let label = String(k);
    if (String(k).startsWith('art:')) { const [, oid, fi] = String(k).split(':'); label = `${v?.name || names[oid] || 'Unknown card'}${+fi ? ' (back)' : ''} · ${v?.versions?.length || 0} version${v?.versions?.length === 1 ? '' : 's'}${v?.original && !v.versions?.includes(v.original) ? ' + original' : ''}`; }
    else if (String(k).startsWith('project:')) label = `${v?.name || 'Project'}${v?.savedAt ? ' · ' + new Date(v.savedAt).toLocaleDateString() : ''}`;
    else if (k === 'cv-session') label = `${Array.isArray(v) ? v.length : v?.cv?.length || 0} converted cards`;
    else if (k === 'collection-v1') label = `${v?.sources?.length || 0} imported list(s)${v?.link ? ' + Drive link' : ''}`;
    else if (k === 'export-dir') label = v?.name ? `Folder “${v.name}”` : 'Folder';
    stItems.push({ src: 'idb', key: k, label, group: groupOf(k), size: sizeOf(v) });
  }
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    stItems.push({ src: 'ls', key: k, label: k, group: 'Settings and lists (browser storage)', size: (localStorage.getItem(k) || '').length });
  }
  const groups = new Map();
  for (const it of stItems) { if (!groups.has(it.group)) groups.set(it.group, []); groups.get(it.group).push(it); }
  const order = [...ST_GROUPS.map(g => g[1]), 'Other app data', 'Settings and lists (browser storage)'];
  $('#stList').innerHTML = [...groups.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([g, list]) => {
    list.sort((a, b) => b.size - a.size);
    const total = list.reduce((t, x) => t + x.size, 0);
    return `<details class="st-group"><summary><span>${esc(g)}</span><span class="hint small">${list.length} · ${fmtBytes(total)}</span></summary>
      ${list.map(it => `<button class="st-item" data-st="${stItems.indexOf(it)}"><span>${esc(it.label)}</span><span class="hint small">${fmtBytes(it.size)}</span></button>`).join('')}</details>`;
  }).join('') || '<p class="hint small">Nothing stored yet.</p>';
}
function storeDlg(title, body, buttons) {
  $('#sdTitle').textContent = title; $('#sdBody').innerHTML = body;
  $('#sdBtns').innerHTML = buttons.map((b, i) => `<button class="btn ${b.cls || ''}" data-sd="${i}">${esc(b.label)}</button>`).join('');
  $('#sdBtns').querySelectorAll('[data-sd]').forEach(el => el.addEventListener('click', async () => { const b = buttons[+el.dataset.sd]; if (b.run) { if (await b.run() !== false) closeModal($('#storeDlg')); } else closeModal($('#storeDlg')); }));
  openModal($('#storeDlg'));
}
$('#sdX').addEventListener('click', () => closeModal($('#storeDlg')));
const jsonPreview = v => `<pre class="sd-pre">${esc(LOG.redact(JSON.stringify(maskSecrets(v), (k, x) => typeof x === 'string' && x.length > 300 ? x.slice(0, 120) + `…(${fmtBytes(x.length)})` : x, 1)).slice(0, 6000))}</pre>`;
$('#stList').addEventListener('click', async e => {
  const b = e.target.closest('[data-st]'); if (!b) return;
  const it = stItems[+b.dataset.st];
  const del = { label: 'Delete', cls: 'danger', run: async () => {
    const warn = it.src === 'ls' ? 'This resets that part of the app (for example settings or the deck list).' : String(it.key).startsWith('art:') ? 'All versions of this card’s art, including the original, will be gone.' : '';
    if (!confirm(`Delete “${it.label}”? This can’t be undone.\n\n${warn}`)) return false;
    if (it.src === 'ls') localStorage.removeItem(it.key); else await store.del(it.key);
    LOG.log('info', 'storage', `Deleted ${it.src === 'ls' ? 'browser' : 'app'} storage item: ${it.key}`);
    thumbs.clear(); renderStorage();
  } };
  if (it.src === 'ls') {
    let v = localStorage.getItem(it.key); try { v = JSON.parse(v); } catch { /* plain text */ }
    return storeDlg(it.key, `<p class="hint small">${fmtBytes(it.size)} in browser storage.</p>` + jsonPreview(v), [
      { label: 'Save a copy', run: async () => { await saveBlob(new Blob([JSON.stringify(maskSecrets(v), null, 2)], { type: 'application/json' }), `${safeName(it.key)}.json`); } }, del, { label: 'Close', cls: 'ghost' }]);
  }
  const v = await store.get(it.key);
  if (String(it.key).startsWith('art:') || String(it.key).startsWith('print:') || ['styleRef', 'maker-art'].includes(it.key)) {
    const imgs = v?.versions ? [...(v.original && !v.versions.includes(v.original) ? [['original', v.original]] : []), ...v.versions.map((x, i) => [x === v.original ? 'original' : i === v.cur ? 'current' : `version ${i + 1}`, x])]
      : [[it.key, typeof v === 'string' ? v : v?.url || v?.img || v?.data || '']];
    return storeDlg(it.label, `<div class="sd-imgs">${imgs.filter(x => String(x[1]).startsWith('data:image') || String(x[1]).startsWith('blob:')).map(([l, u]) => `<figure><img src="${u}" alt=""><figcaption>${esc(l)}</figcaption></figure>`).join('') || jsonPreview(v)}</div>`, [
      { label: 'Save images', run: async () => {
        const files = []; for (const [l, u] of imgs) if (String(u).startsWith('data:image')) files.push({ name: `${safeName(it.label.split(' · ')[0])} - ${l}.jpg`, blob: await (await fetch(u)).blob() });
        const r = await saveFiles(files, { sub: 'Storage copies', title: it.label }); LOG.log('info', 'storage', `Saved ${files.length} image(s) to ${r.where}`);
      } }, del, { label: 'Close', cls: 'ghost' }]);
  }
  if (String(it.key).startsWith('project:')) {
    const cards = (() => { try { const d = v?.ls?.['deck-v1']; const l = typeof d === 'string' ? JSON.parse(d) : d; return l?.length || 0; } catch { return 0; } })();
    return storeDlg(it.label, `<p>${cards} cards in the deck list · ${fmtBytes(it.size)}${v?.savedAt ? ` · saved ${new Date(v.savedAt).toLocaleString()}` : ''}</p><p class="hint small">Open, rename or export it from Deck list → Projects.</p>`, [
      { label: 'Go to Projects', run: () => { closeModal($('#storeDlg')); showTab('deck'); setTimeout(() => $('#projOpen').click(), 200); } }, del, { label: 'Close', cls: 'ghost' }]);
  }
  storeDlg(it.label, `<p class="hint small">${esc(String(it.key))} · ${fmtBytes(it.size)}</p>` + (it.key === 'export-dir' ? '<p>The folder you picked for saving files. Delete it to save to Downloads again.</p>' : jsonPreview(v)), [
    ...(it.key === 'export-dir' ? [] : [{ label: 'Save a copy', run: async () => { await saveBlob(new Blob([JSON.stringify(maskSecrets(v), null, 2)], { type: 'application/json' }), `${safeName(String(it.key))}.json`); } }]), del, { label: 'Close', cls: 'ghost' }]);
});
$('#stRefresh').addEventListener('click', renderStorage);

// Files
let fmPath = '', fmEntries = [];
async function renderFiles() {
  $('#fmUp').disabled = !fmPath;
  $('#fmList').innerHTML = '<p class="hint small">Reading the folder…</p>';
  try {
    const r = await listDir(fmPath);
    if (!r) {
      $('#fmWhere').textContent = '';
      $('#fmList').innerHTML = `<p>No folder to show.</p><p class="hint small">${canPickFolder() ? 'In the web version, files go to Downloads, which the app can’t look into. Choose a save folder in Settings → Export &amp; files to browse it here.' : 'This browser can’t look into folders. The Android app can, and so can Chrome or Edge on a computer.'}</p>${canPickFolder() ? '<button class="btn small" data-go="settings" id="fmPick">Open Settings</button>' : ''}`;
      $('#fmPick')?.addEventListener('click', () => showTab('settings'));
      return;
    }
    $('#fmWhere').textContent = r.where;
    fmEntries = r.entries.sort((a, b) => (a.type === b.type ? 0 : a.type === 'directory' ? -1 : 1) || (b.mtime - a.mtime) || a.name.localeCompare(b.name));
    if (r.missing) { $('#fmList').innerHTML = '<p class="hint small">Nothing saved yet. The folder is created the first time the app saves a file.</p>'; return; }
    const total = fmEntries.reduce((t, x) => t + (x.size || 0), 0);
    $('#fmList').innerHTML = (fmEntries.length ? `<p class="hint small">${fmEntries.filter(x => x.type === 'directory').length} folder(s), ${fmEntries.filter(x => x.type === 'file').length} file(s) · ${fmtBytes(total)}</p>` : '<p class="hint small">This folder is empty.</p>') +
      fmEntries.map((f, i) => `<button class="fm-row" data-fm="${i}"><span class="fm-ic">${f.type === 'directory' ? '📁' : /\.(jpe?g|png|webp)$/i.test(f.name) ? '🖼' : /\.pdf$/i.test(f.name) ? '📄' : /\.zip$/i.test(f.name) ? '🗜' : '📃'}</span><span class="fm-n">${esc(f.name)}</span><span class="hint small">${f.type === 'file' ? fmtBytes(f.size) : ''}${f.mtime ? ' · ' + new Date(f.mtime).toLocaleDateString() : ''}</span></button>`).join('') +
      (fmPath ? `<button class="btn small danger" id="fmDelDir">Delete this folder</button>` : '');
    $('#fmDelDir')?.addEventListener('click', async () => {
      if (!confirm(`Delete the folder “${fmPath.split('/').pop()}” and everything in it? This can’t be undone.`)) return;
      try { await deletePath(fmPath, true); LOG.log('info', 'files', `Deleted folder ${fmPath}`); fmPath = fmPath.split('/').slice(0, -1).join('/'); renderFiles(); } catch (e) { alert('Could not delete: ' + e.message); }
    });
  } catch (e) { $('#fmList').innerHTML = `<p class="status err">${esc(e.message)}</p>`; LOG.log('error', 'files', 'File manager: ' + e.message); }
}
$('#fmUp').addEventListener('click', () => { fmPath = fmPath.split('/').slice(0, -1).join('/'); renderFiles(); });
$('#fmList').addEventListener('click', async e => {
  const b = e.target.closest('[data-fm]'); if (!b) return;
  const f = fmEntries[+b.dataset.fm]; const path = [fmPath, f.name].filter(Boolean).join('/');
  if (f.type === 'directory') { fmPath = path; renderFiles(); return; }
  const isImg = /\.(jpe?g|png|webp)$/i.test(f.name);
  let url = '';
  if (isImg || /\.(txt|json|csv)$/i.test(f.name)) { try { url = await readFileURL(path); } catch (err) { url = ''; LOG.log('warn', 'files', `Could not read ${path}: ${err.message}`); } }
  let body = `<p class="hint small">${fmtBytes(f.size)}${f.mtime ? ' · ' + new Date(f.mtime).toLocaleString() : ''}</p>`;
  if (isImg && url) body += `<img class="sd-big" src="${url}" alt="">`;
  else if (url) { try { body += `<pre class="sd-pre">${esc(LOG.redact((await (await fetch(url)).text()).slice(0, 6000)))}</pre>`; } catch { /* binary */ } }
  storeDlg(f.name, body, [
    ...(isNative() ? [{ label: 'Share / open with…', run: async () => { await sharePath(path, f); } }] : [{ label: 'Download a copy', run: async () => { const blob = await (await fetch(url || await readFileURL(path))).blob(); await saveBlob(blob, f.name); } }]),
    { label: 'Delete', cls: 'danger', run: async () => { if (!confirm(`Delete “${f.name}”? This can’t be undone.`)) return false; await deletePath(path); LOG.log('info', 'files', `Deleted ${path}`); renderFiles(); } },
    { label: 'Close', cls: 'ghost' }]);
});
document.querySelectorAll('[data-cv]').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('[data-cv]').forEach(x => x.classList.toggle('on', x === b));
  $('#conLogPane').hidden = b.dataset.cv !== 'log'; $('#conStorePane').hidden = b.dataset.cv !== 'store'; $('#conFilesPane').hidden = b.dataset.cv !== 'files';
  if (b.dataset.cv === 'store') renderStorage();
  if (b.dataset.cv === 'files') renderFiles();
}));

// ---------- deck analysis ----------
const AN_SYSTEM = `You are an expert Magic: The Gathering deck reviewer for every format (Commander and 60-card formats). You get a decklist and a statistical summary from the app.
Write a short, friendly review in Markdown for a phone screen:
1. **Verdict** (1–2 sentences): what the deck wants to do, how strong and how fun it is, and whether it has a real way to win.
2. **Strengths** (2–4 bullets).
3. **Weak spots** (2–5 bullets), using the numbers you were given.
4. **Win plan**: if it has no clear win condition, say so plainly and name the kind of finisher it needs.
5. **Swaps**: up to 10 ranked swaps, each "cut X → add Y" with a few words of why.
Use exact English card names as Scryfall spells them. Only suggest cards legal in the format and inside the deck's colors (commander color identity for Commander). Respect the budget per added card if one is given. When owned cards are listed, prefer them and mark them "(owned)".
End with ONE fenced block that starts with \`\`\`swaps and lists the swaps one per line as "- Card to cut" and "+ Card to add", same order, nothing else in the block. Keep the deck size the same.`;
let anFmt = LS.get('an-format', '');
let anOverrides = LS.get('an-roles', {});
let anCombos = null, anComboSig = '';
let anHand = null;
const anSig = () => AN.partsOf(deck).all.map(d => `${d.entry.qty} ${d.card.name}${d.entry.section === 'commander' ? '*' : ''}`).sort().join('|');
function anFormat() { return AN.FORMATS[anFmt] ? anFmt : AN.guessFormat(deck); }
$('#anFormat').innerHTML = Object.entries(AN.FORMATS).map(([k, f]) => `<option value="${k}">${f.label}</option>`).join('');
$('#anFormat').addEventListener('change', e => { anFmt = e.target.value; LS.set('an-format', anFmt); renderAnalysis(); });
$('#anRefresh').addEventListener('click', async () => { $('#anRefresh').disabled = true; try { await checkDeck(); } finally { $('#anRefresh').disabled = false; renderAnalysis(); } });
const pct = p => (p >= 0.995 && p < 1 ? '99%' : `${Math.round(p * 100)}%`);
const anMoney = v => `$${v.toFixed(2)}`;

function renderAnalysis() {
  const has = AN.partsOf(deck).all.length > 0;
  $('#anEmpty').hidden = has; $('#anBody').hidden = !has;
  if (!has) return;
  const fk = anFormat(); $('#anFormat').value = fk;
  const stale = AN.partsOf(deck).all.some(d => d.card.cmc === undefined);
  if (stale) { $('#anEmpty').hidden = false; $('#anEmpty').innerHTML = 'This deck was checked before analysis existed. Tap <strong>Refresh card data</strong> once to load mana values, prices and legality.'; }
  else $('#anEmpty').textContent = '';
  if (!anCombos) { const c = LS.get('an-combos', null); if (c?.data) { anCombos = c.data; anComboSig = c.sig; } }
  const comboStale = !!anCombos && anComboSig !== anSig();
  const a = AN.analyze(deck, fk, anOverrides);
  const h = AN.health(a);
  const br = a.fmt.commander ? AN.bracket(a, anCombos) : null;
  const wc = AN.winCons(a, anCombos);
  const legal = AN.legality(a);
  window.__an = { a, h, br, wc, legal };
  // summary cards
  const price = a.rows.reduce((t, r) => t + (parseFloat(r.c.prices?.usd) || 0) * r.qty, 0);
  const weak = h.filter(x => x.status !== 'ok').length;
  const card = (cls, label, big, small, go) => `<button class="an-card ${cls}" ${go ? `data-jump="${go}"` : ''}><span class="l">${label}</span><span class="b">${big}</span><span class="s">${small}</span></button>`;
  $('#anSummary').innerHTML = [
    card(legal.length ? 'bad' : 'ok', a.fmt.label, legal.length ? `${legal.length} issue${legal.length > 1 ? 's' : ''}` : 'Legal', legal.length ? esc(legal[0]) : `${a.total} cards`, ''),
    card(weak ? (h.some(x => x.status === 'bad') ? 'bad' : 'warn') : 'ok', 'Health', weak ? `${weak} weak spot${weak > 1 ? 's' : ''}` : 'Solid', `${a.lands} lands · avg ${a.avgMv.toFixed(2)} MV`, 'anHealth'),
    card(wc.verdict.level === 'clear' ? 'ok' : wc.verdict.level === 'some' ? 'warn' : 'bad', 'Win plan', wc.verdict.level === 'clear' ? 'Clear' : wc.verdict.level === 'some' ? 'Thin' : 'Fun / value', `${wc.found.length + wc.winCombos.length} finisher${wc.found.length + wc.winCombos.length === 1 ? '' : 's'} found`, 'anWin'),
    br ? card('gold', 'Bracket', `${br.bracket} · ${br.name}`, anCombos ? (comboStale ? 'deck changed: check combos again' : 'with combos checked') : 'tap Find combos to confirm', 'anBracket') : '',
    card('', 'Price', price ? anMoney(price) : '—', 'Scryfall prices', 'anCost'),
  ].join('');
  $('#anSummary').querySelectorAll('[data-jump]').forEach(b => b.addEventListener('click', () => $('#' + b.dataset.jump).scrollIntoView({ behavior: 'smooth', block: 'start' })));
  if (legal.length > 1) $('#anSummary').insertAdjacentHTML('afterend', '');
  // curve
  const mx = Math.max(1, ...a.curve);
  $('#anCurve').innerHTML = a.curve.map((v, i) => `<div class="cv"><span class="cv-n">${v || ''}</span><span class="cv-bar" style="height:${Math.round(v / mx * 100)}%"></span><span class="cv-x">${i === 7 ? '7+' : i}</span></div>`).join('');
  $('#anCurveNote').textContent = `${a.spells} spells, average mana value ${a.avgMv.toFixed(2)}. ${a.lands} lands${a.fmt.commander ? ' (commander not counted)' : ''}.`;
  // colors
  const pipT = Object.values(a.pips).reduce((x, y) => x + y, 0) || 1, srcT = Math.max(1, a.lands + a.roles.ramp);
  const deckColors = new Set(a.rows.flatMap(r => r.c.color_identity || []));
  $('#anColors').innerHTML = Object.keys(a.pips).filter(k => a.pips[k] || deckColors.has(k)).map(k => `<div class="cb"><span class="cb-l"><span class="pip pip-${k}"></span>${AN.COLOR_NAME[k]}</span>
    <span class="cb-row"><span class="cb-t">Symbols</span><span class="cb-bar"><i class="c-${k}" style="width:${Math.round(a.pips[k] / pipT * 100)}%"></i></span><span class="cb-v">${a.pips[k]}</span></span>
    <span class="cb-row"><span class="cb-t">Sources</span><span class="cb-bar"><i class="c-${k} src" style="width:${Math.min(100, Math.round(a.sources[k] / srcT * 100))}%"></i></span><span class="cb-v">${a.sources[k]}</span></span></div>`).join('') || '<p class="hint small">Colorless deck.</p>';
  // types
  $('#anTypes').innerHTML = Object.entries(a.types).sort((x, y) => y[1] - x[1]).map(([t, v]) => `<span class="chip">${t} <b>${v}</b></span>`).join('');
  // health
  $('#anHealth').innerHTML = h.map(x => {
    const tgt = x.key === 'curve' ? `≤ ${x.hi}` : x.hi >= 90 ? `${x.lo}+` : `${x.lo}–${x.hi}`;
    const msg = x.status === 'ok' ? 'Good' : x.need ? `Needs about ${x.need} more` : x.extra ? `${x.extra} more than usual` : 'Too many';
    const role = x.key in AN.ROLE_LABEL || x.key === 'lands';
    const cards = x.key in AN.ROLE_LABEL ? a.roleCards[x.key] : null;
    return `<details class="hl ${x.status}"><summary><span class="dot"></span><span class="hl-l">${esc(x.label)}</span><span class="hl-v">${x.have} <small>/ ${tgt}</small></span></summary>
      <p class="hint small">${esc(msg)} — ${esc(x.why)}.</p>
      ${cards ? `<div class="hl-cards">${cards.map(n => `<span class="chip">${esc(n)}<button data-unrole="${x.key}" data-card="${esc(n)}" aria-label="Not ${esc(x.label)}">×</button></span>`).join('') || '<span class="hint small">None.</span>'}</div>
        <div class="row tight"><select data-addrole="${x.key}" aria-label="Count another card as ${esc(x.label)}"><option value="">+ Count another card as ${esc(x.label.toLowerCase())}…</option>${a.lib.filter(r => !r.roles.includes(x.key) && !r.land).map(r => `<option>${esc(r.name)}</option>`).join('')}</select></div>` : ''}
      ${role && x.status !== 'ok' && x.need ? `<button class="btn small" data-suggest="${x.key}">Suggest cards</button>` : ''}
    </details>`;
  }).join('');
  $('#anHealth').querySelectorAll('[data-unrole]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); setRole(b.dataset.card, b.dataset.unrole, false); }));
  $('#anHealth').querySelectorAll('[data-addrole]').forEach(sel => sel.addEventListener('change', () => sel.value && setRole(sel.value, sel.dataset.addrole, true)));
  $('#anHealth').querySelectorAll('[data-suggest]').forEach(b => b.addEventListener('click', () => suggestFor(b.dataset.suggest, a)));
  // odds
  renderOdds(a);
  // combos, win, bracket, cost
  renderCombos(a);
  $('#anWin').innerHTML = `<p class="an-verdict ${wc.verdict.level}">${esc(wc.verdict.text)}</p>` +
    (wc.found.length || wc.winCombos.length ? `<ul class="an-list">${wc.winCombos.map(v => `<li><strong>Combo:</strong> ${esc(v.cards.join(' + '))} <span class="hint small">→ ${esc(v.produces.slice(0, 2).join(', '))}</span></li>`).join('')}${wc.found.map(f => `<li><strong>${esc(f.name)}</strong> <span class="hint small">— ${esc(f.why)}</span></li>`).join('')}</ul>` : '') +
    (!anCombos ? '<p class="hint small">Tap <strong>Find combos</strong> above to include combo wins.</p>' : '');
  $('#anBracketH').hidden = $('#anBracket').hidden = !br;
  if (br) $('#anBracket').innerHTML = `<p class="an-bracket"><span class="bnum">${br.bracket}</span><span><strong>${esc(br.name)}</strong><br><span class="hint small">Lowest bracket this deck fits by the card rules</span></span></p>
    <ul class="an-list">${br.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>${br.note ? `<p class="hint small">${esc(br.note)}</p>` : ''}
    <p class="hint small">Rules from the Commander Format Panel update of ${AN.BRACKETS_UPDATED}. Brackets are also about intent and speed, so talk it over with your table.${anCombos ? '' : ' Two-card combos are only counted after you tap Find combos.'}</p>`;
  const priced = a.rows.filter(r => parseFloat(r.c.prices?.usd)).sort((x, y) => parseFloat(y.c.prices.usd) * y.qty - parseFloat(x.c.prices.usd) * x.qty);
  const hasColl = coll.sources.length > 0;
  const need = hasColl ? a.rows.reduce((t, r) => t + needOf(r.d), 0) : 0;
  const needCost = hasColl ? a.rows.reduce((t, r) => t + needOf(r.d) * (parseFloat(r.c.prices?.usd) || 0), 0) : 0;
  $('#anCost').innerHTML = `<p><strong>${anMoney(price)}</strong> for the whole deck <span class="hint small">(Scryfall market prices for the printings in your list)</span></p>` +
    (hasColl ? `<p>You own <strong>${a.total - need}</strong> of ${a.total}. Still need <strong>${need}</strong> cards, about <strong>${anMoney(needCost)}</strong>.</p>` : '<p class="hint small">Add your collection in <strong>Collection</strong> mode to see what you own and what you still need.</p>') +
    (priced.length ? `<details><summary>Most expensive cards</summary><ul class="an-list">${priced.slice(0, 10).map(r => `<li>${esc(r.name)} <span class="hint small">${anMoney(parseFloat(r.c.prices.usd))}${r.qty > 1 ? ` × ${r.qty}` : ''}${hasColl ? (needOf(r.d) ? ' · need' : ' · owned') : ''}</span></li>`).join('')}</ul></details>` : '') +
    '<button class="btn small" data-go="collection">Exact prices in Collection</button>';
  $('#anCost').querySelector('[data-go]').addEventListener('click', () => showTab('collection'));
}
function setRole(name, role, on) {
  const card = AN.partsOf(deck).all.find(d => d.card.name === name)?.card; if (!card) return;
  const cur = anOverrides[name] || AN.rolesOf(card);
  anOverrides[name] = on ? [...new Set([...cur, role])] : cur.filter(x => x !== role);
  LS.set('an-roles', anOverrides); renderAnalysis();
  const open = $(`#anHealth [data-addrole="${role}"]`)?.closest('details'); if (open) open.open = true;
}

function renderOdds(a) {
  const onPlay = document.querySelector('input[name=anPlay]:checked').value === 'play';
  const cats = AN.oddsCategories(a);
  const turns = [1, 2, 3, 4, 5, 6];
  const rows = [['Land drop every turn', t => AN.atLeast(a.n, a.lands, AN.seenBy(t, onPlay), t), a.lands]];
  for (const k of ['role-ramp', 'role-draw', 'role-removal', 'creature', 'cheap', 'role-wipe']) if (cats[k].count) rows.push([`${cats[k].label} (${cats[k].count})`, t => AN.atLeast(a.n, cats[k].count, AN.seenBy(t, onPlay), 1), cats[k].count]);
  $('#anOdds').innerHTML = `<table class="an-odds"><thead><tr><th>At least one…</th>${turns.map(t => `<th>T${t}</th>`).join('')}</tr></thead><tbody>${rows.map(([l, f]) => `<tr><td>${esc(l)}</td>${turns.map(t => { const p = f(t); return `<td class="${p >= 0.8 ? 'hi' : p >= 0.5 ? 'mid' : 'lo'}">${pct(p)}</td>`; }).join('')}</tr>`).join('')}</tbody></table>
    <p class="hint small">Chance of having it in your hand by each turn, from a ${a.n}-card library. The land row means one land for every turn so far.</p>`;
  const sel = $('#anCat'); const keep = sel.value;
  sel.innerHTML = Object.entries(cats).filter(([, c]) => c.count).map(([k, c]) => `<option value="${k}">${esc(c.label.toLowerCase())} (${c.count})</option>`).join('');
  if (keep && cats[keep]) sel.value = keep;
  calcOdds(a, cats, onPlay);
  $('#anHandOdds').textContent = `Opening 7 with 2–4 lands: ${pct(AN.landHand(a, 2, 4))}. With 3–4 lands: ${pct(AN.landHand(a, 3, 4))}. No lands at all: ${pct(AN.landHand(a, 0, 0))}.`;
}
function calcOdds(a, cats, onPlay) {
  const c = cats[$('#anCat').value]; if (!c) return;
  const k = Math.max(1, +$('#anK').value || 1), t = Math.max(1, +$('#anT').value || 1);
  $('#anCalcOut').textContent = pct(AN.atLeast(a.n, c.count, AN.seenBy(t, onPlay), k));
}
['anK', 'anT', 'anCat'].forEach(id => $('#' + id).addEventListener('input', () => { const a = window.__an?.a; if (a) calcOdds(a, AN.oddsCategories(a), document.querySelector('input[name=anPlay]:checked').value === 'play'); }));
document.querySelectorAll('input[name=anPlay]').forEach(r => r.addEventListener('change', () => window.__an && renderOdds(window.__an.a)));

// sample hand (London mulligan)
function drawHand(mull = 0) {
  const a = window.__an.a; const lib = AN.shuffle(AN.library(a));
  anHand = { lib, hand: lib.slice(0, 7), next: 7, mull };
  showHand();
}
function showHand() {
  const { hand, mull } = anHand;
  const lands = hand.filter(r => r.land).length;
  $('#anHand').innerHTML = `<p class="hint small">${hand.length} cards · ${lands} land${lands === 1 ? '' : 's'}${mull ? ` · mulligan ${mull}: put ${mull} card${mull > 1 ? 's' : ''} on the bottom` : ''}</p>` +
    hand.map(r => `<div class="hc ${r.land ? 'land' : ''}"><span class="hc-mv">${r.land ? 'Land' : esc(r.c.faces[0].mana_cost || '—')}</span><span class="hc-n">${esc(r.name)}</span><span class="hc-t">${esc(r.type)}</span></div>`).join('');
  $('#anMull').disabled = false; $('#anNext').disabled = anHand.next >= anHand.lib.length;
}
$('#anDraw7').addEventListener('click', () => drawHand(0));
$('#anMull').addEventListener('click', () => drawHand((anHand?.mull || 0) + 1));
$('#anNext').addEventListener('click', () => { if (!anHand) return; anHand.hand.push(anHand.lib[anHand.next++]); showHand(); });

// combos
function renderCombos(a) {
  const out = $('#anComboOut');
  if (!anCombos) { out.innerHTML = '<p class="hint small">Checks your list against Commander Spellbook: combos you already have, and combos that are just one card away.</p>'; return; }
  const inDeck = anCombos.included, almost = anCombos.almost, colors = anCombos.almostColors;
  const comboHTML = (v, i, kind) => `<div class="combo">
      <div class="combo-h">${kind === 'almost' ? `<span class="badge warn">Add ${esc(v.missing.join(' + '))}</span>` : '<span class="badge ok">In your deck</span>'}
        <strong>${v.cards.map(n => v.missing.includes(n) ? `<u>${esc(n)}</u>` : esc(n)).join(' + ')}</strong></div>
      <div class="hint small">${v.requires.length ? `Also needs: ${esc(v.requires.join(', '))}. ` : ''}Makes: ${esc(v.produces.slice(0, 4).join(', ') || 'see steps')}</div>
      <details><summary>How it works</summary>${v.prereq ? `<p class="small"><strong>Setup:</strong> ${esc(v.prereq)}</p>` : ''}<p class="small" style="white-space:pre-line">${esc(v.steps)}</p><a class="small" href="${esc(v.url)}" target="_blank" rel="noopener">Open on Commander Spellbook</a></details>
      <div class="row tight">${kind === 'almost' ? `<button class="btn small" data-addcard="${esc(v.missing[0])}">Add ${esc(v.missing[0])} to deck</button>` : ''}<button class="btn small ghost" data-explain="${kind}:${i}">Ask the Judge</button></div>
    </div>`;
  const stale = anComboSig !== anSig();
  out.innerHTML = (stale ? '<p class="status warn">Your deck changed since these combos were found. Tap <strong>Find combos</strong> to check again.</p>' : '') + `<p class="hint small">${inDeck.length} combo${inDeck.length === 1 ? '' : 's'} in your deck · ${almost.length} one card away${colors.length ? ` · ${colors.length} more need another color` : ''}. <span class="hint small">Checked ${new Date(anCombos.at).toLocaleDateString()}.</span></p>` +
    (inDeck.length ? `<h4>In your deck</h4>${inDeck.slice(0, 25).map((v, i) => comboHTML(v, i, 'in')).join('')}` : '<p>No known combos in this list.</p>') +
    (almost.length ? `<h4>One card away</h4>${almost.slice(0, 15).map((v, i) => comboHTML(v, i, 'almost')).join('')}` : '') +
    (colors.length ? `<details><summary>Would need another color (${colors.length})</summary>${colors.slice(0, 10).map(v => `<p class="small">${esc(v.cards.join(' + '))} <span class="hint">— add ${esc(v.missing.join(' + '))}</span></p>`).join('')}</details>` : '') +
    '<p class="hint small">Combo data from <a href="https://commanderspellbook.com" target="_blank" rel="noopener">Commander Spellbook</a>.</p>';
  out.querySelectorAll('[data-addcard]').forEach(b => b.addEventListener('click', () => addCardToDeck(b.dataset.addcard, b)));
  out.querySelectorAll('[data-explain]').forEach(b => b.addEventListener('click', () => {
    const [kind, i] = b.dataset.explain.split(':'); const v = (kind === 'in' ? inDeck : almost)[+i];
    explainCombo(v);
  }));
}
$('#anCombos').addEventListener('click', async () => {
  const b = $('#anCombos'); b.disabled = true; b.textContent = 'Searching…';
  try {
    await refreshConn().catch(() => {});
    const data = await findCombos(AN.partsOf(deck), { native: Capacitor.isNativePlatform(), serverOk: !!studio.info?.spellbook, serverBase: studio.base, token: settings.token });
    anCombos = data; anComboSig = anSig(); LS.set('an-combos', { sig: anComboSig, data });
    renderAnalysis();
  } catch (e) { $('#anComboOut').innerHTML = `<p class="status err">${esc(e.message)}</p>`; }
  finally { b.disabled = false; b.textContent = 'Find combos'; }
});
async function explainCombo(v) {
  for (const n of v.cards) {
    const d = AN.partsOf(deck).all.find(x => x.card.name === n);
    let c = d?.card; if (!c) try { c = await exactCard(n); } catch { /* not found */ }
    if (c && !jgCards.some(x => x.card.id === c.id)) jgCards.push({ name: c.name, card: c });
  }
  renderJgCards();
  showTab('ai-judge');
  $('#jgInput').value = `How does this combo work, step by step, and how can opponents stop it? ${v.cards.join(' + ')}${v.requires.length ? ` (also needs ${v.requires.join(', ')})` : ''}.`;
  $('#jgInput').focus();
}

// add a card to the deck list text, then re-check
async function addCardToDeck(name, btn) {
  const t = $('#deckText');
  if (new RegExp(`^\\s*\\d+x?\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'im').test(t.value)) { if (btn) btn.textContent = 'Already in deck'; return; }
  t.value = t.value.replace(/\s*$/, '') + `\n1 ${name}\n`;
  LS.set('deckText', t.value);
  if (btn) { btn.disabled = true; btn.textContent = 'Adding…'; }
  await checkDeck();
  const fk = anFormat();
  if (AN.FORMATS[fk].exact) { const a = AN.analyze(deck, fk, anOverrides); if (a.total > AN.FORMATS[fk].size) alert(`Added ${name}. The deck now has ${a.total} cards, so cut ${a.total - AN.FORMATS[fk].size} in Deck list.`); }
  renderAnalysis();
}

// suggestions from Scryfall for a weak role
async function suggestFor(role, a) {
  const box = $('#anSuggest'); box.hidden = false;
  box.innerHTML = `<p class="hint small">Looking for ${esc(role === 'lands' ? 'lands' : AN.ROLE_LABEL[role].toLowerCase())}…</p>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  const have = new Set(a.rows.map(r => r.name.toLowerCase()));
  let list = [];
  for (const useTags of [true, false]) {
    const q = AN.suggestQuery(role, a, { useTags });
    try {
      const r = await getJson(`https://api.scryfall.com/cards/search?order=edhrec&q=${encodeURIComponent(q)}`);
      list = (r.data || []).filter(c => !have.has(c.name.toLowerCase())); if (list.length) break;
    } catch { /* try the plain-text search */ }
  }
  if (!list.length) { box.innerHTML = '<p class="hint small">No suggestions found (Scryfall may be unreachable).</p>'; return; }
  const owned = c => coll.sources.length && collOwned({ name: c.name, faces: [{ name: c.card_faces?.[0]?.name || c.name }] }) > 0;
  list.sort((x, y) => ($('#anOwned').checked ? owned(y) - owned(x) : 0));
  box.innerHTML = `<div class="row tight"><strong>${esc(role === 'lands' ? 'Lands' : AN.ROLE_LABEL[role])} to consider</strong><button class="btn small ghost" id="anSugX">Close</button></div>` +
    list.slice(0, 12).map(c => `<div class="sg"><span class="sg-n"><a href="${esc(c.scryfall_uri)}" target="_blank" rel="noopener">${esc(c.name)}</a>${owned(c) ? ' <span class="badge ok">owned</span>' : ''}</span><span class="hint small">${esc(c.mana_cost || '')} ${c.prices?.usd ? '$' + esc(c.prices.usd) : ''}</span><button class="btn small" data-add="${esc(c.name)}">Add</button></div>`).join('') +
    '<p class="hint small">Popular picks from Scryfall, legal in your format and colors.</p>';
  $('#anSugX').addEventListener('click', () => { box.hidden = true; });
  box.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => addCardToDeck(b.dataset.add, b)));
}

// AI review
{ const o = LS.get('an-ai-opts', null); if (o) { $('#anBudget').value = o.budget ?? ''; $('#anOwned').checked = o.owned !== false; $('#anGoal').value = o.goal || 'balanced'; } }
['anBudget', 'anOwned', 'anGoal'].forEach(id => $('#' + id).addEventListener('change', () => LS.set('an-ai-opts', { budget: $('#anBudget').value, owned: $('#anOwned').checked, goal: $('#anGoal').value })));
showReview();
$('#anAI').addEventListener('click', async () => {
  const st = window.__an; if (!st) return;
  const b = $('#anAI'); b.disabled = true; b.textContent = 'Reviewing…';
  $('#anAIOut').innerHTML = '<p class="hint small">Thinking it over…</p>';
  try {
    const ctx = await chatCtx();
    const list = AN.partsOf(deck);
    const deckText = [list.commanders.length ? 'Commander' : '', ...list.commanders.map(d => `1 ${d.card.name}`), 'Deck', ...list.main.map(d => `${d.entry.qty} ${d.card.name}`)].filter(Boolean).join('\n');
    const ownedNames = $('#anOwned').checked && coll.sources.length ? [...new Set(coll.sources.flatMap(s => Object.keys(s.map)))].filter(n => !deck.some(d => normName(d.card.name) === n)).slice(0, 400).join('; ') : '';
    const goal = { balanced: 'Make it play better without changing its power level much.', power: 'Make it stronger.', casual: 'Keep it casual and fun; avoid oppressive cards, tutors and fast combos.', bracket: 'Keep it in its current Commander bracket.' }[$('#anGoal').value];
    const budget = +$('#anBudget').value;
    const text = `Goal: ${goal}\n${budget ? `Budget: at most $${budget} per added card.\n` : ''}\nApp summary:\n${AN.summaryForAI(st.a, st.h, st.br, st.wc, anCombos, { owned: ownedNames })}\n\nDecklist:\n${deckText}`;
    const r = await chat({ system: AN_SYSTEM, messages: [{ role: 'user', text }], thinking: 'medium' }, ctx);
    const m = r.text.match(/```swaps\s*([\s\S]*?)```/);
    const swaps = m ? m[1].split('\n').map(l => l.trim()).filter(l => /^[-+]\s*/.test(l)).map(l => ({ add: l[0] === '+', name: l.replace(/^[-+]\s*(\d+x?\s+)?/, '').trim() })) : [];
    const shown = r.text.replace(/```swaps[\s\S]*?```/, '').trim();
    LS.set('an-review', { text: shown, swaps, at: Date.now(), applied: false });
    showReview();
  } catch (e) { $('#anAIOut').innerHTML = `<p class="status err">${esc(e.message)}</p>`; }
  finally { b.disabled = false; b.textContent = 'Review my deck'; }
});
function showReview() {
  const r = LS.get('an-review', null);
  if (!r) { $('#anAIOut').innerHTML = ''; return; }
  const cuts = r.swaps.filter(x => !x.add).length, adds = r.swaps.filter(x => x.add).length;
  $('#anAIOut').innerHTML = `<p class="hint small">Review from ${new Date(r.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</p>` + md(r.text) +
    (r.swaps.length ? `<div class="deck-found"><strong>${cuts} cuts, ${adds} adds</strong><div class="row tight"><button class="btn primary" id="anApply" ${r.applied ? 'disabled' : ''}>${r.applied ? 'Applied ✓' : 'Apply these swaps'}</button></div></div>` : '');
  if (r.swaps.length && !r.applied) $('#anApply').addEventListener('click', () => applySwaps(r.swaps));
}
async function applySwaps(swaps) {
  const single = AN.FORMATS[anFormat()].copies === 1;
  const inDeck = n => AN.partsOf(deck).all.some(d => d.card.name.toLowerCase() === n.toLowerCase());
  const cuts = swaps.filter(x => !x.add).map(x => x.name);
  const skipped = single ? swaps.filter(x => x.add && inDeck(x.name)).map(x => x.name) : [];
  const adds = swaps.filter(x => x.add && !skipped.includes(x.name)).map(x => x.name);
  if (!confirm(`Change the deck list?\n\nCut (${cuts.length}):\n${cuts.join('\n')}\n\nAdd (${adds.length}):\n${adds.join('\n')}${skipped.length ? `\n\nAlready in your deck, not added again:\n${skipped.join('\n')}` : ''}`)) return;
  const t = $('#deckText'); let lines = t.value.split('\n');
  for (const n of cuts) {
    const re = new RegExp(`^(\\s*)(\\d+)(x?\\s+)${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*(?:\\(.*)?)$`, 'i');
    const i = lines.findIndex(l => re.test(l)); if (i < 0) continue;
    const [, sp, q, x, rest] = lines[i].match(re);
    if (+q > 1) lines[i] = `${sp}${+q - 1}${x}${n}${rest}`; else lines.splice(i, 1);
  }
  t.value = lines.join('\n').replace(/\s*$/, '') + '\n' + adds.map(n => `1 ${n}`).join('\n') + '\n';
  LS.set('deckText', t.value);
  $('#anApply').disabled = true; $('#anApply').textContent = 'Applying…';
  await checkDeck(); renderAnalysis();
  const r = LS.get('an-review', null); if (r) { r.applied = true; LS.set('an-review', r); }
  showReview();
}

// ---------- start on Home (unless something already opened a section) ----------
if (curKey() === 'home') { updateChrome('home'); renderHome(); }
