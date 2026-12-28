'use strict';

const field = type => ({ type });
const property = (name, type, value) => ({ name, field: type, value });
const struct = (name, properties) => ({ struct: name, properties });
const structField = name => ({ type: 'StructProperty', struct: name });
const array = (name, inner, value) => property(name, { type: 'ArrayProperty', inner }, value);
const map = (name, key, entries) => property(name,
  { type: 'MapProperty', inner: key, value: field('IntProperty') }, { entries });
const smartName = name => ({ native: name });

// UE5 stores sparse transform indices by track. UE4 looks them up in a map on each pose.
function facePoseRules(values, aliases) {
  const { PoseFNames, Tracks, TrackPoseInfluenceIndices, Poses } = values.PoseContainer;
  if (PoseFNames.length !== Poses.length || Tracks.length !== TrackPoseInfluenceIndices.length)
    throw Error('Inconsistent face pose dimensions');
  const aliasNames = new Map([...aliases].map(([bone, alias]) => [bone.toLowerCase(), alias]));
  const tracks = Tracks.map(name => aliasNames.get(name.toLowerCase()) || name);
  const indices = Poses.map(() => []);
  for (const [key, { Influences }] of TrackPoseInfluenceIndices.entries()) {
    for (const { PoseIndex, BoneTransformIndex } of Influences) {
      if (!Poses[PoseIndex] || !Poses[PoseIndex].LocalSpacePose[BoneTransformIndex])
        throw Error('Invalid face pose transform index');
      indices[PoseIndex].push({ key, value: BoneTransformIndex });
    }
  }
  for (const [i, entries] of indices.entries()) {
    if (new Set(entries.map(e => e.value)).size !== Poses[i].LocalSpacePose.length ||
        new Set(entries.map(e => e.key)).size !== entries.length)
      throw Error('Inconsistent face pose transform indices');
  }
  return {
    PoseAsset: properties => properties.filter(p => ['PoseContainer', 'bAdditivePose', 'BasePoseIndex', 'RetargetSource', 'Skeleton'].includes(p.name)),
    PoseDataContainer: properties => [
      array('PoseNames', structField('SmartName'), PoseFNames.map(smartName)),
      array('Tracks', field('NameProperty'), tracks),
      ...properties.filter(p => p.name === 'Poses').map(p => ({
        ...p,
        value: p.value.map((pose, i) => struct('PoseData', [
          ...pose.properties.filter(prop => prop.name === 'LocalSpacePose' || prop.name === 'CurveData'),
          map('TrackToBufferIndex', field('IntProperty'), indices[i]),
        ])),
      })),
      ...properties.filter(p => p.name === 'Curves'),
    ],
    AnimCurveBase: properties => properties.map(p => p.name === 'CurveName'
      ? property('Name', structField('SmartName'), smartName(p.value))
      : p),
  };
}

module.exports = { facePoseRules };
