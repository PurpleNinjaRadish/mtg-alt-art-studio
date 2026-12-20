// Nano Banana (Gemini image models) art generation.
// Two routes: straight to Google with the user's own key, or through the Docker
// server's /api/gemini proxy so the key never leaves the server.
export const MODELS = [
  { id: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1 (recommended)' },
  { id: 'gemini-3.1-flash-image', label: 'Nano Banana 2' },
  { id: 'gemini-3.1-flash-lite-image', label: 'Nano Banana 2 Lite (cheapest)' },
  { id: 'gemini-3-pro-image', label: 'Nano Banana Pro (best quality)' },
];
const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta/models/';
import { costFromUsage, record } from './cost.js';

// Cost settings (set from the app): 1K images are plenty — the app upscales for print —
// and minimal thinking avoids paying for long hidden reasoning on every image.
export const geminiOptions = { imageSize: '1K', thinking: 'minimal' };

export function generationConfigs() {
  const think = geminiOptions.thinking === 'minimal' ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {};
  const img = { aspectRatio: '3:4', ...(geminiOptions.imageSize ? { imageSize: geminiOptions.imageSize } : {}) };
  return [
    { responseModalities: ['TEXT', 'IMAGE'], imageConfig: img, ...think },
    { responseModalities: ['TEXT', 'IMAGE'], imageConfig: img },
    { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '3:4' } },
    { responseModalities: ['TEXT', 'IMAGE'], responseFormat: { image: { aspectRatio: '3:4' } } },
    { responseModalities: ['TEXT', 'IMAGE'] },
  ];
}
export const configRejected = (status, msg) => status === 400 && /imageConfig|imageSize|image_size|responseFormat|thinking|Unknown name|Invalid JSON payload|not supported/i.test(msg);

export async function detectServer(base = '') {
  try {
    const r = await fetch(base.replace(/\/$/, '') + '/api/health', { cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.app === 'mtg-alt-art-studio' ? j : null;
  } catch { return null; }
}

export { extractImage };
export function buildPrompt(face, card, stylePrompt, extra, hasRef) {
  const lines = [
    'Create a single vertical fantasy illustration for a trading-card game card, portrait orientation, 3:4.',
    `Subject: the card "${face.name}" — ${face.type_line}.`,
    face.oracle_text ? `What the card does (use only as inspiration for the scene, do not write it): ${face.oracle_text.replace(/\n/g, ' ')}` : '',
    face.flavor_text ? `Mood: ${face.flavor_text.replace(/\n/g, ' ')}` : '',
    hasRef ? 'Match the art style, palette, brushwork and lighting of the attached style reference image exactly, but paint a new scene for this subject.' : '',
    stylePrompt ? `Style notes: ${stylePrompt}` : '',
    extra ? `Extra direction for this card: ${extra}` : '',
    'Keep the main subject in the middle 60% of the frame; the top 12% and bottom 40% will be partly covered by text panels.',
    'Absolutely no text, letters, numbers, logos, watermarks, card frames or borders anywhere in the image. Full-bleed edge to edge.',
  ];
  return lines.filter(Boolean).join('\n');
}

// Change only what's asked in an existing illustration (not a reroll).
export function editPrompt(instruction) {
  return `Edit the attached illustration. Change only this: ${String(instruction).trim()}\n` +
    'Keep everything else exactly as it is: the composition, subject, pose, framing, colours, lighting and painting style. ' +
    'Do not add any text, lettering, card frame or border. Return the whole edited illustration in the same vertical 3:4 format.';
}

function extractImage(json) {
  const parts = json?.candidates?.[0]?.content?.parts || [];
  for (const p of parts) {
    const d = p.inlineData || p.inline_data;
    if (d?.data && !p.thought) return `data:${d.mimeType || d.mime_type || 'image/png'};base64,${d.data}`;
  }
  const reason = json?.candidates?.[0]?.finishReason || json?.promptFeedback?.blockReason;
  const text = parts.map(p => p.text).filter(Boolean).join(' ');
  throw new Error(`No image returned${reason ? ` (${reason})` : ''}${text ? `: ${text.slice(0, 200)}` : ''}`);
}

async function post(url, headers, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

// refImage: data URL or null
export async function generateArt({ prompt, refImage, refImages, model, apiKey, serverBase, useServer, token, what = '' }) {
  const parts = [];
  for (const ref of refImages || (refImage ? [refImage] : [])) {
    const [, mime, data] = ref.match(/^data:([^;]+);base64,(.*)$/) || [];
    if (data) parts.push({ inline_data: { mime_type: mime, data } });
  }
  parts.push({ text: prompt });
  let lastErr;
  for (const generationConfig of generationConfigs()) {
    const body = { contents: [{ role: 'user', parts }], generationConfig };
    const r = useServer
      ? await post(`${(serverBase || '').replace(/\/$/, '')}/api/gemini/${encodeURIComponent(model)}`, token ? { 'X-Studio-Token': token } : {}, body)
      : await post(`${GOOGLE}${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': apiKey }, body);
    if (r.ok) {
      const img = extractImage(r.json);
      record(model, costFromUsage(model, r.json.usageMetadata, { size: generationConfig.imageConfig?.imageSize || '1K' }), { what });
      return img;
    }
    const msg = r.json?.error?.message || `HTTP ${r.status}`;
    lastErr = new Error(msg);
    lastErr.status = r.status;
    const ri = (r.json?.error?.details || []).find(d => /RetryInfo/.test(d['@type'] || ''));
    if (ri?.retryDelay) lastErr.retryAfter = parseFloat(ri.retryDelay) || 0;
    // Only fall through to the next config shape when the API rejected a field (no charge for those).
    if (!configRejected(r.status, msg)) break;
  }
  throw lastErr;
}
