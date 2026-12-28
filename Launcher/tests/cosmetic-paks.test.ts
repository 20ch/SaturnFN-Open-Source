import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { CosmeticPak } from '@shared/types';
import { COSMETIC_CACHE, installServerCosmetics, removeServerCosmetics } from '../src/main/cosmetic-paks';
import { syncBubbleWrapBuilds } from '../src/main/bubble-wrap';
import type { downloadFile } from '../src/main/download';
import { removeForeignRuntimePaks, syncRuntimePack, type RuntimePack } from '../src/main/runtime-paks';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const NAME = 'z_SaturnPickaxes_P.pak';

/** A runtime folder and a server whose download returns `served`, listed in the manifest as `expected`. */
function setup({ served = Buffer.from('axe pak from the server'), expected = served }: { served?: Buffer; expected?: Buffer } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'saturn-cosmetics-')); roots.push(root);
  const saved = join(root, 'Saved/Lobby'), downloads = join(root, 'downloads'), paks = join(saved, 'Runtime/FortniteGame/Content/Paks');
  const pak: CosmeticPak = { name: NAME, url: 'https://saturnfn.example/z_SaturnPickaxes_P-0.pak', size: expected.length, sha256: sha256(expected) };
  const urls: string[] = [];
  const download: typeof downloadFile = async ({ url, dest }) => { urls.push(url); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, served); };
  const install = () => installServerCosmetics({ saved, downloads, cosmetics: [pak], download });
  return { root, saved, downloads, paks, pak, urls, served, install };
}

test('the server pak is downloaded, checked and installed for the session, then leaves the game folder', async () => {
  const { saved, downloads, paks, pak, urls, served, install } = setup();
  await install();
  expect(urls).toEqual([pak.url]);
  expect(readdirSync(paks)).toEqual([NAME]);
  expect(readFileSync(join(paks, NAME)).equals(served)).toBe(true);
  expect(existsSync(join(downloads, 'cosmetics'))).toBe(false);
  removeServerCosmetics(saved);
  expect(readdirSync(paks)).toEqual([]);
  expect(existsSync(join(saved, 'server-cosmetics.json'))).toBe(false);
  removeServerCosmetics(saved);
});

test('a pak already downloaded is reused from the cache, so each version is downloaded once', async () => {
  const { saved, downloads, paks, pak, urls, served, install } = setup();
  await install(); removeServerCosmetics(saved);
  await install();
  expect(urls).toEqual([pak.url]);
  expect(readFileSync(join(paks, NAME)).equals(served)).toBe(true);
  expect(readdirSync(join(downloads, COSMETIC_CACHE))).toEqual([`${pak.sha256}.pak`]);
});

test('a damaged cached copy is downloaded again, and a version the server dropped leaves the cache', async () => {
  const { saved, downloads, pak, urls, install } = setup();
  await install(); removeServerCosmetics(saved);
  writeFileSync(join(downloads, COSMETIC_CACHE, `${pak.sha256}.pak`), 'damaged on disk');
  await install(); removeServerCosmetics(saved);
  expect(urls).toEqual([pak.url, pak.url]);
  writeFileSync(join(downloads, COSMETIC_CACHE, 'old-version.pak'), 'old');
  writeFileSync(join(downloads, COSMETIC_CACHE, 'old-version.pak.part'), 'old');
  await installServerCosmetics({ saved, downloads, cosmetics: [] });
  expect(readdirSync(join(downloads, COSMETIC_CACHE))).toEqual([]);
});

test('a pak that does not match the manifest is refused before the runtime folder changes', async () => {
  const { saved, downloads, install } = setup({ served: Buffer.from('tampered pak'), expected: Buffer.from('expected pak') });
  await expect(install()).rejects.toThrow('fichier de cosmétiques invalide');
  expect(existsSync(join(saved, 'Runtime'))).toBe(false);
  expect(existsSync(join(downloads, 'cosmetics'))).toBe(false);
});

test.each(['an unknown file', 'a symlink'])('%s under the pak name is never removed or replaced', async kind => {
  const { root, saved, paks, install } = setup();
  mkdirSync(paks, { recursive: true });
  if (kind === 'a symlink') { writeFileSync(join(root, 'elsewhere'), 'x'); symlinkSync(join(root, 'elsewhere'), join(paks, NAME)); }
  else writeFileSync(join(paks, NAME), 'belongs to someone else');
  expect(() => removeServerCosmetics(saved)).toThrow('Un fichier de cosmétiques inattendu');
  await expect(install()).rejects.toThrow('Un fichier de cosmétiques inattendu');
  expect(lstatSync(join(paks, NAME)).isSymbolicLink()).toBe(kind === 'a symlink');
});

test('cosmetics and the optional bubble wrap pair share the runtime folder independently', async () => {
  const { root, saved, paks, install } = setup();
  const bubbleDir = join(root, 'bubble');
  mkdirSync(bubbleDir);
  for (const name of ['z_BubbleBuilds_P.pak', 'z_BubbleBuilds_P.sig']) copyFileSync(resolve(import.meta.dirname, '../resources/bubble-wrap', name), join(bubbleDir, name));
  await install();
  syncBubbleWrapBuilds({ saved, resourceDir: bubbleDir, enabled: true });
  expect(readdirSync(paks).sort()).toEqual([NAME, 'z_BubbleBuilds_P.pak', 'z_BubbleBuilds_P.sig'].sort());
  removeServerCosmetics(saved);
  expect(readdirSync(paks).sort()).toEqual(['z_BubbleBuilds_P.pak', 'z_BubbleBuilds_P.sig']);
  syncBubbleWrapBuilds({ saved, resourceDir: bubbleDir, enabled: false });
  expect(readdirSync(paks)).toEqual([]);
});

test('an earlier SaturnFN version of a pack file is replaced, anything else is kept', () => {
  const root = mkdtempSync(join(tmpdir(), 'saturn-pack-')); roots.push(root);
  const saved = join(root, 'Saved/Lobby'), resourceDir = join(root, 'resources'), paks = join(saved, 'Runtime/FortniteGame/Content/Paks');
  mkdirSync(resourceDir, { recursive: true }); mkdirSync(paks, { recursive: true });
  writeFileSync(join(resourceDir, 'z_Test_P.pak'), 'version 2');
  const pack: RuntimePack = {
    files: [{ name: 'z_Test_P.pak', size: 9, sha256: sha256('version 2'), previous: [{ size: 9, sha256: sha256('version 1') }] }],
    stagingPrefix: '.saturnfn-test-', invalid: name => `invalid ${name}`, conflict: file => `conflict ${file}`, unsafe: dir => `unsafe ${dir}`,
  };
  writeFileSync(join(paks, 'z_Test_P.pak'), 'version 1');
  syncRuntimePack(pack, { saved, resourceDir, enabled: true });
  expect(readFileSync(join(paks, 'z_Test_P.pak'), 'utf8')).toBe('version 2');
  expect(readdirSync(paks)).toEqual(['z_Test_P.pak']);
  writeFileSync(join(paks, 'z_Test_P.pak'), 'version 0');
  expect(() => syncRuntimePack(pack, { saved, resourceDir, enabled: true })).toThrow('conflict');
  expect(readFileSync(join(paks, 'z_Test_P.pak'), 'utf8')).toBe('version 0');
});

test('before Fortnite starts, the runtime Paks folder keeps only links to the game\'s paks and SaturnFN\'s files', () => {
  const { root, saved, paks } = setup();
  const build = join(root, 'build'), original = join(build, 'FortniteGame/Content/Paks');
  mkdirSync(original, { recursive: true }); mkdirSync(paks, { recursive: true });
  for (const name of ['pakchunk0-MacClient.pak', 'pakchunk0-MacClient.sig', 'pakchunk1-MacClient.pak']) {
    writeFileSync(join(original, name), 'game'); symlinkSync(join(original, name), join(paks, name));
  }
  writeFileSync(join(root, 'cheat.pak'), 'cheat');
  rmSync(join(paks, 'pakchunk1-MacClient.pak'));
  writeFileSync(join(paks, 'pakchunk1-MacClient.pak'), 'modified copy');
  writeFileSync(join(paks, 'z_Wallhack_P.pak'), 'cheat');
  symlinkSync(join(root, 'cheat.pak'), join(paks, 'z_Linked_P.pak'));
  writeFileSync(join(paks, 'z_BubbleBuilds_P.pak'), 'checked by its own sync');
  mkdirSync(join(paks, '.saturnfn-bubble-wrap-123'));
  const removed = removeForeignRuntimePaks(saved, build, name => name === 'z_BubbleBuilds_P.pak');
  expect(removed.sort()).toEqual(['pakchunk1-MacClient.pak', 'z_Linked_P.pak', 'z_Wallhack_P.pak']);
  expect(readdirSync(paks).sort()).toEqual(['.saturnfn-bubble-wrap-123', 'pakchunk0-MacClient.pak', 'pakchunk0-MacClient.sig', 'z_BubbleBuilds_P.pak']);
  expect(readFileSync(join(original, 'pakchunk1-MacClient.pak'), 'utf8')).toBe('game');
  expect(readFileSync(join(root, 'cheat.pak'), 'utf8')).toBe('cheat');
});

test('a runtime Paks folder linked elsewhere is dropped as a whole, never emptied through the link', () => {
  const { root, saved } = setup();
  const build = join(root, 'build'), original = join(build, 'FortniteGame/Content/Paks');
  mkdirSync(original, { recursive: true }); writeFileSync(join(original, 'pakchunk0-MacClient.pak'), 'game');
  mkdirSync(join(saved, 'Runtime/FortniteGame/Content'), { recursive: true });
  symlinkSync(original, join(saved, 'Runtime/FortniteGame/Content/Paks'));
  expect(removeForeignRuntimePaks(saved, build, () => false)).toEqual(['Runtime']);
  expect(existsSync(join(saved, 'Runtime'))).toBe(false);
  expect(readFileSync(join(original, 'pakchunk0-MacClient.pak'), 'utf8')).toBe('game');
  expect(removeForeignRuntimePaks(saved, build, () => false)).toEqual([]);
});
