'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { validateCompatibleMesh } = require('../lib/mesh');
const { encodePoses, readACLD } = require('../lib/animations');
function mesh() { const materials = Buffer.alloc(44); materials.writeInt32LE(1); return { lodCount: 1, boneCount: 2, poseCount: 2, bounds: Buffer.alloc(28), materials, lods: [{ inlined: false, sizeOnDisk: 20, data: Buffer.alloc(20), required: [0, 1], active: [1], secs: [{ materialIndex: 0, maxBoneInfluences: 4, boneMap: [0, 1] }] }] }; }
test('mesh conversion accepts streamed payloads with compatible bones and slots', () => { assert.doesNotThrow(() => validateCompatibleMesh(mesh(), mesh())); });
test('mesh conversion rejects truncated streamed LODs and incompatible bone maps', () => {
  const source = mesh(); source.lods[0].data = Buffer.alloc(19); assert.throws(() => validateCompatibleMesh(mesh(), source), /Truncated/);
  const badBone = mesh(); badBone.lods[0].secs[0].boneMap = [4]; assert.throws(() => validateCompatibleMesh(mesh(), badBone), /unknown bone/);
  const badCount = mesh(); badCount.boneCount = 3; assert.throws(() => validateCompatibleMesh(mesh(), badCount), /skeleton/);
});
test('native animation encoding preserves positions and additive scale zeros', () => {
  const b = Buffer.alloc(16 + 2 * 40); b.write('ACLD'); b.writeUInt32LE(1, 4); b.writeUInt32LE(2, 8); b.writeFloatLE(60, 12);
  b.writeFloatLE(1, 16 + 12); b.writeFloatLE(2.5, 16 + 16); b.writeFloatLE(1, 56 + 12); b.writeFloatLE(8.5, 56 + 16);
  const data = readACLD(b), encoded = encodePoses(data, [0]);
  assert.equal(encoded.stream.readFloatLE(encoded.offsets[0]), 2.5); assert.equal(encoded.stream.readFloatLE(encoded.offsets[0] + 12), 8.5);
  for (let i = 0; i < 6; i++) assert.equal(encoded.stream.readFloatLE(encoded.scales[0] + 4 * i), 0);
});
