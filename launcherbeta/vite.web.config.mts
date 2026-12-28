import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  root: resolve(import.meta.dirname, 'src/renderer'),
  cacheDir: resolve(import.meta.dirname, '.cache/vite-web'),
  resolve: { alias: {
    '@': resolve(import.meta.dirname, 'src/renderer/src'),
    '@shared': resolve(import.meta.dirname, '../Launcher/src/shared'),
    '@beta': resolve(import.meta.dirname, 'src/shared'),
  } },
  plugins: [react(), tailwindcss()],
  build: { emptyOutDir: true },
  server: { port: 5200, strictPort: true, fs: { allow: [resolve(import.meta.dirname, '..')] } },
});
