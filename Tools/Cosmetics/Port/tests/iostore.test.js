'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto');
const { Container } = require('../lib/iostore'), { readChunk } = require('../lib/chunks');
const { parsePackageStore } = require('../lib/package-store');

const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const str = s => Buffer.concat([u32(Buffer.byteLength(s) + 1), Buffer.from(s + '\0')]);
const NONE = 0xffffffff;
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-iostore-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir;
}
function toc({ version = 5, partition = false, offset = 0 } = {}) {
  const directory = Buffer.concat([str('../../../'), u32(1), u32(NONE), u32(NONE), u32(NONE), u32(0),
    u32(1), u32(0), u32(NONE), u32(0), u32(1), str('Asset.uasset')]);
  const header = Buffer.alloc(144); header.write('-==--==--==--==-'); header[16] = version;
  for (const [at, value] of [[20, 144], [24, 1], [28, 1], [32, 12], [40, 32], [44, 64], [48, directory.length],
    [52, partition ? 2 : 1], [84, version >= 4 ? 2 : 0], [96, version >= 5 ? 1 : 0]]) header.writeUInt32LE(value, at);
  header[80] = 8; header.writeBigUInt64LE(64n, 88);
  const id = Buffer.alloc(12); id[11] = version >= 4 ? 1 : 2;
  const range = Buffer.alloc(10); range.writeUIntBE(4, 5, 5);
  const block = Buffer.alloc(12); block.writeUIntLE(offset, 0, 5); block.writeUIntLE(4, 5, 3); block.writeUIntLE(4, 8, 3);
  return Buffer.concat([header, id, range, version >= 4 ? Buffer.alloc(8, 0x7f) : Buffer.alloc(0),
    version >= 5 ? Buffer.alloc(4, 0xfe) : Buffer.alloc(0), block, directory]);
}

for (const version of [3, 4, 5]) test(`IoStore v${version} reads the directory and blocks around its hash tables`, t => {
  const dir = temporary(t), filename = path.join(dir, 'chunk.utoc');
  fs.writeFileSync(filename, toc({ version })); fs.writeFileSync(path.join(dir, 'chunk.ucas'), Buffer.from('mesh'));
  const c = new Container(filename, {});
  assert.equal(c.files.get('Asset.uasset'), 0);
  assert.deepEqual(c.blocks, [{ off: 0, csize: 4, usize: 4, method: 0 }]);
  const data = readChunk(c, 0); assert.equal(data.toString(), 'mesh');
  if (version >= 4) assert.equal(data.ioStore.container, c);
  else assert.equal(data.ioStore, undefined);
});

test('IoStore reads a block from its numbered ucas partition', t => {
  const dir = temporary(t), filename = path.join(dir, 'chunk.utoc');
  fs.writeFileSync(filename, toc({ partition: true, offset: 80 }));
  // Partition zero deliberately does not exist: offset 80 means partition 1, byte 16.
  fs.writeFileSync(path.join(dir, 'chunk_s1.ucas'), Buffer.concat([Buffer.alloc(16), Buffer.from('part')]));
  assert.equal(readChunk(new Container(filename, {}), 0).toString(), 'part');
  fs.truncateSync(path.join(dir, 'chunk_s1.ucas'), 18);
  assert.throws(() => readChunk(new Container(filename, {}), 0), /Truncated IoStore block/);
});

test('IoStore v10 uses distinct AES-CTR counters for data and its directory', t => {
  const dir = temporary(t), filename = path.join(dir, 'chunk.utoc'), key = Buffer.alloc(32, 17);
  const fixture = toc({ version: 10 });
  const indexAt = 144 + 12 + 10 + 8 + 4 + 12;
  fixture[80] |= 2;
  fixture[81] = 2;
  fixture.writeUInt32LE(2, 104);
  const blockIV = Buffer.alloc(12, 0x22), directoryIV = Buffer.alloc(12, 0x33);
  const encrypt = (bytes, prefix) => {
    const cipher = crypto.createCipheriv('aes-256-ctr', key, Buffer.concat([prefix, Buffer.alloc(4)]));
    return Buffer.concat([cipher.update(bytes), cipher.final()]);
  };
  fs.writeFileSync(filename, Buffer.concat([fixture.subarray(0, indexAt), blockIV, directoryIV,
    encrypt(fixture.subarray(indexAt), directoryIV)]));
  fs.writeFileSync(filename.replace(/\.utoc$/, '.ucas'), encrypt(Buffer.from('mesh'.padEnd(16, '\0')), blockIV));
  assert.throws(() => new Container(filename, {}), /no key/);
  const c = new Container(filename, { main: key.toString('hex') });
  assert.equal(c.files.get('Asset.uasset'), 0);
  assert.equal(readChunk(c, 0).toString(), 'mesh');
});

function packageStore() {
  const b = Buffer.alloc(104); b.writeUInt32LE(0x496f436e); b.writeUInt32LE(2, 4);
  b.writeUInt32LE(2, 16); b.writeBigUInt64LE(10n, 20); b.writeBigUInt64LE(20n, 28);
  b.writeUInt32LE(64, 36); // two 24-byte entries, followed by two imported package IDs
  b.writeUInt32LE(2, 40); b.writeUInt32LE(1, 44); b.writeUInt32LE(2, 48); b.writeInt32LE(40, 52);
  b.writeUInt32LE(1, 64); b.writeUInt32LE(1, 68);
  b.writeBigUInt64LE(30n, 88); b.writeBigUInt64LE(40n, 96);
  return b;
}
test('UE5 package store imports use offsets relative to their CArrayView', () => {
  const store = parsePackageStore(packageStore());
  assert.deepEqual(store.get(10n), { exportCount: 2, exportBundleCount: 1, importedPackages: [30n, 40n] });
  assert.deepEqual(store.get(20n), { exportCount: 1, exportBundleCount: 1, importedPackages: [] });
});
test('version 5 package store imports omit export and bundle counts', () => {
  const buffer = Buffer.alloc(68);
  buffer.writeUInt32LE(0x496f436e);
  buffer.writeUInt32LE(5, 4);
  buffer.writeUInt32LE(1, 16);
  buffer.writeBigUInt64LE(10n, 20);
  buffer.writeUInt32LE(24, 28);
  buffer.writeUInt32LE(1, 32);
  buffer.writeInt32LE(16, 36);
  buffer.writeBigUInt64LE(20n, 48);
  assert.deepEqual(parsePackageStore(buffer).get(10n).importedPackages, [20n]);
});
test('UE5 package store refuses unsupported layouts and truncated import views', () => {
  assert.throws(() => parsePackageStore(Buffer.alloc(104)), /signature/);
  const future = packageStore(); future.writeUInt32LE(6, 4);
  assert.throws(() => parsePackageStore(future), /version 6/);
  const badView = packageStore(); badView.writeInt32LE(1000, 52);
  assert.throws(() => parsePackageStore(badView), /import view/);
  assert.throws(() => parsePackageStore(packageStore().subarray(0, 100)), /Truncated package store entries/);
});
