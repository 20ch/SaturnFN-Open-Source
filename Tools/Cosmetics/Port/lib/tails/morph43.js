'use strict';

// 43.11 stores the rendered morph deltas as bit-packed batches in each LOD.
// The 13.40 MorphTarget object takes the unpacked FVector/FVector/index records.
const { readSection } = require('./bone-palettes');

function count(cursor, maximum) {
  const value = cursor.i32();
  if (value < 0 || value > maximum) throw Error('Invalid morph data count ' + value);
  return value;
}

function readMorphBuffer(cursor) {
  const packed = cursor.take(count(cursor, 1 << 26) * 4);
  const minima = count(cursor, 65536);
  cursor.take(minima * 16);
  const maxima = count(cursor, 65536);
  cursor.take(maxima * 16);
  const starts = Array.from({ length: count(cursor, 65536) }, () => cursor.u32());
  const sizes = Array.from({ length: count(cursor, 65536) }, () => cursor.u32());
  const batches = count(cursor, 1 << 20), positionPrecision = cursor.f32(), tangentPrecision = cursor.f32();
  if (starts.length !== sizes.length || starts.length !== minima || starts.length !== maxima ||
      batches * 40 > packed.length || ![positionPrecision, tangentPrecision].every(n => Number.isFinite(n) && n > 0))
    throw Error('Invalid morph batch tables');
  return { packed, starts, sizes, batches, positionPrecision, tangentPrecision };
}

function decodeDeltas(buffer, target, vertexCount) {
  const { packed, starts, sizes, batches, positionPrecision, tangentPrecision } = buffer;
  const first = starts[target], size = sizes[target];
  if (first === undefined || (size && first + size > batches)) throw Error('Morph target batch range is invalid');
  const deltas = new Map();
  for (let batch = first; batch < first + size; batch++) {
    const at = batch * 40, offset = packed.readUInt32LE(at), shape = packed.readUInt32LE(at + 4);
    const indexBits = shape & 31, firstVertex = packed.readUInt32LE(at + 8);
    const positionBits = [5, 10, 15].map(shift => (shape >>> shift) & 31);
    const tangentShape = packed.readUInt32LE(at + 24), hasTangent = !!(shape & (1 << 20));
    const tangentBits = hasTangent ? [0, 5, 10].map(shift => (tangentShape >>> shift) & 31) : [0, 0, 0];
    const elements = shape >>> 21, bitsPerElement = indexBits + [...positionBits, ...tangentBits].reduce((sum, n) => sum + n, 0);
    if (!elements || (bitsPerElement && (offset < batches * 40 || offset * 8 + elements * bitsPerElement > packed.length * 8)))
      throw Error('Morph delta bits are outside their batch');
    let bitOffset = offset * 8;
    function takeBits(width) {
      let value = 0, shift = 0;
      while (width > 0) {
        const shiftInByte = bitOffset % 8, next = Math.min(width, 8 - shiftInByte);
        value += ((packed[bitOffset >>> 3] >>> shiftInByte) & ((1 << next) - 1)) * 2 ** shift;
        bitOffset += next;
        shift += next;
        width -= next;
      }
      return value;
    }
    for (let element = 0; element < elements; element++) {
      const vertex = firstVertex + element + takeBits(indexBits);
      if (vertex >= vertexCount || deltas.has(vertex)) throw Error('Invalid or duplicate morph source vertex ' + vertex);
      const position = positionBits.map((bits, i) => (packed.readInt32LE(at + 12 + i * 4) + takeBits(bits)) * positionPrecision);
      const tangent = tangentBits.map((bits, i) => hasTangent ? (packed.readInt32LE(at + 28 + i * 4) + takeBits(bits)) * tangentPrecision : 0);
      deltas.set(vertex, [...position, ...tangent]);
    }
  }
  return deltas;
}

function remapMorphs(buffer, sourceCount, baseSources, outlineSources, sections, targetCount) {
  const sources = baseSources || Array.from({ length: sourceCount }, (_, i) => i);
  const originalVertices = sources.concat((outlineSources || []).map(index => sources[index]));
  if (originalVertices.length !== targetCount) throw Error('Morph vertex map disagrees with the target mesh');
  const ranges = sections.map(readSection);
  return buffer.starts.map((_, target) => {
    const deltas = decodeDeltas(buffer, target, sourceCount), indices = [], records = [];
    for (const [section, { baseVertex, vertices }] of ranges.entries()) {
      let affected = false;
      for (let index = baseVertex; index < baseVertex + vertices; index++) {
        const value = deltas.get(originalVertices[index]);
        if (!value) continue;
        affected = true;
        records.push({ index, value });
      }
      if (affected) indices.push(section);
    }
    records.sort((a, b) => a.index - b.index);
    return { sourceDeltas: deltas.size, indices, records, targetCount };
  });
}

function legacyMorphTail(cursor, end, lods) {
  const strip = cursor.take(2), flag = cursor.u32();
  // 43.11 writes a stripped flag before the LOD count; 32.11 writes the count and keeps the CPU deltas.
  const middle = flag === lods.length && flag !== 1;
  if (strip[0] & 2 || (!middle && (flag !== 1 || count(cursor, 16) !== lods.length)))
    throw Error('Unexpected cooked morph target header');
  const parts = [Buffer.from([1, 0]), int(lods.length)];
  for (const { sourceDeltas, records, indices, targetCount } of lods) {
    if (middle) {
      if (cursor.u32() !== 0) throw Error('Unexpected 32.11 morph LOD header');
      if (count(cursor, 1 << 24) !== sourceDeltas) throw Error('CPU morph vertex count disagrees with the cooked render data');
      cursor.take(sourceDeltas * 28);                          // FMorphTargetDelta records, rebuilt from the render data
      cursor.i32();
      cursor.take(count(cursor, 1024) * 4);
      const generated = cursor.u32();
      if (generated > 1) throw Error('Invalid generated morph flag');
      cursor.string();                                         // import source filename
      parts.push(...legacyLod(records, indices, targetCount, generated));
      continue;
    }
    if (cursor.u32() !== 1) throw Error('Expected stripped morph CPU vertex data');
    if (cursor.i32() !== sourceDeltas) throw Error('CPU morph vertex count disagrees with the cooked render data');
    cursor.i32(); // Source base vertex count. The target includes duplicated vertices.
    cursor.take(count(cursor, 1024) * 4);
    const generated = cursor.u32();
    if (generated > 1) throw Error('Invalid generated morph flag');
    cursor.string(); // Import source filename, absent in 13.40.
    parts.push(...legacyLod(records, indices, targetCount, generated));
  }
  // The retained positions come from the same cooked render LODs. The
  // remaining source-only CPU compression data has no target serializer.
  cursor.take(end - cursor.at);
  return Buffer.concat(parts);
}

function legacyLod(records, indices, targetCount, generated) {
  const bytes = Buffer.alloc(records.length * 28);
  for (const [index, record] of records.entries()) {
    record.value.forEach((component, axis) => bytes.writeFloatLE(component, index * 28 + axis * 4));
    bytes.writeUInt32LE(record.index, index * 28 + 24);
  }
  return [int(records.length), bytes, int(targetCount), int(indices.length), ...indices.map(int), int(generated)];
}

function int(value) {
  const data = Buffer.alloc(4);
  data.writeInt32LE(value);
  return data;
}

module.exports = { readMorphBuffer, remapMorphs, legacyMorphTail };
