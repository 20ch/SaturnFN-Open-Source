'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { convertStatelessCurve, niagaraSpawnSchedule } = require('../lib/niagara-stateless');
const { compileStatelessMotion } = require('../lib/niagara-stateless-motion');
const { buildStatelessEmitter, EXTERNAL } = require('../lib/niagara-stateless-emitter');
const { decode, constantOperands, OPCODES } = require('../lib/vectorvm');

test('converts cooked RGBA curve samples without changing their order or time range', () => {
  const result = convertStatelessCurve({
    ValuesTimeRange: { x: 0.5, y: 1 },
    Values: [{ r: 2, g: 3, b: 4, a: 1 }, { r: 2, g: 3, b: 4, a: 0 }],
  });
  assert.equal(result.className, 'NiagaraDataInterfaceColorCurve');
  assert.deepEqual(result.properties, { ShaderLUT: [2, 3, 4, 1, 2, 3, 4, 0], LUTMinTime: 0.5, LUTMaxTime: 1,
    LUTInvTimeRange: 2, LUTNumSamplesMinusOne: 1, bUseLUT: true });
  assert.throws(() => convertStatelessCurve({ Values: [0, 1], AddressMode: 1 }), /non-default/);
});

test('emits the authored instantaneous spawn and leaves a disabled rate dormant', () => {
  const emitter = {
    EmitterState: { LoopBehavior: { name: 'Once' }, LoopDuration: { Min: 4, Max: 4 } },
    SpawnInfos: [
      { Type: { name: 'Rate' }, bEnabled: false, Rate: { Min: 40, Max: 40 } },
      { Type: 0, bEnabled: true, SpawnTime: 0, Amount: { Min: 6, Max: 6 } },
    ],
  };
  assert.deepEqual(niagaraSpawnSchedule(emitter), { duration: 4, bursts: [{ time: 0, count: 6 }] });
  emitter.SpawnInfos[1].bSpawnProbabilityEnabled = true;
  assert.throws(() => niagaraSpawnSchedule(emitter), /probability/);
});

const moduleOf = (name, properties = {}) => ({ className: 'NiagaraStatelessModule_' + name, properties });

function evaluate({ bytecode, literals, inputs, outputs }, values) {
  const regs = [];
  for (const [name, components] of Object.entries(inputs))
    components.forEach((reg, i) => { regs[reg] = values[name][i]; });
  const operations = {
    add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => a / b,
    mad: (a, b, c) => a * b + c, max: Math.max, neg: a => -a, exp: Math.exp,
    clamp: (x, lo, hi) => Math.max(lo, Math.min(x, hi)), cmplt: (a, b) => a < b,
    sin: Math.sin, cos: Math.cos, floor: Math.floor, rsq: a => 1 / Math.sqrt(a),
    cmpge: (a, b) => a >= b, select: (condition, a, b) => condition ? a : b,
    addi: (a, b) => (a + b) | 0, muli: Math.imul, bit_and: (a, b) => a & b,
    bit_rshift: (a, b) => a >> b, bit_xor: (a, b) => a ^ b, i2f: a => a,
  };
  for (const instruction of decode(Buffer.concat([bytecode, Buffer.from([OPCODES.indexOf('done')])])).slice(0, -1)) {
    const integer = /^(?:addi|muli|bit_)/.test(instruction.op);
    const args = instruction.sources.map(s => s.constant
      ? integer ? literals.readInt32LE(s.value) : literals.readFloatLE(s.value)
      : regs[s.value]);
    regs[instruction.fields[0]] = operations[instruction.op](...args);
  }
  return Object.fromEntries(Object.entries(outputs).map(([name, ids]) => [name, ids.map(reg =>
    reg?.constant ? literals.readFloatLE(reg.value) : regs[reg])]));
}

const time = { Age: [0.5], PreviousAge: [0.25], InverseDeltaTime: [4], InitialPosition: [0, 0, 0], PreviousInitialPosition: [0, 0, 0] };
const near = (actual, expected) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 0.00001, `${value} differs from ${expected[i]}`));

test('uses the same point speed and angular rate for current and previous particle ages', () => {
  const motion = compileStatelessMotion([moduleOf('AddVelocity', { VelocityType: { name: 'FromPoint' } }), moduleOf('Drag'),
    moduleOf('SolveVelocitiesAndForces'), moduleOf('SpriteRotationRate')]);
  const values = { ...time, PointPosition: [3, 4, 0], PointOrigin: [0, 0, 0], PointFallbackDirection: [0, 0, 1],
    PointSpeed: [10], Mass: [2], Drag: [2], InitialSpriteRotation: [-10], SpriteRotationRate: [120] };
  const r = evaluate(motion, values);
  near(r.Position, [6, 8, 0].map(x => x * (1 - Math.exp(-0.5))));
  near(r.PreviousPosition, [6, 8, 0].map(x => x * (1 - Math.exp(-0.25))));
  near(r.Velocity, r.Position.map((x, i) => 4 * (x - r.PreviousPosition[i])));
  assert.deepEqual(r.SpriteRotation, [50]);
  assert.deepEqual(r.PreviousSpriteRotation, [20]);
  const fallback = evaluate(motion, { ...values, PointPosition: [0, 0, 0] });
  near(fallback.Position, [0, 0, 10 * (1 - Math.exp(-0.5))]);
});

test('composes mesh spin around its spawned orientation at both ages', () => {
  const motion = compileStatelessMotion(['InitialMeshOrientation', 'SolveVelocitiesAndForces', 'MeshRotationRate'].map(n => moduleOf(n)));
  const r = evaluate(motion, { ...time, InitialMeshRotation: [0, 0, -90], MeshRotationRate: [0, 0, 180] });
  near(r.MeshOrientation, [0, 0, 0, -1]);
  near(r.PreviousMeshOrientation, [0, 0, Math.sin(Math.PI / 8), -Math.cos(Math.PI / 8)]);
});

test('samples authored spin and lifetime consistently from each emitter seed and particle index', () => {
  const range = (Min, Max) => ({ Mode: { name: 'UniformRange' }, Min, Max });
  const modules = [
    { ...moduleOf('InitializeParticle', { LifetimeDistribution: range(0.4, 0.6), SpriteRotationDistribution: range(-150, 150) }), order: 0 },
    moduleOf('SolveVelocitiesAndForces'),
    { ...moduleOf('SpriteRotationRate', { RotationRateDistribution: range(-150, 150) }), order: 23 },
  ];
  const program = compileStatelessMotion(modules, { sampleSpawnValues: true });
  const inputs = { ...time, EmitterInstanceSeed: [40862], UniqueParticleIndex: [2] };
  const first = evaluate(program, inputs);
  assert.deepEqual(evaluate(program, inputs), first);
  assert.notDeepEqual(evaluate(program, { ...inputs, UniqueParticleIndex: [3] }).Lifetime, first.Lifetime);
  assert.ok(first.Lifetime[0] > 0.4 && first.Lifetime[0] < 0.6);
  const next = evaluate(program, { ...inputs, PreviousAge: [0.5], Age: [0.75] });
  assert.deepEqual(next.PreviousSpriteRotation, first.SpriteRotation);
  near([next.SpriteRotation[0] - first.SpriteRotation[0]], [first.SpriteRotation[0] - first.PreviousSpriteRotation[0]]);
});

test('passes the bound color and interpolated shader channels to the renderer', () => {
  const range = (Min, Max) => ({ Mode: { name: 'UniformRange' }, Min, Max });
  const curve = (...Values) => ({ Mode: { name: 'UniformCurve' }, Values });
  const binding = name => ({ Mode: { name: 'Binding' }, ParameterBinding: { name } });
  const modules = [
    moduleOf('InitializeParticle', { LifetimeDistribution: range(1, 1), SpriteRotationDistribution: range(0, 0),
      ColorDistribution: binding('System.DustColor') }),
    moduleOf('SolveVelocitiesAndForces'),
    moduleOf('SpriteRotationRate', { RotationRateDistribution: range(0, 0) }),
    moduleOf('ScaleColor', { ScaleDistribution: curve({ r: 1, g: 1, b: 1, a: 1 }, { r: 1, g: 1, b: 1, a: 0 }) }),
    moduleOf('CameraOffset', { CameraOffsetDistribution: curve(0, 8) }),
    moduleOf('DynamicMaterialParameters', { Parameter0: { XChannelDistribution: curve(0, 4, 8), WChannelDistribution: curve(2, 0) } }),
  ].map((module, order) => ({ ...module, order }));
  const program = compileStatelessMotion(modules, { sampleSpawnValues: true, rendererParameters: true });
  const result = evaluate(program, { ...time, EmitterInstanceSeed: [312], UniqueParticleIndex: [0], 'System.DustColor': [0.25, 0.5, 1, 0.5] });
  assert.deepEqual(result.Color, [0.25, 0.5, 1, 0.25]);
  assert.deepEqual(result.CameraOffset, [4]);
  assert.deepEqual(result.PreviousCameraOffset, [2]);
  assert.deepEqual(result.DynamicMaterialParameter, [4, 0, 0, 1]);
});

test('generates a compact legacy CPU spawn and update for a dust burst', () => {
  const scalar = (Min, Max) => ({ Mode: { name: 'UniformRange' }, Min, Max });
  const modules = [
    moduleOf('InitializeParticle', { LifetimeDistribution: scalar(0.4, 0.6),
      ColorDistribution: { Mode: { name: 'Binding' }, ParameterBinding: { name: 'System.DustColor' } },
      SpriteRotationDistribution: scalar(-150, 150), SpriteSizeDistribution: { Min: { x: 150, y: 150 } } }),
    moduleOf('ShapeLocation', { SphereRadius: { Min: 30, Max: 30 } }),
    moduleOf('AddVelocity', { VelocityType: { name: 'FromPoint' }, PointVelocityDistribution: scalar(10, 25) }),
    moduleOf('Drag'),
    moduleOf('SolveVelocitiesAndForces'), moduleOf('SpriteRotationRate', { RotationRateDistribution: scalar(-150, 150) }),
    moduleOf('ScaleColor', { ScaleDistribution: { Min: { r: 1, g: 1, b: 1, a: 1 } } }),
    moduleOf('ScaleSpriteSize', { ScaleDistribution: { Min: { x: 1, y: 1 } },
      ScaleCurveRange: { DefaultValue: [0, 0, 128, 63, 0, 0, 128, 63] } }),
    moduleOf('CameraOffset', { CameraOffsetDistribution: scalar(0, 10) }),
  ].map((module, order) => ({ ...module, order }));
  const typeDefs = Object.fromEntries(['float', 'int', 'position', 'vec2', 'vec3', 'color'].map(type => [type, { type }]));
  const emitter = buildStatelessEmitter({ modules }, { name: 'Dust', typeDefs, renderers: [{}], frameCount: 4,
    systemVariable: name => name === 'System.DustColor' ? { typeDef: typeDefs.color, components: 4 } : null });
  assert.equal(emitter.store.ParameterSize, 20);
  assert.deepEqual(emitter.store.SortedParameterOffsets.map(p => [p.name, p.offset]),
    [['Dust.SaturnInstanceSeed', 0], ['System.DustColor', 4]]);
  assert.equal(emitter.dataSet.TotalInt32Components, 1);
  assert.ok(emitter.attributes.some(attribute => attribute.name === 'SubImageIndex'));
  for (const script of [emitter.spawn, emitter.update]) {
    const ops = decode(script.bytecode), spawning = script === emitter.spawn;
    assert.ok(script.numTempRegisters < 64);
    assert.equal(ops.some(op => op.op === 'exec_index'), spawning);
    assert.equal(ops.some(op => op.op === 'inputdata_int32'), !spawning);
    assert.equal(ops.find(op => op.op === 'acquireindex').sources[0].constant, spawning);
    assert.equal(ops.filter(op => op.op === 'outputdata_float').length, emitter.dataSet.TotalFloatComponents);
    assert.ok(constantOperands(ops).every(op => op.value < EXTERNAL + emitter.store.ParameterSize + script.literals.length));
  }
});
