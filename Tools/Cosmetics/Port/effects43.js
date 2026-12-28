'use strict';
// Original 43.11 Niagara effects of a ported emote, assembled for 13.40 (used by emote43.js).
//
// A montage notify whose descriptor entry is `{ "original": true }` plays the 43.11 system itself: its emitters keep
// their VM scripts (specialized for one effects quality), spawn schedules, curves, data interfaces and renderers
// (lib/niagara-stateful.js). The packages the system uses follow it under the port root:
// - static meshes, parameter collections, effect types, textures and material instances without their own shader
//   permutation are converted;
// - a material 13.40 cannot render (a 43.11 master, or an instance whose static permutation holds 43.11 shaders) is
//   rebuilt from the descriptor's `originalEffects.materials` entry: the 43.11 instance on a native 13.40 parent with
//   its parameters renamed (`parent`, `parameters`), or a native 13.40 material used as it is (`native`).
// What 13.40 already ships is referenced, never copied.
const path = require('node:path');
const { parsePackage } = require('./lib/zen'), { resolveImports } = require('./lib/zen-imports');
const { assembleStatefulSystem } = require('./lib/niagara-stateful');
const { convertPackage: convertNiagaraPackage, TAILS, RULES: NIAGARA_RULES } = require('./lib/niagara-convert');
const { convertPackage } = require('./lib/package-convert');
const { load: loadTagged } = require('./lib/tagged');
const { Cursor, readStruct } = require('./lib/unversioned'), { plain } = require('./outfit22');

// Native 13.40 packages of the same kind, used for the package summary (versions) of a converted asset.
const TEMPLATES = {
  niagara: '/Game/Weapons/FORT_Melee/Pickaxe_Celestial_Female_1h/FX/NS_Celestial_F_Idle',
  material: '/Game/Effects/Niagara/MasterMaterials/Instances/MI_Sprite_Master',
  staticMesh: '/Game/Effects/Fort_Effects/Mesh/SM_HalfSphere_900polys',
};
const CONVERTED_CLASSES = new Set(['StaticMesh', 'MaterialInstanceConstant', 'NiagaraParameterCollection', 'NiagaraEffectType']);
const PARAMETER_ARRAYS = ['ScalarParameterValues', 'VectorParameterValues', 'TextureParameterValues'];

const objectPath = p => p.includes('.') ? p : p + '.' + path.posix.basename(p);
const packageOf = p => p.split('.')[0];
const className = entry => entry.className?.split('.').pop();
const valueOf = (properties, name) => properties.find(p => p.name === name)?.value;

/** The object imports of a 43.11 package, with their package and class. */
function dependencies(data) {
  return resolveImports(parsePackage(data)).imports.filter(entry => entry?.packagePath && !entry.packagePath.startsWith('/Script/')
    && entry.className && !entry.className.endsWith('.Package'));
}

/** A material instance's parameter rows renamed by `names` (source → 13.40); a row without a 13.40 name goes.
 *  "*" keeps every row as it is (the 13.40 parent is the instance's own master). */
function renameParameters(properties, names) {
  if (names === '*') return properties;
  return properties.map(p => !PARAMETER_ARRAYS.includes(p.name) ? p : { ...p, value: p.value.flatMap(row => {
    const info = valueOf(row.properties, 'ParameterInfo'), name = names[valueOf(info.properties, 'Name')];
    if (!name) return [];
    const renamed = { ...info, properties: info.properties.map(k => k.name === 'Name' ? { ...k, value: name } : k) };
    return [{ ...row, properties: row.properties.map(f => f.name === 'ParameterInfo' ? { ...f, value: renamed } : f) }];
  }) });
}

/**
 * Converts the original systems and everything they use into `outputDir`.
 * @param {object} options
 * @param {Map<string, string>} options.systems 43.11 system package paths, by system name
 * @param {object} [options.settings] descriptor `originalEffects`: { quality, materials }
 * @param {object} options.tools runtime tools (readSource, readTarget, hasSource, hasTarget)
 * @param {(packagePath: string, extension?: string) => string} options.fileOf package path → content file
 * @param {(sourcePath: string) => string} options.inPort 43.11 path → its path under the port root
 * @param {(sourcePath: string) => string} options.convertTexture converts a 43.11 texture, returns its 13.40 path
 * @param {(file: string, data: Buffer) => void} options.write
 * @returns {{ systems: object[], packages: object[], substitutes: Record<string, string> }}
 */
function prepareOriginalEffects({ systems, settings = {}, tools, mappings, schema13, outputDir, fileOf, inPort, convertTexture, write,
  frontEndPath = p => p }) {
  const quality = settings.quality ?? 3, materials = settings.materials || {};
  if (!Number.isInteger(quality) || quality < 0 || quality > 4) throw Error('originalEffects.quality: an effects quality from 0 to 4');
  const template = kind => tools.readTarget(fileOf(TEMPLATES[kind]));
  const written = new Map(), substitutes = {}, substituteClasses = {}, packages = [];
  const hasTarget = p => tools.hasTarget(fileOf(p));
  const targetHasPackage = p => hasTarget(p) || [...written.values()].includes(p);
  const bulkOf = p => Object.fromEntries(['ubulk', 'uptnl'].filter(ext => tools.hasSource(fileOf(p, '.' + ext)))
    .map(ext => [ext, tools.readSource(fileOf(p, '.' + ext))]));
  const emit = (sourcePath, result, kind, target = inPort(sourcePath)) => {
    const reread = loadTagged(result.uasset, result.uexp);
    if (reread.exports.some(e => e.props?.some(p => p.error))) throw Error(`${sourcePath}: the 13.40 reader rejects the converted package`);
    for (const [ext, data] of [['.uasset', result.uasset], ['.uexp', result.uexp], ['.ubulk', result.ubulk]])
      if (data?.length) write(path.join(outputDir, fileOf(target, ext)), data);
    if (target === inPort(sourcePath)) written.set(sourcePath, target);
    packages.push({ source: sourcePath, target, kind });
    return target;
  };
  // The imports of `sourcePath` the converted package points at under the port root, or at a native stand-in.
  const portedImports = sourcePath => {
    const map = {};
    for (const entry of dependencies(tools.readSource(fileOf(sourcePath)))) {
      if (written.has(entry.packagePath)) map[entry.path] = objectPath(written.get(entry.packagePath));
      if (substitutes[entry.path]) map[entry.path] = substitutes[entry.path];
    }
    return map;
  };

  /** Makes `entry` (an import of an effect package) available to 13.40, converting what must be. */
  const provide = (entry, from) => {
    const p = entry.packagePath, kind = className(entry), mapping = materials[p];
    if (written.has(p) || substitutes[entry.path]) return;
    // A class 13.40 lacks (UE5 readiness settings of an effect type) goes with the property that names it.
    if (!schema13[kind]) return;
    if (mapping?.native) {
      if (!hasTarget(packageOf(mapping.native))) throw Error(`originalEffects.materials["${p}"].native: ${mapping.native} is not in 13.40`);
      substitutes[entry.path] = objectPath(mapping.native);
      // The loader checks an import's class: a native stand-in of another class (instance for a master) keeps its own.
      const nativeName = objectPath(mapping.native).split('.').pop(), nativePackage = packageOf(mapping.native);
      const nativeClass = loadTagged(tools.readTarget(fileOf(nativePackage)), tools.readTarget(fileOf(nativePackage, '.uexp')))
        .exports.find(e => e.name === nativeName)?.className;
      if (!nativeClass) throw Error(`originalEffects.materials["${p}"].native: no ${nativeName} in ${nativePackage}`);
      substituteClasses[entry.path] = '/Script/Engine.' + nativeClass;
      return;
    }
    if (!mapping && hasTarget(p)) return;
    const data = tools.readSource(fileOf(p));
    if (mapping) {
      if (kind !== 'MaterialInstanceConstant' || !mapping.parent || !mapping.parameters)
        throw Error(`originalEffects.materials["${p}"]: give native, or parent and parameters for an instance`);
      if (!hasTarget(packageOf(mapping.parent))) throw Error(`originalEffects.materials["${p}"].parent: ${mapping.parent} is not in 13.40`);
      const imports = dependencies(data), parent = imports.find(d => ['Material', 'MaterialInstanceConstant'].includes(className(d)));
      // Only the textures of renamed parameters are kept, so only those are converted.
      const pkg = parsePackage(data), main = pkg.exports.find(e => e.name === path.posix.basename(p)), all = resolveImports(pkg).imports;
      const values = plain(readStruct(new Cursor(data, pkg.names, main.dataOffset), mappings, 'MaterialInstanceConstant'));
      for (const row of values.TextureParameterValues || [])
        if ((mapping.parameters === '*' || mapping.parameters[row.ParameterInfo?.Name]) && row.ParameterValue < 0) provide(all[-row.ParameterValue - 1], p);
      const result = convertPackage({ source: data, template: template('material'), mappings, schema13, targetHasPackage, allowUE5: true,
        tolerateUnresolved: true, substitutes: { ...portedImports(p), ...(parent && { [parent.path]: objectPath(mapping.parent) }) },
        tails: { MaterialInstanceConstant: (cursor, { end }) => { cursor.at = end; return Buffer.alloc(0); } },
        rules: { MaterialInstanceConstant: properties => renameParameters(NIAGARA_RULES.MaterialInstanceConstant(properties), mapping.parameters) } });
      if (Object.keys(result.report.incompatible).length) throw Error(`${p}: ${JSON.stringify(result.report.incompatible)}`);
      emit(p, result, 'material');
      return;
    }
    if (kind === 'Material') throw Error(`${from} uses the 43.11 material ${p}, which 13.40 lacks: map it in originalEffects.materials`);
    if (kind === 'Texture2D') {
      const target = convertTexture(p);
      written.set(p, target);
      packages.push({ source: p, target, kind: 'texture' });
      return;
    }
    if (!CONVERTED_CLASSES.has(kind)) throw Error(`${from}: no conversion for the ${kind} ${p}`);
    // Dependencies first, so the converted package points at them. A mesh's own section materials are not drawn
    // (the effect's renderer overrides them) and stay as they are.
    for (const d of dependencies(data))
      if (!(kind === 'StaticMesh' && ['Material', 'MaterialInstanceConstant'].includes(className(d)))) provide(d, p);
    if (kind === 'MaterialInstanceConstant') {
      const parent = dependencies(data).find(d => ['Material', 'MaterialInstanceConstant'].includes(className(d)));
      if (parent && !targetHasPackage(parent.packagePath) && !substitutes[parent.path])
        throw Error(`${p}: its parent ${parent.packagePath} is not in 13.40: map ${p} in originalEffects.materials`);
    }
    const result = convertNiagaraPackage({ source: data, sourceVersion: '43.11', sourceBulk: bulkOf(p), mappings, schema13, targetHasPackage,
      template: template(kind === 'StaticMesh' ? 'staticMesh' : kind === 'MaterialInstanceConstant' ? 'material' : 'niagara'),
      substitutes: portedImports(p) });
    emit(p, result, kind);
  };

  // A native stand-in drawn from a flipbook (`subImageSize`) gets the sheet size on the sprite renderers that use it.
  const subImages = (properties, { context, set }) => {
    const material = properties.find(p => p.name === 'Material')?.value, entry = material < 0 && context.resolved.imports[-material - 1];
    const size = entry && materials[entry.packagePath]?.subImageSize;
    return size ? set(properties, { SubImageSize: { x: size[0], y: size[1] } }) : properties;
  };
  // 43.11 Fortnite sets cosmetic user parameters (User.bIsFrontEnd…) on effects it plays in the lobby; 13.40 never does.
  // A system listed in `frontEnd` gets a copy under frontEndPath with those defaults, played by the lobby montages.
  const userDefaults = (data, values) => {
    const pkg = parsePackage(data), entry = pkg.exports.find(e => e.className?.endsWith('.NiagaraSystem'));
    const exposed = plain(readStruct(new Cursor(data, pkg.names, entry.dataOffset), mappings, 'NiagaraSystem')).ExposedParameters;
    const writes = Object.entries(values).map(([name, value]) => {
      const variable = exposed?.SortedParameterOffsets?.find(v => v.name === name);
      if (!variable || typeof value !== 'boolean') throw Error(`originalEffects.frontEnd: ${name} is not a boolean user parameter of the system`);
      return { offset: variable.offset, bytes: value ? [0xff, 0xff, 0xff, 0xff] : [0, 0, 0, 0] }; // FNiagaraBool: True = -1
    });
    return properties => properties.map(p => {
      if (p.name !== 'ParameterData') return p;
      const bytes = [...p.value];
      for (const { offset, bytes: value } of writes) {
        if (offset + 4 > bytes.length) throw Error('originalEffects.frontEnd: user parameter outside the store');
        value.forEach((b, i) => { bytes[offset + i] = b; });
      }
      return { ...p, value: Buffer.isBuffer(p.value) ? Buffer.from(bytes) : bytes };
    });
  };
  const report = [];
  for (const [name, systemPath] of systems) {
    const data = tools.readSource(fileOf(systemPath));
    for (const entry of dependencies(data)) provide(entry, systemPath);
    const convertStateless = !!settings.convertStateless?.includes(name);
    const imports = convertStateless ? resolveImports(parsePackage(data)).imports : [];
    const assemble = (extra = {}) => assembleStatefulSystem({ source: data, template: template('niagara'), mappings, schema13, targetHasPackage,
      tails: TAILS, quality, originWorldTile: true, substitutes: portedImports(systemPath),
      overrides: { NiagaraSpriteRendererProperties: subImages, ...extra }, placements: settings.placements?.[name] ?? {}, substituteClasses,
      dropStateless: !!settings.dropStateless?.includes(name), convertStateless,
      spriteSheet: material => materials[imports[-material - 1]?.packagePath]?.subImageSize });
    const result = assemble();
    if (Object.keys(result.report.incompatible).length) throw Error(`${systemPath}: ${JSON.stringify(result.report.incompatible)}`);
    const target = emit(systemPath, result, 'NiagaraSystem');
    if (settings.frontEnd?.[name]) {
      const set = userDefaults(data, settings.frontEnd[name]);
      emit(systemPath, assemble({ NiagaraUserRedirectionParameterStore: set }), 'NiagaraSystem', frontEndPath(target));
    }
    const provided = new Set(written.values());
    const missing = loadTagged(result.uasset, result.uexp).imports
      .filter(i => i.className === 'Package' && !i.name.startsWith('/Script/') && !hasTarget(i.name) && !provided.has(i.name)).map(i => i.name);
    if (missing.length) throw Error(`${systemPath}: imports packages neither 13.40 nor this port provide: ${missing.join(', ')}`);
    report.push({ name, source: systemPath, target, quality, dropped: result.report.droppedSet });
  }
  return { systems: report, packages, substitutes };
}

module.exports = { prepareOriginalEffects, renameParameters, TEMPLATES };
