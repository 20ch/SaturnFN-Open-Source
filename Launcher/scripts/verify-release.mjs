import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENGINE_FILES, engineEntryAllowed } from './engine-files.mjs';
import { filesIn, PROTECTED_HEADER, verifyProtectedJavaScript } from './protect-code.mjs';

/** Packaging fails if a fresh, unprotected build or an old raw engine zip is supplied. */
export function verifyRelease(launcher) {
  const config = JSON.parse(readFileSync(join(launcher, 'saturnfn.config.json'), 'utf8'));
  if (typeof config.serverUrl !== 'string' || !config.serverUrl.startsWith('https://'))
    throw new Error('Player releases require a configured HTTPS SaturnFN server.');
  const out = join(launcher, 'out');
  for (const part of ['main', 'preload', 'renderer']) verifyProtectedJavaScript(join(out, part));
  const extensions = new Set(['.js', '.html', '.css', '.woff', '.woff2', '.ttf', '.png', '.webp', '.jpg', '.svg']);
  for (const file of filesIn(out)) if (!extensions.has(extname(file))) throw new Error(`Unexpected launcher payload: ${file}`);
  const zip = join(launcher, 'resources/engine.zip');
  const entries = execFileSync('/usr/bin/unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n').filter(name => !name.endsWith('/'));
  for (const required of [...ENGINE_FILES, 'engine.json']) if (!entries.includes(required)) throw new Error(`Missing packaged engine file: ${required}`);
  for (const entry of entries) {
    if (!engineEntryAllowed(entry)) throw new Error(`Unexpected packaged engine file: ${entry}`);
    if (!entry.endsWith('.js')) continue;
    const code = execFileSync('/usr/bin/unzip', ['-p', zip, entry], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (!code.startsWith(PROTECTED_HEADER) || /sourceMappingURL\s*=/.test(code)) throw new Error(`Unprotected packaged engine script: ${entry}`);
  }
  console.log('Distribution vérifiée : JavaScript obfusqué, sources de développement et source maps exclues.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  verifyRelease(resolve(import.meta.dirname, '..'));
