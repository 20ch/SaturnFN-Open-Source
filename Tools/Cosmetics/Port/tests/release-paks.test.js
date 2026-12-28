'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { STARTUP_FILE, loadPakKey, releaseLayout, writeReleasePaks, addToKeychain } = require('../lib/release-paks');
const { readPak } = require('../lib/pak');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'release-paks-'));
const put = (root, name, data) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };

test('only the files the client opens before login stay out of the encrypted pak', () => {
  for (const name of ['FortniteGame/AssetRegistry.bin', 'FortniteGame/Content/Localization/Fortnite/fr/Fortnite.locres', 'FortniteGame/Content/FortniteGame_SF_METAL_SM5.metalmap']) assert(STARTUP_FILE.test(name), name);
  for (const name of ['FortniteGame/Content/Characters/Player/T_Body_D.uasset', 'FortniteGame/Content/Athena/Items/Cosmetics/Characters/CID_A_040.uasset', 'FortniteGame/Content/Localization.uasset']) assert(!STARTUP_FILE.test(name), name);
});
test('a pak key is created once, private to its owner, and reloaded unchanged', () => {
  const dir = temp(), file = path.join(dir, 'keys', 'data.json'), first = loadPakKey(file), again = loadPakKey(file);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.match(first.guid, /^[0-9A-F]{32}$/); assert.equal(first.key.length, 32);
  assert.equal(again.guid, first.guid); assert.deepEqual(again.key, first.key);
  fs.chmodSync(file, 0o644); assert.throws(() => loadPakKey(file), /owner only/);
  assert.throws(() => loadPakKey(path.join(dir, 'missing.json'), { create: false }), /Missing/);
});
test('the release layout keeps the key file under Saved and needs two distinct SaturnFN pak names', () => {
  const root = temp(), base = { pakName: 'z_SaturnCosmetics_P.pak', pakCompression: 'zlib' };
  assert.equal(releaseLayout(base, root).encrypted, null);
  const layout = releaseLayout({ ...base, encryption: { pakName: 'z_SaturnCosmeticsData_1_P.pak', keyFile: 'Saved/Cosmetics/keys/data.json' } }, root);
  assert.equal(layout.encrypted.name, 'z_SaturnCosmeticsData_1_P.pak');
  assert.equal(layout.encrypted.keyFile, path.join(root, 'Saved/Cosmetics/keys/data.json'));
  assert.throws(() => releaseLayout({ ...base, encryption: { pakName: 'z_SaturnCosmeticsData_P.pak', keyFile: 'Tools/key.json' } }, root), /under Saved/);
  assert.throws(() => releaseLayout({ ...base, encryption: { pakName: 'z_SaturnCosmetics_P.pak', keyFile: 'Saved/k.json' } }, root), /second/);
  assert.throws(() => releaseLayout({ ...base, pakCompression: 'oodle' }, root), /zlib/);
});
test('a release writes a clear startup pak and an encrypted content pak that only its key opens', () => {
  const root = temp(), out = path.join(root, 'out'), dir = path.join(root, 'paks');
  put(out, 'FortniteGame/AssetRegistry.bin', Buffer.alloc(5000, 7));
  put(out, 'FortniteGame/Content/Localization/Fortnite/en/Fortnite.locres', 'Lara Croft');
  put(out, 'FortniteGame/Content/Characters/F_MED_Temple/T_Body_D.ubulk', Buffer.alloc(200000, 3));
  put(out, 'FortniteGame/Content/Characters/F_MED_Temple/SK_Body.uasset', 'mesh');
  const layout = releaseLayout({ pakName: 'z_SaturnCosmetics_P.pak', pakCompression: 'zlib', encryption: { pakName: 'z_SaturnCosmeticsData_P.pak', keyFile: 'Saved/keys/data.json' } }, root);
  const result = writeReleasePaks({ outputDir: out, directory: dir, layout }), key = loadPakKey(layout.encrypted.keyFile, { create: false });
  const clear = readPak(result.clear.path), encrypted = readPak(result.encrypted.path, { key: key.key });
  assert.deepEqual([...clear.files.keys()].sort(), ['FortniteGame/AssetRegistry.bin', 'FortniteGame/Content/Localization/Fortnite/en/Fortnite.locres']);
  assert.deepEqual([...encrypted.files.keys()].sort(), ['FortniteGame/Content/Characters/F_MED_Temple/SK_Body.uasset', 'FortniteGame/Content/Characters/F_MED_Temple/T_Body_D.ubulk']);
  assert.equal(encrypted.keyGuid, key.guid); assert(encrypted.encryptedIndex);
  assert([...clear.files.values()].every(f => f.method === 1), 'zlib compresses the clear pak too');
  assert(result.encrypted.size < 200000 / 4, 'compressed content');
  assert.throws(() => readPak(result.encrypted.path), /key is needed/);
  assert.equal(fs.readFileSync(result.encrypted.path).indexOf('F_MED_Temple'), -1);
});
test('the keychain file gains the key under its GUID once, and refuses another key under the same GUID', () => {
  const root = temp(), keyFile = path.join(root, 'k.json'), keys = path.join(root, 'keys.json');
  fs.writeFileSync(keys, JSON.stringify({ main: '0x00', dynamic: { AAAA0000BBBB1111CCCC2222DDDD3333: '0x' + '11'.repeat(32) } }), { mode: 0o640 });
  const key = loadPakKey(keyFile);
  assert.equal(addToKeychain(keys, keyFile), true); assert.equal(addToKeychain(keys, keyFile), false);
  const value = JSON.parse(fs.readFileSync(keys, 'utf8'));
  assert.equal(value.dynamic[key.guid], '0x' + key.key.toString('hex')); assert.equal(value.dynamic.AAAA0000BBBB1111CCCC2222DDDD3333, '0x' + '11'.repeat(32));
  assert.equal(fs.statSync(keys).mode & 0o777, 0o640);
  value.dynamic[key.guid] = '0x' + '22'.repeat(32); fs.writeFileSync(keys, JSON.stringify(value));
  assert.throws(() => addToKeychain(keys, keyFile), /another key/);
});
