'use strict';
// UE 4.26 cooked (legacy) package header: names, imports, exports.
class R {
  constructor(b, p = 0) { this.b = b; this.p = p; }
  i32() { const v = this.b.readInt32LE(this.p); this.p += 4; return v; }
  u32() { const v = this.b.readUInt32LE(this.p); this.p += 4; return v; }
  i64() { const v = Number(this.b.readBigInt64LE(this.p)); this.p += 8; return v; }
  str() { const l = this.i32(); if (!l) return ''; const s = l < 0 ? this.b.toString('utf16le', this.p, this.p - l * 2 - 2) : this.b.toString('latin1', this.p, this.p + l - 1); this.p += l < 0 ? -l * 2 : l; return s; }
  skip(n) { this.p += n; }
}
function parse(buf) {
  const r = new R(buf), s = {};
  s.tag = r.u32(); s.legacy = r.i32(); r.i32(); s.ue4 = r.i32(); s.lic = r.i32();
  const cv = r.i32(); s.customVersionsAt = r.p; r.skip(cv * 20);
  s.totalHeaderSizeAt = r.p; s.totalHeaderSize = r.i32(); s.folder = r.str(); s.flagsAt = r.p; s.flags = r.u32();
  s.nameCount = r.i32(); s.nameOffset = r.i32();
  if (!(s.flags & 0x80000000)) s.localizationId = r.str();
  s.gatherCount = r.i32(); s.gatherOffset = r.i32();
  s.exportCount = r.i32(); s.exportOffset = r.i32(); s.importCount = r.i32(); s.importOffset = r.i32();
  s.dependsOffset = r.i32(); s.softCount = r.i32(); s.softOffset = r.i32(); s.searchableOffset = r.i32(); s.thumbOffset = r.i32();
  s.guid = buf.subarray(r.p, r.p + 16); r.skip(16);
  const gens = r.i32(); r.skip(gens * 8);
  r.skip(10); r.str(); r.skip(10); r.str();
  s.compression = r.u32(); const chunks = r.i32(); r.skip(chunks * 16); s.source = r.u32();
  const add = r.i32(); for (let i = 0; i < add; i++) r.str();
  s.assetRegistryOffset = r.i32(); s.bulkDataStartAt = r.p; s.bulkDataStart = r.i64(); s.worldTile = r.i32();
  const ids = r.i32(); r.skip(ids * 4); s.preloadCount = r.i32(); s.preloadOffset = r.i32();
  s.summaryEnd = r.p;
  const names = []; r.p = s.nameOffset;
  for (let i = 0; i < s.nameCount; i++) { names.push(r.str()); r.skip(4); }
  const N = (i, n) => (names[i] ?? `#${i}`) + (n ? `_${n - 1}` : '');
  const imports = []; r.p = s.importOffset;
  for (let i = 0; i < s.importCount; i++) {
    const cp = N(r.i32(), r.i32()), cn = N(r.i32(), r.i32()), outer = r.i32(), on = N(r.i32(), r.i32());
    imports.push({ classPackage: cp, className: cn, outer, name: on });
  }
  const exports = []; r.p = s.exportOffset;
  for (let i = 0; i < s.exportCount; i++) {
    const at = r.p, cls = r.i32(), sup = r.i32(), tmpl = r.i32(), outer = r.i32(), name = N(r.i32(), r.i32()), flags = r.u32();
    const size = r.i64(), offset = r.i64(); r.p = at + 104;
    exports.push({ at, cls, sup, tmpl, outer, name, flags, size, offset });
  }
  const ref = i => i < 0 ? imports[-i - 1]?.name : i > 0 ? exports[i - 1]?.name : null;
  for (const e of exports) e.className = e.cls < 0 ? imports[-e.cls - 1].name : ref(e.cls);
  return { summary: s, names, imports, exports, ref };
}
module.exports = { parse, R };
