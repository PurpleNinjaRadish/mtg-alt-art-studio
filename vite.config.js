import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';
let sha = 'dev'; try { sha = execSync('git rev-parse --short HEAD').toString().trim(); } catch { /* not a git checkout */ }
export default defineConfig({
  base: './',
  define: { __BUILD__: JSON.stringify(`${sha} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`) },
  build: { outDir: 'dist', chunkSizeWarningLimit: 1200 },
  server: { proxy: { '/api': 'http://localhost:8080' } },
});
