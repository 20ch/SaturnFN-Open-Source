'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { fileReader, pakReader, copyRange, bounds, hash, materialEvidence, direct3DContainer } = require('../lib/shader-source');
const { readShaderBindings } = require('../lib/dxbc-bindings');
const { inspectModernMetalBindings } = require('../lib/metal-modern-bindings');
test('large shader archives use bounded reads and exact streamed copies', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shader-source-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bytes = Buffer.alloc(9 * 1024 * 1024, 73), input = path.join(dir, 'source'); fs.writeFileSync(input, bytes);
  const r = fileReader(input); t.after(() => r.close()); const output = path.join(dir, 'copy');
  assert.deepEqual(copyRange(r, output), { size: bytes.length, sha256: hash(bytes) }); assert.deepEqual(fs.readFileSync(output), bytes);
  assert.throws(() => r.read(bytes.length - 1, 2), /range/); assert.throws(() => bounds(2 ** 31, 0, 65 * 1024 * 1024), /range/);
});
test('cooked material evidence does not claim to recover an editor graph', () => {
  const e = materialEvidence(Buffer.from('cooked'), { exports: [{ name: 'Master', className: 'Material' }], names: ['RunesEmissive', 'None'] });
  assert.equal(e.editableExpressions, 0); assert.equal(e.graphRecovered, false); assert.deepEqual(e.parameterNames, ['RunesEmissive']);
});
test('extracts a bounded Direct3D container after its UE resource table and rejects invalid chunk offsets', () => {
  const dxbc = Buffer.alloc(48); dxbc.write('DXBC'); dxbc.writeUInt32LE(1, 20); dxbc.writeUInt32LE(48, 24); dxbc.writeUInt32LE(1, 28); dxbc.writeUInt32LE(36, 32); dxbc.write('SHEX', 36); dxbc.writeUInt32LE(4, 40);
  const found = direct3DContainer(Buffer.concat([Buffer.alloc(57), dxbc])); assert.equal(found.offset, 57); assert.deepEqual(found.data, dxbc);
  dxbc.writeUInt32LE(45, 32); assert.equal(direct3DContainer(dxbc), null);
});
test('43.11 Direct3D bindings recover the extended input signature and five-byte resource counts', () => {
  const name = Buffer.from('TEXCOORD\0');
  const signature = Buffer.alloc(40);
  signature.writeUInt32LE(1, 0);
  signature.writeUInt32LE(40, 12);
  signature.writeUInt32LE(3, 16);
  signature.writeUInt32LE(3, 24);
  signature.writeUInt32LE(2, 28);
  signature[32] = 15;
  const signatureSize = signature.length + name.length;
  const header = Buffer.alloc(48);
  header.write('DXBC'); header.writeUInt32LE(1, 20);
  header.writeUInt32LE(48 + signatureSize + 12, 24);
  header.writeUInt32LE(2, 28); header.writeUInt32LE(40, 32); header.writeUInt32LE(48 + signatureSize, 36);
  header.write('ISG1', 40); header.writeUInt32LE(signatureSize, 44);
  const dxil = Buffer.alloc(12); dxil.write('DXIL'); dxil.writeUInt32LE(4, 4);
  const optional = Buffer.from([112, 5, 0, 0, 0, 1, 2, 3, 4, 0, 14, 0, 0, 0]);
  const shader = Buffer.concat([Buffer.alloc(32), header, signature, name, dxil, optional]);
  const info = readShaderBindings(shader, { ioStore: true, frequency: 3 });
  assert.equal(info.direct3DKind, 'DXIL');
  assert.deepEqual(info.inputs.map(row => [row.name, row.semanticIndex, row.register, row.mask]), [['TEXCOORD', 3, 2, 15]]);
  assert.deepEqual(info.resourceCounts, { samplers: 2, srvs: 3, constantBuffers: 4, uavs: 0, usageFlags: 1 });
  assert.throws(() => readShaderBindings(shader, { frequency: 3 }), /packed shader resource counts/);
});
test('pak random access decrypts ranges crossing AES block boundaries', t => {
  const crypto = require('node:crypto'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shader-pak-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('0123456789abcdef0123456789abcdef'), key = crypto.randomBytes(32);
  const cipher = crypto.createCipheriv('aes-256-ecb', key, null); cipher.setAutoPadding(false);
  const header = Buffer.alloc(53); header.writeBigUInt64LE(BigInt(bytes.length), 8); header.writeBigUInt64LE(BigInt(bytes.length), 16); header[48] = 1;
  const filename = path.join(dir, 'fake.pak'); fs.writeFileSync(filename, Buffer.concat([header, cipher.update(bytes), cipher.final()]));
  const fd = fs.openSync(filename, 'r'); t.after(() => fs.closeSync(fd)); const encoded = Buffer.alloc(8); encoded.writeUInt32LE(0x80000000);
  const pak = { fd, encoded, key: key.toString('hex'), files: new Map([['shaders', 0]]), readAt(at, length) { const b = Buffer.alloc(length); assert.equal(fs.readSync(fd, b, 0, length, at), length); return b; } };
  const reader = pakReader({ pak, file: 'shaders' }); assert.deepEqual(reader.read(7, 21), bytes.subarray(7, 28)); assert.equal(reader.size, 32);
});
test('correlates a remapped Metal texture with its original D3D register and uniform slot', () => {
  const msl = 'fragment float4 main0(constant cb4_struct& cb1_1 [[buffer(0)]], texture2d<float> t4 [[texture(0)]]) {' +
    'return cb1_1._m0[2u].wxxx; }';
  const cooked = { direct3DKind: 'DXBC', uniformBufferNames: ['View', 'Material'], resourceTable: {
    ResourceTableLayoutHashes: [1, 2], TextureMapDecoded: [{ binding: 4, uniformBufferIndex: 1, resourceIndex: 3 }], ShaderResourceViewMapDecoded: [],
  } };
  const reflection = { types: { _7: { name: 'cb4_struct' } },
    ubos: [{ name: 'cb4_struct', type: '_7', set: 0, binding: 0, block_size: 64 }],
    separate_images: [{ name: 't4', type: 'texture2D', set: 0, binding: 9 }],
  };
  const { uniformBuffers: [buffer], resources: [texture], unmatchedArguments } = inspectModernMetalBindings(msl, cooked, reflection);
  assert.equal(buffer.name, 'Material');
  assert.deepEqual(buffer.scalarOffsets, [32, 44]);
  assert.equal(texture.register, 4);
  assert.equal(texture.metal.slot, 0);
  assert.equal(texture.tokens[0].resourceIndex, 3);
  assert.deepEqual(unmatchedArguments, []);
});
