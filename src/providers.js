// Image providers: Gemini (Nano Banana), OpenRouter (sign-in; Nano Banana, GPT Image,
// FLUX, Seedream…), and OpenAI (GPT Image). Each can run direct from the device
// with the user's own key, or through the Docker server's proxy.
import { generateArt as generateGemini, MODELS as GEMINI_MODELS } from './gemini.js';
import { isNative } from './files.js';

export const PROVIDERS = [
  { id: 'gemini', label: 'Google Gemini · Nano Banana' },
  { id: 'openrouter', label: 'OpenRouter · sign in (Nano Banana, GPT Image, FLUX…)' },
  { id: 'openai', label: 'OpenAI · GPT Image' },
];
export { GEMINI_MODELS };
export const OPENAI_MODELS = ['gpt-image-2', 'gpt-image-1.5', 'gpt-image-1-mini', 'gpt-image-1'];
export const OPENROUTER_DEFAULTS = ['google/gemini-2.5-flash-image', 'openai/gpt-image-2', 'black-forest-labs/flux.2-pro', 'bytedance-seed/seedream-4.5'];

const OR = 'https://openrouter.ai';
const OAI = 'https://api.openai.com/v1';
const trimBase = b => (b || '').replace(/\/$/, '');

// ---------- helpers ----------
function dataUrlParts(u) {
  const m = /^data:([^;]+);base64,(.*)$/.exec(u || '');
  return m ? { mime: m[1], data: m[2] } : null;
}
function dataUrlToBlob(u) {
  const p = dataUrlParts(u);
  const bin = atob(p.data); const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: p.mime });
}
async function readJson(res) {
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.error?.message || j?.error || j?.message || `HTTP ${res.status}`);
  return j;
}
const authHeaders = (ctx, key) => ctx.useServer
  ? (ctx.token ? { 'X-Studio-Token': ctx.token } : {})
  : { Authorization: `Bearer ${key}` };

// ---------- OpenRouter ----------
async function openrouterImage({ prompt, refImage, model }, ctx) {
  const base = ctx.useServer ? `${trimBase(ctx.serverBase)}/api/openrouter` : `${OR}/api/v1`;
  const headers = { 'Content-Type': 'application/json', ...authHeaders(ctx, ctx.openrouterKey), 'X-Title': 'MTG Alt-Art Deck Studio' };
  const body = { model, prompt, aspect_ratio: '3:4', n: 1 };
  if (refImage) body.input_references = [{ type: 'image_url', image_url: { url: refImage } }];
  let res = await fetch(`${base}/images`, { method: 'POST', headers, body: JSON.stringify(body) });
  if (res.status !== 404 && res.status !== 405) {
    const j = await readJson(res);
    const d = j.data?.[0];
    if (d?.b64_json) return `data:${d.media_type || 'image/png'};base64,${d.b64_json}`;
    if (d?.url) return d.url;
    throw new Error('OpenRouter returned no image');
  }
  // Older route: chat completions with image output
  const content = [{ type: 'text', text: prompt }];
  if (refImage) content.push({ type: 'image_url', image_url: { url: refImage } });
  res = await fetch(`${base}/chat/completions`, {
    method: 'POST', headers,
    body: JSON.stringify({ model, messages: [{ role: 'user', content }], modalities: ['image', 'text'], image_config: { aspect_ratio: '3:4' } }),
  });
  const j = await readJson(res);
  const url = j.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  if (!url) throw new Error('OpenRouter returned no image' + (j.choices?.[0]?.message?.content ? `: ${String(j.choices[0].message.content).slice(0, 160)}` : ''));
  return url;
}

export async function listOpenRouterModels(ctx) {
  const base = ctx.useServer ? `${trimBase(ctx.serverBase)}/api/openrouter` : `${OR}/api/v1`;
  const headers = authHeaders(ctx, ctx.openrouterKey);
  for (const path of ['/images/models', '/models?output_modalities=image']) {
    try {
      const r = await fetch(base + path, { headers });
      if (!r.ok) continue;
      const j = await r.json();
      const ids = (j.data || []).map(m => m.id).filter(Boolean);
      if (ids.length) return ids.sort();
    } catch { /* try next */ }
  }
  return OPENROUTER_DEFAULTS;
}

// PKCE sign-in. Web: redirect back to this page. App: OpenRouter shows a code to paste.
function b64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function startOpenRouterLogin() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  let challenge = verifier, method = 'plain';
  if (crypto.subtle) {
    challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    method = 'S256';
  }
  localStorage.setItem('or-pkce', JSON.stringify({ verifier, method, at: Date.now() }));
  const params = new URLSearchParams({ code_challenge: challenge, code_challenge_method: method, key_label: 'MTG Alt-Art Deck Studio' });
  if (isNative()) {
    const { Browser } = await import('@capacitor/browser');
    await Browser.open({ url: `${OR}/auth?${params}` });
    return 'paste';
  }
  params.set('callback_url', location.origin + location.pathname);
  location.href = `${OR}/auth?${params}`;
  return 'redirect';
}
export async function finishOpenRouterLogin(code) {
  const saved = JSON.parse(localStorage.getItem('or-pkce') || 'null');
  if (!saved) throw new Error('Sign-in expired — tap “Sign in with OpenRouter” again.');
  const res = await fetch(`${OR}/api/v1/auth/keys`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim(), code_verifier: saved.verifier, code_challenge_method: saved.method }),
  });
  const j = await readJson(res);
  localStorage.removeItem('or-pkce');
  if (!j.key) throw new Error('OpenRouter did not return a key');
  return j.key;
}

// ---------- OpenAI ----------
async function openaiImage({ prompt, refImage, model }, ctx) {
  const base = ctx.useServer ? `${trimBase(ctx.serverBase)}/api/openai` : OAI;
  const headers = authHeaders(ctx, ctx.openaiKey);
  let res;
  if (refImage) {
    const fd = new FormData();
    fd.append('model', model);
    fd.append('prompt', prompt);
    fd.append('size', '1024x1536');
    fd.append('n', '1');
    fd.append('image[]', dataUrlToBlob(refImage), 'style.jpg');
    res = await fetch(`${base}/images/edits`, { method: 'POST', headers, body: fd });
  } else {
    res = await fetch(`${base}/images/generations`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, size: '1024x1536', n: 1 }),
    });
  }
  const j = await readJson(res);
  const d = j.data?.[0];
  if (d?.b64_json) return `data:image/png;base64,${d.b64_json}`;
  if (d?.url) return d.url;
  throw new Error('OpenAI returned no image');
}

// ---------- dispatcher ----------
// ctx: { provider, model, useServer, serverBase, token, geminiKey, openaiKey, openrouterKey }
export async function generateImage({ prompt, refImage }, ctx) {
  if (ctx.provider === 'openrouter') return openrouterImage({ prompt, refImage, model: ctx.model }, ctx);
  if (ctx.provider === 'openai') return openaiImage({ prompt, refImage, model: ctx.model }, ctx);
  return generateGemini({ prompt, refImage, model: ctx.model, apiKey: ctx.geminiKey, serverBase: ctx.serverBase, useServer: ctx.useServer, token: ctx.token });
}

// Remote image URLs (some OpenRouter models) → data URL so they can be stored and drawn.
export async function toDataUrl(src) {
  if (src.startsWith('data:')) return src;
  const blob = await (await fetch(src)).blob();
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
}
