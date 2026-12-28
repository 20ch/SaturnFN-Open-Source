'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { Cursor } = require('../lib/unversioned');
const { convertStaticMeshTail, convertStaticMesh43Tail } = require('../lib/static-mesh');

const i32 = (...values) => values.map(v => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; });
const u8 = (...values) => [Buffer.from(values)];
const bulk = (elementSize, bytes) => [...i32(elementSize, bytes.length / elementSize), Buffer.from(bytes)];
const indexBuffer = bytes => [...i32(0), ...bulk(1, bytes), ...i32(0)];
const sampler = () => i32(0, 0, 0);
const AFTER_SOCKETS = 2 + 4 + 4 + 4 + 16 + 4;

/** One LOD, one section, one triangle: the 17.40 cook layout (see lib/static-mesh.js). */
function mesh17({ rayTracing, distanceField }) {
  const lod = [
    ...u8(1, 1), ...i32(1), ...i32(0, 0, 1, 0, 2, 1, 1, 0, 1),          // strip flags, one section with four flags
    ...i32(0, 0, 1),                                                    // MaxDeviation, not cooked out, inlined
    ...u8(1, 1), ...i32(12, 3), ...bulk(12, new Array(36).fill(7)),     // positions
    ...u8(1, 0), ...i32(1, 3, 0, 0), ...bulk(8, new Array(24).fill(1)), ...bulk(4, new Array(12).fill(2)),
    ...u8(1, 0), ...i32(0, 0),                                          // no vertex colors
    ...[0, 1, 2, 3].flatMap(() => indexBuffer([0, 0, 1, 0, 2, 0])),     // indices, reversed, depth, reversed depth
    ...bulk(1, rayTracing),
    ...sampler(), ...sampler(), ...i32(100, 6, 12),
  ];
  return Buffer.concat([
    ...u8(1, 0), ...i32(1, 1, 0), Buffer.alloc(16, 0xab), ...i32(0), ...i32(0), // cooked, BodySetup, nav, guid, sockets, 17.40 int
    ...i32(1), ...lod,
    ...u8(1), ...u8(1, 0), ...i32(1), ...i32(distanceField.length), Buffer.from(distanceField), Buffer.alloc(12 + 25 + 8 + 12),
    Buffer.alloc(28, 0x11), ...i32(1), ...Array.from({ length: 8 }, () => Buffer.concat(i32(1, 0))),
    ...i32(0, 0), ...i32(1, -4, 1, 0, 1, 0, 0, 0, 0, 0),              // speedtree, unknown, one static material named Slot
  ]);
}

test('drops 17.40 ray tracing, distance fields and the extra section flag', () => {
  const source = mesh17({ rayTracing: [9, 9, 9, 9], distanceField: [5, 5] });
  const out = convertStaticMeshTail(new Cursor(source, ['Material_0', 'Slot'], 0), source.length, {
    reference: index => index === 1 ? 0 : index === -4 ? -2 : index,  // BodySetup dropped, material moved
    name: name => Buffer.from(name === 'Slot' ? [3, 0, 0, 0, 0, 0, 0, 0] : []),
  });
  assert.deepEqual([out.readInt32LE(2), out.readInt32LE(6), out.readInt32LE(10)], [1, 0, 0], 'bCooked, BodySetup, NavCollision');
  assert.equal(out.readInt32LE(AFTER_SOCKETS), 1, 'LOD count follows the sockets directly');
  assert.deepEqual([out[AFTER_SOCKETS + 4], out[AFTER_SOCKETS + 5]], [1, 9], 'LOD strip flags mark ray tracing stripped');
  const removed = 4 + 4 + (8 + 4) + (4 + 2 + 12 + 25 + 8 + 12);         // int, flag, ray tracing, distance field
  assert.equal(out.length, source.length - removed);
  assert.equal(out.readInt32LE(out.length - 36), -2, 'material import remapped');
  assert.equal(out.readInt32LE(out.length - 32), 3, 'slot name written through the name table');
});

test('rejects data it would otherwise misread', () => {
  const source = mesh17({ rayTracing: [], distanceField: [] });
  source.writeInt32LE(7, AFTER_SOCKETS);                              // the 17.40 int after the sockets
  assert.throws(() => convertStaticMeshTail(new Cursor(source, ['Slot'], 0), source.length, { reference: i => i, name: () => Buffer.alloc(8) }),
    /int32 after the sockets is 7/);
});

test('43.11 streamed geometry becomes an inline LOD with the original indices', () => {
  const indices = Buffer.from([0, 0, 1, 0, 2, 0]);
  const geometry = Buffer.concat([
    ...u8(5, 12),
    ...i32(12, 3), ...bulk(12, new Array(36).fill(7)),
    ...u8(5, 0), ...i32(1, 3, 0, 0), ...bulk(8, new Array(24).fill(1)), ...bulk(4, new Array(12).fill(2)),
    ...u8(5, 0), ...i32(0, 0),
    ...indexBuffer(indices), ...indexBuffer([]), ...sampler(), ...sampler(),
  ]);
  const source = Buffer.concat([
    ...u8(5, 0), ...i32(1, 1, 0), Buffer.alloc(16), ...i32(0, 0), // cooked header
    ...i32(1), ...u8(5, 0), ...i32(1, 0, 0, 1, 0, 2, 1, 1, 0, 0, 1), Buffer.alloc(56),
    ...i32(0, 0, 0, 0, 0), Buffer.alloc(104), ...i32(78, 0, 0), // LOD flags, bulk index and streamed metadata
    ...u8(0, 2, 0), ...i32(0), ...u8(2, 0, 2, 0),             // inline count, Nanite, proxy, cards, distance fields
    Buffer.alloc(56), ...u8(1), ...Array.from({ length: 8 }, () => Buffer.concat(i32(0, 0, 0))),
    ...u8(5, 0), ...i32(0, 1, -4, 0, 0), Buffer.alloc(24), ...i32(0),
  ]);
  const options = {
    end: source.length, reference: i => i === 1 ? 0 : i, names: { fname: () => Buffer.alloc(8) },
    context: { pkg: { bulkData: [{ offset: 8, size: geometry.length, flags: 0x100, cookedIndex: 0 }] } },
    sourceBulk: { ubulk: Buffer.concat([Buffer.alloc(8), geometry]) },
  };
  const result = convertStaticMesh43Tail(new Cursor(source, ['Slot']), options);
  const firstLod = AFTER_SOCKETS + 4;
  const inlineFlag = firstLod + 2 + 4 + 8 * 4 + 2 * 4;
  assert.equal(result.readInt32LE(inlineFlag), 1);
  const start = inlineFlag + 4;
  assert.equal(result[start + 1], 13, 'target strips adjacency and ray tracing buffers');
  assert.deepEqual(result.subarray(start + 2, start + geometry.length), geometry.subarray(2));
  assert.equal(result[start + geometry.length + 12], 1, 'one inline LOD');
  assert.throws(() => convertStaticMesh43Tail(new Cursor(source, ['Slot']), { ...options, sourceBulk: {} }), /Missing UE5 bulk data/);
});
