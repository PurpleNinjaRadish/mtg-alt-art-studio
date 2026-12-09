// Copies the OCR engine and English data into public/ so card reading works offline (web + APK).
import { mkdirSync, copyFileSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const out = 'public/tesseract';
mkdirSync(join(out, 'lang'), { recursive: true });
const core = dirname(require.resolve('tesseract.js-core/package.json'));
for (const f of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']) copyFileSync(join(core, f), join(out, f));
copyFileSync(join(dirname(require.resolve('tesseract.js/package.json')), 'dist/worker.min.js'), join(out, 'worker.min.js'));
const lang = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int/eng.traineddata.gz');
// ship it un-gzipped: Android's asset packaging strips .gz names, which would break the lookup
writeFileSync(join(out, 'lang/eng.traineddata'), gunzipSync(readFileSync(lang)));
rmSync(join(out, 'lang/eng.traineddata.gz'), { force: true });
// pdf.js worker as plain .js so every server (incl. the Android WebView) sends a JS MIME type
copyFileSync(join(dirname(require.resolve('pdfjs-dist/package.json')), 'build/pdf.worker.min.mjs'), 'public/pdf.worker.min.js');
if (!existsSync(join(out, 'worker.min.js'))) throw new Error('OCR assets missing');
console.log('OCR assets copied to', out);
