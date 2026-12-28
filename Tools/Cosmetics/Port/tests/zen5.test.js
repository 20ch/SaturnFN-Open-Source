'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { nameBatch5, parsePackage5 } = require('../lib/zen');
const { Cursor, readStruct } = require('../lib/unversioned');

function batch(names) {
  if (!names.length) return Buffer.alloc(4);
  const strings = names.map(name => Buffer.from(name, /[^\x00-\x7f]/.test(name) ? 'utf16le' : 'utf8'));
  const prefix = Buffer.alloc(16 + names.length * 10);
  prefix.writeUInt32LE(names.length); prefix.writeUInt32LE(strings.reduce((n, s) => n + s.length, 0), 4);
  names.forEach((name, i) => prefix.writeUInt16BE(name.length | (/[^\x00-\x7f]/.test(name) ? 0x8000 : 0), 16 + names.length * 8 + i * 2));
  return Buffer.concat([prefix, ...strings]);
}
test('UE5 name batches keep narrow and UTF16 names and their exact end offset', () => {
  const names = ['None', 'Étoile', '/Game/Test/Outfit'], data = batch(names);
  assert.deepEqual(nameBatch5(data), { names, end: data.length });
  assert.deepEqual(nameBatch5(Buffer.alloc(4)), { names: [], end: 4 });
  assert.throws(() => nameBatch5(data.subarray(0, -1)), /Truncated UE5 name batch/);
  const corrupt = Buffer.from(data); corrupt.writeUInt32LE(corrupt.readUInt32LE(4) + 1, 4);
  assert.throws(() => nameBatch5(Buffer.concat([corrupt, Buffer.alloc(1)])), /size mismatch/);
});

const CLASS = 0x4000000000000001n;
function fixture() {
  const names = batch(['Outfit', 'Style']), summary = Buffer.alloc(44);
  const hashOffset = 44 + names.length, importOffset = hashOffset + 8, exportOffset = importOffset + 8;
  const bundleOffset = exportOffset + 144, graphOffset = bundleOffset + 32, headerSize = graphOffset + 16;
  for (const [at, value] of [[4, headerSize], [16, 0x80000000], [20, 1000], [24, hashOffset],
    [28, importOffset], [32, exportOffset], [36, bundleOffset], [40, graphOffset]]) summary.writeUInt32LE(value, at);
  const hash = Buffer.alloc(8); hash.writeBigUInt64LE(0x1234567890n);
  const imports = Buffer.alloc(8); imports.writeBigUInt64LE(CLASS);
  const exports = Buffer.alloc(144);
  for (let i = 0; i < 2; i++) {
    const at = i * 72; exports.writeBigUInt64LE(BigInt(1000 + i * 3), at); exports.writeBigUInt64LE(3n, at + 8);
    exports.writeUInt32LE(i, at + 16); exports.writeUInt32LE(i ? 1 : 0, at + 20);
    for (const field of [24, 40, 48]) exports.writeBigUInt64LE(0xffffffffffffffffn, at + field);
    exports.writeBigUInt64LE(CLASS, at + 32); exports.writeBigUInt64LE(BigInt(80 + i), at + 56);
  }
  // Bundle serialization order differs from export order: data offsets must follow the entries.
  const bundle = Buffer.alloc(32);
  for (const [at, index, command] of [[0, 1, 0], [8, 0, 0], [16, 1, 1], [24, 0, 1]]) {
    bundle.writeUInt32LE(index, at); bundle.writeUInt32LE(command, at + 4);
  }
  return { data: Buffer.concat([summary, names, hash, imports, exports, bundle, Buffer.alloc(16), Buffer.from('twoone')]), headerSize, bundleOffset };
}
test('UE5 Zen exports use public hashes, numbered names and bundle data order', () => {
  const { data, headerSize } = fixture(), pkg = parsePackage5(data, new Map([[CLASS, '/Script/Engine.Object']]));
  assert.deepEqual(pkg.names, ['Outfit', 'Style']);
  assert.deepEqual(pkg.publicHashes, [0x1234567890n]); assert.deepEqual(pkg.imports, [CLASS]);
  assert.equal(pkg.exports[0].dataOffset, headerSize + 3);
  assert.equal(pkg.exports[1].dataOffset, headerSize);
  assert.equal(pkg.exports[1].name, 'Style_0'); assert.equal(pkg.exports[1].publicHash, 81n);
  assert.equal(pkg.exports[0].className, '/Script/Engine.Object'); assert.equal(pkg.end, data.length);
});
test('UE5 Zen refuses versioned, malformed and truncated packages', () => {
  const versioned = fixture().data; versioned.writeUInt32LE(1);
  assert.throws(() => parsePackage5(versioned, new Map()), /Versioned UE5/);
  const badOffset = fixture().data; badOffset.writeUInt32LE(5, 32);
  assert.throws(() => parsePackage5(badOffset, new Map()), /Invalid UE5 Zen tables/);
  const duplicate = fixture(); duplicate.data.writeUInt32LE(1, duplicate.bundleOffset + 24);
  assert.throws(() => parsePackage5(duplicate.data, new Map()), /Invalid UE5 export bundle/);
  assert.throws(() => parsePackage5(fixture().data.subarray(0, -1), new Map()), /Truncated UE5 export data/);
});

test('UE5 property vectors read doubles while UE4 and explicit Vector3f keep floats', () => {
  const wide = Buffer.alloc(24); [1.5, -2.25, 1000000].forEach((v, i) => wide.writeDoubleLE(v, i * 8));
  wide.ioStore = { container: { toc: { version: 5 } } };
  const cursor = new Cursor(wide, []);
  assert.deepEqual(readStruct(cursor, {}, 'Vector').native, { x: 1.5, y: -2.25, z: 1000000 });
  assert.equal(cursor.at, 24);
  const narrow = Buffer.alloc(12); [1.5, -2.25, 4].forEach((v, i) => narrow.writeFloatLE(v, i * 4));
  const old = new Cursor(narrow, []);
  assert.deepEqual(readStruct(old, {}, 'Vector').native, { x: 1.5, y: -2.25, z: 4 }); assert.equal(old.at, 12);
  narrow.ioStore = wide.ioStore;
  assert.deepEqual(readStruct(new Cursor(narrow, []), {}, 'Vector3f').native, { x: 1.5, y: -2.25, z: 4 });
});

test('per-quality native properties preserve the default and quality overrides', () => {
  const data = Buffer.alloc(28);
  [1, 2, 2, 0, 4, 3, 1].forEach((v, i) => data.writeInt32LE(v, i * 4));
  const cursor = new Cursor(data, []);
  assert.deepEqual(readStruct(cursor, {}, 'PerQualityLevelInt').native, { cooked: 1, value: 2, perQuality: [[0, 4], [3, 1]] });
  assert.equal(cursor.at, data.length);
  data.writeInt32LE(-1, 8);
  assert.throws(() => readStruct(new Cursor(data, []), {}, 'PerQualityLevelInt'), /Invalid per-quality/);
});
