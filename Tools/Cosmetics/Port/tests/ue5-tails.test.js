'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { Cursor } = require('../lib/unversioned'), { NameTable } = require('../lib/tagged-writer');
const { reals, skeleton, section, streamed, texture } = require('../lib/tails/ue5');
const { readMorphBuffer, remapMorphs } = require('../lib/tails/morph43');
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const i64 = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const f64 = n => { const b = Buffer.alloc(8); b.writeDoubleLE(n); return b; };
const f32 = n => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const name = n => Buffer.concat([u32(n), u32(0)]);
const str = s => Buffer.concat([i32(s.length + 1), Buffer.from(s + '\0')]);
const array = (stride, data) => Buffer.concat([i32(stride), i32(data.length / stride), data]);

test('UE5 reference poses narrow to finite 13.40 transforms and retain retarget poses and GUIDs', () => {
  const pose = [0, 0, 0, 1, 10.5, -20.25, 30, 1, 1, 1], wide = Buffer.concat(pose.map(f64));
  const guid = Buffer.alloc(16, 7), tail = Buffer.concat([
    i32(1), name(0), i32(-1), i32(1), wide, i32(1), name(0), i32(0),
    i32(1), name(1), name(1), i32(1), wide, guid, i32(0), Buffer.from([1, 0]),
  ]);
  const names = new NameTable(), cursor = new Cursor(tail, ['root', 'Retarget']);
  const out = skeleton(cursor, { names, end: tail.length });
  assert.equal(cursor.at, tail.length); assert.equal(out.length, tail.length - 80);
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => out.readFloatLE(20 + i * 4)), pose);
  assert.deepEqual(out.subarray(-22, -6), guid); assert.deepEqual(names.names, ['root', 'Retarget']);
  for (const value of [Infinity, NaN, 1e40]) assert.throws(() => reals(new Cursor(f64(value), []), 1), /float range/);
  assert.throws(() => skeleton(new Cursor(tail.subarray(0, -1), ['root', 'Retarget']), { names, end: tail.length }), /Truncated/);
});

function sourceSection() {
  return Buffer.concat([
    Buffer.from([0, 1]), Buffer.alloc(2), u32(2), u32(3), u32(0), Buffer.from([2]), u32(1), u32(1),
    u32(4), i32(0), i32(2), Buffer.from([0, 0, 1, 0]), u32(2), u32(4), Buffer.from([255, 255]),
    Buffer.alloc(20), u32(0),
  ]);
}
test('UE5 render sections retain bone maps and insert the duplicate arrays omitted by the source cook', () => {
  const data = sourceSection(), cursor = new Cursor(data, []), out = section(cursor);
  assert.equal(cursor.at, data.length); assert.equal(out.length, data.length + 3);
  assert.equal(out[1] & 1, 0); assert.deepEqual(out.subarray(-12, -4), Buffer.alloc(8));
  const cloth = Buffer.from(data); cloth.writeInt32LE(1, 29);
  assert.throws(() => section(new Cursor(cloth, [])), /cloth mapping/);
  assert.throws(() => section(new Cursor(data.subarray(0, -1), [])), /Truncated/);
});

test('43.11 morph deltas follow the original vertex into split palettes and outline sections', () => {
  // One sparse vertex at index 2. Two position bits give X = (3 + 2) * 0.5.
  const batch = Buffer.concat([u32(40), u32((1 << 21) | (2 << 5)), u32(2),
    i32(3), i32(0), i32(0), u32(0), Buffer.alloc(12), Buffer.from([2, 0, 0, 0])]);
  const data = Buffer.concat([i32(11), batch, i32(1), Buffer.alloc(16), i32(1), Buffer.alloc(16),
    i32(1), u32(0), i32(1), u32(1), i32(1), f32(0.5), f32(0.25)]);
  const cursor = new Cursor(data, []), morph = readMorphBuffer(cursor);
  assert.equal(cursor.at, data.length);
  const surface = section(new Cursor(sourceSection(), []));
  surface.writeUInt32LE(0, 20);
  const outline = Buffer.from(surface);
  outline.writeUInt32LE(2, 20);
  const [target] = remapMorphs(morph, 3, [2, 0], [0, 1], [surface, outline], 4);
  assert.deepEqual(target.indices, [0, 1]);
  assert.deepEqual(target.records, [0, 2].map(index => ({ index, value: [2.5, 0, 0, 0, 0, 0] })));
  assert.throws(() => remapMorphs(morph, 2, [1, 0], [0, 1], [surface, outline], 4), /source vertex/);
});

function renderBuffer({ morph = 0, max = 4 } = {}) {
  const weights = Buffer.from([0, 1, 2, 3, 128, 127, 0, 0]);
  const geometry = Buffer.concat([
    Buffer.from([0, 1, 2]), array(2, Buffer.from([0, 0, 0, 0, 0, 0])),
    Buffer.alloc(8), array(12, Buffer.alloc(12, 3)), Buffer.alloc(18),
    array(8, Buffer.alloc(8, 5)), array(4, Buffer.alloc(4, 6)),
  ]);
  const skin = Buffer.concat([Buffer.alloc(2), u32(0), u32(max), u32(4), u32(1), u32(0), array(1, weights),
    Buffer.alloc(6), array(4, Buffer.alloc(0))]);
  const profileData = Buffer.concat([i32(2), Buffer.from([1, 2]), i32(2), Buffer.from([200, 55]), Buffer.from([2]), i32(1), u32(0), u32(1)]);
  const data = Buffer.concat([geometry, skin, i32(1), str('Alternative'), profileData, i32(3), Buffer.from([7, 8, 9]), u32(morph)]);
  return { data, geometry, skin, profileData };
}
test('UE5 streamed LODs retain geometry, eight-bit weights and profiles while discarding ray tracing', () => {
  const { data, geometry, skin, profileData } = renderBuffer(), names = new NameTable(), cursor = new Cursor(data, []);
  const out = streamed(cursor, { names });
  assert.equal(cursor.at, data.length); assert.equal(out.vertices, 1); assert.equal(out.maxInfluences, 4);
  assert.equal(out.profileCount, 1); assert.equal(out.weight16, false);
  assert.deepEqual(out.data, Buffer.concat([geometry, skin, i32(1), names.fname('Alternative'), profileData]));
  assert.throws(() => streamed(new Cursor(renderBuffer({ morph: 1 }).data, []), { names }), /morph render/);
  assert.throws(() => streamed(new Cursor(renderBuffer({ max: 9 }).data, []), { names }), /Unsupported UE5 skin weights/);
  assert.throws(() => streamed(new Cursor(data.subarray(0, -1), []), { names }), /Truncated/);
});

function textureTail(packed = 1) {
  const mip = (flags, payload, dim) => Buffer.concat([u32(flags), i32(8), i32(8), i64(0), payload, i32(dim), i32(dim), i32(1)]);
  return Buffer.concat([Buffer.from([1, 0, 1, 0]), u32(1), name(1), i64(0), Buffer.alloc(16),
    i32(8), i32(8), u32(packed), str('PF_DXT1'), i32(0), i32(2),
    mip(0x10d01, Buffer.alloc(0), 8), mip(0x48, Buffer.alloc(8, 5), 4), u32(0), name(0)]);
}
test('UE5 textures preserve optional high mips and inline mips with native 13.40 bulk fixups', () => {
  const source = textureTail(), cursor = new Cursor(source, ['None', 'PF_DXT1']), names = new NameTable();
  const options = { names, sourceBulk: { uptnl: Buffer.alloc(8, 9) }, export: { name: 'T' } };
  const out = texture(cursor, options);
  assert.equal(cursor.at, source.length); assert.deepEqual(out.bulk, Buffer.alloc(8, 9));
  assert.equal(out.data.length, source.length - 16 + 8);
  assert.deepEqual(out.fixups.map(f => f.kind), ['bulkOffset', 'exportOffset', 'exportOffset']);
  const inline = out.fixups[1]; assert.deepEqual(out.data.subarray(inline.value, inline.value + 8), Buffer.alloc(8, 5));
  assert.equal(out.data.readUInt32LE(out.fixups[0].at - 12), 0x501);
  assert.throws(() => texture(new Cursor(source, ['None', 'PF_DXT1']), { names }), /payload missing/);
  assert.throws(() => texture(new Cursor(textureTail(0x40000001), ['None', 'PF_DXT1']), options), /optional texture/);
});
