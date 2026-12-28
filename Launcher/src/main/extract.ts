import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import { BUILD_VERSION } from '@shared/constants';

// Electron's fs treats *.asar as virtual directories, even when a ZIP entry is
// being created. Use its physical filesystem API for the entire extraction so
// launcher updates can write, chmod and clean up app.asar as an opaque file.
// Keep the normal Node implementation for engine tools and unit tests, without
// changing process.noAsar while other launcher work is running.
const diskFs: typeof fs = process.versions.electron ? createRequire(process.execPath)('original-fs') : fs;
const { chmodSync, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, symlinkSync } = diskFs;

export class ExtractError extends Error {
  constructor(readonly code: 'invalid' | 'exists' | 'aborted', message: string) { super(message); }
}
export type ExtractOptions = { zipPath: string; destDir: string; layout: 'build' | 'flat'; signal?: AbortSignal;
  onProgress?: (p: { done: number; total: number }) => void };

const openZip = (file: string) => new Promise<ZipFile>((resolve, reject) =>
  yauzl.open(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (error, zip) => error ? reject(error) : resolve(zip!)));

function readEntries(zip: ZipFile): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: Entry[] = [];
    zip.on('entry', (entry: Entry) => { entries.push(entry); zip.readEntry(); });
    zip.once('end', () => resolve(entries));
    zip.once('error', reject);
    zip.readEntry();
  });
}
const openStream = (zip: ZipFile, entry: Entry) => new Promise<NodeJS.ReadableStream>((resolve, reject) =>
  zip.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream!)));
async function readAll(zip: ZipFile, entry: Entry): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of await openStream(zip, entry)) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const skipped = (name: string) => name.startsWith('__MACOSX/') || basename(name.replace(/\/$/, '')).startsWith('._');
const unixMode = (entry: Entry) => (entry.externalFileAttributes >>> 16) & 0o177777;
const isSymlink = (entry: Entry) => (unixMode(entry) & 0o170000) === 0o120000;
const inside = (root: string, target: string) => {
  const path = relative(root, target);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
};
const invalid = (name: string) => new ExtractError('invalid', `Archive invalide : chemin hors du dossier (${name}).`);
const aborted = () => new ExtractError('aborted', 'Décompression interrompue.');

export async function extractZip({ zipPath, destDir, layout, signal, onProgress }: ExtractOptions): Promise<{ root: string }> {
  const staging = layout === 'build' ? join(destDir, '.saturnfn', 'extracting') : destDir + '.extracting';
  let zip: ZipFile | undefined;
  try {
    zip = await openZip(zipPath);
    let entries: Entry[];
    try { entries = (await readEntries(zip)).filter(entry => !skipped(entry.fileName)); }
    catch (error) { throw new ExtractError('invalid', `Archive invalide : ${(error as Error).message}`); }
    const tops = new Set(entries.map(entry => entry.fileName.split('/')[0]));
    const singleRoot = layout === 'build' && tops.size === 1 && entries.every(entry => entry.fileName.includes('/')) ? [...tops][0] : null;
    const final = layout === 'flat' ? destDir : join(destDir, singleRoot ?? BUILD_VERSION);
    if (existsSync(final)) throw new ExtractError('exists', `Le dossier ${final} existe déjà.`);

    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    const total = entries.filter(entry => !entry.fileName.endsWith('/')).reduce((sum, entry) => sum + entry.uncompressedSize, 0);
    let done = 0, last = 0;
    const report = (force = false) => {
      const now = Date.now();
      if (!onProgress || (!force && last !== 0 && now - last < 100)) return;
      last = now; onProgress({ done, total });
    };

    for (const entry of entries) {
      if (signal?.aborted) throw aborted();
      const target = resolve(staging, entry.fileName);
      if (!inside(staging, target)) throw invalid(entry.fileName);
      if (entry.fileName.endsWith('/')) { mkdirSync(target, { recursive: true }); continue; }
      mkdirSync(dirname(target), { recursive: true });
      if (isSymlink(entry)) {
        const link = (await readAll(zip, entry)).toString('utf8');
        if (isAbsolute(link) || !inside(staging, resolve(dirname(target), link))) throw invalid(entry.fileName);
        symlinkSync(link, target);
        done += entry.uncompressedSize; report();
        continue;
      }
      const counter = new Transform({ transform(chunk: Buffer, _encoding, callback) { done += chunk.length; report(); callback(null, chunk); } });
      try { await pipeline(await openStream(zip, entry), counter, createWriteStream(target), { signal }); }
      catch (error) { if (signal?.aborted) throw aborted(); throw error; }
      const mode = unixMode(entry) & 0o777;
      if (mode) chmodSync(target, mode);
    }
    report(true);
    if (signal?.aborted) throw aborted();
    zip.close(); zip = undefined;
    mkdirSync(dirname(final), { recursive: true });
    renameSync(singleRoot ? join(staging, singleRoot) : staging, final);
    rmSync(staging, { recursive: true, force: true });
    if (layout === 'build') rmSync(join(destDir, '.saturnfn', 'extracting'), { recursive: true, force: true });
    return { root: final };
  } finally {
    zip?.close();
  }
}

/** Each file extractZip would write, with `file:<sha256>` of its content or `link:<target>` for a symbolic link. */
export async function zipFileDigests(zipPath: string): Promise<Map<string, string>> {
  const zip = await openZip(zipPath);
  try {
    const digests = new Map<string, string>();
    for (const entry of await readEntries(zip)) {
      if (skipped(entry.fileName) || entry.fileName.endsWith('/')) continue;
      const data = await readAll(zip, entry);
      digests.set(entry.fileName, isSymlink(entry) ? `link:${data.toString('utf8')}` : `file:${createHash('sha256').update(data).digest('hex')}`);
    }
    return digests;
  } finally { zip.close(); }
}

export async function readZipEntry(zipPath: string, name: string): Promise<Buffer | null> {
  const zip = await openZip(zipPath);
  try {
    const entry = (await readEntries(zip)).find(candidate => candidate.fileName === name);
    return entry ? await readAll(zip, entry) : null;
  } finally { zip.close(); }
}
