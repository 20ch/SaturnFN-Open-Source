'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { Reader, value, props } = require('../lib/readprops');
function baseInput() {
  const b = Buffer.alloc(40); let p = 0;
  const i32 = x => { b.writeInt32LE(x, p); p += 4; };
  i32(2); i32(1); i32(0); for (const x of [6, 1, 2, 3, 4]) i32(x); i32(2); i32(1);
  return b;
}
const names = ['None', 'Pin', 'MaterialExpression'];
test('reads UInt64 material hashes without losing high bits, including unversioned zero hashes', () => {
  const b = Buffer.alloc(8); b.writeBigUInt64LE(0xfedcba9876543210n);
  const r = new Reader(b, names); assert.equal(value(r, { type: 'UInt64Property' }), '0xfedcba9876543210'); assert.equal(r.p, 8);
  const mappings = { enums: {}, structs: { Test: { count: 1, props: { 0: { name: 'Hash', type: 'UInt64Property' } } } } };
  const zero = Buffer.from([0x80, 0x03, 1]); assert.deepEqual(props(new Reader(zero, names, 0, mappings), 'Test'), { Hash: '0x0000000000000000' });
  assert.throws(() => value(new Reader(b.subarray(0, 7), names), { type: 'UInt64Property' }), /bounds|range|offset/i);
});
test('reads UInt16 fields such as a material ShadingModelField', () => {
  const r = new Reader(Buffer.from([0x01, 0x80, 0xff]), names);
  assert.equal(value(r, { type: 'UInt16Property' }), 0x8001); assert.equal(r.p, 2);
});
test('decodes all native material input layouts and consumes their exact byte lengths', () => {
  const base = { OutputIndex: 2, InputName: 'Pin', Mask: 6, MaskR: 1, MaskG: 2, MaskB: 3, MaskA: 4, ExpressionName: 'MaterialExpression_0' };
  for (const struct of ['ExpressionInput', 'MaterialAttributesInput']) {
    const r = new Reader(baseInput(), names); assert.deepEqual(value(r, { type: 'StructProperty', struct }), base); assert.equal(r.p, 40);
  }
  const cases = [
    ['ScalarMaterialInput', Buffer.from([0, 0, 0xc0, 0x3f]), 1.5],
    ['ColorMaterialInput', Buffer.from([2, 4, 8, 16]), { b: 2, g: 4, r: 8, a: 16 }],
    ['VectorMaterialInput', Buffer.from([0, 0, 0x80, 0x3f, 0, 0, 0, 0x40, 0, 0, 0x40, 0x40]), { x: 1, y: 2, z: 3 }],
    ['Vector2MaterialInput', Buffer.from([0, 0, 0x80, 0x3f, 0, 0, 0, 0x40]), { x: 1, y: 2 }],
  ];
  for (const [struct, constant, expected] of cases) {
    const buffer = Buffer.concat([baseInput(), Buffer.from([1, 0, 0, 0]), constant]), r = new Reader(buffer, names);
    assert.deepEqual(value(r, { type: 'StructProperty', struct }), { ...base, UseConstant: true, Constant: expected }); assert.equal(r.p, buffer.length);
    assert.throws(() => value(new Reader(buffer.subarray(0, buffer.length - 1), names), { type: 'StructProperty', struct }), /bounds|range|offset/i);
  }
});
test('preserves repeated unversioned static array slots, sparse indices and zero masks', () => {
  const mappings = { enums: {}, structs: { Test: { count: 4, props: {
    0: { name: 'Array', type: 'FloatProperty' }, 1: { name: 'Array', type: 'FloatProperty' }, 2: { name: 'Other', type: 'IntProperty' }, 3: { name: 'Array', type: 'FloatProperty' },
  } } } };
  const data = Buffer.alloc(15); data.writeUInt16LE((4 << 9) | 128 | 256); data[2] = 2; data.writeFloatLE(1.25, 3); data.writeInt32LE(4, 7); data.writeFloatLE(3.5, 11);
  const reader = new Reader(data, [], 0, mappings); assert.deepEqual(props(reader, 'Test'), { Array: [1.25, 0, 3.5], Other: 4 }); assert.equal(reader.p, data.length);
  const sparse = Buffer.alloc(6); sparse.writeUInt16LE(1 | (1 << 9) | 256); sparse.writeFloatLE(2.5, 2);
  const result = props(new Reader(sparse, [], 0, mappings), 'Test'); assert.equal(result.Array.length, 2); assert.equal(0 in result.Array, false); assert.equal(result.Array[1], 2.5);
});
