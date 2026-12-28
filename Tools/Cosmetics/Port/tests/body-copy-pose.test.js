'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Cursor } = require('../lib/unversioned');
const { refSkeleton } = require('../lib/tails/ue5');
const { convertSkeletonTail } = require('../lib/tails/skeleton');

function int32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32LE(value);
  return bytes;
}

function fname(index) {
  return Buffer.concat([int32(index), int32(0)]);
}

test('a CopyPose exception preserves bone indices, hierarchy and bind transforms', () => {
  const sourceNames = ['thigh_l', 'thigh_twist_01_l'];
  const boneAliases = new Map([['thigh_twist_01_l', 'saturnfn_thigh_twist_01_l']]);
  const targetNames = [...sourceNames, ...boneAliases.values()];
  const names = { fname: name => {
    const index = targetNames.indexOf(name);
    assert.ok(index >= 0, name);
    return fname(index);
  } };
  const records = Buffer.concat([int32(2), fname(0), int32(-1), fname(1), int32(0)]);
  const transforms = Buffer.alloc(160);
  transforms.writeDoubleLE(-27.95, 80 + 4 * 8);
  const lookup = Buffer.concat([int32(2), fname(0), int32(0), fname(1), int32(1)]);
  const source = Buffer.concat([records, int32(2), transforms, lookup]);
  const mesh = new Cursor(source, sourceNames);
  const narrowed = refSkeleton(new Cursor(source, sourceNames));
  const meshOutput = refSkeleton(mesh, () => {
    const name = mesh.name();
    return names.fname(boneAliases.get(name) ?? name);
  });
  const skeleton = new Cursor(Buffer.concat([
    narrowed, int32(0), Buffer.alloc(16), int32(0), Buffer.from([1, 0]),
  ]), sourceNames);
  const skeletonOutput = convertSkeletonTail(skeleton, { names, boneAliases });
  assert.deepEqual(skeletonOutput.subarray(0, meshOutput.length), meshOutput);
  assert.equal(meshOutput.readInt32LE(16), 2); // second bone's name
  assert.equal(meshOutput.readInt32LE(24), 0); // second bone's parent
  assert.equal(meshOutput.readFloatLE(32 + 40 + 16), Math.fround(-27.95));
  assert.equal(meshOutput.readInt32LE(128), 2); // second lookup key
  assert.equal(meshOutput.readInt32LE(136), 1); // second lookup value
});
