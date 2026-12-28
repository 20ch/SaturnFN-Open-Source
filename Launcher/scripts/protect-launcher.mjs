import { resolve } from 'node:path';
import { protectDirectory, verifyProtectedJavaScript } from './protect-code.mjs';

const root = resolve(import.meta.dirname, process.argv[2] === '--beta' ? '../../launcherbeta/out' : '../out');
// Sandboxed preload and renderer both avoid dynamic code evaluation (CSP stays strict).
for (const [directory, target] of [['main', 'node'], ['preload', 'browser'], ['renderer', 'browser']]) {
  const path = resolve(root, directory);
  const count = protectDirectory(path, target);
  verifyProtectedJavaScript(path);
  console.log(`Launcher protégé : ${directory}, ${count} fichier(s).`);
}
