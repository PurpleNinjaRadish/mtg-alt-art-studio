// "Knock out" a colour: pixels close to it print as white (no ink), so metallic or
// coloured paper shows through. Closeness is measured in Lab colour space (ΔE).
const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const LIN = new Float32Array(256).map((_, i) => lin(i));
const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
export function lab(r, g, b) {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047, y = R * 0.2126 + G * 0.7152 + B * 0.0722, z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
export const hexRgb = h => { const n = parseInt(String(h || '#d4af37').slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };

// tol: ΔE that counts as the same colour · soft: extra ΔE over which it fades back in.
// lightness: 0..1, how much differences in lightness count (gold runs light to dark, so
// a low value keeps shiny and shadowed gold together).
export function knockoutImageData(img, { color, tol = 25, soft = 12, lightness = 0.35 }) {
  const [L0, a0, b0] = lab(...hexRgb(color));
  const d = img.data, cache = new Map();
  let hit = 0;
  for (let p = 0; p < d.length; p += 4) {
    const key = (d[p] << 16) | (d[p + 1] << 8) | d[p + 2];
    let w = cache.get(key);
    if (w === undefined) {
      const [L, a, b] = lab(d[p], d[p + 1], d[p + 2]);
      const dE = Math.sqrt(((L - L0) * lightness) ** 2 + (a - a0) ** 2 + (b - b0) ** 2);
      w = dE <= tol ? 1 : soft > 0 && dE < tol + soft ? 1 - (dE - tol) / soft : 0;
      if (cache.size < 200000) cache.set(key, w);
    }
    if (w > 0) {
      hit += w;
      d[p] += (255 - d[p]) * w; d[p + 1] += (255 - d[p + 1]) * w; d[p + 2] += (255 - d[p + 2]) * w;
    }
  }
  return hit / (d.length / 4);       // share of the card knocked out
}

const loadImg = url => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
export async function knockoutURL(url, opts, { type = 'image/png', q = 0.92 } = {}) {
  const im = await loadImg(url);
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0);
  const id = x.getImageData(0, 0, c.width, c.height);
  const share = knockoutImageData(id, opts);
  x.putImageData(id, 0, 0);
  return { url: c.toDataURL(type, q), share };
}

// What it should look like printed on coloured paper: ink multiplies with the paper.
export function onPaper(srcCanvas, paper) {
  const c = document.createElement('canvas'); c.width = srcCanvas.width; c.height = srcCanvas.height;
  const x = c.getContext('2d');
  x.drawImage(srcCanvas, 0, 0);
  x.globalCompositeOperation = 'multiply';
  const [r, g, b] = hexRgb(paper);
  const gr = x.createLinearGradient(0, 0, c.width, c.height);   // a little sheen
  const sh = k => `rgb(${Math.min(255, r * k) | 0},${Math.min(255, g * k) | 0},${Math.min(255, b * k) | 0})`;
  gr.addColorStop(0, sh(0.82)); gr.addColorStop(0.45, sh(1.12)); gr.addColorStop(0.55, sh(1.18)); gr.addColorStop(1, sh(0.8));
  x.fillStyle = gr; x.fillRect(0, 0, c.width, c.height);
  return c;
}
