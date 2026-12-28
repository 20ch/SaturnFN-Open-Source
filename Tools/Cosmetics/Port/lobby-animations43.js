'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Cursor } = require('./lib/unversioned');
const { load: loadTagged, readProps } = require('./lib/tagged');
const { R } = require('./lib/legacy');
const { convertSequence, readACLD, validateCurves } = require('./lib/animations');
const { convertPackage } = require('./lib/package-convert');
const { TEMPLATES } = require('./emote');

const PLAYER_SKELETON = '/Game/' + TEMPLATES.skeleton;
const SEQUENCE_TEMPLATE = 'FortniteGame/Content/' + TEMPLATES.sequence;
const MONTAGE_PROPERTIES = new Set(['Skeleton', 'SequenceLength', 'RateScale', 'BlendIn', 'BlendOut',
  'CompositeSections', 'SlotAnimTracks', 'BlendOutTriggerTime', 'bEnableAutoBlendOut', 'SyncGroup', 'SyncSlotIndex', 'RawCurveData']);
const isMontage = item => item.kind === 'AnimMontage';
const packageOf = object => object.split('.')[0];

function count(c, limit) {
  const n = c.i32();
  if (n < 0 || n > limit) throw Error('Invalid animation data count ' + n);
  return n;
}

function nativeData(item) {
  return new Cursor(item.data.subarray(item.propertiesEnd, item.main.dataOffset + item.main.serialSize), item.pkg.names);
}

function sourceRig(item) {
  const c = nativeData(item);
  if (c.i32()) throw Error('Unexpected skeleton UObject GUID');
  const names = Array.from({ length: count(c, 4096) }, () => { const name = c.name(); c.i32(); return name; });
  const readPose = () => Array.from({ length: count(c, 4096) }, () => Array.from({ length: 10 }, () => c.f64()));
  const pose = readPose();
  if (names.length !== pose.length) throw Error('Reference pose and skeleton bone counts disagree');
  c.take(count(c, 4096) * 12);
  const retarget = new Map();
  for (let n = count(c, 1024); n--; ) {
    const name = c.name(); c.name(); retarget.set(name, readPose());
  }
  return { names: names.concat((item.values.VirtualBones || []).map(b => b.VirtualBoneName)), pose, retarget };
}

function targetBoneNames(uasset, uexp) {
  const p = loadTagged(uasset, uexp), e = p.exports.find(e => e.className === 'Skeleton');
  const c = new Cursor(p.body, p.names, e.propsEnd + 4);
  const names = Array.from({ length: count(c, 4096) }, () => { const name = c.name(); c.i32(); return name; });
  const virtual = e.props.find(p => p.name === 'VirtualBones');
  if (virtual) {
    const r = new R(p.body, virtual.valueAt), n = r.i32();
    r.skip(49);
    for (let i = 0; i < n; i++)
      names.push(readProps(r, p.names, p.ref).props.find(p => p.name === 'VirtualBoneName').value);
  }
  return names;
}

function readSequence(item) {
  const c = nativeData(item);
  if (c.i32()) throw Error('Unexpected animation UObject GUID');
  const virtualBoneGuid = c.take(16);
  if (!(c.u8() & 1)) throw Error('Expected a cooked animation sequence');
  c.u8();
  if (c.u32() !== 1) throw Error('Animation sequence does not have compressed data');
  const rawSize = c.u32();
  const trackMap = Array.from({ length: count(c, 4096) }, () => c.i32());
  const curveNames = Array.from({ length: count(c, 4096) }, () => c.name());
  const boneSize = count(c, 32 * 1024 * 1024);
  if (c.u32()) throw Error('Unsupported streamed animation sequence');
  const bones = c.take(boneSize);
  if (c.string() !== 'AnimBoneCompressionCodec_ACL_0') throw Error('Unsupported 43.11 bone animation codec');
  const curveCodec = c.string();
  const richCurve = curveCodec === '/Engine/Animation/DefaultAnimCurveCompressionSettings.DefaultAnimCurveCompressionSettings:CurveCompressionCodec';
  if (!richCurve && !curveCodec.endsWith(':AnimCurveCompressionCodec_ACL_0')) throw Error('Unsupported 43.11 curve animation codec');
  const curves = c.take(count(c, 32 * 1024 * 1024));
  if (richCurve) validateCurves(curveNames, curves);
  const frames = c.u32();
  if (c.u32() || c.at !== c.buffer.length || !frames) throw Error('Unsupported 43.11 animation tail');
  return { rawSize, trackMap, curveNames, bones, curves, richCurve, frames, virtualBoneGuid };
}

function richCurves(samples, names, frames, rate) {
  if (!names.length) return Buffer.alloc(0);
  if (samples.toString('ascii', 0, 4) !== 'ACLC' || samples.readUInt32LE(4) !== names.length ||
      samples.readUInt32LE(8) !== frames || !(Math.abs(samples.readFloatLE(12) - rate) <= rate * 1e-6) ||
      samples.length !== 16 + frames * names.length * 4) throw Error('ACL curve sample dimensions disagree');
  const descriptions = Buffer.alloc(12 * names.length), keys = [];
  let offset = descriptions.length;
  for (let track = 0; track < names.length; track++) {
    const values = Array.from({ length: frames }, (_, frame) => samples.readFloatLE(16 + (frame * names.length + track) * 4));
    const index = track * 12, uniform = values.every(value => value === values[0]);
    descriptions[index] = uniform ? 1 : 2; // constant or linear
    descriptions[index + 1] = 1; // 32-bit times
    descriptions.fill(4, index + 2, index + 4); // constant extrapolation
    descriptions.writeUInt32LE(offset, index + 8);
    if (uniform) descriptions.writeFloatLE(values[0], index + 4);
    else {
      descriptions.writeUInt32LE(frames, index + 4);
      const data = Buffer.alloc(frames * 8);
      values.forEach((value, frame) => {
        data.writeFloatLE(frame / rate, frame * 4);
        data.writeFloatLE(value, (frame + frames) * 4);
      });
      keys.push(data);
      offset += data.length;
    }
  }
  const packed = Buffer.concat([descriptions, ...keys]);
  validateCurves(names, packed);
  return packed;
}

function expandWrappedPoses(samples, timing, frames, duration, aclDuration) {
  const frameBytes = timing.tracks * 40;
  if (frames !== timing.frames + 1 || !Number.isFinite(duration) || Math.abs(duration - timing.frames / timing.sampleRate) > 0.002 ||
      !Number.isFinite(aclDuration) || Math.abs(duration - aclDuration) > 0.002)
    throw Error('ACL pose frames disagree with the authored animation duration');
  const expanded = Buffer.concat([samples, samples.subarray(16, 16 + frameBytes)]);
  expanded.writeUInt32LE(frames, 8);
  return expanded;
}

function readLobbyMontages(item, load, imported) {
  if (!isMontage(item)) throw Error('Expected a lobby montage at ' + item.source);
  const companions = item.pkg.exports.filter(e => e.className.endsWith('.FortAnimNotifyState_PlaySyncedMontage'));
  if (companions.length > 1) throw Error('Multiple synced lobby notifies in ' + item.source);
  const montage = item.imports || (companions.length ? resolveCompanions(item) : []);
  const secondary = montage.filter(i => i?.className === '/Script/Engine.AnimMontage');
  if (secondary.length !== companions.length) throw Error('Unexpected synced lobby montages in ' + item.source);
  return [item, ...secondary.map(i => load(i.packagePath))].map(m => {
    const tracks = m.values.SlotAnimTracks;
    if (tracks.length !== 1 || tracks[0].AnimTrack.AnimSegments.length !== 1)
      throw Error('Unexpected lobby montage tracks in ' + m.source);
    const sequence = load(imported(m, tracks[0].AnimTrack.AnimSegments[0].AnimReference).packagePath);
    const raw = readSequence(sequence);
    return { montage: m, sequence, raw, curveNames: [...new Set(raw.curveNames.concat(
      (m.values.RawCurveData?.FloatCurves || []).map(curve => curve.CurveName)))] };
  });
}

function resolveCompanions(item) {
  const { resolveImports } = require('./lib/zen-imports');
  return item.imports = resolveImports(item.pkg).imports;
}

function sequenceWriter(ctx, { load, imported, fileOf, inPort }, scratch = 'lobby-animation') {
  const { tools, config, workDir, outputDir } = ctx, work = path.join(workDir, scratch);
  fs.mkdirSync(work, { recursive: true });
  const decoder = config.aclDecoder || path.join(config.toolsDir, 'decode-acl');
  const decode = (basename, bytes, reference) => {
    const input = path.join(work, basename + '.acl'), output = path.join(work, basename + '.decoded');
    fs.writeFileSync(input, bytes);
    const result = spawnSync(decoder, [input, output, ...(reference ? [reference] : [])], { encoding: 'utf8' });
    if (result.status !== 0) throw Error(basename + ': ' + (result.stderr || result.error?.message));
    return { samples: fs.readFileSync(output), metadata: result.stdout };
  };
  const template = path.join(work, 'native-sequence');
  for (const ext of ['.uasset', '.uexp']) fs.writeFileSync(template + ext, tools.readTarget(SEQUENCE_TEMPLATE + ext));
  const targetNames = targetBoneNames(...['.uasset', '.uexp'].map(ext => tools.readTarget(fileOf(PLAYER_SKELETON, ext))));
  const knownBones = new Map(targetNames.map((name, i) => [name.toLowerCase(), i]));
  const rigs = new Map();
  return (sequence, raw = readSequence(sequence)) => {
    const sk = imported(sequence, sequence.values.Skeleton);
    if (!rigs.has(sk.packagePath)) rigs.set(sk.packagePath, sourceRig(load(sk.packagePath)));
    const rig = rigs.get(sk.packagePath), native = sk.packagePath === PLAYER_SKELETON;
    const skeletonPath = native ? sk.packagePath : inPort(sk.packagePath), retarget = sequence.values.RetargetSource;
    const support = retarget ? rig.retarget.get(retarget) : rig.pose;
    if (!support) throw Error('Unknown source retarget pose ' + retarget);
    const ref = Buffer.alloc(raw.trackMap.length * 40);
    raw.trackMap.forEach((bone, track) => {
      // A virtual bone (weapon attach points) has no pose of its own and no 13.40 track: identity decodes it.
      const transform = support[bone] ?? (/^VB /.test(rig.names[bone] ?? '') ? [0, 0, 0, 1, 0, 0, 0, 1, 1, 1] : null);
      if (!transform) throw Error(sequence.source + ': missing default pose for ' + rig.names[bone]);
      transform.forEach((value, i) => ref.writeFloatLE(value, track * 40 + i * 4));
    });
    const name = sequence.main.name, reference = path.join(work, name + '.reference');
    fs.writeFileSync(reference, ref);
    const { samples, metadata } = decode(name, raw.bones, reference), timing = readACLD(samples);
    // ACL may use the first sample again at the end. The legacy codec stores that final sample explicitly.
    const poses = timing.frames === raw.frames ? samples
      : expandWrappedPoses(samples, timing, raw.frames, sequence.values.SequenceLength, JSON.parse(metadata).duration);
    const curves = raw.richCurve || !raw.curveNames.length ? raw.curves
      : richCurves(decode(name + '-curves', raw.curves).samples, raw.curveNames, raw.frames, timing.sampleRate);
    const targetPath = inPort(sequence.source), trackMap13 = native
      ? raw.trackMap.map(i => knownBones.get(rig.names[i]?.toLowerCase()) ?? -1) : raw.trackMap;
    const boneRemap = native ? rig.names.map(name => knownBones.get(name.toLowerCase()) ?? -1) : undefined;
    const result = convertSequence({
      name, path: targetPath, properties: {
        ...(retarget && { RetargetSource: retarget }),
        ...Object.fromEntries(['RateScale', 'bEnableRootMotion', 'bForceRootLock', 'bUseNormalizedRootMotionScale']
          .filter(key => Object.hasOwn(sequence.values, key)).map(key => [key, sequence.values[key]])),
      }, NumFrames: raw.frames,
      SequenceLength: sequence.values.SequenceLength, compressedRawDataSize: raw.rawSize,
      compressedTrackToSkeletonMapTable: raw.trackMap, trackMap13,
      compressedCurveNames: raw.curveNames, compressedCurveBytesHex: curves.toString('hex'),
    }, poses, path.join(outputDir, fileOf(targetPath, '')), {
      templateBase: template, boneRemap,
      ...(!native && { skeletonPath, virtualBoneGuid: raw.virtualBoneGuid }),
    });
    return { sequence: targetPath, skeleton: skeletonPath, skeletonImport: sk,
      duration: sequence.values.SequenceLength, ...result,
      droppedBones: raw.trackMap.filter((_, track) => trackMap13[track] < 0).map(bone => rig.names[bone]) };
  };
}

function buildLobbyAnimations(ctx, groups, { load, imported, fileOf, inPort, legacyOptions }) {
  const { outputDir } = ctx;
  const writeSequence = sequenceWriter(ctx, { load, imported, fileOf, inPort });
  const reports = [];
  for (const { montage, sequence, raw } of groups) {
    const { skeletonImport: sk, ...result } = writeSequence(sequence, raw);
    const { sequence: targetPath, skeleton: skeletonPath } = result;
    const converted = convertPackage({
      source: montage.data, ...legacyOptions, allowUE5: true, tolerateUnresolved: true,
      substitutes: { [packageOf(sequence.source) + '.' + sequence.main.name]: targetPath + '.' + sequence.main.name,
        [sk.path]: skeletonPath + '.' + sk.name },
      rules: {
        AnimMontage: properties => properties.filter(p => MONTAGE_PROPERTIES.has(p.name)),
        FloatCurve: properties => properties.map(p => p.name === 'CurveName'
          ? { ...p, name: 'Name', field: { type: 'StructProperty', struct: 'SmartName' }, value: { native: p.value } }
          : p),
      },
      dropClasses: { FortAnimNotifyState_PlaySyncedMontage: true },
      tails: { AnimMontage: c => c.take(16) },
    });
    if (Object.keys(converted.report.incompatible).length || converted.report.droppedSet.length)
      throw Error(montage.source + ': incompatible montage fields ' + JSON.stringify(converted.report));
    const targetMontage = inPort(montage.source);
    for (const [ext, data] of [['.uasset', converted.uasset], ['.uexp', converted.uexp]]) {
      const filename = path.join(outputDir, fileOf(targetMontage, ext));
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      fs.writeFileSync(filename, data);
    }
    reports.push({ montage: targetMontage, ...result });
  }
  return reports;
}

module.exports = { readLobbyMontages, buildLobbyAnimations, richCurves, sequenceWriter, expandWrappedPoses };
