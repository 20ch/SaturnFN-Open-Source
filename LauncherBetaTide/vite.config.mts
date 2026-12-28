import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const launcher = resolve(import.meta.dirname, '../Launcher');
// Packages only the beta uses (Liner's icon sets and Inter), installed in .deps so Launcher/ stays untouched.
const deps = resolve(import.meta.dirname, '.deps/node_modules');

export const aliases = {
  '@': resolve(launcher, 'src/renderer/src'),
  '@shared': resolve(launcher, 'src/shared'),
  '@solar-icons/react': resolve(deps, '@solar-icons/react'),
  '@mingcute/react': resolve(deps, '@mingcute/react'),
  '@fontsource-variable/inter': resolve(deps, '@fontsource-variable/inter'),
};

export const renderer = {
  root: resolve(import.meta.dirname, 'src/renderer'),
  publicDir: resolve(launcher, 'src/renderer/public'),
  // One React for the launcher's shared hooks and the beta's own components.
  resolve: { alias: aliases, dedupe: ['react', 'react-dom', 'radix-ui'] },
};

export default defineConfig({
  ...renderer,
  base: './',
  cacheDir: resolve(import.meta.dirname, '.cache/web'),
  plugins: [react()],
  build: { emptyOutDir: true },
  server: {
    host: 'localhost',
    port: 5201,
    strictPort: true,
    fs: { allow: [import.meta.dirname, launcher] },
  },
});
