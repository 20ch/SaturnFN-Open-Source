'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const crypto = require('node:crypto'), zlib = require('node:zlib');
const { readShaderArchive, findShaderMap, extractShader, splitShaderCode, decompressLz4 } = require('../lib/shader-archive');
const { readIoStoreShaderArchive, ioStoreShaderExtractor } = require('../lib/iostore-shader-archive');
const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');
const int = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
function withOptional(code) {
  const value = Buffer.from('source-name\0'), tag = Buffer.concat([Buffer.from([110]), int(value.length), value]);
  return Buffer.concat([code, tag, int(tag.length + 4)]);
}
function fixture() {
  const payloads = [withOptional(Buffer.from('raw shader code')), withOptional(Buffer.from('zlib shader code '.repeat(80))), Buffer.concat([Buffer.from('DXBC' + 'A'.repeat(50)), int(4)])];
  const encoded = [payloads[0], zlib.deflateSync(payloads[1]), Buffer.concat([Buffer.from([0x5f]), Buffer.from('DXBCA'), Buffer.from([1, 0, 30, 0x40]), int(4)])];
  const codeHashes = payloads.map(b => sha1(splitShaderCode(b).code));
  const parts = [int(2)], positions = {}; let size = 4;
  const array = (name, items) => { positions[name] = size; const data = Buffer.concat([int(items.length), ...items]); parts.push(data); size += data.length; };
  array('mapHashes', [Buffer.alloc(20, 1), Buffer.alloc(20, 2)]);
  array('shaderHashes', codeHashes.map(s => Buffer.from(s, 'hex')));
  array('mapEntries', [[0, 2, 0, 0], [2, 2, 0, 0]].map(row => Buffer.concat(row.map(int))));
  let offset = 0;
  array('shaderEntries', encoded.map((b, index) => { const entry = Buffer.alloc(17); entry.writeBigUInt64LE(BigInt(offset)); entry.writeUInt32LE(b.length, 8); entry.writeUInt32LE(payloads[index].length, 12); entry[16] = [0, 3, 5][index]; offset += b.length; return entry; }));
  array('preloads', []); array('indices', [0, 1, 1, 2].map(int));
  positions.codeOffset = size;
  return { bytes: Buffer.concat([...parts, ...encoded]), payloads, encoded, positions };
}
test('UE4 shader archive maps preserve shared shader indices and extract raw, zlib and LZ4 code', () => {
  const f = fixture(), archive = readShaderArchive(f.bytes);
  assert.equal(archive.version, 2); assert.equal(archive.codeOffset, f.positions.codeOffset);
  assert.deepEqual(findShaderMap(archive, '02'.repeat(20)).shaderIndices, [1, 2]);
  assert.deepEqual(findShaderMap(archive, 0).shaderIndices, [0, 1]);
  assert.equal(findShaderMap(archive, 'ff'.repeat(20)), null);
  for (let index = 0; index < 3; index++) {
    const result = extractShader(archive, index, { verifyHash: true });
    assert.deepEqual(result.data, f.payloads[index]); assert.equal(result.hashVerified, true);
    assert.equal(result.compression, ['none', 'zlib', 'lz4'][index]);
    assert.equal(result.dataSha1, sha1(f.payloads[index]));
  }
});
test('compiler identity is distinct from raw byte integrity and never reported as verified on a mismatch', () => {
  const f = fixture(); Buffer.alloc(20, 17).copy(f.bytes, f.positions.shaderHashes + 4);
  const archive = readShaderArchive(f.bytes), result = extractShader(archive, 0);
  assert.equal(result.claimedShaderHash, '11'.repeat(20)); assert.equal(result.hashVerified, false);
  assert.equal(result.hashVerification, 'compiler-identity-unverified');
  assert.equal(result.dataSha1, sha1(f.payloads[0]));
  assert.throws(() => extractShader(archive, 0, { verifyHash: true }), /compiler identity/);
});
test('archive metadata uses random ranges and does not read shader code until extraction', () => {
  const f = fixture(), metadata = Buffer.from(f.bytes.subarray(0, f.positions.codeOffset)), distantOffset = 1_000_000_000;
  // Only the first shader is used; move every entry far into a sparse reader.
  for (let index = 0; index < 3; index++) {
    const at = f.positions.shaderEntries + 4 + index * 17;
    metadata.writeBigUInt64LE(metadata.readBigUInt64LE(at) + BigInt(distantOffset), at);
  }
  const reads = [], reader = { size: distantOffset + f.bytes.length, read(offset, length) {
    reads.push({ offset, length });
    assert(length <= 4 * 1024 * 1024);
    return offset < metadata.length ? metadata.subarray(offset, offset + length) : f.bytes.subarray(offset - distantOffset, offset - distantOffset + length);
  } };
  const archive = readShaderArchive(reader);
  assert(reads.every(r => r.offset + r.length <= metadata.length));
  assert.deepEqual(extractShader(archive, 1).data, f.payloads[1]);
  assert(reads.some(r => r.offset >= distantOffset));
});
test('shader archive rejects invalid versions, table references, code ranges and decompression bounds', () => {
  const f = fixture();
  assert.throws(() => readShaderArchive(f.bytes.subarray(0, 5)), /Truncated/);
  const version = Buffer.from(f.bytes); version.writeUInt32LE(1); assert.throws(() => readShaderArchive(version), /version/);
  const index = Buffer.from(f.bytes); index.writeUInt32LE(99, f.positions.indices + 4); assert.throws(() => readShaderArchive(index), /shader index/);
  const map = Buffer.from(f.bytes); map.writeUInt32LE(99, f.positions.mapEntries + 8); assert.throws(() => readShaderArchive(map), /table range/);
  const range = Buffer.from(f.bytes); range.writeBigUInt64LE(BigInt(f.bytes.length), f.positions.shaderEntries + 4); assert.throws(() => readShaderArchive(range), /code range/);
  assert.throws(() => readShaderArchive(f.bytes, { maxMetadataBytes: 64 }), /metadata exceeds/);
  assert.throws(() => extractShader(readShaderArchive(f.bytes), 1, { maxShaderBytes: 2 }), /decompression limit/);
  assert.throws(() => extractShader(readShaderArchive(f.bytes), 1, { decompress: () => Buffer.alloc(1) }), /size mismatch/);
  assert.throws(() => readShaderArchive({ size: f.bytes.length, read: () => Buffer.alloc(1) }), /short range/);
});
test('raw LZ4 decoding rejects invalid distances and truncated length extensions', () => {
  assert.throws(() => decompressLz4(Buffer.from([0, 0, 0]), 4), /back reference/);
  assert.throws(() => decompressLz4(Buffer.from([0xf0]), 20), /Truncated/);
  assert.throws(() => decompressLz4(Buffer.from([0x10, 65]), 2), /size mismatch/);
});

test('43.11 shaders are sliced by their offsets within the decompressed group', () => {
  const vertex = withOptional(Buffer.from('vertex program'));
  const pixel = withOptional(Buffer.from('pixel program'));
  const decoded = Buffer.concat([vertex, pixel]);
  const first = Buffer.alloc(8), second = Buffer.alloc(8);
  second.writeBigUInt64LE((BigInt(vertex.length) << 34n) | 3n);
  const table = entries => [int(entries.length), ...entries];
  const row = (...values) => Buffer.concat(values.map(int));
  const data = Buffer.concat([
    int(1), ...table([Buffer.alloc(8, 1)]), ...table([Buffer.alloc(8, 2), Buffer.alloc(8, 3)]),
    ...table([Buffer.alloc(12, 4)]), ...table([row(0, 2)]),
    ...table([first, second]), ...table([row(2, 2, decoded.length, 1)]),
    ...table([int(0), int(1), int(1), int(0)]),
  ]);
  const archive = readIoStoreShaderArchive(data);
  assert.deepEqual(findShaderMap(archive, '01'.repeat(8)).shaderIndices, [0, 1]);
  let reads = 0;
  const read = ioStoreShaderExtractor(archive, {
    readGroup: id => { assert.equal(id, '04'.repeat(12)); reads++; return Buffer.alloc(1); },
    decompress: (_, size) => { assert.equal(size, decoded.length); return decoded; },
  });
  assert.equal(read(1).code.toString(), 'pixel program');
  assert.equal(read(1).frequency, 3);
  assert.deepEqual(read(0).data, vertex);
  assert.equal(reads, 1);
  assert.throws(() => readIoStoreShaderArchive(data.subarray(0, -1)), /Truncated/);
});
