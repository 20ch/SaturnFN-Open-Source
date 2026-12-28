import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { engineChanges, ensureBundledEngine, installEngineZip, isNewerVersion, readEngineVersion } from '../src/main/engine';
import { makeZip } from './helpers/zip';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function workspace() { const dir = mkdtempSync(join(tmpdir(), 'saturn-engine-')); dirs.push(dir); return dir; }
function engineZip(dir: string, version: string, server = 'server', keys = 'keys') {
  const file = join(dir, `engine-${version}.zip`);
  writeFileSync(file, makeZip([
    { name: 'engine.json', data: Buffer.from(JSON.stringify({ version, commit: 'abc' })) },
    { name: 'Tools/Lobby/server.js', data: Buffer.from(server) },
    { name: 'Saved/Lobby/keys.json', data: Buffer.from(keys) },
  ]));
  return file;
}

test('installs an engine into an empty folder', async () => {
  const dir = workspace(), root = join(dir, 'engine');
  expect(await installEngineZip(engineZip(dir, '2026.10.16-a'), root)).toBe('2026.10.16-a');
  expect(readEngineVersion(root)).toBe('2026.10.16-a');
  expect(readFileSync(join(root, 'Tools/Lobby/server.js'), 'utf8')).toBe('server');
});

test('an update keeps the player data and replaces the engine files', async () => {
  const dir = workspace(), root = join(dir, 'engine');
  await installEngineZip(engineZip(dir, '2026.10.16-a'), root);
  writeFileSync(join(root, 'Saved/Lobby/profiles.json'), '{"p":1}');
  writeFileSync(join(root, 'Saved/Lobby/stats.json'), '{"s":1}');
  mkdirSync(join(root, 'Saved/Lobby/cloudstorage'));
  writeFileSync(join(root, 'Saved/Lobby/cloudstorage/ClientSettings.Sav'), 'settings');
  expect(await installEngineZip(engineZip(dir, '2026.10.17-b', 'server2', 'keys2'), root)).toBe('2026.10.17-b');
  expect(readFileSync(join(root, 'Saved/Lobby/profiles.json'), 'utf8')).toBe('{"p":1}');
  expect(readFileSync(join(root, 'Saved/Lobby/stats.json'), 'utf8')).toBe('{"s":1}');
  expect(readFileSync(join(root, 'Saved/Lobby/cloudstorage/ClientSettings.Sav'), 'utf8')).toBe('settings');
  expect(readFileSync(join(root, 'Saved/Lobby/keys.json'), 'utf8')).toBe('keys2');
  expect(readFileSync(join(root, 'Tools/Lobby/server.js'), 'utf8')).toBe('server2');
  expect(existsSync(root + '.new')).toBe(false);
  expect(existsSync(root + '.old')).toBe(false);
});

test('an engine update preserves the runtime link to the Lite build, even when the build links to another volume', async () => {
  const dir = workspace(), root = join(dir, 'engine'), runtime = join(root, 'Saved/Lobby/Runtime');
  const library = 'libEOSSDK-Mac-Shipping.dylib', source = join(dir, 'Compact', library);
  mkdirSync(runtime, { recursive: true });
  mkdirSync(join(dir, 'Compact'));
  writeFileSync(join(dir, library), 'library');
  symlinkSync(join(dir, library), source);
  symlinkSync(source, join(runtime, library));
  await installEngineZip(engineZip(dir, '2026.12.12-a'), root);
  expect(readlinkSync(join(runtime, library))).toBe(source);
});

test('a VPS-prepared engine update drops old build keys and catalogs while retaining player files', async () => {
  const dir = workspace(), root = join(dir, 'engine');
  await installEngineZip(engineZip(dir, '2026.10.16-a'), root);
  for (const file of ['cosmetics.json', 'cosmetic-metadata.json', 'build-report.json', 'bot-cosmetics.txt'])
    writeFileSync(join(root, 'Saved/Lobby', file), 'old generated data');
  writeFileSync(join(root, 'Saved/Lobby/profiles.json'), '{"Nova":1}');
  mkdirSync(join(root, 'Saved/Lobby/Runtime'));
  writeFileSync(join(root, 'Saved/Lobby/Runtime/client'), 'runtime');
  const file = join(dir, 'thin-engine.zip');
  writeFileSync(file, makeZip([
    { name: 'engine.json', data: Buffer.from(JSON.stringify({ version: '2026.10.19-b', runtime: { serverPreparedMatches: 1 } })) },
    { name: 'Tools/Lobby/launch.js', data: Buffer.from('thin launcher') },
  ]));
  await installEngineZip(file, root);
  for (const name of ['keys.json', 'cosmetics.json', 'cosmetic-metadata.json', 'build-report.json', 'bot-cosmetics.txt'])
    expect(existsSync(join(root, 'Saved/Lobby', name))).toBe(false);
  expect(readFileSync(join(root, 'Saved/Lobby/profiles.json'), 'utf8')).toBe('{"Nova":1}');
  expect(readFileSync(join(root, 'Saved/Lobby/Runtime/client'), 'utf8')).toBe('runtime');
});

test('the bundled engine is installed only when newer', async () => {
  const dir = workspace(), root = join(dir, 'engine');
  expect(await ensureBundledEngine(join(dir, 'missing.zip'), root)).toEqual({ version: null, installed: false });
  expect(await ensureBundledEngine(engineZip(dir, '2026.10.16-a'), root)).toEqual({ version: '2026.10.16-a', installed: true });
  expect(await ensureBundledEngine(engineZip(dir, '2026.10.16-a'), root)).toEqual({ version: '2026.10.16-a', installed: false });
  expect(await ensureBundledEngine(engineZip(dir, '2026.10.18-c'), root)).toEqual({ version: '2026.10.18-c', installed: true });
});

test('versions compare by date, and the repo engine is never replaced', () => {
  expect(isNewerVersion('2026.10.17-aaa', '2026.10.16-zzz')).toBe(true);
  expect(isNewerVersion('2026.10.16-a', '2026.10.16-a')).toBe(false);
  expect(isNewerVersion('x', null)).toBe(true);
  expect(isNewerVersion('2027.01.01-a', 'dev')).toBe(false);
});

test('a repo engine without engine.json reads as dev', () => {
  const dir = workspace();
  mkdirSync(join(dir, 'Tools/Lobby'), { recursive: true });
  expect(readEngineVersion(dir)).toBe('dev');
  expect(readEngineVersion(join(dir, 'missing'))).toBeNull();
});

test('engine versions carry the UTC time, so two releases on the same day are ordered', async () => {
  const { formatEngineVersion } = await import('../scripts/engine-version.mjs');
  const morning = formatEngineVersion(new Date('2026-10-16T09:30:05Z'), 'fffffff');
  const evening = formatEngineVersion(new Date('2026-10-16T18:02:00Z'), '0000000');
  expect(morning).toBe('2026.10.16.093005-fffffff');
  expect(isNewerVersion(evening, morning)).toBe(true);
  expect(isNewerVersion(morning, '2026.10.16-d3ebb51')).toBe(true);
});

test('an archive whose version differs from the manifest leaves the installed engine and player data untouched', async () => {
  const dir = workspace(), root = join(dir, 'engine');
  await installEngineZip(engineZip(dir, '2026.10.16-a'), root);
  writeFileSync(join(root, 'Saved/Lobby/profiles.json'), '{"Nova":1}');
  await expect(installEngineZip(engineZip(dir, '2026.10.17-b'), root, { expectedVersion: '2026.10.18-c' }))
    .rejects.toThrow('le manifeste attend 2026.10.18-c');
  expect(readEngineVersion(root)).toBe('2026.10.16-a');
  expect(readFileSync(join(root, 'Saved/Lobby/profiles.json'), 'utf8')).toBe('{"Nova":1}');
  expect(existsSync(root + '.new')).toBe(false);
});

test('the final idle guard runs after extraction and refuses a swap without moving Saved', async () => {
  const dir = workspace(), root = join(dir, 'engine');
  await installEngineZip(engineZip(dir, '2026.10.16-a'), root);
  writeFileSync(join(root, 'Saved/Lobby/profiles.json'), '{"Nova":1}');
  await expect(installEngineZip(engineZip(dir, '2026.10.17-b'), root, { beforeReplace: async () => {
    expect(readEngineVersion(root + '.new')).toBe('2026.10.17-b');
    throw new Error('Le host est ouvert.');
  } })).rejects.toThrow('Le host est ouvert.');
  expect(readEngineVersion(root)).toBe('2026.10.16-a');
  expect(readFileSync(join(root, 'Saved/Lobby/profiles.json'), 'utf8')).toBe('{"Nova":1}');
  expect(existsSync(root + '.new')).toBe(false);
});

test('an installed engine matches its archive until a file is modified, deleted or added; player data and .DS_Store do not count', async () => {
  const dir = workspace(), root = join(dir, 'engine'), zip = engineZip(dir, '2026.10.16-a');
  await installEngineZip(zip, root);
  writeFileSync(join(root, 'Saved/Lobby/profiles.json'), '{"Nova":1}');
  writeFileSync(join(root, 'Saved/Lobby/keys.json'), 'changed by the game');
  writeFileSync(join(root, 'Tools/.DS_Store'), 'Finder');
  expect(await engineChanges(root, zip)).toEqual([]);
  writeFileSync(join(root, 'Tools/Lobby/server.js'), 'cheat');
  unlinkSync(join(root, 'engine.json'));
  writeFileSync(join(root, 'Tools/Lobby/aimbot.js'), 'cheat');
  expect((await engineChanges(root, zip)).sort()).toEqual(['Tools/Lobby/aimbot.js (ajouté)', 'Tools/Lobby/server.js (modifié)', 'engine.json (supprimé)']);
});
