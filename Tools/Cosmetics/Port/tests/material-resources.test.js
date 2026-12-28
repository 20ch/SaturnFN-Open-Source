'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { readMaterialResources, FrozenReader, FrozenWriter, decodeUniformExpressions, compareTypeLayouts, writeUniformExpressions13 } = require('../lib/material-resources');
const { planMaterialUniforms43 } = require('../lib/material-uniforms43');
const i = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value >>> 0); return b; };
function frame(format, frozen) {
  const modern = format === 'fn17', layout = Buffer.concat([i(modern ? 8 : -1), i(modern ? 21 : 1)]);
  const deps = Buffer.concat([i(1), Buffer.alloc(8, 7), i(modern ? 508 : 420), Buffer.alloc(20, modern ? 2 : 3)]), pointers = Buffer.concat([i(0), i(0)]), patches = Buffer.concat(Array.from({ length: modern ? 3 : 2 }, () => i(0)));
  const body = Buffer.concat([i(1), i(1), i(4), i(3), Buffer.alloc(20, 8), layout, ...(modern ? [layout] : []), i(frozen.length), frozen,
    ...(modern ? [deps, pointers, patches] : [patches, pointers, deps]), i(1), ...(modern ? [Buffer.from([0])] : []), Buffer.alloc(20, 9)]);
  return Buffer.concat([i(1), i(0), i(1), i(0), Buffer.from([3, 4]), i(body.length), body]);
}
test('reads both measured native resource profiles without confusing pointer/dependency order', () => {
  const old = readMaterialResources(frame('fn13', Buffer.alloc(420)), 0, { format: 'fn13' });
  const next = readMaterialResources(frame('fn17', Buffer.alloc(508)), 0, { format: 'fn17' });
  assert.equal(old.resources[0].resourceHash, '09'.repeat(20)); assert.equal(next.resources[0].platform, 0);
  assert.deepEqual(compareTypeLayouts(next.resources[0], old.resources[0]), [{ typeHash: '0707070707070707', sourceSize: 508, targetSize: 420, identicalLayoutHash: false }]);
  assert.throws(() => readMaterialResources(frame('fn17', Buffer.alloc(508)), 0, { format: 'fn13' }));
  assert.throws(() => readMaterialResources(frame('fn13', Buffer.alloc(420)).subarray(0, -1), 0, { format: 'fn13' }), /bounds/);
});
test('source frozen arrays use signed low32 relative pointers instead of sign-extended pointer64', () => {
  const frozen = Buffer.alloc(532); frozen.writeInt32LE((512 - 96) * 2 + 1, 96); frozen.writeInt32LE(-1, 100); frozen.writeInt32LE(1, 104); frozen.writeInt32LE(1, 108); frozen.writeUInt32LE(123, 512);
  const resource = { format: 'fn17', frozen, namePatches: [] }, f = new FrozenReader(resource);
  assert.deepEqual(f.records(96, 4, p => f.data.readUInt32LE(p)), [123]);
  frozen.writeInt32LE(2, 108); assert.throws(() => f.array(96), /descriptor/);
});
test('43.11 compact vertex copies preserve numeric lanes and relocate resource bindings', () => {
  const defaults = Buffer.alloc(16);
  [0.5, 0.75, 1, 0.25].forEach((value, index) => defaults.writeFloatLE(value, index * 4));
  const uniforms = {
    preshaderVectors: 2, preshaderBytecode: Buffer.from([0x0f]), defaults,
    numericParameters: [{ name: 'Color', type: 1, defaultOffset: 0 }],
    evaluations: [{ parameterIndex: 0, byteOffset: 4, components: 3 }],
    uniformBuffer: { constantBufferSize: 48, resources: [{ offset: 32, type: 5 }, { offset: 40, type: 8 }] },
    compactVertexUniforms: [{
      buffer: { name: 'MaterialVS', constantBufferSize: 32, resources: [{ offset: 16, type: 5 }, { offset: 24, type: 8 }] },
      vectors: 1, copies: [{ sourceOffset: 16, destinationOffset: 0, size: 32 }],
    }],
  };
  const plan = planMaterialUniforms43(uniforms);
  assert.deepEqual(plan.directWrites, [{ parameterIndex: 0, byteOffset: 4, defaultValue: [0.5, 0.75, 1] }]);
  assert.deepEqual(plan.vertexBuffers, [{ name: 'MaterialVS', numericBytes: 16,
    numeric: [{ sourceOffset: 16, destinationOffset: 0, size: 16 }],
    resources: [{ sourceOffset: 32, destinationOffset: 16, type: 5 }, { sourceOffset: 40, destinationOffset: 24, type: 8 }],
  }]);
  assert.equal(plan.requiresPreshaderExecution, true);
  uniforms.uniformBuffer.resources[0].type = 8;
  assert.throws(() => planMaterialUniforms43(uniforms), /unpaired resource/);
});
test('emits native13 uniform parameter layouts and preserves shader buffer values/opcode bytes', () => {
  const value = { vectorPreshaders: [], scalarPreshaders: [{ opcodeOffset: 0, opcodeSize: 3 }], scalarParameters: [{ name: 'Time', index: -1, association: 2, value: 12.5 }],
    vectorParameters: [{ name: 'Glow', index: -1, association: 2, value: [1, 2, 3, 4] }], textureParameters: [[{ name: 'Map', index: -1, association: 2, textureIndex: 3, samplerSource: 0, virtualTextureLayer: 255 }], [], [], [], []],
    externalTextureCount: 0, virtualTextureStackCount: 0, parameterCollections: ['3a05e21bba0d7b4782650ccdeb173865'], preshaderNames: [], preshaderBytecode: Buffer.from([3, 0, 0]),
    uniformBuffer: { constantBufferSize: 48, staticSlot: 255, resources: [{ memberOffset: 32, memberType: 5 }], name: 'Material', hash: 987 }, compilationFlags: Buffer.from('0102030405060708', 'hex'), shaderContentHash: '11'.repeat(20) };
  const writer = new FrozenWriter(), report = writeUniformExpressions13(writer, value, { Time: '12', Glow: '34', Map: '56' });
  const decoded = decodeUniformExpressions({ format: 'fn13', frozen: writer.finish(), namePatches: [] });
  assert.deepEqual(decoded.scalarParameters, [{ ...value.scalarParameters[0], nameHash: '12' }]); assert.deepEqual(decoded.vectorParameters[0].value, [1, 2, 3, 4]);
  assert.deepEqual(decoded.textureParameters[0][0], { ...value.textureParameters[0][0], nameHash: '56' }); assert.deepEqual(decoded.uniformBuffer, value.uniformBuffer);
  assert.deepEqual(decoded.preshaderBytecode, value.preshaderBytecode); assert.deepEqual(decoded.compilationFlags, value.compilationFlags); assert.equal(report.runtimeCompatible, false);
  assert.deepEqual(decoded.parameterCollections, value.parameterCollections);
  assert.throws(() => writeUniformExpressions13(new FrozenWriter(), value, {}), /verified parameter name hash/);
  assert.throws(() => writeUniformExpressions13(new FrozenWriter(), { ...value, externalTextureCount: 1 }, {}), /external textures/);
  assert.throws(() => writeUniformExpressions13(new FrozenWriter(), { ...value, parameterCollections: ['3a05'] }, { Time: '12', Glow: '34', Map: '56' }), /StateIds/);
});
