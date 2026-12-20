// In-app console: errors, network calls and AI replies, kept on the device so a bug report
// can be copied and sent. API keys, tokens and image data are never stored here.

const MAX = 600;
const LS_KEY = 'console-v1';
let entries = [];
try { entries = JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch { entries = []; }
const listeners = new Set();
let seq = entries.length ? entries[entries.length - 1].id + 1 : 1;
let saveTimer = 0;
let unseenErrors = 0;

export function redact(s) {
  if (s == null) return s;
  return String(s)
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, 'AIza…[key]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, 'sk-…[key]')
    .replace(/\bsk-or-[A-Za-z0-9_-]{16,}/g, 'sk-or-…[key]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{12,}/gi, '$1…[token]')
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s"]+/gi, '$1…')
    .replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{40,}/gi, m => `[image ${Math.round(m.length * 0.75 / 1024)} KB]`)
    .replace(/"(data|b64_json|bytesBase64Encoded)"\s*:\s*"[A-Za-z0-9+/=]{200,}"/g, (m, k) => `"${k}":"[image data]"`);
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(entries.slice(-300))); } catch { /* storage full: keep in memory */ }
  }, 400);
}

// level: info | ai | net | warn | error
export function log(level, source, message, detail) {
  const e = { id: seq++, t: Date.now(), level, source: String(source || ''), msg: redact(message).slice(0, 500) };
  if (detail != null) {
    let d = typeof detail === 'string' ? detail : (() => { try { return JSON.stringify(detail, null, 1); } catch { return String(detail); } })();
    e.detail = redact(d).slice(0, 6000);
  }
  entries.push(e);
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
  if (level === 'error') unseenErrors++;
  persist();
  for (const f of listeners) try { f(e); } catch { /* ignore */ }
  return e;
}
export const getEntries = () => entries;
export function clearLog() { entries = []; unseenErrors = 0; persist(); for (const f of listeners) try { f(null); } catch { /* ignore */ } }
export function onLog(f) { listeners.add(f); return () => listeners.delete(f); }
export const errorCount = () => unseenErrors;
export function markSeen() { unseenErrors = 0; for (const f of listeners) try { f(undefined); } catch { /* ignore */ } }

// ---------- what an AI reply said, without the image bytes ----------
export function summarizeAI(json) {
  if (!json || typeof json !== 'object') return null;
  const out = {};
  if (json.error) out.error = json.error.message || json.error;
  if (json.candidates) {
    const c = json.candidates[0] || {};
    out.finishReason = c.finishReason;
    const parts = c.content?.parts || [];
    const text = parts.filter(p => p.text && !p.thought).map(p => p.text).join('\n');
    if (text) out.text = text.slice(0, 2500);
    const imgs = parts.filter(p => (p.inlineData || p.inline_data)?.data);
    if (imgs.length) out.images = imgs.map(p => { const d = p.inlineData || p.inline_data; return `${d.mimeType || d.mime_type} ${Math.round(d.data.length * 0.75 / 1024)} KB`; });
    if (c.safetyRatings?.some(r => r.blocked || r.probability === 'HIGH')) out.safety = c.safetyRatings;
  }
  if (json.promptFeedback?.blockReason) out.blocked = json.promptFeedback.blockReason;
  if (json.usageMetadata) out.tokens = { in: json.usageMetadata.promptTokenCount, out: json.usageMetadata.candidatesTokenCount, thinking: json.usageMetadata.thoughtsTokenCount };
  if (json.choices) {
    const m = json.choices[0]?.message || {};
    out.finishReason = json.choices[0]?.finish_reason;
    if (typeof m.content === 'string') out.text = m.content.slice(0, 2500);
    if (m.images?.length) out.images = m.images.map(() => 'image');
  }
  if (json.data && Array.isArray(json.data) && json.data[0]?.b64_json) out.images = json.data.map(d => `png ${Math.round((d.b64_json || '').length * 0.75 / 1024)} KB`);
  if (json.usage) out.tokens = json.usage;
  if (json.name && json.metadata?.state) out.batch = `${json.name} → ${json.metadata.state}`;
  return Object.keys(out).length ? out : null;
}

export const AI_TIMEOUT_MS = +(localStorage.getItem('ai-timeout-ms') || 150000);
const AI_HOST = /generativelanguage\.googleapis\.com|api\.openai\.com|openrouter\.ai|\/api\/(gemini|openai|openrouter)/;
const QUIET = /\/api\/health|svgs\.scryfall\.io|fonts\.(googleapis|gstatic)\.com|\/_blob\/|\.woff2?$|\.png$|\.jpg$|\.svg$/;
export function shortUrl(u) {
  try { const x = new URL(u, location.href); return redact(`${x.host === location.host ? '' : x.host}${x.pathname}`); } catch { return redact(String(u)).slice(0, 120); }
}

// Record one network call. Used by the fetch wrapper and by the Android native HTTP helper.
export async function logCall({ method = 'GET', url, status, ms, json, text, error }) {
  if (QUIET.test(url) && !error && status < 400) return;
  const ai = AI_HOST.test(url);
  const where = shortUrl(url);
  if (error) return log('error', ai ? 'AI' : 'network', `${method} ${where} failed after ${(ms / 1000).toFixed(1)} s: ${error}`);
  const sum = ai ? summarizeAI(json) : null;
  const bad = status >= 400;
  const msg = `${method} ${where} → ${status} in ${(ms / 1000).toFixed(1)} s` +
    (sum?.images ? ` · image ${sum.images.join(', ')}` : '') + (sum?.finishReason && sum.finishReason !== 'STOP' ? ` · ${sum.finishReason}` : '') + (sum?.blocked ? ` · blocked: ${sum.blocked}` : '') +
    (bad ? ` · ${(sum?.error || json?.error?.message || json?.message || text || '').toString().slice(0, 200)}` : '');
  log(bad ? 'error' : ai ? 'ai' : 'net', ai ? 'AI' : 'network', msg, sum || (bad ? (json || text) : undefined));
}

// Wrap window.fetch once so every call shows up in the console.
export function installFetchLogging() {
  if (window.__fetchLogged) return;
  window.__fetchLogged = true;
  const orig = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    const method = (init.method || input?.method || 'GET').toUpperCase();
    if (url.startsWith('data:') || url.startsWith('blob:')) return orig(input, init);
    const t0 = performance.now();
    // AI calls get a time limit, so one request Google never answers can't hold up the queue.
    let timer = 0;
    if (AI_HOST.test(url) && !init.signal && !(typeof input !== 'string' && input?.signal)) {
      const ac = new AbortController(); init = { ...init, signal: ac.signal };
      timer = setTimeout(() => ac.abort(), AI_TIMEOUT_MS);
    }
    try {
      const res = await orig(input, init);
      clearTimeout(timer);
      const ms = performance.now() - t0;
      if (!QUIET.test(url) || !res.ok) {
        const ai = AI_HOST.test(url);
        const ct = res.headers.get('content-type') || '';
        if ((ai || !res.ok) && ct.includes('json')) res.clone().json().then(json => logCall({ method, url, status: res.status, ms, json })).catch(() => logCall({ method, url, status: res.status, ms }));
        else if (!res.ok) res.clone().text().then(text => logCall({ method, url, status: res.status, ms, text: text.slice(0, 300) })).catch(() => logCall({ method, url, status: res.status, ms }));
        else logCall({ method, url, status: res.status, ms });
      }
      return res;
    } catch (e) {
      clearTimeout(timer);
      const timedOut = e.name === 'AbortError';
      logCall({ method, url, ms: performance.now() - t0, error: timedOut ? `no answer after ${AI_TIMEOUT_MS / 1000} s (timed out)` : e.message });
      if (timedOut) { const err = new Error(`No answer after ${AI_TIMEOUT_MS / 1000} seconds (timed out)`); err.timeout = true; throw err; }
      throw e;
    }
  };
}

export function installErrorLogging() {
  if (window.__errLogged) return;
  window.__errLogged = true;
  window.addEventListener('error', e => log('error', 'app', e.message || 'Script error', e.error?.stack || `${e.filename || ''}:${e.lineno || ''}`));
  window.addEventListener('unhandledrejection', e => log('error', 'app', `Unhandled: ${e.reason?.message || e.reason}`, e.reason?.stack));
  for (const lvl of ['error', 'warn']) {
    const orig = console[lvl].bind(console);
    console[lvl] = (...a) => {
      orig(...a);
      const text = a.map(x => x instanceof Error ? `${x.message}\n${x.stack}` : typeof x === 'object' ? (() => { try { return JSON.stringify(x); } catch { return String(x); } })() : String(x)).join(' ');
      if (/Failed to load resource/.test(text)) return;   // already logged by the fetch wrapper
      log(lvl === 'error' ? 'error' : 'warn', 'app', text.split('\n')[0], text.includes('\n') ? text : undefined);
    };
  }
}

// The text a user copies into a bug report.
export function report(context = {}) {
  const head = [
    '=== Azorize bug report ===',
    `Time: ${new Date().toString()}`,
    ...Object.entries(context).map(([k, v]) => `${k}: ${redact(typeof v === 'string' ? v : JSON.stringify(v))}`),
    `Browser: ${navigator.userAgent}`,
    '',
    '--- Log (oldest first) ---',
  ];
  const fmt = e => `[${new Date(e.t).toLocaleTimeString()}] ${e.level.toUpperCase()} ${e.source}: ${e.msg}${e.detail ? '\n    ' + e.detail.replace(/\n/g, '\n    ') : ''}`;
  return head.concat(entries.slice(-250).map(fmt)).join('\n');
}
