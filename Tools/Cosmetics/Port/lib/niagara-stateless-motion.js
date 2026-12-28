'use strict';
const { ProgramWriter } = require('./vectorvm');
const { statelessRendererAttributes } = require('./niagara-stateless-renderer');

// Each component of the stateless random key participates in the PCG shuffle.
// Mask the arithmetic right shifts to recover the unsigned shader results.
function statelessRandom(writer, { seed, particle, module, call, count }) {
  const int = value => writer.literal(value, true);
  const add = (a, b) => writer.op('addi', a, b);
  const mul = (a, b) => writer.op('muli', a, b);
  const mask = (value, shift) => writer.op('bit_and', writer.op('bit_rshift', value, int(shift)), int(0xffffffff >>> shift));
  let values = [int(7123 + call), seed, add(particle, int(3581)), int(6405 + module)];
  values = values.map(value => add(mul(value, int(1664525)), int(1013904223)));
  const shuffle = ([x, y, z, w]) => {
    x = add(x, mul(y, w));
    y = add(y, mul(z, x));
    z = add(z, mul(x, y));
    w = add(w, mul(y, z));
    return [x, y, z, w];
  };
  values = shuffle(values).map(value => writer.op('bit_xor', value, mask(value, 16)));
  return shuffle(values).slice(0, count)
    .map(value => writer.op('mul', writer.op('i2f', mask(value, 8)), writer.literal(1 / 16777216)));
}

/** Emits the current and previous transforms from the same sampled spawn
 * inputs. The assembler supplies those inputs as temporary registers and
 * writes the result registers to the particle dataset or renderer bindings. */
function compileStatelessMotion(modules, { firstRegister = 0, literalOffset = 0, inputs = {}, sampleSpawnValues = false, rendererParameters = false,
  writer: shared = null } = {}) {
  const module = name => modules.find(item => item.className === 'NiagaraStatelessModule_' + name && item.properties?.bEnabled !== false);
  const flight = module('SolveVelocitiesAndForces');
  const pointVelocity = module('AddVelocity');
  const drag = module('Drag');
  const sprite = module('SpriteRotationRate');
  const mesh = module('MeshRotationRate');
  const orientation = module('InitialMeshOrientation');
  if (!flight || !!sprite === !!mesh || !!mesh !== !!orientation ||
    (pointVelocity && (pointVelocity.properties.VelocityType?.name !== 'FromPoint' || !drag)))
    throw Error('Unsupported stateless particle motion stack');
  if (modules.some(item => /Module_(.*Velocity|.*Acceleration|.*Wind|.*Noise|.*Force|.*Orientation|.*RotationRate)$/.test(item.className) &&
    ![pointVelocity, orientation, sprite, mesh].includes(item)))
    throw Error('Unconverted stateless particle force or rotation module');

  // With a shared writer the instructions join the caller's program, which finishes it.
  const writer = shared ?? new ProgramWriter(firstRegister, literalOffset), parameters = {};
  const param = (name, count = 1) => {
    if (parameters[name]) return parameters[name];
    const registers = inputs[name] ?? Array.from({ length: count }, () => writer.register());
    const values = Array.isArray(registers) ? registers : [registers];
    if (values.length !== count || values.some(r => !Number.isInteger(r) || r < 0 || r >= writer.tempRegisters))
      throw Error('Invalid stateless motion input ' + name);
    parameters[name] = values;
    return values;
  };
  const [age] = param('Age'), [previousAge] = param('PreviousAge');
  const position = param('InitialPosition', 3);
  const previousPosition = param('PreviousInitialPosition', 3);
  const [invDeltaTime] = param('InverseDeltaTime');
  const pointInputs = pointVelocity && {
    position: param('PointPosition', 3), origin: param('PointOrigin', 3), fallback: param('PointFallbackDirection', 3),
    speed: param('PointSpeed')[0], mass: param('Mass')[0], drag: param('Drag')[0],
  };
  const initialize = module('InitializeParticle');
  const seed = sampleSpawnValues && param('EmitterInstanceSeed')[0];
  const particle = sampleSpawnValues && param('UniqueParticleIndex')[0];
  const sample = (range, moduleIndex, name, count, call = 0) => {
    if (!sampleSpawnValues) return param(name, count);
    const components = count === 1 ? [null] : ['x', 'y', 'z'];
    const values = components.map(key => key ? [range?.Min?.[key], range?.Max?.[key]] : [range?.Min, range?.Max]);
    if (!Number.isInteger(moduleIndex) || !values.every(pair => pair.every(Number.isFinite)) ||
      !['UniformRange', 'NonUniformRange'].includes(range.Mode?.name))
      throw Error('Missing authored stateless range for ' + name);
    const random = statelessRandom(writer, { seed, particle, module: moduleIndex, call, count });
    return values.map(([min, max], i) => writer.op('mad', random[range.Mode.name === 'UniformRange' ? 0 : i], writer.literal(max - min), writer.literal(min)));
  };
  const initialRotation = sprite ? sample(initialize?.properties.SpriteRotationDistribution, initialize?.order + 1, 'InitialSpriteRotation', 1, 4)
    : sample(orientation.properties.Rotation, orientation.order + 1, 'InitialMeshRotation', 3);
  const rotationRate = sprite ? sample(sprite.properties.RotationRateDistribution, sprite.order + 1, 'SpriteRotationRate', 1)
    : sample(mesh.properties.RotationRateDistribution, mesh.order + 1, 'MeshRotationRate', 3);
  const mul = (a, b) => writer.op('mul', a, b);
  const add = (a, b) => writer.op('add', a, b);
  const sub = (a, b) => writer.op('sub', a, b);
  const neg = a => writer.op('neg', a);
  const dot = (a, b) => a.map((value, i) => mul(value, b[i])).reduce(add);
  const output = {};
  if (sampleSpawnValues) output.Lifetime = sample(initialize?.properties.LifetimeDistribution, 0, 'Lifetime', 1);
  if (rendererParameters) {
    if (!sampleSpawnValues) throw Error('Renderer parameters require seeded stateless motion');
    Object.assign(output, statelessRendererAttributes(writer, module, { age, previousAge, lifetime: output.Lifetime[0], parameter: param,
      random: (moduleIndex, call, count) => statelessRandom(writer, { seed, particle, module: moduleIndex, call, count }) }));
  }

  if (pointInputs) {
    const one = writer.literal(1), epsilon = writer.literal(0.0001);
    const delta = pointInputs.position.map((value, i) => sub(value, pointInputs.origin[i]));
    const squaredLength = dot(delta, delta);
    const normalized = writer.op('rsq', writer.op('max', squaredLength, epsilon));
    const valid = writer.op('cmpge', squaredLength, epsilon);
    const velocity = delta.map((value, i) => mul(writer.op('select', valid, mul(value, normalized), pointInputs.fallback[i]), pointInputs.speed));
    const rate = writer.op('max', writer.op('div', pointInputs.drag, pointInputs.mass), epsilon);
    const integrate = (p, t) => {
      const response = writer.op('div', sub(one, writer.op('exp', neg(mul(rate, t)))), rate);
      return p.map((value, i) => add(value, mul(velocity[i], response)));
    };
    output.Position = integrate(position, age);
    output.PreviousPosition = integrate(previousPosition, previousAge);
  } else {
    output.Position = position;
    output.PreviousPosition = previousPosition;
  }
  output.Velocity = output.Position.map((value, i) => mul(sub(value, output.PreviousPosition[i]), invDeltaTime));
  output.PreviousVelocity = output.Velocity;

  if (sprite) {
    output.SpriteRotation = [writer.op('mad', age, rotationRate[0], initialRotation[0])];
    output.PreviousSpriteRotation = [writer.op('mad', previousAge, rotationRate[0], initialRotation[0])];
  } else {
    // Source mesh angles are authored in degrees and wrapped in turns before
    // producing UE roll/pitch/yaw quaternions. The renderer stores xyzw.
    const degreesToTurns = writer.literal(1 / 360), pi = writer.literal(Math.PI);
    const quat = degrees => {
      const radians = degrees.map(degree => {
        const turns = mul(degree, degreesToTurns);
        return mul(sub(turns, writer.op('floor', turns)), pi);
      });
      const [sr, sp, sy] = radians.map(angle => writer.op('sin', angle));
      const [cr, cp, cy] = radians.map(angle => writer.op('cos', angle));
      const crsp = mul(cr, sp), srcp = mul(sr, cp), crcp = mul(cr, cp), srsp = mul(sr, sp);
      return [sub(mul(crsp, sy), mul(srcp, cy)), neg(add(mul(crsp, cy), mul(srcp, sy))),
        sub(mul(crcp, sy), mul(srsp, cy)), add(mul(crcp, cy), mul(srsp, sy))];
    };
    const initial = quat(initialRotation);
    const rotate = t => {
      const next = quat(rotationRate.map(rate => mul(t, rate)));
      const vector = initial.slice(0, 3).map((lane, i) => {
        const j = (i + 1) % 3, k = (i + 2) % 3;
        const cross = sub(mul(initial[j], next[k]), mul(initial[k], next[j]));
        return add(add(mul(next[i], initial[3]), mul(lane, next[3])), cross);
      });
      return [...vector, sub(mul(initial[3], next[3]), dot(initial.slice(0, 3), next.slice(0, 3)))];
    };
    output.MeshOrientation = rotate(age);
    output.PreviousMeshOrientation = rotate(previousAge);
  }
  return { inputs: parameters, outputs: output, literalOffset, ...(shared ? {} : writer.finish()) };
}

module.exports = { compileStatelessMotion, statelessRandom };
