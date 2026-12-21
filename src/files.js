// Saving files where you can find them again.
// Android app: Documents › <folder> (visible in the Files app), optionally also the share sheet.
// Web: a folder you pick (where the browser supports it) or the browser's Downloads folder.
import { Capacitor } from '@capacitor/core';
import * as store from './store.js';

export const isNative = () => Capacitor.isNativePlatform();
export const canPickFolder = () => !isNative() && typeof window.showDirectoryPicker === 'function';

function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}

export const safeName = s => String(s || 'file').replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'file';

// ---------- export settings ----------
const DEFAULTS = { exportMode: 'documents', exportFolder: 'Azorize', cvFormat: 'images', imageType: 'png' };
let cfg = { ...DEFAULTS };
export function configureExport(settings) { cfg = { ...DEFAULTS, ...settings }; }
const folderName = () => safeName(cfg.exportFolder || DEFAULTS.exportFolder);

// web folder picker handle (kept in IndexedDB between visits)
export async function pickWebFolder() {
  const h = await window.showDirectoryPicker({ id: 'alt-art-studio', mode: 'readwrite' });
  await store.set('export-dir', h);
  return h.name;
}
export async function webFolder() {
  if (!canPickFolder()) return null;
  try { return (await store.get('export-dir')) || null; } catch { return null; }
}
export async function forgetWebFolder() { await store.del('export-dir'); }

// Human-readable description of where files will go.
export async function describeLocation() {
  if (isNative()) {
    const base = `Internal storage › Documents › ${folderName()}`;
    if (cfg.exportMode === 'share') return { label: 'Share sheet each time (pick Drive, Files, email…)', path: '' };
    let path = '';
    try {
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      path = (await Filesystem.getUri({ path: folderName(), directory: Directory.Documents })).uri.replace(/^file:\/\//, '');
    } catch { /* not critical */ }
    return { label: base + (cfg.exportMode === 'both' ? ' — then the share sheet opens' : ''), path };
  }
  const h = cfg.exportMode === 'folder' ? await webFolder() : null;
  if (h) return { label: `Folder you picked: ${h.name}${'/'}${folderName()}`, path: '' };
  return { label: 'Your browser’s Downloads folder', path: '' };
}

// ---------- recent exports ----------
const RECENT = 'recent-exports';
export function recentExports() { try { return JSON.parse(localStorage.getItem(RECENT) || '[]'); } catch { return []; } }
function addRecent(entry) {
  const list = [entry, ...recentExports()].slice(0, 12);
  try { localStorage.setItem(RECENT, JSON.stringify(list)); } catch { /* ignore */ }
}
export async function shareRecent(entry) {
  if (!isNative() || !entry.uris?.length) return false;
  const { Share } = await import('@capacitor/share');
  await Share.share({ title: entry.title, files: entry.uris.slice(0, 50), dialogTitle: 'Share' });
  return true;
}

async function ensureAndroidPermission(Filesystem) {
  try {
    const p = await Filesystem.checkPermissions();
    if (p.publicStorage !== 'granted') {
      const r = await Filesystem.requestPermissions();
      if (r.publicStorage !== 'granted') throw new Error('Storage permission was not granted');
    }
  } catch (e) {
    if (/not granted/.test(e.message)) throw e; // other errors: newer Android needs no permission
  }
}

// files: [{ name, blob }], sub: optional subfolder (e.g. a batch of card images).
// Returns { where, count, uris }.
export async function saveFiles(files, { sub = '', title = 'Export' } = {}) {
  if (!files.length) return { where: '', count: 0 };
  if (isNative()) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const uris = [];
    const toDocs = cfg.exportMode !== 'share';
    if (toDocs) await ensureAndroidPermission(Filesystem);
    const dir = [folderName(), sub && safeName(sub)].filter(Boolean).join('/');
    for (const f of files) {
      const data = await blobToBase64(f.blob);
      const write = name => toDocs
        ? Filesystem.writeFile({ path: `${dir}/${name}`, data, directory: Directory.Documents, recursive: true })
        : Filesystem.writeFile({ path: `exports/${name}`, data, directory: Directory.Cache, recursive: true });
      let res;
      try { res = await write(f.name); }
      catch {
        // a file with that name may belong to an earlier install — save alongside it instead
        const dot = f.name.lastIndexOf('.');
        const alt = `${dot > 0 ? f.name.slice(0, dot) : f.name} (${Date.now().toString(36)})${dot > 0 ? f.name.slice(dot) : ''}`;
        res = await write(alt);
      }
      uris.push(res.uri);
    }
    const where = toDocs ? `Documents › ${dir.replace(/\//g, ' › ')}` : 'the share sheet';
    addRecent({ title, where, count: files.length, at: Date.now(), uris: uris.slice(0, 50) });
    if (cfg.exportMode !== 'documents') {
      const { Share } = await import('@capacitor/share');
      await Share.share({ title, files: uris.slice(0, 50), dialogTitle: 'Save or share' }).catch(() => {});
    }
    return { where, count: files.length, uris };
  }
  // web: picked folder
  const h = cfg.exportMode === 'folder' ? await webFolder() : null;
  if (h) {
    if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) !== 'granted'
      && (!h.requestPermission || (await h.requestPermission({ mode: 'readwrite' })) !== 'granted')) {
      throw new Error('The browser did not allow writing to that folder — pick it again in ⚙ Settings.');
    }
    let dir = await h.getDirectoryHandle(folderName(), { create: true });
    if (sub) dir = await dir.getDirectoryHandle(safeName(sub), { create: true });
    for (const f of files) {
      const fh = await dir.getFileHandle(f.name, { create: true });
      const w = await fh.createWritable(); await w.write(f.blob); await w.close();
    }
    const where = `${h.name} › ${folderName()}${sub ? ' › ' + safeName(sub) : ''}`;
    addRecent({ title, where, count: files.length, at: Date.now() });
    return { where, count: files.length };
  }
  // web: downloads
  for (const f of files) {
    const url = URL.createObjectURL(f.blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: f.name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 8000);
    if (files.length > 1) await new Promise(r => setTimeout(r, 250));
  }
  const where = 'your Downloads folder';
  addRecent({ title, where, count: files.length, at: Date.now() });
  return { where, count: files.length };
}

export async function saveBlob(blob, filename, opts = {}) {
  return saveFiles([{ name: filename, blob }], { title: filename, ...opts });
}

export function readFileAsDataURL(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(file);
  });
}

// Shrink big uploads (style refs, custom art) to keep requests and storage small.
export async function downscale(dataUrl, max = 1536, type = 'image/jpeg', q = 0.9) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = dataUrl; });
  const s = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL(type, q);
}

// Quiet save for automatic art backups: no share sheet, no permission pop-ups on the web.
// Android: Documents › <folder> › <sub>. Web: the folder picked in Settings, if the browser still allows it.
// Returns where it went, or null when there's nowhere to save silently (plain web without a folder).
let quietPermAsked = false;
export async function saveQuiet(name, blob, sub = '') {
  if (isNative()) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    if (!quietPermAsked) { quietPermAsked = true; await ensureAndroidPermission(Filesystem); }
    const dir = [folderName(), ...sub.split('/').filter(Boolean).map(safeName)].join('/');
    await Filesystem.writeFile({ path: `${dir}/${name}`, data: await blobToBase64(blob), directory: Directory.Documents, recursive: true });
    return `Documents › ${dir.replace(/\//g, ' › ')}`;
  }
  const h = await webFolder();
  if (!h) return null;
  if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) !== 'granted') return null;
  let dir = await h.getDirectoryHandle(folderName(), { create: true });
  for (const part of sub.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(safeName(part), { create: true });
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable(); await w.write(blob); await w.close();
  return `${h.name} › ${folderName()}${sub ? ' › ' + sub.split('/').map(safeName).join(' › ') : ''}`;
}
