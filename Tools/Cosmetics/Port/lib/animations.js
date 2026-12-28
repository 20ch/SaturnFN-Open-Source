'use strict';
// Convert ACL-decoded poses into the built-in 13.40 ConstantKeyLerp codec.
// The cook layout is checked against original Mac 13.40 packages and UE4.26
// AnimCompressionTypes.cpp / AnimEncoding_ConstantKeyLerp.h.
const fs = require('node:fs');
const path = require('node:path');
const { Package13 } = require('./package13');
const { load, readProps } = require('./tagged');
const { R } = require('./legacy');

const runtime = require('./runtime');
const NORMAL_TEMPLATE = 'Animation/Game/MainPlayer/Combat/Melee/TwoHanded/WideGrip/UpperBody/TwoHanded_Loop_Swing1_InMotion_120fps';
const ADDITIVE_TEMPLATE = 'Animation/Game/MainPlayer/Combat/Melee/DualWield/Crouch_DualWield_Harvesting_Swing1_HipAdditive';
const BONE_CODEC = 'AnimCompress_BitwiseCompressOnly_1';
const CURVE_CODEC = '/Engine/Animation/DefaultAnimCurveCompressionSettings.DefaultAnimCurveCompressionSettings:CurveCompressionCodec';
const int = v => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
const float = v => { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; };
const string = s => Buffer.concat([int(Buffer.byteLength(s, 'latin1') + 1), Buffer.from(s + '\0', 'latin1')]);
const fname = (p, s) => Buffer.concat([int(p.nameIndex(s)), int(0)]);

function readACLD(file) {
  const b = Buffer.isBuffer(file) ? file : fs.readFileSync(file);
  if (b.toString('ascii', 0, 4) !== 'ACLD') throw Error('Invalid decoded ACL magic');
  const tracks = b.readUInt32LE(4), frames = b.readUInt32LE(8), sampleRate = b.readFloatLE(12);
  if (!(tracks > 0 && tracks < 10000 && frames > 0 && frames < 100000 && sampleRate > 0)) throw Error('Invalid ACL dimensions');
  if (b.length !== 16 + tracks * frames * 40) throw Error('Truncated decoded ACL');
  let maxQuaternionNormError = 0;
  for (let a = 16; a < b.length; a += 40) {
    for (let j = 0; j < 10; j++) if (!Number.isFinite(b.readFloatLE(a + 4 * j))) throw Error('Non-finite pose at ' + a);
    const norm = Math.hypot(...Array.from({ length: 4 }, (_, j) => b.readFloatLE(a + 4 * j)));
    maxQuaternionNormError = Math.max(maxQuaternionNormError, Math.abs(norm - 1));
    if (Math.abs(norm - 1) > 0.001) throw Error('Non-unit quaternion at ' + a + ': ' + norm);
  }
  return { b, tracks, frames, sampleRate, maxQuaternionNormError };
}

function parseNative13(ua, ue) {
  const p = load(ua, ue), e = p.exports.find(e => e.className === 'AnimSequence');
  if (!e) throw Error('Not an AnimSequence');
  const r = new R(p.body, e.propsEnd), objectGuidFlag = r.i32();
  if (objectGuidFlag !== 0) throw Error('Unexpected object GUID flag');
  r.skip(16); // Skeleton virtual-bone GUID from UAnimationAsset.
  const strip = p.body.subarray(r.p, r.p + 2); r.skip(2);
  if (!(strip[0] & 1)) throw Error('Expected stripped editor animation data');
  if (r.i32() !== 1) throw Error('Missing compressed animation');
  const rawSize = r.i32(), n = r.i32(), map = Array.from({ length: n }, () => r.i32());
  const curveCount = r.i32(), curveNames = [];
  for (let i = 0; i < curveCount; i++) { const ix = r.i32(), num = r.i32(); curveNames.push(p.names[ix] + (num ? '_' + (num - 1) : '')); }
  const bulkBytes = r.i32();
  if (r.i32() !== 0) throw Error('Only inline Mac animation data supported');
  const bulk = p.body.subarray(r.p, r.p + bulkBytes); r.skip(bulkBytes);
  const boneCodec = r.str(), curveCodec = r.str(), curveBytes = r.i32();
  const curves = p.body.subarray(r.p, r.p + curveBytes); r.skip(curveBytes);
  const frames = r.i32();
  const key = r.b[r.p++], translation = r.b[r.p++], rotation = r.b[r.p++], scale = r.b[r.p++];
  const streamBytes = r.i32(), trackOffsetCount = r.i32(), scaleOffsetCount = r.i32(), scaleStripSize = r.i32();
  const useRaw = r.i32();
  if (r.p !== e.offset + e.size) throw Error('Unexpected native tail size');
  if (bulkBytes !== (trackOffsetCount + scaleOffsetCount) * 4 + streamBytes) throw Error('Incorrect native buffer sizes');
  const offsets = Array.from({ length: trackOffsetCount }, (_, i) => bulk.readInt32LE(i * 4));
  const scales = Array.from({ length: scaleOffsetCount }, (_, i) => bulk.readInt32LE((trackOffsetCount + i) * 4));
  const stream = bulk.subarray((trackOffsetCount + scaleOffsetCount) * 4);
  return { p, e, rawSize, map, curveNames, curves, bulkBytes, boneCodec, curveCodec, frames, key, translation, rotation, scale, streamBytes, offsets, scales, scaleStripSize, useRaw, stream };
}

function encodePoses(decoded, sourceTracks) {
  const { b, tracks, frames } = decoded;
  const offsets = [], scales = [], parts = [];
  let byteOffset = 0, maxNormalizationChange = 0;
  for (const track of sourceTracks) {
    const positions = Buffer.alloc(frames * 12), rotations = Buffer.alloc(frames * (frames === 1 ? 12 : 16)), scale = Buffer.alloc(frames * 12);
    for (let frame = 0; frame < frames; frame++) {
      const src = 16 + (frame * tracks + track) * 40;
      const q = Array.from({ length: 4 }, (_, j) => b.readFloatLE(src + j * 4));
      const norm = Math.hypot(...q);
      for (let j = 0; j < 4; j++) {
        const v = q[j] / norm;
        maxNormalizationChange = Math.max(maxNormalizationChange, Math.abs(v - q[j]));
        if (frames > 1 || j < 3) rotations.writeFloatLE(frames === 1 && q[3] < 0 ? -v : v, frame * (frames === 1 ? 12 : 16) + j * 4);
      }
      b.copy(positions, frame * 12, src + 16, src + 28);
      b.copy(scale, frame * 12, src + 28, src + 40);
    }
    const posOffset = byteOffset; parts.push(positions); byteOffset += positions.length;
    const rotOffset = byteOffset; parts.push(rotations); byteOffset += rotations.length;
    const scaleOffset = byteOffset; parts.push(scale); byteOffset += scale.length;
    offsets.push(posOffset, frames, rotOffset, frames); scales.push(scaleOffset, frames);
  }
  const stream = Buffer.concat(parts), bulk = Buffer.concat([Buffer.concat(offsets.map(int)), Buffer.concat(scales.map(int)), stream]);
  return { offsets, scales, stream, bulk, maxNormalizationChange };
}

function validateCurves(curveNames, bytes) {
  if (!curveNames.length) { if (bytes.length) throw Error('Curve bytes without curve names'); return; }
  // CompressedRichCurve uses twelve-byte descriptors on both source and target.
  if (bytes.length < 12 * curveNames.length) throw Error('Truncated RichCurve descriptors');
  for (let i = 0; i < curveNames.length; i++) {
    const off = bytes.readInt32LE(i * 12 + 8);
    if (off < curveNames.length * 12 || off > bytes.length) throw Error('Invalid RichCurve key offset');
    if (bytes[i * 12] > 5 || bytes[i * 12 + 1] > 1) throw Error('Unknown RichCurve compression format');
  }
}

function mapProperty(p, indices, templateProperty, body) {
  const outer = Buffer.from(body.subarray(templateProperty.start, templateProperty.valueAt));
  const structHeader = Buffer.from(body.subarray(templateProperty.valueAt + 4, templateProperty.valueAt + 53));
  const rows = indices.map(index => Buffer.concat([fname(p, 'BoneTreeIndex'), fname(p, 'IntProperty'), int(4), int(0), Buffer.from([0]), int(index), fname(p, 'None')]));
  const payload = Buffer.concat(rows); structHeader.writeInt32LE(payload.length, 16);
  const value = Buffer.concat([int(indices.length), structHeader, payload]);
  outer.writeInt32LE(value.length, 16);
  return Buffer.concat([outer, value]);
}

function makeProperty(p, name, type, value, extra) {
  return Buffer.concat([fname(p, name), fname(p, type), int(value.length), int(0), extra || Buffer.alloc(0), Buffer.from([0]), value]);
}

function convertSequence(meta, aclFile, outBase, options = {}) {
  const decoded = readACLD(aclFile), props = meta.properties || {}, additive = !!props.AdditiveAnimType && props.AdditiveAnimType !== 'AAT_None';
  const templateBase = options.templateBase || path.join(runtime.current().targetDir, additive ? ADDITIVE_TEMPLATE : NORMAL_TEMPLATE);
  const pkg = Package13.read(templateBase), nativeTemplate = parseNative13(pkg.ua, pkg.ue), { p, e } = nativeTemplate;
  if (p.exports.length !== 1) throw Error('Sequence template must have one export');
  const allowedProperties = new Set(['NumFrames', 'TrackToSkeletonMapTable', 'BoneCompressionSettings', 'CurveCompressionSettings', 'AdditiveAnimType', 'RefPoseType', 'RefPoseSeq', 'RefFrameIndex', 'RetargetSource', 'SequenceLength', 'Skeleton', 'RateScale', 'bEnableRootMotion', 'bForceRootLock', 'bUseNormalizedRootMotionScale']);
  for (const t of e.props) if (!allowedProperties.has(t.name)) throw Error('Unexpected template behavior property: ' + t.name);
  // User data the cooker stripped (editor-only objects) leaves null entries: nothing to carry over.
  // `options.droppedProperties` are 17.40 properties the caller checked change nothing in 13.40.
  const stripped = name => (name === 'AssetUserData' && Array.isArray(props[name]) && props[name].every(entry => !entry)) || (options.droppedProperties || []).includes(name);
  for (const name of Object.keys(props)) if (!allowedProperties.has(name) && !stripped(name)) throw Error(meta.name + ': unhandled source property: ' + name);
  const sourceMap = meta.compressedTrackToSkeletonMapTable;
  if (!Array.isArray(sourceMap) || sourceMap.length !== decoded.tracks) throw Error(meta.name + ': source track count mismatch');
  const targetMap = meta.trackMap13 || (options.boneRemap ? sourceMap.map(i => options.boneRemap[i] ?? -1) : null);
  if (!targetMap) throw Error(meta.name + ': explicit skeleton remapping is required');
  const sourceTracks = [], map = [];
  targetMap.forEach((bone, track) => { if (bone >= 0) { sourceTracks.push(track); map.push(bone); } });
  if (!map.length || new Set(map).size !== map.length) throw Error(meta.name + ': empty or duplicate bone mapping');
  const frames = decoded.frames, sequenceLength = meta.SequenceLength;
  if (frames !== meta.NumFrames || !(sequenceLength > 0) || Math.abs(sequenceLength - (frames - 1) / decoded.sampleRate) > 0.002) throw Error(meta.name + ': frame timing mismatch');
  const encoded = encodePoses(decoded, sourceTracks);
  const rawSourceMap = meta.rawTrackToSkeletonMapTable || sourceMap;
  const rawMap = rawSourceMap.map(i => options.boneRemap ? options.boneRemap[i] ?? -1 : i).filter(i => i >= 0);
  const ownPath = (meta.path || '').replace(/\.uasset$/, '');
  const packagePath = ownPath.startsWith('/Game/') ? ownPath : '/Game/' + ownPath.replace(/^.*?Content\//, '').replace(/^\//, '');
  pkg.rename(e.name, meta.name);
  const oldPath = pkg.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + e.name));
  if (!oldPath) throw Error('Missing template package path');
  pkg.rename(oldPath, packagePath);
  if (options.skeletonPath) {
    const skeletonName = e.props.find(t => t.name === 'Skeleton')?.value;
    const skeleton = p.imports.find(i => i.name === skeletonName && i.className === 'Skeleton');
    const owner = skeleton && p.imports[-skeleton.outer - 1];
    if (!owner || !options.virtualBoneGuid || options.virtualBoneGuid.length !== 16)
      throw Error('Sequence skeleton replacement requires a virtual bone GUID');
    pkg.rename(owner.name, options.skeletonPath);
    pkg.rename(skeletonName, path.posix.basename(options.skeletonPath));
  }
  // An additive sequence keeps its template's base pose unless the source names its own (options.refPosePath, a
  // package path): the template's RefPoseSeq import then takes that path and name.
  const templatePose = e.props.find(t => t.name === 'RefPoseSeq')?.value, refPosePath = options.refPosePath ?? meta.refPosePath;
  let expectedPose = templatePose;
  if (additive && refPosePath) {
    const pose = p.imports.find(i => i.name === templatePose && i.className === 'AnimSequence'), posePackage = pose && p.imports[-pose.outer - 1];
    if (!posePackage) throw Error('Missing template additive base pose import');
    expectedPose = path.posix.basename(refPosePath);
    pkg.rename(posePackage.name, refPosePath);
    pkg.rename(templatePose, expectedPose);
  }
  const curveNames = meta.compressedCurveNames || [], curveBytes = Buffer.from(meta.compressedCurveBytesHex || '', 'hex');
  if (meta.curveCodecPath && meta.curveCodecPath !== CURVE_CODEC) throw Error(meta.name + ': unsupported source curve codec');
  validateCurves(curveNames, curveBytes);
  const propParts = [], present = new Set();
  for (const t of e.props) {
    present.add(t.name);
    if (t.name === 'TrackToSkeletonMapTable') { propParts.push(mapProperty(pkg, rawMap, t, p.body)); continue; }
    let bytes = Buffer.from(p.body.subarray(t.start, t.valueAt + t.size));
    if (t.name === 'NumFrames') bytes.writeInt32LE(frames, t.valueAt - t.start);
    if (t.name === 'SequenceLength') bytes.writeFloatLE(sequenceLength, t.valueAt - t.start);
    if (t.name === 'RateScale') bytes.writeFloatLE(props.RateScale ?? 1, t.valueAt - t.start);
    if (t.name === 'RefFrameIndex') bytes.writeInt32LE(props.RefFrameIndex ?? 0, t.valueAt - t.start);
    if (t.name === 'RetargetSource' && (props.RetargetSource || options.skeletonPath))
      fname(pkg, props.RetargetSource || 'None').copy(bytes, t.valueAt - t.start);
    if ((t.name === 'AdditiveAnimType' || t.name === 'RefPoseType') && props[t.name]) fname(pkg, props[t.name]).copy(bytes, t.valueAt - t.start);
    propParts.push(bytes);
  }
  for (const name of ['RateScale', 'RefFrameIndex']) if (props[name] !== undefined && !present.has(name)) propParts.push(makeProperty(pkg, name, name === 'RateScale' ? 'FloatProperty' : 'IntProperty', name === 'RateScale' ? float(props[name]) : int(props[name])));
  for (const name of ['bEnableRootMotion', 'bForceRootLock', 'bUseNormalizedRootMotionScale']) if (props[name] && !present.has(name)) propParts.push(makeProperty(pkg, name, 'BoolProperty', Buffer.alloc(0), Buffer.from([1])));
  propParts.push(fname(pkg, 'None'));
  const nativePrefix = Buffer.from(p.body.subarray(e.propsEnd, e.propsEnd + 22));
  if (options.skeletonPath) options.virtualBoneGuid.copy(nativePrefix, 4);
  const native = Buffer.concat([
    nativePrefix, int(1), int(meta.compressedRawDataSize ?? rawMap.length * frames * 40), int(map.length), ...map.map(int),
    int(curveNames.length), ...curveNames.map(n => fname(pkg, n)), int(encoded.bulk.length), int(0), encoded.bulk,
    string(BONE_CODEC), string(CURVE_CODEC), int(curveBytes.length), curveBytes,
    int(frames), Buffer.from([0, 0, 0, 0]), int(encoded.stream.length), int(encoded.offsets.length), int(encoded.scales.length), int(2), int(0)
  ]);
  pkg.replaceExport(0, Buffer.concat([...propParts, native]));
  const result = pkg.write(outBase);
  const reread = parseNative13(result.ua, result.ue);
  const report = validateReadback(reread, decoded, sourceTracks, map);
  if (!reread.curves.equals(curveBytes) || JSON.stringify(reread.curveNames) !== JSON.stringify(curveNames)) throw Error('Curve bytes/names changed during packaging');
  const outputProps = Object.fromEntries(reread.e.props.map(t => [t.name, t]));
  if (outputProps.Notifies || outputProps.AuthoredSyncMarkers || outputProps.RateScale && outputProps.RateScale.value !== (props.RateScale ?? 1)) throw Error('Template introduced animation behavior');
  if (outputProps.AdditiveAnimType?.value !== props.AdditiveAnimType || outputProps.RefPoseType?.value !== props.RefPoseType) throw Error('Additive settings mismatch');
  if (additive && outputProps.RefPoseSeq?.value !== expectedPose) throw Error('Unexpected additive base pose reference');
  const rawProp = outputProps.TrackToSkeletonMapTable, rr = new R(reread.p.body, rawProp.valueAt), rawCount = rr.i32(); rr.skip(49);
  const readRaw = Array.from({ length: rawCount }, () => readProps(rr, reread.p.names, reread.p.ref).props.find(t => t.name === 'BoneTreeIndex')?.value ?? 0);
  if (JSON.stringify(readRaw) !== JSON.stringify(rawMap) || rr.p !== rawProp.valueAt + rawProp.size) throw Error('Raw track table mismatch');
  report.name = meta.name; report.path = packagePath; report.bytes = result.ua.length + result.ue.length;
  report.droppedTracks = sourceMap.length - map.length; report.curves = curveNames; report.additive = additive;
  report.normalizationChange = encoded.maxNormalizationChange;
  report.rawTracks = rawMap.length;
  return report;
}

function validateReadback(n, decoded, sourceTracks, map) {
  if (n.key || n.translation || n.rotation || n.scale || n.boneCodec !== BONE_CODEC || n.curveCodec !== CURVE_CODEC || n.useRaw || n.scaleStripSize !== 2) throw Error('Incorrect output codec configuration');
  if (JSON.stringify(map) !== JSON.stringify(n.map) || n.offsets.length !== map.length * 4 || n.scales.length !== map.length * 2 || n.frames !== decoded.frames) throw Error('Incorrect output track mapping');
  let maximumPositionError = 0, maximumScaleError = 0, maximumRotationError = 0;
  for (let track = 0; track < map.length; track++) for (let frame = 0; frame < n.frames; frame++) {
    const src = 16 + (frame * decoded.tracks + sourceTracks[track]) * 40;
    const po = n.offsets[track * 4] + frame * 12, ro = n.offsets[track * 4 + 2] + frame * (n.frames === 1 ? 12 : 16), so = n.scales[track * 2] + frame * 12;
    if (n.offsets[track * 4 + 1] !== n.frames || n.offsets[track * 4 + 3] !== n.frames || n.scales[track * 2 + 1] !== n.frames) throw Error('Incorrect per-track frame count');
    for (let j = 0; j < 3; j++) {
      maximumPositionError = Math.max(maximumPositionError, Math.abs(n.stream.readFloatLE(po + j * 4) - decoded.b.readFloatLE(src + 16 + j * 4)));
      maximumScaleError = Math.max(maximumScaleError, Math.abs(n.stream.readFloatLE(so + j * 4) - decoded.b.readFloatLE(src + 28 + j * 4)));
    }
    const q = Array.from({ length: 4 }, (_, j) => decoded.b.readFloatLE(src + j * 4));
    const outQ = Array.from({ length: 3 }, (_, j) => n.stream.readFloatLE(ro + j * 4));
    outQ.push(n.frames === 1 ? Math.sqrt(Math.max(0, 1 - outQ.reduce((s, x) => s + x * x, 0))) : n.stream.readFloatLE(ro + 12));
    let direct = 0, negated = 0;
    for (let j = 0; j < 4; j++) { direct += (q[j] - outQ[j]) ** 2; negated += (q[j] + outQ[j]) ** 2; }
    maximumRotationError = Math.max(maximumRotationError, Math.sqrt(Math.min(direct, negated)));
  }
  if (maximumPositionError || maximumScaleError || maximumRotationError > 0.000001) throw Error('Pose roundtrip failed');
  return { frames: n.frames, tracks: map.length, maximumPositionError, maximumScaleError, maximumRotationError };
}

module.exports = { readACLD, parseNative13, encodePoses, validateCurves, convertSequence, validateReadback };

