import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import { BUBBLE_WRAP_FILES, syncBubbleWrapBuilds } from '../src/main/bubble-wrap';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, linkSync: vi.fn(actual.linkSync) };
});

const roots: string[] = [];
const bundled = resolve(import.meta.dirname, '../resources/bubble-wrap');
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'saturn-bubble-')); roots.push(root);
  const saved = join(root, 'Saved/Lobby'), resourceDir = join(root, 'resources');
  const paks = join(saved, 'Runtime/FortniteGame/Content/Paks');
  mkdirSync(resourceDir, { recursive: true });
  for (const asset of BUBBLE_WRAP_FILES) copyFileSync(join(bundled, asset.name), join(resourceDir, asset.name));
  const sync = (enabled: boolean) => syncBubbleWrapBuilds({ saved, resourceDir, enabled });
  return { root, saved, resourceDir, paks, sync };
}

test('the provided pair can be enabled, reused, then removed without touching original or unrelated paks', () => {
  const { root, paks, sync } = setup();
  const original = join(root, 'imported/FortniteGame/Content/Paks');
  mkdirSync(original, { recursive: true });
  writeFileSync(join(original, 'pakchunk0-Mac.pak'), 'original build');
  sync(true);
  symlinkSync(join(original, 'pakchunk0-Mac.pak'), join(paks, 'pakchunk0-Mac.pak'));
  const inode = lstatSync(join(paks, BUBBLE_WRAP_FILES[0].name)).ino;
  sync(true);
  expect(lstatSync(join(paks, BUBBLE_WRAP_FILES[0].name)).ino).toBe(inode);
  for (const asset of BUBBLE_WRAP_FILES) expect(readFileSync(join(paks, asset.name)).equals(readFileSync(join(bundled, asset.name)))).toBe(true);
  sync(false);
  sync(false);
  expect(readdirSync(paks)).toEqual(['pakchunk0-Mac.pak']);
  expect(readFileSync(join(original, 'pakchunk0-Mac.pak'), 'utf8')).toBe('original build');
  expect(readdirSync(original)).toEqual(['pakchunk0-Mac.pak']);
});

test('disabling before the first launch creates no runtime and needs no bundled resources', () => {
  const { saved, resourceDir, sync } = setup();
  rmSync(resourceDir, { recursive: true });
  sync(false);
  expect(existsSync(saved)).toBe(false);
});

test('the real engine mirror preserves the optional pair and its removal keeps the original pak links', () => {
  const { root, saved, paks, sync } = setup();
  const build = join(root, 'imported'), game = join(build, 'FortniteGame');
  const files = ['Content/Paks/pakchunk0-Mac.pak', 'Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/Info.plist',
    'Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/PkgInfo',
    'Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping'];
  for (const file of files) {
    mkdirSync(dirname(join(game, file)), { recursive: true });
    writeFileSync(join(game, file), file);
  }
  const { prepareRuntime } = createRequire(import.meta.url)('../../Tools/Lobby/runtime.js');
  sync(true);
  prepareRuntime(build, saved);
  expect(readdirSync(paks).sort()).toEqual(['pakchunk0-Mac.pak', ...BUBBLE_WRAP_FILES.map(asset => asset.name)].sort());
  expect(lstatSync(join(paks, 'pakchunk0-Mac.pak')).isSymbolicLink()).toBe(true);
  sync(false);
  prepareRuntime(build, saved);
  expect(readdirSync(paks)).toEqual(['pakchunk0-Mac.pak']);
  expect(lstatSync(join(paks, 'pakchunk0-Mac.pak')).isSymbolicLink()).toBe(true);
  expect(readdirSync(join(game, 'Content/Paks'))).toEqual(['pakchunk0-Mac.pak']);
  expect(readFileSync(join(game, 'Content/Paks/pakchunk0-Mac.pak'), 'utf8')).toBe(files[0]);
});

test.each(['missing', 'corrupt'])('a %s signature stops installation before either asset appears', kind => {
  const { saved, resourceDir, sync } = setup();
  const signature = join(resourceDir, BUBBLE_WRAP_FILES[1].name);
  if (kind === 'missing') rmSync(signature);
  else {
    const data = readFileSync(signature); data[100] ^= 1; writeFileSync(signature, data);
  }
  expect(() => sync(true)).toThrow('Fichier bubble wrap absent ou invalide');
  expect(existsSync(saved)).toBe(false);
});

test('invalid bundled data leaves an already installed pair untouched', () => {
  const { paks, resourceDir, sync } = setup();
  sync(true);
  writeFileSync(join(resourceDir, BUBBLE_WRAP_FILES[1].name), 'damaged');
  expect(() => sync(true)).toThrow('Fichier bubble wrap absent ou invalide');
  for (const asset of BUBBLE_WRAP_FILES) expect(readFileSync(join(paks, asset.name)).equals(readFileSync(join(bundled, asset.name)))).toBe(true);
  sync(false);
  expect(readdirSync(paks)).toEqual([]);
});

test.each([true, false])('unexpected same-name files survive an attempted %s toggle', enabled => {
  const { paks, sync } = setup();
  sync(true);
  writeFileSync(join(paks, BUBBLE_WRAP_FILES[1].name), 'belongs to someone else');
  expect(() => sync(enabled)).toThrow('Un fichier de constructions inattendu');
  expect(readFileSync(join(paks, BUBBLE_WRAP_FILES[1].name), 'utf8')).toBe('belongs to someone else');
  expect(existsSync(join(paks, BUBBLE_WRAP_FILES[0].name))).toBe(true);
});

test.each(['Runtime', 'Runtime/FortniteGame', 'Runtime/FortniteGame/Content', 'Runtime/FortniteGame/Content/Paks'])('a symlink at %s cannot redirect writes into the source build', part => {
  const { root, saved, sync } = setup();
  const imported = join(root, 'imported'), destination = join(saved, part);
  mkdirSync(imported, { recursive: true });
  mkdirSync(resolve(destination, '..'), { recursive: true });
  symlinkSync(imported, destination);
  expect(() => sync(true)).toThrow('Dossier de constructions non sûr');
  expect(() => sync(false)).toThrow('Dossier de constructions non sûr');
  expect(readdirSync(imported)).toEqual([]);
});

test.each([true, false])('a same-name asset symlink survives and blocks the %s toggle', enabled => {
  const { paks, resourceDir, sync } = setup();
  mkdirSync(paks, { recursive: true });
  const asset = BUBBLE_WRAP_FILES[0];
  symlinkSync(join(resourceDir, asset.name), join(paks, asset.name));
  expect(() => sync(enabled)).toThrow('Un fichier de constructions inattendu');
  expect(lstatSync(join(paks, asset.name)).isSymbolicLink()).toBe(true);
  expect(existsSync(join(paks, BUBBLE_WRAP_FILES[1].name))).toBe(false);
});

test('an interrupted staging directory is reclaimed without removing unknown contents', () => {
  const { paks, sync } = setup();
  mkdirSync(paks, { recursive: true });
  const interrupted = join(paks, '.saturnfn-bubble-wrap-interrupted');
  mkdirSync(interrupted);
  writeFileSync(join(interrupted, BUBBLE_WRAP_FILES[0].name), 'partial file');
  sync(false);
  expect(existsSync(interrupted)).toBe(false);
  mkdirSync(interrupted);
  writeFileSync(join(interrupted, 'unrelated.txt'), 'keep');
  expect(() => sync(false)).toThrow('Un fichier de constructions inattendu');
  expect(readFileSync(join(interrupted, 'unrelated.txt'), 'utf8')).toBe('keep');
});

test('a publication failure removes newly published files so a retry can install the complete pair', () => {
  const { paks, sync } = setup();
  const realLink: typeof fs.linkSync = createRequire(import.meta.url)('node:fs').linkSync;
  vi.mocked(fs.linkSync).mockImplementation((source, destination) => {
    if (String(destination).endsWith('.sig')) throw new Error('disk failure');
    return realLink(source, destination);
  });
  expect(() => sync(true)).toThrow('disk failure');
  expect(readdirSync(paks)).toEqual([]);
  vi.mocked(fs.linkSync).mockImplementation(realLink);
  sync(true);
  expect(readdirSync(paks).sort()).toEqual(BUBBLE_WRAP_FILES.map(asset => asset.name).sort());
});
