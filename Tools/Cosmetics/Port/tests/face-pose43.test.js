'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { facePoseRules } = require('../face-pose43');

function sourcePose() {
  const poses = [{ LocalSpacePose: [{}, {}] }, { LocalSpacePose: [] }];
  return { PoseContainer: {
    PoseFNames: ['BrowUp', 'base_pose'],
    Tracks: ['l_brow', 'r_brow'],
    TrackPoseInfluenceIndices: [
      { Influences: [{ PoseIndex: 0, BoneTransformIndex: 1 }] },
      { Influences: [{ PoseIndex: 0, BoneTransformIndex: 0 }] },
    ],
    Poses: poses,
  } };
}

test('face poses keep the authored sparse transform indices and use the renamed head bones', () => {
  const source = sourcePose();
  const rules = facePoseRules(source, new Map([['L_brow', 'saturnfn_L_brow']]));
  const fields = rules.PoseDataContainer([{ name: 'Poses', value: [{ properties: [] }, { properties: [] }] }]);
  const value = name => fields.find(p => p.name === name)?.value;
  assert.deepEqual(value('Tracks'), ['saturnfn_L_brow', 'r_brow']);
  assert.deepEqual(value('PoseNames'), [{ native: 'BrowUp' }, { native: 'base_pose' }]);
  assert.deepEqual(value('Poses').map(p => p.properties[0].value.entries), [
    [{ key: 0, value: 1 }, { key: 1, value: 0 }],
    [],
  ]);
  assert.deepEqual(rules.AnimCurveBase([{ name: 'CurveName', value: 'BrowUp' }])[0].value, { native: 'BrowUp' });
});

test('face poses reject sparse maps that leave a transform unmapped', () => {
  const source = sourcePose();
  source.PoseContainer.TrackPoseInfluenceIndices[0].Influences[0].BoneTransformIndex = 0;
  assert.throws(() => facePoseRules(source, new Map()), /Inconsistent face pose transform indices/);
});
