'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { decodeProgram, auditPreshaders, foldPreshaderTextures13 } = require('../lib/preshader');

function texture(opcode = 37, { nameIndex = 0, index = -1, association = 2, textureIndex = 4 } = {}) {
  const b = Buffer.alloc(12); b[0] = opcode; b.writeUInt16LE(nameIndex, 1); b.writeInt32LE(index, 3); b[7] = association; b.writeInt32LE(textureIndex, 8); return b;
}
function uniforms(scalar = [], vector = []) {
  const parts = [...scalar, ...vector]; let at = 0;
  const headers = parts.map(bytes => { const header = { opcodeOffset: at, opcodeSize: bytes.length }; at += bytes.length; return header; });
  return { preshaderBytecode: Buffer.concat(parts), scalarPreshaders: headers.slice(0, scalar.length), vectorPreshaders: headers.slice(scalar.length),
    scalarParameters: [{ name: 'Time', value: 0 }, { name: 'AnimCurve', value: 0 }], vectorParameters: [{ name: 'RunesEmissive', value: [3.5, 5.25, 7, 1] }], preshaderNames: ['None', 'Override'] };
}
const swizzleX = Buffer.from([35, 1, 0, 0, 0, 0]);
const constValues = b => Array.from({ length: 4 }, (_, i) => b.readFloatLE(1 + i * 4));

test('audits original parameter indices, arithmetic boundaries and operand stack', () => {
  // Time, AnimCurve, subtract; an independent emissive-vector parameter.
  const value = uniforms([Buffer.from([3, 0, 0, 3, 1, 0, 6])], [Buffer.from([4, 0, 0])]);
  const audit = auditPreshaders(value);
  assert.equal(audit.programs[0].maxStack, 2);
  assert.deepEqual(audit.programs[0].operations.map(op => op.args?.name || op.name), ['Time', 'AnimCurve', 'Sub']);
  assert.equal(audit.programs[1].operations[0].args.name, 'RunesEmissive');
  const folded = foldPreshaderTextures13(value);
  assert.deepEqual(folded.value.preshaderBytecode, value.preshaderBytecode);
  assert.equal(folded.value.scalarParameters, value.scalarParameters);
  assert.equal(folded.value.vectorParameters, value.vectorParameters);
  assert.deepEqual(folded.report.folded, []);
});

test('folds fixed atlas size and texel size into equivalent native constants while moving subsequent headers', () => {
  const size = Buffer.concat([texture(), swizzleX]), texel = texture(38);
  const value = uniforms([size, Buffer.from([3, 1, 0])], [texel]);
  const before = Buffer.from(value.preshaderBytecode), converted = foldPreshaderTextures13(value, { 4: [64, 64, 1] });
  assert.deepEqual(converted.value.scalarPreshaders, [{ opcodeOffset: 0, opcodeSize: 23 }, { opcodeOffset: 23, opcodeSize: 3 }]);
  assert.deepEqual(converted.value.vectorPreshaders, [{ opcodeOffset: 26, opcodeSize: 17 }]);
  assert.deepEqual(constValues(converted.value.preshaderBytecode), [64, 64, 1, 0]);
  assert.deepEqual(converted.value.preshaderBytecode.subarray(17, 23), swizzleX);
  assert.deepEqual(constValues(converted.value.preshaderBytecode.subarray(26)), [1 / 64, 1 / 64, 1, 0]);
  assert.deepEqual(value.preshaderBytecode, before, 'source bytecode must remain unchanged');
  assert.equal(converted.report.folded.length, 2);
  assert.equal(converted.report.parameterOrderPreserved, true);
  assert.equal(auditPreshaders(converted.value).opcodes.some(op => op.opcode === 37 || op.opcode === 38), false);
});

test('texture folding requires measured dimensions and refuses replaceable texture parameters', () => {
  assert.throws(() => foldPreshaderTextures13(uniforms([texture()])), /dimensions must be verified/);
  for (const options of [{ nameIndex: 1 }, { index: 0 }, { association: 1 }, { textureIndex: -1 }]) {
    assert.throws(() => foldPreshaderTextures13(uniforms([texture(37, options)]), { 4: [64, 64, 1] }), /dimensions must be verified/);
  }
  for (const dimensions of [[0, 64, 1], [64, Infinity, 1], [64, 64], [64, 64, -1], [64, 64, 0x1000000]]) {
    assert.throws(() => foldPreshaderTextures13(uniforms([texture()]), { 4: dimensions }), /dimensions must be verified/);
  }
});

test('rejects malformed bytecode, parameter references and overlapping program headers', () => {
  assert.throws(() => auditPreshaders(uniforms([Buffer.from([5])])), /stack underflow/);
  assert.throws(() => auditPreshaders(uniforms([Buffer.from([3, 2, 0])])), /parameter index/);
  assert.throws(() => auditPreshaders(uniforms([Buffer.from([3, 0])])), /Truncated/);
  assert.throws(() => auditPreshaders(uniforms([Buffer.from([255])])), /Unsupported/);
  assert.throws(() => auditPreshaders(uniforms([Buffer.from([1, 1])])), /exactly one/);
  const overlap = uniforms([Buffer.from([1])], [Buffer.from([1])]); overlap.vectorPreshaders[0].opcodeOffset = 0;
  assert.throws(() => auditPreshaders(overlap), /overlap/);
  const unreferenced = uniforms([Buffer.from([1])]); unreferenced.preshaderBytecode = Buffer.from([1, 1]);
  assert.throws(() => auditPreshaders(unreferenced), /unreferenced/);
  const bounds = uniforms([Buffer.from([1])]); bounds.scalarPreshaders[0].opcodeSize = 2;
  assert.throws(() => auditPreshaders(bounds), /bounds/);
});

test('validates the exact component-swizzle operand width before copying arithmetic', () => {
  const invalid = uniforms([Buffer.from([1, 35, 1, 4, 0, 0, 0])]);
  assert.throws(() => auditPreshaders(invalid), /component swizzle/);
  const valid = uniforms([Buffer.from([1, 35, 1, 3, 255, 255, 255])]);
  assert.equal(decodeProgram(valid, valid.scalarPreshaders[0]).operations[1].args.components[0], 3);
});
