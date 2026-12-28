'use strict';
const { FrozenReader, FrozenWriter, decodeShaderObjects, decodeUniformExpressions, writeUniformExpressions13 } = require('./material-resources');
const { foldPreshaderTextures13 } = require('./preshader');

const NONE = 0xffffffff;
const shaderKey = shader => `${shader.vertexFactoryType}:${shader.type}`;
const hex64 = n => n.toString(16).padStart(16, '0');
function decodeShaderCpuBindings(resource, shader) {
  const f = new FrozenReader(resource), modern = resource.format === 'fn17', at = shader.offset;
  const pairs = offset => f.records(at + offset, 4, p => ({ baseIndex: f.data.readUInt16LE(p), size: f.data.readUInt16LE(p + 2) }));
  const uniformNames = f.records(at + (modern ? 144 : 128), 8, p => hex64(f.data.readBigUInt64LE(p)));
  const uniformSlots = f.records(at + (modern ? 160 : 144), 2, p => f.data.readUInt16LE(p));
  if (uniformNames.length !== uniformSlots.length) throw Error('Shader uniform name and parameter counts disagree');
  const loose = f.records(at + (modern ? 120 : 104), 24, p => ({ baseIndex: f.data.readUInt16LE(p), size: f.data.readUInt16LE(p + 2),
    parameters: f.records(p + 8, 4, q => ({ baseIndex: f.data.readUInt16LE(q), size: f.data.readUInt16LE(q + 2) })) }));
  const vfPointerAt = at + (modern ? 232 : 216), vf = f.pointer(vfPointerAt);
  const materialBase = modern ? 224 : 208;
  return { ...shader, uniformBuffers: uniformNames.map((nameHash, i) => ({ nameHash, baseIndex: uniformSlots[i] })),
    parameterMap: { uniformBuffers: pairs(modern ? 72 : 56), textureSamplers: pairs(modern ? 88 : 72), srvs: pairs(modern ? 104 : 88), looseParameterBuffers: loose },
    // MaterialCollection<N> slots (FMaterialShader::ParameterCollectionUniformBuffers), 65535 when unbound.
    parameterCollectionSlots: f.records(at + materialBase - 16, 2, p => f.data.readUInt16LE(p)),
    materialUniformSlot: f.data.readUInt16LE(at + materialBase), passUniformSlot: f.data.readUInt16LE(at + materialBase + 16),
    vertexFactoryParameters: vf.frozen ? { offset: vf.target, typeDependencyIndex: modern ? f.data.readUInt32LE(vfPointerAt + 4) : null } : null };
}

/** Keep the native hash buckets and filter their linked lists. This preserves
 * the engine's hash function without guessing it from hashed type names. */
function filterShaderHashTable(f, writer, mapAt, selectedIndices) {
  const mask = f.data.readUInt32LE(mapAt + 16), count = f.data.readUInt32LE(mapAt + 20);
  if (mask > 0xfffff || ((mask + 1) & mask) || count > 1000000) throw Error('Invalid native material shader hash table');
  const headsAt = f.pointer(mapAt), nextAt = f.pointer(mapAt + 8);
  f.bytesAt(headsAt.target, (mask + 1) * 4); f.bytesAt(nextAt.target, count * 4);
  const selected = new Map(selectedIndices.map((n, i) => [n, i]));
  if (selected.size !== selectedIndices.length || selectedIndices.some(n => !Number.isInteger(n) || n < 0 || n >= count)) throw Error('Invalid material shader selection');
  const heads = Array(mask + 1).fill(NONE), next = Array(selectedIndices.length).fill(NONE), visited = new Set();
  for (let bucket = 0; bucket <= mask; bucket++) {
    let old = f.data.readUInt32LE(headsAt.target + bucket * 4), previous = NONE;
    while (old !== NONE) {
      if (old >= count || visited.has(old)) throw Error('Native material shader hash chain is invalid');
      visited.add(old);
      if (selected.has(old)) {
        const index = selected.get(old);
        if (previous === NONE) heads[bucket] = index; else next[previous] = index;
        previous = index;
      }
      old = f.data.readUInt32LE(nextAt.target + old * 4);
    }
  }
  if (visited.size !== count) throw Error('Native material shader hash table omits shader indices');
  const writeWords = words => { const p = writer.reserve(words.length * 4, 4); words.forEach((word, i) => writer.data.writeUInt32LE(word, p + i * 4)); return p; };
  writer.pointer(mapAt, writeWords(heads)); writer.pointer(mapAt + 8, writeWords(next));
  writer.data.writeUInt32LE(mask, mapAt + 16); writer.data.writeUInt32LE(next.length, mapAt + 20);
  return { mask, heads, next };
}

/** `shaderTypes`, when given, limits the bridge to the shader types the target
 * renderer actually requests for this material (for instance the base pass
 * without static lighting); every other source and native type is left out. */
function planMaterialBridge(sourceResource, targetResource, vertexFactoryTypes, shaderTypes = null) {
  if (sourceResource.format !== 'fn17' || targetResource.format !== 'fn13') throw Error('Material bridge requires measured fn17 source and fn13 template');
  if (!Array.isArray(vertexFactoryTypes) || !vertexFactoryTypes.length) throw Error('Select explicit vertex factory types for the material bridge');
  if (shaderTypes !== null && (!Array.isArray(shaderTypes) || !shaderTypes.length || shaderTypes.some(t => !/^[a-f0-9]{16}$/.test(t)))) throw Error('Selected shader types must be explicit type hashes');
  const source = decodeShaderObjects(sourceResource), target = decodeShaderObjects(targetResource);
  const wanted = new Set(vertexFactoryTypes), sourceByKey = new Map(source.shaders.map(s => [shaderKey(s), s]));
  const ported = type => !shaderTypes || shaderTypes.includes(type);
  const maps = vertexFactoryTypes.map(type => {
    const from = source.meshMaps.find(m => m.vertexFactoryType === type), to = target.meshMaps.find(m => m.vertexFactoryType === type);
    if (!from || !to) throw Error('Vertex factory is absent from source or native template: ' + type);
    // 17.40 also groups some stages into FShaderPipeline objects. The output keeps no pipeline (the native list is
    // written empty below), so the 13.40 renderer binds the individual shaders, which every selected type has.
    if (new Set(from.shaderTypes).size !== from.shaderTypes.length || new Set(to.shaderTypes).size !== to.shaderTypes.length || from.permutations.some(n => n !== 0) || to.permutations.some(n => n !== 0)) throw Error('This material bridge requires one default permutation per shader type');
    const sourceTypes = from.shaderTypes.filter(ported);
    if (shaderTypes && sourceTypes.length !== shaderTypes.length) throw Error('Selected shader types are absent from the source vertex factory ' + type);
    const selected = to.shaderTypes.map((type, i) => ({ shader: target.shaders.find(s => s.offset === to.shaderOffsets[i]), source: sourceByKey.get(`${to.vertexFactoryType}:${type}`), index: i })).filter(p => p.source && ported(p.shader.type));
    if (selected.length !== sourceTypes.length || selected.some(p => p.source.frequency !== p.shader.frequency || p.source.frequency > 4)) throw Error('Source shader types/frequencies are not fully represented by native template');
    return { vertexFactoryType: type, source: from, target: to, shaders: selected.map(p => ({ index: p.index, source: decodeShaderCpuBindings(sourceResource, p.source), target: decodeShaderCpuBindings(targetResource, p.shader) })),
      removedNativeTypes: to.shaderTypes.filter(type => !sourceTypes.includes(type)), removedSourceTypes: from.shaderTypes.filter(type => !ported(type)), ignoredSourcePipelines: from.pipelineOffsets.length };
  });
  if (wanted.size !== vertexFactoryTypes.length) throw Error('Duplicate vertex factory selection');
  return { maps, removedNativeFactories: target.meshMaps.filter(m => !wanted.has(m.vertexFactoryType)).map(m => m.vertexFactoryType),
    runtimeCompatible: false, limitation: 'Native renderer may request additional shader types; GPU compilation does not establish runtime compatibility.' };
}

/** The renderer binds the uniform buffer of the collection listed N-th in the material's own uniform expressions
 * to its shader objects' slot N (FMaterialShader::ParameterCollectionUniformBuffers). The ported material lists
 * the source's collections, each 17.40 StateId replaced by the 13.40 one (`stateIds`, source → target); the
 * native shader objects it reuses only need a slot for each index (`slotCounts`: theirs), whichever collection
 * their own master read there — each translated program is bound to that slot (lib/shader-port.js). */
function mapParameterCollections(source, stateIds = {}, slotCounts = []) {
  const mapped = source.parameterCollections.map(id => {
    if (!Object.hasOwn(stateIds, id)) throw Error('Missing the 13.40 StateId of parameter collection ' + id);
    return stateIds[id];
  });
  const fewest = Math.min(...slotCounts);
  if (slotCounts.length && fewest < mapped.length) throw Error(`The native template's shader objects have ${fewest} parameter collection slots, the source reads ${mapped.length} collections`);
  return mapped;
}

/** Reuse native13 shader objects and their CPU-side bindings byte for byte.
 * The caller must remap original GPU programs to those bindings and provide
 * their final resource-map indices; no approximate shader is substituted. */
function transplantMaterial13({ sourceResource, targetResource, nameHashes, codeIndices, vertexFactoryTypes, shaderTypes = null, preshaderTextureSizes = {}, parameterCollections = {} }) {
  const plan = planMaterialBridge(sourceResource, targetResource, vertexFactoryTypes, shaderTypes), native = new FrozenReader(targetResource);
  if (!codeIndices || typeof codeIndices !== 'object') throw Error('Supply explicit source-to-output shader resource indices');
  const writer = new FrozenWriter(); writer.data = Buffer.alloc(Math.max(4096, targetResource.frozen.length * 2));
  targetResource.frozen.copy(writer.data); writer.end = targetResource.frozen.length;
  // Texture-name operand layouts changed between these engine builds. Resolve
  // only explicitly verified fixed texture sizes to equivalent native constants;
  // keep the arithmetic bytes and parameter ordering from the original VM.
  const preshaders = foldPreshaderTextures13(decodeUniformExpressions(sourceResource), preshaderTextureSizes);
  const slotCounts = plan.maps.flatMap(map => map.shaders.map(s => s.target.parameterCollectionSlots.length));
  const uniforms = { ...preshaders.value, parameterCollections: mapParameterCollections(preshaders.value, parameterCollections, slotCounts) };
  const uniformReport = writeUniformExpressions13(writer, uniforms, nameHashes);
  // The unsupported families must also be empty in the template. Otherwise
  // leaving their old pointers would silently retain template expressions.
  for (const offset of [256, 304]) writer.data.fill(0, offset, offset + 16);
  writer.array(96, plan.maps.length, 8, (p, i) => writer.pointer(p, plan.maps[i].target.offset));
  for (const map of plan.maps) {
    const at = map.target.offset, selected = map.shaders;
    filterShaderHashTable(native, writer, at, selected.map(p => p.index));
    writer.array(at + 24, selected.length, 8, (p, i) => writer.data.writeBigUInt64LE(BigInt('0x' + selected[i].target.type), p));
    writer.array(at + 40, selected.length, 4, (p, i) => writer.data.writeInt32LE(map.target.permutations[selected[i].index], p));
    writer.array(at + 56, selected.length, 8, (p, i) => writer.pointer(p, selected[i].target.offset));
    writer.array(at + 72, 0, 8, () => {});
    for (const shader of selected) {
      const outputIndex = codeIndices[shader.source.resourceIndex];
      if (!Number.isSafeInteger(outputIndex) || outputIndex < 0 || outputIndex > 0x7fffffff) throw Error('Missing output shader resource index: ' + shader.source.resourceIndex);
      writer.data.writeInt32LE(outputIndex, shader.target.offset + 180);
      writer.data.writeUInt32LE(shader.source.instructions, shader.target.offset + 184);
    }
  }
  const resource = { ...targetResource, frozen: writer.finish(), shaderMapId: sourceResource.shaderMapId,
    resourceHash: sourceResource.resourceHash, namePatches: [...targetResource.namePatches], vtablePatches: [...targetResource.vtablePatches] };
  const decoded = decodeShaderObjects(resource);
  if (decoded.meshMaps.length !== plan.maps.length || decoded.shaders.length !== plan.maps.reduce((n, m) => n + m.shaders.length, 0)) throw Error('Output material shader graph validation failed');
  return { resource, plan, uniformReport: { ...uniformReport, preshaderBytecodePreserved: preshaders.report.folded.length === 0, preshaderConversion: preshaders.report }, runtimeCompatible: false };
}

/** Narrow native13 envelope writer. Hashed-string uniform parameters need no
 * FName patches. Refuse other cases instead of inventing FString hashes. */
function encodeMaterialResources13(resources) {
  const parts = [], u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; }, u64 = h => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt('0x' + h), 0); return b; };
  const digest = h => { if (!/^[0-9a-f]{40}$/i.test(h)) throw Error('Invalid material SHA1'); return Buffer.from(h, 'hex'); };
  for (const r of resources) {
    if (r.format !== 'fn13' || r.namePatches.length || r.vtablePatches.length || !r.sharedCode) throw Error('Native envelope writer requires fn13 shared code without proxy name/vtable patches');
    const pointerTable = r.pointerTable, deps = r.typeDependencies;
    parts.push(Buffer.concat([u32(1), u32(1), u32(r.qualityLevel), u32(r.featureLevel), digest(r.shaderMapId),
      u32(r.targetLayout.maxFieldAlignment), u32(r.targetLayout.flags), u32(r.frozen.length), r.frozen, u32(0), u32(0),
      u32(pointerTable.shaderTypes.length), u32(pointerTable.vertexFactories.length), ...pointerTable.shaderTypes.map(u64), ...pointerTable.vertexFactories.map(u64),
      u32(deps.length), ...deps.flatMap(d => [u64(d.typeHash), u32(d.size), digest(d.layoutHash)]), u32(1), digest(r.resourceHash)]));
  }
  let offset = 0;
  const locations = resources.flatMap((r, i) => { const p = [u32(offset), Buffer.from([r.featureLevel, r.qualityLevel])]; offset += parts[i].length; return p; });
  return Buffer.concat([u32(resources.length), u32(0), u32(resources.length), ...locations, u32(offset), ...parts]);
}
module.exports = { decodeShaderCpuBindings, filterShaderHashTable, planMaterialBridge, transplantMaterial13, encodeMaterialResources13 };
