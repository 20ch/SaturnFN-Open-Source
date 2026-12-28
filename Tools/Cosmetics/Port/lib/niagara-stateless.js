'use strict';
const { parsePackage } = require('./zen');
const { Cursor, readStruct } = require('./unversioned');
const { plain } = require('../outfit22');
const { ImportTable } = require('./package-convert');
const { NameTable, TaggedWriter } = require('./tagged-writer');
const { writeLegacyPackage } = require('./legacy-writer');

const EMITTER = 'NiagaraStatelessEmitter';
const MODULE = 'NiagaraStatelessModule_';
const CURVE_MODES = new Set(['UniformCurve', 'NonUniformCurve', 'ColorGradient']);
const CURVE_TYPES = {
  scalar: ['NiagaraDataInterfaceCurve', []],
  vector2: ['NiagaraDataInterfaceVector2DCurve', ['x', 'y']],
  vector3: ['NiagaraDataInterfaceVectorCurve', ['x', 'y', 'z']],
  color: ['NiagaraDataInterfaceColorCurve', ['r', 'g', 'b', 'a']],
};

const enumValue = (value, types, fallback) =>
  value?.name ?? types[value?.raw ?? value ?? fallback];

/** Transcode the cooked linear LUT without resampling. 13.40's data interfaces
 * have the same clamp, normalize and interpolate behavior. Particle age is
 * supplied by the eventual update script, independently of the data interface. */
function convertStatelessCurve(distribution) {
  const {
    InterpolationMode: interpolation, AddressMode: address, LookupValueMode: lookup,
    Values: values, ValuesTimeRange: { x: min = 0, y: max = 1 } = {},
  } = distribution;
  if (![interpolation, address, lookup].every(value => value === undefined || value === false || value === 0))
    throw Error('Stateless curve uses non-default interpolation, address or lookup');
  if (!Array.isArray(values) || values.length < 2 || !Number.isFinite(min) || !Number.isFinite(max) || max <= min)
    throw Error('Invalid stateless curve samples or range');
  const first = values[0];
  const type = typeof first === 'number' ? 'scalar' : first?.r !== undefined ? 'color' : first?.z !== undefined ? 'vector3' : 'vector2';
  const [className, channels] = CURVE_TYPES[type];
  const samples = values.flatMap(value => type === 'scalar' ? [value] : channels.map(channel => value?.[channel]));
  if (!samples.every(x => typeof x === 'number' && Number.isFinite(Math.fround(x))))
    throw Error('Invalid numeric sample in stateless curve');
  return {
    className,
    input: 'Particles.NormalizedAge',
    properties: {
      ShaderLUT: samples.map(Math.fround),
      LUTMinTime: min,
      LUTMaxTime: max,
      LUTInvTimeRange: Math.fround(1 / Math.fround(max - min)),
      LUTNumSamplesMinusOne: values.length - 1,
      bUseLUT: true,
    },
  };
}

function readCurves(node, output, path = []) {
  for (const [property, value] of Object.entries(node)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const propertyPath = [...path, property];
    if (CURVE_MODES.has(value.Mode?.name)) output.push({ path: propertyPath.join('.'), ...convertStatelessCurve(value) });
    else if (!value.Mode && !value.ParameterBinding) readCurves(value, output, propertyPath);
  }
}

function niagaraSpawnSchedule(emitter) {
  const state = emitter.EmitterState;
  if (state?.LoopBehavior?.name !== 'Once' || !Number.isFinite(state?.LoopDuration?.Min) ||
    state.LoopDuration.Min !== state.LoopDuration.Max || (state.LoopDelay?.Min ?? 0) || (state.LoopDelay?.Max ?? 0))
    throw Error('Stateless spawn conversion requires one fixed loop with no loop delay');
  const bursts = [];
  for (const spawn of emitter.SpawnInfos ?? []) {
    if (!spawn.bEnabled) continue;
    const kind = enumValue(spawn.Type, ['Burst', 'Rate'], 0);
    const { Min: count, Max: maximum } = spawn.Amount ?? {};
    if (kind !== 'Burst' || !Number.isInteger(count) || count < 0 || count !== maximum ||
        !Number.isFinite(spawn.SpawnTime) || spawn.SpawnTime < 0 || spawn.SpawnTime > state.LoopDuration.Min ||
        spawn.bLoopCountLimitEnabled || spawn.bSpawnProbabilityEnabled)
      throw Error('Unsupported stateless spawn distribution or probability');
    bursts.push({ time: spawn.SpawnTime, count });
  }
  return { duration: state.LoopDuration.Min, bursts };
}

/** Preserve the module order, original payloads, and renderer references while
 * preparing the spawn schedule and native curve properties for a stateful
 * emitter. Shape, motion and update-script assembly remain caller work. */
function prepareStatelessEmitters(source, mappings) {
  const pkg = parsePackage(source);
  if (pkg.summary.format !== 'ue5') throw Error('Expected a 43.11 stateless Niagara package');
  const byIndex = pkg.exports.map(entry => ({ ...entry, className: entry.className?.split('.').at(-1) }));
  const properties = entry => {
    const cursor = new Cursor(source, pkg.names, entry.dataOffset);
    const value = plain(readStruct(cursor, mappings, entry.className));
    if (entry.dataOffset + entry.serialSize - cursor.at !== 4 || cursor.i32() !== 0)
      throw Error('Unrecognized stateless export data in ' + entry.name);
    return value;
  };
  return byIndex.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.className === EMITTER).map(({ entry, index }) => {
    const emitter = properties(entry);
    const modules = emitter.Modules.flatMap((reference, order) => {
      if (!reference) return [];
      const module = byIndex[reference - 1];
      if (!module?.className?.startsWith(MODULE)) throw Error('Unresolved stateless module ' + reference);
      const payload = properties(module), curves = [];
      readCurves(payload, curves);
      for (const curve of curves)
        curve.objectName = ['Curve', index + 1, order, curve.path].join('_').replace(/[^A-Za-z0-9_]/g, '_');
      return [{ order, reference, name: module.name, className: module.className, properties: payload, curves }];
    });
    const renderers = emitter.RendererProperties.map(reference => {
      const renderer = byIndex[reference - 1];
      if (!renderer?.className?.startsWith('Niagara')) throw Error('Unresolved stateless renderer ' + reference);
      return { reference, name: renderer.name, className: renderer.className };
    });
    return { name: entry.name, reference: index + 1, schedule: niagaraSpawnSchedule(emitter), modules, renderers,
      emitterState: emitter.EmitterState, scalability: emitter.ScalabilityOverrides,
      particleDataSet: emitter.ParticleDataSetCompiledData };
  });
}

/** Write only the prepared curve interfaces. The stateful emitters can import
 * them by name when their update scripts and parameter stores are assembled. */
function serializeStatelessCurves(emitters, template, schema13) {
  const names = new NameTable(), imports = new ImportTable(names), moduleName = '/Script/Niagara';
  const outer = imports.package(moduleName);
  const writer = new TaggedWriter({ names, schema: name => schema13[name]?.properties, reference: index => index });
  const curves = emitters.flatMap(emitter => emitter.modules.flatMap(module => module.curves));
  const exports = curves.map(curve => {
    const kind = curve.className, fields = schema13[kind]?.properties;
    if (schema13.__kinds?.[moduleName + '.' + kind] !== 'Class' || !fields)
      throw Error('Missing 13.40 Niagara curve class ' + kind);
    const name = curve.objectName;
    const classIndex = imports.add('/Script/CoreUObject', 'Class', outer, kind);
    const templateIndex = imports.add(moduleName, kind, outer, 'Default__' + kind);
    const properties = Object.entries(curve.properties).map(([property, value]) => {
      const field = fields[property]?.field;
      if (!field) throw Error('Missing 13.40 Niagara curve property ' + kind + '.' + property);
      return { name: property, field, value, index: 0 };
    });
    const data = Buffer.concat([writer.writeStruct({ struct: kind, properties }), Buffer.alloc(4)]);
    names.fname(name);
    return { name, classIndex, templateIndex, outerIndex: 0, flags: 11, isAsset: true, data,
      dependencies: [[], [], [classIndex, templateIndex], []] };
  });
  return writeLegacyPackage({ template, names: names.names, imports: imports.entries, exports });
}

module.exports = { convertStatelessCurve, niagaraSpawnSchedule, prepareStatelessEmitters, serializeStatelessCurves };
