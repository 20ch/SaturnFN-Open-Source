import { createHash, type Hash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, truncateSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export class DownloadError extends Error {
  constructor(readonly code: 'checksum' | 'http' | 'network' | 'aborted' | 'io', message: string) { super(message); }
}
/** `verifying`: the bytes already on disk are being re-read to resume the checksum. */
export type DownloadProgress = { done: number; total: number; bytesPerSecond: number; etaSeconds: number | null; verifying?: boolean };
export type DownloadOptions = { url: string; dest: string; /** Omitted when unknown: Content-Length sets the total and only the hash is checked. */ size?: number;
  /** Omitted for an archive nobody published a hash for (the FortForge build): the length is checked here and the caller validates what it unpacks. */
  sha256?: string;
  signal?: AbortSignal; onProgress?: (p: DownloadProgress) => void; retries?: number; retryDelayMs?: (attempt: number) => number;
  fetchImpl?: typeof fetch };

/** A failure worth another attempt from the bytes already on disk (network drop, 5xx); `progressed` resets the retry count. */
class Retryable extends Error { constructor(message: string, readonly progressed = false) { super(message); } }
/** The checksum of the .part, kept across retries so a drop does not mean re-reading tens of gigabytes. */
type HashState = { hash: Hash; bytes: number };

const IO_CODES = new Set(['ENOSPC', 'EIO', 'EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR', 'EDQUOT']);
const sizeOf = (file: string) => existsSync(file) ? statSync(file).size : 0;
function aborted() { return new DownloadError('aborted', 'Téléchargement en pause.'); }
function ioError(error: NodeJS.ErrnoException) {
  return new DownloadError('io', error.code === 'ENOSPC' || error.code === 'EDQUOT'
    ? 'Le disque est plein : libère de l’espace, puis reprends le téléchargement.'
    : `Impossible d’écrire le fichier sur le disque (${error.code}). Vérifie que le disque est branché, puis reprends le téléchargement.`);
}
async function fileHash(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(aborted()); };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Smooths speed over the last 3 s and throttles reports to one every 250 ms. */
function progressReporter(onProgress?: (p: DownloadProgress) => void) {
  const samples: Array<[number, number]> = [];
  let last = 0;
  return (done: number, total: number, force = false, verifying = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (verifying) { if (force || now - last >= 250) { last = now; onProgress({ done, total, bytesPerSecond: 0, etaSeconds: null, verifying }); } return; }
    samples.push([now, done]);
    while (samples.length > 1 && now - samples[0][0] > 3000) samples.shift();
    if (!force && now - last < 250) return;
    last = now;
    const [t0, d0] = samples[0];
    const bytesPerSecond = now > t0 ? Math.max(0, ((done - d0) * 1000) / (now - t0)) : 0;
    onProgress({ done, total, bytesPerSecond, etaSeconds: bytesPerSecond > 0 ? (total - done) / bytesPerSecond : null });
  };
}
type Report = ReturnType<typeof progressReporter>;

/** Brings `state` up to the .part's current bytes, re-reading it only when the two disagree. */
async function syncHash(state: HashState, part: string, offset: number, total: number | undefined, report: Report, signal?: AbortSignal, hashed = true) {
  if (state.bytes === offset) return;
  if (!hashed) { state.bytes = offset; return; } // Nothing to compare the hash with: re-reading tens of gigabytes would be wasted.
  state.hash = createHash('sha256'); state.bytes = 0;
  if (!offset) return;
  for await (const chunk of createReadStream(part, { end: offset - 1 })) {
    if (signal?.aborted) throw aborted();
    state.hash.update(chunk as Buffer); state.bytes += (chunk as Buffer).length;
    report(state.bytes, total ?? offset, false, true);
  }
}

async function attempt(options: DownloadOptions, part: string, report: Report, state: HashState) {
  const { url, size, signal, fetchImpl = fetch } = options;
  let offset = sizeOf(part), total = size;
  if (size !== undefined && offset > size) { truncateSync(part, 0); offset = 0; }
  await syncHash(state, part, offset, total, report, signal, options.sha256 !== undefined);
  if (size === undefined || offset < size) {
    let response: Response;
    try { response = await fetchImpl(url, { headers: offset ? { Range: `bytes=${offset}-` } : {}, signal }); }
    catch (error) { if (signal?.aborted) throw aborted(); throw new Retryable(String(error)); }
    if (response.status === 416 && offset > 0 && (size === undefined || offset === size)) {
      total = offset; // Already complete.
    } else if (response.status === 200 || response.status === 206) {
      if (response.status === 200 && offset > 0) { offset = 0; state.hash = createHash('sha256'); state.bytes = 0; } // Range ignored: restart.
      if (total === undefined) {
        const length = Number(response.headers.get('content-length'));
        total = Number.isFinite(length) && length > 0 ? offset + length : undefined;
      }
      if (!response.body) throw new Retryable('empty body');
      let done = offset;
      const count = new Transform({ transform(chunk: Buffer, _encoding, callback) {
        state.hash.update(chunk); state.bytes += chunk.length; done += chunk.length;
        report(done, total ?? done); callback(null, chunk);
      } });
      try {
        await pipeline(Readable.fromWeb(response.body as any), count, createWriteStream(part, { flags: offset ? 'a' : 'w' }));
      } catch (error) {
        if (signal?.aborted) throw aborted();
        if (IO_CODES.has((error as NodeJS.ErrnoException).code ?? '')) throw ioError(error as NodeJS.ErrnoException);
        throw new Retryable(String(error), done > offset);
      }
      if (total !== undefined && done !== total) throw new Retryable(`incomplete: ${done}/${total}`, done > offset);
      total = done;
    } else if (response.status === 416 || response.status >= 500) {
      if (response.status === 416) { truncateSync(part, 0); state.hash = createHash('sha256'); state.bytes = 0; }
      throw new Retryable(`HTTP ${response.status}`);
    } else {
      throw new DownloadError('http', `Le téléchargement a été refusé (HTTP ${response.status}).`);
    }
  }
  total ??= sizeOf(part);
  report(total, total, true);
  if (sizeOf(part) !== total || state.bytes !== total || (options.sha256 !== undefined && state.hash.digest('hex') !== options.sha256)) {
    rmSync(part, { force: true });
    throw new DownloadError('checksum', 'Fichier corrompu, recommence le téléchargement.');
  }
}

export async function downloadFile(options: DownloadOptions): Promise<void> {
  const { dest, size, sha256, signal, retries = 5, retryDelayMs = n => Math.min(30_000, 2000 * 2 ** n) } = options;
  const part = dest + '.part';
  try { mkdirSync(dirname(dest), { recursive: true }); } catch (error) { throw ioError(error as NodeJS.ErrnoException); }
  if (existsSync(dest)) {
    if ((size === undefined || sizeOf(dest) === size) && (sha256 === undefined || await fileHash(dest) === sha256)) return;
    rmSync(dest, { force: true });
  }
  const report = progressReporter(options.onProgress);
  const state: HashState = { hash: createHash('sha256'), bytes: -1 };
  for (let tries = 0; ; tries++) {
    if (signal?.aborted) throw aborted();
    try { await attempt(options, part, report, state); break; }
    catch (error) {
      if (!(error instanceof Retryable)) throw error;
      if (error.progressed) tries = 0;
      if (tries >= retries) throw new DownloadError('network', 'Le téléchargement a échoué : vérifie ta connexion puis réessaie.');
      await wait(retryDelayMs(tries), signal);
    }
  }
  renameSync(part, dest);
}
