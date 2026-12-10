// Parses Moxfield / Archidekt / MTGO style decklist text.
// Accepts lines like:
//   1 Sol Ring
//   1x Sol Ring (C21) 263
//   1 Atraxa, Praetors' Voice (2X2) 190 *F*
//   SIDEBOARD:   /  // Commander  /  Commander (1)
const SECTION_RE = /^(?:\/\/\s*)?(commander|companion|deck|main(?:board)?|sideboard|maybeboard|considering|tokens?)\b[^:]*:?\s*(?:\(\d+\))?\s*$/i;
const LINE_RE = /^(\d+)\s*x?\s+(.+?)(?:\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([A-Za-z0-9★†\-]+))?)?((?:\s+\*[A-Za-z]+\*)*)\s*$/;

export function parseDecklist(text, { includeSideboard = false } = {}) {
  const entries = [];
  const errors = [];
  let section = 'main';
  const lines = String(text || '').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const sec = line.match(SECTION_RE);
    if (sec) {
      const s = sec[1].toLowerCase();
      section = s.startsWith('side') || s === 'maybeboard' || s === 'considering' ? 'side'
        : s.startsWith('token') ? 'tokens'
        : s === 'commander' || s === 'companion' ? 'commander' : 'main';
      return;
    }
    if (line.startsWith('//')) return;
    const m = line.match(LINE_RE);
    if (!m) { errors.push({ line: i + 1, text: line }); return; }
    if (section === 'side' && !includeSideboard) return;
    const [, qty, name, set, num, flags] = m;
    entries.push({
      qty: parseInt(qty, 10),
      name: name.replace(/\s+\/\/?\s+/g, ' // ').trim(),
      set: set ? set.toLowerCase() : null,
      collector: num || null,
      foil: /\*F\*/i.test(flags || ''),
      section,
    });
  });
  // merge duplicate names (keep first printing info)
  const merged = new Map();
  for (const e of entries) {
    const key = e.name.toLowerCase();
    if (merged.has(key)) merged.get(key).qty += e.qty;
    else merged.set(key, { ...e });
  }
  return { entries: [...merged.values()], errors };
}

export function countCards(entries) {
  return entries.reduce((n, e) => n + e.qty, 0);
}

// ---------- CSV decklists / collection exports ----------
// Handles Moxfield, ManaBox, Archidekt, Deckbox, TCGplayer, Dragon Shield and similar
// exports: finds the quantity, name, set code and collector-number columns.
function parseCsvRows(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].map(d => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell); if (row.some(c => c.trim())) rows.push(row);
  return rows.map(r => r.map(c => c.trim()));
}

export function looksLikeCsv(text, name = '') {
  if (/\.csv$/i.test(name)) return true;
  const first = (text.split(/\r?\n/, 1)[0] || '').toLowerCase();
  return /(^|[,;\t"])\s*(name|card name)\s*("|[,;\t]|$)/.test(first) && /[,;\t]/.test(first);
}

export function csvToDecklist(text) {
  const rows = parseCsvRows(String(text || '').replace(/^﻿/, ''));
  if (!rows.length) return { text: '', count: 0, format: 'empty' };
  const head = rows[0].map(h => h.toLowerCase().replace(/[^a-z# ]/g, '').trim());
  const find = (...res) => { for (const re of res) { const i = head.findIndex(h => re.test(h)); if (i >= 0) return i; } return -1; };
  let qi = find(/^(count|qty|quantity|amount)$/, /^number of copies$/, /quantity/);
  let ni = find(/^name$/, /^card name$/, /^card$/, /^simple name$/);
  const si = find(/^set code$/, /^edition code$/, /^setcode$/, /^set$/, /^edition$/);
  const ci = find(/^collector number$/, /^card number$/, /^collector #$/, /^collector$/, /^number$/);
  let body = rows.slice(1);
  if (ni < 0) {
    // no header: "2,Sol Ring" or "Sol Ring,2"
    body = rows;
    if (rows.every(r => r.length >= 2 && /^\d+$/.test(r[0]))) { qi = 0; ni = 1; }
    else if (rows.every(r => r.length >= 2 && /^\d+$/.test(r[r.length - 1]))) { ni = 0; qi = rows[0].length - 1; }
    else return { text: rows.map(r => r.join(' ')).join('\n'), count: rows.length, format: 'text' };
  }
  const lines = [];
  for (const r of body) {
    const name = (r[ni] || '').trim();
    if (!name) continue;
    const qty = Math.max(1, parseInt(qi >= 0 ? r[qi] : '1', 10) || 1);
    const set = si >= 0 ? (r[si] || '').trim() : '';
    const num = ci >= 0 ? (r[ci] || '').trim() : '';
    const printing = /^[a-z0-9]{2,6}$/i.test(set) && /^[a-z0-9★†-]{1,8}$/i.test(num) ? ` (${set.toUpperCase()}) ${num}` : '';
    lines.push(`${qty} ${name}${printing}`);
  }
  return { text: lines.join('\n'), count: lines.length, format: 'csv' };
}
