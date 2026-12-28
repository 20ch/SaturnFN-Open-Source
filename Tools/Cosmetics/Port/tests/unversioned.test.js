'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { Cursor, readStruct } = require('../lib/unversioned');

const mappings = {
  enums: {},
  structs: {
    Sample: { count: 3, props: [
      { index: 0, name: 'Count', type: 'IntProperty' },
      { index: 1, name: 'Position', type: 'StructProperty', struct: 'Vector' },
      { index: 2, name: 'Label', type: 'NameProperty' },
    ] },
    NiagaraTypeDefinition: { count: 2, props: [
      { index: 0, name: 'ClassStructOrEnum', type: 'ObjectProperty' },
      { index: 1, name: 'UnderlyingType', type: 'UInt16Property' },
    ] },
    Holder: { count: 1, props: [{ index: 0, name: 'Offsets', type: 'ArrayProperty', inner: { type: 'StructProperty', struct: 'NiagaraVariableWithOffset' } }] },
  },
};
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const f32 = n => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const name = index => Buffer.concat([i32(index), i32(0)]);
// A single, final header fragment.
const fragment = (skip, count, hasZeroes) => u16(skip | (hasZeroes ? 0x80 : 0) | 0x100 | (count << 9));

test('typed struct keeps field order, zero-mask defaults and native binary structs', () => {
  const data = Buffer.concat([fragment(0, 3, true), Buffer.from([0b100]), i32(7), f32(1), f32(2), f32(3)]);
  const result = readStruct(new Cursor(data, ['None']), mappings, 'Sample');
  assert.deepEqual(result.properties.map(p => [p.name, p.zero]), [['Count', false], ['Position', false], ['Label', true]]);
  assert.equal(result.properties[0].value, 7);
  assert.deepEqual(result.properties[1].value, { struct: 'Vector', native: { x: 1, y: 2, z: 3 } });
  assert.equal(result.properties[2].value, 'None');
});

test('17.40 Niagara variables read their inline type definition and offset', () => {
  const variable = Buffer.concat([name(1), fragment(0, 2, false), i32(-3), u16(1), i32(8)]);
  const data = Buffer.concat([fragment(0, 1, false), i32(1), variable]);
  const result = readStruct(new Cursor(data, ['None', 'Particles.Position']), mappings, 'Holder');
  const [entry] = result.properties[0].value;
  assert.equal(entry.struct, 'NiagaraVariableWithOffset');
  assert.equal(entry.native.name, 'Particles.Position');
  assert.equal(entry.native.offset, 8);
  assert.deepEqual(entry.native.typeDef.properties.map(p => [p.name, p.value]), [['ClassStructOrEnum', -3], ['UnderlyingType', 1]]);
});

test('material inputs are read with their native serializer, keeping the next field aligned', () => {
  const schema = { MaterialSample: { count: 2, props: [
    { index: 0, name: 'EmissiveColor', type: 'StructProperty', struct: 'ColorMaterialInput' },
    { index: 1, name: 'After', type: 'IntProperty' },
  ] } };
  const input = Buffer.concat([i32(0), name(0), i32(0), i32(0), i32(0), i32(0), i32(0), name(1), i32(0), Buffer.from([1, 2, 3, 4])]);
  const data = Buffer.concat([fragment(0, 2, false), input, i32(5)]);
  const result = readStruct(new Cursor(data, ['None', 'MaterialExpressionMultiply_1']), { enums: {}, structs: schema }, 'MaterialSample');
  assert.equal(result.properties[0].value.native.expressionName, 'MaterialExpressionMultiply_1');
  assert.deepEqual(result.properties[0].value.native.constant, { b: 1, g: 2, r: 3, a: 4 });
  assert.equal(result.properties[1].value, 5);
});

test('an index outside the schema fails instead of being skipped', () => {
  const data = Buffer.concat([fragment(5, 1, false), i32(0)]);
  assert.throws(() => readStruct(new Cursor(data, ['None']), mappings, 'Sample'), /no property at index 5/);
});

test('zero-masked soft references keep a writable empty path for style previews', () => {
  const schema = { SoftPaths: { count: 2, props: [
    { index: 0, name: 'Preview', type: 'SoftObjectProperty' },
    { index: 1, name: 'AnimClass', type: 'SoftClassProperty' },
  ] } };
  const result = readStruct(new Cursor(Buffer.concat([fragment(0, 2, true), Buffer.from([3])]), []), { structs: schema }, 'SoftPaths');
  assert.deepEqual(result.properties.map(p => p.value), [
    { assetPathName: 'None', subPathString: '' }, { assetPathName: 'None', subPathString: '' },
  ]);
});
