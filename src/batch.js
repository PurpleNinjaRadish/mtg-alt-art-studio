// Gemini Batch API: send many image requests as one job at half price. Jobs usually
// finish within minutes to hours (Google allows up to 24 h). Jobs are saved on the
// device and checked again whenever the app is open, so nothing is lost if it closes.
import { generationConfigs, extractImage } from './gemini.js';
import { costFromUsage, record } from './cost.js';

const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta/';
const KEY = 'batch-jobs-v1';
const MAX_BYTES = 18 * 1024 * 1024; // inline batches must stay under 20 MB

export function jobs() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } }
function saveJobs(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* ignore */ } window.dispatchEvent(new CustomEvent('batch-jobs')); }
const activeStates = /PENDING|RUNNING|QUEUED|PROCESSING/;
export const pendingJobs = () => jobs().filter(j => !j.finished);

async function call(ctx, method, path, body) {
  const url = ctx.useServer
    ? `${(ctx.serverBase || '').replace(/\/$/, '')}/api/gemini-v1beta/${path}`
    : `${GOOGLE}${path}`;
  const headers = { 'Content-Type': 'application/json', ...(ctx.useServer ? (ctx.token ? { 'X-Studio-Token': ctx.token } : {}) : { 'x-goog-api-key': ctx.apiKey }) };
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

function partsFor(item) {
  const parts = [];
  for (const ref of item.refImages || []) {
    const m = /^data:([^;]+);base64,(.*)$/.exec(ref || '');
    if (m) parts.push({ inline_data: { mime_type: m[1], data: m[2] } });
  }
  parts.push({ text: item.prompt });
  return parts;
}

// items: [{ key, prompt, refImages:[dataURL], target }]. Returns the created job records.
export async function submitBatch(items, { model, kind, ctx, label = '' }) {
  if (!items.length) return [];
  // split into chunks under the inline size limit
  const chunks = []; let cur = [], size = 0;
  for (const it of items) {
    const sz = (it.prompt.length + (it.refImages || []).reduce((a, r) => a + r.length, 0)) * 1.05 + 600;
    if (cur.length && size + sz > MAX_BYTES) { chunks.push(cur); cur = []; size = 0; }
    cur.push(it); size += sz;
  }
  if (cur.length) chunks.push(cur);
  const created = [];
  for (const chunk of chunks) {
    let lastErr = null, job = null;
    for (const generationConfig of generationConfigs()) {
      const body = { batch: { display_name: `alt-art ${kind} ${new Date().toISOString().slice(0, 16)}`, input_config: { requests: { requests:
        chunk.map(it => ({ request: { contents: [{ role: 'user', parts: partsFor(it) }], generationConfig }, metadata: { key: it.key } })) } } } };
      const r = await call(ctx, 'POST', `models/${encodeURIComponent(model)}:batchGenerateContent`, body);
      if (r.ok) { job = r.json; break; }
      const msg = r.json?.error?.message || `HTTP ${r.status}`;
      lastErr = new Error(msg);
      if (!(r.status === 400 && /imageConfig|imageSize|thinking|Unknown name|Invalid JSON payload|not supported/i.test(msg))) break;
    }
    if (!job) throw lastErr || new Error('Batch request failed');
    const rec = {
      name: job.name || job.metadata?.name, model, kind, label, created: Date.now(), finished: false, state: 'JOB_STATE_PENDING',
      items: chunk.map(it => ({ key: it.key, target: it.target })), count: chunk.length,
    };
    const list = jobs(); list.unshift(rec); saveJobs(list.slice(0, 40));
    created.push(rec);
  }
  return created;
}

// Find the list of per-request results, wherever this API version puts it.
function findInlined(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  if (Array.isArray(obj.inlinedResponses)) return obj.inlinedResponses;
  if (obj.inlinedResponses && Array.isArray(obj.inlinedResponses.inlinedResponses)) return obj.inlinedResponses.inlinedResponses;
  for (const k of ['response', 'dest', 'output', 'metadata', 'batch']) { const r = findInlined(obj[k], depth + 1); if (r) return r; }
  return null;
}
const stateOf = j => j?.metadata?.state || j?.state || j?.batch?.state || (j?.done ? 'JOB_STATE_SUCCEEDED' : 'JOB_STATE_RUNNING');

// Checks one job. onResult(item, { image } | { error }) is called once per request when it finishes.
export async function checkJob(rec, ctx, onResult) {
  const r = await call(ctx, 'GET', rec.name.replace(/^\//, ''));
  if (!r.ok) throw new Error(r.json?.error?.message || `HTTP ${r.status}`);
  const state = stateOf(r.json);
  const list = jobs(); const me = list.find(j => j.name === rec.name);
  if (me) me.state = state;
  if (activeStates.test(state)) { saveJobs(list); return { state, done: false }; }
  let ok = 0, failed = 0;
  if (/SUCCEEDED/.test(state)) {
    const results = findInlined(r.json) || [];
    for (let i = 0; i < results.length; i++) {
      const res = results[i];
      const key = res.metadata?.key ?? rec.items[i]?.key;
      const item = rec.items.find(x => x.key === key) || rec.items[i];
      if (!item) continue;
      if (res.error || !res.response) { failed++; await onResult(item, { error: res.error?.message || 'No result' }); continue; }
      try {
        const image = extractImage(res.response);
        record(rec.model, costFromUsage(rec.model, res.response.usageMetadata, { batch: true }), { batch: true, what: rec.kind });
        ok++; await onResult(item, { image });
      } catch (e) { failed++; await onResult(item, { error: e.message }); }
    }
  } else {
    for (const item of rec.items) { failed++; await onResult(item, { error: `Batch ${state.replace('JOB_STATE_', '').toLowerCase()}` }); }
  }
  if (me) { me.finished = true; me.ok = ok; me.failed = failed; me.doneAt = Date.now(); }
  saveJobs(list);
  return { state, done: true, ok, failed };
}

export async function cancelJob(rec, ctx) {
  await call(ctx, 'POST', `${rec.name.replace(/^\//, '')}:cancel`);
  const list = jobs(); const me = list.find(j => j.name === rec.name);
  if (me) { me.finished = true; me.state = 'JOB_STATE_CANCELLED'; me.doneAt = Date.now(); }
  saveJobs(list);
}
export function clearFinished() { saveJobs(jobs().filter(j => !j.finished)); }
