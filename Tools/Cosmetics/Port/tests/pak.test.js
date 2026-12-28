'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { buildPak, readPak } = require('../lib/pak');
test('v3 pak roundtrip supports compressed registry blocks and ordinary assets', () => {
  const registry = Buffer.alloc(240001); for (let i = 0; i < registry.length; i++) registry[i] = i % 113;
  const entries = [{ name: 'FortniteGame/AssetRegistry.bin', data: registry }, { name: 'FortniteGame/Content/New.uasset', data: Buffer.from('mesh data') }];
  const bytes = buildPak(entries), pak = readPak(bytes);
  assert.equal(pak.mount, '../../../'); assert.equal(pak.files.size, 2);
  assert.deepEqual(pak.files.get(entries[0].name).data, registry); assert.equal(pak.files.get(entries[0].name).blocks.length, 4);
  assert(pak.files.get(entries[0].name).compressed < registry.length); assert.equal(pak.files.get(entries[1].name).method, 0);
  assert.deepEqual(bytes, buildPak(entries.slice().reverse()));
});
test('pak rejects corrupted payload and index, duplicate and unsafe paths', () => {
  const bytes = buildPak([{ name: 'a', data: Buffer.from('original') }]), corrupt = Buffer.from(bytes); corrupt[54] ^= 1;
  assert.throws(() => readPak(corrupt), /payload hash/);
  const index = Buffer.from(bytes); index[index.length - 50] ^= 1; assert.throws(() => readPak(index), /index hash/);
  assert.throws(() => buildPak([{ name: '../secret', data: Buffer.alloc(0) }]), /Unsafe/);
  assert.throws(() => buildPak([{ name: 'Asset', data: Buffer.alloc(0) }, { name: 'asset', data: Buffer.alloc(0) }]), /duplicate/);
});

const crypto = require('node:crypto');
const { guidBytes, guidHex } = require('../lib/pak');
const KEY = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex'), GUID = '5A7E2B91C04D4F1E9B3A61D2E8F04C17';
const sample = () => {
  const texture = Buffer.alloc(150001); for (let i = 0; i < texture.length; i++) texture[i] = (i * 7) % 251;
  return [{ name: 'FortniteGame/Content/Characters/T_Body_D.ubulk', data: texture }, { name: 'FortniteGame/Content/Characters/SK_Body.uasset', data: Buffer.from('secret mesh header') },
    { name: 'FortniteGame/Content/Empty.uexp', data: Buffer.alloc(0) }];
};
test('the pak cipher is standard AES-256-ECB (FIPS-197 known answer)', () => {
  // FIPS-197 C.3: the client decrypts pak blocks with plain AES-256, so any other cipher would make the pak unreadable.
  const bytes = buildPak([{ name: 'a', data: Buffer.from('00112233445566778899aabbccddeeff', 'hex') }], { encryption: { key: KEY, guid: GUID }, compress: false });
  assert.notEqual(bytes.indexOf(Buffer.from('8ea2b7ca516745bfeafc49904b496089', 'hex')), -1);
});
test('v8 pak footer carries the key GUID as four little-endian words, the encrypted index flag and the Zlib codec', () => {
  const bytes = buildPak(sample(), { encryption: { key: KEY, guid: GUID }, compress: name => name.endsWith('.ubulk') }), foot = bytes.subarray(-221);
  assert.deepEqual(foot.subarray(0, 16), guidBytes(GUID)); assert.equal(guidHex(foot.subarray(0, 16)), GUID);
  assert.equal(foot.readUInt32LE(0), 0x5a7e2b91); assert.equal(foot[16], 1);
  assert.equal(foot.readUInt32LE(17), 0x5a6f12e1); assert.equal(foot.readInt32LE(21), 8);
  assert.equal(foot.toString('ascii', 61, 65), 'Zlib'); assert(foot.subarray(65, 221).every(b => !b));
  assert.equal(Number(foot.readBigUInt64LE(33)) % 16, 0, 'the encrypted index is padded to AES blocks');
});
test('v8 encrypted pak roundtrips with its key and hides names and contents without it', () => {
  const entries = sample(), bytes = buildPak(entries, { encryption: { key: KEY, guid: GUID }, compress: name => name.endsWith('.ubulk') });
  const pak = readPak(bytes, { key: KEY });
  assert.equal(pak.version, 8); assert.equal(pak.keyGuid, GUID); assert(pak.encryptedIndex);
  for (const { name, data } of entries) assert.deepEqual(pak.files.get(name).data, data);
  const texture = pak.files.get(entries[0].name);
  assert(texture.encrypted && texture.method === 1 && texture.blocks.length === 3);
  assert.equal(texture.blocks[0][0], 53 + 4 + 3 * 16, 'version 8 block offsets count from the entry header');
  assert.equal(pak.files.get('FortniteGame/Content/Empty.uexp').encrypted, false, 'an empty file has nothing to encrypt');
  for (const plain of ['T_Body_D', 'Characters', 'secret mesh header']) assert.equal(bytes.indexOf(Buffer.from(plain)), -1, plain + ' must not appear in clear');
  assert.throws(() => readPak(bytes), /key is needed/);
  assert.throws(() => readPak(bytes, { key: crypto.randomBytes(32) }), /wrong key/);
});
test('v8 encrypted entries are padded per block and their sizes match the client reader', () => {
  const bytes = buildPak(sample(), { encryption: { key: KEY, guid: GUID }, compress: name => name.endsWith('.ubulk') }), pak = readPak(bytes, { key: KEY });
  const mesh = pak.files.get('FortniteGame/Content/Characters/SK_Body.uasset');
  assert.equal(mesh.compressed, 18, 'an uncompressed encrypted entry keeps its real size; the reader rounds it up to 16');
  const texture = pak.files.get('FortniteGame/Content/Characters/T_Body_D.ubulk');
  const padded = texture.blocks.reduce((sum, [a, z]) => sum + Math.ceil((z - a) / 16) * 16, 0);
  assert.equal(texture.compressed, padded, 'a compressed encrypted entry counts its padded blocks');
  for (let i = 1; i < texture.blocks.length; i++) assert.equal(texture.blocks[i][0], texture.blocks[i - 1][0] + Math.ceil((texture.blocks[i - 1][1] - texture.blocks[i - 1][0]) / 16) * 16);
  assert.throws(() => buildPak(sample(), { encryption: { key: Buffer.alloc(32), guid: GUID } }), /not all zero/);
  assert.throws(() => buildPak(sample(), { encryption: { key: KEY, guid: 'nope' } }), /GUID/);
  assert.throws(() => buildPak(sample(), { encryption: { key: KEY, guid: GUID }, version: 3 }), /version 8/);
});
