// Network helper. In the Android app, requests go through Capacitor's native HTTP so sites
// that don't allow browser (CORS) requests still work; in a browser it's plain fetch.
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { logCall } from './log.js';

const native = () => Capacitor.isNativePlatform();

async function req(method, url, { body, type = 'json', headers = {} } = {}) {
  if (native()) {
    const t0 = performance.now();
    let r;
    try {
      r = await CapacitorHttp.request({ method, url, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        data: body, responseType: type === 'blob' ? 'blob' : type === 'text' ? 'text' : 'json', connectTimeout: 30000, readTimeout: 150000 });
    } catch (e) { logCall({ method, url, ms: performance.now() - t0, error: e.message }); throw e; }
    logCall({ method, url, status: r.status, ms: performance.now() - t0, json: type === 'json' && r.status >= 400 ? r.data : undefined, text: r.status >= 400 && typeof r.data === 'string' ? r.data.slice(0, 300) : undefined });
    if (r.status >= 400) throw new Error(`${r.status} from ${new URL(url).host}`);
    if (type === 'json') return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    if (type === 'blob') { // native returns base64
      const ct = r.headers?.['Content-Type'] || r.headers?.['content-type'] || 'image/png';
      return await (await fetch(`data:${ct};base64,${r.data}`)).blob();
    }
    return String(r.data);
  }
  const r = await fetch(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url, location.href).host}`);
  return type === 'json' ? r.json() : type === 'blob' ? r.blob() : r.text();
}
export const getJson = (url, o) => req('GET', url, { ...o, type: 'json' });
export const getText = (url, o) => req('GET', url, { ...o, type: 'text' });
export const getBlob = (url, o) => req('GET', url, { ...o, type: 'blob' });
export const postJson = (url, body, o) => req('POST', url, { ...o, body, type: 'json' });
export const blobToDataURL = b => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = rej; f.readAsDataURL(b); });
