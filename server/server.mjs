// MTG Alt-Art Deck Studio server: serves the built web app and proxies
// Nano Banana (Gemini image) requests so the API key stays on the server.
// No dependencies — plain Node 20+.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../dist', import.meta.url)));
const PORT = +process.env.PORT || 8080;
const KEY = process.env.GEMINI_API_KEY || '';
const OPENAI_KEY = process.env.OPENAI_API_KEY || '';
const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || '';
const TOKEN = process.env.STUDIO_TOKEN || '';            // optional access code
const MPC_SERVER = (process.env.MPC_SERVER || '').replace(/\/+$/, ''); // an MPC Autofill backend, e.g. your own
// hosts the image fetcher may read from (card images for the web version, which can't fetch them itself)
const LINK_HOSTS = /^(drive\.google\.com|drive\.usercontent\.google\.com|docs\.google\.com|[a-z0-9-]+\.googleusercontent\.com)$/;
const IMG_HOSTS = /^(cards\.scryfall\.io|svgs\.scryfall\.io|drive\.google\.com|[a-z0-9-]+\.googleusercontent\.com)$/;
const MAX_BODY = 25 * 1024 * 1024;
const RATE = +process.env.RATE_PER_MIN || 30;            // image requests per minute per IP
const VERSION = '1.6.0';
const MODEL_OK = /^gemini-[a-z0-9.\-]+$/;   // image models for art, text models for the AI chat and judge

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ico': 'image/x-icon',
};

const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60_000);
  arr.push(now); hits.set(ip, arr);
  return arr.length > RATE;
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Studio-Token, X-Title');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw Object.assign(new Error('Request too large'), { code: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}

function gate(req, res) {
  if (TOKEN && req.headers['x-studio-token'] !== TOKEN) { json(res, 401, { error: { message: 'Wrong or missing server access code.' } }); return false; }
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  if (req.method === 'POST' && limited(ip)) { json(res, 429, { error: { message: 'Too many art requests — slow down a little.' } }); return false; }
  return true;
}

// Pass a request through to OpenAI / OpenRouter with the server's key.
async function forward(req, res, url, key, name, { googleKey = false } = {}) {
  if (!key) return json(res, 503, { error: { message: `${name} key is not set on the server.` } });
  if (!gate(req, res)) return;
  let body;
  try { body = req.method === 'POST' ? await readBody(req) : undefined; }
  catch (e) { return json(res, e.code || 400, { error: { message: e.message } }); }
  const headers = googleKey ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` };
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  if (name === 'OpenRouter') { headers['X-Title'] = 'MTG Alt-Art Deck Studio'; }
  try {
    const r = await fetch(url, { method: req.method, headers, body });
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json' });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    json(res, 502, { error: { message: `Could not reach ${name}: ` + e.message } });
  }
}

async function proxyGemini(req, res, model) {
  if (!KEY) return json(res, 503, { error: { message: 'GEMINI_API_KEY is not set on the server.' } });
  if (TOKEN && req.headers['x-studio-token'] !== TOKEN) return json(res, 401, { error: { message: 'Wrong or missing server access code.' } });
  if (!MODEL_OK.test(model)) return json(res, 400, { error: { message: `Model not allowed: ${model}` } });
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  if (limited(ip)) return json(res, 429, { error: { message: 'Too many art requests — slow down a little.' } });
  let body;
  try { body = await readBody(req); JSON.parse(body); }
  catch (e) { return json(res, e.code || 400, { error: { message: e.message } }); }
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY }, body,
    });
    res.writeHead(r.status, { 'Content-Type': 'application/json' });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    json(res, 502, { error: { message: 'Could not reach Gemini: ' + e.message } });
  }
}

let ckCache = null;
const ckNorm = n => String(n || '').split(' // ')[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
async function ckMap() {
  if (ckCache && Date.now() - ckCache.at < 12 * 3600e3) return ckCache.map;
  const r = await fetch('https://api.cardkingdom.com/api/v2/pricelist', { headers: { 'User-Agent': 'mtg-alt-art-studio' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json(), base = (j.meta?.base_url || 'https://www.cardkingdom.com/').replace(/\/?$/, '/'), map = {};
  for (const x of j.data || []) {
    if (String(x.is_foil) === 'true' || !(x.qty_retail > 0)) continue;
    const p = parseFloat(x.price_retail); if (!(p > 0)) continue;
    const k = ckNorm(x.name);
    if (!map[k] || p < map[k].usd) map[k] = { usd: p, url: base + String(x.url || '').replace(/^\//, ''), edition: x.edition };
  }
  ckCache = { at: Date.now(), map };
  return map;
}

async function serveStatic(req, res, pathname) {
  let p = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(ROOT, p);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  try { if ((await stat(file)).isDirectory()) file = join(file, 'index.html'); }
  catch { file = join(ROOT, 'index.html'); }
  try {
    const data = await readFile(file);
    const type = MIME[extname(file)] || 'application/octet-stream';
    const cache = file.includes(`${'/'}assets${'/'}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache });
    res.end(data);
  } catch { res.writeHead(404); res.end('Not found'); }
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname.startsWith('/api/')) {
    cors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (pathname === '/api/health') return json(res, 200, { app: 'mtg-alt-art-studio', version: VERSION, gemini: !!KEY, providers: { gemini: !!KEY, openai: !!OPENAI_KEY, openrouter: !!OPENROUTER_KEY }, mpc: !!MPC_SERVER, ck: true, link: true, spellbook: true, tokenRequired: !!TOKEN });
    // MPC Autofill search, passed to the backend set in MPC_SERVER
    const mp = pathname.match(/^\/api\/mpc\/(editorSearch|cards|sources)$/);
    if (mp) {
      if (!MPC_SERVER) return json(res, 503, { error: { message: 'MPC_SERVER is not set on the server.' } });
      if (TOKEN && req.headers['x-studio-token'] !== TOKEN) return json(res, 401, { error: { message: 'Wrong or missing server access code.' } });
      try {
        const body = req.method === 'POST' ? await readBody(req) : undefined;
        const r = await fetch(`${MPC_SERVER}/2/${mp[1]}/`, { method: req.method, headers: body ? { 'Content-Type': 'application/json' } : {}, body });
        res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json' });
        return res.end(Buffer.from(await r.arrayBuffer()));
      } catch (e) { return json(res, 502, { error: { message: 'Could not reach the MPC Autofill server: ' + e.message } }); }
    }
    // Card Kingdom prices: their public price list, cached for 12 hours
    if (pathname === '/api/ck-prices' && req.method === 'POST') {
      if (TOKEN && req.headers['x-studio-token'] !== TOKEN) return json(res, 401, { error: { message: 'Wrong or missing server access code.' } });
      try {
        const { names = [] } = JSON.parse(await readBody(req) || '{}');
        const map = await ckMap();
        return json(res, 200, { prices: Object.fromEntries(names.slice(0, 500).map(n => [n, map[n]]).filter(([, v]) => v)) });
      } catch (e) { return json(res, 502, { error: { message: 'Could not get Card Kingdom prices: ' + e.message } }); }
    }
    // Commander Spellbook combo search (find-my-combos), passed through as-is
    if (pathname === '/api/spellbook/find-my-combos' && req.method === 'POST') {
      if (TOKEN && req.headers['x-studio-token'] !== TOKEN) return json(res, 401, { error: { message: 'Wrong or missing server access code.' } });
      try {
        const body = await readBody(req);
        if (body.length > 400000) return json(res, 413, { error: { message: 'Deck too large' } });
        const r = await fetch('https://backend.commanderspellbook.com/find-my-combos', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': `Azorize/${VERSION}` }, body });
        const txt = await r.text();
        res.writeHead(r.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(txt);
      } catch (e) { return json(res, 502, { error: { message: 'Commander Spellbook unreachable: ' + e.message } }); }
    }
    // Your collection CSV from a public Google Drive / Google Sheets link (text only, 20 MB max)
    if (pathname === '/api/collection-link' && req.method === 'GET') {
      if (TOKEN && req.headers['x-studio-token'] !== TOKEN) return json(res, 401, { error: { message: 'Wrong or missing server access code.' } });
      let u;
      try { u = new URL(new URL(req.url, 'http://x').searchParams.get('u') || ''); } catch { return json(res, 400, { error: { message: 'Bad link' } }); }
      if (u.protocol !== 'https:' || !LINK_HOSTS.test(u.hostname)) return json(res, 403, { error: { message: 'Only Google Drive and Google Sheets links are allowed.' } });
      try {
        const r = await fetch(u, { redirect: 'follow' });
        if (!LINK_HOSTS.test(new URL(r.url).hostname)) return json(res, 403, { error: { message: 'Google sent us to a sign-in page. Share the file with “Anyone with the link”.' } });
        if (!r.ok) return json(res, r.status, { error: { message: `Google answered ${r.status}. Check the file is shared with “Anyone with the link”.` } });
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 20 * 1024 * 1024) return json(res, 413, { error: { message: 'File too large (20 MB max)' } });
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(buf);
      } catch (e) { return json(res, 502, { error: { message: 'Could not download the file: ' + e.message } }); }
    }
    // card / symbol images from a short list of hosts
    if (pathname === '/api/img' && req.method === 'GET') {
      let u;
      try { u = new URL(new URL(req.url, 'http://x').searchParams.get('u') || ''); } catch { return json(res, 400, { error: { message: 'Bad image address' } }); }
      if (u.protocol !== 'https:' || !IMG_HOSTS.test(u.hostname)) return json(res, 403, { error: { message: 'That image host is not allowed.' } });
      try {
        const r = await fetch(u, { redirect: 'follow' });
        const fin = new URL(r.url);
        if (!IMG_HOSTS.test(fin.hostname)) return json(res, 403, { error: { message: 'Redirected to a host that is not allowed.' } });
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 40 * 1024 * 1024) return json(res, 413, { error: { message: 'Image too large' } });
        res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'public, max-age=86400' });
        return res.end(buf);
      } catch (e) { return json(res, 502, { error: { message: 'Could not fetch the image: ' + e.message } }); }
    }
    // Batch API passthrough (create / check / cancel batch jobs) with the server's Gemini key
    const gb = pathname.match(/^\/api\/gemini-v1beta\/((?:models\/[^/]+:batchGenerateContent)|(?:batches\/[A-Za-z0-9_-]+(?::cancel)?))$/);
    if (gb && (req.method === 'POST' || req.method === 'GET')) {
      const model = gb[1].startsWith('models/') ? decodeURIComponent(gb[1].slice(7).split(':')[0]) : null;
      if (model && !MODEL_OK.test(model)) return json(res, 400, { error: { message: `Model not allowed: ${model}` } });
      return forward(req, res, `https://generativelanguage.googleapis.com/v1beta/${gb[1]}`, KEY, 'Gemini', { googleKey: true });
    }
    const oa = pathname.match(/^\/api\/openai\/(images\/(?:generations|edits)|chat\/completions)$/);
    if (oa && req.method === 'POST') return forward(req, res, `https://api.openai.com/v1/${oa[1]}`, OPENAI_KEY, 'OpenAI');
    const or = pathname.match(/^\/api\/openrouter\/(images|images\/models|models|chat\/completions)$/);
    if (or && (req.method === 'POST' || req.method === 'GET')) {
      const qs = new URL(req.url, 'http://x').search;
      return forward(req, res, `https://openrouter.ai/api/v1/${or[1]}${qs}`, OPENROUTER_KEY, 'OpenRouter');
    }
    const m = pathname.match(/^\/api\/gemini\/([^/]+)$/);
    if (m && req.method === 'POST') return proxyGemini(req, res, decodeURIComponent(m[1]));
    return json(res, 404, { error: { message: 'Unknown API route' } });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  return serveStatic(req, res, pathname);
});

server.listen(PORT, () => console.log(`Azorize on :${PORT}${MPC_SERVER ? ' · MPC Autofill ✓' : ''} · keys: Gemini ${KEY ? '✓' : '–'} OpenAI ${OPENAI_KEY ? '✓' : '–'} OpenRouter ${OPENROUTER_KEY ? '✓' : '–'}${TOKEN ? ' · access code on' : ''}`));
