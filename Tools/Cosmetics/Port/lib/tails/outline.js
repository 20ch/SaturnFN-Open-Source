'use strict';
const { readPayload, readSection, writePayload } = require('./bone-palettes');

// 13.40 cannot submit an overlay material for a skeletal mesh slot. A section with reversed
// winding gives the native renderer the back faces of the expanded surface in a separate draw.
function appendOutlines(sections, data, slots, hasColors) {
  const p = readPayload(data, hasColors);
  const count = p.positions.n, maxInfluences = p.weightHeader[1];
  const texcoords = p.vertexHeader.readUInt32LE(2);
  const sourceIndexStride = p.indices.stride, tangentStride = p.tangents.stride;
  if (p.positions.stride !== 12 || ![8, 16].includes(tangentStride) || ![2, 4].includes(sourceIndexStride) ||
      p.tangents.n !== count || p.uvs.n !== texcoords * count ||
      p.weightHeader[0] || p.weightHeader[4] || p.lookup.n || p.weights.data.length !== count * maxInfluences * 2 ||
      (p.colors && p.colors.n !== count)) throw Error('Unexpected skeletal buffers for the outline pass');

  const positionKey = vertex => p.positions.data.toString('hex', vertex * 12, vertex * 12 + 12);
  const normals = new Map();
  for (let vertex = 0; vertex < count; vertex++) {
    const offset = vertex * tangentStride + tangentStride / 2;
    const key = positionKey(vertex);
    if (!normals.has(key)) normals.set(key, [0, 0, 0]);
    const sum = normals.get(key);
    for (let axis = 0; axis < 3; axis++)
      sum[axis] += tangentStride === 8 ? p.tangents.data.readInt8(offset + axis)
        : p.tangents.data.readInt16LE(offset + axis * 2);
  }
  const newSections = [], outlineIndices = [], sourceVertices = [], outlinePositions = [];
  const readIndex = at => p.indices.data.readUIntLE(at * sourceIndexStride, sourceIndexStride);
  for (const original of sections) {
    const s = readSection(original), outline = slots.get(s.header.readUInt16LE(2));
    if (!outline || !s.triangles) continue;
    if (s.baseVertex + s.vertices > count || s.baseIndex + s.triangles * 3 > p.indices.n)
      throw Error('Outline section is outside the mesh buffers');
    const baseVertex = count + sourceVertices.length, header = Buffer.from(original);
    header.writeUInt16LE(outline.material, 2);
    header.writeUInt32LE(p.indices.n + outlineIndices.length, 4);
    header.writeUInt32LE(0, 12); // bRecomputeTangent
    header.writeUInt32LE(0, 16); // bCastShadow
    header.writeUInt32LE(baseVertex, 20);
    for (let local = 0; local < s.vertices; local++) {
      const vertex = s.baseVertex + local;
      const normal = normals.get(positionKey(vertex)), norm = Math.hypot(...normal) || 1;
      const point = Buffer.alloc(12);
      for (let axis = 0; axis < 3; axis++)
        point.writeFloatLE(p.positions.data.readFloatLE(vertex * 12 + axis * 4) + normal[axis] * outline.width / norm, axis * 4);
      outlinePositions.push(point);
      sourceVertices.push(vertex);
    }
    for (let at = s.baseIndex; at < s.baseIndex + s.triangles * 3; at += 3) {
      for (const index of [readIndex(at), readIndex(at + 2), readIndex(at + 1)]) {
        if (index < s.baseVertex || index >= s.baseVertex + s.vertices) throw Error('Outline index is outside its section');
        outlineIndices.push(baseVertex + index - s.baseVertex);
      }
    }
    newSections.push(header);
  }
  if (!newSections.length) return { sections, data, vertices: count, outlines: 0 };

  const vertices = count + sourceVertices.length, sectionsWithOutlines = sections.concat(newSections);
  const extend = (buffer, step) => {
    const original = buffer.data;
    buffer.data = Buffer.concat([original, ...sourceVertices.map(v => original.subarray(v * step, (v + 1) * step))]);
  };
  const stride = vertices > 65536 ? 4 : sourceIndexStride;
  const indices = Buffer.alloc((p.indices.n + outlineIndices.length) * stride);
  for (let i = 0; i < p.indices.n; i++) indices.writeUIntLE(readIndex(i), i * stride, stride);
  outlineIndices.forEach((value, i) => indices.writeUIntLE(value, (p.indices.n + i) * stride, stride));
  p.indexHeader[2] = stride;
  p.indices = { stride, data: indices };
  p.positions.data = Buffer.concat([p.positions.data, ...outlinePositions]);
  extend(p.tangents, tangentStride);
  extend(p.uvs, p.uvs.stride * texcoords);
  extend(p.weights, maxInfluences * 2);
  p.positionHeader.writeUInt32LE(vertices, 4);
  p.vertexHeader.writeUInt32LE(vertices, 6);
  p.weightHeader[2] = vertices * maxInfluences;
  p.weightHeader[3] = vertices;
  if (p.colors) {
    extend(p.colors, p.colors.stride);
    p.colorHeader.writeUInt32LE(vertices, 6);
  }
  for (const profile of p.profiles) sourceVertices.forEach((vertex, i) => {
    if (profile.pairs.has(vertex)) profile.pairs.set(count + i, profile.pairs.get(vertex));
  });
  return { sections: sectionsWithOutlines, data: writePayload(p), vertices, sourceVertices, outlines: newSections.length };
}
module.exports = { appendOutlines };
