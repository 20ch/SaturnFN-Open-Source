import { createHash } from 'node:crypto';
import { chmodSync, closeSync, constants, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, readlinkSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

type Fingerprint = { size: number; sha256: string };
/** A file bundled with the launcher. `previous` lists earlier SaturnFN builds of it, replaced on the next sync. */
export type RuntimeAsset = Fingerprint & { name: string; previous?: readonly Fingerprint[] };
/** Files SaturnFN copies into its runtime mirror's Paks folder, never into the imported game. */
export type RuntimePack = {
  files: readonly RuntimeAsset[];
  stagingPrefix: string;
  invalid: (name: string) => string;
  conflict: (file: string) => string;
  unsafe: (dir: string) => string;
};

function stat(file: string) {
  try { return lstatSync(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
/** SHA-256 of a file read in 8 MB chunks: cosmetic paks reach hundreds of megabytes and never sit whole in memory. */
export function fileDigest(file: string): string {
  const hash = createHash('sha256'), buffer = Buffer.alloc(8 * 1024 * 1024), fd = openSync(file, 'r');
  try { for (let read; (read = readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, read)); }
  finally { closeSync(fd); }
  return hash.digest('hex');
}
/** Whether an ordinary file at `file` has exactly this size and content. */
export function fileMatches(file: string, print: Fingerprint): boolean {
  const info = stat(file);
  return !!info && info.isFile() && !info.isSymbolicLink() && info.size === print.size && fileDigest(file) === print.sha256;
}

/** 'current' when the bundled version is installed, 'previous' for an older SaturnFN version, null when absent. */
function installed(pack: RuntimePack, file: string, asset: RuntimeAsset): 'current' | 'previous' | null {
  const info = stat(file);
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(pack.conflict(file));
  const prints = [asset, ...(asset.previous ?? [])];
  if (!prints.some(print => print.size === info.size)) throw new Error(pack.conflict(file));
  const sha256 = fileDigest(file);
  if (asset.size === info.size && asset.sha256 === sha256) return 'current';
  if ((asset.previous ?? []).some(print => print.size === info.size && print.sha256 === sha256)) return 'previous';
  throw new Error(pack.conflict(file));
}

/** A runtime parent must never lead back to the imported game's original files. */
function runtimePaks(pack: RuntimePack, saved: string, create: boolean): string | null {
  let current = saved;
  for (const part of ['Runtime', 'FortniteGame', 'Content', 'Paks']) {
    current = join(current, part);
    const info = stat(current);
    if (info) {
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(pack.unsafe(current));
    } else if (create) mkdirSync(current, { recursive: false });
    else return null;
  }
  return current;
}

/** Only the pack's reserved temporary directories can be reclaimed after an interrupted write. */
function cleanupStages(pack: RuntimePack, paks: string): void {
  for (const name of readdirSync(paks)) {
    if (!name.startsWith(pack.stagingPrefix)) continue;
    const dir = join(paks, name), info = stat(dir);
    if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error(pack.conflict(dir));
    for (const child of readdirSync(dir)) {
      const file = join(dir, child), entry = stat(file);
      if (!pack.files.some(asset => asset.name === child) || !entry?.isFile() || entry.isSymbolicLink()) throw new Error(pack.conflict(file));
    }
    rmSync(dir, { recursive: true });
  }
}

/** The runtime Paks folder holds links to the imported game's own paks, the files SaturnFN installs there (`kept`, which check
 *  their own content) and their staging folders. Anything else, such as a pak someone added, is removed before Fortnite starts;
 *  runtime.js links the game's paks again. Returns what was removed. */
export function removeForeignRuntimePaks(saved: string, buildRoot: string, kept: (name: string) => boolean): string[] {
  let current = saved;
  for (const part of ['Runtime', 'FortniteGame', 'Content', 'Paks']) {
    current = join(current, part);
    const info = stat(current);
    if (!info) return [];
    // A linked parent could lead to the imported game itself: the whole mirror is rebuilt instead (rm never follows links).
    if (!info.isDirectory() || info.isSymbolicLink()) { rmSync(join(saved, 'Runtime'), { recursive: true, force: true }); return ['Runtime']; }
  }
  const source = join(buildRoot, 'FortniteGame/Content/Paks');
  return readdirSync(current).filter(name => {
    const file = join(current, name), info = lstatSync(file);
    if (info.isSymbolicLink() ? readlinkSync(file) === join(source, name) : kept(name) || name.startsWith('.saturnfn-')) return false;
    rmSync(file, { recursive: true, force: true });
    return true;
  });
}

/** Installs or removes the pack in SaturnFN's runtime mirror only; the imported build stays untouched. */
export function syncRuntimePack(pack: RuntimePack, { saved, resourceDir, enabled }: { saved: string; resourceDir: string; enabled: boolean }): void {
  const sources = enabled ? pack.files.map(asset => {
    const source = join(resourceDir, asset.name);
    if (!fileMatches(source, asset)) throw new Error(pack.invalid(asset.name));
    return source;
  }) : [];
  // Validate all input before creating or changing any runtime files.
  if (enabled) mkdirSync(saved, { recursive: true });
  const paks = runtimePaks(pack, saved, enabled);
  if (!paks) return;
  const present = pack.files.map(asset => installed(pack, join(paks, asset.name), asset));
  cleanupStages(pack, paks);
  if (!enabled) {
    for (const [index, asset] of pack.files.entries()) if (present[index]) unlinkSync(join(paks, asset.name));
    return;
  }
  if (present.every(state => state === 'current')) return;
  const staging = mkdtempSync(join(paks, pack.stagingPrefix));
  const published: Array<{ file: string; ino: number; dev: number }> = [];
  try {
    // A clone on APFS: instant and without a second copy on disk; a plain copy elsewhere. Checked again once staged.
    for (const [index, asset] of pack.files.entries()) {
      const staged = join(staging, asset.name);
      copyFileSync(sources[index], staged, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE); chmodSync(staged, 0o600);
      if (!fileMatches(staged, asset)) throw new Error(pack.invalid(asset.name));
    }
    for (const [index, asset] of pack.files.entries()) {
      if (present[index] === 'current') continue;
      const staged = join(staging, asset.name), file = join(paks, asset.name), info = lstatSync(staged);
      if (present[index] === 'previous') unlinkSync(file);
      // Hard linking within this directory publishes a complete file and refuses any intervening destination.
      linkSync(staged, file);
      published.push({ file, ino: info.ino, dev: info.dev });
    }
  } catch (error) {
    for (const entry of published) {
      const info = stat(entry.file);
      if (info?.ino === entry.ino && info.dev === entry.dev) unlinkSync(entry.file);
    }
    throw error;
  } finally { rmSync(staging, { recursive: true, force: true }); }
}
