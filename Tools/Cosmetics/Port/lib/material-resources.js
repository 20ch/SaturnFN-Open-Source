'use strict';
// Fortnite 13/17 material-resource framing. Profile differences are measured
// from the two builds; they do not follow the engine marketing version alone.
// Structure reference: CUE4Parse MaterialResourceTypes/FMemoryImageArchive.
const profiles = {
  fn13: { imageLayout: false, dependenciesFirst: false, minimalNames: false, pointer32: false, rootSize: 420, shaderBaseSize: 188, bindingsSize: 56 },
  fn17: { imageLayout: true, dependenciesFirst: true, minimalNames: true, pointer32: true, rootSize: 508, shaderBaseSize: 204, bindingsSize: 72 },
  fn43: { imageLayout: true, dependenciesFirst: true, minimalNames: true },
};
class Reader {
  constructor(data, at = 0, end = data.length) { this.data = data; this.at = at; this.end = end; }
  bytes(n) { if (!Number.isSafeInteger(n) || n < 0 || this.at + n > this.end) throw Error('Truncated material resource'); const b = this.data.subarray(this.at, this.at + n); this.at += n; return b; }
  u8() { return this.bytes(1)[0]; }
  u32() { return this.bytes(4).readUInt32LE(); }
  i32() { return this.bytes(4).readInt32LE(); }
  u64() { return this.bytes(8).readBigUInt64LE(); }
  count(max = 1000000) { const n = this.i32(); if (n < 0 || n > max) throw Error('Invalid material resource count'); return n; }
  string() { const n = this.i32(); if (Math.abs(n) > 65536) throw Error('Invalid material name length'); const b = this.bytes(Math.abs(n) * (n < 0 ? 2 : 1)); return n ? b.toString(n < 0 ? 'utf16le' : 'utf8', 0, b.length - (n < 0 ? 2 : 1)) : ''; }
  bool() { const n = this.u32(); if (n > 1) throw Error('Invalid material resource boolean'); return !!n; }
}
function layout(r) { return { maxFieldAlignment: r.u32(), flags: r.u32() }; }
function pointers(r) {
  const shaderCount = r.count(), vertexCount = r.count();
  return { shaderTypes: Array.from({ length: shaderCount }, () => r.u64().toString(16).padStart(16, '0')), vertexFactories: Array.from({ length: vertexCount }, () => r.u64().toString(16).padStart(16, '0')) };
}
function dependencies(r) { return Array.from({ length: r.count() }, () => ({ typeHash: r.u64().toString(16).padStart(16, '0'), size: r.u32(), layoutHash: r.bytes(20).toString('hex') })); }
function patches(r, names, imageSize, profile) {
  const vtables = r.count(), scriptNames = r.count(), minimalNames = profile.minimalNames ? r.count() : 0;
  const vtablePatches = Array.from({ length: vtables }, () => ({ typeHash: r.u64().toString(16), patches: Array.from({ length: r.count() }, () => ({ vtableOffset: r.i32(), offset: r.i32() })) }));
  const namePatches = [];
  for (const [n, width] of [[scriptNames, 12], [minimalNames, 8]]) for (let i = 0; i < n; i++) {
    const index = r.i32(), number = r.u32(); if (index < 0 || index >= names.length) throw Error('Invalid material proxy name index');
    const value = names[index] + (number ? '_' + (number - 1) : '');
    for (let j = r.count(); j--;) { const offset = r.u32(); if (offset + width > imageSize) throw Error('Material name patch exceeds frozen image'); namePatches.push({ offset, width, name: value }); }
  }
  return { vtablePatches, namePatches };
}
function readMaterialResources(buffer, offset, { format, end = buffer.length } = {}) {
  const profile = profiles[format]; if (!['fn13', 'fn17'].includes(format)) throw Error('Choose explicit fn13 or fn17 material profile');
  const r = new Reader(buffer, offset, end), count = r.count(1000), names = [];
  for (let n = r.count(100000); n--;) { names.push(r.string()); r.u32(); }
  const locations = Array.from({ length: r.count(1000) }, () => ({ offset: r.u32(), featureLevel: r.u8(), qualityLevel: r.u8() }));
  const size = r.u32(), start = r.at;
  if (locations.length !== count || start + size > end || (count && locations[0].offset !== 0)) throw Error('Material resource table bounds disagree');
  const resources = locations.map((loc, index) => {
    const at = start + loc.offset, stop = start + (locations[index + 1]?.offset ?? size), q = new Reader(buffer, at, stop);
    const cooked = q.bool(); if (!cooked) throw Error('Expected cooked material resource');
    const valid = q.bool(); if (!valid) throw Error('Material resource has no valid shader map');
    const qualityLevel = q.u32(), featureLevel = q.u32(), shaderMapId = q.bytes(20).toString('hex'), targetLayout = layout(q);
    if (qualityLevel !== loc.qualityLevel || featureLevel !== loc.featureLevel) throw Error('Resource location feature/quality mismatch');
    const imageLayout = profile.imageLayout ? layout(q) : null, frozenSize = q.u32(), frozenOffset = q.at, frozen = q.bytes(frozenSize);
    let typeDependencies, pointerTable, fixups;
    if (profile.dependenciesFirst) { typeDependencies = dependencies(q); pointerTable = pointers(q); fixups = patches(q, names, frozenSize, profile); }
    else { fixups = patches(q, names, frozenSize, profile); pointerTable = pointers(q); typeDependencies = dependencies(q); }
    const sharedCode = q.bool(); if (!sharedCode) throw Error('Inline shader code resource is not supported by this narrow reader');
    const platform = profile.imageLayout ? q.u8() : undefined, resourceHash = q.bytes(20).toString('hex');
    if (q.at !== stop) throw Error('Material resource has an unparsed native tail');
    return { index, format, offset: at, size: stop - at, qualityLevel, featureLevel, shaderMapId, targetLayout, imageLayout, frozenOffset, frozen, typeDependencies, pointerTable, ...fixups, sharedCode, platform, resourceHash };
  });
  return { format, offset, start, size, end: start + size, names, locations, resources };
}

/** 43.11 places the material map ID after the memory image and uses 64-bit archive IDs.
 * The name map and location spans make the resource boundaries independently checkable. */
function readMaterialResources43(buffer, propertiesEnd, end = buffer.length) {
  const firstName = Buffer.from('FMaterialShaderMapContent\0');
  const nameAt = buffer.indexOf(firstName, propertiesEnd);
  if (nameAt < 0 || nameAt + firstName.length > end) return [];
  if (nameAt < propertiesEnd + 8 || buffer.readInt32LE(nameAt - 4) !== firstName.length)
    throw Error('Unexpected first 43.11 material resource name');
  const r = new Reader(buffer, nameAt - 8, end);
  const names = Array.from({ length: r.count(4096) }, () => {
    const name = r.string();
    r.u32();
    if (!name) throw Error('Empty 43.11 material resource name');
    return name;
  });
  const locations = Array.from({ length: r.count(64) }, () => ({ offset: r.u32(), featureLevel: r.u8(), qualityLevel: r.u8() }));
  const size = r.u32(), start = r.at;
  if (!locations.length || locations[0].offset !== 0 || start + size > end || locations.some((loc, i) =>
    loc.offset >= size || (i > 0 && loc.offset <= locations[i - 1].offset))) throw Error('Invalid 43.11 material resource locations');
  const proxyName = q => {
    const index = q.i32(), number = q.u32();
    if (!names[index]) throw Error('Invalid 43.11 material resource name index');
    return names[index] + (number ? '_' + (number - 1) : '');
  };
  return locations.map(({ offset, featureLevel, qualityLevel }, index) => {
    const at = start + offset, stop = start + (locations[index + 1]?.offset ?? size), q = new Reader(buffer, at, stop);
    if (!q.bool() || !q.bool()) throw Error('Expected a cooked 43.11 material shader map');
    const imageLayout = layout(q), frozenSize = q.u32(), frozenOffset = q.at, frozen = q.bytes(frozenSize);
    const typeDependencies = Array.from({ length: q.count(4096) }, () => ({ name: proxyName(q), size: q.u32(), layoutHash: q.bytes(20).toString('hex') }));
    const pointerTable = pointers(q), fixups = patches(q, names, frozenSize, profiles.fn43);
    if (!q.bool()) throw Error('Inline 43.11 material shader code is unsupported');
    const platform = proxyName(q), resourceHash = q.bytes(8).toString('hex');
    if (q.u8() !== qualityLevel || q.u32() !== featureLevel) throw Error('43.11 shader map feature or quality disagrees with its location');
    const shaderMapId = q.bytes(8).toString('hex'), targetLayout = layout(q);
    if (q.at !== stop) throw Error('43.11 material resource has an unparsed native tail');
    return { format: 'fn43', index, offset: at, size: stop - at, qualityLevel, featureLevel, shaderMapId, targetLayout,
      imageLayout, frozenOffset, frozen, typeDependencies, pointerTable, ...fixups, sharedCode: true, platform, resourceHash };
  });
}
const align = (n, a = 8) => Math.ceil(n / a) * a;
class FrozenReader extends Reader {
  constructor(resource, at = 0) { super(resource.frozen, at); this.resource = resource; this.profile = profiles[resource.format]; this.names = new Map(resource.namePatches.map(n => [n.offset, n])); }
  pointer(at = this.at) {
    this.bytesAt(at, 8); const packed = this.profile.pointer32 ? BigInt(this.data.readInt32LE(at)) : this.data.readBigInt64LE(at);
    const modern = this.resource.format === 'fn43';
    return { target: at + Number(packed >> (modern ? 24n : 1n)), frozen: !!(packed & 1n),
      ...(modern && { typeIndex: Number((packed >> 1n) & 0x7fffffn) - 1 }) };
  }
  bytesAt(at, n) { if (!Number.isSafeInteger(at) || at < 0 || at + n > this.end) throw Error('Frozen material pointer exceeds image bounds'); return this.data.subarray(at, at + n); }
  array(at = this.at) {
    this.bytesAt(at, 16);
    const p = this.pointer(at), num = this.data.readInt32LE(at + 8), max = this.data.readInt32LE(at + 12);
    if (num < 0 || num !== max || num > 1000000 || (num && !p.frozen)) throw Error('Invalid frozen array descriptor');
    return { descriptor: at, target: p.target, count: num };
  }
  records(at, stride, decode) { const a = this.array(at); if (a.count) this.bytesAt(a.target, a.count * stride); return Array.from({ length: a.count }, (_, i) => decode(a.target + i * stride, i)); }
  name(at) { const p = this.names.get(at); return p?.name || 'None'; }
  string(at) { const a = this.array(at); const b = this.bytesAt(a.target, a.count * 2); return a.count ? b.toString('utf16le', 0, b.length - 2) : ''; }
}
function parameterInfo(f, at) {
  if (f.resource.format === 'fn17') return { name: f.name(at), index: f.data.readInt32LE(at + 12), association: f.data[at + 16], valueAt: at + 20 };
  return { name: f.string(at + 16), nameHash: f.data.readBigUInt64LE(at).toString(16), index: f.data.readInt32LE(at + 8), association: f.data[at + 12], valueAt: at + 32 };
}
function decodeUniformExpressions(resource) {
  const f = new FrozenReader(resource), modern = resource.format === 'fn17', scalarStride = modern ? 24 : 40, vectorStride = modern ? 36 : 48, textureStride = modern ? 28 : 40;
  const preshaders = at => f.records(at, 8, p => ({ opcodeOffset: f.data.readUInt32LE(p), opcodeSize: f.data.readUInt32LE(p + 4) }));
  const parameters = (at, stride, kind) => f.records(at, stride, p => {
    const info = parameterInfo(f, p), v = info.valueAt; delete info.valueAt;
    return { ...info, ...(kind === 'scalar' ? { value: f.data.readFloatLE(v) } : kind === 'vector' ? { value: Array.from({ length: 4 }, (_, i) => f.data.readFloatLE(v + i * 4)) } : { textureIndex: f.data.readInt32LE(v), samplerSource: f.data[v + 4], virtualTextureLayer: f.data[v + 5] }) };
  });
  const bytecode = f.array(288), resourcesAt = modern ? 352 : 344, bufferNameAt = modern ? 456 : 368, hashAt = modern ? 472 : 384;
  const resources = f.records(resourcesAt, 4, p => ({ memberOffset: f.data.readUInt16LE(p), memberType: f.data[p + 2] }));
  const contentHashAt = modern ? 488 : 400;
  return { vectorPreshaders: preshaders(112), scalarPreshaders: preshaders(128), scalarParameters: parameters(144, scalarStride, 'scalar'), vectorParameters: parameters(160, vectorStride, 'vector'),
    textureParameters: Array.from({ length: 5 }, (_, i) => parameters(176 + i * 16, textureStride, 'texture')),
    externalTextureCount: f.array(256).count, preshaderNames: f.records(272, 12, p => f.name(p)), preshaderBytecode: f.bytesAt(bytecode.target, bytecode.count), virtualTextureStackCount: f.array(304).count,
    // StateId (FGuid) of each material parameter collection the shaders read,
    // in the order of their MaterialCollection<N> uniform buffers.
    parameterCollections: f.records(320, 16, p => f.bytesAt(p, 16).toString('hex')),
    uniformBuffer: { constantBufferSize: f.data.readUInt32LE(336), staticSlot: f.data[340], resources, name: f.string(bufferNameAt), hash: f.data.readUInt32LE(hashAt) },
    compilationFlags: Buffer.from(f.bytesAt(contentHashAt - 8, 8)), shaderContentHash: f.bytesAt(contentHashAt, 20).toString('hex'), rootSize: profiles[resource.format].rootSize };
}

// These are the reflected 43.11 layouts inside FMaterialShaderMapContent.
// The original Preshader2 bytecode follows its temporary-storage descriptor.
function decodeUniformExpressions43(resource) {
  const types = new Map(resource.typeDependencies.map(type => [type.name, type.size]));
  for (const [name, size] of [['FMaterialShaderMapContent', 640], ['FMaterialNumericParameterInfo', 28],
    ['FMaterialUniformParameterEvaluation', 6], ['FMaterialTextureParameterInfo', 26], ['FRHIUniformBufferResourceInitializer', 3]]) {
    if (types.has(name) && types.get(name) !== size) throw Error('Unsupported 43.11 layout ' + name);
  }
  const f = new FrozenReader(resource);
  const parameter = at => ({ name: f.name(at), index: f.data.readInt32LE(at + 12), association: f.data[at + 16] });
  const uniformBuffer = at => ({ name: f.string(at), constantBufferSize: f.data.readUInt32LE(at + 116),
    hash: f.data.readUInt32LE(at + 112),
    resources: f.records(at + 16, 4, p => ({ offset: f.data.readUInt16LE(p), type: f.data[p + 2] })) });
  const defaults = f.array(352), bytecode = f.array(336), preshaderVectors = f.data.readUInt32LE(304);
  const numericParameters = f.records(144, 28, at => ({ ...parameter(at), type: f.data[at + 20],
    defaultOffset: f.data.readUInt32LE(at + 24) }));
  const evaluations = f.records(112, 6, at => {
    const parameterIndex = f.data.readUInt16LE(at), componentOffset = f.data.readUInt16LE(at + 2), components = f.data.readUInt16LE(at + 4);
    if (parameterIndex >= numericParameters.length || !components || componentOffset + components > preshaderVectors * 4)
      throw Error('Invalid 43.11 material uniform evaluation');
    return { parameterIndex, byteOffset: componentOffset * 4, components };
  });
  return { numericParameters, evaluations,
    textures: Array.from({ length: 7 }, (_, i) => f.records(160 + i * 16, 28, at => ({ ...parameter(at),
      textureIndex: f.data.readInt32LE(at + 20), samplerSource: f.data[at + 24], virtualTextureLayer: f.data[at + 25] }))),
    preshader2: !!f.data[312], preshader2PreFixup: !!f.data[313], preshader2TemporarySize: f.data.readUInt16LE(314),
    preshaderVectors, preshaderBytecode: f.bytesAt(bytecode.target, bytecode.count),
    defaults: f.bytesAt(defaults.target, defaults.count),
    parameterCollections: f.records(400, 16, at => f.bytesAt(at, 16).toString('hex')),
    uniformBuffer: uniformBuffer(416),
    compactVertexUniforms: f.records(544, 152, at => ({ buffer: uniformBuffer(at), vectors: f.data.readUInt32LE(at + 144),
      copies: f.records(at + 128, 6, p => ({ sourceOffset: f.data.readUInt16LE(p),
        destinationOffset: f.data.readUInt16LE(p + 2), size: f.data.readUInt16LE(p + 4) })) })),
  };
}

function shaderMapContent(f, at = 0) {
  const ptrArray = off => f.records(off, 8, p => { const ptr = f.pointer(p); f.bytesAt(ptr.target, 1); return ptr.target; });
  return { offset: at, shaderTypes: f.records(at + 24, 8, p => f.data.readBigUInt64LE(p).toString(16).padStart(16, '0')),
    permutations: f.records(at + 40, 4, p => f.data.readInt32LE(p)), shaderOffsets: ptrArray(at + 56), pipelineOffsets: ptrArray(at + 72), platform: f.data[at + 88] };
}
function decodeShaderObjects(resource) {
  const f = new FrozenReader(resource), modern = resource.format === 'fn43';
  const typeOffset = { fn13: 160, fn17: 176, fn43: 192 }[resource.format];
  const root = shaderMapContent(f), maps = f.records(96, 8, p => {
    const at = f.pointer(p).target; return { ...shaderMapContent(f, at), vertexFactoryType: f.data.readBigUInt64LE(at + 96).toString(16).padStart(16, '0') };
  });
  const shaderNames = new Map();
  if (modern) for (const owner of [root, ...maps]) {
    f.records(owner.offset + 56, 8, p => {
      const { target, typeIndex } = f.pointer(p);
      const name = resource.typeDependencies[typeIndex]?.name;
      if (name) shaderNames.set(target, name);
    });
  }
  const decode = (at, owner) => {
    const typeAt = at + typeOffset, typeIndex = Number(f.data.readBigUInt64LE(typeAt) >> 1n), vfIndex = Number(f.data.readBigUInt64LE(typeAt + 8) >> 1n);
    const target = f.data.readUInt32LE(typeAt + 16), resourceIndex = f.data.readInt32LE(typeAt + 20);
    const instructions = modern ? 0 : f.data.readUInt32LE(typeAt + 24);
    return { offset: at, typeIndex, type: resource.pointerTable.shaderTypes[typeIndex], vertexFactoryIndex: vfIndex, vertexFactoryType: resource.pointerTable.vertexFactories[vfIndex], target, frequency: target & 15, resourceIndex, instructions, owner: owner.offset,
      ...(modern && { typeName: shaderNames.get(at) }) };
  };
  return { root, meshMaps: maps, shaders: [root, ...maps].flatMap(m => m.shaderOffsets.map(p => decode(p, m))) };
}
function compareTypeLayouts(source, target) {
  const native = new Map(target.typeDependencies.map(t => [t.typeHash, t]));
  return source.typeDependencies.map(t => ({ typeHash: t.typeHash, sourceSize: t.size, targetSize: native.get(t.typeHash)?.size ?? null, identicalLayoutHash: native.get(t.typeHash)?.layoutHash === t.layoutHash }));
}
class FrozenWriter {
  constructor(rootSize = 420) { this.data = Buffer.alloc(4096); this.end = rootSize; }
  reserve(length, alignment = 8) {
    const start = align(this.end, alignment), stop = start + length;
    if (stop > this.data.length) { const larger = Buffer.alloc(Math.max(stop, this.data.length * 2)); this.data.copy(larger); this.data = larger; }
    this.end = stop; return start;
  }
  pointer(at, target) { this.data.writeBigInt64LE((BigInt(target - at) << 1n) | 1n, at); }
  array(at, count, stride, write) {
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(stride) || stride < 1) throw Error('Invalid output frozen array');
    this.data.fill(0, at, at + 16); if (!count) return 0;
    const start = this.reserve(count * stride); this.pointer(at, start); this.data.writeInt32LE(count, at + 8); this.data.writeInt32LE(count, at + 12);
    for (let i = 0; i < count; i++) write(start + i * stride, i); return start;
  }
  string(at, value) { const bytes = Buffer.from(value + '\0', 'utf16le'), start = this.reserve(bytes.length, 2); bytes.copy(this.data, start); this.pointer(at, start); this.data.writeInt32LE(value.length + 1, at + 8); this.data.writeInt32LE(value.length + 1, at + 12); }
  finish() { return Buffer.from(this.data.subarray(0, this.end)); }
}
/** Writes the *uniform expression* portion only. Shader objects, pass bindings
 * and resource-map code remain the caller's responsibility. Name hashes must
 * come from the original cached parameter data or a verified native hash.
 * Parameter collection ids must already be the 13.40 collections' StateIds. */
function writeUniformExpressions13(writer, value, nameHashes) {
  if (value.externalTextureCount || value.virtualTextureStackCount) throw Error('This converter currently supports non-VT material uniforms without external textures only');
  if (!Array.isArray(value.parameterCollections) || value.parameterCollections.some(id => !/^[a-f0-9]{32}$/.test(id))) throw Error('Expected parameter collection StateIds');
  if (value.preshaderNames.some(n => n !== 'None')) throw Error('Named preshader patch conversion is not implemented');
  const info = (at, parameter) => {
    const hash = nameHashes[parameter.name]; if (hash === undefined) throw Error('Missing verified parameter name hash: ' + parameter.name);
    const key = typeof hash === 'bigint' ? hash : BigInt('0x' + String(hash).replace(/^0x/, ''));
    writer.data.writeBigUInt64LE(key, at); writer.data.writeInt32LE(parameter.index, at + 8); writer.data[at + 12] = parameter.association; writer.string(at + 16, parameter.name);
  };
  const preshaders = (at, entries) => writer.array(at, entries.length, 8, (p, i) => { writer.data.writeUInt32LE(entries[i].opcodeOffset, p); writer.data.writeUInt32LE(entries[i].opcodeSize, p + 4); });
  preshaders(112, value.vectorPreshaders); preshaders(128, value.scalarPreshaders);
  writer.array(144, value.scalarParameters.length, 40, (p, i) => { info(p, value.scalarParameters[i]); writer.data.writeFloatLE(value.scalarParameters[i].value, p + 32); });
  writer.array(160, value.vectorParameters.length, 48, (p, i) => { info(p, value.vectorParameters[i]); value.vectorParameters[i].value.forEach((v, n) => writer.data.writeFloatLE(v, p + 32 + n * 4)); });
  if (value.textureParameters.length !== 5) throw Error('Expected the five UE4 texture parameter families');
  value.textureParameters.forEach((parameters, family) => writer.array(176 + family * 16, parameters.length, 40, (p, i) => {
    const parameter = parameters[i]; info(p, parameter); writer.data.writeInt32LE(parameter.textureIndex, p + 32); writer.data[p + 36] = parameter.samplerSource; writer.data[p + 37] = parameter.virtualTextureLayer;
  }));
  writer.array(272, value.preshaderNames.length, 12, () => {});
  const bytes = value.preshaderBytecode; writer.array(288, bytes.length, 1, (p, i) => { writer.data[p] = bytes[i]; });
  writer.array(320, value.parameterCollections.length, 16, (p, i) => Buffer.from(value.parameterCollections[i], 'hex').copy(writer.data, p));
  const ub = value.uniformBuffer; writer.data.writeUInt32LE(ub.constantBufferSize, 336); writer.data[340] = ub.staticSlot;
  writer.array(344, ub.resources.length, 4, (p, i) => { writer.data.writeUInt16LE(ub.resources[i].memberOffset, p); writer.data[p + 2] = ub.resources[i].memberType; });
  writer.string(368, ub.name); writer.data.writeUInt32LE(ub.hash, 384);
  if (value.compilationFlags) { if (!Buffer.isBuffer(value.compilationFlags) || value.compilationFlags.length !== 8) throw Error('Invalid material compilation flags'); value.compilationFlags.copy(writer.data, 392); }
  if (!/^[a-f0-9]{40}$/i.test(value.shaderContentHash)) throw Error('Invalid material shader content hash');
  Buffer.from(value.shaderContentHash, 'hex').copy(writer.data, 400);
  return { scalarParameters: value.scalarParameters.length, vectorParameters: value.vectorParameters.length, textures: value.textureParameters.map(p => p.length), parameterCollections: value.parameterCollections, constantBufferSize: ub.constantBufferSize,
    materialLayoutHash: ub.hash, preshaderBytecodePreserved: true, shaderObjectsConverted: false, runtimeCompatible: false };
}
module.exports = { profiles, readMaterialResources, readMaterialResources43, FrozenReader, FrozenWriter, decodeUniformExpressions,
  decodeUniformExpressions43, decodeShaderObjects, compareTypeLayouts, writeUniformExpressions13 };
