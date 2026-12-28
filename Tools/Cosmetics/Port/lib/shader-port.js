'use strict';
// Universal port of the shader maps a 17.40 material owns (its static permutation) to the Fortnite 13.40 Mac runtime.
//
// The Historian axe proved the method by hand (SHADERS.md, METAL-CANDIDATE.md): translate each original SM5 program
// to MSL (vkd3d → SPIR-V → SPIRV-Cross), adapt its interface to the native 13.40 shader object that will bind it, and
// transplant the material's uniform expressions into a native 13.40 shader map of the same family. Here every step
// is derived from measured data instead of a per-material plan:
// - the native template is a 13.40 material of the same master (same shader objects, same shader types);
// - uniform buffers are remapped by name: View through the layouts measured in both clients, Primitive (identical in
//   both), the material's own buffer and the vertex factory's loose parameters as the source declares them;
// - only the shader types the 13.40 deferred renderer requests are ported (by default the base pass without static
//   lighting: an opaque material without vertex offsets takes its depth and shadows from the default material).
// Anything the data does not cover fails with the reason, and the outfit stays out with it.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { spawnSync } = require('node:child_process');
const extract = require('./extract');
const { cityHash64 } = require('./cityhash');
const { pakReader, direct3DContainer } = require('./shader-source');
const { readShaderArchive, findShaderMap, extractShader } = require('./shader-archive');
const { readShaderBindings } = require('./dxbc-bindings');
const { remapMetalSemantics, maskCommentsAndStrings } = require('./metal-semantics');
const { bindMetalProgram, remapResourceTable, computeUniformLayoutHash } = require('./metal-bindings');
const { readMetalMap } = require('./metal-map');
const { decodeMetalCode } = require('./metal-code');
const { planMaterialBridge, transplantMaterial13, encodeMaterialResources13 } = require('./material-bridge');
const { decodeUniformExpressions, readMaterialResources, decodeShaderObjects } = require('./material-resources');

const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');

/** FHashedName: CityHash64WithSeed(upper-case ASCII, 0). Shader types, vertex factories and material parameter names
 *  are all identified by it, in both builds. */
const K2 = 0x9ae16a3b2f90404fn, KMUL = 0x9ddfea08eb382d69n, MASK = (1n << 64n) - 1n;
function hashedName(name) {
  const u = (cityHash64(Buffer.from(String(name).toUpperCase(), 'latin1')) - K2) & MASK;
  let a = (u * KMUL) & MASK; a ^= a >> 47n; let b = ((a) * KMUL) & MASK; b ^= b >> 47n; b = (b * KMUL) & MASK;
  return b.toString(16).padStart(16, '0');
}
const SHADER_TYPES = Object.freeze(Object.fromEntries(['TBasePassVSFNoLightMapPolicy', 'TBasePassPSFNoLightMapPolicy', 'TDepthOnlyVS<false>', 'FDepthOnlyPS<false>', 'FVelocityVS', 'FVelocityPS']
  .map(name => [name, hashedName(name)])));
const VERTEX_FACTORIES = Object.freeze(Object.fromEntries(['TGPUSkinVertexFactoryDefault', 'TGPUSkinMorphVertexFactoryDefault', 'TGPUSkinAPEXClothVertexFactoryDefault', 'FLocalVertexFactory']
  .map(name => [name, hashedName(name)])));
/** What the 13.40 deferred renderer draws an opaque skinned material with: the base pass, no static lighting. */
const BASE_PASS = [SHADER_TYPES.TBasePassVSFNoLightMapPolicy, SHADER_TYPES.TBasePassPSFNoLightMapPolicy];
/** Every pass the Mac deferred renderer may ask a material for its own shaders: a material that moves its vertices
 *  (world position offset) or clips pixels draws its depth prepass, shadows and velocity with them, and the client
 *  stops ("Material not found") when one is missing. Editor hit proxies and the mobile/forward simple lighting
 *  variants are never drawn on Mac. */
const RENDERED_TYPES = Object.freeze(['TBasePassVSFNoLightMapPolicy', 'TBasePassPSFNoLightMapPolicy', 'TDepthOnlyVS<false>', 'FDepthOnlyPS<false>',
  'TShadowDepthVSVertexShadowDepth_PerspectiveCorrectfalse', 'TShadowDepthVSVertexShadowDepth_OutputDepthfalse', 'TShadowDepthVSVertexShadowDepth_OnePassPointLightfalse',
  'TShadowDepthPSPixelShadowDepth_PerspectiveCorrectfalse', 'FVelocityVS', 'FVelocityPS'].map(hashedName));
// Not TShadowDepthVSForGS…: Metal has no geometry shaders; point lights render one-pass shadows with vertex layers.
/** The rendered types both shader maps carry for every selected vertex factory. */
function renderedTypes(source, target, vertexFactories) {
  const typesOf = (resource, vf) => new Set(decodeShaderObjects(resource).meshMaps.find(m => m.vertexFactoryType === vf)?.shaderTypes || []);
  return RENDERED_TYPES.filter(type => vertexFactories.every(vf => typesOf(source, vf).has(type) && typesOf(target, vf).has(type)));
}
/** View uniform buffer layout hash of 13.40 (FRHIUniformBufferLayout::ComputeHash, measured on the Mac client). */
const VIEW_LAYOUT_HASH_13 = 0x07c60a26;
/** 13.40 View keeps the sky irradiance SH coefficients inline (float4[7] at 2896); 17.40 binds them as an SRV. */
const SKY_IRRADIANCE = { sourceResourceIndex: 51, targetByteOffset: 2896, vectorCount: 7 };

// ---------------------------------------------------------------------------
// Measured uniform layouts
// ---------------------------------------------------------------------------

/** The View layout of both builds (research files measured from the two clients, see UNIFORM-LAYOUTS.md), as a map
 *  of 4-byte source lanes, and its resource members. Primitive must be identical in both. */
function loadLayouts(researchDir, passDirectory) {
  const read = name => JSON.parse(fs.readFileSync(path.join(researchDir, name), 'utf8'));
  const source = read('source17-view-layout.json'), target = read('native13-view-layout.json'), resources = read('view17-resource-map.json');
  const targetSize = member => 4 * member.rows * member.columns * Math.max(1, member.elements);
  const targetByName = new Map(target.members.map(m => [m.name, m]));
  const lanes = new Map(), members = [...source.members].sort((a, b) => a.offset - b.offset);
  for (const [i, member] of members.entries()) {
    const end = i + 1 < members.length ? members[i + 1].offset : source.sourceStructSize;
    const twin = targetByName.get(member.name), size = twin ? targetSize(twin) : 0;
    for (let at = member.offset; at < end; at += 4) {
      const delta = at - member.offset;
      if (twin && member.offset13 !== null && member.offset13 !== undefined && delta < size) lanes.set(at, { target: member.offset13 + delta, member: member.name });
      else lanes.set(at, { missing: member.name });
    }
  }
  const primitive = read('source17-primitive-layout.json');
  if (primitive.members.some(m => m.offset !== m.offset13)) throw Error('Primitive layouts differ between the builds: they need a lane map');
  return { view: { lanes, targetBytes: 4032, resources: new Map(resources.resources.map(r => [r.sourceResourceIndex, r])) }, passes: passDirectory ? loadPassLayouts(passDirectory) : {} };
}
/** Pass buffers measured in both clients: source17-<Struct>.json (uniform-layout.js source) and native13-probe.log
 *  (MacReflectProbe uniform-layout:<Struct>:104 for every structure and nested structure). */
function loadPassLayouts(directory) {
  const { parseProbeUniformLayout } = require('./uniform-layout');
  const log = fs.readFileSync(path.join(directory, 'native13-probe.log'), 'utf8');
  const read17 = name => { const file = path.join(directory, 'source17-' + name + '.json'); return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; };
  const read13 = name => { try { return parseProbeUniformLayout(log, name); } catch { return null; } };
  const passes = {};
  for (const [buffer, struct] of Object.entries(PASS_BUFFERS)) {
    // 13.40 names the scene texture structure FSceneTexturesUniformParameters.
    const twin = struct === 'FSceneTextureUniformParameters' ? 'FSceneTexturesUniformParameters' : struct;
    try { passes[buffer] = passLayout(flattenLayout(struct, read17), flattenLayout(twin, read13)); } catch (error) { passes[buffer] = { error: error.message }; }
  }
  return passes;
}

/** The View lanes a program reads, as an explicit uniform plan: their 13.40 bytes, and zero for a 17.40-only member
 *  (a feature 13.40 does not have: physics fields, hair, real-time reflection capture, sky atmosphere flags…). */
function viewUniform(name, sourceBytes, view) {
  const ranges = [], constants = [];
  for (let at = 0; at < sourceBytes; at += 4) {
    const lane = view.lanes.get(at);
    if (!lane) throw Error('View lane outside the measured 17.40 layout: ' + at);
    if (lane.target !== undefined) ranges.push({ sourceOffset: at, targetOffset: lane.target, bytes: 4 });
    else constants.push({ sourceOffset: at, bits: 0, reason: `View.${lane.missing} does not exist in 13.40: its feature is off there` });
  }
  return { name, sourceBytes, targetBytes: view.targetBytes, ranges, constants };
}

/** Pass uniform buffers by their shader name, and the C++ structure both clients describe them with. */
const PASS_BUFFERS = Object.freeze({ OpaqueBasePass: 'FOpaqueBasePassUniformParameters', TranslucentBasePass: 'FTranslucentBasePassUniformParameters',
  ShadowDepthPass: 'FShadowDepthPassUniformParameters', SceneTexturesStruct: 'FSceneTextureUniformParameters', MobileSceneTextures: 'FMobileSceneTextureUniformParameters',
  InstancedView: 'FInstancedViewUniformShaderParameters', DistortionPass: 'FDistortionPassUniformParameters' });

/** One structure's members with absolute offsets and full paths, nested structures included. Resources are listed in
 *  offset order, as FRHIUniformBufferLayout numbers them. `read(struct)` returns its measured layout. */
function flattenLayout(structName, read, prefix = '', base = 0) {
  const layout = read(structName);
  if (!layout) throw Error('No measured layout for ' + structName);
  const out = [];
  for (const m of [...layout.members].sort((a, b) => a.offset - b.offset)) {
    const nested = m.structType || (m.baseType >= 15 && /^F\w+$/.test(m.shaderType || '') ? m.shaderType : null);
    if (nested) { out.push(...flattenLayout(nested, read, prefix + m.name + '.', base + m.offset)); continue; }
    const kind = m.baseType >= 5 && m.baseType <= 14 ? 'resource' : m.baseType >= 1 && m.baseType <= 4 ? 'data' : null;
    if (!kind) throw Error(`Unknown member type ${m.baseType} of ${structName}.${m.name}`);
    out.push({ path: prefix + m.name, offset: base + m.offset, kind, size: m.rows ? 4 * m.rows * m.columns * Math.max(1, m.elements) : null });
  }
  return out;
}
/** 17.40 resources that are another member in 13.40. 4.26 sets every scene texture sampler to the same point/clamp
 *  state (FSceneRenderTargets: TStaticSamplerState<SF_Point>); 17.40 shares one PointClampSampler instead. */
const RESOURCE_TWINS = Object.freeze({ 'SceneTextures.PointClampSampler': 'SceneTextures.SceneDepthTextureSampler', PointClampSampler: 'SceneDepthTextureSampler' });
/** A pass buffer mapped by member path: each 17.40 data lane to its 13.40 byte (or missing), each resource index. */
function passLayout(source, target) {
  const data = source.filter(m => m.kind === 'data'), targets = new Map(target.map(m => [m.path, m]));
  const lanes = new Map();
  for (const [i, m] of data.entries()) {
    const next = Math.min(...source.filter(r => r.offset > m.offset).map(r => r.offset), m.offset + 65536);
    const span = Math.max(4, Math.min(next, m.offset + (m.size ?? 65536)) - m.offset);
    const twin = targets.get(m.path);
    for (let at = m.offset; at < m.offset + span; at += 4)
      lanes.set(at, twin && twin.kind === 'data' && at - m.offset < twin.size ? { target: twin.offset + at - m.offset } : { missing: m.path });
  }
  const sourceResources = source.filter(m => m.kind === 'resource'), targetResources = target.filter(m => m.kind === 'resource');
  const resources = new Map(sourceResources.map((m, i) => { const twin = RESOURCE_TWINS[m.path] || m.path, j = targetResources.findIndex(t => t.path === twin); return [i, j < 0 ? { name: m.path, targetResourceIndex: null } : { name: m.path, targetResourceIndex: j }]; }));
  const end = Math.max(...target.map(m => m.offset + (m.kind === 'resource' ? 8 : m.size)));
  return { lanes, resources, targetBytes: Math.ceil(end / 16) * 16 };
}
function passUniform(name, sourceBytes, pass) {
  const ranges = [], constants = [];
  for (let at = 0; at < sourceBytes; at += 4) {
    const lane = pass.lanes.get(at);
    if (lane?.target !== undefined) ranges.push({ sourceOffset: at, targetOffset: lane.target, bytes: 4 });
    else constants.push({ sourceOffset: at, bits: 0, reason: lane ? `${lane.missing} does not exist in 13.40: its feature is off there` : 'Padding or resource slot: never read as data' });
  }
  return { name, sourceBytes, targetBytes: Math.max(16, pass.targetBytes), ranges, constants };
}

/** A material parameter collection's uniform buffer: its scalars packed four to a float4, then its vectors. The
 *  buffer of each build is mapped by parameter name; a 17.40-only parameter reads its 17.40 default value. */
function collectionLayout({ source, target }) {
  const lanesOf = ({ scalars, vectors }) => {
    const lanes = new Map();
    scalars.forEach((s, i) => lanes.set('s:' + s.name, Math.floor(i / 4) * 16 + (i % 4) * 4));
    const base = Math.ceil(scalars.length / 4) * 16;
    vectors.forEach((v, i) => { for (let c = 0; c < 4; c++) lanes.set(`v:${v.name}:${c}`, base + i * 16 + c * 4); });
    return { lanes, bytes: base + vectors.length * 16 };
  };
  const from = lanesOf(source), to = lanesOf(target), lanes = new Map(), defaults = new Map();
  source.scalars.forEach(s => defaults.set('s:' + s.name, s.value ?? 0));
  source.vectors.forEach(v => v.value.forEach((x, c) => defaults.set(`v:${v.name}:${c}`, x ?? 0)));
  for (const [key, at] of from.lanes) lanes.set(at, to.lanes.has(key) ? { target: to.lanes.get(key) } : { missing: key.split(':')[1], value: defaults.get(key) });
  return { lanes, sourceBytes: from.bytes, targetBytes: to.bytes, sourceStateId: source.stateId, targetStateId: target.stateId };
}
/** A MaterialParameterCollection's values (either build's reader) as the layout needs them. */
function collectionValues(values) {
  const vector = v => Array.isArray(v) ? v : [v?.r ?? v?.R ?? 0, v?.g ?? v?.G ?? 0, v?.b ?? v?.B ?? 0, v?.a ?? v?.A ?? 0];
  if (!/^[0-9a-f]{32}$/.test(values?.StateId || '')) throw Error('A parameter collection needs its StateId');
  return { stateId: values.StateId, scalars: (values.ScalarParameters || []).map(p => ({ name: p.ParameterName, value: p.DefaultValue ?? 0 })),
    vectors: (values.VectorParameters || []).map(p => ({ name: p.ParameterName, value: vector(p.DefaultValue) })) };
}
function collectionUniform(name, sourceBytes, collection) {
  const ranges = [], constants = [], f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  for (let at = 0; at < sourceBytes; at += 4) {
    const lane = collection.lanes.get(at);
    if (!lane) { constants.push({ sourceOffset: at, bits: 0, reason: 'Padding after the last collection parameter' }); continue; }
    if (lane.target !== undefined) ranges.push({ sourceOffset: at, targetOffset: lane.target, bytes: 4 });
    else { f32[0] = lane.value; constants.push({ sourceOffset: at, bits: u32[0], reason: `Collection parameter ${lane.missing} is absent from 13.40: its 17.40 default` }); }
  }
  return { name, sourceBytes, targetBytes: Math.max(16, Math.ceil(collection.targetBytes / 16) * 16), ranges, constants };
}

// ---------------------------------------------------------------------------
// Source programs
// ---------------------------------------------------------------------------

/** Every 17.40 SM5 shader archive, indexed by shader map hash. Their tables are read once; code by range. */
class SourceArchives {
  constructor() { this.archives = null; this.maps = new Map(); }
  open() {
    if (this.archives) return;
    const catalog = extract.sourceCatalog();
    this.archives = [...catalog.keys()].filter(p => /ShaderArchive-.*-PCD3D_SM5\.ushaderbytecode$/i.test(p)).map(name => {
      const reader = pakReader(catalog.get(name)), archive = readShaderArchive(reader);
      archive.shaderMapHashes.forEach((hash, index) => { if (!this.maps.has(hash)) this.maps.set(hash, { archive, index }); });
      return { name, archive, reader };
    });
    if (!this.archives.length) throw Error('No 17.40 SM5 shader archive in the source build');
  }
  /** The original programs of a shader map, by FShader::ResourceIndex (the map's code is sorted by hash). */
  programs(resourceHash) {
    this.open();
    const found = this.maps.get(resourceHash);
    if (!found) throw Error('Shader map ' + resourceHash + ' is in no 17.40 SM5 archive');
    const map = findShaderMap(found.archive, found.index), hashes = map.shaderIndices.map(i => found.archive.shaderHashes[i]);
    if (hashes.some((h, i) => i && h < hashes[i - 1])) throw Error('Shader map code is not in hash order: resource indices would be wrong');
    return hashes.map((hash, resourceIndex) => ({ hash, resourceIndex, read: () => extractShader(found.archive, map.shaderIndices[resourceIndex]) }));
  }
  close() { for (const a of this.archives || []) a.reader.close?.(); this.archives = null; this.maps.clear(); }
}

/** DXBC → SPIR-V → MSL, with Metal attribute and varying names restored from the original signatures. Cached by the
 *  program's hash: the same code serves many materials. */
function translateProgram(program, { tools, cacheDir }) {
  const stem = path.join(cacheDir, program.hash), done = stem + '.json';
  if (fs.existsSync(done)) return { ...JSON.parse(fs.readFileSync(done, 'utf8')), msl: fs.readFileSync(stem + '.metal', 'utf8') };
  const shader = program.read(), metadata = readShaderBindings(shader.data, { hash: program.hash, frequency: shader.frequency });
  if (metadata.direct3DKind !== 'DXBC') throw Error('Program ' + program.hash + ' is not SM5 DXBC');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(stem + '.dxbc', direct3DContainer(shader.code).data);
  const run = (tool, args, stage) => {
    const result = spawnSync(path.join(tools, tool), args, { encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw Error(`${stage} failed for ${program.hash}: ${String(result.stderr || result.error?.message || result.status).slice(-600)}`);
    return result.stdout;
  };
  try {
    run('vkd3d-compiler', ['-x', 'dxbc-tpf', '-b', 'spirv-binary', '-o', stem + '.spv', stem + '.dxbc'], 'DXBC to SPIR-V');
    const reflection = JSON.parse(run('spirv-cross', [stem + '.spv', '--reflect'], 'SPIR-V reflection'));
    run('spirv-cross', [stem + '.spv', '--msl', '--msl-version', '20100', '--msl-texture-buffer-native', '--output', stem + '.raw.metal'], 'SPIR-V to MSL');
    const remapped = remapMetalSemantics(fs.readFileSync(stem + '.raw.metal', 'utf8'), metadata, { reflection });
    fs.writeFileSync(stem + '.metal', remapped.source);
    const record = { hash: program.hash, frequency: shader.frequency, metadata, vertexAttributeMask: remapped.vertexAttributeMask };
    fs.writeFileSync(done, JSON.stringify(record));
    return { ...record, msl: remapped.source };
  } finally { for (const ext of ['.dxbc', '.spv', '.raw.metal']) fs.rmSync(stem + ext, { force: true }); }
}

// ---------------------------------------------------------------------------
// Native template programs
// ---------------------------------------------------------------------------

/** The Metal code headers of a native shader map, by FShader::ResourceIndex. */
function nativeHeaders(metalMap, resourceHash) {
  const native = metalMap.parsed || (metalMap.parsed = readMetalMap(metalMap.buffer)), s = native.sections;
  if (!metalMap.index) { metalMap.index = new Map(); for (let i = 0; i < s.mapHashes.count; i++) metalMap.index.set(s.mapHashes.data.subarray(i * 20, i * 20 + 20).toString('hex'), i); }
  const mapIndex = metalMap.index.get(resourceHash);
  if (mapIndex === undefined) throw Error('Native template shader map ' + resourceHash + ' is absent from the Metal map');
  const start = s.maps.data.readUInt32LE(mapIndex * 16), count = s.maps.data.readUInt32LE(mapIndex * 16 + 4);
  return Array.from({ length: count }, (_, i) => {
    const shader = s.indices.data.readUInt32LE((start + i) * 4), at = shader * 17;
    const offset = Number(s.shaders.data.readBigUInt64LE(at)), size = s.shaders.data.readUInt32LE(at + 8);
    return decodeMetalCode(native.code.subarray(offset, offset + size)).header;
  });
}

// ---------------------------------------------------------------------------
// Binding plan of one program
// ---------------------------------------------------------------------------

const DECLARATION = /\b(\w+)\s*\[\[\s*(buffer|texture|sampler)\s*\(\s*(\d+)\s*\)\s*\]\]/g;
const TABLE_FIELDS = { srv: 'ShaderResourceViewMapDecoded', sampler: 'SamplerMapDecoded', uav: 'UnorderedAccessViewMapDecoded', texture: 'TextureMapDecoded' };

/** The explicit plan bindMetalProgram applies: every buffer, texture and sampler slot of the translated program bound
 *  where the native 13.40 shader object binds it, every uniform read moved to its 13.40 byte. */
/** 17.40 loose parameter offsets are fixed per parameter ($Globals layout), while 13.40 numbers the parameters each
 *  shader keeps in order. The map's 17.40 offsets, sorted, list every parameter once: a 13.40 shader that keeps
 *  them all lists them in that order. */
function looseIdentities(pairs) {
  const offsets = new Set();
  for (const pair of pairs) for (const buffer of pair.source.parameterMap.looseParameterBuffers) for (const p of buffer.parameters) offsets.add(p.baseIndex);
  return [...offsets].sort((a, b) => a - b);
}
function planProgram({ translated, pair, nativeHeader, layouts, materialLayoutHash, collections = [], looseOffsets = [] }) {
  const { msl, metadata } = translated, masked = maskCommentsAndStrings(msl), source = pair.source, target = pair.target;
  const resources = [], uniforms = [], ubs = [], omitted = [], inline = [];
  // Loose SRVs (the GPU-skin bone matrices…) bind in declaration order; loose textures/samplers must not have moved.
  const looseSrvs = source.parameterMap.srvs, targetSrvs = target.parameterMap.srvs;
  if (looseSrvs.length !== targetSrvs.length) throw Error('Loose shader resource counts differ between the builds');
  if (JSON.stringify(source.parameterMap.textureSamplers) !== JSON.stringify(target.parameterMap.textureSamplers)) throw Error('Loose texture and sampler parameters differ between the builds');
  const srvSlot = new Map(looseSrvs.map((p, i) => [p.baseIndex, targetSrvs[i].baseIndex]));
  const loose = source.parameterMap.looseParameterBuffers, looseTarget = target.parameterMap.looseParameterBuffers;
  // One uniform buffer slot of the source program: where 13.40 binds it, and (when the MSL declares its constants)
  // where each lane it reads lives. A buffer that only lends resources to the resource table has no constants.
  const bindBuffer = (from, name, sourceBytes) => {
    const ubName = metadata.uniformBufferNames[from];
    const sameName = () => {
      const s = source.uniformBuffers.find(u => u.baseIndex === from), t = s && target.uniformBuffers.find(u => u.nameHash === s.nameHash);
      if (!t) throw Error(`The native shader object does not bind ${ubName}`);
      return t.baseIndex;
    };
    const rows = () => Object.values(TABLE_FIELDS).flatMap(field => metadata.resourceTable[field].map(row => ({ ...row, field }))).filter(row => row.uniformBufferIndex === from);
    const identity = () => name && uniforms.push({ name, sourceBytes, targetBytes: sourceBytes, ranges: [{ sourceOffset: 0, targetOffset: 0, bytes: sourceBytes }] });
    if (ubName === 'View') {
      if (name) uniforms.push(viewUniform(name, sourceBytes, layouts.view));
      const members = [...layouts.view.resources].filter(([, r]) => r.targetResourceIndex !== null).map(([from, r]) => ({ from, to: r.targetResourceIndex }));
      ubs.push({ from, to: sameName(), layoutHash: VIEW_LAYOUT_HASH_13, resourceIndices: members });
      for (const row of rows()) {
        if (row.resourceIndex === SKY_IRRADIANCE.sourceResourceIndex && row.field === TABLE_FIELDS.srv) {
          if (!name) throw Error('SkyIrradianceEnvironmentMap is read without the View constants it moves into');
          omitted.push({ kind: 'srv', uniformBufferIndex: from, resourceIndex: row.resourceIndex, binding: row.binding, reason: 'SkyIrradianceEnvironmentMap is an inline View float4[7] in 13.40.' });
          inline.push({ resourceName: 't' + row.binding, uniformName: name, targetByteOffset: SKY_IRRADIANCE.targetByteOffset, vectorCount: SKY_IRRADIANCE.vectorCount });
        } else if (layouts.view.resources.get(row.resourceIndex)?.targetResourceIndex == null) throw Error(`View.${layouts.view.resources.get(row.resourceIndex)?.name || row.resourceIndex} does not exist in 13.40`);
      }
    } else if (ubName === 'Primitive') { identity(); ubs.push({ from, to: sameName(), layoutHash: 0 }); }
    else if (ubName === 'Material') { identity(); ubs.push({ from, to: target.materialUniformSlot, layoutHash: materialLayoutHash }); }
    else if (/^MaterialCollection\d+$/.test(ubName)) {
      const n = Number(ubName.slice('MaterialCollection'.length)), collection = collections[n], slot = target.parameterCollectionSlots[n];
      if (!collection) throw Error(`Parameter collection ${n} has no measured layout`);
      if (slot === undefined || slot === 65535) throw Error(`The native shader object does not bind ${ubName}`);
      if (name) uniforms.push(collectionUniform(name, sourceBytes, collection));
      ubs.push({ from, to: slot, layoutHash: 0 });
    } else if (layouts.passes?.[ubName]) {
      const pass = layouts.passes[ubName];
      if (pass.error) throw Error(`${ubName} layout: ${pass.error}`);
      if (target.passUniformSlot === 65535) throw Error(`The native shader object does not bind ${ubName}`);
      if (name) uniforms.push(passUniform(name, sourceBytes, pass));
      ubs.push({ from, to: target.passUniformSlot, layoutHash: 0, resourceIndices: [...pass.resources].filter(([, r]) => r.targetResourceIndex !== null).map(([from, r]) => ({ from, to: r.targetResourceIndex })) });
      for (const row of rows()) if (pass.resources.get(row.resourceIndex)?.targetResourceIndex == null) throw Error(`${ubName}.${pass.resources.get(row.resourceIndex)?.name || row.resourceIndex} does not exist in 13.40`);
    } else throw Error(`Uniform buffer "${ubName || '(loose)'}" of ${translated.hash} has no measured 13.40 layout`);
    return ubs[ubs.length - 1].to;
  };
  for (const [, name, kind, index] of masked.matchAll(DECLARATION)) {
    const from = Number(index);
    if (kind !== 'buffer') { resources.push({ name, kind, from, to: kind === 'texture' && srvSlot.has(from) ? srvSlot.get(from) : from }); continue; }
    const declaration = new RegExp('\\bconstant\\s+(\\w+)\\s*&\\s*' + name + '\\s*\\[\\[buffer\\(').exec(masked);
    const struct = declaration && new RegExp('\\bstruct\\s+' + declaration[1] + '\\s*\\{\\s*float4\\s+_m0\\s*\\[(\\d+)\\]').exec(masked);
    if (!struct) throw Error('Unexpected buffer declaration ' + name + ' in ' + translated.hash);
    const sourceBytes = Number(struct[1]) * 16;
    if (!metadata.uniformBufferNames[from] && loose.length === 1 && loose[0].baseIndex === from && looseTarget.length === 1) {
      const packed = nativeHeader.Bindings.PackedGlobalArrays.find(a => a.TypeName === looseTarget[0].baseIndex);
      if (!packed) throw Error('The native header has no packed global array for the loose parameters');
      // One for one; or, when the compiler kept fewer of them in 17.40, through the shift the map's other programs show.
      // Otherwise in order and by size, skipping parameters only 13.40 keeps (the translated shader never reads them).
      const src = loose[0].parameters, dst = looseTarget[0].parameters, sameSizes = map => src.every((p, i) => map[i] && map[i].size === p.size);
      let matched = src.length === dst.length ? src.map((p, i) => dst[i]) : dst.length === looseOffsets.length ? src.map(p => dst[looseOffsets.indexOf(p.baseIndex)]) : null;
      if (!matched || !sameSizes(matched)) { let next = 0; matched = src.map(p => { while (next < dst.length && dst[next].size !== p.size) next++; return dst[next++]; }); }
      const targetOf = (p, i) => sameSizes(matched) ? matched[i] : null;
      uniforms.push({ name, sourceBytes, targetBytes: packed.Size, ranges: loose[0].parameters.map((p, i) => {
        const t = targetOf(p, i);
        if (!t) throw Error(`Loose parameters differ between the builds (${pair.source.type}: 17.40 ${JSON.stringify(loose[0].parameters)}, 13.40 ${JSON.stringify(looseTarget[0].parameters)})`);
        if (p.size !== t.size) throw Error('Loose parameter sizes differ between the builds');
        return { sourceOffset: p.baseIndex, targetOffset: t.baseIndex, bytes: p.size };
      }) });
      resources.push({ name, kind, from, to: packed.TypeIndex }); continue;
    }
    resources.push({ name, kind, from, to: bindBuffer(from, name, sourceBytes) });
  }
  for (let slot = 0; slot < 32; slot++) if ((metadata.resourceTable.ResourceTableBits >>> slot) & 1 && !ubs.some(u => u.from === slot)) bindBuffer(slot, null, null);
  const tableResources = [];
  for (const [kind, field] of Object.entries(TABLE_FIELDS)) for (const row of metadata.resourceTable[field])
    if (!tableResources.some(r => r.kind === kind && r.from === row.binding)) tableResources.push({ kind, from: row.binding, to: kind === 'srv' && srvSlot.has(row.binding) ? srvSlot.get(row.binding) : row.binding });
  const ShaderResourceTable = remapResourceTable(metadata.resourceTable, { uniformBuffers: ubs, resources: tableResources, omittedResources: omitted });
  const stage = metadata.stage, inlined = new Set(inline.map(i => i.resourceName));
  let ConstantBuffers = 0, LinearBuffer = 0;
  for (const r of resources) if (r.kind === 'buffer') ConstantBuffers = (ConstantBuffers | (1 << r.to)) >>> 0;
  for (const m of msl.matchAll(/texture_buffer<\w+> (\w+) \[\[texture\((\d+)\)\]\]/g)) if (!inlined.has(m[1])) LinearBuffer = (LinearBuffer | (1 << resources.find(r => r.name === m[1]).to)) >>> 0;
  // Pre/post-skinning offsets (attributes 11 and 12) came after 13.40: its vertex factory has no such streams.
  const deltas = stage === 'vertex' ? [11, 12].filter(a => new RegExp('\\bfloat3\\s+\\w+\\s*\\[\\[attribute\\(' + a + '\\)\\]\\]').test(masked)) : [];
  let inOut = stage === 'vertex' ? translated.vertexAttributeMask : metadata.resourceCounts.outputMask;
  for (const a of deltas) inOut &= ~(1 << a);
  const Bindings = { PackedUniformBuffers: [], PackedGlobalArrays: nativeHeader.Bindings.PackedGlobalArrays, ShaderResourceTable, ArgumentBufferMasks: [], LinearBuffer, TypedBuffers: 0, ConstantBuffers,
    ArgumentBuffers: 0, InOutMask: inOut, NumSamplers: metadata.resourceCounts.samplers, NumUniformBuffers: ubs.length ? Math.max(...ubs.map(u => u.to)) + 1 : 0, NumUAVs: metadata.resourceCounts.uavs,
    bDiscards: /\bdiscard_fragment\s*\(/.test(masked) };
  const plan = { resources, uniforms, header: { Bindings, UniformBuffersCopyInfo: [], Tessellation: [], ShaderName: 'Saturn_' + translated.hash, CompilerBuild: '0x0', CompilerVersion: 0,
    NumThreadsX: 0, NumThreadsY: 0, NumThreadsZ: 0, CompileFlags: 0, Frequency: translated.frequency, Version: 4, SideTable: -1, bDeviceFunctionConstants: false } };
  if (inline.length) plan.inlineStructuredResources = inline;
  if (deltas.length) plan.zeroDeltaStreams = { attributes: deltas, reason: 'Pre/post-skinning offsets are absent from the 13.40 GPU-skin vertex factory: zero, as its null stream supplies.' };
  if (stage === 'vertex') plan.triangleTopology = true;
  // Only the base pass VS meets the default material's prepass (see adaptNativeDepthPrepass).
  if (stage === 'vertex' && pair.source.type === SHADER_TYPES.TBasePassVSFNoLightMapPolicy) plan.nativeDepthPrepass = true;
  return plan;
}

// ---------------------------------------------------------------------------
// One material
// ---------------------------------------------------------------------------

/** The 17.40 quality level that renders a 13.40 one: the same level, otherwise the nearest above it. */
function sourceQualityFor(sources, quality) {
  const levels = sources.map(r => r.qualityLevel).sort((a, b) => a - b);
  return sources.find(r => r.qualityLevel === (levels.includes(quality) ? quality : levels.find(l => l > quality) ?? levels[levels.length - 1]));
}

/**
 * Ports the SM5 shader maps of a 17.40 material onto a native 13.40 template of the same master.
 * @returns {{ resourceData: Buffer, maps: {resourceHash, programs}[], report }}
 */
/** What a material's own shaders need from its referenced texture list: the indices they sample or read the size
 *  of (uniform texture parameters), and the fixed textures whose size the preshaders fold in. */
function textureUses(sourceResources) {
  const { fixedTextureIndices } = require('./preshader'), sampled = new Set(), sized = new Set();
  for (const r of sourceResources.filter(x => x.featureLevel === 3)) {
    const u = decodeUniformExpressions(r);
    for (const t of u.textureParameters.flat()) if (Number.isInteger(t.textureIndex) && t.textureIndex >= 0) sampled.add(t.textureIndex);
    for (const index of fixedTextureIndices(u)) { sized.add(index); sampled.add(index); }
  }
  return { sampled: [...sampled].sort((a, b) => a - b), sized: [...sized].sort((a, b) => a - b) };
}
function portShaderMaps({ sourceResources, targetResources, collections = {}, vertexFactories, shaderTypes = null, preshaderTextureSizes = {}, archives, metalMap, layouts, tools, cacheDir, checkMetal }) {
  const sources = sourceResources.filter(r => r.featureLevel === 3), targets = targetResources.filter(r => r.featureLevel === 3);
  if (!sources.length) throw Error('The 17.40 material has no SM5 shader map');
  if (!targets.length) throw Error('The native template has no SM5 shader map');
  const ported = new Map(), resources = [], report = [];
  for (const targetResource of targets) {
    const source = sourceQualityFor(sources, targetResource.qualityLevel), key = source.resourceHash + ':' + targetResource.resourceHash;
    const types = shaderTypes || renderedTypes(source, targetResource, vertexFactories);
    if (!BASE_PASS.every(t => types.includes(t))) throw Error('the base pass is not in both shader maps');
    if (!ported.has(key)) {
      const plan = planMaterialBridge(source, targetResource, vertexFactories, types);
      const sourcePrograms = archives.programs(source.resourceHash), headers = nativeHeaders(metalMap, targetResource.resourceHash);
      const sourceUniforms = decodeUniformExpressions(source), layout = sourceUniforms.uniformBuffer;
      const used = sourceUniforms.parameterCollections.map(id => { if (!collections[id]) throw Error('Parameter collection ' + id + ' has no 13.40 twin'); return collections[id]; });
      const materialLayoutHash = computeUniformLayoutHash({ constantBufferSize: layout.constantBufferSize, staticSlot: layout.staticSlot, resources: layout.resources });
      const programs = [], codeIndices = {}, rows = [];
      for (const map of plan.maps) for (const pair of map.shaders) {
        const looseOffsets = looseIdentities(map.shaders);
        if (Object.hasOwn(codeIndices, pair.source.resourceIndex)) continue;
        const original = sourcePrograms[pair.source.resourceIndex];
        if (!original) throw Error('Missing original program ' + pair.source.resourceIndex + ' of ' + source.resourceHash);
        const translated = translateProgram(original, { tools, cacheDir });
        const bound = bindMetalProgram(translated.msl, planProgram({ translated, pair, nativeHeader: headers[pair.target.resourceIndex], layouts, materialLayoutHash, collections: used, looseOffsets }));
        if (checkMetal) { const checked = checkMetal(bound.msl, translated.hash); if (!checked.compiled) throw Error(`Translated program ${translated.hash} does not compile on Metal: ${String(checked.error || '').slice(0, 300)}`); }
        codeIndices[pair.source.resourceIndex] = programs.length;
        programs.push({ hash: bound.codeSha1, frequency: translated.frequency, data: bound.data });
        rows.push({ source: translated.hash, code: bound.codeSha1, type: pair.source.type, vertexFactory: map.vertexFactoryType });
      }
      const resourceHash = sha1(Buffer.concat(programs.map(p => Buffer.from(p.hash, 'hex'))));
      ported.set(key, { source, codeIndices, resourceHash, programs, types });
      report.push({ quality: targetResource.qualityLevel, sourceMap: source.resourceHash, template: targetResource.resourceHash, resourceHash, programs: rows });
    }
    const { source: from, codeIndices, resourceHash, types: portedTypes } = ported.get(key);
    const nameHashes = parameterNameHashes(decodeUniformExpressions(from));
    const parameterCollections = Object.fromEntries(Object.values(collections).map(c => [c.sourceStateId, c.targetStateId]));
    const result = transplantMaterial13({ sourceResource: from, targetResource, nameHashes, codeIndices, vertexFactoryTypes: vertexFactories, shaderTypes: portedTypes, parameterCollections, preshaderTextureSizes });
    result.resource.resourceHash = resourceHash;
    result.resource.shaderMapId = sha1(Buffer.from('SaturnShaderPortV1:' + from.shaderMapId + ':' + targetResource.qualityLevel + ':' + resourceHash));
    resources.push(result.resource);
  }
  const resourceData = encodeMaterialResources13(resources), readback = readMaterialResources(resourceData, 0, { format: 'fn13' });
  if (readback.resources.length !== resources.length) throw Error('Ported shader map readback failed');
  return { resourceData, maps: [...ported.values()].map(({ resourceHash, programs }) => ({ resourceHash, programs })), report };
}

/** Hashes of every parameter name a material's uniform expressions use (scalar, vector, texture). */
function parameterNameHashes(uniforms) {
  const hashes = { None: '0000000000000000' };
  for (const row of [...uniforms.scalarParameters, ...uniforms.vectorParameters, ...uniforms.textureParameters.flat()])
    if (row.name && row.name !== 'None' && !Object.hasOwn(hashes, row.name)) Object.defineProperty(hashes, row.name, { value: hashedName(row.name), enumerable: true });
  return hashes;
}

module.exports = { looseIdentities, RENDERED_TYPES, renderedTypes, textureUses, PASS_BUFFERS, flattenLayout, passLayout, passUniform, loadPassLayouts, collectionLayout, collectionValues, collectionUniform, hashedName, SHADER_TYPES, VERTEX_FACTORIES, BASE_PASS, SourceArchives, loadLayouts, viewUniform, translateProgram, nativeHeaders, planProgram, sourceQualityFor, portShaderMaps, parameterNameHashes };
