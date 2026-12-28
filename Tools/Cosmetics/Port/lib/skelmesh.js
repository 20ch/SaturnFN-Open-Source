'use strict';
// Native USkeletalMesh data of the 13.40 (inline LODs) and 17.40 (streamed LODs) cooked formats.
const { C, section } = require('./lod'), { streamed, tail } = require('./stream');
function head(b, p) {
  const c = C(b, p), h = { strip: c.take(2) };
  h.boundsAt = c.p; h.bounds = c.take(28);
  const mats = c.i32(); h.materialsAt = c.p - 4; c.take(mats * 40); h.materials = b.subarray(h.materialsAt, c.p);
  h.skelAt = c.p;
  const bones = c.i32(); h.boneCount = bones; c.take(bones * 12); h.posesAt = c.p; const poses = c.i32(); h.poseCount = poses; c.take(poses * 40); h.posesEnd = c.p;
  const map = c.i32(); c.take(map * 12); h.skelEnd = c.p;
  h.cooked = c.u32();
  return { h, c };
}
function sectionsAndBones(c, v17) {
  const n = c.i32(), secs = [];
  for (let i = 0; i < n; i++) {
    const s = section(c, v17); const dv = c.i32(); s.dupVert = c.take(dv * 4); s.dupVertCount = dv;
    const di = c.i32(); s.dupIdx = c.take(di * 8); s.dupIdxCount = di; s.disabled = c.u32(); secs.push(s);
  }
  const ab = c.i32(); const active = Array.from({ length: ab }, c.u16); const buffersSize = c.u32();
  return { secs, active, buffersSize };
}
function parse13(b, nativeStart) {
  const { h, c } = head(b, nativeStart);
  h.lodCount = c.i32(); h.lods = [];
  for (let i = 0; i < h.lodCount; i++) {
    const lod = { at: c.p, strip: c.take(2), cookedOut: c.u32(), inlined: c.u32() };
    const rb = c.i32(); lod.required = Array.from({ length: rb }, c.u16);
    Object.assign(lod, sectionsAndBones(c, false));
    lod.dataAt = c.p; const s = streamed(b, c.p), t = tail(b, s.r.swAt); lod.dataEnd = t.r.end + 4; c.p = lod.dataEnd;
    h.lods.push(lod);
  }
  h.tailAt = c.p;
  return h;
}
function parse17(b, nativeStart, ubulk) {
  const { h, c } = head(b, nativeStart);
  h.extra = c.u32(); h.lodCount = c.i32(); h.lods = [];
  const header = /0101000000000[01]00000002000000/;
  for (let i = 0; i < h.lodCount; i++) {
    if (i && !h.lods[i - 1].inlined) { // skip the previous streamed LOD's availability info
      const hex = b.toString('hex', c.p, Math.min(b.length, c.p + 4096)); let k = -1;
      for (let m = hex.search(header); m >= 0; m = -1) k = m;
      const re = new RegExp(header.source, 'g'); let mm; while ((mm = re.exec(hex))) { if (mm.index % 2 === 0) { k = mm.index; break; } }
      if (k < 0) throw new Error('LOD header ' + i); c.p += k / 2;
    }
    const lod = { at: c.p, strip: c.take(2), cookedOut: c.u32(), inlined: c.u32() };
    const rb = c.i32(); lod.required = Array.from({ length: rb }, c.u16);
    Object.assign(lod, sectionsAndBones(c, true));
    if (lod.inlined) {
      const s = streamed(b, c.p), t = tail(b, s.r.swAt); lod.data = b.subarray(c.p, t.r.end + 4); c.p = t.r.end + 4;
    } else {
      lod.bulkFlags = c.u32(); lod.count = c.i32(); lod.sizeOnDisk = c.i32(); lod.offset = Number(b.readBigInt64LE(c.p)); c.p += 8;
      lod.data = ubulk.subarray(lod.offset, lod.offset + lod.sizeOnDisk);
    }
    h.lods.push(lod);
  }
  h.tailAt = c.p;
  return h;
}
module.exports = { parse13, parse17, head };
