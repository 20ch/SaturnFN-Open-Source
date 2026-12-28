import { missingBuild } from '@/lib/missing-build';
import { LITE_ROOT } from '@shared/lite';
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { BUILD_VERSION, CLIENT_EXECUTABLE, CLIENT_UUID } from '@shared/constants';
import { readMachOUuid, validateBuild } from '../src/main/build';
import { makeFat, makeMachO } from './helpers/macho';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fakeBuild(paks = 44, uuid = CLIENT_UUID) {
  const base = mkdtempSync(join(tmpdir(), 'saturn-build-')); dirs.push(base);
  const disk = join(base, 'Mon Disque'), root = join(disk, BUILD_VERSION), pakDir = join(root, 'FortniteGame/Content/Paks');
  mkdirSync(pakDir, { recursive: true });
  for (let i = 0; i < paks; i++) writeFileSync(join(pakDir, `pakchunk${i}-Mac.pak`), '');
  for (let i = 0; i < 44; i++) writeFileSync(join(pakDir, `._pakchunk${i}-Mac.pak`), 'appledouble');
  mkdirSync(dirname(join(root, CLIENT_EXECUTABLE)), { recursive: true });
  writeFileSync(join(root, CLIENT_EXECUTABLE), makeMachO(uuid));
  return { base, disk, root };
}

test('accepts a build on a path with spaces, ignoring AppleDouble files', async () => {
  const { root } = fakeBuild();
  expect(await validateBuild(root)).toEqual({ ok: true, root });
});

test('finds the build from its parent folder or from FortniteGame', async () => {
  const { disk, root } = fakeBuild();
  expect(await validateBuild(disk)).toEqual({ ok: true, root });
  expect(await validateBuild(join(root, 'FortniteGame'))).toEqual({ ok: true, root });
});

test('reports missing or extra paks precisely', async () => {
  expect(await validateBuild(fakeBuild(43).root)).toEqual({ ok: false, reason: 'Il manque 1 pak sur 44 dans FortniteGame/Content/Paks.' });
  expect(await validateBuild(fakeBuild(41).root)).toEqual({ ok: false, reason: 'Il manque 3 paks sur 44 dans FortniteGame/Content/Paks.' });
  expect(await validateBuild(fakeBuild(45).root)).toEqual({ ok: false, reason: 'Ce dossier contient 45 paks au lieu de 44 : ce n’est pas le build 13.40 Mac.' });
});

test('rejects a missing executable, another build and an empty folder', async () => {
  const missing = fakeBuild(); unlinkSync(join(missing.root, CLIENT_EXECUTABLE));
  expect(await validateBuild(missing.root)).toEqual({ ok: false, reason: 'L’exécutable du jeu est introuvable : ce n’est pas un build Mac.' });
  expect(await validateBuild(fakeBuild(44, '00000000-0000-0000-0000-000000000000').root))
    .toEqual({ ok: false, reason: 'Ce n’est pas le build 13.40 Mac (CL 14190742).' });
  const empty = mkdtempSync(join(tmpdir(), 'saturn-empty-')); dirs.push(empty);
  expect(await validateBuild(empty)).toEqual({ ok: false, reason: 'Ce dossier ne contient pas de build Fortnite (dossier FortniteGame introuvable).' });
});

test('reads the x86_64 slice of a universal binary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'saturn-fat-')); dirs.push(dir);
  const file = join(dir, 'fat');
  writeFileSync(file, makeFat([{ cpuType: 0x0100000c, data: makeMachO('11111111-1111-1111-1111-111111111111') },
    { cpuType: 0x01000007, data: makeMachO(CLIENT_UUID) }]));
  expect(await readMachOUuid(file)).toBe(CLIENT_UUID);
});

const realBuild = '/Volumes/ExampleDrive/13.40-CL-14190742-Mac';
test.skipIf(!existsSync(realBuild))('accepts the real 13.40 build when its drive is plugged in', async () => {
  expect(await validateBuild(realBuild)).toEqual({ ok: true, root: realBuild });
});

test('a saved build can disappear and return at the same path without resetting settings', async () => {
  const { root, disk } = fakeBuild();
  expect(await missingBuild(root, validateBuild)).toBe(false);
  const executable = join(root, CLIENT_EXECUTABLE);
  unlinkSync(executable);
  expect(await missingBuild(root, validateBuild)).toBe(true);
  writeFileSync(executable, makeMachO(CLIENT_UUID));
  expect(await missingBuild(root, validateBuild)).toBe(false);
  rmSync(disk, { recursive: true });
  expect(await missingBuild(root, validateBuild)).toBe(true);
});

test('checking installation never mounts Lite, and an unreadable folder offers recovery', async () => {
  let calls = 0;
  const unavailable = async () => { calls++; throw new Error('unavailable'); };
  expect(await missingBuild(LITE_ROOT, unavailable)).toBe(false);
  expect(calls).toBe(0);
  expect(await missingBuild('/Volumes/Disconnected', unavailable)).toBe(true);
});
