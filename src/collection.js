// Your collection, from the export files of ManaBox, Moxfield, Archidekt, Mythic Tools
// (or any CSV / plain list), and prices for what you still need.
import { getJson } from './net.js';
import { Capacitor } from '@capacitor/core';

export const normName = n => String(n || '').split(' // ')[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  const t = text.replace(/^\uFEFF/, '');
  const sep = (t.split('\n')[0].match(/;/g) || []).length > (t.split('\n')[0].match(/,/g) || []).length ? ';' : t.split('\n')[0].includes('\t') ? '\t' : ',';
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}

// Which app made this file (from its column names)
function detect(h) {
  const has = k => h.includes(k);
  if (has('manabox id')) return 'ManaBox';
  if (has('tradelist count')) return 'Moxfield';
  if (has('edition code') || has('finish') && has('scryfall id')) return 'Archidekt';
  if (h.some(x => x.includes('mythic'))) return 'Mythic Tools';
  return 'CSV';
}
const QTY = ['quantity', 'count', 'qty', 'amount', 'number', 'copies', 'have'];
const NAME = ['name', 'card name', 'card', 'cardname', 'card_name'];

// -> { kind, map: { normName: qty }, names: { normName: display name }, total, rows }
export function parseCollection(text, filename = '') {
  const map = {}, names = {};
  let kind = 'List', rows = 0;
  const add = (name, q) => { const k = normName(name); if (!k || !(q > 0)) return; map[k] = (map[k] || 0) + q; names[k] = names[k] || name.split(' // ')[0].trim(); rows++; };
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/)[0].toLowerCase();
  const looksCsv = /[,;\t]/.test(firstLine) && NAME.some(n => firstLine.split(/[,;\t]/).map(x => x.replace(/"/g, '').trim()).includes(n));
  if (looksCsv) {
    const all = parseCSV(text), h = all[0].map(x => x.replace(/"/g, '').trim().toLowerCase());
    kind = detect(h);
    const ni = h.findIndex(x => NAME.includes(x)), qi = h.findIndex(x => QTY.includes(x));
    const proxyI = h.indexOf('proxy');
    for (const r of all.slice(1)) {
      if (proxyI >= 0 && /^(true|yes|1)$/i.test((r[proxyI] || '').trim())) continue;   // Moxfield marks proxies
      add((r[ni] || '').trim(), qi >= 0 ? parseInt(r[qi], 10) || 0 : 1);
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const l = line.trim(); if (!l || /^(\/\/|#)/.test(l) || /^(sideboard|deck|commander|maybeboard)\b/i.test(l)) continue;
      const m = /^(\d+)\s*x?\s+(.+?)(?:\s+\([A-Za-z0-9]{2,6}\).*)?$/.exec(l);
      if (m) add(m[2], +m[1]); else add(l, 1);
    }
  }
  if (filename && kind === 'CSV') { const f = filename.toLowerCase(); if (f.includes('manabox')) kind = 'ManaBox'; else if (f.includes('moxfield')) kind = 'Moxfield'; else if (f.includes('archidekt')) kind = 'Archidekt'; else if (f.includes('mythic')) kind = 'Mythic Tools'; }
  const total = Object.values(map).reduce((a, b) => a + b, 0);
  return { kind, map, names, total, rows };
}

// Is a shared CSV a collection (rather than a decklist)?
export function looksLikeCollection(text) {
  const h = text.replace(/^\uFEFF/, '').split(/\r?\n/)[0].toLowerCase();
  return /manabox id|tradelist count|purchase price|condition|date added|edition code|scryfall id/.test(h);
}

// ---------- prices ----------
// Scryfall: the cheapest paper printing (USD = TCGplayer market price as Scryfall reports it).
const sfCache = new Map();
export async function scryfallCheapest(name) {
  const k = normName(name); if (sfCache.has(k)) return sfCache.get(k);
  const url = `https://api.scryfall.com/cards/search?unique=prints&order=usd&dir=asc&q=${encodeURIComponent(`!"${name.split(' // ')[0]}" -is:digital usd>0`)}`;
  let out = null;
  try {
    const r = await fetch(url);
    if (r.ok) {
      const c = (await r.json()).data?.[0];
      if (c) out = { usd: +c.prices.usd || null, set: c.set_name, tcg: c.purchase_uris?.tcgplayer || null, scryfall: c.scryfall_uri };
    }
  } catch { /* offline */ }
  sfCache.set(k, out); return out;
}

// Card Kingdom: their public price list. Phones (native HTTP) and the Docker server can read it;
// a plain browser can't (Card Kingdom doesn't allow it), so the web version shows a search link instead.
const CK_LIST = 'https://api.cardkingdom.com/api/v2/pricelist';
export const ckSearchUrl = name => `https://www.cardkingdom.com/catalog/search?search=header&filter%5Bname%5D=${encodeURIComponent(name.split(' // ')[0])}`;
let ckMap = null;
export async function cardKingdomPrices(names, { serverBase, serverOk, token, store } = {}) {
  const want = [...new Set(names.map(normName))];
  if (!Capacitor.isNativePlatform() && serverOk) {
    const r = await fetch(`${(serverBase || '').replace(/\/$/, '')}/api/ck-prices`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Studio-Token': token } : {}) }, body: JSON.stringify({ names: want }) });
    if (!r.ok) throw new Error('Card Kingdom prices: server said ' + r.status);
    return (await r.json()).prices || {};
  }
  if (!Capacitor.isNativePlatform()) return null;   // browser without the server: links only
  if (!ckMap && store) { const c = await store.get('ck-prices-v1').catch(() => null); if (c && Date.now() - c.at < 20 * 3600e3) ckMap = c.map; }
  if (!ckMap) {
    const j = await getJson(CK_LIST);
    const base = (j.meta?.base_url || 'https://www.cardkingdom.com/').replace(/\/?$/, '/');
    ckMap = buildCk(j.data || [], base);
    if (store) await store.set('ck-prices-v1', { at: Date.now(), map: ckMap }).catch(() => {});
  }
  return Object.fromEntries(want.filter(k => ckMap[k]).map(k => [k, ckMap[k]]));
}
// cheapest in-stock non-foil copy per card name
export function buildCk(rows, base) {
  const m = {};
  for (const r of rows) {
    if (String(r.is_foil) === 'true' || !(r.qty_retail > 0)) continue;
    const p = parseFloat(r.price_retail); if (!(p > 0)) continue;
    const k = normName(r.name);
    if (!m[k] || p < m[k].usd) m[k] = { usd: p, url: base + String(r.url || '').replace(/^\//, ''), edition: r.edition };
  }
  return m;
}
export const tcgMassEntry = items => `https://www.tcgplayer.com/massentry?productline=Magic&c=${encodeURIComponent(items.map(i => `${i.qty} ${i.name}`).join('||'))}`;

// ---------- collection from a shared link (Google Drive, Google Sheets, or any https CSV) ----------
// Turns a share link into a direct-download address. Returns null if it isn't a link we understand.
export function linkToDownload(link) {
  let u;
  try { u = new URL(String(link || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const h = u.hostname;
  const idFromPath = u.pathname.match(/\/d\/([A-Za-z0-9_-]{10,})/)?.[1];
  if (h === 'docs.google.com' && u.pathname.includes('/spreadsheets/') && idFromPath) {
    const gid = u.searchParams.get('gid') || u.hash.match(/gid=(\d+)/)?.[1];
    return { kind: 'Google Sheets', id: idFromPath, url: `https://docs.google.com/spreadsheets/d/${idFromPath}/export?format=csv${gid ? `&gid=${gid}` : ''}` };
  }
  if (h === 'drive.google.com' || h === 'drive.usercontent.google.com') {
    const id = idFromPath || u.searchParams.get('id');
    if (!id) return null;
    return { kind: 'Google Drive', id, url: `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t` };
  }
  return { kind: 'Link', id: u.href, url: u.href };
}

// What went wrong, in plain words, when the link gave back a web page instead of a file.
export function linkProblem(text) {
  const t = String(text || '').slice(0, 4000).toLowerCase();
  if (!/^\s*(<!doctype html|<html)/.test(t)) return null;
  if (t.includes('accounts.google.com') || t.includes('sign in') || t.includes('request access') || t.includes('you need access'))
    return 'Google asked for a sign-in, so the file isn’t public. In Drive, open Share → General access → “Anyone with the link”.';
  if (t.includes('virus') || t.includes('too large'))
    return 'Google showed its “can’t scan this file” page. Try a smaller file, or share it as a Google Sheet.';
  return 'The link opened a web page instead of a file. Use the file’s own share link from Drive.';
}

// Download the shared file's text. Android: native HTTP. Docker server: its /api/collection-link route.
// Plain web: browsers block Google Drive downloads, so it says so.
export async function fetchCollectionLink(link, { serverBase, serverOk, token, native, getText } = {}) {
  const d = linkToDownload(link);
  if (!d) throw new Error('That doesn’t look like a share link. Paste the link from Drive → Share → Copy link.');
  let text;
  if (native) text = await getText(d.url);
  else if (serverOk) {
    const r = await fetch(`${(serverBase || '').replace(/\/$/, '')}/api/collection-link?u=${encodeURIComponent(d.url)}`, { headers: token ? { 'x-studio-token': token } : {} });
    if (!r.ok) { let m = `${r.status}`; try { m = (await r.json()).error?.message || m; } catch { /* not json */ } throw new Error(m); }
    text = await r.text();
  } else {
    try { const r = await fetch(d.url); if (!r.ok) throw new Error(r.status); text = await r.text(); }
    catch { throw new Error('The web version can’t download from Google Drive (the browser blocks it). Use the Android app, or connect your Docker server in ⚙ Settings.'); }
  }
  const bad = linkProblem(text);
  if (bad) throw new Error(bad);
  return { text, kind: d.kind };
}
