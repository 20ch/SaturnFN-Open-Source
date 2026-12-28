import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { extractZip, readZipEntry, zipFileDigests } from './extract';

// Generated build data from engines predating VPS preparation. Player profiles and settings are retained.
const OBSOLETE_BUILD_DATA = new Set(['keys.json', 'cosmetics.json', 'cosmetic-metadata.json', 'build-report.json', 'bot-cosmetics.txt']);

/** The installed engine's version; 'dev' for this repo (no engine.json), null when nothing is installed. */
export function readEngineVersion(root: string): string | null {
  try {
    const { version } = JSON.parse(readFileSync(join(root, 'engine.json'), 'utf8'));
    if (typeof version === 'string' && version) return version;
  } catch { /* no engine.json */ }
  return existsSync(join(root, 'Tools/Lobby')) ? 'dev' : null;
}

/** Versions are 'YYYY.MM.DD.HHMMSS-<commit>' (older ones 'YYYY.MM.DD-<commit>'), so they compare as strings. The repo engine is never replaced. */
export function isNewerVersion(candidate: string, current: string | null): boolean {
  if (current === null) return true;
  if (current === 'dev') return false;
  return candidate > current;
}

/** Validates the staged engine before touching the current installation or the player's files. */
export async function installEngineZip(zipPath: string, root: string, options: {
  expectedVersion?: string;
  /** Rechecked after extraction: a client or match host may have started during the download. */
  beforeReplace?: () => Promise<void>;
} = {}): Promise<string> {
  const staged = root + '.new', old = root + '.old';
  rmSync(staged, { recursive: true, force: true });
  try {
    await extractZip({ zipPath, destDir: staged, layout: 'flat' });
    const version = readEngineVersion(staged);
    if (!version || version === 'dev') throw new Error('Ce moteur ne contient pas de version (engine.json).');
    if (options.expectedVersion && version !== options.expectedVersion)
      throw new Error(`Le moteur téléchargé annonce la version ${version}, mais le manifeste attend ${options.expectedVersion}. Réessaie la mise à jour.`);
    const serverPrepared = JSON.parse(readFileSync(join(staged, 'engine.json'), 'utf8')).runtime?.serverPreparedMatches === 1;
    await options.beforeReplace?.();
    const previousSaved = join(root, 'Saved/Lobby'), nextSaved = join(staged, 'Saved/Lobby');
    if (existsSync(previousSaved)) {
      mkdirSync(nextSaved, { recursive: true });
      // Lite runtime links must keep pointing at the compact build, even when it links on to another volume.
      for (const name of readdirSync(previousSaved))
        if (!(serverPrepared && OBSOLETE_BUILD_DATA.has(name)) && !existsSync(join(nextSaved, name)))
          cpSync(join(previousSaved, name), join(nextSaved, name), { recursive: true, verbatimSymlinks: true });
    }
    rmSync(old, { recursive: true, force: true });
    if (existsSync(root)) renameSync(root, old);
    try { renameSync(staged, root); }
    catch (error) { if (existsSync(old)) renameSync(old, root); throw error; }
    rmSync(old, { recursive: true, force: true });
    return version;
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

/** The player's data (Saved) and Finder's .DS_Store are not part of a release. */
const releaseFile = (name: string) => name !== 'Saved' && !name.startsWith('Saved/') && basename(name) !== '.DS_Store';

function installedDigest(file: string): string | null {
  let info;
  try { info = lstatSync(file); } catch { return null; }
  if (info.isSymbolicLink()) return `link:${readlinkSync(file)}`;
  return info.isFile() ? `file:${createHash('sha256').update(readFileSync(file)).digest('hex')}` : 'other';
}

function installedFiles(root: string, dir = ''): string[] {
  let names: string[];
  try { names = readdirSync(join(root, dir)); } catch { return []; }
  return names.flatMap(name => {
    const path = dir ? `${dir}/${name}` : name;
    if (!releaseFile(path)) return [];
    const info = lstatSync(join(root, path));
    return info.isDirectory() && !info.isSymbolicLink() ? installedFiles(root, path) : [path];
  });
}

/** Every file of the installed engine that differs from the release archive it came from: modified, deleted or added (Saved excepted). */
export async function engineChanges(root: string, zipPath: string): Promise<string[]> {
  const release = await zipFileDigests(zipPath), changes: string[] = [];
  for (const [name, digest] of release) {
    if (!releaseFile(name)) continue;
    const installed = installedDigest(join(root, name));
    if (installed !== digest) changes.push(`${name} (${installed === null ? 'supprimé' : 'modifié'})`);
  }
  for (const name of installedFiles(root)) if (!release.has(name)) changes.push(`${name} (ajouté)`);
  return changes;
}

/** The bundled engine's version when it is newer than the installed one, otherwise null. */
export async function bundledEngineUpdate(bundledZip: string, root: string): Promise<string | null> {
  const bundled = await archiveEngineVersion(bundledZip);
  return bundled && isNewerVersion(bundled, readEngineVersion(root)) ? bundled : null;
}

/** The version an engine archive announces in its engine.json; null without one. */
export async function archiveEngineVersion(zipPath: string): Promise<string | null> {
  if (!existsSync(zipPath)) return null;
  const manifest = await readZipEntry(zipPath, 'engine.json');
  return manifest ? JSON.parse(manifest.toString('utf8')).version as string : null;
}

export async function ensureBundledEngine(bundledZip: string, root: string): Promise<{ version: string | null; installed: boolean }> {
  if (!await bundledEngineUpdate(bundledZip, root)) return { version: readEngineVersion(root), installed: false };
  return { version: await installEngineZip(bundledZip, root), installed: true };
}
