import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { LITE_FOLDER, LITE_SIZE, type LiteTask } from '@shared/lite';
import type { TaskProgress } from '@shared/types';
import type { downloadFile } from './download';
import { LITE_FILES, LITE_REVISION } from './lite-files';

export const LITE_ORIGIN = 'https://saturnfn.invalid';
const prefix = `${LITE_ORIGIN}/lite/${LITE_REVISION}/`;
type Report = (p: Omit<TaskProgress, 'task'>) => void;

export function liteFetch(token: string, request = fetch): typeof fetch {
  return async (input, options) => {
    if (typeof input !== 'string' || !LITE_FILES.some(f => input === prefix + f.name)) throw new Error('Adresse Lite invalide.');
    const headers = new Headers(options?.headers);
    headers.set('Authorization', 'Bearer ' + token);
    return request(input, { ...options, headers, redirect: 'error' });
  };
}

function safeFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error(`Fichier Lite non valide (${path}).`);
  return stat;
}

function directory(task: LiteTask) {
  if (!isAbsolute(task.dir) || !existsSync(task.dir)) throw new Error('Rebranche le disque Lite ou choisis un dossier existant.');
  const root = realpathSync(task.dir);
  if (task.mode === 'import') return existsSync(join(root, 'images')) ? realpathSync(join(root, 'images')) : root;
  let current = root;
  for (const segment of [LITE_FOLDER, 'images']) {
    current = join(current, segment);
    if (!lstatSync(current, { throwIfNoEntry: false })) mkdirSync(current);
    if (!lstatSync(current).isDirectory()) throw new Error('Dossier Lite invalide.');
  }
  return current;
}

type Options = {
  task: LiteTask; signal: AbortSignal; report: Report; cache: string;
  download: typeof downloadFile; freeSpace: (dir: string) => Promise<number>; fetchImpl?: typeof fetch;
};

/** Cache only checksums already established on this Mac. Nothing supplied by the import folder is run. */
export async function ensureLite({ task, signal, report, cache, download, freeSpace, fetchImpl }: Options) {
  const dir = directory(task);
  const importing = task.mode === 'import';
  const items = LITE_FILES.map(file => {
    const dest = join(dir, file.name);
    const existing = safeFile(dest);
    if ((importing || existing) && existing?.size !== file.size) throw new Error(`Fichier Lite absent ou incomplet (${file.name}).`);
    const partial = !importing && !existing ? safeFile(dest + '.part')?.size ?? 0 : 0;
    return { ...file, dest, existing, partial: Math.min(partial, file.size) };
  });
  const needed = items.reduce((sum, f) => sum + (f.existing ? 0 : f.size - f.partial), 0);
  if (needed && await freeSpace(dir) < needed + 128 * 1024 ** 2)
    throw new Error(`Espace insuffisant pour Lite. Prévois encore ${Math.ceil((needed + 128 * 1024 ** 2) / 1e9)} Go.`);
  let checked: Record<string, string> = {};
  try {
    const previous = JSON.parse(readFileSync(cache, 'utf8'));
    if (previous?.dir === dir && previous.files && typeof previous.files === 'object') checked = previous.files;
  } catch { /* first import */ }
  let completed = 0;
  const tick = (bytes: number, speed = 0) => {
    const done = completed + bytes;
    report({ lite: task, state: 'running', done, total: LITE_SIZE, bytesPerSecond: speed,
      etaSeconds: speed ? (LITE_SIZE - done) / speed : null });
  };
  for (const { name, dest, sha256, size, existing } of items) {
    signal.throwIfAborted();
    const stamp = () => {
      const file = safeFile(dest);
      if (file?.size !== size) throw new Error(`Fichier Lite modifié (${name}).`);
      return [sha256, file.ino, file.mtimeMs, file.ctimeMs].join('/');
    };
    if (existing) {
      const before = stamp();
      if (checked[name] !== before) {
        const hash = createHash('sha256');
        let bytes = 0, last = 0;
        for await (const chunk of createReadStream(dest, { highWaterMark: 4 * 1024 ** 2, signal })) {
          hash.update(chunk); bytes += chunk.length;
          if (Date.now() - last > 250) { tick(bytes); last = Date.now(); }
        }
        if (hash.digest('hex') !== sha256 || before !== stamp()) throw new Error(`Le fichier ${name} ne correspond pas à la version Lite. Il a été conservé.`);
      }
    } else {
      if (!fetchImpl) throw new Error('Connecte-toi à SaturnFN pour télécharger Lite.');
      await download({ url: prefix + name, dest, size, sha256, signal, fetchImpl,
        onProgress: p => tick(p.done, p.bytesPerSecond) });
    }
    checked[name] = stamp();
    writeFileSync(cache + '.tmp', JSON.stringify({ dir, files: checked }), { mode: 0o600 });
    renameSync(cache + '.tmp', cache);
    completed += size;
    tick(0);
  }
  signal.throwIfAborted();
  return dir;
}
