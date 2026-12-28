'use strict';
// Narrow legacy-package rewriter for the 13.40 assets in this port. Existing
// name/import/export indices are preserved. Supports replacement export data
// and name-map changes without touching bytecode or native object payloads.
const fs = require('node:fs');
const path = require('node:path');
const { parse, R } = require('./legacy');

const crcOld = new Uint32Array(256), crcNew = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let old = i << 24, cur = i;
  for (let j = 0; j < 8; j++) {
    old = (old << 1) ^ (old & 0x80000000 ? 0x04c11db7 : 0);
    cur = (cur >>> 1) ^ (cur & 1 ? 0xedb88320 : 0);
  }
  crcOld[i] = old >>> 0; crcNew[i] = cur >>> 0;
}
// UE4 ANSI NonCasePreservingHash + TCHAR(4-byte) CasePreservingHash.
// Matched byte-for-byte against every name in the source actor and WID.
function nameHash(s, wide = false) {
  let old = 0, cur = 0xffffffff;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i), upper = code >= 97 && code <= 122 ? code - 32 : code;
    const bytes = wide ? [upper & 255, upper >>> 8] : [upper];
    for (const b of bytes) old = ((old >>> 8) ^ crcOld[(old ^ b) & 255]) >>> 0;
    let ch = code;
    for (let j = 0; j < 4; j++) { cur = ((cur >>> 8) ^ crcNew[(cur ^ ch) & 255]) >>> 0; ch >>>= 8; }
  }
  return ((old & 65535) | ((~cur & 65535) << 16)) >>> 0;
}
function nameEntry(s, wide = false) {
  const bytes = Buffer.from(s + '\0', wide ? 'utf16le' : 'latin1'), b = Buffer.alloc(8 + bytes.length);
  b.writeInt32LE(wide ? -(s.length + 1) : s.length + 1); bytes.copy(b, 4);
  b.writeUInt32LE(nameHash(s, wide), 4 + bytes.length); return b;
}
function summaryFields(ua) {
  const r = new R(ua), offsets = [], fields = {};
  const i32 = key => { const at = r.p, value = r.i32(); fields[key] = { at, value }; return value; };
  const offset = key => { const value = i32(key); offsets.push(fields[key]); return value; };
  r.skip(20); r.skip(r.i32() * 20);
  offset('totalHeaderSize'); r.str(); const flags = r.u32();
  i32('nameCount'); offset('nameOffset'); if (!(flags & 0x80000000)) r.str();
  i32('gatherCount'); offset('gatherOffset'); i32('exportCount'); offset('exportOffset');
  i32('importCount'); offset('importOffset'); offset('dependsOffset'); i32('softCount'); offset('softOffset');
  offset('searchableOffset'); offset('thumbOffset'); r.skip(16); r.skip(r.i32() * 8);
  r.skip(10); r.str(); r.skip(10); r.str(); r.skip(4); r.skip(r.i32() * 16); r.skip(4);
  for (let n = r.i32(); n; n--) r.str();
  offset('assetRegistryOffset'); const bulkAt = r.p; const bulk = r.i64();
  fields.bulkDataStart = { at: bulkAt, value: bulk }; offset('worldTile'); r.skip(r.i32() * 4);
  i32('preloadCount'); offset('preloadOffset');
  return { offsets, fields };
}
class Package13 {
  constructor(ua, ue) {
    this.ua = Buffer.from(ua); this.ue = Buffer.from(ue); this.pkg = parse(ua);
    this.names = this.pkg.names.slice(); this.entries = [];
    const r = new R(ua, this.pkg.summary.nameOffset);
    for (let i = 0; i < this.names.length; i++) {
      const start = r.p, wide = ua.readInt32LE(r.p) < 0; r.str(); r.skip(4);
      this.entries.push({ original: this.names[i], wide, bytes: Buffer.from(ua.subarray(start, r.p)) });
    }
    this.oldNamesEnd = r.p; this.replacements = new Map(); this.extraImports = []; this.extraExports = [];
    this.dependencies = this.pkg.exports.map(e => {
      let at = this.ua.readInt32LE(e.at + 84); const groups = [];
      for (let g = 0; g < 4; g++) {
        const n = this.ua.readInt32LE(e.at + 88 + g * 4), refs = [];
        for (let j = 0; j < n; j++) refs.push(this.ua.readInt32LE(this.pkg.summary.preloadOffset + (at++) * 4));
        groups.push(refs);
      }
      return groups;
    });
  }
  static read(base) { return new Package13(fs.readFileSync(base + '.uasset'), fs.readFileSync(base + '.uexp')); }
  nameIndex(s) { let i = this.names.indexOf(s); if (i < 0) { i = this.names.length; this.names.push(s); } return i; }
  rename(from, to) { const i = this.names.indexOf(from); if (i < 0) throw Error('Missing name: ' + from); this.names[i] = to; return i; }
  renameContaining(from, to) { this.names = this.names.map(n => n.split(from).join(to)); }
  importIndex(entry) {
    const all = this.pkg.imports.concat(this.extraImports);
    const old = all.findIndex(e => e.classPackage === entry.classPackage && e.className === entry.className && e.outer === entry.outer && e.name === entry.name);
    if (old >= 0) return -old - 1;
    for (const n of [entry.classPackage, entry.className, entry.name]) this.nameIndex(n);
    this.extraImports.push({ ...entry }); return -(this.pkg.imports.length + this.extraImports.length);
  }
  assetImport(packagePath, objectName, className, classPackage = '/Script/Engine') {
    const outer = this.importIndex({ classPackage: '/Script/CoreUObject', className: 'Package', outer: 0, name: packagePath });
    return this.importIndex({ classPackage, className, outer, name: objectName });
  }
  addDependency(exportIndex, group, reference) {
    if (group < 0 || group > 3) throw Error('Dependency group must be 0..3');
    const refs = this.dependencies[exportIndex][group]; if (!refs.includes(reference)) refs.push(reference);
  }
  appendExport(meta, data) {
    let name = meta.name, number = meta.number || 0;
    if (meta.number === undefined && /_\d+$/.test(name)) { const m = /^(.*)_(\d+)$/.exec(name); name = m[1]; number = Number(m[2]) + 1; }
    const record = meta.record ? Buffer.from(meta.record) : Buffer.alloc(104);
    record.writeInt32LE(meta.cls, 0); record.writeInt32LE(meta.sup || 0, 4); record.writeInt32LE(meta.tmpl || 0, 8);
    record.writeInt32LE(meta.outer || 0, 12); record.writeInt32LE(this.nameIndex(name), 16); record.writeInt32LE(number, 20);
    record.writeUInt32LE(meta.flags === undefined ? 8 : meta.flags, 24);
    if (!meta.record) record.writeInt32LE(1, 72); // Preserve the cooked source notify's package flags.
    this.extraExports.push({ record, data: Buffer.from(data) });
    this.dependencies.push(meta.dependencies || [[], [], [meta.cls, meta.tmpl].filter(Boolean), [meta.outer].filter(Boolean)]);
    return this.pkg.exports.length + this.extraExports.length;
  }
  exportData(index) {
    const e = this.pkg.exports[index]; if (!e) throw Error('Missing export: ' + index);
    return Buffer.from(this.replacements.get(index) || this.ue.subarray(e.offset - this.ua.length, e.offset - this.ua.length + e.size));
  }
  replaceExport(index, data) { this.replacements.set(index, Buffer.from(data)); }
  build() {
    const names = Buffer.concat(this.names.map((n, i) => {
      const entry = this.entries[i]; return entry && entry.original === n ? entry.bytes : nameEntry(n, entry?.wide || /[^\x00-\xff]/.test(n));
    }));
    const nameDelta = names.length - (this.oldNamesEnd - this.pkg.summary.nameOffset);
    const oldImportsEnd = this.pkg.summary.importOffset + this.pkg.imports.length * 28;
    const imports = Buffer.concat(this.extraImports.map(e => {
      const b = Buffer.alloc(28);
      b.writeInt32LE(this.names.indexOf(e.classPackage), 0); b.writeInt32LE(this.names.indexOf(e.className), 8);
      b.writeInt32LE(e.outer, 16); b.writeInt32LE(this.names.indexOf(e.name), 20); return b;
    }));
    const importDelta = imports.length;
    const preload = [], starts = [], counts = [];
    for (const groups of this.dependencies) {
      starts.push(preload.length); counts.push(groups.map(g => g.length));
      for (const group of groups) preload.push(...group);
    }
    const preloadBytes = Buffer.alloc(preload.length * 4); preload.forEach((v, i) => preloadBytes.writeInt32LE(v, i * 4));
    // A package with no EDL dependencies may store PreloadDependencyOffset=0.
    // Its first table belongs at the end of the header, never before its magic.
    const preloadStart = this.pkg.summary.preloadCount || this.pkg.summary.preloadOffset > 0
      ? this.pkg.summary.preloadOffset : this.ua.length;
    let dependsEnd = this.pkg.summary.dependsOffset;
    for (let i = 0; i < this.pkg.exports.length; i++) { const n = this.ua.readInt32LE(dependsEnd); dependsEnd += 4 + n * 4; }
    const oldExportsEnd = this.pkg.summary.exportOffset + this.pkg.exports.length * 104;
    const edits = [
      { start: this.pkg.summary.nameOffset, end: this.oldNamesEnd, data: names },
      { start: oldImportsEnd, end: oldImportsEnd, data: imports },
      { start: oldExportsEnd, end: oldExportsEnd, data: Buffer.concat(this.extraExports.map(e => e.record)) },
      { start: dependsEnd, end: dependsEnd, data: Buffer.alloc(this.extraExports.length * 4) },
      { start: preloadStart, end: preloadStart + this.pkg.summary.preloadCount * 4, data: preloadBytes },
    ].filter(e => e.end > e.start || e.data.length).sort((a, b) => a.start - b.start);
    const mapAt = at => at + edits.reduce((sum, e) => sum + (at >= e.end ? e.data.length - (e.end - e.start) : 0), 0);
    const chunksUA = []; let headerAt = 0;
    for (const edit of edits) { if (edit.start < headerAt) throw Error('Overlapping header sections'); chunksUA.push(this.ua.subarray(headerAt, edit.start), edit.data); headerAt = edit.end; }
    chunksUA.push(this.ua.subarray(headerAt)); const ua = Buffer.concat(chunksUA), headerDelta = ua.length - this.ua.length;
    const { offsets, fields } = summaryFields(this.ua);
    for (const f of offsets) if (f.value >= this.oldNamesEnd) ua.writeInt32LE(mapAt(f.value), f.at);
    ua.writeInt32LE(this.names.length, fields.nameCount.at);
    ua.writeInt32LE(this.pkg.imports.length + this.extraImports.length, fields.importCount.at);
    ua.writeInt32LE(this.pkg.exports.length + this.extraExports.length, fields.exportCount.at);
    ua.writeInt32LE(preload.length, fields.preloadCount.at);
    // mapAt normally follows insertions at a section boundary. This pointer
    // must instead address the start of its own newly inserted empty table,
    // while still following any other header tables inserted at that boundary.
    const preloadOffset = preload.length || this.pkg.summary.preloadOffset > 0
      ? mapAt(preloadStart) - (this.pkg.summary.preloadCount === 0 ? preloadBytes.length : 0) : 0;
    ua.writeInt32LE(preloadOffset, fields.preloadOffset.at);
    for (let i = 0; i < this.dependencies.length; i++) {
      const at = i < this.pkg.exports.length ? mapAt(this.pkg.exports[i].at) : mapAt(oldExportsEnd) - this.extraExports.length * 104 + (i - this.pkg.exports.length) * 104;
      ua.writeInt32LE(starts[i], at + 84); for (let g = 0; g < 4; g++) ua.writeInt32LE(counts[i][g], at + 88 + g * 4);
    }
    const chunks = [], sorted = this.pkg.exports.map((e, index) => ({ ...e, index })).sort((a, b) => a.offset - b.offset);
    let oldPos = 0, newPos = 0;
    for (const e of sorted) {
      const relative = e.offset - this.ua.length;
      if (relative < oldPos) throw Error('Overlapping export data');
      const gap = this.ue.subarray(oldPos, relative); chunks.push(gap); newPos += gap.length;
      const data = this.exportData(e.index);
      ua.writeBigInt64LE(BigInt(ua.length + newPos), mapAt(e.at) + 36);
      ua.writeBigInt64LE(BigInt(data.length), mapAt(e.at) + 28);
      chunks.push(data); newPos += data.length; oldPos = relative + e.size;
    }
    for (let i = 0; i < this.extraExports.length; i++) {
      const extra = this.extraExports[i], at = mapAt(oldExportsEnd) - this.extraExports.length * 104 + i * 104;
      ua.writeBigInt64LE(BigInt(ua.length + newPos), at + 36); ua.writeBigInt64LE(BigInt(extra.data.length), at + 28);
      chunks.push(extra.data); newPos += extra.data.length;
    }
    chunks.push(this.ue.subarray(oldPos));
    const ue = Buffer.concat(chunks), exportDelta = ue.length - this.ue.length;
    ua.writeBigInt64LE(BigInt(fields.bulkDataStart.value + headerDelta + exportDelta), fields.bulkDataStart.at);
    return { ua, ue, nameDelta, importDelta, exportDelta, names: this.names.slice() };
  }
  write(base) { const result = this.build(); fs.mkdirSync(path.dirname(base), { recursive: true }); fs.writeFileSync(base + '.uasset', result.ua); fs.writeFileSync(base + '.uexp', result.ue); return result; }
}
module.exports = { Package13, nameHash, nameEntry, summaryFields };
