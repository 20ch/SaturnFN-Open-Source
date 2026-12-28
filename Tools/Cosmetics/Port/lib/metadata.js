'use strict';
const fs = require('node:fs'), path = require('node:path');
const { parsePackage } = require('./zen'), { Reader, props } = require('./readprops');
/** True when an unversioned property block holds no value: Blueprint notify instances (no schema in the mappings)
 *  usually serialize nothing but their fragment header. */
function serializesNothing(bytes, at) {
  for (let p = at; p + 2 <= bytes.length; p += 2) { const h = bytes.readUInt16LE(p); if (h >> 9) return false; if (h & 256) return true; }
  return false;
}
function animationMetadata({ assetDirectories, skeletonFile, outputFile }) {
  const files = [];
  const visit = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, e.name); if (e.isDirectory()) visit(file); else if (file.endsWith('.uasset') && !e.name.startsWith('._')) files.push(file); } };   // ._ = AppleDouble on exFAT
  for (const directory of assetDirectories) visit(directory);
  const out = [];
  for (const file of new Set(files)) {
    const b = fs.readFileSync(file), pkg = parsePackage(b);
    for (const exp of pkg.exports.filter(e => /\.(AnimSequence|AnimMontage)$/.test(e.className))) {
      const r = new Reader(b, pkg.names, exp.dataOffset), properties = props(r, exp.className.split('.').pop()), end = r.p;
      const data = { name: exp.name, path: pkg.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + exp.name)), file, className: exp.className,
        properties, NumFrames: properties.NumFrames, SequenceLength: properties.SequenceLength,
        skeleton: pkg.names.find(n => n.endsWith('/' + path.basename(skeletonFile, '.uasset'))), propertiesEnd: end - exp.dataOffset, nativeEnd: exp.dataOffset + exp.serialSize,
        exports: pkg.exports.map(e => ({ name: e.name, className: e.className })), names: pkg.names, exportProperties: {} };
      for (const e of pkg.exports) {
        const rr = new Reader(b, pkg.names, e.dataOffset);
        try { data.exportProperties[e.name] = props(rr, e.className.split('.').pop()); }
        catch (error) { data.exportProperties[e.name] = serializesNothing(b, e.dataOffset) ? {} : { error: error.message }; }
      }
      if (exp.className.endsWith('AnimSequence')) {
        r.p = end + 20; data.stripFlags = [r.u8(), r.u8()]; if (r.i32() !== 1) throw Error('No compressed animation: ' + exp.name);
        data.compressedRawDataSize = r.i32(); let n = r.i32(); data.compressedTrackToSkeletonMapTable = Array.from({ length: n }, () => r.i32());
        n = r.i32(); data.compressedCurveNames = Array.from({ length: n }, () => r.name());
        const size = r.i32(), bulk = r.i32(); if (bulk) throw Error('External ACL streaming is unsupported: ' + exp.name);
        data.aclOffset = r.p; data.aclSize = size; r.p += size; data.boneCodecDDCHandle = r.str(); data.curveCodecPath = r.str();
        n = r.i32(); data.compressedCurveBytesHex = b.subarray(r.p, r.p + n).toString('hex'); r.p += n;
        data.codecMetadataHex = b.subarray(r.p, exp.dataOffset + exp.serialSize).toString('hex');
        data.rawTrackToSkeletonMapTable = properties.TrackToSkeletonMapTable?.map(t => t.BoneTreeIndex ?? 0);
        if (data.aclSize !== b.readUInt32LE(data.aclOffset) || b.readUInt32LE(data.aclOffset + 8) !== 0xac11ac11) throw Error('ACL buffer mismatch: ' + exp.name);
      }
      out.push(data);
    }
  }
  const sb = fs.readFileSync(skeletonFile), sp = parsePackage(sb), se = sp.exports.find(e => e.className.endsWith('.Skeleton'));
  if (!se) throw Error('Source skeleton export missing');
  const sr = new Reader(sb, sp.names, se.dataOffset), properties = props(sr, 'Skeleton'); sr.p += 4;
  let n = sr.i32(); const bones = Array.from({ length: n }, (_, index) => ({ index, name: sr.name(), parent: sr.i32() }));
  n = sr.i32(); const refPose = Array.from({ length: n }, () => ({ rotation: Array.from({ length: 4 }, () => sr.float()), translation: Array.from({ length: 3 }, () => sr.float()), scale: Array.from({ length: 3 }, () => sr.float()) }));
  if (outputFile) { fs.mkdirSync(path.dirname(outputFile), { recursive: true }); fs.writeFileSync(outputFile, JSON.stringify(out, null, 2) + '\n'); }
  return { animations: out, skeleton: { bones, refPose, properties } };
}
module.exports = { animationMetadata };
