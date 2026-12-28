'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { TaggedWriter, NameTable, splitNumber } = require('../lib/tagged-writer');
const { readProps } = require('../lib/tagged');
const { R } = require('../lib/legacy');

const property = (name, field, value, extra = {}) => ({ name, field, value, index: 0, ...extra });
const typeDef = { struct: 'NiagaraTypeDefinition', properties: [
  property('ClassStructOrEnum', { type: 'ObjectProperty' }, -3),
  property('UnderlyingType', { type: 'UInt16Property' }, 1),
] };
const writer = () => new TaggedWriter({
  names: new NameTable(), mappings: { enums: { ENiagaraSimTarget: ['CPUSim', 'GPUComputeSim'] } },
  reference: index => index < 0 ? index - 10 : index,
  schema: struct => struct === 'Owner' ? { Count: {}, Target: {}, Offsets: {}, Enabled: {}, Sim: {} } : null,
});

test('unscoped C++ enums are written as bytes named without the enum prefix', () => {
  const w = new TaggedWriter({ names: new NameTable(), mappings: { enums: { EBlendMode: ['BLEND_Opaque', 'BLEND_Masked', 'BLEND_Translucent'] } }, reference: i => i, schema: () => null });
  const data = w.writeStruct({ struct: 'Material', properties: [property('BlendMode', { type: 'ByteProperty', enum: 'EBlendMode', unscoped: true }, 2)] });
  const { props } = readProps(new R(data, 0), w.names.names, i => i);
  assert.deepEqual([props[0].type, props[0].enum, props[0].value], ['ByteProperty', 'EBlendMode', 'BLEND_Translucent']);
});

test('FName numbers split the way the engine stores them', () => {
  assert.deepEqual(splitNumber('SpawnScript_0'), ['SpawnScript', 1]);
  assert.deepEqual(splitNumber('Frost_Blade'), ['Frost_Blade', 0]);
  assert.deepEqual(splitNumber('MI_Rune_01'), ['MI_Rune_01', 0]);
});

test('tagged output reads back with the 13.40 reader, remaps references and drops unknown fields', () => {
  const w = writer();
  const node = { struct: 'Owner', properties: [
    property('Count', { type: 'IntProperty' }, 42),
    property('Target', { type: 'ObjectProperty' }, -2),
    property('Enabled', { type: 'BoolProperty' }, true),
    property('Sim', { type: 'EnumProperty', enum: 'ENiagaraSimTarget', inner: { type: 'ByteProperty' } }, { raw: 0 }),
    property('Offsets', { type: 'ArrayProperty', inner: { type: 'StructProperty', struct: 'NiagaraVariableWithOffset' } },
      [{ struct: 'NiagaraVariableWithOffset', native: { name: 'Particles.Position', typeDef, offset: 8 } }]),
    property('OnlyIn1740', { type: 'IntProperty' }, 7),
  ] };
  const data = w.writeStruct(node), names = w.names.names;
  const { props } = readProps(new R(data, 0), names, i => i);
  assert.deepEqual(props.map(t => [t.name, t.type]), [['Count', 'IntProperty'], ['Target', 'ObjectProperty'], ['Enabled', 'BoolProperty'], ['Sim', 'EnumProperty'], ['Offsets', 'ArrayProperty']]);
  assert.equal(props[0].value, 42);
  assert.equal(props[1].value, -12);
  assert.equal(props[2].value, 1);
  assert.equal(props[3].value, 'ENiagaraSimTarget::CPUSim');
  assert.deepEqual([...w.dropped], [['Owner.OnlyIn1740', 1]]);

  // The array element is a nested tagged NiagaraVariableWithOffset.
  const offsets = props[4], at = offsets.valueAt + 4, inner = readProps(new R(data, at), names, i => i);
  assert.equal(data.readInt32LE(offsets.valueAt), 1);
  assert.equal(inner.props[0].struct, 'NiagaraVariableWithOffset');
  const element = readProps(new R(data, inner.props[0].valueAt), names, i => i).props;
  assert.deepEqual(element.map(t => [t.name, t.value ?? t.struct]), [['Offset', 8], ['Name', 'Particles.Position'], ['TypeDef', 'NiagaraTypeDefinition']]);
});
