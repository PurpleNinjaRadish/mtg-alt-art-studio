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
