import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { aliases, renderer } from './vite.config.mts';

const launcher = resolve(import.meta.dirname, '../Launcher');

export default defineConfig({
  main: {
    resolve: { alias: aliases },
    build: {
      externalizeDeps: { exclude: ['yauzl'] },
      rollupOptions: { input: { index: resolve(launcher, 'src/main/index.ts') } },
    },
  },
  preload: {
    resolve: { alias: aliases },
    build: { rollupOptions: { input: { index: resolve(launcher, 'src/preload/index.ts') } } },
  },
  renderer: {
    ...renderer,
    cacheDir: resolve(import.meta.dirname, '.cache/electron'),
    plugins: [react()],
    server: { fs: { allow: [import.meta.dirname, launcher] } },
  },
});
