import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The site is meant to be served by Caddy on saturnfn.invalid, next to /v1 and /releases.
// In dev, the same paths are proxied to the live VPS so the status and the download read real data.
const VPS = 'https://saturnfn.invalid';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Keep the SaturnFN ownership notice (/*! ... */) in the minified bundle.
  build: { rolldownOptions: { output: { comments: { legal: true } } } },
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    port: 5210,
    proxy: {
      '/v1/health': { target: VPS, changeOrigin: true },
      '/releases': { target: VPS, changeOrigin: true },
    },
  },
});
