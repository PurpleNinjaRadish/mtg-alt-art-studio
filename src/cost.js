// Keeps image AI spending in check: per-model prices, estimates before a run,
// a running monthly total from the usage Google reports, and a monthly cap.
// Prices: Gemini API pricing page (Dec 2026), USD. batch: null = no batch price listed.
export const PRICES = {
  'gemini-nano-banana-2.1':      { input: 1.50, image1k: 0.0336, image2k: 0.0504, image4k: 0.113, text: 7.50, batch: 0.5 },
  'gemini-3.1-flash-lite-image': { input: 0.25, image1k: 0.0336, image2k: null,   image4k: null,  text: 1.50, batch: 0.5 },
  'gemini-3.1-flash-image':      { input: 0.50, image1k: 0.067,  image2k: 0.101,  image4k: 0.151, text: 3.00, batch: null },
  'gemini-3-pro-image':          { input: 2.00, image1k: 0.134,  image2k: 0.134,  image4k: 0.24,  text: 12.0, batch: null },
};
const IMAGE_IN_TOKENS = 1120, PROMPT_TOKENS = 450, THINK_TOKENS = { minimal: 250, default: 1500 };

const KEY = 'ai-spend-v1';
const monthKey = () => new Date().toISOString().slice(0, 7);
function load() {
  let s; try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { s = null; }
  if (!s || s.month !== monthKey()) s = { month: monthKey(), total: 0, images: 0, batchImages: 0, log: [] };
  return s;
}
function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } }

export const priceFor = model => PRICES[model] || null;
export const canBatch = model => !!priceFor(model)?.batch;

// Estimated cost of n images. inputs = images sent with each request (style ref, card).
export function estimate(model, n, { inputs = 1, size = '1K', thinking = 'minimal', batch = false } = {}) {
  const p = priceFor(model);
  if (!p) return null;
  const img = (size === '4K' ? p.image4k : size === '2K' ? p.image2k : p.image1k) ?? p.image1k;
  const per = img + (inputs * IMAGE_IN_TOKENS + PROMPT_TOKENS) * p.input / 1e6 + (THINK_TOKENS[thinking] || 250) * p.text / 1e6;
  return n * per * (batch && p.batch ? p.batch : 1);
}

// Cost of one finished request from Google's usageMetadata.
export function costFromUsage(model, usage, { batch = false, images = 1, size = '1K' } = {}) {
  const p = priceFor(model);
  if (!p) return 0;
  const img = (size === '4K' ? p.image4k : size === '2K' ? p.image2k : p.image1k) ?? p.image1k;
  const u = usage || {};
  const details = u.candidatesTokensDetails || [];
  const imageTok = details.filter(d => /IMAGE/i.test(d.modality)).reduce((a, d) => a + (d.tokenCount || 0), 0);
  const textOut = Math.max(0, (u.candidatesTokenCount || 0) - imageTok) + (u.thoughtsTokenCount || 0);
  const c = images * img + (u.promptTokenCount || 0) * p.input / 1e6 + textOut * p.text / 1e6;
  return c * (batch && p.batch ? p.batch : 1);
}

export function record(model, cost, { images = 1, batch = false, what = '' } = {}) {
  const s = load();
  s.total += cost; s.images += images; if (batch) s.batchImages += images;
  s.log.unshift({ at: Date.now(), model, cost: +cost.toFixed(4), images, batch, what });
  s.log = s.log.slice(0, 60);
  save(s);
  window.dispatchEvent(new CustomEvent('ai-spend'));
}
export function spent() { return load(); }
export function resetMonth() { save({ month: monthKey(), total: 0, images: 0, batchImages: 0, log: [] }); window.dispatchEvent(new CustomEvent('ai-spend')); }
export const money = v => (v == null ? '—' : v < 0.1 ? `$${v.toFixed(3)}` : `$${v.toFixed(2)}`);
