import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ExtractError, extractZip, readZipEntry } from '../src/main/extract';
import { makeZip } from './helpers/zip';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function workspace(entries: Parameters<typeof makeZip>[0]) {
  const dir = mkdtempSync(join(tmpdir(), 'saturn-extract-')); dirs.push(dir);
  const zipPath = join(dir, 'archive.zip');
  writeFileSync(zipPath, makeZip(entries));
  return { dir, zipPath, dest: join(dir, 'dest') };
}

test('layout build moves the single root folder into destDir', async () => {
  const { zipPath, dest } = workspace([
    { name: 'Build/' }, { name: 'Build/a.txt', data: Buffer.from('a') }, { name: 'Build/sub/b.txt', data: Buffer.from('bb') },
    { name: 'Build/._a.txt', data: Buffer.from('junk') }, { name: '__MACOSX/Build/x', data: Buffer.from('x') },
  ]);
  const progress: Array<{ done: number; total: number }> = [];
  expect(await extractZip({ zipPath, destDir: dest, layout: 'build', onProgress: p => progress.push(p) })).toEqual({ root: join(dest, 'Build') });
  expect(readFileSync(join(dest, 'Build/a.txt'), 'utf8')).toBe('a');
  expect(readFileSync(join(dest, 'Build/sub/b.txt'), 'utf8')).toBe('bb');
  expect(existsSync(join(dest, 'Build/._a.txt'))).toBe(false);
  expect(existsSync(join(dest, '__MACOSX'))).toBe(false);
  expect(progress.at(-1)).toEqual({ done: 3, total: 3 });
  expect(existsSync(join(dest, '.saturnfn/extracting'))).toBe(false);
});

test('keeps the executable bit and symlinks', async () => {
  const { zipPath, dest } = workspace([
    { name: 'Build/bin', data: Buffer.from('#!/bin/sh\n'), mode: 0o100755 },
    { name: 'Build/A/file', data: Buffer.from('f') },
    { name: 'Build/Current', data: Buffer.from('A'), mode: 0o120777 },
  ]);
  await extractZip({ zipPath, destDir: dest, layout: 'build' });
  expect(lstatSync(join(dest, 'Build/bin')).mode & 0o777).toBe(0o755);
  expect(readlinkSync(join(dest, 'Build/Current'))).toBe('A');
  expect(readFileSync(join(dest, 'Build/Current/file'), 'utf8')).toBe('f');
});

test('rejects entries and links that leave the folder', async () => {
  const escape = workspace([{ name: 'Build/ok', data: Buffer.from('1') }, { name: 'Build/../../evil.txt', data: Buffer.from('x') }]);
  const error = await extractZip({ zipPath: escape.zipPath, destDir: escape.dest, layout: 'build' }).catch(e => e);
  expect(error).toBeInstanceOf(ExtractError);
  expect(error.code).toBe('invalid');
  expect(existsSync(join(escape.dir, 'evil.txt'))).toBe(false);
  const link = workspace([{ name: 'Build/link', data: Buffer.from('/etc'), mode: 0o120777 }]);
  expect((await extractZip({ zipPath: link.zipPath, destDir: link.dest, layout: 'build' }).catch(e => e)).code).toBe('invalid');
  const climb = workspace([{ name: 'Build/link', data: Buffer.from('../../..'), mode: 0o120777 }]);
  expect((await extractZip({ zipPath: climb.zipPath, destDir: climb.dest, layout: 'build' }).catch(e => e)).code).toBe('invalid');
});

test('layout flat puts the archive contents directly in destDir', async () => {
  const { zipPath, dest } = workspace([{ name: 'Tools/x.js', data: Buffer.from('x') }, { name: 'engine.json', data: Buffer.from('{}') }]);
  expect(await extractZip({ zipPath, destDir: dest, layout: 'flat' })).toEqual({ root: dest });
  expect(readdirSync(dest).sort()).toEqual(['Tools', 'engine.json']);
});

test('an interrupted extraction leaves no build behind and the next one succeeds', async () => {
  const entries = Array.from({ length: 6 }, (_, i) => ({ name: `Build/f${i}`, data: Buffer.alloc(64 * 1024, i) }));
  const { zipPath, dest } = workspace(entries);
  const controller = new AbortController();
  const error = await extractZip({ zipPath, destDir: dest, layout: 'build', signal: controller.signal,
    onProgress: () => controller.abort() }).catch(e => e);
  expect(error).toBeInstanceOf(ExtractError);
  expect(error.code).toBe('aborted');
  expect(existsSync(join(dest, 'Build'))).toBe(false);
  expect(await extractZip({ zipPath, destDir: dest, layout: 'build' })).toEqual({ root: join(dest, 'Build') });
  expect(readdirSync(join(dest, 'Build'))).toHaveLength(6);
});

test('refuses to overwrite an existing build folder', async () => {
  const { zipPath, dest } = workspace([{ name: 'Build/a', data: Buffer.from('a') }]);
  mkdirSync(join(dest, 'Build'), { recursive: true });
  expect((await extractZip({ zipPath, destDir: dest, layout: 'build' }).catch(e => e)).code).toBe('exists');
});

test('readZipEntry returns one entry or null', async () => {
  const { zipPath } = workspace([{ name: 'engine.json', data: Buffer.from('{"version":"1"}') }, { name: 'Tools/x.js', data: Buffer.from('x') }]);
  expect((await readZipEntry(zipPath, 'engine.json'))?.toString()).toBe('{"version":"1"}');
  expect(await readZipEntry(zipPath, 'missing.json')).toBeNull();
});
