'use strict';
// Rebuild 13.40 Pickaxe_17 (Toothpick) with the 17.40 Historian_Male_Axe geometry, all LODs inline.
const fs = require('node:fs'), path = require('node:path');
const { parse } = require('./legacy'), { load } = require('./tagged'), { parse13, parse17 } = require('./skelmesh');
function validateCompatibleMesh(template, source) {
  if (!Number.isInteger(source.lodCount) || source.lodCount < 1 || source.lodCount > 8 || source.lodCount !== template.lodCount || source.lods.length !== source.lodCount) throw Error('Incompatible mesh LOD counts');
  if (source.boneCount !== template.boneCount || source.poseCount !== template.poseCount) throw Error('Incompatible mesh skeleton dimensions');
  if (source.bounds.length !== 28 || Array.from({ length: 7 }, (_, i) => source.bounds.readFloatLE(i * 4)).some(v => !Number.isFinite(v))) throw Error('Invalid mesh bounds');
  const materials = source.materials.readInt32LE(0); if (materials !== template.materials.readInt32LE(0)) throw Error('Incompatible mesh material slot counts');
  for (const lod of source.lods) {
    if (!Buffer.isBuffer(lod.data) || !lod.data.length || !lod.inlined && lod.data.length !== lod.sizeOnDisk) throw Error('Truncated mesh LOD payload');
    for (const bone of [...lod.required, ...lod.active]) if (!Number.isInteger(bone) || bone < 0 || bone >= source.boneCount) throw Error('Mesh LOD references an unknown bone');
    for (const section of lod.secs) {
      if (section.materialIndex < 0 || section.materialIndex >= materials || section.maxBoneInfluences < 1 || section.maxBoneInfluences > 8) throw Error('Unsupported mesh section material or bone influences');
      if (section.boneMap.some(b => b < 0 || b >= source.boneCount)) throw Error('Mesh section references an unknown bone');
    }
  }
}
function convertSkeletalMesh({ templateBase: toothBase, sourceAsset: histAsset, sourceBulk: histBulk, outBase, sourceNativeOffset }) {
if (!Number.isInteger(sourceNativeOffset) || sourceNativeOffset < 0) throw Error('An explicit verified sourceNativeOffset is required');
const ua = fs.readFileSync(toothBase + '.uasset'), ue = fs.readFileSync(toothBase + '.uexp');
const t = load(ua, ue), body = t.body, mesh = t.exports[0];
const native = mesh.propsEnd + 4, a = parse13(body, native);
const hb = fs.readFileSync(histAsset), b = parse17(hb, sourceNativeOffset, fs.readFileSync(histBulk));
if (a.lodCount !== b.lodCount) throw new Error(`LOD count ${a.lodCount} vs ${b.lodCount}`);
validateCompatibleMesh(a, b);
const w = []; const u8 = v => w.push(Buffer.from([v])), u16 = v => { const x = Buffer.alloc(2); x.writeUInt16LE(v); w.push(x); };
const i16 = v => { const x = Buffer.alloc(2); x.writeInt16LE(v); w.push(x); }, u32 = v => { const x = Buffer.alloc(4); x.writeUInt32LE(v >>> 0); w.push(x); };
const i32 = v => { const x = Buffer.alloc(4); x.writeInt32LE(v); w.push(x); }, raw = x => w.push(Buffer.from(x));
// Object GUID flag, strip flags (Toothpick), bounds (Historian)
raw(body.subarray(mesh.propsEnd, native)); raw(a.strip); raw(b.bounds);
// Materials: Toothpick's material and slot, Historian's UV densities
const mat = Buffer.from(a.materials); b.materials.copy(mat, 4 + 16, 4 + 16, 4 + 40); raw(mat);
// Same two bones and name map; Historian's reference pose
raw(body.subarray(a.skelAt, a.posesAt)); raw(hb.subarray(b.posesAt, b.posesEnd)); raw(body.subarray(a.posesEnd, a.skelEnd));
u32(1); i32(b.lodCount);
for (const lod of b.lods) {
  raw(lod.strip); u32(0); u32(1); i32(lod.required.length); lod.required.forEach(u16);
  i32(lod.secs.length);
  for (const s of lod.secs) {
    raw(s.strip); u16(s.materialIndex); u32(s.baseIndex); u32(s.numTriangles); u32(s.recomputeTangent); u32(s.castShadow); u32(s.baseVertexIndex);
    i32(s.clothMapping.length / 0x5c); raw(s.clothMapping); i32(s.boneMap.length); s.boneMap.forEach(u16);
    u32(s.numVertices); i32(s.maxBoneInfluences); i16(s.clothAssetIndex); raw(Buffer.from(s.clothGuid, 'hex')); i32(s.clothLod);
    i32(s.dupVertCount); raw(s.dupVert); i32(s.dupIdxCount); raw(s.dupIdx); u32(s.disabled);
  }
  i32(lod.active.length); lod.active.forEach(u16); u32(lod.data.length); raw(lod.data);
}
raw(body.subarray(a.tailAt, mesh.offset + mesh.size));
const newNative = Buffer.concat(w);
const oldNative = body.subarray(mesh.propsEnd, mesh.offset + mesh.size);
const delta = newNative.length - oldNative.length;
const newBody = Buffer.concat([body.subarray(0, mesh.propsEnd), newNative, body.subarray(mesh.offset + mesh.size)]);
const outUasset = Buffer.from(newBody.subarray(0, ua.length)), outUexp = newBody.subarray(ua.length);
const pkg = parse(ua);
outUasset.writeBigInt64LE(BigInt(mesh.size + delta), pkg.exports[0].at + 28);
for (const e of pkg.exports.slice(1)) outUasset.writeBigInt64LE(BigInt(e.offset + delta), e.at + 36);
outUasset.writeBigInt64LE(BigInt(pkg.summary.bulkDataStart + delta), pkg.summary.bulkDataStartAt);
fs.mkdirSync(path.dirname(outBase), { recursive: true });
fs.writeFileSync(outBase + '.uasset', outUasset); fs.writeFileSync(outBase + '.uexp', outUexp);
return { oldNativeSize: oldNative.length, nativeSize: newNative.length, lods: b.lodCount, bytes: outUasset.length + outUexp.length };
}
module.exports = { convertSkeletalMesh, validateCompatibleMesh };

