import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const alias = {
  '@': resolve(import.meta.dirname, 'src/renderer/src'),
  '@shared': resolve(import.meta.dirname, '../Launcher/src/shared'),
  '@beta': resolve(import.meta.dirname, 'src/shared'),
};

export default defineConfig({
  // Keep the ZIP reader and its JS dependencies inside the main bundle, including
  // when development reuses the original launcher's node_modules via a symlink.
  main: { resolve: { alias }, build: { sourcemap: false, externalizeDeps: { exclude: ['yauzl'] } } },
  preload: { resolve: { alias }, build: { sourcemap: false } },
  renderer: { cacheDir: resolve(import.meta.dirname, '.cache/vite-electron'), resolve: { alias }, plugins: [react(), tailwindcss()], build: { sourcemap: false } },
});
