'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { decodeMetalCode, encodeMetalCode, encodeRuntimeMetal, crc32 } = require('../lib/metal-code');
// Exact 121-byte native Mac13 archived shader header; no GPU code/keys included.
const native = Buffer.from('01000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000003131433530350000310b00009c0100007b585b5b000000000000000000000000000601000303ff0000000004000000', 'hex');
test('native Mac13 Metal code header roundtrips exactly with archive bools and empty body', () => {
  const decoded = decodeMetalCode(native);
  assert.equal(decoded.headerBytes, 116); assert.equal(decoded.offlineCompiled, 1); assert.equal(decoded.header.Frequency, 3); assert.equal(decoded.header.Version, 3); assert.equal(decoded.header.SourceLen, 412); assert.equal(decoded.header.SourceCRC, 0x5b5b587b); assert.equal(decoded.header.Bindings.InOutMask, 1);
  assert.equal(decoded.header.CompilerBuild, '0x353035433131'); assert.equal(decoded.header.CompilerVersion, 2865);
  assert.deepEqual(encodeMetalCode(decoded), native);
});
test('runtime Metal code embeds MSL, matching UE entry name, resource table and optional metadata', () => {
  const msl = '#include <metal_stdlib>\nusing namespace metal;\nfragment float4 main0() { return float4(1); }\n';
  const input = { Frequency: 3, Version: 4, Bindings: { NumUniformBuffers: 3, NumSamplers: 2, ConstantBuffers: 7, InOutMask: 1, bDiscards: true, ShaderResourceTable: { ResourceTableBits: 4, ResourceTableLayoutHashes: [1, 2, 3], TextureMap: [0, 0, 3, 33554432, 0xffffffff] } }, OptionalData: [{ key: 'n', data: Buffer.from('Historian\0') }] };
  const encoded = encodeRuntimeMetal(msl, input), decoded = decodeMetalCode(encoded.data);
  assert.equal(decoded.offlineCompiled, 0); assert.equal(decoded.header.bDeviceFunctionConstants, false); assert.equal(decoded.header.Bindings.bDiscards, true); assert.equal(decoded.header.Bindings.NumUniformBuffers, 3); assert.equal(decoded.header.Version, 4);
  assert.deepEqual(decoded.header.Bindings.ShaderResourceTable.TextureMap, input.Bindings.ShaderResourceTable.TextureMap); assert.deepEqual(decoded.optionalData[0], { key: 110, data: Buffer.from('Historian\0') });
  assert(encoded.msl.includes(encoded.entryPoint)); assert(!encoded.msl.includes('main0')); assert.equal(decoded.header.SourceCRC, crc32(Buffer.from(msl))); assert.equal(encoded.runtimeVerified, false);
  assert.deepEqual(encodeMetalCode(decoded), encoded.data);
});
test('runtime bridge rejects unknown stages, inferred packed layouts and malformed serialized data', () => {
  assert.throws(() => encodeRuntimeMetal('fragment float4 main0(){}', { Frequency: 0 }), /frequency/);
  assert.throws(() => encodeRuntimeMetal('vertex float4 main0(){}', { Frequency: 0, Bindings: { PackedGlobalArrays: [{}] } }), /ordinary uniform/);
  assert.throws(() => encodeRuntimeMetal('kernel void main0(){}', { Frequency: 5 }), /threadgroup dimensions/);
  assert.equal(encodeRuntimeMetal('kernel void main0(){}', { Frequency: 5, NumThreadsX: 16, NumThreadsY: 1, NumThreadsZ: 1 }).header.NumThreadsX, 16);
  assert.throws(() => decodeMetalCode(native.subarray(0, 112)), /footer|Truncated/);
  const bad = Buffer.from(native); bad.writeInt32LE(-1, 1); assert.throws(() => decodeMetalCode(bad), /array size/);
  assert.throws(() => encodeMetalCode({ offlineCompiled: 0, header: {}, body: Buffer.from('unterminated') }), /NUL terminated/);
});

test('native Mac13 vertex metadata preserves packed globals, resource tables and its default tessellation header', () => {
  // Actual 319-byte native metadata; no shader program is embedded.
  const bytes = Buffer.from('01000000000100000010006805140000000800000000000000000000000500000000000000060000000130000200030004ffffffff060000000000000000000000000000000000000000000000ffffffff060000000000000000000000000000000000000000000000ffffffff050000000000000000000000260ac607f302af04e7064606060000000000000000000000000000000000000000000000ffffffff0000000001000000000000003c0000000000000001200005000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000ffffffffffffffffffffffffffffffffffffffffffffffff0000000000003131433530350000310b0000821e000010f48306000000000000000000000000000601000003060000000004000000', 'hex');
  const decoded = decodeMetalCode(bytes);
  assert.equal(decoded.header.Frequency, 0); assert.equal(decoded.header.Bindings.ShaderResourceTable.ResourceTableBits, 20);
  assert.deepEqual(decoded.header.Bindings.PackedGlobalArrays, [{ Size: 16, TypeName: 104, TypeIndex: 5 }]);
  assert.equal(decoded.header.Tessellation.length, 1); assert.equal(decoded.header.Tessellation[0].TessellationIndexBuffer, 0xffffffff);
  assert.deepEqual(encodeMetalCode(decoded), bytes);
});
