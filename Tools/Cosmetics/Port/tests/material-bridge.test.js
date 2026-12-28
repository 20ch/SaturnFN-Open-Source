'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { FrozenWriter, FrozenReader, decodeUniformExpressions, decodeShaderObjects, readMaterialResources } = require('../lib/material-resources');
const { planMaterialBridge, transplantMaterial13, encodeMaterialResources13 } = require('../lib/material-bridge');
const vfType = '1234567890abcdef', typeHash = n => String(n).padStart(16, '0');
function fixture(format, types, collections = []) {
  const modern = format === 'fn17', w = new FrozenWriter(modern ? 508 : 420), patches = [];
  w.array(320, collections.length, 16, (p, i) => Buffer.from(collections[i], 'hex').copy(w.data, p));
  if (modern) w.pointer = function(at, target) { this.data.writeInt32LE((target - at) * 2 + 1, at); this.data.writeInt32LE(-1, at + 4); };
  const map = w.reserve(104); w.data[88] = modern ? 0 : 16; w.data[map + 88] = w.data[88]; w.data.writeBigUInt64LE(BigInt('0x' + vfType), map + 96);
  w.array(96, 1, 8, p => w.pointer(p, map));
  const shaders = types.map((type, i) => {
    const at = w.reserve(modern ? 256 : 240), typeAt = at + (modern ? 176 : 160);
    w.data.writeBigUInt64LE(BigInt(i * 2 + 1), typeAt); w.data.writeBigUInt64LE(1n, typeAt + 8);
    w.data.writeUInt32LE(0, typeAt + 16); w.data.writeInt32LE(i, typeAt + 20); w.data.writeUInt32LE(80 + i, typeAt + 24);
    w.data.writeUInt16LE(0xffff, at + (modern ? 224 : 208)); w.data.writeUInt16LE(0xffff, at + (modern ? 240 : 224));
    w.data.fill(i + 10, at + (modern ? 248 : 226), at + (modern ? 256 : 234));
    // One parameter collection slot per collection (FMaterialShader::ParameterCollectionUniformBuffers).
    w.array(at + (modern ? 208 : 192), collections.length, 2, (p, j) => w.data.writeUInt16LE(j, p)); return at;
  });
  w.array(map + 24, types.length, 8, (p, i) => w.data.writeBigUInt64LE(BigInt('0x' + typeHash(types[i])), p));
  w.array(map + 40, types.length, 4, () => {}); w.array(map + 56, types.length, 8, (p, i) => w.pointer(p, shaders[i]));
  const buckets = w.reserve(4, 4), next = w.reserve(types.length * 4, 4);
  w.pointer(map, buckets); w.pointer(map + 8, next); w.data.writeUInt32LE(types.length - 1, buckets); w.data.writeUInt32LE(types.length, map + 20);
  types.forEach((_, i) => w.data.writeUInt32LE(i ? i - 1 : 0xffffffff, next + i * 4));
  w.data.writeUInt32LE(48, 336); w.data[340] = 255; w.data.writeUInt32LE(123, modern ? 472 : 384);
  w.string(modern ? 456 : 368, 'Material');
  if (modern) {
    w.array(144, 1, 24, p => { patches.push({ offset: p, width: 12, name: 'Time' }); w.data.writeInt32LE(-1, p + 12); w.data[p + 16] = 2; w.data.writeFloatLE(42, p + 20); });
    w.array(128, 1, 8, p => { w.data.writeUInt32LE(0, p); w.data.writeUInt32LE(3, p + 4); });
    w.array(288, 3, 1, (p, i) => { w.data[p] = [3, 0, 0][i]; });
  }
  return { format, frozen: w.finish(), namePatches: patches, vtablePatches: [], sharedCode: true, qualityLevel: 1, featureLevel: 3,
    shaderMapId: (modern ? 'ab' : 'cd').repeat(20), resourceHash: (modern ? '12' : '34').repeat(20), targetLayout: { maxFieldAlignment: 0xffffffff, flags: 1 },
    pointerTable: { shaderTypes: types.map(typeHash), vertexFactories: [vfType] }, typeDependencies: [] };
}
test('transplants original uniform expressions while retaining the measured native shader objects', () => {
  const source = fixture('fn17', [1, 3]), target = fixture('fn13', [1, 2, 3]);
  const result = transplantMaterial13({ sourceResource: source, targetResource: target, nameHashes: { Time: 'abcd' }, codeIndices: { 0: 7, 1: 2 }, vertexFactoryTypes: [vfType] });
  assert.equal(result.runtimeCompatible, false); assert.deepEqual(result.plan.maps[0].removedNativeTypes, [typeHash(2)]);
  const uniforms = decodeUniformExpressions(result.resource), graph = decodeShaderObjects(result.resource), nativeGraph = decodeShaderObjects(target);
  assert.equal(uniforms.scalarParameters[0].value, 42); assert.equal(uniforms.scalarParameters[0].nameHash, 'abcd'); assert.deepEqual(uniforms.preshaderBytecode, Buffer.from([3, 0, 0]));
  assert.deepEqual(graph.shaders.map(s => s.resourceIndex), [7, 2]); assert.deepEqual(graph.meshMaps[0].shaderTypes, [typeHash(1), typeHash(3)]);
  for (const shader of graph.shaders) {
    const before = Buffer.from(target.frozen.subarray(shader.offset, shader.offset + 240)), after = Buffer.from(result.resource.frozen.subarray(shader.offset, shader.offset + 240));
    after.copy(before, 180, 180, 188); assert.deepEqual(after, before);
  }
  assert.equal(graph.shaders[1].offset, nativeGraph.shaders[2].offset);
  const f = new FrozenReader(result.resource), at = graph.meshMaps[0].offset;
  assert.equal(f.data.readUInt32LE(f.pointer(at).target), 1); assert.deepEqual([0, 1].map(i => f.data.readUInt32LE(f.pointer(at + 8).target + i * 4)), [0xffffffff, 0]);
  const encoded = encodeMaterialResources13([result.resource]);
  const decoded = readMaterialResources(encoded, 0, { format: 'fn13' }).resources[0];
  assert.deepEqual(decoded.frozen, result.resource.frozen); assert.equal(decoded.shaderMapId, source.shaderMapId);
});
test('an explicit shader type selection ports only the types the renderer requests', () => {
  const source = fixture('fn17', [1, 3]), target = fixture('fn13', [1, 2, 3]);
  const result = transplantMaterial13({ sourceResource: source, targetResource: target, nameHashes: { Time: 'abcd' }, codeIndices: { 1: 4 }, vertexFactoryTypes: [vfType], shaderTypes: [typeHash(3)] });
  const graph = decodeShaderObjects(result.resource);
  assert.deepEqual(graph.meshMaps[0].shaderTypes, [typeHash(3)]); assert.deepEqual(graph.shaders.map(s => s.resourceIndex), [4]);
  assert.deepEqual(result.plan.maps[0].removedSourceTypes, [typeHash(1)]); assert.deepEqual(result.plan.maps[0].removedNativeTypes, [typeHash(1), typeHash(2)]);
  assert.throws(() => planMaterialBridge(source, target, [vfType], [typeHash(2)]), /absent from the source/);
});
test('parameter collections take their 13.40 StateIds and need a slot in every reused shader object', () => {
  const id17 = '9a8242d836103d44a84c7075a2326e67', id13 = '3a05e21bba0d7b4782650ccdeb173865', other = '11'.repeat(16);
  const source = fixture('fn17', [1, 3], [id17]), target = fixture('fn13', [1, 2, 3], [id13]);
  const options = { sourceResource: source, targetResource: target, nameHashes: { Time: 'abcd' }, codeIndices: { 0: 7, 1: 2 }, vertexFactoryTypes: [vfType] };
  const result = transplantMaterial13({ ...options, parameterCollections: { [id17]: id13 } });
  assert.deepEqual(decodeUniformExpressions(result.resource).parameterCollections, [id13]);
  assert.throws(() => transplantMaterial13(options), /Missing the 13.40 StateId/);
  // The material lists its own collections: a template that read another one still lends its slot.
  assert.deepEqual(decodeUniformExpressions(transplantMaterial13({ ...options, parameterCollections: { [id17]: other } }).resource).parameterCollections, [other]);
  // A template without a slot for each collection would have the renderer bind past its shader objects' array.
  assert.throws(() => transplantMaterial13({ ...options, targetResource: fixture('fn13', [1, 2, 3]), parameterCollections: { [id17]: id13 } }), /0 parameter collection slots/);
});
test('requires a complete explicit mapping and refuses unsupported shader graphs', () => {
  const source = fixture('fn17', [1, 3]), target = fixture('fn13', [1, 2, 3]);
  assert.throws(() => planMaterialBridge(source, target, []), /explicit vertex factory/);
  assert.throws(() => planMaterialBridge(fixture('fn17', [1, 4]), target, [vfType]), /not fully represented/);
  assert.throws(() => transplantMaterial13({ sourceResource: source, targetResource: target, nameHashes: { Time: 'abcd' }, codeIndices: { 0: 7 }, vertexFactoryTypes: [vfType] }), /Missing output shader/);
  const graph = decodeShaderObjects(target), f = new FrozenReader(target), next = f.pointer(graph.meshMaps[0].offset + 8).target;
  target.frozen.writeUInt32LE(2, next + 8);
  assert.throws(() => transplantMaterial13({ sourceResource: source, targetResource: target, nameHashes: { Time: 'abcd' }, codeIndices: { 0: 7, 1: 2 }, vertexFactoryTypes: [vfType] }), /hash chain/);
  assert.throws(() => encodeMaterialResources13([source]), /without proxy/);
});
