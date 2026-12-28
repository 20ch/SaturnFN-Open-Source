'use strict';
// FSkeletalMeshLODRenderData header (4.26 cooked) as seen in 13.40 and 17.40.
function C(b, p) {
  const c = { b, p };
  c.u8 = () => b[c.p++]; c.u16 = () => { const v = b.readUInt16LE(c.p); c.p += 2; return v; };
  c.i16 = () => { const v = b.readInt16LE(c.p); c.p += 2; return v; };
  c.u32 = () => { const v = b.readUInt32LE(c.p); c.p += 4; return v; }; c.i32 = () => { const v = b.readInt32LE(c.p); c.p += 4; return v; };
  c.take = n => { const v = b.subarray(c.p, c.p + n); c.p += n; return v; };
  return c;
}
function section(c, v17) {
  const s = { at: c.p };
  s.strip = [c.u8(), c.u8()]; s.materialIndex = c.u16(); s.baseIndex = c.u32(); s.numTriangles = c.u32();
  s.recomputeTangent = c.u32(); if (v17) s.maskChannel = c.u8(); s.castShadow = c.u32(); s.baseVertexIndex = c.u32();
  const cloth = c.i32(); s.clothMapping = c.take(cloth * 0x5c);
  const bm = c.i32(); s.boneMap = Array.from({ length: bm }, c.u16);
  s.numVertices = c.u32(); s.maxBoneInfluences = c.i32(); s.clothAssetIndex = c.i16();
  s.clothGuid = c.take(16).toString('hex'); s.clothLod = c.i32();
  s.tailAt = c.p;
  return s;
}
module.exports = { C, section };
