'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { richCurves, expandWrappedPoses } = require('../lobby-animations43');
const { skeleton } = require('../lib/tails/ue5');
const { Cursor } = require('../lib/unversioned');
const { NameTable } = require('../lib/tagged-writer');

test('a wrapped ACL clip keeps its authored duration and repeats its first pose at the end', () => {
  const timing = { tracks: 1, frames: 3, sampleRate: 30 };
  const samples = Buffer.concat([Buffer.alloc(16), Buffer.alloc(40, 1), Buffer.alloc(40, 2), Buffer.alloc(40, 3)]);
  const expanded = expandWrappedPoses(samples, timing, 4, 0.1, 0.1);
  assert.equal(expanded.readUInt32LE(8), 4);
  assert.deepEqual(expanded.subarray(16, 136), samples.subarray(16));
  assert.deepEqual(expanded.subarray(136), samples.subarray(16, 56));
  assert.throws(() => expandWrappedPoses(samples, timing, 4, 0.1, 2 / 30), /duration/);
});

test('43.11 scalar clips keep constant values and timed linear keys in the Mac curve codec', () => {
  const samples = Buffer.alloc(16 + 3 * 2 * 4);
  samples.write('ACLC');
  samples.writeUInt32LE(2, 4);
  samples.writeUInt32LE(3, 8);
  samples.writeFloatLE(2, 12);
  [7, 0, 7, 0.75, 7, 1].forEach((value, index) => samples.writeFloatLE(value, 16 + index * 4));
  const output = richCurves(samples, ['Constant', 'Animated'], 3, 2);
  assert.deepEqual([...output.subarray(0, 4)], [1, 1, 4, 4]);
  assert.equal(output.readFloatLE(4), 7);
  assert.deepEqual([...output.subarray(12, 16)], [2, 1, 4, 4]);
  assert.equal(output.readUInt32LE(16), 3);
  assert.equal(output.readUInt32LE(20), 24);
  assert.deepEqual(Array.from({ length: 6 }, (_, i) => output.readFloatLE(24 + i * 4)), [0, 0.5, 1, 0, 0.75, 1]);
  assert.throws(() => richCurves(samples, ['Constant'], 3, 2), /dimensions disagree/);
  samples.writeFloatLE(2 + 2 ** -22, 12);
  assert.deepEqual(richCurves(samples, ['Constant', 'Animated'], 3, 2), output);
  assert.throws(() => richCurves(samples, ['Constant', 'Animated'], 3, 3), /dimensions disagree/);
});

test('a Mac skeleton has a SmartName table for lobby curve lookups', () => {
  const source = Buffer.concat([Buffer.alloc(32), Buffer.from([1, 0])]);
  source.ioStore = { container: { toc: { version: 10 } } };
  const names = new NameTable(), animationCurves = new Map([
    ['Blink', { Type: { bMaterial: true }, LinkedBones: [{ BoneName: 'faceAttach' }], MaxLOD: 2 }],
    ['FrontEnd_Idle_Bypass', null],
  ]);
  const data = skeleton(new Cursor(source, []), { end: source.length, names, animationCurves });
  const c = new Cursor(data, names.names, 32);
  assert.equal(c.i32(), 1);
  assert.equal(c.name(), 'AnimationCurves');
  assert.equal(c.i32(), 2);
  assert.equal(c.name(), 'Blink');
  assert.deepEqual([c.u32(), c.u32(), c.i32(), c.name(), c.u8()], [1, 0, 1, 'faceAttach', 2]);
  assert.equal(c.name(), 'FrontEnd_Idle_Bypass');
  assert.deepEqual([c.u32(), c.u32(), c.i32(), c.u8()], [0, 0, 0, 255]);
  assert.deepEqual([...c.take(2)], [1, 0]);
});
