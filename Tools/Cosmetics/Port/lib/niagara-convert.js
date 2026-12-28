'use strict';
// Converts a cooked 17.40 package (zen, unversioned) into a 13.40 cooked
// package: Niagara systems and the assets they use (parameter collections,
// material instances). See NIAGARA.md for the measured format differences.
const { readStruct } = require('./unversioned');
const { convertPackage: convertGeneric } = require('./package-convert');
const { remapConstants } = require('./niagara-constants');
const { convertStaticMeshTail, convertStaticMesh43Tail } = require('./static-mesh');
const { parsePackage } = require('./zen');
const { TYPE_SUBSTITUTES_43 } = require('./niagara-dataset');

const int32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };

/** 17.40 → 13.40 property rules, keyed by the struct or class they apply to. */
const RULES = {
  // 17.40 keeps the VM program in UnoptimizedByteCode; 13.40 reads ByteCode.
  NiagaraVMExecutableData: properties => properties
    .filter(p => p.name !== 'ByteCode' && p.name !== 'OptimizedByteCode')
    .map(p => p.name === 'UnoptimizedByteCode' ? { ...p, name: 'ByteCode' } : p),
  // 17.40 groups each ribbon UV channel in UV<N>Settings; 13.40 has flat
  // UV<N>TilingDistance/Scale/Offset fields. A stretched UV is the 13.40
  // default (no tiling distance); the tiled modes repeat every TilingLength
  // (17.40 default 100). Edge modes and per-particle overrides have no 13.40
  // equivalent.
  NiagaraRibbonRendererProperties: properties => properties.flatMap(p => {
    const channel = /^UV([01])Settings$/.exec(p.name)?.[1];
    if (!channel) return [p];
    const mode = valueOf(p.value, 'DistributionMode'), converted = [];
    if (/Tiled/.test(mode?.name ?? '')) converted.push({ name: `UV${channel}TilingDistance`, field: { type: 'FloatProperty' }, value: valueOf(p.value, 'TilingLength') ?? 100, index: 0 });
    for (const field of ['Scale', 'Offset']) {
      const setting = p.value.properties.find(q => q.name === field);
      if (setting) converted.push({ ...setting, name: `UV${channel}${field}` });
    }
    return converted;
  }),
  // 17.40 renders a list of meshes; 13.40 has a single ParticleMesh.
  NiagaraMeshRendererProperties: properties => {
    const meshes = properties.find(p => p.name === 'Meshes');
    const first = meshes?.value?.[0]?.properties.find(p => p.name === 'Mesh');
    const rest = properties.filter(p => p.name !== 'Meshes');
    return first ? [...rest, { name: 'ParticleMesh', field: { type: 'ObjectProperty' }, value: first.value, index: 0 }] : rest;
  },
  // The static permutation holds 17.40 shader maps (dropped with the native
  // tail); without it the instance renders with its 13.40 parent's shaders,
  // so the base property overrides that would need it go too. convertPackage
  // keeps them when the permutation is translated (nativeTails).
  MaterialInstanceConstant: properties => properties
    .filter(p => !['bHasStaticPermutationResource', 'BasePropertyOverrides', 'StaticParameters'].includes(p.name)),
  // A cooked material renders from its shader maps (the native tail): the
  // expression-graph inputs are dropped.
  Material: properties => enumsAsBytes(properties.filter(p => !MATERIAL_INPUTS.has(p.field.struct))),
  MaterialInstanceBasePropertyOverrides: properties => enumsAsBytes(properties),
  // Same per-type static array, renamed.
  MaterialCachedParameters: properties => properties.map(p => p.name === 'RuntimeEntries' ? { ...p, name: 'Entries' } : p),
};
const MATERIAL_INPUTS = new Set(['ExpressionInput', 'MaterialAttributesInput', 'ScalarMaterialInput', 'ColorMaterialInput', 'VectorMaterialInput', 'Vector2MaterialInput', 'ShadingModelMaterialInput']);
/** 13.40 stores the material enums (blend mode, shading model) as
 * TEnumAsByte, i.e. bytes named without the "Enum::" prefix. A zero-mask
 * property of the unversioned format carries the bare value 0. */
function enumsAsBytes(properties) {
  return properties.map(p => p.field.type === 'EnumProperty' ? { ...p, field: { type: 'ByteProperty', enum: p.field.enum, unscoped: true }, value: p.value?.raw ?? p.value } : p);
}

/** 13.40 binds every parameter collection a script lists without a null check
 * (emitter init → GetParameterCollection(c)->GetParameterStore().Bind()), so a
 * collection whose package 13.40 lacks must be removed, not left null. The
 * script's parameters then keep their compiled default values. */
const dropMissingCollections = isMissing => properties => properties.map(p =>
  p.name === 'CachedParameterCollectionReferences' ? { ...p, value: p.value.filter(index => !isMissing(index)) } : p);

const valueOf = (node, name) => node?.properties?.find(p => p.name === name)?.value;
const withValue = (node, name, value) => ({ ...node, properties: node.properties.map(p => p.name === name ? { ...p, value } : p) });

/** 13.40 lays out the engine constants of the VM differently (smaller Global
 * and System structs), so every constant operand of the bytecode moves. */
function remapScriptConstants(properties) {
  const script = { properties }, vm = valueOf(script, 'CachedScriptVM'), code = valueOf(vm, 'UnoptimizedByteCode');
  if (!code?.length) return properties;
  const usage = String(valueOf(script, 'Usage')?.name ?? valueOf(script, 'Usage')).split('::').pop();
  const remapped = remapConstants(code, {
    usage,
    externalSize: valueOf(valueOf(script, 'ScriptExecutionParamStore'), 'ParameterSize') || 0,
    literalSize: (valueOf(vm, 'ScriptLiterals') || []).length,
    externalFunctions: (valueOf(vm, 'CalledVMExternalFunctions') || []).map(binding => ({
      inputs: (valueOf(binding, 'InputParamLocations') || []).length, outputs: valueOf(binding, 'NumOutputs') || 0,
    })),
  });
  return properties.map(p => p.name === 'CachedScriptVM' ? { ...p, value: withValue(vm, 'UnoptimizedByteCode', remapped) } : p);
}

/** Native data each class writes after its tagged properties and the 4-byte
 * object GUID flag every UObject writes. */
const TAILS = {
  NiagaraSystem: (cursor, { mappings, writer }) => {
    const count = cursor.i32(), compiled = Array.from({ length: count }, () => readStruct(cursor, mappings, 'NiagaraEmitterCompiledData'));
    return Buffer.concat([int32(count), ...compiled.map(data => writer.writeStruct(data))]);
  },
  NiagaraSpriteRendererProperties: (cursor, { end }) => {
    const count = cursor.i32();
    if (count < 0 || count * 8 !== end - cursor.at)
      throw Error('Unexpected Niagara sprite cutout geometry');
    return Buffer.concat([int32(count), cursor.take(count * 8)]);
  },
  // Inline 17.40 shader maps of the static permutation (see RULES).
  MaterialInstanceConstant: (cursor, { end }) => { cursor.at = end; return Buffer.alloc(0); },
  StaticMesh: (cursor, { writer, end }) =>
    convertStaticMeshTail(cursor, end, { reference: index => writer.reference(index), name: name => writer.names.fname(name) }),
  // Inline Direct3D shader maps: only translated Metal resources can replace
  // them, passed as nativeTails (see SHADERS.md, metal-candidate.js).
  Material: () => { throw Error('A 17.40 material needs its translated 13.40 shader maps (nativeTails)'); },
};

/** Exports left out of the 13.40 package; references to them become null. */
const DROPPED_CLASSES = {
  // Cooked 17.40 physics (convex meshes) that 13.40 cannot read; a mesh used
  // by Niagara particles needs no collision.
  BodySetup: true,
};

/**
 * Niagara systems and the assets they use, through the generic converter (lib/package-convert.js).
 * @param {Buffer} source   17.40 zen package
 * @param {Buffer} template native 13.40 .uasset of the same asset kind, providing the summary
 * @param {object} mappings 17.40 usmap
 * @param {object} schema13 13.40 reflection dump: { Struct: { properties }, __kinds: { path: kind } }
 * @param {(packagePath: string) => boolean} [targetHasPackage] whether 13.40 (or our pak) provides a package
 * @param {Record<string, string>} [substitutes] imports to replace by native 13.40 objects, by object path
 * @param {Record<string, Buffer>} [nativeTails] 13.40 native data replacing an export's 17.40 tail, by export name
 */
function convertPackage({ source, template, mappings, schema13, targetHasPackage = () => true, substitutes = {}, nativeTails = {},
  sourceVersion = '17.40', sourceBulk = {} }) {
  if (sourceVersion === '43.11') {
    const pkg = parsePackage(source);
    const classes = new Set(pkg.exports.map(e => e.className));
    if (pkg.summary.format === 'ue5' && classes.size && [...classes].every(name => [
      '/Script/Niagara.NiagaraParameterCollection', '/Script/Niagara.NiagaraParameterCollectionInstance',
    ].includes(name))) {
      return convertGeneric({ source, template, mappings, schema13, targetHasPackage, allowUE5: true,
        substitutes: { ...TYPE_SUBSTITUTES_43, ...substitutes } });
    }
    if (pkg.summary.format === 'ue5' && classes.size === 1 && classes.has('/Script/Engine.MaterialInstanceConstant')) {
      const tails = { MaterialInstanceConstant(cursor, { end }) {
        const expected = Buffer.from('0000000001000000000300000000', 'hex');
        if (end - cursor.at !== expected.length || !cursor.take(expected.length).equals(expected))
          throw Error('43.11 material instance requires translation of its own shader permutation');
        return Buffer.alloc(0);
      } };
      return convertGeneric({ source, template, mappings, schema13, targetHasPackage, substitutes, allowUE5: true, tails,
        rules: { MaterialInstanceConstant: RULES.MaterialInstanceConstant } });
    }
    if (pkg.summary.format === 'ue5' && classes.has('/Script/Niagara.NiagaraEffectType') && [...classes].every(name => [
      '/Script/Niagara.NiagaraEffectType', '/Script/Niagara.NiagaraSignificanceHandlerDistance',
    ].includes(name))) {
      return convertGeneric({ source, template, mappings, schema13, targetHasPackage, substitutes, allowUE5: true,
        rules: { NiagaraSystemScalabilitySettings: properties => properties.map(p => p.name === 'MaxInstances' && p.field.type === 'IntProperty'
          ? { ...p, field: { type: 'FloatProperty' } } : p) },
        dropClasses: { NiagaraSignificanceHandlerDistance: true } });
    }
    if (pkg.summary.format !== 'ue5' || !classes.has('/Script/Engine.StaticMesh') ||
      [...classes].some(name => !['/Script/Engine.StaticMesh', '/Script/Engine.BodySetup'].includes(name))) {
      throw Error('Unsupported 43.11 Niagara dependency package');
    }
    return convertGeneric({ source, sourceBulk, template, mappings, schema13, targetHasPackage, substitutes,
      allowUE5: true, dropClasses: DROPPED_CLASSES, tails: { StaticMesh: convertStaticMesh43Tail },
      rules: { BoxSphereBounds: properties => properties.map(p => p.name === 'SphereRadius' && p.field.type === 'DoubleProperty'
        ? { ...p, field: { type: 'FloatProperty' }, value: Math.fround(p.value) } : p) } });
  }
  if (sourceVersion !== '17.40') throw Error('Unsupported Niagara source version ' + sourceVersion);
  const translated = context => Boolean(nativeTails[context.export.name]);
  const tails = Object.fromEntries(Object.keys(TAILS).map(name => [name, (cursor, options) => {
    if (!nativeTails[options.export.name]) return TAILS[name](cursor, options);
    cursor.at = options.end; return nativeTails[options.export.name];
  }]));
  // A class without a converter normally has no native data; a translated tail still replaces it.
  const withNative = new Proxy(tails, { get: (target, name) => target[name] || ((cursor, options) => {
    if (!nativeTails[options.export.name]) return Buffer.alloc(0);
    cursor.at = options.end; return nativeTails[options.export.name];
  }) });
  return convertGeneric({ source, template, mappings, schema13, targetHasPackage, substitutes, tails: withNative, dropClasses: DROPPED_CLASSES,
    rules: { ...RULES,
      NiagaraScript: (properties, writer, context) => remapScriptConstants(dropMissingCollections(context.isMissingImport)(properties)),
      MaterialInstanceConstant: (properties, writer, context) => translated(context) ? properties : RULES.MaterialInstanceConstant(properties) } });
}

module.exports = { convertPackage, convertNiagaraSystem: convertPackage, RULES, TAILS, remapScriptConstants, dropMissingCollections };
