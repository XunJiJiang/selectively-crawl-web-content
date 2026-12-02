import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig } from 'vite';
import scwcVite from '@scwc/vite-plugin';

const directory = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig({
  root: path.join(directory, 'web'),
  plugins: [scwcVite()],
  cacheDir: path.join(directory, 'node_modules/.vite'),
  build: { outDir: 'dist', emptyOutDir: true },
});
