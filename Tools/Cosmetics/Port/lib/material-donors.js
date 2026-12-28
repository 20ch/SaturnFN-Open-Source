'use strict';
// Shaders for 17.40 material instances. An instance with a static permutation carries its own compiled shader maps:
// the 17.40 ones are Direct3D. 13.40 can render it only if one of its own instances has the same permutation — the
// same parent, the same overridden static switches and component masks, the same base property overrides — because
// that instance's inline shader maps are what the Mac cooker compiled for exactly that permutation. Its native data
// is self-contained (the material resources carry their own name table), so the port reuses it byte for byte.
const fs = require('node:fs'), path = require('node:path');
const { load } = require('./tagged'), { readValues } = require('./tagged-values');

const strip = value => String(value ?? '').split('::').pop();
const lower = p => String(p || '').split('.')[0].toLowerCase();

/** The permutation of an instance in a form both builds share ({ parent, switches, masks, overrides } of plain
 *  values): only overridden parameters count, and a base property counts only when its override flag is set. */
function permutationKey({ parent, switches = [], masks = [], overrides = {} }) {
  const overridden = Object.keys(overrides).filter(k => k.startsWith('bOverride_') && overrides[k]).map(k => k.slice('bOverride_'.length)).sort();
  return JSON.stringify([lower(parent),
    switches.filter(s => s.override).map(s => `${s.name}=${!!s.value}`).sort(),
    masks.filter(m => m.override).map(m => `${m.name}=${+!!m.r}${+!!m.g}${+!!m.b}${+!!m.a}`).sort(),
    overridden.map(field => `${field}=${strip(overrides[field])}`)]);
}

/** The permutation of instance values (StaticParameters, BasePropertyOverrides) read from either build, with the
 *  parent given as a path. */
function permutationOf(values, parentPath) {
  const sp = values.StaticParameters || {};
  return { parent: parentPath, overrides: values.BasePropertyOverrides || {},
    switches: (sp.StaticSwitchParameters || []).map(s => ({ name: s.ParameterInfo?.Name, value: s.Value, override: s.bOverride })),
    masks: (sp.StaticComponentMaskParameters || []).map(m => ({ name: m.ParameterInfo?.Name, r: m.R, g: m.G, b: m.B, a: m.A, override: m.bOverride })) };
}

const CANDIDATE = /^FortniteGame\/Content\/.*\.uasset$/i, MATERIAL_FOLDER = /\/Materials?\/|\/MaterialInstances\/|\/M_|\/MI_/i;

/** Every native 13.40 instance with a static permutation, by permutation key → package path. Built once from the
 *  target catalog (a few minutes) and cached in `cacheFile`, keyed by the catalog's size. */
function nativeDonors(ctx, cacheFile) {
  const catalog = ctx.tools.targetCatalog();
  if (fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached.catalogSize === catalog.size) return new Map(Object.entries(cached.donors));
  }
  console.log('Indexing the static permutations of 13.40 material instances (once)');
  const donors = {};
  for (const [file, item] of catalog) {
    if (!CANDIDATE.test(file) || !MATERIAL_FOLDER.test(file)) continue;
    const body = catalog.get(file.replace(/\.uasset$/, '.uexp'));
    if (!body) continue;
    let pkg;
    try { pkg = load(item.pak.extract(item.file), body.pak.extract(body.file)); } catch { continue; }
    const e = pkg.exports[0];
    if (e?.className !== 'MaterialInstanceConstant') continue;
    const values = readValues(pkg, e);
    if (!values.bHasStaticPermutationResource || !values.Parent) continue;
    const key = permutationKey(permutationOf(values, values.Parent));
    donors[key] ??= '/Game/' + file.slice('FortniteGame/Content/'.length, -'.uasset'.length);
  }
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ catalogSize: catalog.size, donors }));
  return new Map(Object.entries(donors));
}

/** The textures a 13.40 donor lists in CachedReferencedTextures, in order ({ objectPath, classPath }, or null for an
 *  empty slot): its shader
 *  maps sample non-parameter textures by their index in that list, so a converted instance carries the same list. */
function donorReferencedTextures(ctx, donorPath) {
  const base = 'FortniteGame/Content/' + donorPath.slice('/Game/'.length);
  const pkg = load(ctx.tools.readTarget(base + '.uasset'), ctx.tools.readTarget(base + '.uexp')), e = pkg.exports[0];
  const tag = e.props.find(t => t.name === 'CachedReferencedTextures');
  if (!tag) return [];
  const count = pkg.body.readInt32LE(tag.valueAt);
  return Array.from({ length: count }, (_, i) => {
    const index = pkg.body.readInt32LE(tag.valueAt + 4 + i * 4);
    if (index === 0) return null;                               // an empty slot keeps its position
    if (index > 0) throw Error(`${donorPath}: referenced texture ${i} is not an import`);
    const entry = pkg.imports[-index - 1], outer = pkg.imports[-entry.outer - 1];
    return { objectPath: outer.name + '.' + entry.name, classPath: entry.classPackage + '.' + entry.className };
  });
}

/** The native data (object GUID flag excluded) of a 13.40 instance: its inline Mac shader maps. */
function donorTail(ctx, donorPath) {
  const base = 'FortniteGame/Content/' + donorPath.slice('/Game/'.length);
  const pkg = load(ctx.tools.readTarget(base + '.uasset'), ctx.tools.readTarget(base + '.uexp')), e = pkg.exports[0];
  return Buffer.from(pkg.body.subarray(e.propsEnd + 4, e.offset + e.size));
}

/** What a 17.40 instance or material compiles to, comparable between assets: for each SM5 resource (by quality
 *  level), the hash of its shader code and its uniform expressions — parameters with their defaults, preshaders,
 *  parameter collections, uniform buffer layout. Two assets with the same signature run the same shaders with the
 *  same constants, whatever static parameters produced them. `at` is the start of its native data (the object
 *  GUID flag included); null when it has no SM5 resource. */
function shaderSignature(data, at, end) {
  const { readMaterialResources, decodeUniformExpressions } = require('./material-resources');
  let resources;
  for (const skip of [4, 0]) { try { resources = readMaterialResources(data, at + skip, { format: 'fn17', end }).resources; break; } catch (error) { resources = error; } }
  if (resources instanceof Error) throw resources;
  const sm5 = resources.filter(r => r.featureLevel === 3).map(r => {
    const u = decodeUniformExpressions(r);
    return [r.qualityLevel, r.resourceHash, u.shaderContentHash, u.preshaderBytecode.toString('hex'),
      [u.scalarParameters, u.vectorParameters, u.textureParameters, u.parameterCollections, u.uniformBuffer]];
  });
  return sm5.length ? JSON.stringify(sm5) : null;
}

/** The parent recorded in a donor index key (permutationKey), lowercased. */
const keyParent = key => JSON.parse(key)[0];

/** Every native 13.40 master (Material) that renders skinned meshes on Mac: its blend mode, shading model, two-sided
 *  flag, domain, and the shader types of each skinned vertex factory in its SM5 shader map. A 17.40 master with no
 *  13.40 version borrows the shader objects (CPU bindings) of the closest one. Built once and cached by catalog size. */
function nativeMasters(ctx, cacheFile) {
  const catalog = ctx.tools.targetCatalog();
  if (fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached.catalogSize === catalog.size) return cached.masters;
  }
  const { readMaterialResources, decodeShaderObjects } = require('./material-resources');
  console.log('Indexing the 13.40 master materials (once)');
  const masters = [];
  for (const [file, item] of catalog) {
    if (!CANDIDATE.test(file) || !MATERIAL_FOLDER.test(file)) continue;
    const body = catalog.get(file.replace(/\.uasset$/, '.uexp'));
    if (!body) continue;
    let pkg;
    try { pkg = load(item.pak.extract(item.file), body.pak.extract(body.file)); } catch { continue; }
    const e = pkg.exports[0];
    if (e?.className !== 'Material') continue;
    let resources;
    try { resources = readMaterialResources(pkg.body, e.propsEnd + 4, { format: 'fn13', end: e.offset + e.size }).resources.filter(r => r.featureLevel === 3); } catch { continue; }
    if (!resources.length) continue;
    const factories = {};
    for (const map of decodeShaderObjects(resources[0]).meshMaps) factories[map.vertexFactoryType] = map.shaderTypes;
    // The tags alone: some masters keep inline material inputs that readValues does not decode.
    const values = Object.fromEntries(e.props.map(p => [p.name, p.value]));
    masters.push({ path: '/Game/' + file.slice('FortniteGame/Content/'.length, -'.uasset'.length), blend: strip(values.BlendMode || 'BLEND_Opaque'),
      shading: strip(values.ShadingModel || 'MSM_DefaultLit'), twoSided: !!values.TwoSided, domain: strip(values.MaterialDomain || 'MD_Surface'), factories });
  }
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ catalogSize: catalog.size, masters }));
  return masters;
}
module.exports = { permutationKey, permutationOf, nativeDonors, nativeMasters, donorTail, donorReferencedTextures, shaderSignature, keyParent };
