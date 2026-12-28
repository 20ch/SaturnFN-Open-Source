import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { filesIn, verifyProtectedJavaScript } from './protect-code.mjs';
import { ENGINE_FILES, engineEntryAllowed } from './engine-layout.mjs';
export { ENGINE_FILES, engineEntryAllowed } from './engine-layout.mjs';

// The VPS resolves the lobby and match cosmetics. This engine only starts Fortnite and converts the server's bounded match
// configuration to native arguments. No pak reader, pak keys, full cosmetic catalog or server-side gameplay setup ships.
/** Asset folders and the extensions they may hold: none since the lobby content (Season13, CloudStorage) moved to the server. */
const ASSETS = {};
// The players' host (Makefile.mac player) has no LateGame Arena or dedicated hosting: those run on SaturnFN's Linux match servers,
// which keep the repository's full Binaries/Mac/FortExternalServer and Tools/Match/lategame-config.js.
const SOURCE_OVERRIDES = {
  'Tools/Lobby/prepare.js': 'Tools/Lobby/client-prepare.js',
  'Binaries/Mac/FortExternalServer': 'Binaries/MacPlayer/FortExternalServer',
};

/** Explicit runtime allowlist: development sources and scripts never enter the zip. */
export function stageEngineFiles(repo, staging) {
  for (const entry of [...ENGINE_FILES, ...Object.keys(ASSETS)]) {
    const source = SOURCE_OVERRIDES[entry] ?? entry;
    if (!existsSync(join(repo, source)) || lstatSync(join(repo, source)).isSymbolicLink())
      throw new Error(`Missing or linked engine file: ${entry}`);
  }
  rmSync(staging, { recursive: true, force: true });
  const copy = entry => {
    const source = join(repo, SOURCE_OVERRIDES[entry] ?? entry), target = join(staging, entry);
    if (!lstatSync(source).isFile()) throw new Error(`Not a regular engine file: ${entry}`);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  };
  for (const entry of ENGINE_FILES) copy(entry);
  for (const [directory, extensions] of Object.entries(ASSETS)) {
    const walk = entry => {
      const source = join(repo, entry), stat = lstatSync(source);
      if (stat.isSymbolicLink()) throw new Error(`Linked engine asset: ${entry}`);
      if (stat.isDirectory()) {
        for (const name of readdirSync(source)) {
          if (name.startsWith('._') || name === '.DS_Store') continue;
          walk(`${entry}/${name}`);
        }
      } else {
        if (!extensions.has(extname(entry))) throw new Error(`Unexpected engine asset: ${entry}`);
        copy(entry);
      }
    };
    walk(directory);
  }
}

export function verifyEnginePayload(root) {
  for (const entry of ENGINE_FILES) if (!existsSync(join(root, entry))) throw new Error(`Missing engine file: ${entry}`);
  for (const file of filesIn(root)) {
    const entry = relative(root, file);
    if (!engineEntryAllowed(entry)) throw new Error(`Unexpected engine payload: ${entry}`);
  }
  return verifyProtectedJavaScript(root);
}
