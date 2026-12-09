// Looks at a card image and builds Frame settings that match its border, frame body,
// name/type bars, text box and text colours. Pure pixel measurement on the device —
// instant, free and it works offline. Fonts are left as they are (they can't be
// measured reliably), so pick the closest font yourself.
import { W, H } from './render.js';

const hex = ([r, g, b]) => '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
function median(list) {
  if (!list.length) return [0, 0, 0];
  return [0, 1, 2].map(k => { const v = list.map(p => p[k]).sort((a, b) => a - b); return v[v.length >> 1]; });
}
function spread(list, m) {
  if (!list.length) return 0;
  return list.reduce((a, p) => a + dist(p, m), 0) / list.length;
}
const contrast = c => (lum(c) > 140 ? [20, 18, 16] : [246, 242, 232]);

export function matchFrame(source) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const px = (x, y) => { x = Math.max(0, Math.min(W - 1, Math.round(x))); y = Math.max(0, Math.min(H - 1, Math.round(y))); const i = (y * W + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const rowMedian = (y, x0, x1, step = 3) => { const a = []; for (let x = x0; x < x1; x += step) a.push(px(x, y)); return median(a); };

  // 1. outer border colour (a thin ring, skipping rounded corners)
  const ring = [], top = [], bottom = [];
  for (let t = 3; t <= 7; t += 2) {
    for (let x = 70; x < W - 70; x += 6) { top.push(px(x, t)); bottom.push(px(x, H - 1 - t)); }
    for (let y = 70; y < H - 70; y += 6) { ring.push(px(t, y), px(W - 1 - t, y)); }
  }
  ring.push(...top, ...bottom);
  const border = median(ring);
  const borderNoise = spread(ring, border);
  const topC = median(top), botC = median(bottom);

  // 2. border width: walk inward until the colour changes
  const walks = [];
  // start a few px in so a hairline of page colour at the edge doesn't end the walk
  const walk = (x0, y0, dx, dy) => { let n = 3; while (n < 120 && dist(px(x0 + dx * n, y0 + dy * n), border) < 48) n++; return n; };
  for (const fy of [0.25, 0.4, 0.62, 0.75]) { walks.push(walk(0, H * fy, 1, 0), walk(W - 1, H * fy, -1, 0)); }
  for (const fx of [0.3, 0.5, 0.7]) walks.push(walk(W * fx, 0, 0, 1));
  walks.sort((a, b) => a - b);
  const B = Math.max(8, Math.min(56, walks[walks.length >> 1]));

  // 3. frame body just inside the border (solid → classic layout)
  const body = [];
  for (let y = H * 0.18; y < H * 0.5; y += 8) for (const x of [B + 6, B + 10, W - B - 7, W - B - 11]) body.push(px(x, y));
  const bodyC = median(body);
  const bodySolid = spread(body, bodyC) < 26 && dist(bodyC, border) > 12;

  // 4. name bar: middle row of the top band
  let barY = B + H * 0.047;
  const barC = rowMedian(barY, W * 0.12, W * 0.55);
  let up = 0, down = 0;
  while (up < 70 && dist(rowMedian(barY - up - 1, W * 0.12, W * 0.55, 6), barC) < 40) up++;
  while (down < 70 && dist(rowMedian(barY + down + 1, W * 0.12, W * 0.55, 6), barC) < 40) down++;
  const barH = Math.max(52, Math.min(96, up + down + 1));
  barY = barY - up + (up + down) / 2;
  const barPix = []; for (let y = barY - barH * 0.3; y < barY + barH * 0.3; y += 2) for (let x = W * 0.08; x < W * 0.55; x += 2) barPix.push(px(x, y));
  const titleInk = barPix.filter(p => dist(p, barC) > 95);
  const titleC = titleInk.length > 40 ? median(titleInk) : contrast(barC);
  const barTop = rowMedian(barY - barH * 0.35, W * 0.15, W * 0.5), barBot = rowMedian(barY + barH * 0.35, W * 0.15, W * 0.5);
  const barStyle = dist(barTop, barBot) > 28 ? 'gradient' : 'flat';

  // 5. text box: lower middle of the card
  const box = []; for (let y = H * 0.7; y < H * 0.88; y += 4) for (let x = W * 0.15; x < W * 0.85; x += 4) box.push(px(x, y));
  const boxC = median(box);
  const ink = box.filter(p => dist(p, boxC) > 100);
  const textC = ink.length > 60 ? median(ink) : contrast(boxC);
  let boxTop = H * 0.8;
  while (boxTop > H * 0.4 && dist(rowMedian(boxTop - 1, W * 0.2, W * 0.8, 5), boxC) < 42) boxTop--;
  const footer = 34;
  const boxHeight = Math.max(25, Math.min(60, Math.round((H - B - footer - 14 - boxTop) / H * 100)));

  // 6. outline: a line of colour between the frame and the bars/box?
  const edge = median([...Array(20)].map((_, i) => px(W * (0.2 + i * 0.03), barY - barH / 2 - 2)));
  const hasOutline = dist(edge, barC) > 35 && dist(edge, bodySolid ? bodyC : border) > 35;

  const values = {
    layout: bodySolid ? 'classic' : 'fullart',
    borderMode: dist(topC, botC) > 40 ? 'gradient' : 'solid',
    border: hex(dist(topC, botC) > 40 ? topC : border),
    border2: hex(botC),
    borderWidth: B,
    texture: borderNoise > 22 ? 'grain' : 'none',
    textureStrength: borderNoise > 22 ? 0.3 : 0.35,
    bodyColor: bodySolid ? hex(bodyC) : 'auto',
    accent: hasOutline ? hex(edge) : hex(bodySolid ? bodyC : border),
    outline: hasOutline ? 3 : 1,
    barStyle,
    barColor: hex(barC),
    barOpacity: 0.97,
    barHeight: barH,
    barRadius: 8,
    titleColor: hex(titleC),
    typeColor: 'same',
    boxColor: hex(boxC),
    boxOpacity: 0.97,
    boxRadius: 8,
    boxHeight,
    textColor: hex(textC),
    statColor: hex(barC),
    statTextColor: hex(titleC),
    footerColor: hex(contrast(border).map((v, i) => (v + [border[0], border[1], border[2]][i]) / 2 + (lum(border) > 140 ? -20 : 30))),
  };
  const report = `${values.layout === 'classic' ? 'Classic' : 'Full-art'} frame, ${B}px border ${values.border}, name bar ${values.barColor}, text box ${values.boxColor}, text ${values.textColor}${hasOutline ? `, outline ${values.accent}` : ''}.`;
  return { values, report };
}
