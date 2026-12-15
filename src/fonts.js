// Bundled fonts (Latin subsets) so cards render the same offline and in the APK.
import '@fontsource/cinzel/latin-400.css';
import '@fontsource/cinzel/latin-700.css';
import '@fontsource/eb-garamond/latin-400.css';
import '@fontsource/eb-garamond/latin-400-italic.css';
import '@fontsource/eb-garamond/latin-700.css';
import '@fontsource/marcellus/latin-400.css';
import '@fontsource/uncial-antiqua/latin-400.css';
import '@fontsource/cormorant-garamond/latin-600.css';
import '@fontsource/cormorant-garamond/latin-700.css';
import '@fontsource/cormorant-garamond/latin-500.css';
import '@fontsource/cormorant-garamond/latin-500-italic.css';
import '@fontsource/roboto-slab/latin-400.css';
import '@fontsource/roboto-slab/latin-700.css';
import '@fontsource/libre-baskerville/latin-400.css';
import '@fontsource/libre-baskerville/latin-400-italic.css';
import '@fontsource/libre-baskerville/latin-700.css';
import '@fontsource/lora/latin-400.css';
import '@fontsource/lora/latin-400-italic.css';
import '@fontsource/lora/latin-700.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-400-italic.css';
import '@fontsource/inter/latin-700.css';

import '@fontsource/crimson-text/latin-400.css';
import '@fontsource/crimson-text/latin-400-italic.css';
import '@fontsource/crimson-text/latin-700.css';
import '@fontsource/spectral/latin-400.css';
import '@fontsource/spectral/latin-400-italic.css';
import '@fontsource/spectral/latin-700.css';
import '@fontsource/spectral-sc/latin-700.css';
import '@fontsource/alegreya/latin-400.css';
import '@fontsource/alegreya/latin-400-italic.css';
import '@fontsource/alegreya/latin-700.css';
import '@fontsource/alegreya-sc/latin-700.css';
import '@fontsource/vollkorn/latin-400.css';
import '@fontsource/vollkorn/latin-400-italic.css';
import '@fontsource/vollkorn/latin-700.css';
import '@fontsource/libre-caslon-text/latin-400.css';
import '@fontsource/libre-caslon-text/latin-400-italic.css';
import '@fontsource/libre-caslon-text/latin-700.css';
import '@fontsource/goudy-bookletter-1911/latin-400.css';
import '@fontsource/im-fell-english/latin-400.css';
import '@fontsource/im-fell-english/latin-400-italic.css';
import '@fontsource/im-fell-english-sc/latin-400.css';
import '@fontsource/philosopher/latin-400.css';
import '@fontsource/philosopher/latin-700.css';
import '@fontsource/cinzel-decorative/latin-700.css';
import '@fontsource/pirata-one/latin-400.css';
import '@fontsource/medievalsharp/latin-400.css';
import '@fontsource/merriweather/latin-400.css';
import '@fontsource/merriweather/latin-400-italic.css';
import '@fontsource/merriweather/latin-700.css';

// weight: the weight used for titles/type lines with that family
export const TITLE_FONTS = [
  { family: 'Cinzel', label: 'Cinzel (engraved caps)', weight: 700 },
  { family: 'Marcellus', label: 'Marcellus (classic Roman)', weight: 400 },
  { family: 'Cormorant Garamond', label: 'Cormorant (elegant serif)', weight: 700 },
  { family: 'Uncial Antiqua', label: 'Uncial (medieval)', weight: 400 },
  { family: 'Libre Baskerville', label: 'Baskerville (bookish)', weight: 700 },
  { family: 'Roboto Slab', label: 'Roboto Slab (modern slab)', weight: 700 },
  { family: 'Inter', label: 'Inter (clean sans)', weight: 700 },
  { family: 'Spectral SC', label: 'Spectral SC (modern card-title look)', weight: 700 },
  { family: 'Alegreya SC', label: 'Alegreya SC (bold small caps)', weight: 700 },
  { family: 'Philosopher', label: 'Philosopher (rounded, bold)', weight: 700 },
  { family: 'Vollkorn', label: 'Vollkorn (heavy book serif)', weight: 700 },
  { family: 'Goudy Bookletter 1911', label: 'Goudy 1911 (old-frame title look)', weight: 400 },
  { family: 'IM Fell English SC', label: 'IM Fell SC (antique print)', weight: 400 },
  { family: 'Cinzel Decorative', label: 'Cinzel Decorative (ornate caps)', weight: 700 },
  { family: 'Pirata One', label: 'Pirata One (blackletter)', weight: 400 },
  { family: 'MedievalSharp', label: 'MedievalSharp (hand-lettered)', weight: 400 },
  { family: 'Merriweather', label: 'Merriweather (sturdy serif)', weight: 700 },
];
export const BODY_FONTS = [
  { family: 'EB Garamond', label: 'EB Garamond (classic card text)' },
  { family: 'Libre Baskerville', label: 'Baskerville (wide, very readable)' },
  { family: 'Lora', label: 'Lora (soft serif)' },
  { family: 'Cormorant Garamond', label: 'Cormorant (light, elegant)', weight: 500 },
  { family: 'Roboto Slab', label: 'Roboto Slab (sturdy)' },
  { family: 'Inter', label: 'Inter (clean sans)' },
  { family: 'Crimson Text', label: 'Crimson Text (closest to classic card rules text)' },
  { family: 'Spectral', label: 'Spectral (crisp, modern rules-text look)' },
  { family: 'Libre Caslon Text', label: 'Caslon (traditional book text)' },
  { family: 'Alegreya', label: 'Alegreya (lively serif)' },
  { family: 'Vollkorn', label: 'Vollkorn (dark, sturdy)' },
  { family: 'Merriweather', label: 'Merriweather (big and clear)' },
  { family: 'Goudy Bookletter 1911', label: 'Goudy 1911 (old-frame look)' },
  { family: 'IM Fell English', label: 'IM Fell (antique print)' },
];

// Fonts the user uploads (their own files) — registered at runtime.
export const customFonts = new Set();
export async function registerCustomFont(name, buffer) {
  const face = new FontFace(name, buffer);
  await face.load();
  document.fonts.add(face);
  customFonts.add(name);
  return name;
}

export function titleWeight(family) {
  if (customFonts.has(family)) return 400;
  return (TITLE_FONTS.find(f => f.family === family) || { weight: 700 }).weight;
}
export function bodyWeight(family) {
  if (customFonts.has(family)) return 400;
  return (BODY_FONTS.find(f => f.family === family) || {}).weight || 400;
}

export function loadFonts(title, body, type) {
  const tw = titleWeight(title), bw = bodyWeight(body);
  return Promise.all([
    type && type !== 'same' ? document.fonts.load(`${titleWeight(type)} 30px "${type}"`) : null,
    document.fonts.load(`${tw} 40px "${title}"`),
    document.fonts.load(`${bw} 30px "${body}"`),
    document.fonts.load(`italic ${bw} 30px "${body}"`),
    document.fonts.load(`700 30px "EB Garamond"`),
    document.fonts.load(`400 30px "EB Garamond"`),
  ]).catch(() => {});
}
