'use strict';
// Split a normalized cooked LOD into 13.40 Mac's 75-bone draw sections. Vertex attributes and weights are copied exactly.
const { Cursor } = require('../unversioned');
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
function count(c, limit = 1 << 26) { const n = c.i32(); if (n < 0 || n > limit) throw Error('Invalid bone-palette array count'); return n; }
function bulk(c) { const stride = count(c, 65536), n = count(c); return { stride, n, data: c.take(stride * n) }; }
function readPayload(data, hasColors = false) {
  const c = new Cursor(data, []), p = { indexHeader: c.take(3), indices: bulk(c), positionHeader: c.take(8), positions: bulk(c), vertexHeader: c.take(18), tangents: bulk(c), uvs: bulk(c), weightStrip: c.take(2) };
  p.weightHeader = Array.from({ length: 5 }, () => c.u32()); p.weights = bulk(c); p.lookupHeader = c.take(6); p.lookup = bulk(c);
  if (hasColors) {
    p.colorHeader = c.take(10);
    p.colors = bulk(c);
  }
  p.profiles = Array.from({ length: count(c, 1024) }, () => {
    const name = c.take(8), ids = c.take(count(c)), weights = c.take(count(c)), influences = c.u8();
    const pairs = new Map(Array.from({ length: count(c) }, () => [c.u32(), c.u32()]));
    return { name, ids, weights, influences, pairs };
  });
  if (c.at !== data.length) throw Error('Unconverted bone-palette payload');
  return p;
}
function readSection(data) {
  const c = new Cursor(data, []), header = c.take(24);
  if (c.i32()) throw Error('Bone-palette splitting does not support cloth');
  const bones = Array.from({ length: count(c, 65536) }, () => c.u16()), vertices = c.u32(), influences = c.i32(), clothing = c.take(22);
  const duplicates = count(c), duplicateData = c.take(duplicates * 4), duplicateIndices = count(c), duplicateIndexData = c.take(duplicateIndices * 8), disabled = c.take(4);
  if (c.at !== data.length) throw Error('Unconverted bone-palette section');
  return { header, bones, vertices, influences, clothing, disabled, duplicates, duplicateData, duplicateIndices, duplicateIndexData, baseIndex: header.readUInt32LE(4), triangles: header.readUInt32LE(8), baseVertex: header.readUInt32LE(20) };
}

// Mac SM5 initializes both GPU buffers for every section, including sections with no overlaps.
function restoreDuplicateBuffers(sections, data, hasColors) {
  let positions;
  return sections.map(section => {
    const { baseVertex, vertices, duplicates, duplicateIndices } = readSection(section);
    if (duplicates && duplicateIndices === vertices) return section;
    positions ??= readPayload(data, hasColors).positions;
    if (positions.stride !== 12 || !vertices || baseVertex + vertices > positions.n)
      throw Error('Invalid vertex positions for the section overlap buffers');
    const byPosition = new Map(), groups = [];
    for (let vertex = 0; vertex < vertices; vertex++) {
      const at = (baseVertex + vertex) * positions.stride;
      const key = positions.data.subarray(at, at + positions.stride).toString('hex');
      let group = byPosition.get(key);
      if (!group) byPosition.set(key, group = []);
      group.push(vertex);
      groups.push(group);
    }
    const indices = Buffer.alloc(vertices * 8), overlaps = [];
    for (const [vertex, group] of groups.entries()) {
      indices.writeUInt32LE(group.length - 1, vertex * 8);
      indices.writeUInt32LE(overlaps.length, vertex * 8 + 4);
      for (const other of group) if (other !== vertex) overlaps.push(i32(other));
    }
    if (!overlaps.length) overlaps.push(i32(0));
    const end = section.length - 12 - duplicates * 4 - duplicateIndices * 8;
    return Buffer.concat([section.subarray(0, end), i32(overlaps.length), ...overlaps,
      i32(vertices), indices, section.subarray(-4)]);
  });
}
function limitBones(sections, data, limit = 75, hasColors = false, eyelashSlots = new Map()) {
  const source = sections.map(readSection);
  if (!eyelashSlots.size && source.every(s => s.bones.length <= limit)) return { sections, data, maxBones: Math.max(...source.map(s => s.bones.length)), split: false };
  const p = readPayload(data, hasColors), [variable, influences, , vertices, index16] = p.weightHeader;
  if (variable || index16 || !influences || influences > 8 || p.weights.stride !== 1 || p.weights.n !== vertices * influences * 2 || p.lookup.n)
    throw Error('Unsupported skin weights for bone-palette splitting');
  const texcoords = p.vertexHeader.readUInt32LE(2);
  if (p.positions.n !== vertices || p.tangents.n !== vertices || p.uvs.n !== vertices * texcoords ||
      (p.colors && p.colors.n !== vertices) || ![2, 4].includes(p.indices.stride))
    throw Error('Mismatched vertex buffers for bone-palette splitting');
  for (const profile of p.profiles) {
    if (!profile.influences || profile.ids.length !== profile.weights.length || profile.ids.length % profile.influences)
      throw Error('Invalid alternate skin weights for bone-palette splitting');
    for (const [vertex, offset] of profile.pairs) if (vertex >= vertices || (offset + 1) * profile.influences > profile.ids.length)
      throw Error('Alternate skin weight offset is outside its buffer');
  }
  const indices = Array.from({ length: p.indices.n }, (_, i) => p.indices.stride === 2 ? p.indices.data.readUInt16LE(i * 2) : p.indices.data.readUInt32LE(i * 4));
  const groups = [];
  for (const s of source) {
    if (s.duplicateIndices && s.duplicateIndices !== s.vertices) throw Error('Duplicate-vertex map does not cover its section');
    if (s.baseIndex + s.triangles * 3 > indices.length || s.baseVertex + s.vertices > vertices) throw Error('Render section is outside its vertex/index buffer');
    const vertexBones = new Map();
    function bonesOf(vertex) {
      if (vertex < s.baseVertex || vertex >= s.baseVertex + s.vertices) throw Error('Triangle references a vertex outside its section');
      if (vertexBones.has(vertex)) return vertexBones.get(vertex);
      const used = new Set(), add = bone => { if (bone >= s.bones.length) throw Error('Skin weight references an unknown section bone'); used.add(bone); };
      const at = vertex * influences * 2;
      for (let i = 0; i < influences; i++) if (p.weights.data[at + influences + i]) add(p.weights.data[at + i]);
      for (const profile of p.profiles) if (profile.pairs.has(vertex)) {
        const offset = profile.pairs.get(vertex) * profile.influences;
        for (let i = 0; i < profile.influences; i++) if (profile.weights[offset + i]) add(profile.ids[offset + i]);
      }
      vertexBones.set(vertex, used); return used;
    }
    // Eye_Parent_2023 shares one draw between the eyeballs and the masked lash cards.
    // Partition before remapping vertices so weights, overlaps and morph indices follow each draw.
    const material = s.header.readUInt16LE(2), lash = eyelashSlots.get(material);
    if (lash !== undefined && p.colors?.stride !== 4) throw Error('Missing eye vertex colors');
    const draws = new Map();
    for (let at = s.baseIndex; at < s.baseIndex + s.triangles * 3; at += 3) {
      const triangle = indices.slice(at, at + 3), used = new Set(triangle.flatMap(v => [...bonesOf(v)]));
      let slot = material;
      if (lash !== undefined) {
        const green = triangle.map(v => p.colors.data[v * 4 + 1]);
        if (green.every(g => g === 255)) slot = lash;
        else if (!green.every(g => g === 0)) throw Error('Ambiguous eyelash triangle');
      }
      if (used.size > limit) throw Error('One triangle exceeds the Mac bone palette limit');
      let group = draws.get(slot);
      if (!group || new Set([...group.bones, ...used]).size > limit) {
        group = { source: s, slot, bones: new Set(), triangles: [] };
        draws.set(slot, group);
        groups.push(group);
      }
      for (const bone of used) group.bones.add(bone); group.triangles.push(triangle);
    }
  }
  const copies = [], newIndices = [], newSections = [];
  for (const group of groups) {
    const s = group.source, palette = [...group.bones].sort((a, b) => a - b), remap = new Map(palette.map((b, i) => [b, i]));
    if (!palette.length) palette.push(0); // A zero-weight vertex still needs a valid zero bone index.
    const header = Buffer.from(s.header), baseVertex = copies.length, start = newIndices.length, mappedVertices = new Map();
    for (const triangle of group.triangles) for (const vertex of triangle) {
      if (!mappedVertices.has(vertex)) { mappedVertices.set(vertex, copies.length); copies.push({ vertex, remap }); }
      newIndices.push(mappedVertices.get(vertex));
    }
    header.writeUInt16LE(group.slot, 2);
    header.writeUInt32LE(start, 4); header.writeUInt32LE(group.triangles.length, 8); header.writeUInt32LE(baseVertex, 20);
    const boneMap = Buffer.alloc(palette.length * 2); palette.forEach((b, i) => boneMap.writeUInt16LE(s.bones[b], i * 2));
    const duplicateData = [], duplicateMap = [];
    if (s.duplicateIndices) for (const [vertex] of mappedVertices) {
      const local = vertex - s.baseVertex, length = s.duplicateIndexData.readUInt32LE(local * 8), offset = s.duplicateIndexData.readUInt32LE(local * 8 + 4), begin = duplicateData.length;
      if (offset + length > s.duplicates) throw Error('Duplicate-vertex span is outside its array');
      for (let j = 0; j < length; j++) {
        const other = s.duplicateData.readUInt32LE((offset + j) * 4);
        if (other >= s.vertices) throw Error('Duplicate vertex is outside its section');
        const mapped = mappedVertices.get(other + s.baseVertex);
        if (mapped !== undefined) duplicateData.push(i32(mapped - baseVertex));
      }
      duplicateMap.push(i32(duplicateData.length - begin), i32(begin));
    }
    newSections.push(Buffer.concat([header, i32(0), i32(palette.length), boneMap, i32(copies.length - baseVertex), i32(s.influences), s.clothing,
      i32(duplicateData.length), ...duplicateData, i32(duplicateMap.length / 2), ...duplicateMap, s.disabled]));
  }
  const copy = (buffer, stride) => Buffer.concat(copies.map(({ vertex }) => buffer.subarray(vertex * stride, (vertex + 1) * stride)));
  const writeBulk = (stride, bytes) => Buffer.concat([i32(stride), i32(bytes.length / stride), bytes]);
  const indexStride = copies.length > 65536 ? 4 : 2, indexBytes = Buffer.alloc(newIndices.length * indexStride);
  newIndices.forEach((v, i) => indexStride === 2 ? indexBytes.writeUInt16LE(v, i * 2) : indexBytes.writeUInt32LE(v, i * 4));
  const indexHeader = Buffer.from(p.indexHeader); indexHeader[2] = indexStride;
  const positionHeader = Buffer.from(p.positionHeader); positionHeader.writeUInt32LE(copies.length, 4);
  const vertexHeader = Buffer.from(p.vertexHeader); vertexHeader.writeUInt32LE(copies.length, 6);
  const colorData = [];
  if (p.colors) {
    const header = Buffer.from(p.colorHeader);
    header.writeUInt32LE(copies.length, 6);
    colorData.push(header, writeBulk(p.colors.stride, copy(p.colors.data, p.colors.stride)));
  }
  const weights = Buffer.alloc(copies.length * influences * 2);
  function remapWeights(ids, values, remap) {
    return Buffer.from(ids.map((bone, i) => {
      if (!values[i]) return 0;
      if (!remap.has(bone)) throw Error('Bone was omitted from its draw palette');
      return remap.get(bone);
    }));
  }
  copies.forEach(({ vertex, remap }, i) => {
    const at = vertex * influences * 2, values = p.weights.data.subarray(at + influences, at + influences * 2);
    remapWeights(p.weights.data.subarray(at, at + influences), values, remap).copy(weights, i * influences * 2);
    values.copy(weights, i * influences * 2 + influences);
  });
  const profiles = p.profiles.map(profile => {
    const ids = [], values = [], pairs = [], entries = new Map();
    copies.forEach(({ vertex, remap }, index) => {
      if (!profile.pairs.has(vertex)) return;
      const offset = profile.pairs.get(vertex) * profile.influences, value = profile.weights.subarray(offset, offset + profile.influences);
      const bones = remapWeights(profile.ids.subarray(offset, offset + profile.influences), value, remap), key = bones.toString('hex') + ':' + value.toString('hex');
      if (!entries.has(key)) { entries.set(key, entries.size); ids.push(bones); values.push(value); }
      pairs.push(i32(index), i32(entries.get(key)));
    });
    const boneData = Buffer.concat(ids), weightData = Buffer.concat(values);
    return Buffer.concat([profile.name, i32(boneData.length), boneData, i32(weightData.length), weightData, Buffer.from([profile.influences]), i32(pairs.length / 2), ...pairs]);
  });
  const result = Buffer.concat([
    indexHeader, writeBulk(indexStride, indexBytes), positionHeader, writeBulk(p.positions.stride, copy(p.positions.data, p.positions.stride)),
    vertexHeader, writeBulk(p.tangents.stride, copy(p.tangents.data, p.tangents.stride)), writeBulk(p.uvs.stride, copy(p.uvs.data, p.uvs.stride * texcoords)),
    p.weightStrip, i32(0), i32(influences), i32(copies.length * influences), i32(copies.length), i32(0), writeBulk(1, weights),
    p.lookupHeader, writeBulk(p.lookup.stride, p.lookup.data), ...colorData, i32(profiles.length), ...profiles,
  ]);
  return { sections: newSections, data: result, vertices: copies.length, sourceVertices: copies.map(copy => copy.vertex),
    maxBones: Math.max(...groups.map(g => g.bones.size)), split: true };
}
function writePayload(p) {
  const bulk = ({ stride, data }) => Buffer.concat([i32(stride), i32(data.length ? data.length / stride : 0), data]);
  const profiles = p.profiles.map(({ name, ids, weights, influences, pairs }) => Buffer.concat([
    name, i32(ids.length), ids, i32(weights.length), weights, Buffer.from([influences]), i32(pairs.size),
    ...Array.from(pairs, ([vertex, track]) => Buffer.concat([i32(vertex), i32(track)])),
  ]));
  return Buffer.concat([
    p.indexHeader, bulk(p.indices), p.positionHeader, bulk(p.positions),
    p.vertexHeader, bulk(p.tangents), bulk(p.uvs), p.weightStrip, ...p.weightHeader.map(i32),
    bulk(p.weights), p.lookupHeader, bulk(p.lookup), ...(p.colors ? [p.colorHeader, bulk(p.colors)] : []),
    i32(profiles.length), ...profiles,
  ]);
}
module.exports = { readPayload, readSection, limitBones, restoreDuplicateBuffers, writePayload };
