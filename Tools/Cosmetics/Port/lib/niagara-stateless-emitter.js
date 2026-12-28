'use strict';
// Builds a 13.40 CPU particle emitter (dataset layout, parameter stores, spawn and update VM programs) that plays a
// UE5 lightweight (stateless) emitter. The stateless modules describe each particle as a closed-form function of its
// age, its index and the emitter seed, so both programs evaluate the same function: the spawn program at age 0, the
// update program at the stored age plus the frame time, killing the particle once its sampled lifetime is over.
//
// Values a cooked module omits are the engine defaults (unversioned properties skip what equals the class default).
// They were measured over every lightweight module of the 43.11 build: a default never appears explicitly.
const { ProgramWriter, compactRegisters } = require('./vectorvm');
const { compileStatelessMotion, statelessRandom } = require('./niagara-stateless-motion');
const { TARGET } = require('./niagara-constants');
const { seedName } = require('./niagara-instance-seed');

// Particle scripts read [Global, System, Owner, Emitter, External] then their literals (13.40 sizes).
const EXTERNAL = TARGET.Global + TARGET.System + TARGET.Owner + TARGET.Emitter;
const DELTA_TIME = 0, INVERSE_DELTA_TIME = 4;
const DEFAULTS = { Drag: 1, Mass: 1, PointVelocity: 100, PointVelocityScale: 1, SphereRadius: 100 };
const COMPONENTS = { float: 1, int: 1, vec2: 2, vec3: 3, position: 3, color: 4, quat: 4, vec4: 4 };
const MATERIAL_RANDOM_MODULE = 255;

const has = value => value !== undefined && value !== null;
const isNeutral = distribution => !distribution || !['Min', 'Max', 'Values', 'Mode'].some(key => has(distribution[key]));

/** Per-mesh rotation (FRotator, degrees) as an xyzw quaternion, the engine's FRotator::Quaternion. */
function rotatorQuat({ pitch = 0, yaw = 0, roll = 0 } = {}) {
  const half = degrees => degrees * Math.PI / 360;
  const [sp, cp, sy, cy, sr, cr] = [pitch, pitch, yaw, yaw, roll, roll].map((angle, i) => (i % 2 ? Math.cos : Math.sin)(half(angle)));
  return [cr * sp * sy - sr * cp * cy, -cr * sp * cy - sr * cp * sy, cr * cp * sy - sr * sp * cy, cr * cp * cy + sr * sp * sy];
}

function rotate([x, y, z, w], v) {
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])];
}

/** The per-mesh transform of the renderers, folded into the particle orientation and scale (13.40 mesh renderers
 *  have none). UE5 places the mesh with its own scale and rotation, then applies the particle scale and rotation,
 *  so a non-uniform particle scale follows the axes the mesh rotation maps to. */
function meshFold(renderers) {
  const meshes = renderers.map(renderer => {
    if (renderer.Meshes?.length !== 1) throw Error('A lightweight mesh renderer must draw exactly one mesh');
    const [mesh] = renderer.Meshes;
    if (mesh.PivotOffset && Object.values(mesh.PivotOffset).some(Boolean)) throw Error('Lightweight mesh pivot offsets are unsupported');
    return { rotation: mesh.Rotation ?? {}, scale: mesh.Scale ?? { x: 1, y: 1, z: 1 } };
  });
  const key = mesh => JSON.stringify([mesh.rotation, mesh.scale]);
  if (meshes.some(mesh => key(mesh) !== key(meshes[0]))) throw Error('Lightweight mesh renderers of one emitter disagree on the mesh transform');
  const quat = rotatorQuat(meshes[0].rotation);
  const permutation = [0, 1, 2].map(axis => {
    const column = rotate(quat, [0, 1, 2].map(i => i === axis ? 1 : 0)).map(Math.abs);
    const target = column.indexOf(Math.max(...column));
    if (Math.abs(column[target] - 1) > 1e-4) throw Error('A lightweight mesh rotation must map axes onto axes');
    return target;
  });
  const { x = 1, y = 1, z = 1 } = meshes[0].scale;
  return { quat, permutation, scale: [x, y, z] };
}

/** The particle attributes of the emitter, ordered by name, with their 13.40 component layout. */
function particleDataSet(kind, dynamic, frameCount, typeDefs) {
  const attributes = [['Age', 'float'], ['CameraOffset', 'float'], ['Color', 'color'], ['MaterialRandom', 'float'],
    ['NormalizedAge', 'float'], ['Position', 'position'], ['UniqueID', 'int'], ['Velocity', 'vec3'],
    ...(kind === 'sprite' ? [['SpriteRotation', 'float'], ['SpriteSize', 'vec2']] : [['MeshOrientation', 'quat'], ['Scale', 'vec3']]),
    ...(dynamic ? [['DynamicMaterialParameter', 'vec4']] : []),
    ...(frameCount ? [['SubImageIndex', 'float']] : [])].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  let floats = 0, ints = 0;
  const columns = {}, variables = [], layouts = [];
  for (const [name, type] of attributes) {
    if (!typeDefs[type]) throw Error('Missing Niagara type definition for ' + type);
    const count = COMPONENTS[type], integer = type === 'int', range = [...Array(count).keys()];
    columns[name] = { type: integer ? 'int32' : 'float', start: integer ? ints : floats, count };
    variables.push({ name, typeDef: typeDefs[type] });
    layouts.push({ FloatComponentStart: floats, Int32ComponentStart: ints, HalfComponentStart: 0, LayoutInfo: {
      FloatComponentByteOffsets: integer ? [] : range.map(i => i * 4), FloatComponentRegisterOffsets: integer ? [] : range,
      Int32ComponentByteOffsets: integer ? range.map(i => i * 4) : [], Int32ComponentRegisterOffsets: integer ? range : [],
      HalfComponentByteOffsets: [], HalfComponentRegisterOffsets: [] } });
    if (integer) ints += count; else floats += count;
  }
  return { columns, dataSet: { Variables: variables, VariableLayouts: layouts, TotalFloatComponents: floats, TotalInt32Components: ints,
    TotalHalfComponents: 0, bRequiresPersistentIDs: false, SimTarget: 0 } };
}

/** Parameter names the modules read through a distribution binding (System.DustColor…). */
function boundParameters(modules) {
  const names = new Set();
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.Mode?.name === 'Binding') {
      const name = node.ParameterBinding?.name;
      if (!name || name === 'None') throw Error('A lightweight distribution binds no parameter');
      names.add(name);
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object' && !Array.isArray(value)) visit(value);
  };
  modules.forEach(module => visit(module.properties));
  return [...names];
}

/** The execution parameter store both programs read after the engine tables: the emitter seed and the bound system
 *  values. Niagara copies system dataset columns of the same name and type into it on every tick. */
function parameterStore(name, bindings, systemVariable, intType) {
  const parameters = [{ name: seedName(name), typeDef: intType, size: 4 },
    ...bindings.map(binding => {
      const variable = systemVariable(binding);
      if (!variable) throw Error('Lightweight binding ' + binding + ' is not a System dataset variable');
      return { name: binding, typeDef: variable.typeDef, size: variable.components * 4, components: variable.components };
    })];
  let offset = 0;
  for (const parameter of parameters) { parameter.offset = offset; offset += parameter.size; }
  const order = ({ name: n }) => n.toLowerCase();
  const sorted = [...parameters].sort((a, b) => order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0);
  return { parameters, size: offset, store: { ParameterSize: offset, bInitialized: false,
    SortedParameterOffsets: sorted.map(({ name: n, typeDef, offset: at }) => ({ name: n, typeDef, offset: at })),
    ParameterData: [...Buffer.alloc(offset)], DataInterfaces: [], UObjects: [] } };
}

/**
 * @param {object} emitter    prepared lightweight emitter (lib/niagara-stateless.js prepareStatelessEmitters)
 * @param {object} options
 * @param {string} options.name          unique emitter name (the system handle name)
 * @param {object} options.typeDefs      cooked type definitions by kind: float int vec2 vec3 position color quat vec4
 * @param {(name: string) => ({ typeDef, components })|null} options.systemVariable a System dataset variable
 * @param {object[]} options.renderers   plain renderer properties, in the emitter order
 * @param {number} [options.frameCount]   frames in a legacy sprite material's sheet
 */
function buildStatelessEmitter(emitter, { name, typeDefs, systemVariable, renderers, frameCount = 0 }) {
  const modules = emitter.modules.filter(item => item.properties.bEnabled !== false);
  const module = type => modules.find(item => item.className === 'NiagaraStatelessModule_' + type);
  const kind = module('SpriteRotationRate') ? 'sprite' : 'mesh';
  if (!Number.isSafeInteger(frameCount) || frameCount < 0 || (frameCount && kind !== 'sprite'))
    throw Error('A lightweight flipbook needs a sprite renderer and a positive frame count');
  const fold = kind === 'mesh' ? meshFold(renderers) : null;
  if (kind === 'sprite' && renderers.some(renderer => renderer.Meshes)) throw Error('A lightweight sprite emitter draws meshes');
  const dynamic = !!module('DynamicMaterialParameters');
  const { columns, dataSet } = particleDataSet(kind, dynamic, frameCount, typeDefs);
  const { parameters, size, store } = parameterStore(name, boundParameters(modules), systemVariable, typeDefs.int);
  const initialize = module('InitializeParticle'), shape = module('ShapeLocation'), velocity = module('AddVelocity');
  const solve = module('SolveVelocitiesAndForces');
  if (!isNeutral(initialize?.properties.InitialPositionDistribution)) throw Error('Unsupported lightweight initial position');

  const program = spawn => {
    const writer = new ProgramWriter(0, EXTERNAL + size);
    const constant = value => ({ constant: true, value });
    const float = value => writer.literal(value), zero = float(0);
    const copy = source => writer.op('add', source, zero);
    const parameter = ({ offset, components }) => Array.from({ length: components }, (_, i) => copy(constant(EXTERNAL + offset + i * 4)));
    const seed = writer.op('addi', constant(EXTERNAL + parameters[0].offset), writer.literal(0, true));
    const deltaTime = copy(constant(DELTA_TIME)), inverseDeltaTime = copy(constant(INVERSE_DELTA_TIME));
    const age0 = spawn ? copy(zero) : writer.input('float', columns.Age.start);
    const particle = spawn ? writer.execIndex() : writer.input('int32', columns.UniqueID.start);
    const age = spawn ? age0 : writer.op('add', age0, deltaTime);
    const random = (moduleIndex, call, count) => statelessRandom(writer, { seed, particle, module: moduleIndex, call, count });
    const direction = (moduleIndex, call) => {
      const vector = random(moduleIndex, call, 3).map(value => writer.op('sub', value, float(0.5)));
      const length = vector.map(value => writer.op('mul', value, value)).reduce((a, b) => writer.op('add', a, b));
      const minimum = float(0.0001), valid = writer.op('cmpge', length, minimum);
      const inverse = writer.op('rsq', writer.op('max', length, minimum));
      return vector.map((value, i) => writer.op('select', valid, writer.op('mul', value, inverse), float(i === 0 ? 1 : 0)));
    };
    // A range distribution: constant modes keep Min, ranges draw one (uniform) or one per component (non-uniform) value.
    const sample = (distribution, fallback, moduleIndex, call, channels = [null]) => {
      const mode = distribution?.Mode?.name ?? 'UniformConstant';
      const bound = key => channels.map(channel => {
        const value = channel ? distribution?.[key]?.[channel] : distribution?.[key];
        return has(value) ? value : Array.isArray(fallback) ? fallback[channels.indexOf(channel)] : fallback;
      });
      const [low, high] = [bound('Min'), bound('Max')];
      if (![...low, ...high].every(Number.isFinite)) throw Error('Invalid lightweight range distribution');
      if (['UniformConstant', 'NonUniformConstant'].includes(mode)) return low.map(float);
      if (!['UniformRange', 'NonUniformRange'].includes(mode)) throw Error('Unsupported lightweight distribution mode ' + mode);
      const draws = random(moduleIndex, call, mode === 'UniformRange' ? 1 : channels.length);
      return low.map((value, i) => writer.op('mad', draws[mode === 'UniformRange' ? 0 : i], float(high[i] - value), float(value)));
    };

    let initialPosition = [zero, zero, zero].map(copy);
    if (shape) {
      const { ShapePrimitive, CoordinateSpace, ShapeRotation, ShapeScale, TransformOffset, TransformOffsetScale, SphereRadius } = shape.properties;
      if (has(ShapePrimitive) || has(CoordinateSpace) || ![ShapeRotation, ShapeScale, TransformOffset, TransformOffsetScale].every(isNeutral))
        throw Error('Only the default lightweight sphere shape is supported');
      const [radius] = sample(SphereRadius, DEFAULTS.SphereRadius, shape.order + 1, 1);
      initialPosition = direction(shape.order + 1, 0).map(component => writer.op('mul', component, radius));
    }
    const inputs = { Age: age, PreviousAge: age0, InitialPosition: initialPosition, PreviousInitialPosition: initialPosition,
      InverseDeltaTime: inverseDeltaTime, EmitterInstanceSeed: seed, UniqueParticleIndex: particle };
    for (const binding of parameters.slice(1)) inputs[binding.name] = parameter(binding);
    if (velocity) {
      const { PointVelocityDistribution, PointVelocityScale, PointOrigin = {}, CoordinateSpace } = velocity.properties;
      if ((CoordinateSpace?.raw ?? CoordinateSpace ?? 0) !== 0) throw Error('Lightweight velocity must use the simulation space');
      const solveSeed = solve.order + 1;
      const [speed] = sample(PointVelocityDistribution, DEFAULTS.PointVelocity, solveSeed, 9);
      const [scale] = sample(PointVelocityScale, DEFAULTS.PointVelocityScale, solveSeed, 9);
      const drag = module('Drag');
      Object.assign(inputs, {
        PointPosition: initialPosition, PointOrigin: ['x', 'y', 'z'].map(axis => copy(float(PointOrigin[axis] ?? 0))),
        PointFallbackDirection: direction(solveSeed, 8),
        PointSpeed: writer.op('mul', speed, scale),
        Mass: copy(sample(initialize.properties.MassDistribution, DEFAULTS.Mass, solveSeed, 0)[0]),
        Drag: copy(sample(drag?.properties.DragDistribution, DEFAULTS.Drag, solveSeed, 1)[0]),
      });
    }
    const { outputs } = compileStatelessMotion(modules, { writer, inputs, sampleSpawnValues: true, rendererParameters: true });
    const [lifetime] = outputs.Lifetime, normalizedAge = writer.op('div', age, lifetime);
    const values = {
      Age: [age], UniqueID: [particle], NormalizedAge: [normalizedAge],
      MaterialRandom: random(MATERIAL_RANDOM_MODULE, 0, 1),
      Position: outputs.Position, Velocity: outputs.Velocity, Color: outputs.Color, CameraOffset: outputs.CameraOffset,
      ...(dynamic ? { DynamicMaterialParameter: outputs.DynamicMaterialParameter } : {}),
      ...(kind === 'sprite' ? { SpriteRotation: outputs.SpriteRotation, SpriteSize: outputs.SpriteSize } : {}),
    };
    if (frameCount) values.SubImageIndex = [writer.op('min', writer.op('mul', normalizedAge, float(frameCount)), float(frameCount - 1))];
    if (fold) {
      const [mx, my, mz, mw] = fold.quat.map(float), [px, py, pz, pw] = outputs.MeshOrientation;
      const sum = (...terms) => terms.reduce((a, b) => writer.op('add', a, b));
      const product = (a, b) => writer.op('mul', a, b), negative = (a, b) => writer.op('neg', product(a, b));
      values.MeshOrientation = [
        sum(product(pw, mx), product(px, mw), product(py, mz), negative(pz, my)),
        sum(product(pw, my), negative(px, mz), product(py, mw), product(pz, mx)),
        sum(product(pw, mz), product(px, my), negative(py, mx), product(pz, mw)),
        sum(product(pw, mw), negative(px, mx), negative(py, my), negative(pz, mz)),
      ];
      values.Scale = fold.permutation.map((source, axis) => writer.op('mul', outputs.Scale[source], float(fold.scale[axis])));
    }
    const alive = spawn ? writer.literal(-1, true) : writer.op('cmplt', age, lifetime);
    const row = writer.acquireIndex(alive);
    for (const [attribute, column] of Object.entries(columns)) {
      const components = values[attribute];
      if (components?.length !== column.count) throw Error('Lightweight emitter computes no ' + attribute);
      components.forEach((value, i) => writer.output(column.type, column.start + i, row, value));
    }
    const { bytecode, literals } = writer.finish();
    const compact = compactRegisters(Buffer.concat([bytecode, Buffer.from([0])]));
    return { bytecode: compact.bytecode, literals, numTempRegisters: compact.numTempRegisters,
      usage: spawn ? 'ParticleSpawnScript' : 'ParticleUpdateScript' };
  };
  return { name, kind, dataSet, store, attributes: dataSet.Variables, spawn: program(true), update: program(false),
    spawnAttribute: `${name}.SpawnBurst.SpawnOutputInfo` };
}

module.exports = { buildStatelessEmitter, EXTERNAL };
