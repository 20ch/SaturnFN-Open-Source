'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { load, readProps } = require('./tagged');
const { R } = require('./legacy');
const { parsePackage } = require('./zen');
const { Reader, props: sourceProperties } = require('./readprops');
// `usedRetargetSource` is the retarget pose both skeletons must share (null: none). `allowPoseDifferences` accepts
// another reference pose when no bone retargets from it (every bone in Animation mode). With `allowNewCurves`, curves
// the 13.40 skeleton does not register yet are reported, not refused: an animation registers its compressed curve
// names on its skeleton when it loads, as a pose asset does with its pose names.
function compareSkeletons({ targetBase: base, sourceSkeleton, sourceSkeletonFile, metadata, outDir, usedRetargetSource = 'MPR_SK_M_MALE_Base_Skeleton', allowNewCurves = false, allowPoseDifferences = false }) {
fs.mkdirSync(outDir,{recursive:true});
const p = load(fs.readFileSync(base + '.uasset'), fs.readFileSync(base + '.uexp'));
const e = p.exports.find(e => e.className === 'Skeleton');
const r = new R(p.body, e.propsEnd + 4), count = r.i32();
const bones = Array.from({ length: count }, (_, index) => {
  const ix = r.i32(), n = r.i32(); return { index, name: p.names[ix] + (n ? '_' + (n - 1) : ''), parent: r.i32() };
});
const poseCount = r.i32(), f = () => { const x = p.body.readFloatLE(r.p); r.p += 4; return x; };
const refPose = Array.from({ length: poseCount }, () => ({ rotation: Array.from({ length: 4 }, f), translation: Array.from({ length: 3 }, f), scale: Array.from({ length: 3 }, f) }));
const readName = () => { const ix = r.i32(), n = r.i32(); if (p.names[ix] === undefined) throw Error('Invalid skeleton name'); return p.names[ix] + (n ? '_' + (n - 1) : ''); };
r.skip(r.i32() * 12); // FReferenceSkeleton name-to-index map.
const retargetCount = r.i32();
const retargetPoses = {};
for (let i = 0; i < retargetCount; i++) { const key = readName(); readName(); retargetPoses[key] = Array.from({ length: r.i32() * 10 }, f); }
r.skip(16); // Skeleton GUID.
const curveRegistries = {}, smartMappingCount = r.i32();
for (let i = 0; i < smartMappingCount; i++) {
  const key = readName(), curveCount = r.i32(), curves = [];
  for (let j = 0; j < curveCount; j++) {
    const curve = readName(), material = r.i32(), morph = r.i32(), linkedBones = Array.from({ length: r.i32() }, readName), maxLOD = r.b[r.p++];
    curves.push({ curve, material, morph, linkedBones, maxLOD });
  }
  curveRegistries[key] = curves;
}
if (r.p + 2 !== e.offset + e.size || p.body.subarray(r.p, r.p + 2).toString('hex') !== '0100') throw Error('Unexpected skeleton native tail');
const v = e.props.find(t => t.name === 'VirtualBones'), vr = v && new R(p.body, v.valueAt), virtualCount = v ? vr.i32() : 0; if (v) vr.skip(49);
const virtualBones = Array.from({ length: virtualCount }, () => Object.fromEntries(readProps(vr, p.names, p.ref).props.map(t => [t.name, t.value])));
const source = sourceSkeleton;
source.properties.VirtualBones ??= [];
const fullTarget = bones.map(b => b.name).concat(virtualBones.map(b => b.VirtualBoneName));
const fullSource = source.bones.map(b => b.name).concat(source.properties.VirtualBones.map(b => b.VirtualBoneName));
const remap = fullSource.map(name => fullTarget.findIndex(t => t.toLowerCase() === name.toLowerCase()));
const diffs = [], parentDiff = [];
let maximumReferencePoseError = 0;
for (let i = 0; i < source.bones.length; i++) {
  const target = remap[i]; if (target < 0) continue;
  const a = source.refPose[i], b = refPose[target];
  const error = Math.max(...['rotation', 'translation', 'scale'].flatMap(k => a[k].map((x, j) => Math.abs(x - b[k][j]))));
  maximumReferencePoseError = Math.max(maximumReferencePoseError, error);
  if (error > 1e-6) diffs.push({ bone: source.bones[i].name, error });
  const si = source.bones[i].parent, ti = bones[target].parent;
  if ((si < 0 ? -1 : remap[si]) !== ti) parentDiff.push({ bone: source.bones[i].name, si, ti });
}

const curves = [...new Set(metadata.flatMap(m => m.compressedCurveNames || []))];
const registeredCurves = new Set((curveRegistries.AnimationCurves || []).map(c => c.curve));
const missingCurveNames = curves.filter(n => !registeredCurves.has(n));
const sourceSkeletonBuffer = fs.readFileSync(sourceSkeletonFile);
const sourcePkg = parsePackage(sourceSkeletonBuffer), sourceExport = sourcePkg.exports.find(e => e.className.endsWith('.Skeleton'));
const sr = new Reader(sourceSkeletonBuffer, sourcePkg.names, sourceExport.dataOffset); sourceProperties(sr, 'Skeleton'); sr.p += 4;
let sn = sr.i32(); sr.p += sn * 12; sn = sr.i32(); sr.p += sn * 40; sn = sr.i32(); sr.p += sn * 12;
const sourceRetargetCount = sr.i32(), sourceRetargetPoses = {};
for (let i = 0; i < sourceRetargetCount; i++) { const key = sr.name(); sr.name(); sourceRetargetPoses[key] = Array.from({ length: sr.i32() * 10 }, () => sr.float()); }
const targetRetarget = usedRetargetSource ? retargetPoses[usedRetargetSource] : [], sourceRetarget = usedRetargetSource ? sourceRetargetPoses[usedRetargetSource] : [];
if (!targetRetarget || !sourceRetarget || targetRetarget.length !== sourceRetarget.length) throw Error(`Retarget source ${usedRetargetSource} differs between the skeletons`);
const retargetError = Math.max(0, ...targetRetarget.map((v, i) => Math.abs(v - sourceRetarget[i])));
const report = { boneCount13: bones.length, boneCount17: source.bones.length, virtualBoneCount13: virtualBones.length, virtualBoneCount17: source.properties.VirtualBones.length,
  missingBones: fullSource.filter((_, i) => remap[i] < 0), maximumReferencePoseError, poseDifferences: diffs, parentDifferences: parentDiff,
  identicalVirtualBoneDefinitions: JSON.stringify(virtualBones) === JSON.stringify(source.properties.VirtualBones), sourceCurveNameCount: curves.length, curveRegistryCounts: Object.fromEntries(Object.entries(curveRegistries).map(([k, v]) => [k, v.length])), missingCurveNames,
  retargetSource: { name: usedRetargetSource, bones13: targetRetarget.length / 10, bones17: sourceRetarget.length / 10, maximumComponentDifference: retargetError } };
// Bones the 13.40 skeleton lacks matter only when an animation has a track on them.
const animatedMissing = [...new Set(metadata.flatMap(m => (m.compressedTrackToSkeletonMapTable || []).filter(i => remap[i] < 0).map(i => fullSource[i])))];
report.animatedMissingBones = animatedMissing;
if ((allowNewCurves ? animatedMissing.length : report.missingBones.length) || (diffs.length && !allowPoseDifferences) || parentDiff.length || !report.identicalVirtualBoneDefinitions || (missingCurveNames.length && !allowNewCurves) || retargetError > 1e-6) throw Error('Skeleton mismatch: ' + JSON.stringify(report));
fs.writeFileSync(path.join(outDir, 'bone-remap.json'), JSON.stringify(remap, null, 2));
fs.writeFileSync(path.join(outDir, 'skeleton13.json'), JSON.stringify({ bones, refPose, virtualBones }, null, 2));
fs.writeFileSync(path.join(outDir, 'skeleton-comparison.json'), JSON.stringify(report, null, 2));
fs.writeFileSync(path.join(outDir, 'curve-registry13.json'), JSON.stringify(curveRegistries, null, 2));
return { report, boneRemap: remap };
}
module.exports = { compareSkeletons };
