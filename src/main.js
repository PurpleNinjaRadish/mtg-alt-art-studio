import { TITLE_FONTS, BODY_FONTS, loadFonts, registerCustomFont, customFonts } from './fonts.js';
import './style.css';
import { parseDecklist, countCards, csvToDecklist, looksLikeCsv } from './deck.js';
import { lookupDeck, fuzzyCard, exactCard, autocomplete } from './scryfall.js';
import { loadPages, detectGrid, cropCell, upscaleCard, upscaleRegion, ART_CROPS, stampProxy, readCard, identify, textMatch, textCompare, fixPrompt, terminateOcr, compareOpts, stripReminder } from './convert.js';
import { MODELS, buildPrompt, detectServer } from './gemini.js';
import { PROVIDERS, OPENAI_MODELS, OPENROUTER_DEFAULTS, generateImage, toDataUrl, listOpenRouterModels, startOpenRouterLogin, finishOpenRouterLogin } from './providers.js';
import { renderFace, renderBack, W, H, DEFAULT_FRAME, FRAME_PRESETS } from './render.js';
import { buildPdf } from './pdf.js';
import { matchFrame } from './frameMatch.js';
import * as store from './store.js';
import { saveBlob, saveFiles, readFileAsDataURL, downscale, isNative, configureExport, describeLocation, recentExports, shareRecent, pickWebFolder, forgetWebFolder, canPickFolder, webFolder, safeName } from './files.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- dialogs ----------
// Open a dialog so it also closes with the phone's Back button/gesture, a tap outside it, or Esc.
function openModal(d) {
  if (d.open) return;
  d.showModal();
  try { history.pushState({ modal: d.id }, ''); } catch { /* ignore */ }
}
function closeModal(d) {
  if (!d.open) return;
  d.close();
}
document.querySelectorAll('dialog').forEach(d => {
  d.addEventListener('close', () => { if (history.state?.modal === d.id) history.back(); });
  // tap on the dark backdrop (outside the content) closes
  d.addEventListener('click', e => { if (e.target === d) closeModal(d); });
});
window.addEventListener('popstate', () => {
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
});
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
  exportMode: '', exportFolder: 'AltArtStudio', cvFormat: 'images', imageType: 'png',
  cvIgnoreFlavor: true, cvIgnoreReminder: true,
}, LS.get('settings', {}));
if (!settings.exportMode) settings.exportMode = isNative() ? 'documents' : 'download';
configureExport(settings);
compareOpts.ignoreFlavor = settings.cvIgnoreFlavor; compareOpts.ignoreReminder = settings.cvIgnoreReminder;
const saveSettings = () => { LS.set('settings', settings); configureExport(settings); };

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
    const printImg = fi === 0 && item.printMode === 'image' ? await store.get(printKey(item.card)) : null;
    if (printImg) {
      const im = await new Promise(res => { const i2 = new Image(); i2.onload = () => res(i2); i2.onerror = () => res(null); i2.src = printImg; });
      canvas.width = W; canvas.height = H;
      const cx = canvas.getContext('2d'); cx.fillStyle = '#000'; cx.fillRect(0, 0, W, H);
      if (im) cx.drawImage(im, 0, 0, W, H);
      stampProxy(canvas);
    } else {
      const { url } = await getArt(key);
      await renderFace(canvas, { face: item.card.faces[fi], card: item.card, art: url, faceIndex: fi, frame });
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
  const tk = `${key}#${rec ? rec.cur : 'none'}#${rec?.versions?.length || 0}#f${frameVer}#${usesImage(item, fi) ? 'img' + (item.printVer || 0) : 'fr'}`;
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
    });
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

// ---------- convert tab ----------
let cvFiles = [];
let cv = [];            // converted cards
let cvStop = false;
let cvBusy = false;
let cvBusyProcess = false;
const cvSave = () => store.set('cv-session', cv.map(({ canvas: _c, ...e }) => e)).catch(() => {});
const MODE_LABEL = { rebuild: 'Rebuild with Scryfall text', original: 'Keep original (upscaled)', aifix: 'AI-fixed image (API or Gemini app)' };
function urlToCanvas(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => { const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); res(c); };
    im.onerror = () => rej(new Error('Image failed to load'));
    im.src = url;
  });
}
const cvStatus = (m, err) => { const st = $('#cvStatus'); st.textContent = m; st.className = 'status' + (err ? ' err' : ''); };
const bestMode = e => !e.card ? 'original' : (e.score ?? 0) >= 0.95 ? 'original' : 'rebuild';
function autoMode(e) { if (e.modeUser) return; const m = bestMode(e); if (m !== e.mode) { e.mode = m; e.result = null; } }
function scoreCv(e) {
  if (!e.card || !e.ocr) { e.score = null; e.missing = []; return; }
  const r = textCompare(e.card, `${e.ocr.top}\n${e.ocr.text}`); e.score = r.score; e.missing = r.missing.slice(0, 30);
}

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
    const sig = cvFiles.map(f => `${f.name}:${f.size}:${f.lastModified}`).join('|') + `@${dpi}`;
    if (cvPageCache.sig !== sig) {
      const pages = [];
      for (const file of cvFiles) pages.push(...await loadPages(file, { dpi, onProgress: m => cvStatus(m) }));
      cvPageCache = { sig, pages };
    }
    const labels = new Set(cvPageCache.pages.map(pg => pg.label));
    const before = cv.length;
    cv = cv.filter(e => !labels.has(e.source));   // re-splitting replaces cards from the same pages
    const replaced = before - cv.length;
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
        cvStatus(`Upscaling card ${added + 1} (${page.label})…`);
        const up = await upscaleCard(cropCell(page, cell, bleed));
        cv.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), img: up.toDataURL('image/jpeg', 0.93), source: page.label,
          name: '', card: null, score: null, mode: 'original', crop: 'standard', status: 'new' });
        added++;
      }
    }
    await cvSave(); renderCvList();
    cvStatus(`Split ${added} card(s) from ${cvFiles.length} file(s)${replaced ? ` (replaced ${replaced} from an earlier split)` : ''}. Pink boxes show each crop — change Edge adjust and split again if a border is cut.${warns.length ? '\n' + warns.join('\n') : ''}`, warns.length > 0);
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
      <div class="badges">${e.card ? `<a class="badge ok" href="${esc(e.card.scryfall_uri)}" target="_blank" rel="noopener">✓ Scryfall</a>` : (e.status === 'done' ? '<span class="badge bad">Not matched — type the name</span>' : '')}${scoreBadge}${fixBadge}${e.result ? '<span class="badge ok">Processed</span>' : ''}${e.geminiPending ? '<span class="badge gem">Waiting for Gemini</span>' : ''}${e.fixedBy === 'gemini-app' ? '<span class="badge gem">Fixed in Gemini</span>' : ''}${st}</div>${missLine}
      <select data-act="mode">${Object.entries(MODE_LABEL).map(([k, v]) => `<option value="${k}" ${e.mode === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <select data-act="crop" ${e.mode === 'rebuild' ? '' : 'hidden'}>${Object.entries(ART_CROPS).map(([k, v]) => `<option value="${k}" ${e.crop === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select>
      <div class="mini"><button class="btn ghost" data-act="open">Compare</button><button class="btn ghost" data-act="read">Re-read</button><button class="btn ghost" data-act="gemini" title="Fix the text in the Gemini app">Gemini</button><button class="btn ghost" data-act="match" title="Make a Frame preset from this card's border and colors">Match frame</button></div>
    </div>
    <button class="x" data-act="remove" aria-label="Remove card">×</button>
  </div>`;
}
function renderCvList() {
  $('#cvList').innerHTML = cv.length ? cv.map(cvTile).join('') : '<p class="hint">No converted cards yet.</p>';
}
function updateCvTile(e) {
  const el = document.querySelector(`.cv-item[data-id="${e.id}"]`);
  if (el) el.outerHTML = cvTile(e);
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
  cvStatus(`${matched} of ${cv.length} matched on Scryfall. ${differs ? `${differs} don't fully match Scryfall's text and are set to Rebuild (exact text).` : 'All text matches.'} ${cv.length - matched ? `${cv.length - matched} need a name typed in.` : ''}`);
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
function cvSetMode(e, mode) { e.mode = mode; e.modeUser = true; e.result = null; }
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
async function cvAiFix(e) {
  const c = await refreshConn();
  if (!c.ok) throw new Error(`Connect an image AI first (${c.label})`);
  e.status = 'fixing'; updateCvTile(e);
  try {
    const raw = await generateImage({ prompt: fixPrompt(e.card.faces[0], { reminder: frame.showReminder !== false, flavor: frame.showFlavor !== false }), refImage: e.img }, aiCtx(c));
    const up = await upscaleCard(await urlToCanvas(await toDataUrl(raw)));
    e.fixed = up.toDataURL('image/jpeg', 0.93);
    const ocr = await readCard(up);
    e.fixOcr = ocr.text;
    e.fixScore = textMatch(e.card, `${ocr.top}\n${ocr.text}`);
  } finally { e.status = 'done'; }
}
async function cvRunFixes(list) {
  const need = list.filter(e => e.mode === 'aifix' && e.card && !e.fixed);
  if (!need.length) return true;
  if (!confirm(`${need.length} card(s) are set to “AI fix text”. This sends each to your image AI (one image credit each). Continue?`)) return false;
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
      const rec = (await store.get(ak)) || { versions: [], cur: 0 };
      rec.versions.push(art.toDataURL('image/jpeg', 0.92)); if (rec.versions.length > 4) rec.versions.shift();
      rec.cur = rec.versions.length - 1; await store.set(ak, rec);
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
      if (!e.result) {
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
      const back = settings.duplex && settings.backMode === 'all' ? await renderBackURL() : null;
      const slots = cv.map(e => ({ front: e.result, back }));
      cvStatus('Building PDF…');
      const doc = buildPdf(slots, { duplex: settings.duplex && !!back, gap: settings.gap, marks: settings.marks, backOffsetX: settings.offX, backOffsetY: settings.offY });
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

function dispTokens(text, { soft = false } = {}) {
  const out = [];
  let depth = 0;
  String(text || '').split('\n').forEach((line, li) => {
    if (li) out.push({ nl: true });
    line.split(/\s+/).filter(Boolean).forEach(t => {
      const opens = (t.match(/\(/g) || []).length, closes = (t.match(/\)/g) || []).length;
      const inParen = depth > 0 || opens > 0;
      depth = Math.max(0, depth + opens - closes);
      const ignored = soft || (compareOpts.ignoreReminder && inParen);
      out.push({ t, k: ignored || t.includes('{') ? '' : t.toLowerCase().replace(/[^a-z0-9]/g, ''), soft: ignored });
    });
  });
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
const renderTokens = (toks, cls) => toks.map(x => x.nl ? '\n' : x.soft ? `<span class="dx-soft">${esc(x.t)}</span>` : (x.k && !x.same ? `<span class="${cls}">${esc(x.t)}</span>` : esc(x.t))).join(' ').replace(/ \n /g, '\n');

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
    const blocks = scryfallBlocks(e.card.faces[0]);
    const sfToks = blocks.map(([lab, v]) => ({ lab, toks: dispTokens(v, { soft: lab === 'Flavor' && compareOpts.ignoreFlavor }) }));
    const rd = dispTokens(readText.trim());
    diffMark(rd, sfToks.flatMap(b => b.toks));
    $('#cvvRead').innerHTML = renderTokens(rd, 'dx-extra');
    $('#cvvSf').innerHTML = sfToks.map(b => `<span class="lbl2">${b.lab}${b.lab === 'Flavor' && compareOpts.ignoreFlavor ? ' — ignored' : ''}</span>${renderTokens(b.toks, 'dx-miss')}`).join('');
  } else if (readText) $('#cvvRead').textContent = readText.trim();
  // picture
  const img = $('#cvvImg');
  if (cvvShow === 'original') img.src = e.img;
  else if (cvvShow === 'fixed') img.src = e.fixed;
  else {
    if (e.mode === 'aifix' && !e.fixed) { img.src = e.img; $('#cvvStatus').textContent = 'AI fix hasn’t run yet — press Process, or switch Output.'; return; }
    try { e.result = e.result || await cvOutput(e); img.src = e.result; updateCvTile(e); }
    catch (err) { $('#cvvStatus').textContent = err.message; img.src = e.img; }
  }
}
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
    st.textContent = `${copied ? 'Prompt copied. ' : ''}Sent “${e.card.name}” to Gemini. Bring the fixed image back with Share › Alt-Art Studio, Load fixed image, or Paste image.`;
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
// ---------- Share to Alt-Art Studio ----------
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

// ---------- export settings ----------
const EXPORT_MODES = isNative()
  ? [['documents', 'Documents folder (find it in the Files app)'], ['both', 'Documents folder, then open the share sheet'], ['share', 'Share sheet only (Drive, email, …)']]
  : [['download', 'Browser Downloads folder'], ...(canPickFolder() ? [['folder', 'A folder I choose']] : [])];
$('#exportMode').innerHTML = EXPORT_MODES.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
if (!EXPORT_MODES.some(([v]) => v === settings.exportMode)) settings.exportMode = EXPORT_MODES[0][0];
$('#exportMode').value = settings.exportMode;
$('#exportFolder').value = settings.exportFolder;
$('#cvFormat').value = settings.cvFormat;
$('#imageType').value = settings.imageType;
async function refreshExportUI() {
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
$('#exportFolder').addEventListener('change', e => { settings.exportFolder = safeName(e.target.value) || 'AltArtStudio'; e.target.value = settings.exportFolder; saveSettings(); refreshExportUI(); });
$('#cvFormat').addEventListener('change', e => { settings.cvFormat = e.target.value; saveSettings(); refreshExportUI(); });
$('#imageType').addEventListener('change', e => { settings.imageType = e.target.value; saveSettings(); });
$('#pickFolder').addEventListener('click', async () => { try { await pickWebFolder(); } catch { /* cancelled */ } refreshExportUI(); });
$('#forgetFolder').addEventListener('click', async () => { await forgetWebFolder(); settings.exportMode = 'download'; $('#exportMode').value = 'download'; saveSettings(); refreshExportUI(); });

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
  const missing = (await Promise.all(keys.map((k, fi) => usesImage(d, fi) ? { versions: [1] } : store.get(k)))).some(r => !r?.versions?.length);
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
    total++; if (usesImage(d, fi)) { done++; continue; } const r = await store.get(artKey(d.card, fi)); if (r?.versions?.length) done++;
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
    if (usesImage(deck[i], fi)) continue;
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
  openModal(dlg);
  await refreshViewer();
}
async function refreshViewer() {
  if (viewer.i < 0 || !dlg.open) return;
  const d = deck[viewer.i]; const fi = viewer.fi; const key = artKey(d.card, fi);
  $('#viewerName').textContent = d.card.faces[fi].name;
  $('#viewerLink').href = d.card.scryfall_uri;
  $('#viewerExtra').value = extras[key] || '';
  $('#vFlip').hidden = d.card.faces.length < 2;
  const hasImport = fi === 0 && !!(await store.get(printKey(d.card)));
  $('#vPrintWrap').hidden = !hasImport;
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
onTap($('#vClose'), () => closeModal(dlg));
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
    const saved = await saveBlob(blob, limit ? 'alt-art-test-sheet.pdf' : 'alt-art-deck.pdf');
    refreshExportUI();
    st.textContent = `Saved to ${saved.where}. PDF: ${out.length} cards on ${sheets} sheet(s)${settings.duplex ? ` (${sheets * 2} pages with backs)` : ''}. Print at 100% / Actual size${settings.duplex ? ', two-sided, flip on long edge' : ''}.`;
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
  cv = (await store.get('cv-session')) || [];
  styleRef = (await store.get('styleRef')) || null;
  backImage = (await store.get('backImage')) || null;
  showStyle();
  showProvider();
  refreshExportUI();
  setTimeout(checkIncoming, 600);
  const q = new URLSearchParams(location.search);
  if (q.get('code') && localStorage.getItem('or-pkce')) {
    history.replaceState(null, '', location.pathname);
    showTab('style');
    await completeOr(q.get('code'));
  }
  if (settings.provider === 'openrouter') loadOrModels();
  showBack();
})();
