import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

const alias = {
  '@': resolve(import.meta.dirname, 'src/renderer/src'),
  '@shared': resolve(import.meta.dirname, 'src/shared'),
};

export default defineConfig({
  // Bundle the ZIP reader so packaged updates never depend on a development install.
  main: { resolve: { alias }, build: { sourcemap: false, externalizeDeps: { exclude: ['yauzl'] } } },
  preload: { resolve: { alias }, build: { sourcemap: false } },
  renderer: { resolve: { alias }, plugins: [react()], build: { sourcemap: false } },
});
