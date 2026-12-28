import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, test, vi } from 'vitest';
import { LITE_FOLDER } from '@shared/lite';
import { ensureLite, liteFetch } from '../src/main/lite';
import { downloadFile } from '../src/main/download';

vi.mock('../src/main/lite-files', () => ({
  LITE_REVISION: '13.40-r2',
  LITE_FILES: ['first.dmg', 'last.dmg'].map(name => ({ name, size: name.length,
    sha256: createHash('sha256').update(name).digest('hex') })),
}));
const temp: string[] = [];
afterEach(() => { for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'saturn-lite-')));
  temp.push(dir);
  const images = join(dir, LITE_FOLDER, 'images');
  mkdirSync(images, { recursive: true });
  const report = vi.fn();
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const name = url.split('/').pop()!;
    const offset = Number(new Headers(init.headers).get('Range')?.match(/\d+/)?.[0] ?? 0);
    return new Response(name.slice(offset), { status: offset ? 206 : 200 });
  });
  const opts = { task: { dir, mode: 'download' as const }, report, signal: new AbortController().signal,
    cache: join(dir, 'cache.json'), download: downloadFile, freeSpace: async () => 1e9,
    fetchImpl: liteFetch('test-session', fetcher as unknown as typeof fetch) };
  return { opts, dir, images, fetcher };
}

test('Lite resumes only missing image bytes on the selected volume and authenticates only the published URLs', async () => {
  const { opts, images, fetcher } = setup();
  writeFileSync(join(images, 'first.dmg'), 'first.dmg');
  writeFileSync(join(images, 'last.dmg.part'), 'la');
  expect(await ensureLite(opts)).toBe(images);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url, request] = fetcher.mock.calls[0];
  expect(url).toBe('https://saturnfn.invalid/lite/13.40-r2/last.dmg');
  expect(request.redirect).toBe('error');
  const headers = new Headers(request.headers);
  expect(headers.get('Authorization')).toBe('Bearer test-session');
  expect(headers.get('Range')).toBe('bytes=2-');
  expect(readFileSync(join(images, 'last.dmg'), 'utf8')).toBe('last.dmg');
  expect(existsSync(join(images, 'last.dmg.part'))).toBe(false);
  await expect(opts.fetchImpl('https://elsewhere.test/last.dmg')).rejects.toThrow('Adresse Lite');
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('local import accepts either folder, verifies even same-size damage, never downloads or deletes', async () => {
  const { opts, images, dir, fetcher } = setup();
  const task = { dir: join(dir, LITE_FOLDER), mode: 'import' as const };
  await expect(ensureLite({ ...opts, task })).rejects.toThrow('absent');
  for (const name of ['first.dmg', 'last.dmg']) writeFileSync(join(images, name), name);
  expect(await ensureLite({ ...opts, task })).toBe(images);
  expect(await ensureLite({ ...opts, task: { ...task, dir: images } })).toBe(images);
  rmSync(join(images, 'last.dmg'));
  writeFileSync(join(images, 'last.dmg'), 'bad!.dmg');
  await expect(ensureLite({ ...opts, task })).rejects.toThrow('ne correspond pas');
  expect(readFileSync(join(images, 'last.dmg'), 'utf8')).toBe('bad!.dmg');
  expect(fetcher).not.toHaveBeenCalled();
});

test('Lite refuses symlinked .part files, insufficient disk space and cancelled jobs before downloading', async () => {
  const { opts, dir, images, fetcher } = setup();
  await expect(ensureLite({ ...opts, freeSpace: async () => 1 })).rejects.toThrow('Espace insuffisant');
  await expect(ensureLite({ ...opts, signal: AbortSignal.abort() })).rejects.toThrow();
  symlinkSync(join(dir, 'untouched'), join(images, 'last.dmg.part'));
  await expect(ensureLite(opts)).rejects.toThrow('non valide');
  expect(fetcher).not.toHaveBeenCalled();
});
