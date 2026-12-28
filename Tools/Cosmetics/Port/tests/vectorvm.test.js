'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { decode, narrowExternalFunctionIndices, constantOperands, OPCODES } = require('../lib/vectorvm');
const { remapConstants, remapOffset, tablesFor, useOriginWorldTile } = require('../lib/niagara-constants');
const { specializeNiagaraInterfaces } = require('../lib/niagara-interfaces');
const { bindInstanceSeed, prepareInstanceSeeds } = require('../lib/niagara-instance-seed');
const { lowerMatrixCalls } = require('../lib/vectorvm-matrix');

const op = name => OPCODES.indexOf(name);

test('specializes the original sprite sheet query and preserves the remaining binding', () => {
  const bindings = [
    { name: 'GetSubUVDetails', owner: 'Sprite Renderer', inputs: 0, outputs: 3 },
    { name: 'SampleCurve', owner: 'Curve', inputs: 1, outputs: 1 },
  ];
  const usage = 'ParticleUpdateScript', externalSize = 0;
  const result = specializeNiagaraInterfaces({
    bytecode: [op('external_func_call'), 0, 0, 5, 0, 6, 0, 255, 255,
      op('external_func_call'), 1, 0, 6, 128, 7, 0, op('done')],
    literals: Buffer.alloc(0), usage, externalSize, bindings,
    interfaces: new Map([['Sprite Renderer', {
      type: 'NiagaraDataInterfaceSpriteRendererInfo', renderer: { bSubImageBlend: true, SubImageSize: { x: 8, y: 4 } },
    }]]),
  });
  assert.equal(result.literals.readInt32LE(0), -1);
  assert.equal(result.literals.readFloatLE(4), 8);
  assert.deepEqual(result.bindings, bindings.slice(1));
  const converted = remapConstants(result.bytecode, { usage, externalSize, sourceVersion: '43.11',
    literalSize: result.literals.length, externalFunctions: result.bindings });
  const program = decode(converted, result.bindings);
  assert.deepEqual(program.map(({ op, fields }) => [op, fields]), [
    ['bit_or', [5]], ['bit_or', [6]], ['external_func_call', [0]], ['done', []],
  ]);
  assert.deepEqual(constantOperands(program).map(s => s.value), [576, 576, 580, 580]);
});

test('retains both branches of the Niagara quality mask', () => {
  const input = {
    bytecode: [op('external_func_call'), 0, 0, 3, 0, op('done')],
    literals: Buffer.alloc(0), usage: 'ParticleUpdateScript', externalSize: 0,
    bindings: [{ name: 'IsActive', owner: 'Platform Set', inputs: 0, outputs: 1 }],
    interfaces: new Map([['Platform Set', { type: 'NiagaraDataInterfacePlatformSet', platforms: { QualityLevelMask: -8 } }]]),
  };
  assert.equal(specializeNiagaraInterfaces({ ...input, qualityLevel: 2 }).literals.readInt32LE(), 0);
  assert.equal(specializeNiagaraInterfaces({ ...input, qualityLevel: 3 }).literals.readInt32LE(), -1);
  assert.throws(() => specializeNiagaraInterfaces(input), /requires a quality level/);
});
const u16 = n => [n & 0xff, n >> 8];

// Particle update: Age += Global.WorldDeltaTime, a curve sampled from a
// register, then the emitter seed written out as a constant value.
const program = [
  op('enter_stat_scope'), ...u16(608),                                     // scope index = first literal
  op('add'), 0b10, ...u16(0), ...u16(0), ...u16(1),                         // r1 = r0 + c0
  op('external_func_call'), 0, ...u16(0x8000 | 1), ...u16(2),              // r2 = SampleCurve(r1)
  op('outputdata_int32'), 0b01, ...u16(0), ...u16(3), ...u16(596), ...u16(0), // write c596 at index r3
  op('exit_stat_scope'),
  op('done'),
];
const curve = [{ inputs: 1, outputs: 1 }];

test('decodes operands, constant flags and the end of the program', () => {
  const instructions = decode(program, curve);
  assert.deepEqual(instructions.map(i => i.op), ['enter_stat_scope', 'add', 'external_func_call', 'outputdata_int32', 'exit_stat_scope', 'done']);
  assert.deepEqual(instructions[1].sources.map(s => [s.constant, s.value]), [[false, 0], [true, 0]]);
  assert.deepEqual(instructions[2].sources.map(s => [s.constant, s.value]), [[false, 1]], 'bit 15 marks a register input');
  assert.deepEqual(instructions[3].sources.map(s => [s.constant, s.value]), [[false, 3], [true, 596]], 'bit 0 is the written value');
  assert.deepEqual(constantOperands(instructions).map(s => s.value), [608, 0, 596]);
});

test('rejects trailing bytes and unknown opcodes', () => {
  assert.throws(() => decode([...program, 0], curve), /after done/);
  assert.throws(() => decode([200]), /Unknown VectorVM opcode/);
});

test('converts 43.11 call indices while preserving input and output operands', () => {
  const wideCall = [op('external_func_call'), ...u16(1), ...u16(0x8005), ...u16(2)];
  const wide = [...wideCall, ...wideCall, op('done')];
  const bindings = [...curve, ...curve];
  const modern = decode(wide, bindings, { wideExternalFunctionIndices: true });
  const legacy = narrowExternalFunctionIndices(wide, bindings);
  assert.deepEqual([...legacy], [
    op('external_func_call'), 1, ...u16(0x8005), ...u16(2),
    op('external_func_call'), 1, ...u16(0x8005), ...u16(2), op('done'),
  ]);
  assert.deepEqual(decode(legacy, bindings).map(i => [i.op, i.fields, i.outputs]),
    modern.map(i => [i.op, i.fields, i.outputs]));
});

test('rejects 43.11 call indices outside the legacy function table range', () => {
  const bindings = Array.from({ length: 257 }, () => ({ inputs: 0, outputs: 0 }));
  const code = [op('external_func_call'), ...u16(256), op('done')];
  assert.throws(() => narrowExternalFunctionIndices(code, bindings), /exceeds the UE4 range: 256/);
});

test('moves particle constants past the smaller 13.40 Global and System tables', () => {
  const update = tablesFor('ParticleUpdateScript', 0);
  assert.equal(remapOffset(0, update, 100), 0);              // Global.WorldDeltaTime
  assert.equal(remapOffset(480, update, 100), 448);          // Owner.Position
  assert.equal(remapOffset(580, update, 100), 548);          // Emitter.TotalSpawnedParticles
  assert.equal(remapOffset(596, update, 100), 560);          // EmitterInstanceSeed → EmitterRandomSeed
  assert.equal(remapOffset(608, update, 100), 576);          // first literal
  assert.equal(remapOffset(32 + 12, update, 100), 16 + 12); // System.EngineSystemAge
  assert.throws(() => remapOffset(32 + 16, update, 100), /System parameter at \+16/);
  assert.throws(() => remapOffset(16, update, 100), /Global parameter at \+16/);
  assert.throws(() => remapOffset(708, update, 100), /past the script literals/);
});

test('interpolated spawn scripts shift twice, system scripts once', () => {
  const spawn = tablesFor('ParticleSpawnScriptInterpolated', 24);
  assert.equal(remapOffset(1240, spawn, 156), 1176);         // previous frame External
  assert.equal(remapOffset(1272, spawn, 156), 1208);         // literal
  assert.equal(remapOffset(40, tablesFor('SystemUpdateScript', 4), 20), 24);
  assert.equal(tablesFor('EmitterSpawnScript', 0), null);
});

test('rewrites every constant operand, stat scopes included', () => {
  const remapped = remapConstants(program, { usage: 'ParticleUpdateScript', externalSize: 0, literalSize: 4, externalFunctions: curve });
  assert.deepEqual(constantOperands(decode(remapped, curve)).map(s => s.value), [576, 0, 560]);
  assert.equal(decode(remapped, curve)[2].sources[0].value, 1, 'register operands are untouched');
});

test('43.11 interpolated spawns preserve both frame tables and the script literals', () => {
  const spawn = tablesFor('ParticleSpawnScriptInterpolated', 24, '43.11');
  assert.equal(remapOffset(496, spawn, 12), 448);             // Owner.Position
  assert.equal(remapOffset(1304, spawn, 12), 1176);           // previous frame External
  assert.equal(remapOffset(1328, spawn, 12), 1200);           // first literal
  assert.throws(() => remapOffset(592, spawn, 12), /Owner parameter at \+496/);
  assert.throws(() => remapOffset(628, spawn, 12), /Emitter parameter at \+20/);
});

test('43.11 bytecode narrows external calls and relocates their constant operands', () => {
  const wide = [
    op('enter_stat_scope'), ...u16(644),
    op('external_func_call'), ...u16(0), ...u16(640), ...u16(2),
    op('exit_stat_scope'), op('done'),
  ];
  const legacy = remapConstants(wide, {
    sourceVersion: '43.11', usage: 'ParticleUpdateScript', externalSize: 4, literalSize: 4, externalFunctions: curve,
  });
  assert.deepEqual(constantOperands(decode(legacy, curve)).map(s => s.value), [580, 576]);
});

test('both frames read the same instance seed without changing the emitter seed or the other parameters', () => {
  const usage = 'ParticleSpawnScriptInterpolated';
  const { offset, store } = bindInstanceSeed({ ParameterSize: 4, ParameterData: [1, 2, 3, 4, 5, 6, 7, 8],
    SortedParameterOffsets: [{ name: 'PREV_Emitter.Rate', offset: 4 }, { name: 'Emitter.Rate', offset: 0 }] },
    { name: 'Wind.SaturnInstanceSeed', typeDef: 'int' }, usage);
  assert.equal(offset, 4);
  assert.equal(store.ParameterSize, 8);
  assert.equal(store.SortedParameterOffsets.find(p => p.name === 'PREV_Emitter.Rate').offset, 8);
  assert.deepEqual(store.ParameterData, [1, 2, 3, 4, 0, 0, 0, 0, 5, 6, 7, 8, 0, 0, 0, 0]);
  const tables = tablesFor(usage, 4, '43.11', offset);
  assert.equal(remapOffset(628, tables, 4), 580);
  assert.equal(remapOffset(644 + 628, tables, 4), 580);
  assert.equal(remapOffset(624, tables, 4), 560);
  assert.equal(remapOffset(644 + 640, tables, 4), 1160);
  assert.equal(remapOffset(1288, tables, 4), 1168);
});

test('system spawn generates one persistent integer per emitter and update copies it', () => {
  const bytecode = [op('acquireindex'), 1, ...u16(0), ...u16(32), ...u16(0), op('done')];
  const template = { name: 'Emitter.RandomSeed', typeDef: { kind: 'int' } };
  const vm = { ByteCode: { Data: bytecode }, ScriptLiterals: [255, 255, 255, 255], NumTempRegisters: 1, Attributes: [template] };
  const data = { Variables: [template], VariableLayouts: [{ LayoutInfo: { NumInt32Components: 1, ComponentsOffsets: [0, 0] } }],
    TotalInt32Components: 1, TotalFloatComponents: 0 };
  const scripts = ['SystemSpawnScript', 'SystemUpdateScript'].map((usage, index) => ({ usage, index, vm, externalSize: 0 }));
  const result = prepareInstanceSeeds(data, scripts, ['Wind', 'Dust']);
  assert.equal(result.dataSet.TotalInt32Components, 3);
  assert.deepEqual(result.columns.map(c => c.variable.name), ['Wind.SaturnInstanceSeed', 'Dust.SaturnInstanceSeed']);
  const [spawn, update] = result.programs.map(p => decode(p.bytecode));
  assert.deepEqual(spawn.map(x => x.op), ['acquireindex', 'randomi', 'outputdata_int32', 'randomi', 'outputdata_int32', 'done']);
  assert.deepEqual(update.filter(x => x.op.startsWith('inputdata')).map(x => x.fields), [[0, 1, 1], [0, 2, 2]]);
  for (const program of [spawn, update]) {
    assert.deepEqual(program.filter(x => x.op.startsWith('outputdata')).map(x => x.fields), [[0, 1], [0, 2]]);
  }
});

test('lowers only the recognized origin tile multiply-add and retains the particle position', () => {
  const bytecode = Buffer.from([op('mad'), 3, ...u16(592), ...u16(604), ...u16(3), ...u16(5), op('done')]);
  const args = { bytecode, literals: Buffer.alloc(0), bindings: [], usage: 'ParticleUpdateScript', externalSize: 0 };
  const result = useOriginWorldTile(args);
  assert.equal(result.conversions, 1);
  assert.equal(result.literals.readFloatLE(), 0);
  const target = remapConstants(result.bytecode, { usage: args.usage, externalSize: 0, sourceVersion: '43.11', literalSize: 4 });
  const [mad] = decode(target);
  assert.deepEqual(mad.sources.map(s => [s.constant, s.value]), [[true, 576], [true, 576], [false, 3]]);
  assert.throws(() => useOriginWorldTile({ ...args, bytecode: [op('mul'), 3, ...u16(592), ...u16(604), ...u16(5), op('done')] }), /Unrecognized/);
});

test('lowers the modern matrix call while aligning the following native instructions', () => {
  const bindings = [{ Name: 'FastMatrixToQuaternion', OwnerName: 'FastPathLibrary', InputParamLocations: Array(16).fill(true), NumOutputs: 4 }];
  const inputs = Array.from({ length: 16 }, (_, i) => u16(0x8000 | i)).flat();
  const bytecode = Buffer.from([op('external_func_call'), 0, ...inputs, ...u16(16), ...u16(17), ...u16(18), ...u16(19),
    op('inputdata_float'), ...u16(0), ...u16(0), ...u16(20), op('done')]);
  const result = lowerMatrixCalls({ bytecode, literals: Buffer.alloc(0), numTempRegisters: 21 }, bindings, 16);
  assert.deepEqual(result.externalIndices, []);
  const ops = decode(result.bytecode);
  assert.deepEqual(ops.filter(o => o.op === 'bit_or').map(o => o.fields[0]), [16, 17, 18, 19]);
  assert.deepEqual(ops.slice(-2).map(o => o.op), ['inputdata_float', 'done']);
});

test('skeletal and collision calls match the shorter 13.40 interfaces', () => {
  const usage = 'ParticleUpdateScript', externalSize = 0;
  const oldExternalStart = tablesFor(usage, externalSize, '43.11').reduce((size, t) => size + t.source, 0);
  const bindings = [{ name: 'GetSkinnedBoneDataWSInterpolated', inputs: 3, outputs: 13 },
    { name: 'PerformCollisionQueryAsyncCPU', inputs: 11, outputs: 12 }];
  const outputRegisters = [10, 11, 12, 13, 14, 15, 16, 65535, 65535, 65535, 20, 21, 22];
  const bone = [op('external_func_call'), ...u16(0), ...u16(0x8001), ...u16(0x8002), ...u16(0x8003), ...outputRegisters.flatMap(u16)];
  const collision = [op('external_func_call'), ...u16(1), ...Array.from({ length: 10 }, (_, i) => u16(0x8000 | i)).flat(),
    ...u16(oldExternalStart), ...Array.from({ length: 11 }, (_, i) => u16(i + 30)).flat(), ...u16(65535)];
  const result = specializeNiagaraInterfaces({ bytecode: Buffer.from([...bone, ...collision, op('done')]),
    literals: Buffer.alloc(4), usage, externalSize, bindings, interfaces: new Map() });
  const [skel, col] = decode(result.bytecode, result.bindings, { wideExternalFunctionIndices: true });
  assert.deepEqual(skel.outputs, [10, 11, 12, 13, 14, 15, 16, 20, 21, 22]);
  assert.equal(col.sources.length, 10);
  assert.equal(col.outputs.length, 11);
});
