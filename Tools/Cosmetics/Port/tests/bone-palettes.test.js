'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { limitBones, readPayload, readSection, restoreDuplicateBuffers, writePayload } = require('../lib/tails/bone-palettes');
const { appendOutlines } = require('../lib/tails/outline');
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const bulk = (stride, data) => Buffer.concat([i32(stride), i32(data.length / stride), data]);
function fixture() {
  const header = Buffer.alloc(24); header.writeUInt32LE(3, 8); header.writeUInt32LE(1, 16);
  const section = Buffer.concat([header, i32(0), i32(6), ...[10, 11, 12, 13, 14, 15].map(u16), i32(6), i32(1),
    Buffer.from([255, 255]), Buffer.alloc(20), i32(2), i32(2), i32(1), i32(6),
    ...[[0, 0], [1, 0], [1, 1], [0, 2], [0, 2], [0, 2]].flatMap(pair => pair.map(i32)), i32(0)]);
  const positions = Buffer.alloc(6 * 12), tangents = Buffer.alloc(6 * 8), uv = Buffer.alloc(6 * 4);
  for (let v = 0; v < 6; v++) { positions.writeFloatLE(v, v * 12); tangents.fill(v + 20, v * 8, v * 8 + 8); uv.fill(v + 30, v * 4, v * 4 + 4); }
  const vertexHeader = Buffer.alloc(18); vertexHeader.writeUInt32LE(1, 2); vertexHeader.writeUInt32LE(6, 6);
  const weights = Buffer.concat(Array.from({ length: 6 }, (_, v) => Buffer.from([v, 0, 0, 0, 255, 0, 0, 0])));
  const data = Buffer.concat([Buffer.from([0, 1, 2]), bulk(2, Buffer.concat([0, 1, 2, 2, 3, 4, 3, 4, 5].map(u16))),
    i32(12), i32(6), bulk(12, positions), vertexHeader, bulk(8, tangents), bulk(4, uv), Buffer.alloc(2),
    i32(0), i32(4), i32(24), i32(6), i32(0), bulk(1, weights), Buffer.alloc(6), bulk(4, Buffer.alloc(0)),
    i32(1), Buffer.alloc(8), i32(1), Buffer.from([3]), i32(1), Buffer.from([255]), Buffer.from([1]), i32(1), i32(2), i32(0)]);
  return { section, data };
}
test('Mac palette splitting preserves triangles, normals, UVs, default and alternative skin weights', () => {
  const { section, data } = fixture(), original = readPayload(data), result = limitBones([section], data, 4);
  assert.equal(result.split, true); assert.equal(result.sections.length, 2); assert.equal(result.vertices, 7); assert.equal(result.maxBones, 4);
  const p = readPayload(result.data), sections = result.sections.map(readSection), observed = [];
  for (const s of sections) {
    assert.ok(s.bones.length <= 4); assert.equal(s.influences, 1);
    for (let i = s.baseIndex; i < s.baseIndex + s.triangles * 3; i++) {
      const v = p.indices.data.readUInt16LE(i * 2), old = p.positions.data.readFloatLE(v * 12);
      observed.push(old); assert.ok(v >= s.baseVertex && v < s.baseVertex + s.vertices);
      assert.deepEqual(p.tangents.data.subarray(v * 8, v * 8 + 8), original.tangents.data.subarray(old * 8, old * 8 + 8));
      assert.deepEqual(p.uvs.data.subarray(v * 4, v * 4 + 4), original.uvs.data.subarray(old * 4, old * 4 + 4));
      assert.equal(s.bones[p.weights.data[v * 8]], old + 10); assert.equal(p.weights.data[v * 8 + 4], 255);
      const profile = p.profiles[0];
      if (old === 2) { assert.ok(profile.pairs.has(v)); const at = profile.pairs.get(v); assert.equal(s.bones[profile.ids[at]], 13); assert.equal(profile.weights[at], 255); }
      else assert.equal(profile.pairs.has(v), false);
    }
    assert.equal(s.duplicateIndices, s.vertices);
    for (let i = 0; i < s.duplicates; i++) assert.ok(s.duplicateData.readUInt32LE(i * 4) < s.vertices);
  }
  assert.deepEqual(observed, [0, 1, 2, 2, 3, 4, 3, 4, 5]);
  assert.equal(p.weightHeader[2], 7 * 4); assert.equal(p.weightHeader[3], 7);
  assert.equal(p.positionHeader.readUInt32LE(4), 7); assert.equal(p.vertexHeader.readUInt32LE(6), 7);
});
test('compatible sections stay byte-identical; impossible palettes and malformed indices are rejected', () => {
  const { section, data } = fixture(), unchanged = limitBones([section], data, 75);
  assert.equal(unchanged.split, false); assert.equal(unchanged.data, data); assert.equal(unchanged.sections[0], section);
  assert.throws(() => limitBones([section], data, 2), /One triangle exceeds/);
  const broken = Buffer.from(data); broken.writeUInt16LE(100, 11);
  assert.throws(() => limitBones([section], broken, 4), /outside its section/);
});
test('eye cards get their masked slot even below the bone limit, without changing eye UVs or weights', () => {
  const { section, data } = fixture(), p = readPayload(data);
  const slots = new Map([[0, 2]]);
  assert.throws(() => limitBones([section], data, 75, false, slots), /eye vertex colors/);
  p.colorHeader = Buffer.concat([Buffer.alloc(2), i32(4), i32(6)]);
  p.colors = { stride: 4, data: Buffer.alloc(24) };
  for (let i = 0; i < 3; i++) p.colors.data[i * 4 + 1] = 255;
  assert.throws(() => limitBones([section], writePayload(p), 75, true, slots), /Ambiguous eyelash/);
  p.indices.data = Buffer.concat([0, 1, 2, 3, 4, 5, 2, 1, 0].map(u16));
  const result = limitBones([section], writePayload(p), 75, true, slots);
  const draws = result.sections.map(readSection), out = readPayload(result.data, true);
  assert.deepEqual(draws.map(s => [s.header.readUInt16LE(2), s.triangles, s.baseIndex]), [[2, 2, 0], [0, 1, 6]]);
  assert.deepEqual(draws.map(s => s.bones), [[10, 11, 12, 13], [13, 14, 15]]);
  assert.deepEqual(out.uvs.data, p.uvs.data);
  assert.deepEqual(out.colors.data, p.colors.data);
  assert.deepEqual(result.sourceVertices, [0, 1, 2, 3, 4, 5]);
  p.colors.data.fill(0);
  const distant = limitBones([section], writePayload(p), 75, true, slots);
  assert.equal(distant.sections.length, 1);
  assert.equal(readSection(distant.sections[0]).header.readUInt16LE(2), 0);
});
test('Mac sections with stripped overlap data get nonempty GPU buffers', () => {
  const { section, data } = fixture();
  const original = readSection(section);
  const end = section.length - 12 - original.duplicates * 4 - original.duplicateIndices * 8;
  const stripped = Buffer.concat([section.subarray(0, end), Buffer.alloc(8), section.subarray(-4)]);
  const [empty] = restoreDuplicateBuffers([stripped], data);
  assert.equal(readSection(empty).duplicates, 1);
  assert.deepEqual(readSection(empty).duplicateIndexData, Buffer.alloc(original.vertices * 8));
  assert.equal(restoreDuplicateBuffers([section], data)[0], section);

  readPayload(data).positions.data.writeFloatLE(0, 12);
  const [overlapping] = restoreDuplicateBuffers([stripped], data);
  const result = readSection(overlapping);
  assert.deepEqual(result.duplicateData, Buffer.concat([i32(1), i32(0)]));
  assert.deepEqual(result.duplicateIndexData.subarray(0, 16), Buffer.concat([i32(1), i32(0), i32(1), i32(1)]));
});
test('anime outline reuses the section palette and weights with a reversed index buffer', () => {
  const { section, data } = fixture();
  const original = readPayload(data);
  for (let vertex = 0; vertex < original.positions.n; vertex++) {
    original.tangents.data.fill(0, vertex * 8 + 4, vertex * 8 + 7);
    original.tangents.data.writeInt8(127, vertex * 8 + 6);
  }
  const output = appendOutlines([section], data, new Map([[0, { material: 1, width: 0.5 }]]), false);
  const shell = readSection(output.sections[1]), streams = readPayload(output.data);
  assert.equal(output.outlines, 1);
  assert.equal(output.vertices, 12);
  assert.equal(output.sections[0], section);
  assert.deepEqual(shell.bones, readSection(section).bones);
  assert.equal(shell.header.readUInt16LE(2), 1);
  assert.equal(shell.header.readUInt32LE(16), 0);
  assert.deepEqual([...streams.indices.data.subarray(18, 24)], [6, 0, 8, 0, 7, 0]);
  assert.equal(streams.positions.data.readFloatLE(shell.baseVertex * 12 + 8), 0.5);
  assert.deepEqual(streams.weights.data.subarray(0, 48), streams.weights.data.subarray(48));
  assert.equal(streams.profiles[0].pairs.get(8), streams.profiles[0].pairs.get(2));
});
