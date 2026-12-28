'use strict';
// Universal skin port, 17.40 Windows → 13.40 Mac. The descriptor only lists outfit ids (CID_…): everything else is
// read from the source build by following each definition's references — its hero and specializations, the
// character parts and their data, every style (ItemVariants) and what the styles swap in, down to the meshes,
// skeletons, physics, animation blueprints, materials and textures. Each package 13.40 lacks is converted at its own
// path by the converter of its class (CONVERTERS); a package 13.40 has natively is used as it is, never replaced.
//
// A skin ships whole or not at all: a class without a converter, a reference the source build lacks, a property
// 13.40 cannot express or a gameplay tag it does not know stops that skin with the exact reason (the plan's
// `blockers`); the skins that remain are converted, registered and described for the backend catalog.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { spawnSync } = require('node:child_process');
const shaderPort = require('./lib/shader-port'), { readMaterialResources, decodeShaderObjects, decodeUniformExpressions } = require('./lib/material-resources');
const { parsePackage } = require('./lib/zen'), { resolveImports, numberedPackages, CONTENT_ROOTS } = require('./lib/zen-imports');
const { Cursor, readStruct } = require('./lib/unversioned'), { convertPackage } = require('./lib/package-convert');
const { loadTargetSchema } = require('./lib/target-schema'), { parse: parseLegacy } = require('./lib/legacy'), { load: loadTagged } = require('./lib/tagged');
const { convertTextureTail } = require('./lib/tails/texture');
const { permutationKey, permutationOf, nativeDonors, nativeMasters, donorTail, donorReferencedTextures, shaderSignature, keyParent } = require('./lib/material-donors');
const { RULES: MATERIAL_RULES, TAILS: NIAGARA_TAILS, remapScriptConstants, dropMissingCollections } = require('./lib/niagara-convert');
const { readValues } = require('./lib/tagged-values');
const { chooseMontageTemplate, TEMPLATES: EMOTE_TEMPLATES, CLASS_RENAMES, REUSED_IMPORTS } = require('./emote'), { sourceImports } = require('./lib/montages');
const { convertSkeletalMeshTail } = require('./lib/tails/skeletal-mesh'), { convertSkeletonTail } = require('./lib/tails/skeleton');
const { loadNativeSignatures, convertFunctionTail, convertClassTail, convertUserStructTail, classSchemas, targetClassSchemas, dependencySchemas, registerSchemas, copyRecords, readStructNative } = require('./lib/blueprint');
const { passthroughNodes, rigPackages, passthroughProperty, rigBytecodeUses, PASSTHROUGH } = require('./lib/anim-passthrough');
const { TYPE_SUBSTITUTES } = require('./lib/native-shims');
const { writeStreamedWave } = require('./music'), { SOUND_TAILS } = require('./lib/sound-tails'), { convertStaticMeshTail } = require('./lib/static-mesh');
const { serializeAssetBundles } = require('./asset-registry');
const { objectPath, nslocText, write } = require('./lib/collection');
const { cosmeticInfo } = require('../../Lobby/cosmetic-variants');
const runtime = require('./lib/runtime'), usmap = require('./lib/usmap');

const CHARACTERS = '/Game/Athena/Items/Cosmetics/Characters/';
/** Native 13.40 records the new registry entries are modelled on, and the package whose summary (versions, flags)
 *  converted packages reuse. */
const TEMPLATES = Object.freeze({
  character: '/Game/Athena/Items/Cosmetics/Characters/CID_703_Athena_Commando_M_Cyclone',
  hero: '/Game/Athena/Heroes/HID_703_Athena_Commando_M_Cyclone',
  specialization: '/Game/Athena/Heroes/Specializations/HS_703_Athena_Commando_M_Cyclone',
  part: '/Game/Athena/Heroes/Meshes/Bodies/CP_Athena_Body_M_Cyclone',
  summary: '/Game/Characters/Player/Male/Medium/Bodies/M_Med_Soldier_04/Textures/M_Med_Soldier_Grenade_01_N',
});
/** The shader signature (lib/material-donors.js shaderSignature) of a 17.40 material or instance, cached. */
function sourceSignature(ctx, packagePath) {
  // Cached in the work folder: the source build does not change between runs.
  const cacheFile = path.join(ctx.workDir, 'shader-signatures.json');
  ctx.signatures ??= new Map(fs.existsSync(cacheFile) ? Object.entries(JSON.parse(fs.readFileSync(cacheFile, 'utf8'))) : []);
  ctx.saveSignatures ??= () => fs.writeFileSync(cacheFile, JSON.stringify(Object.fromEntries(ctx.signatures)));
  if (!ctx.signatures.has(packagePath)) {
    let signature = null;
    if (ctx.tools.hasSource(contentFile(packagePath))) {
      const data = ctx.tools.readSource(contentFile(packagePath)), pkg = parsePackage(data), e = pkg.exports[0];
      const cursor = new Cursor(data, pkg.names, e.dataOffset);
      readStruct(cursor, ctx.sourceMappings(), shortClass(e.className));
      try { signature = shaderSignature(data, cursor.at, e.dataOffset + e.serialSize); } catch { signature = null; }
    }
    ctx.signatures.set(packagePath, signature);
  }
  return ctx.signatures.get(packagePath);
}

/** For an instance whose exact permutation 13.40 never compiled: a 13.40 asset whose 17.40 version compiles to the
 *  same shaders (shaderSignature) — the parent itself ({ useParent }: the switches it sets change nothing), or a
 *  native instance of the same parent whose permutation is the same in both builds ({ donor }). */
function equivalentShaders(ctx, packagePath, parent) {
  const signature = sourceSignature(ctx, packagePath);
  if (!signature) return null;
  if (sourceSignature(ctx, parent) === signature) return { useParent: true };
  if (!ctx.donorsByParent) {
    ctx.donorsByParent = new Map();
    for (const [key, donor] of ctx.materialDonors()) ctx.donorsByParent.set(keyParent(key), [...(ctx.donorsByParent.get(keyParent(key)) || []), [key, donor]]);
  }
  for (const [key, donor] of ctx.donorsByParent.get(parent.toLowerCase()) || []) {
    if (!ctx.tools.hasSource(contentFile(donor)) || sourceSignature(ctx, donor) !== signature) continue;
    const { values, reference } = readExports(ctx, donor, ctx.sourceMappings())[0];
    if (permutationKey(permutationOf(values, reference(values.Parent)?.split('.')[0])) === key) return { donor };
  }
  return null;
}

/** A material instance renders in 13.40 with Mac shaders: its parent's when it has no static permutation (the
 *  parent must then be native or ported), or those of the native instance with the same permutation (a donor,
 *  lib/material-donors.js), or of a 13.40 asset that compiles to the same shaders (equivalentShaders). Any other
 *  instance needs its Direct3D shaders translated, which this port does not do. */
function planInstance(ctx, packagePath, { values, reference }) {
  const parent = reference(values.Parent)?.split('.')[0];
  if (!parent) return { reason: 'material instance without a parent' };
  // What the instance itself uses: its parent and its parameter values. CachedReferencedTextures lists what the 17.40
  // shaders sample; 13.40 samples by the list of the shaders it runs (the donor's, or the parent's).
  const uses = [values.Parent, values.SubsurfaceProfile, values.PhysMaterial, values.PhysMaterialMask,
    ...(values.TextureParameterValues || []).map(t => t.ParameterValue), ...(values.RuntimeVirtualTextureParameterValues || []).map(t => t.ParameterValue),
    ...(values.FontParameterValues || []).map(t => t.FontValue)];
  const references = [...new Set(uses.map(index => reference(index)?.split('.')[0]).filter(Boolean))];
  if (!values.bHasStaticPermutationResource) return { references };
  if (!ctx.tools.hasTarget(contentFile(parent))) return translatedInstance(ctx, packagePath, parent, values, reference, references);
  const donor = ctx.materialDonors().get(permutationKey(permutationOf(values, parent)));
  if (donor) return { donor, references };
  const equivalent = equivalentShaders(ctx, packagePath, parent);
  return equivalent ? { ...equivalent, references } : translatedInstance(ctx, packagePath, parent, values, reference, references);
}

/** The shader port's state for one build (lib/shader-port.js): the 17.40 archives, the layouts measured in both
 *  clients, the Metal map the pak ships and a cache of translated programs. Null when the descriptor sets none. */
function shaderPortState(ctx) {
  if (ctx.shaderPort !== undefined) return ctx.shaderPort;
  const options = ctx.shaderPortOptions;
  if (!options?.metalMap) return (ctx.shaderPort = null);
  const cacheDir = path.join(ctx.workDir, 'shader-cache'); fs.mkdirSync(cacheDir, { recursive: true });
  // Every bound program is compiled once on this Mac's GPU (Metal), cached by its code hash.
  const checkMetal = (msl, hash) => {
    const sha = crypto.createHash('sha1').update(msl).digest('hex'), done = path.join(cacheDir, sha + '.checked');
    if (fs.existsSync(done)) return JSON.parse(fs.readFileSync(done, 'utf8'));
    const file = path.join(cacheDir, sha + '.bound.metal'); fs.writeFileSync(file, msl);
    const run = spawnSync(options.checker, [file], { encoding: 'utf8', timeout: 120000 });
    let result; try { result = JSON.parse(run.stdout); if (run.status !== 0) result.compiled = false; } catch { result = { compiled: false, error: run.stderr || 'no report' }; }
    if (result.compiled) fs.writeFileSync(done, JSON.stringify({ compiled: true })); else fs.writeFileSync(path.join(cacheDir, sha + '.failed.json'), JSON.stringify(result));
    fs.rmSync(file, { force: true });
    return result;
  };
  return (ctx.shaderPort = { archives: new shaderPort.SourceArchives(), layouts: shaderPort.loadLayouts(options.research, options.layouts), metalMap: { buffer: options.metalMap },
    tools: options.tools, cacheDir, checkMetal, collections: new Map() });
}
/** Size [x, y, slices] of a texture, from its cooked platform data (the port keeps every mip and size). */
function textureSize(ctx, texturePath) {
  if (!texturePath) throw Error('a preshader reads the size of a texture the instance does not reference');
  if (!ctx.tools.hasSource(contentFile(texturePath))) throw Error('the size of ' + texturePath + ' is unknown');
  const data = ctx.tools.readSource(contentFile(texturePath)), pkg = parsePackage(data), e = pkg.exports[0];
  const cursor = new Cursor(data, pkg.names, e.dataOffset); readStruct(cursor, ctx.sourceMappings(), shortClass(e.className));
  // Object GUID flag, then bCooked — after the strip flags of each class level a curve atlas writes (2 × 2 bytes).
  const after = cursor.at, cookedAt = [after + 4, after + 8].find(at => data.readUInt32LE(at) === 1);
  if (cookedAt === undefined) throw Error(texturePath + ' has no cooked platform data');
  const platform = new Cursor(data, pkg.names, cookedAt + 4);
  platform.name(); platform.i64();
  const x = platform.i32(), y = platform.i32(), slices = platform.u32() & 0x3fffffff;
  return [x, y, slices || 1];
}
/** The 17.40 cooked shader maps of a material or instance. */
function sourceMaterialResources(ctx, packagePath) {
  const data = ctx.tools.readSource(contentFile(packagePath)), pkg = parsePackage(data), e = pkg.exports[0];
  const cursor = new Cursor(data, pkg.names, e.dataOffset); readStruct(cursor, ctx.sourceMappings(), shortClass(e.className));
  for (const skip of [4, 0]) { try { return readMaterialResources(data, cursor.at + skip, { format: 'fn17', end: e.dataOffset + e.serialSize }).resources; } catch { /* try the next layout */ } }
  throw Error('cannot read the 17.40 shader maps of ' + packagePath);
}
/** The 13.40 material whose shader objects bind the translated programs: the nearest ancestor with its own SM5 map. */
function nativeTemplate(ctx, parent) {
  for (let p = parent, depth = 0; p && depth < 8; depth++) {
    const pkg = loadTarget(ctx, p), e = pkg.exports[0];
    try {
      const resources = readMaterialResources(pkg.body, e.propsEnd + 4, { format: 'fn13', end: e.offset + e.size }).resources.filter(r => r.featureLevel === 3);
      if (resources.length) return { path: p, resources };
    } catch { /* no inline shader map: an instance of its parent's */ }
    p = readValues(pkg, e).Parent?.split('.')[0];
  }
  throw Error('no 13.40 ancestor of ' + parent + ' has its own SM5 shader map');
}
/** The material parameter collections the 17.40 shaders read (by StateId), found among the imports of the
 *  instance's ancestors, each mapped by parameter name onto its 13.40 version. */
function parameterCollections(ctx, packagePath, sourceResources, port) {
  const wanted = new Set(sourceResources.filter(r => r.featureLevel === 3).flatMap(r => decodeUniformExpressions(r).parameterCollections));
  for (let p = packagePath, depth = 0; p && depth < 8 && [...wanted].some(id => !port.collections.has(id)); depth++) {
    if (!ctx.tools.hasSource(contentFile(p))) break;
    const pkg = parsePackage(ctx.tools.readSource(contentFile(p))), imports = resolveImports(pkg).imports;
    for (const collection of new Set(imports.filter(i => /MaterialParameterCollection$/.test(i?.className || '')).map(i => i.path.split('.')[0]))) {
      const source = shaderPort.collectionValues(readExports(ctx, collection, ctx.sourceMappings())[0].values);
      if (!wanted.has(source.stateId) || port.collections.has(source.stateId)) continue;
      if (!ctx.tools.hasTarget(contentFile(collection))) throw Error('parameter collection ' + collection + ' is absent from 13.40');
      const target = loadTarget(ctx, collection);
      port.collections.set(source.stateId, shaderPort.collectionLayout({ source, target: shaderPort.collectionValues(readValues(target, target.exports[0])) }));
    }
    const own = readExports(ctx, p, ctx.sourceMappings())[0];
    p = own.reference(own.values.Parent)?.split('.')[0];
  }
  const missing = [...wanted].filter(id => !port.collections.has(id));
  if (missing.length) throw Error('parameter collection ' + missing[0] + ' was not found among the imports');
  return Object.fromEntries([...wanted].map(id => [id, port.collections.get(id)]));
}
/** The 13.40 shader objects a translated material may bind its programs with, best first (loaders): for a parent
 *  13.40 has, the nearest ancestor with its own SM5 map; for a 17.40-only one, the native masters closest to its
 *  17.40 master. */
function templatesFor(ctx, parent) {
  for (let p = parent, depth = 0; p && depth < 8; depth++) {
    if (ctx.tools.hasTarget(contentFile(p))) return [() => nativeTemplate(ctx, p)];
    const own = readExports(ctx, p, ctx.sourceMappings())[0];
    if (own.className === 'Material') return masterTemplates(ctx, own.values, sourceMaterialResources(ctx, p));
    p = own.reference(own.values.Parent)?.split('.')[0];
  }
  throw Error('no master found above ' + parent);
}
/** Translated onto the first template whose shader objects take every translated program: the closest native
 *  master may have no slot where a program reads a parameter collection (lib/shader-port.js checks each binding).
 *  Any other failure is the material's own and stops at once. */
function translateOntoTemplates(ctx, packagePath, templates, textures, references) {
  let first;
  for (const load of templates) {
    try { return translateShaders(ctx, packagePath, load(), textures, references); }
    catch (error) { first ??= error; if (!/does not bind|parameter collection slots/.test(error.message)) throw error; }
  }
  throw first;
}
const strip = value => String(value ?? '').split('::').pop();
/** Native 13.40 masters whose shader objects fit a 17.40 master, closest first (at most 6): same domain and blend
 *  mode (they decide the pass buffers the base pass binds), the base pass for skinned meshes, then the same shading
 *  model, two-sidedness and vertex factories when possible. */
function masterTemplates(ctx, values, sourceResources) {
  ctx.nativeMasters ??= nativeMasters(ctx, path.join(ctx.workDir, 'native-masters.json'));
  const domain = strip(values.MaterialDomain || 'MD_Surface'), blend = strip(values.BlendMode || 'BLEND_Opaque'), shading = strip(values.ShadingModel || 'MSM_DefaultLit');
  const factories = new Set(decodeShaderObjects(sourceResources.find(r => r.featureLevel === 3)).meshMaps.map(m => m.vertexFactoryType));
  const skinned = shaderPort.VERTEX_FACTORIES.TGPUSkinVertexFactoryDefault;
  const candidates = ctx.nativeMasters.filter(m => m.domain === domain && m.blend === blend && shaderPort.BASE_PASS.every(t => m.factories[skinned]?.includes(t)));
  if (!candidates.length) throw Error(`no native 13.40 master renders skinned ${blend} ${domain} materials`);
  const score = m => (m.shading === shading ? 8 : 0) + (m.twoSided === !!values.TwoSided ? 2 : 0) + (/Character/i.test(m.path) ? 1 : 0)
    + [shaderPort.VERTEX_FACTORIES.TGPUSkinMorphVertexFactoryDefault, shaderPort.VERTEX_FACTORIES.TGPUSkinAPEXClothVertexFactoryDefault].filter(vf => factories.has(vf) && m.factories[vf]?.length).length * 3;
  return candidates.map((m, i) => ({ m, i })).sort((a, b) => score(b.m) - score(a.m) || a.i - b.i).slice(0, 6).map(({ m }) => () => nativeTemplate(ctx, m.path));
}
/** A material or instance with its own 17.40 shaders translated for the Mac client onto `template` (lib/shader-port.js).
 *  `textures` is its referenced texture list, which the shaders sample by index. The translated maps stay on disk:
 *  the build appends to the Metal map those of the outfits it keeps. */
function translateShaders(ctx, packagePath, template, textures, references) {
  const port = shaderPortState(ctx);
  if (!port) throw Error('shader translation is not configured');
  const sourceResources = sourceMaterialResources(ctx, packagePath);
  const factories = resources => new Set(decodeShaderObjects(resources.find(r => r.featureLevel === 3)).meshMaps.map(m => m.vertexFactoryType));
  const inSource = factories(sourceResources), inTemplate = factories(template.resources);
  const vertexFactories = [shaderPort.VERTEX_FACTORIES.TGPUSkinVertexFactoryDefault, shaderPort.VERTEX_FACTORIES.TGPUSkinMorphVertexFactoryDefault, shaderPort.VERTEX_FACTORIES.TGPUSkinAPEXClothVertexFactoryDefault]
    .filter(vf => inSource.has(vf) && inTemplate.has(vf));
  if (!vertexFactories.length) throw Error('no skinned vertex factory in both shader maps');
  // The preshaders fold in the size of some fixed textures.
  const uses = shaderPort.textureUses(sourceResources);
  const preshaderTextureSizes = Object.fromEntries(uses.sized.map(index => [index, textureSize(ctx, textures[index])]));
  const result = shaderPort.portShaderMaps({ sourceResources, targetResources: template.resources, collections: parameterCollections(ctx, packagePath, sourceResources, port), vertexFactories,
    preshaderTextureSizes, archives: port.archives, metalMap: port.metalMap, layouts: port.layouts, tools: port.tools, cacheDir: port.cacheDir, checkMetal: port.checkMetal });
  const maps = result.maps.map(m => ({ resourceHash: m.resourceHash, programs: m.programs.map(p => {
    const file = path.join(port.cacheDir, p.hash + '.code'); if (!fs.existsSync(file)) fs.writeFileSync(file, p.data);
    return { hash: p.hash, frequency: p.frequency };
  }) }));
  const resourceFile = path.join(port.cacheDir, 'resources-' + crypto.createHash('sha1').update(packagePath).digest('hex') + '.bin');
  fs.writeFileSync(resourceFile, result.resourceData);
  // Only the textures the shaders use are ported; the others stay null in the list, which keeps its order.
  const sampled = uses.sampled.map(index => textures[index]).filter(Boolean);
  return { translated: { resourceFile, maps, template: template.path }, references: [...new Set([...references, ...sampled])] };
}
/** An instance whose permutation 13.40 never compiled, with its own shaders translated. */
function translatedInstance(ctx, packagePath, parent, values, reference, references) {
  if (!shaderPortState(ctx)) return { reason: 'static permutation 13.40 never compiled (no native instance with the same switches or the same shaders): its shaders need translating' };
  try {
    const textures = (values.CachedReferencedTextures || []).map(index => reference(index)?.split('.')[0] || null);
    return translateOntoTemplates(ctx, packagePath, templatesFor(ctx, parent), textures, references);
  } catch (error) {
    return { reason: 'static permutation 13.40 never compiled; translating its shaders failed: ' + error.message };
  }
}
/** A master 13.40 does not have: the material itself, with its shaders translated onto the closest native master. */
function planMaterial(ctx, packagePath, { values, reference }) {
  if (!shaderPortState(ctx)) return { reason: 'Material has no 13.40 converter yet' };
  try {
    const textures = (values.CachedExpressionData?.ReferencedTextures || []).map(index => reference(index)?.split('.')[0] || null);
    const references = [values.SubsurfaceProfile, values.PhysMaterial, values.PhysMaterialMask, ...(values.PhysicalMaterialMap || [])].map(index => reference(index)?.split('.')[0]).filter(Boolean);
    return translateOntoTemplates(ctx, packagePath, masterTemplates(ctx, values, sourceMaterialResources(ctx, packagePath)), textures, references);
  } catch (error) {
    return { reason: 'new material: translating its shaders failed: ' + error.message };
  }
}

/** An animation blueprint: its Control Rig nodes pass their input pose through in 13.40 (lib/anim-passthrough.js)
 *  and the rigs they ran are not followed. Blueprint code that reads into such a node or calls its rig stops it. */
function planAnimBlueprint(ctx, packagePath) {
  const source = ctx.tools.readSource(contentFile(packagePath)), pkg = parsePackage(source), resolved = resolveImports(pkg), mappings = ctx.sourceMappings();
  const nodes = passthroughNodes(classSchemas(pkg, source, mappings, resolved));
  if (!nodes.length) return {};
  const rigs = new Set(rigPackages(resolved.imports)), structIndices = new Set(nodes.map(n => n.structIndex));
  const rigImport = index => rigs.has(resolved.imports[-index - 1]?.packagePath);
  for (const e of pkg.exports) {
    const kind = shortClass(e.className);
    if (kind !== 'Function' && kind !== 'AnimBlueprintGeneratedClass') continue;
    const cursor = new Cursor(source, pkg.names, e.dataOffset);
    readStruct(cursor, mappings, kind); cursor.i32();
    if (rigBytecodeUses(readStructNative(cursor).bytecode, { structIndices, rigImport }).length)
      return { reason: `${e.name} reads a Control Rig node or calls its rig, which 13.40 does not have` };
  }
  return { references: packageReferences(pkg, packagePath).references.filter(p => !rigs.has(p)),
    passthrough: nodes.map(({ className, field, struct }) => ({ className, field, struct })), rigs: [...rigs] };
}

/** A Niagara system: every emitter must simulate on the CPU (13.40 Mac runs no Niagara compute shaders here). */
function planNiagaraSystem(ctx, packagePath) {
  const source = ctx.tools.readSource(contentFile(packagePath)), pkg = parsePackage(source);
  for (const e of pkg.exports.filter(x => shortClass(x.className) === 'NiagaraEmitter')) {
    const values = plain(readStruct(new Cursor(source, pkg.names, e.dataOffset), ctx.sourceMappings(), 'NiagaraEmitter'));
    if (/GPU/i.test(String(values.SimTarget?.name ?? values.SimTarget ?? ''))) return { reason: `Niagara emitter ${e.name} simulates on the GPU` };
  }
  return {};
}

const copyTail = (cursor, { end }) => Buffer.from(cursor.take(end - cursor.at));
const STATIC_PERMUTATION = new Set(['bHasStaticPermutationResource', 'StaticParameters', 'BasePropertyOverrides']);
function bodySetupTail(cursor, { end, export: e }) {
  const data = Buffer.from(cursor.take(end - cursor.at));
  // GUID, bCooked, cooked format count: a body with cooked physics data has formats to translate.
  if (data.length < 24 || data.readUInt32LE(16) !== 1 || data.readInt32LE(20) !== 0) throw Error(`${e.name}: cooked PhysX collision data is not converted yet`);
  return data;
}

/** How each 17.40 class reaches 13.40. Data assets are only properties; the others rewrite their native data.
 *  `plan` checks at planning time that a package can be converted and keeps what its conversion needs. */
const CONVERTERS = {
  AthenaCharacterItemDefinition: {}, FortHeroType: {}, FortHeroSpecialization: {}, CustomCharacterPart: {},
  CustomSkinColorSwatch: {}, CurveLinearColor: {}, CurveFloat: {}, PhysicalMaterial: {}, SubsurfaceProfile: {}, SoundAttenuation: {}, SoundConcurrency: {},
  // Sounds (foley, effects): a cue and its node graph are properties plus the stripped editor graph (2 bytes, the
  // same in both builds); a wave player then holds its wave as a hard reference. Waves are re-encoded (convertWaves).
  SoundWave: {}, ...Object.fromEntries(Object.entries(SOUND_TAILS).map(([name, tail]) => [name, { tail }])),
  FortItemAccessTokenType: {}, AnimBoneCompressionSettings: {}, AnimBoneCompressionCodec_ACL: {}, AnimBoneCompressionCodec_ACLSafe: {},
  AnimBoneCompressionCodec_ACLDefault: {}, AnimCurveCompressionSettings: {}, UserDefinedEnum: {}, AnimMontage: {},
  // A sequence is re-encoded with the 13.40 compression settings of its template: its own are not followed.
  AnimSequence: { plan: (ctx, packagePath, { values, reference }) => {
    const settings = [values.BoneCompressionSettings, values.CurveCompressionSettings].map(index => reference(index)?.split('.')[0]).filter(Boolean);
    return { references: packageReferences(parsePackage(ctx.tools.readSource(contentFile(packagePath))), packagePath).references.filter(p => !settings.includes(p)) };
  } },
  // An animation asset's native data is its skeleton GUID, the same in both builds.
  PoseAsset: { tail: copyTail },
  // Particle effects (eyes, trails): Niagara systems simulated on the CPU, through the Leviathan axe's converter
  // (lib/niagara-convert.js, NIAGARA.md). A GPU-simulated emitter would need compute shaders and is refused.
  NiagaraSystem: { plan: planNiagaraSystem, readsPackage: true, tail: NIAGARA_TAILS.NiagaraSystem },
  NiagaraSpriteRendererProperties: { tail: NIAGARA_TAILS.NiagaraSpriteRendererProperties },
  NiagaraEffectType: {}, NiagaraParameterCollection: {}, NiagaraParameterCollectionInstance: {},
  // A particle mesh (eye trails): LODs as the Leviathan ice mesh (lib/static-mesh.js); its cooked collision is not
  // carried (convertOne drops BodySetup), a mesh an effect draws needs none.
  StaticMesh: { tail: (cursor, { end, reference, names }) => convertStaticMeshTail(cursor, end, { reference, name: text => names.fname(text) }) },
  Texture2D: { tail: convertTextureTail }, CurveLinearColorAtlas: { tail: convertTextureTail },
  SkeletalMesh: { plan: planSkeletalMesh, tail: convertSkeletalMeshTail }, Skeleton: { tail: convertSkeletonTail }, SkeletalMeshSocket: {},
  // Collision-disable table, body GUIDs and constraint data are the same bytes in both builds. Cooked convex or
  // triangle meshes (PhysX data) would not be: only bodies made of simple shapes are taken.
  PhysicsAsset: { tail: copyTail }, PhysicsConstraintTemplate: {}, SkeletalBodySetup: { tail: bodySetupTail },
  AnimBlueprintGeneratedClass: { plan: planAnimBlueprint, readsPackage: true, tail: convertClassTail }, BlueprintGeneratedClass: { tail: convertClassTail }, Function: { tail: convertFunctionTail },
  UserDefinedStruct: { tail: convertUserStructTail },
  Material: { plan: planMaterial, tail: (cursor, { end, plan }) => { cursor.at = end; return fs.readFileSync(plan.translated.resourceFile); } },
  MaterialInstanceConstant: { plan: planInstance,
    // The 17.40 tail is the Direct3D shader maps of the static permutation, replaced by the donor's Mac ones.
    tail: (cursor, { end, plan }) => { cursor.at = end; return plan.translated ? fs.readFileSync(plan.translated.resourceFile) : plan.donor ? donorTail(plan.ctx, plan.donor) : Buffer.alloc(0); } },
};
/** Classes a skin may reference that the port neither converts nor follows. The reference stays in the converted
 *  data and resolves to nothing in 13.40, which is what each of these means there: store display data (the shop
 *  shows the icon instead), quests that unlock a style (the profile owns every style), editor-only material
 *  functions, 17.40 audio routing (13.40 mixes the same sounds without those submixes), and the 17.40 item series
 *  (Gaming Legends, Marvel…): every ported outfit belongs to the SaturnFN series instead (AthenaCharacterItemDefinition rule). */
/** Effects an outfit ships without, by package, with the reason: the reference resolves to nothing in 13.40, so the
 *  part spawns no effect. The superheroes' eye trail draws a translucent material on Niagara mesh particles; only the
 *  skinned-mesh shaders of a material are translated (lib/shader-port.js), and a particle drawn without its own
 *  vertex factory's shaders would stop the client. */
const LEFT_OUT = new Map(['/Game/Characters/Player/Female/Medium/Heads/F_MED_Elastic_Head_01/FX/NS_Elastic_Eyetrail',
  '/Game/Effects/Fort_Effects/Materials/EyeTrails/MI_Eyetrail_Base_Elastic', '/Game/Effects/Fort_Effects/Materials/EyeTrails/MI_Eyetrail_Base_Elastic_V2',
  '/Game/Effects/Fort_Effects/Materials/EyeTrails/M_Eyetrail_Base_Elastic'].map(p => [p.toLowerCase(), 'eye trail: Niagara particle shaders are not translated']).concat([
  // Reached only through properties 13.40 does not have (NOT_IN_13): FoleyLibraries, IdleEffectNiagara, and the part
  // modifiers that drive those idle effects (they call natives added after 13.40).
  ['/Game/Sounds/Fort_Foley_Sounds/FoleyLibraries/Typhoon/FoleyLib_Typhoon', 'per-outfit footsteps (FoleyLibraries) are not in 13.40'],
  ['/Game/Characters/Player/Male/Medium/Bodies/M_MED_Typhoon/FX/NS_M_Typhoon_Eyes', 'idle part effect (IdleEffectNiagara) is not in 13.40'],
  ['/Game/Athena/Cosmetics/Blueprints/B_Athena_PartModifier_Generic', 'idle effect part modifier: calls DelayUntilNextTick, added after 13.40'],
  ['/Game/Athena/Cosmetics/Blueprints/Part_Modifiers/B_Athena_PartModifier_Elastic', 'superhero idle effect part modifier, added after 13.40'],
  ['/Game/Athena/Cosmetics/Blueprints/Part_Modifiers/B_Athena_PartModifier_Elastic_Eyetrail', 'superhero eye trail part modifier: calls GetIdleVFXComponent, added after 13.40'],
].map(([p, reason]) => [p.toLowerCase(), reason])));
const IGNORED = new Set(['FortMtxOfferData', 'FortQuestItemDefinition', 'FortChallengeBundleItemDefinition', 'FortGiftBoxItemDefinition',
  'MaterialFunction', 'SoundSubmix', 'AudioBus', 'SubmixEffectDynamicsProcessorPreset', 'SubmixEffectReverbPreset', 'FortItemSeriesDefinition']);
/** 17.40 properties 13.40 does not have, dropped although set, because they do not change the outfit in 13.40:
 *  each is listed with the reason, and with `harmless(value)` when only some values are safe to drop. Any other
 *  dropped value stops the skin. */
const NOT_IN_13 = {
  // Season 14+ outfit features 13.40 lacks: the outfit ships in its base form (user's choice, 2026-11-13). Each part
  // or channel they drive keeps working without them.
  'AthenaCharacterItemDefinition.FoleyLibraries': { reason: 'per-outfit footstep sounds (SoundLibrary plugin, added after 13.40): default footsteps' },
  'AthenaCharacterItemDefinition.VariantChannelsToNeverSendToMCP': { reason: 'channels kept off the profile, added after 13.40: every channel is saved' },
  'CustomCharacterPart.IdleEffectNiagara': { reason: "a part's idle effect (glowing eyes…), added after 13.40: not shown" },
  'CustomCharacterPart.IdleFXSocketName': { reason: 'socket of the idle effect, which is not shown' },
  'CustomCharacterPart.bAutoActivate': { reason: 'activation of the idle effect, which is not shown' },
  'RichColorVariant.ColorSwatchForChoices': { reason: 'colour picker swatches of the season 14 superheroes, added after 13.40: the channel keeps its default colour' },
  'FortCosmeticRichColorVariant.AntiConflictChannel': { reason: 'colour conflict rule between superhero channels, added after 13.40' },
  'ItemTextureVariantDef.FilterOutItemsWithTags': { reason: 'sticker picker filter, added after 13.40' },
  'ColorSwatchPair.ColorDisplayName': { reason: 'name of a swatch colour in the picker, added after 13.40' },
  'CustomSkinColorSwatch.SpecificIconography': { reason: 'swatch picker icons, added after 13.40' },
  'CurveLinearColorAtlas.TextureHeight': { reason: 'atlas height for the editor to rebuild it (UE 4.26.1): a cooked atlas is never rebuilt, its texture data carries its size' },
  'MaterialCachedExpressionData.MaterialAttributesPropertyConnectedBitmask': { reason: 'editor-side record of connected material inputs (UE 4.26.1): the cooked shaders do not read it' },
  // UE 4.26 resets a rigid body simulation that went unevaluated for this long; 4.25 keeps simulating from where it
  // was, which only differs after the part was hidden or culled for a while.
  'AnimNode_RigidBody.EvaluationResetTime': { reason: 'simulation reset after a pause in evaluation, added in UE 4.26' },
  // UE 4.26 can scale an AnimDynamics chain's rotation by a curve; while it is disabled the node simulates as in 4.25
  // (its constructor fills the curve, so the struct is never empty).
  'AnimNode_AnimDynamics.RetargetingSettings': { reason: 'rotation retargeting of the dynamics chain, added in UE 4.26',
    harmless: value => fieldOf(value, 'bEnabled') !== true },
};
/** 17.40 gameplay tags 13.40 never registered, dropped wherever they appear because no 13.40 code can read them:
 *  each is listed with the reason. Any other unknown tag stops the skin. */
const TAGS_NOT_IN_13 = {
  'Cosmetics.FrontEndPose.IsRebirth': 'lobby pose family added after 13.40 (13.40 has a single front-end pose set)',
  'Cosmetics.Character.RestrictCape': 'locker rule hiding capes with some styles, added after 13.40 (13.40 has no cape restriction)',
  'Cosmetics.FrontEndPose.DontHandsOnHips': 'lobby pose variant added after 13.40 (13.40 has a single front-end pose set)',
  'Cosmetics.Variant.Property.Color': 'variant property label of the season 14 colour channels, which 13.40 does not filter on',
};
/** A field of a decoded struct value (lib/unversioned.js), or undefined. */
const fieldOf = (value, name) => value?.properties?.find(p => p.name === name)?.value;
const SOFT_PATH = new RegExp(`^\\/(?:${Object.keys(CONTENT_ROOTS).map(root => root.slice(1, -1)).join('|')})\\/[^.:]+[.:]`);
/** The 17.40 string tables outfit texts come from: the cosmetics chunk, the encrypted cosmetics chunks (newer
 *  outfits), then the main table. */
const SKIN_LOCALIZATION = ['Fortnite_locchunk10', ...Array.from({ length: 8 }, (_, i) => `Fortnite_locchunk${1000 + i}`), 'Fortnite'];

/** Whether an animation asset on `skeletonPath` ever reads its source reference pose: only bones that retarget
 *  their translation by scaling, offsetting or reorienting it (AnimationScaled, AnimationRelative, OrientAndScale)
 *  do. Read on the 13.40 skeleton, or on the 17.40 one when the port brings it. */
function readsSourcePose(ctx, skeletonPath) {
  const modes = [];
  if (ctx.tools.hasTarget(contentFile(skeletonPath))) {
    const pkg = loadTarget(ctx, skeletonPath);
    for (const bone of readValues(pkg, pkg.exports.find(e => e.className === 'Skeleton')).BoneTree || []) modes.push(bone?.TranslationRetargetingMode);
  } else {
    const data = ctx.tools.readSource(contentFile(skeletonPath)), pkg = parsePackage(data), e = pkg.exports.find(x => x.className.endsWith('.Skeleton'));
    const tree = readStruct(new Cursor(data, pkg.names, e.dataOffset), ctx.sourceMappings(), 'Skeleton').properties.find(p => p.name === 'BoneTree');
    for (const bone of tree?.value || []) modes.push(fieldOf(bone, 'TranslationRetargetingMode'));
  }
  return modes.some(mode => /AnimationScaled|AnimationRelative|OrientAndScale/.test(String(mode ?? '')));
}

/** The bone names of a skeletal mesh's reference skeleton (17.40) or of a skeleton (13.40), lowercased. */
function sourceMeshBones(ctx, packagePath) {
  const data = ctx.tools.readSource(contentFile(packagePath)), pkg = parsePackage(data), e = pkg.exports.find(x => x.className.endsWith('.SkeletalMesh'));
  const c = new Cursor(data, pkg.names, e.dataOffset);
  readStruct(c, ctx.sourceMappings(), 'SkeletalMesh'); c.i32();                         // properties, object GUID flag
  c.take(30);                                                                               // strip flags, bounds
  for (let n = c.i32(); n--;) { c.i32(); c.name(); if (c.u32()) c.name(); c.take(24); }   // material slots
  return Array.from({ length: c.i32() }, () => { const name = c.name(); c.take(4); return name.toLowerCase(); });
}
function targetSkeletonBones(ctx, skeletonPath) {
  const pkg = loadTarget(ctx, skeletonPath), e = pkg.exports.find(x => x.className === 'Skeleton'), c = new Cursor(pkg.body, pkg.names, e.propsEnd + 4);
  return new Set(Array.from({ length: c.i32() }, () => { const name = c.name(); c.take(4); return name.toLowerCase(); }));
}

/** A ported mesh on a native 13.40 skeleton must find each of its bones there: the 13.40 version of a shared
 *  skeleton (a face rig) may have fewer bones than 17.40's, and a missing bone would never move. */
function planSkeletalMesh(ctx, packagePath, { values, reference }) {
  const skeleton = reference(values.Skeleton)?.split('.')[0];
  if (!skeleton || !ctx.tools.hasTarget(contentFile(skeleton))) return {};
  const known = targetSkeletonBones(ctx, skeleton), missing = sourceMeshBones(ctx, packagePath).filter(b => !known.has(b));
  return missing.length ? { reason: `13.40's ${path.posix.basename(skeleton)} lacks ${missing.length} bones this mesh uses (${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''})` } : {};
}

/** A native 13.40 package, parsed (lib/tagged.js). */
/** Where the 17.40 version of a curve atlas 13.40 also has is ported, or null when both list the same curves. A
 *  material reads its colours by row: 17.40's AthenaCurveAtlas01 has 297 curves, 13.40's 237, and they differ from
 *  row 47, so ported materials sample the 17.40 atlas, written under /Game/SaturnFN/Port17/ (convertOne redirects
 *  their references; the native atlas stays as it is for 13.40's own materials). */
const ATLAS_HOME = '/Game/SaturnFN/Port17/';
function relocatedAtlas(ctx, packagePath) {
  ctx.relocatedAtlases ??= new Map();
  if (ctx.relocatedAtlases.has(packagePath)) return ctx.relocatedAtlases.get(packagePath);
  let moved = null;
  if (packagePath.startsWith('/Game/') && ctx.tools.hasSource(contentFile(packagePath))) {
    const source = ctx.tools.readSource(contentFile(packagePath)), pkg = parsePackage(source), e = pkg.exports[0];
    if (shortClass(e.className) === 'CurveLinearColorAtlas') {
      const imports = resolveImports(pkg).imports, leaf = p => String(p).split('.').pop();
      const curves17 = (plain(readStruct(new Cursor(source, pkg.names, e.dataOffset), ctx.sourceMappings(), 'CurveLinearColorAtlas')).GradientCurves || [])
        .map(index => leaf(imports[-index - 1]?.path));
      const target = loadTarget(ctx, packagePath), curves13 = (readValues(target, target.exports[0]).GradientCurves || []).map(leaf);
      if (curves17.join() !== curves13.join()) moved = ATLAS_HOME + packagePath.slice('/Game/'.length);
    }
  }
  ctx.relocatedAtlases.set(packagePath, moved);
  return moved;
}
const loadTarget = (ctx, packagePath) =>loadTagged(ctx.tools.readTarget(contentFile(packagePath)), ctx.tools.readTarget(contentFile(packagePath, '.uexp')));

const contentFile = (packagePath, extension = '.uasset') => {
  const root = Object.keys(CONTENT_ROOTS).find(prefix => packagePath.startsWith(prefix));
  return root ? CONTENT_ROOTS[root] + packagePath.slice(root.length) + extension : null;
};
const shortClass = className => className.split('.').pop();
const softPath = value => value?.assetPathName && value.assetPathName !== 'None' ? value.assetPathName : null;

/** The packages a 17.40 package references: its resolved imports and the soft object paths in its name map. */
function packageReferences(pkg, self) {
  const resolved = resolveImports(pkg, { classes: false });
  const hard = resolved.imports.filter(i => i && !i.script && !i.stripped).map(i => i.packagePath);
  const soft = pkg.names.filter(n => SOFT_PATH.test(n)).map(n => n.split(/[.:]/)[0]).flatMap(numberedPackages);
  const seen = new Set([self.toLowerCase()]), references = [];
  for (const p of [...hard, ...soft]) if (!seen.has(p.toLowerCase())) { seen.add(p.toLowerCase()); references.push(p); }
  return { references, unresolved: resolved.unresolved };
}

/** Follows every outfit's references through the source build. Returns, per outfit, its own packages to convert
 *  and what stops it. */
function planSkins(ctx, ids) {
  const nodes = new Map();
  function node(packagePath) {
    const key = packagePath.toLowerCase();
    if (nodes.has(key)) return nodes.get(key);
    const file = contentFile(packagePath), entry = { path: packagePath, references: [] };
    nodes.set(key, entry);
    if (LEFT_OUT.has(key)) Object.assign(entry, { status: 'ignored', leftOut: LEFT_OUT.get(key) });
    else if (!file) Object.assign(entry, { status: 'blocked', reason: 'outside the content roots' });
    else if (ctx.portedPackages?.has(key)) entry.status = 'native';
    else if (ctx.tools.hasTarget(file)) {
      // A curve atlas 13.40 has with other curves: the 17.40 one is ported beside it (relocatedAtlas).
      const relocateTo = relocatedAtlas(ctx, packagePath);
      if (!relocateTo) entry.status = 'native';
      else Object.assign(entry, { status: 'convert', className: 'CurveLinearColorAtlas', plan: { relocateTo },
        references: packageReferences(parsePackage(ctx.tools.readSource(file)), packagePath).references });
    }
    else if (!ctx.tools.hasSource(file)) Object.assign(entry, { status: 'blocked', reason: 'absent from the 17.40 build' });
    else {
      const pkg = parsePackage(ctx.tools.readSource(file)), asset = path.posix.basename(packagePath);
      const main = pkg.exports.find(e => e.name === asset || e.name === asset + '_C') || pkg.exports[0];
      entry.className = shortClass(main.className);
      // An emote an outfit has built in is ported by the emote recipe (descriptor `emotes`); otherwise the outfit
      // ships without it (the AthenaCharacterItemDefinition rule drops it from BuiltInEmotes).
      if (IGNORED.has(entry.className) || entry.className === 'AthenaDanceItemDefinition') entry.status = 'ignored';
      else if (!CONVERTERS[entry.className]) Object.assign(entry, { status: 'blocked', reason: `${entry.className} has no 13.40 converter yet` });
      else {
        const { references, unresolved } = packageReferences(pkg, packagePath);
        entry.references = references;
        let check;
        try {
          check = unresolved.length ? { reason: 'unresolved imports ' + unresolved.join(', ') }
            // A plan marked readsPackage decodes the package itself (a blueprint's default object needs its class schema).
            : CONVERTERS[entry.className].plan?.(ctx, packagePath, CONVERTERS[entry.className].readsPackage ? null : readExports(ctx, packagePath, ctx.sourceMappings())[0]) || {};
        } catch (error) { check = { reason: error.message }; }
        if (check.references) entry.references = check.references;
        Object.assign(entry, check.reason ? { status: 'blocked', reason: check.reason } : { status: 'convert', plan: check });
      }
    }
    return entry;
  }
  const skins = ids.map(id => {
    const root = CHARACTERS + id, closure = [], seen = new Set();
    const visit = packagePath => {
      const entry = node(packagePath);
      if (seen.has(entry.path.toLowerCase())) return;
      seen.add(entry.path.toLowerCase()); closure.push(entry);
      for (const reference of entry.references) visit(reference);
    };
    visit(root);
    const definition = nodes.get(root.toLowerCase());
    const blockers = closure.filter(e => e.status === 'blocked').map(e => ({ package: e.path, reason: e.reason }));
    if (definition.status === 'native') blockers.unshift({ package: root, reason: '13.40 already has this outfit' });
    else if (definition.className && definition.className !== 'AthenaCharacterItemDefinition') blockers.unshift({ package: root, reason: `a ${definition.className}, not an outfit` });
    return { id, path: root, packages: closure.filter(e => e.status === 'convert').map(e => e.path), blockers };
  });
  return { skins, nodes };
}

/** Plain values of a decoded unversioned struct ({ Name: value }), for reading definitions. */
function plain(value) {
  if (Array.isArray(value)) return value.map(plain);
  if (!value || typeof value !== 'object') return value;
  if (value.properties) return Object.fromEntries(value.properties.map(p => [p.name + (p.index ? `[${p.index}]` : ''), plain(p.value)]));
  if ('native' in value) return plain(value.native);
  if ('raw' in value) return value.name;
  return value;
}

/** The 17.40 exports of a package as plain values, with a resolver of their object references to paths. */
function readExports(ctx, packagePath, mappings) {
  const buffer = ctx.tools.readSource(contentFile(packagePath)), pkg = parsePackage(buffer), imports = resolveImports(pkg, { classes: false }).imports;
  const reference = index => index < 0 ? imports[-index - 1]?.path ?? null : index > 0 ? packagePath + '.' + pkg.exports[index - 1].name : null;
  return pkg.exports.map(e => ({ name: e.name, className: shortClass(e.className), values: plain(readStruct(new Cursor(buffer, pkg.names, e.dataOffset), mappings, shortClass(e.className))), reference }));
}

/** AssetBundleData of the new primary assets, by the rules 13.40's own registry follows (checked on its 819 outfits):
 *  an outfit preloads its styles' preview images and swapped textures for menus, its specializations for the avatar
 *  and the item details (with the hero's idle montage); a hero its specializations and montage; a specialization its
 *  character parts. */
function variantBundles(variants) {
  const menu = [], equipped = [];
  const walk = (value, inTextures) => {
    if (Array.isArray(value)) return value.forEach(v => walk(v, inTextures));
    if (!value || typeof value !== 'object') return;
    for (const [key, v] of Object.entries(value)) {
      if (key === 'PreviewImage' && softPath(v)) menu.push(softPath(v));
      else if (inTextures && key === 'Value' && softPath(v)) { menu.push(softPath(v)); equipped.push(softPath(v)); }
      else walk(v, inTextures || key === 'TextureParams');
    }
  };
  for (const variant of variants) walk(variant, false);
  return { Menu: [...new Set(menu)], Equipped: [...new Set(equipped)] };
}
function heroBundles(hero) {
  const specializations = (hero.Specializations || []).map(softPath).filter(Boolean), montage = [softPath(hero.FrontendAnimMontageIdleOverride)].filter(Boolean);
  return { specializations, montage, bundles: { ItemDetails: [...specializations, ...montage], AvatarDisplay: [...specializations, ...montage], Menu: montage } };
}
const withoutEmpty = bundles => Object.fromEntries(Object.entries(bundles).filter(([, assets]) => assets.length));

/** Variant tags the 13.40 client registers in code (its binary's native tag names), which no ini or asset lists. */
const NATIVE_TAGS_13 = ['Cosmetics.Variant.Channel.Mesh', 'Cosmetics.Variant.Channel.Numeric', 'Cosmetics.Variant.Channel.ProfileBanner',
  'Cosmetics.Variant.Channel.ProfileLoadout', 'Cosmetics.Variant.Channel.RichColor', 'Cosmetics.Variant.Property.ItemTexture',
  'Cosmetics.Variant.Property.Numeric', 'Cosmetics.Variant.Property.ProfileBanner', 'Cosmetics.Variant.Property.ProfileLoadout',
  'Cosmetics.Variant.Property.RichColor'];

/** Gameplay tags 13.40 knows: its tag ini files and tag tables, the tags its own cosmetics use and its native ones. */
function knownGameplayTags(ctx) {
  if (ctx.knownGameplayTags) return ctx.knownGameplayTags;
  const tags = new Set(NATIVE_TAGS_13), isTag = n => /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/.test(n);
  for (const [file, item] of ctx.tools.targetCatalog()) {
    if (/Config\/(?:Default)?GameplayTags\.ini$|Config\/Tags\/[^/]+\.ini$/i.test(file)) for (const m of item.pak.extract(item.file).toString('utf8').matchAll(/Tag="([^"]+)"/g)) tags.add(m[1]);
    else if (/Content\/(?:Balance\/GameplayTags\/|Athena\/Items\/Cosmetics\/(?:Characters|Dances)\/(?:CID|EID)_)[^/]+\.uasset$/i.test(file)) for (const n of parseLegacy(item.pak.extract(item.file)).names) if (isTag(n)) tags.add(n);
  }
  return (ctx.knownGameplayTags = tags);
}

/** Converts one planned package at its own path; returns its conversion report. */
function convertOne(ctx, packagePath, { mappings, schema13, series, knownTags, isAvailable, plan = {} }) {
  const source = ctx.tools.readSource(contentFile(packagePath)), sourceBulk = {};
  for (const extension of ['ubulk', 'uptnl']) if (ctx.tools.hasSource(contentFile(packagePath, '.' + extension))) sourceBulk[extension] = ctx.tools.readSource(contentFile(packagePath, '.' + extension));
  const tails = Object.fromEntries(Object.entries(CONVERTERS).filter(([, c]) => c.tail).map(([name, c]) => [name, (cursor, options) => c.tail(cursor, { ...options, plan: { ...plan, ctx } })]));
  const droppedTags = new Set(), approximations = [], droppedBuiltInEmotes = [], droppedVariants = [];
  const rules = {
    // Every ported outfit belongs to the SaturnFN series; descriptive tags 13.40 does not know (season, set,
    // source filters) are left out, as for emotes.
    AthenaCharacterItemDefinition: (properties, writer, context) => [
      ...properties.filter(p => p.name !== 'Series').map(p => p.name === 'BuiltInEmotes'
        // A built-in emote this build does not port (planSkins leaves it out) is not offered with the outfit.
        ? { ...p, value: p.value.filter(index => { if (!context.isMissingImport(index)) return true; droppedBuiltInEmotes.push(context.resolved.imports[-index - 1]?.packagePath); return false; }) }
        // The season 14 superheroes carry a hidden "Never Display!" sticker channel that takes its texture from an
        // emoticon item (FortCosmeticItemTexture, no default item); the stickers players pick are a material channel.
        // 13.40 cannot give that channel a valid profile value ("ItemTexture." with no item reads as no tag), and
        // its locker then refuses to save the outfit: the channel is left out.
        : p.name === 'ItemVariants' ? { ...p, value: p.value.filter(index => {
          const variant = index > 0 ? pkg.exports[index - 1] : null;
          if (!variant || shortClass(variant.className) !== 'FortCosmeticItemTexture') return true;
          droppedVariants.push(variant.name); return false; }) }
        : p.name !== 'GameplayTags' ? p : { ...p, value: { ...p.value, native: p.value.native.filter(tag => {
        if (knownTags.has(tag)) return true; droppedTags.add(tag); return false;
      }) } }),
      { name: 'Series', field: { type: 'ObjectProperty' }, value: { target: context.importObject(objectPath(series.path), '/Script/FortniteGame.FortItemSeriesDefinition') }, index: 0 },
    ],
    // 4.26 caches a mesh's reference pose for retargeting a pose asset; 13.40 retargets from the skeleton's. Only
    // a skeleton with bones that retarget from the source pose tells them apart.
    PoseAsset: (properties, writer, context) => {
      const skeleton = properties.find(p => p.name === 'Skeleton')?.value, imported = skeleton < 0 ? context.resolved.imports[-skeleton - 1] : null;
      return imported?.packagePath && !readsSourcePose(ctx, imported.packagePath) ? properties.filter(p => p.name !== 'RetargetSourceAssetReferencePose') : properties;
    },
    // 4.27 drags a simulated body per axis (ExternalLinearDragV); 13.40 has one drag for all axes. Equal axes are
    // exact; for an anisotropic drag their mean is the nearest single value, and the outfit's report says so.
    SimSpaceSettings: properties => {
      const drag = properties.find(p => p.name === 'ExternalLinearDragV');
      if (!drag) return properties;
      const v = drag.value?.native ?? drag.value, axes = [v?.x ?? v?.X ?? 0, v?.y ?? v?.Y ?? 0, v?.z ?? v?.Z ?? 0];
      const mean = (axes[0] + axes[1] + axes[2]) / 3;
      if (Math.max(...axes) - Math.min(...axes) > 1e-6) approximations.push(`ExternalLinearDragV (${axes.join(', ')}) → ExternalLinearDrag ${mean}`);
      return [...properties.filter(p => p.name !== 'ExternalLinearDragV' && p.name !== 'ExternalLinearDrag'), { name: 'ExternalLinearDrag', field: { type: 'FloatProperty' }, value: mean, index: 0 }];
    },
    // A cooked master renders from its shader maps: the expression graph inputs go, enums become 13.40 bytes.
    // A single tag 13.40 does not know, among those left out of containers (TAGS_NOT_IN_13), is written empty: 13.40
    // would read it as no tag anyway.
    GameplayTag: properties => properties.map(p => p.name === 'TagName' && TAGS_NOT_IN_13[p.value] && !knownTags.has(p.value) ? (droppedTags.add(p.value), { ...p, value: 'None' }) : p),
    Material: MATERIAL_RULES.Material, MaterialCachedParameters: MATERIAL_RULES.MaterialCachedParameters,
    // Niagara: VM bytecode renamed and its constants moved, renderers in their 13.40 form (NIAGARA.md).
    NiagaraVMExecutableData: MATERIAL_RULES.NiagaraVMExecutableData, NiagaraRibbonRendererProperties: MATERIAL_RULES.NiagaraRibbonRendererProperties,
    NiagaraMeshRendererProperties: MATERIAL_RULES.NiagaraMeshRendererProperties,
    NiagaraScript: (properties, writer, context) => remapScriptConstants(dropMissingCollections(context.isMissingImport)(properties)),
    // Translated shaders sample by index into the master's texture list: it keeps its order, a missing texture as null.
    // The material functions it was built from (FunctionInfos) are editor-only and never ported (IGNORED).
    MaterialCachedExpressionData: (properties, writer, context) => properties.filter(p => p.name !== 'FunctionInfos').map(p => p.name !== 'ReferencedTextures' ? p : { ...p, value: p.value.map(index => {
      const imported = context.resolved.imports[-index - 1]; return index < 0 && imported?.packagePath && isAvailable(imported.packagePath) ? index : 0; }) }),
    // The textures the shaders sample by index: the donor's list with its Mac shaders, otherwise those the instance
    // keeps (its parent's shaders sample their own list).
    // An instance that renders with its parent's shaders has no static permutation of its own: the switches and
    // base property overrides it sets compile to the parent's shaders (equivalentShaders), and 13.40 would try to
    // compile a permutation for them.
    MaterialInstanceConstant: (properties, writer, context) => properties.filter(p => !plan.useParent || !STATIC_PERMUTATION.has(p.name)).map(p => {
      if (p.name !== 'CachedReferencedTextures') return p;
      const available = index => { const imported = context.resolved.imports[-index - 1]; return index < 0 && imported?.packagePath && isAvailable(imported.packagePath); };
      // Translated shaders sample by index into this very list: it keeps its order, a missing texture as null.
      const kept = plan.translated ? p.value.map(index => available(index) ? index : 0)
        : plan.donor ? donorReferencedTextures(ctx, plan.donor).map(t => ({ target: t ? context.importObject(t.objectPath, t.classPath) : 0 }))
        : p.value.filter(available);
      return { ...p, value: kept };
    }),
  };
  const pkg = parsePackage(source), resolved = resolveImports(pkg);
  // A blueprint package defines classes or structs, and may use user structs of other packages: their default
  // objects and instances are read and checked with their own schemas.
  const load = p => { const data = ctx.tools.readSource(contentFile(p)), loaded = parsePackage(data); return { pkg: loaded, source: data, resolved: resolveImports(loaded) }; };
  const own = classSchemas(pkg, source, mappings, resolved), used = dependencySchemas(own, mappings, load), classes = [...own, ...used];
  // Those 13.40 already has keep their 13.40 fields.
  const native = [...new Set(used.map(c => c.packagePath).filter(p => ctx.tools.hasTarget(contentFile(p))))]
    .flatMap(p => targetClassSchemas(loadTarget(ctx, p)));
  const schemas = classes.length ? registerSchemas(classes, mappings, schema13, native) : { mappings, schema13 };
  // Control Rig nodes become root nodes passing their pose through (lib/anim-passthrough.js): read as 17.40 wrote
  // them, written and declared as 13.40's AnimNode_Root; their exposed inputs fed only the rig.
  // Variables typed with classes 13.40 lacks that only ever hold None there (lib/native-shims.js) are plain objects.
  const passthrough = plan.passthrough || [], substitutes = { ...TYPE_SUBSTITUTES }, fieldSizes = {};
  // References to a curve atlas ported beside the native one go to the ported one (relocatedAtlas).
  for (const [from, to] of ctx.relocatedAtlases || []) if (to) substitutes[from + '.' + path.posix.basename(from)] = to + '.' + path.posix.basename(to);
  for (const node of passthrough) {
    const target = schemas.schema13[node.className].properties[node.field], size = schemas.schema13[PASSTHROUGH.struct].size;
    schemas.schema13[node.className].properties[node.field] = { ...target, size, field: { type: 'StructProperty', struct: PASSTHROUGH.struct } };
    substitutes['/Script/ControlRig.' + node.struct] = PASSTHROUGH.path;
    fieldSizes[node.field] = size;
  }
  for (const className of new Set(passthrough.map(n => n.className))) {
    const fields = new Set(passthrough.filter(n => n.className === className).map(n => n.field));
    rules[className] = properties => properties.map(p => fields.has(p.name) ? passthroughProperty(p) : p);
  }
  if (passthrough.length) plan = { ...plan, fieldSizes };
  const replacedNodes = new Set(passthrough.map(n => n.field));
  rules.AnimBlueprintGeneratedClass = (properties, writer, context) => exposedInputs(properties, context, schemas.schema13, mappings.enums, replacedNodes);
  const structOf = e => e.className.startsWith('export:') ? pkg.exports[Number(e.className.slice('export:'.length))].name : shortClass(e.className);
  const memberKind = entry => schema13.__kinds?.[entry.outerPath] === 'Class' && !entry.name.startsWith('Default__') ? 'Function' : null;
  const template = ctx.tools.readTarget(contentFile(TEMPLATES.summary));
  const result = convertPackage({ source, sourceBulk, template, mappings: schemas.mappings, schema13: schemas.schema13, tails, rules, structOf, memberKind, targetHasPackage: isAvailable,
    // A ported curve atlas's pixels are baked: its curve list only serves the editor, so a curve the source build
    // cannot read stays out of it (relocatedAtlas).
    substitutes, dropClasses: { BodySetup: true }, tolerateUnresolved: !!plan.relocateTo, droppedTags: new Set(Object.keys(TAGS_NOT_IN_13).filter(tag => !knownTags.has(tag))) });
  // The rigs are not ported: nothing converted may still name them.
  for (const rig of plan.rigs || []) if (result.uasset.includes(Buffer.from(rig))) throw Error(`still refers to the Control Rig ${rig}, which is not ported`);
  for (const tag of result.report.droppedGameplayTags) droppedTags.add(tag);
  // Packages holding localized texts carry PKG_RequiresLocalizationGather, as 13.40 cooks them.
  if (result.report.texts.length) { const header = parseLegacy(result.uasset); result.uasset.writeUInt32LE((header.summary.flags | 0x40000) >>> 0, header.summary.flagsAt); }
  const base = path.join(ctx.outputDir, contentFile(plan.relocateTo || packagePath).replace(/\.uasset$/, ''));
  write(base + '.uasset', result.uasset); write(base + '.uexp', result.uexp);
  if (result.ubulk.length) write(base + '.ubulk', result.ubulk);
  const unknownTags = result.report.gameplayTags.filter(tag => !knownTags.has(tag) && !droppedTags.has(tag));
  return { path: packagePath, bytes: result.uasset.length + result.uexp.length + result.ubulk.length, ...result.report, droppedTags: [...droppedTags], unknownTags,
    ...(approximations.length && { approximations }), ...(droppedBuiltInEmotes.length && { droppedBuiltInEmotes }), ...(droppedVariants.length && { droppedVariants }),...(passthrough.length && { controlRigPassthrough: passthrough.map(n => n.field), droppedRigs: plan.rigs }) };
}

/** Animation classes: converted together through the emote recipe's animation pipeline (convertAnimations), not
 *  by convertPackage — their ACL tracks are decoded and re-encoded for 13.40. */
const ANIMATION_CLASSES = new Set(['AnimMontage', 'AnimSequence']);
/** Native 13.40 animations the converted ones are written on: "Storm Tracker"'s front-end idle (a montage over one
 *  sequence, without notifies) first, then the emote montages; the emote recipe's sequences and skeleton. */
const ANIMATION_TEMPLATES = Object.freeze({
  montage: ['Animation/Game/MainPlayer/Menu/BR/CustomSkins/StormTracker/StormTracker_Male_Idle_M', ...EMOTE_TEMPLATES.montage],
  sequence: EMOTE_TEMPLATES.sequence, additiveSequence: EMOTE_TEMPLATES.additiveSequence, skeleton: EMOTE_TEMPLATES.skeleton,
});

/** Native 13.40 sequences on `skeletonPath` that can serve as templates (content paths, at most `limit`), found once
 *  per skeleton in the target catalog. */
function nativeSequences(ctx, skeletonPath, limit = 6) {
  ctx.sequenceTemplates ??= new Map();
  if (!ctx.sequenceTemplates.has(skeletonPath)) {
    const name = path.posix.basename(skeletonPath), found = [];
    for (const [file, item] of ctx.tools.targetCatalog()) {
      if (found.length >= limit || !/^FortniteGame\/Content\/Animation\/.*\.uasset$/i.test(file)) continue;
      const header = parseLegacy(item.pak.extract(item.file));
      if (header.exports.length === 1 && header.exports[0].className === 'AnimSequence' && header.imports.some(i => i.className === 'Skeleton' && i.name === name))
        found.push(file.slice('FortniteGame/Content/'.length, -'.uasset'.length));
    }
    ctx.sequenceTemplates.set(skeletonPath, found);
  }
  return ctx.sequenceTemplates.get(skeletonPath);
}

/** Converts the animation packages `paths` into ctx.outputDir, by skeleton: sequences first (decoded ACL, bone remap
 *  onto the 13.40 skeleton), then montages on the first native template they fit. Player animations use the emote
 *  recipe's templates; animations on another native skeleton (faces) use a native sequence of that skeleton.
 *  Returns a package report by path, with `error` for an animation that could not be converted. */
/** Sound waves an outfit plays (foley, effects): the 17.40 Windows Vorbis re-encoded as 13.40's Opus and written as a
 *  streamed wave on the emote music's native template (music.js writeStreamedWave). Cues play them through their own
 *  sound class and attenuation (SoundCue properties), so the template's own settings do not show. */
function convertWaves(ctx, paths) {
  const results = new Map();
  if (!paths.length) return results;
  const content = p => p.replace(/^\/Game\//, ''), escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const template = EMOTE_TEMPLATES.wave, scratch = path.join(ctx.workDir, 'sounds');
  ctx.extractTarget(new RegExp('Content/' + escape(template) + '\\.(?:uasset|uexp|ubulk)$', 'i'));
  ctx.extractSource(new RegExp('Content/(?:' + paths.map(p => escape(content(p))).join('|') + ')\\.(?:uasset|ubulk)$', 'i'));
  for (const p of paths) {
    const outBase = path.join(ctx.outputDir, 'FortniteGame/Content', content(p));
    try {
      const encoded = ctx.tools.audio.encode(ctx.tools.audio.ogg17(path.join(ctx.sourceDir, content(p)) + '.uasset'), scratch, path.posix.basename(p));
      const written = writeStreamedWave({ templateBase: path.join(ctx.targetDir, template), templatePath: '/Game/' + template, packagePath: p, encoded, outBase });
      const bytes = ['.uasset', '.uexp', '.ubulk'].reduce((n, x) => n + (fs.existsSync(outBase + x) ? fs.statSync(outBase + x).size : 0), 0);
      results.set(p, { path: p, bytes, sound: written, dropped: {}, droppedSet: [], droppedValues: {}, incompatible: {}, texts: [], gameplayTags: [], droppedTags: [], unknownTags: [] });
    } catch (error) { results.set(p, { path: p, error: error.message }); }
  }
  return results;
}

function convertAnimations(ctx, paths) {
  const results = new Map();
  const fail = (p, error) => results.set(p, { path: p, error });
  const groups = new Map();
  for (const p of paths) {
    const { values, reference } = readExports(ctx, p, ctx.sourceMappings())[0], skeleton = reference(values.Skeleton)?.split('.')[0];
    if (!skeleton) fail(p, 'animation without a skeleton');
    else groups.set(skeleton, [...(groups.get(skeleton) || []), p]);
  }
  for (const [skeleton, group] of groups) {
    if (!ctx.tools.hasTarget(contentFile(skeleton))) { for (const p of group) fail(p, `animation on ${skeleton}, which 13.40 does not have: only animations on native skeletons are converted yet`); continue; }
    try { convertSkeletonAnimations(ctx, skeleton, group, results); }
    catch (error) { for (const p of group) if (!results.has(p)) fail(p, error.message); }
  }
  return results;
}

function convertSkeletonAnimations(ctx, skeletonPath, paths, results) {
  const content = p => p.replace(/^\/Game\//, ''), escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const source = p => path.join(ctx.sourceDir, content(p)), target = p => path.join(ctx.targetDir, content(p));
  const output = p => path.join(ctx.outputDir, 'FortniteGame/Content', content(p));
  const fail = (p, error) => results.set(p, { path: p, error });
  const done = p => results.set(p, { path: p, bytes: ['.uasset', '.uexp', '.ubulk'].reduce((n, x) => n + (fs.existsSync(output(p) + x) ? fs.statSync(output(p) + x).size : 0), 0),
    dropped: {}, droppedSet: [], droppedValues: {}, incompatible: {}, texts: [], gameplayTags: [], droppedTags: [], unknownTags: [] });
  const skeleton = content(skeletonPath), player = skeleton === ANIMATION_TEMPLATES.skeleton;
  const sequences = player ? [ANIMATION_TEMPLATES.sequence] : nativeSequences(ctx, skeletonPath);
  const additives = player ? [ANIMATION_TEMPLATES.additiveSequence] : [], montages = player ? ANIMATION_TEMPLATES.montage : [];
  ctx.extractTarget(new RegExp('Content/(?:' + [...montages, ...sequences, ...additives, skeleton].map(escape).join('|') + ')\\.(?:uasset|uexp|ubulk)$', 'i'));
  ctx.extractSource(new RegExp('Content/(?:' + [...paths.map(content), skeleton].map(escape).join('|') + ')\\.(?:uasset|uexp|ubulk|uptnl)$', 'i'));

  const metadata = ctx.tools.metadata.animationMetadata({ assetDirectories: [...new Set(paths.map(p => path.dirname(source(p))))],
    skeletonFile: source(skeleton) + '.uasset', outputFile: path.join(ctx.workDir, `animation-metadata-${path.posix.basename(skeleton)}.json`) });
  const animations = metadata.animations.filter(m => paths.includes(m.path)), isMontage = m => m.className.endsWith('.AnimMontage');
  for (const p of paths) if (!animations.some(m => m.path === p)) fail(p, 'the animation reader found no animation in this package');
  if (!animations.length) return;
  // The player skeleton shares its retarget pose with 13.40's and registers every emote curve; a face skeleton has
  // no retarget pose, its new animations bring curves its pose assets register, and when none of its bones retargets
  // (all in Animation mode) its reference pose is never read: animation transforms apply as they are, and bones
  // without a track keep the mesh's own pose.
  const retargets = readsSourcePose(ctx, skeletonPath);
  const bone = ctx.tools.skeletons.compareSkeletons({ targetBase: target(skeleton), sourceSkeleton: metadata.skeleton, sourceSkeletonFile: source(skeleton) + '.uasset',
    metadata: animations, outDir: path.join(ctx.workDir, 'skeleton-check', path.posix.basename(skeleton)),
    ...(player ? {} : { usedRetargetSource: null, allowNewCurves: true, allowPoseDifferences: !retargets }) });
  const decoded = path.join(ctx.workDir, 'decoded-acl');
  ctx.tools.decodeAnimations(animations, decoded);
  // 4.26 caches a mesh reference pose for retargeting; 13.40 retargets from the skeleton's (see readsSourcePose).
  const droppedProperties = retargets ? [] : ['RetargetSourceAssetReferencePose'];
  const importsOf = meta => sourceImports(meta, animations, [ctx.sourceDir]);
  for (const m of animations.filter(m => !isMontage(m))) {
    const additive = !!m.properties.AdditiveAnimType && m.properties.AdditiveAnimType !== 'AAT_None';
    const refPosePath = additive && m.properties.RefPoseSeq ? importsOf(m)[m.properties.RefPoseSeq]?.path : undefined;
    const reasons = [];
    if (additive && m.properties.RefPoseSeq && !refPosePath) { fail(m.path, 'its additive base pose is not part of the port'); continue; }
    for (const template of additive ? additives : sequences) {
      try {
        ctx.tools.animations.convertSequence(m, path.join(decoded, m.name + '.acld'), output(m.path), { boneRemap: bone.boneRemap, refPosePath, droppedProperties, templateBase: target(template) });
        done(m.path); break;
      } catch (error) { reasons.push(`${path.posix.basename(template)}: ${error.message}`); }
    }
    if (!results.has(m.path)) fail(m.path, reasons.length ? `fits no native sequence template — ${reasons.join(' / ')}` : `no native ${additive ? 'additive ' : ''}sequence template on ${path.posix.basename(skeleton)}`);
  }
  const countByClass = classes => Object.fromEntries(REUSED_IMPORTS.map(c => [c, classes.filter(k => k === c).length]));
  const templateOf = t => { const header = parseLegacy(fs.readFileSync(target(t) + '.uasset'));
    return { base: target(t), exports: header.exports.slice(1).map(e => e.name), imports: countByClass(header.imports.map(i => i.className)) }; };
  for (const m of animations.filter(isMontage)) {
    try {
      if (!montages.length) throw Error(`no native montage template on ${path.posix.basename(skeleton)}`);
      const references = Object.values(importsOf(m)).map(i => CLASS_RENAMES[i.className] ?? i.className);
      const chosen = chooseMontageTemplate(m, montages.map(templateOf), countByClass(references));
      const result = ctx.tools.montages.encodeMontage(m, chosen.base, output(m.path), { metadata: animations, catalogRoots: [ctx.sourceDir],
        classRenames: CLASS_RENAMES, reuseTemplateImports: REUSED_IMPORTS, subobjects: chosen.subobjects, appendExports: chosen.appendExports });
      if (result.leftoverTemplateImports.length) throw Error(`still imports ${result.leftoverTemplateImports.join(', ')} from its template`);
      done(m.path);
    } catch (error) { fail(m.path, error.message); }
  }
}

/** The properties of an anim blueprint class for 13.40: each exposed value handler's copies, which 17.40 runs
 *  through its PropertyAccess library, become the copy records 13.40 runs (lib/blueprint.js copyRecords). */
function exposedInputs(properties, context, schema13, enums, replacedNodes = new Set()) {
  const library = properties.find(p => p.name === 'PropertyAccessLibrary');
  let handlers = properties.find(p => p.name === 'EvaluateGraphExposedInputs');
  const rest = properties.filter(p => p !== library);
  if (!handlers?.value?.length) return rest;
  // The inputs of a node replaced by a passthrough (lib/anim-passthrough.js) fed only what it no longer runs.
  if (replacedNodes.size) {
    const kept = { ...handlers, value: handlers.value.filter(h => !replacedNodes.has(plain(h).ValueHandlerNodeProperty?.path?.[0])) };
    properties = properties.map(p => p === handlers ? kept : p); handlers = kept;
    return exposedInputs(properties, context, schema13, enums);
  }
  const imports = context.resolved.imports, exportsList = context.pkg.exports;
  const structOfIndex = index => index < 0 ? imports[-index - 1]?.name : exportsList[index - 1]?.name;
  const sizeOf = (owner, name) => {
    const size = schema13[structOfIndex(owner)]?.properties?.[name]?.size;
    if (!size) throw Error(`exposed input: 13.40 has no ${structOfIndex(owner)}.${name}`);
    return size;
  };
  // A class whose library is empty (left at its default, so not serialized) can only have handlers without copies.
  const copies = handler => plain(handler).CopyRecords?.length || 0;
  if (!library && handlers.value.some(copies)) throw Error('exposed inputs copy through a property access library the class does not serialize');
  const classIndex = exportsList.indexOf(context.export) + 1, plainLibrary = library ? plain(library.value) : {};
  const recordFields = schema13.ExposedValueCopyRecord.properties;
  const record = values => ({ struct: 'ExposedValueCopyRecord', properties: Object.entries(values).map(([name, value]) => ({ name, field: recordFields[name].field, index: 0,
    value: recordFields[name].field.type === 'EnumProperty' ? { raw: value } : value })) });
  const value = handlers.value.map(handler => {
    const sourceRecords = handler.properties.find(p => p.name === 'CopyRecords');
    // The enumerator is carried by its 17.40 index; the writer names it as 13.40 does.
    const postCopyName = name => Math.max(0, (enums.EPostCopyOperation || []).indexOf(String(name ?? 'None').split('::').pop()));
    const records = copyRecords(plainLibrary, plain(handler), { sizeOf, classIndex, postCopyName });
    return { ...handler, properties: handler.properties.map(p => p !== sourceRecords ? p : { ...p, field: schema13.ExposedValueHandler.properties.CopyRecords.field, value: records.map(record) }) };
  });
  return rest.map(p => p === handlers ? { ...p, value } : p);
}

/** What stops a converted package from expressing its 17.40 asset fully in 13.40. */
function conversionBlockers(report) {
  return [
    ...report.droppedSet.filter(key => !NOT_IN_13[key] || !(report.droppedValues?.[key] || []).every(v => NOT_IN_13[key].harmless?.(v) ?? true))
      .map(key => NOT_IN_13[key] ? `13.40 has no ${key} (${NOT_IN_13[key].reason}), used here` : `13.40 has no ${key}`),
    ...Object.entries(report.incompatible).map(([key, change]) => `${key} cannot change type (${change})`),
    ...report.unknownTags.map(tag => `13.40 does not know the gameplay tag ${tag}`),
  ];
}

/** Converts the outfits `ids` into ctx.outputDir. Returns what they add to the files the cosmetics pak shares
 *  (keyed texts, registry records), their catalog items, and the outfits left out with their reasons. */
async function convertSkins(ctx, { ids, series, schemaFile, shaders }) {
  const mappings = usmap.read(), schema13 = loadTargetSchema(schemaFile), knownTags = knownGameplayTags(ctx);
  ctx.shaderPortOptions = shaders;
  // Native functions blueprints call, with their 13.40 parameters (MacReflectProbe schema-dump): calls whose
  // parameters changed since 13.40 are rewritten, calls to functions 13.40 lacks refused (lib/blueprint.js adaptCalls).
  const functions = path.resolve(runtime.root, ctx.descriptor.target?.functions || 'Saved/Cosmetics/schema13/schema13-functions.jsonl');
  if (fs.existsSync(functions)) { ctx.nativeSignatures = loadNativeSignatures(functions); ctx.nativeCallChanges = []; }
  let donors;
  ctx.sourceMappings = () => mappings;
  ctx.materialDonors = () => (donors ??= nativeDonors(ctx, path.join(ctx.workDir, 'material-donors.json')));
  console.log('Following the outfits through the 17.40 build');
  const plan = planSkins(ctx, ids);
  ctx.saveSignatures?.();
  const report = { skins: [], skipped: [], packages: {} };
  const planned = new Set(plan.skins.filter(s => !s.blockers.length).flatMap(s => s.packages));
  const isAvailable = packagePath => planned.has(packagePath) || ctx.tools.hasTarget(contentFile(packagePath));

  console.log(`Converting ${planned.size} packages`);
  const animations = [...planned].filter(p => ANIMATION_CLASSES.has(plan.nodes.get(p.toLowerCase())?.className));
  for (const [packagePath, result] of convertAnimations(ctx, animations)) report.packages[packagePath] = result;
  const waves = [...planned].filter(p => plan.nodes.get(p.toLowerCase())?.className === 'SoundWave');
  for (const [packagePath, result] of convertWaves(ctx, waves)) report.packages[packagePath] = result;
  for (const packagePath of planned) {
    if (report.packages[packagePath]) continue;
    try { report.packages[packagePath] = convertOne(ctx, packagePath, { mappings, schema13, series, knownTags, isAvailable, plan: plan.nodes.get(packagePath.toLowerCase())?.plan }); }
    catch (error) { report.packages[packagePath] = { path: packagePath, error: error.message, ...(process.env.PORT_DEBUG ? { stack: error.stack } : {}) }; }
  }
  const blockersOf = skin => [...skin.blockers.map(b => `${b.package}: ${b.reason}`),
    ...skin.packages.flatMap(p => { const r = report.packages[p]; return !r ? [] : r.error ? [`${p}: ${r.error}`] : conversionBlockers(r).map(reason => `${p}: ${reason}`); })];
  const complete = plan.skins.filter(skin => !blockersOf(skin).length);
  for (const skin of plan.skins.filter(skin => !complete.includes(skin))) report.skipped.push({ id: skin.id, reasons: blockersOf(skin) });
  // A package only a left-out outfit needed is removed again: the pak holds complete outfits only.
  const kept = new Set(complete.flatMap(s => s.packages));
  for (const packagePath of planned) if (!kept.has(packagePath)) for (const extension of ['.uasset', '.uexp', '.ubulk']) fs.rmSync(path.join(ctx.outputDir, contentFile(packagePath, extension)), { force: true });
  // The translated shader maps of the outfits kept, for the Metal map (their programs are in the shader cache).
  const shaderMaps = [...new Map([...kept].flatMap(p => plan.nodes.get(p.toLowerCase())?.plan?.translated?.maps || []).map(m => [m.resourceHash, m])).values()];
  ctx.shaderPort?.archives.close();

  console.log(`Registering ${complete.length} outfits`);
  const additions = [], dependencies = [], keyed = [], items = [];
  for (const skin of complete) {
    const definition = readExports(ctx, skin.path, mappings), properties = definition[0].values;
    const variants = definition.slice(1).map(e => e.values);
    const heroPath = definition[0].reference(properties.HeroDefinition)?.split('.')[0];
    const hero = readExports(ctx, heroPath, mappings)[0].values, heroInfo = heroBundles(hero);
    const own = new Set(skin.packages.map(p => p.toLowerCase())), isOwn = p => own.has(p.toLowerCase());
    for (const packagePath of skin.packages) keyed.push(...report.packages[packagePath].texts);
    additions.push({ templateObjectPath: objectPath(TEMPLATES.character), newObjectPath: objectPath(skin.path), tags: {
      DisplayName: nslocText(properties.DisplayName), PrimaryAssetType: 'AthenaCharacter', ItemType: 'AthenaCharacter', bNeverPersisted: 'False',
      AssetBundleData: serializeAssetBundles(withoutEmpty({ ...variantBundles(variants), AvatarDisplay: heroInfo.specializations, ItemDetails: [...heroInfo.specializations, ...heroInfo.montage] })),
    } });
    dependencies.push({ packageName: skin.path, hard: [heroPath, series.path], soft: [] });
    if (isOwn(heroPath)) additions.push({ templateObjectPath: objectPath(TEMPLATES.hero), newObjectPath: objectPath(heroPath), tags: {
      PrimaryAssetType: 'Hero', ItemType: 'Hero', bNeverPersisted: 'True', AssetBundleData: serializeAssetBundles(withoutEmpty(heroInfo.bundles)) } });
    for (const specialization of heroInfo.specializations.map(p => p.split('.')[0]).filter(isOwn)) {
      const parts = (readExports(ctx, specialization, mappings)[0].values.CharacterParts || []).map(softPath).filter(Boolean);
      additions.push({ templateObjectPath: objectPath(TEMPLATES.specialization), newObjectPath: objectPath(specialization), tags: {
        AssetBundleData: serializeAssetBundles(withoutEmpty({ Server: parts, AvatarDisplay: parts })) } });
      for (const part of parts.map(p => p.split('.')[0]).filter(isOwn)) {
        const values = readExports(ctx, part, mappings).find(e => e.className === 'CustomCharacterPart').values;
        additions.push({ templateObjectPath: objectPath(TEMPLATES.part), newObjectPath: objectPath(part), tags: {
          SkeletalMesh: softPath(values.SkeletalMesh) || '', CharacterPartType: String(values.CharacterPartType || 'Head').split('::').pop(),
          GenderPermitted: String(values.GenderPermitted || 'Both').split('::').pop(), BodyTypesPermitted: String(values.BodyTypesPermitted || 'All').split('::').pop() } });
      }
    }
    // The styles the lobby offers are read from the converted 13.40 definition, exactly as for native outfits.
    const converted = path.join(ctx.outputDir, contentFile(skin.path).replace(/\.uasset$/, ''));
    const info = cosmeticInfo(fs.readFileSync(converted + '.uasset'), fs.readFileSync(converted + '.uexp'));
    items.push({ skin, properties, hero, variants: info.variants });
    report.skins.push({ id: skin.id, packages: skin.packages.length, bytes: skin.packages.reduce((n, p) => n + report.packages[p].bytes, 0), variants: info.variants });
  }

  const catalogItems = localize => items.map(({ skin, properties: p, hero, variants }) => {
    const icon = softPath(hero.SmallPreviewImage), largeIcon = softPath(hero.LargePreviewImage);
    return { templateId: 'AthenaCharacter:' + skin.id, path: objectPath(skin.path), name: localize(p.DisplayName), description: localize(p.Description),
      // An unversioned 17.40 package leaves out a rarity equal to the item definition's default, Uncommon.
      rarity: String(p.Rarity || 'EFortRarity::Uncommon').split('::').pop(), series: { id: series.id, path: objectPath(series.path), name: { en: series.name.en, fr: series.name.fr } },
      ...(icon && { icon, icons: { small: icon, ...(largeIcon && { large: largeIcon }) } }), variants,
      source: { build: `Fortnite ${ctx.descriptor.source.version} CL-${ctx.descriptor.source.changelist}`, package: skin.path } };
  });
  // Styles of one outfit family share heroes, specializations and parts: each asset is registered once.
  const once = (list, key) => [...new Map(list.map(entry => [key(entry), entry])).values()];
  report.nativeCallChanges = ctx.nativeCallChanges || [];
  return { keyed, registry: { additions: once(additions, a => a.newObjectPath), dependencies: once(dependencies, d => d.packageName) }, items: catalogItems, report,
    shaderMaps, shaderCache: ctx.shaderPort?.cacheDir };
}

async function build(ctx) {
  const d = ctx.descriptor, { openCollection } = require('./emote'), { sourceTexts, writeTexts, writeRegistry } = require('./lib/collection'), { buildSeries } = require('./series');
  if (!Array.isArray(d.skins) || !d.skins.length || d.skins.some(s => !/^CID_[A-Za-z0-9_]+$/.test(s?.id || ''))) throw Error('The descriptor needs skins: [{ "id": "CID_…" }]');
  const collection = openCollection(ctx), { base, series, seriesShipped } = collection;
  const schemaFile = path.resolve(runtime.root, d.target?.schema || 'Saved/Cosmetics/schema13/schema13-full.jsonl');
  const skins = await convertSkins(ctx, { ids: d.skins.map(s => s.id), series, schemaFile });
  const report = { base: collection.report, ...skins.report, stages: {} };
  write(path.join(ctx.workDir, 'conversion-report.json'), JSON.stringify(report, null, 2) + '\n');
  if (!skins.report.skins.length) throw Error('No outfit can be ported whole:\n' + skins.report.skipped.map(s => `${s.id}:\n  ${s.reasons.join('\n  ')}`).join('\n'));
  const target = p => path.join(ctx.targetDir, p.replace(/^\/Game\//, '')), output = p => path.join(ctx.outputDir, 'FortniteGame/Content', p.replace(/^\/Game\//, ''));
  if (!seriesShipped) report.stages.series = buildSeries(series, { target, output });
  const { untranslated, localize } = writeTexts(ctx, base, { keyed: skins.keyed, texts: sourceTexts(ctx, d.source?.localization || SKIN_LOCALIZATION), series: seriesShipped ? null : series });
  report.stages.untranslated = untranslated;
  report.stages.registry = writeRegistry(ctx, base, skins.registry);
  const cosmeticManifest = { schemaVersion: 1, cosmetics: skins.items(localize) };
  write(path.join(ctx.workDir, 'cosmetic-manifest.json'), JSON.stringify(cosmeticManifest, null, 2) + '\n');
  write(path.join(ctx.workDir, 'conversion-report.json'), JSON.stringify(report, null, 2) + '\n');
  return { cosmeticManifest, report, shippedFiles: new Set(base?.files.keys()) };
}

module.exports = { build, convertSkins, planSkins, packageReferences, variantBundles, heroBundles, CONVERTERS, IGNORED, NOT_IN_13, TAGS_NOT_IN_13, TEMPLATES, SKIN_LOCALIZATION };
