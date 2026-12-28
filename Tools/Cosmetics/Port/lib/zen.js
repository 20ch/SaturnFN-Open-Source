'use strict';
const { container, readChunk } = require('./chunks');
function nameBatch(names, hashes) {
  const out = [], count = hashes ? hashes.length / 8 - 1 : Infinity;
  for (let p = 0; p < names.length && out.length < count;) {
    const wide = names[p] & 0x80, len = (names[p] & 0x7f) << 8 | names[p + 1]; p += 2;
    if (wide) { out.push(names.toString('utf16le', p, p + len * 2)); p += len * 2; } else { out.push(names.toString('latin1', p, p + len)); p += len; }
  }
  return out;
}
/** UE5 batches store the hashes and all two-byte name headers before the strings. */
function nameBatch5(buf, at = 0) {
  const count = buf.readUInt32LE(at);
  if (!count) return { names: [], end: at + 4 };
  const bytes = buf.readUInt32LE(at + 4), headers = at + 16 + count * 8;
  let p = headers + count * 2;
  if (p + bytes > buf.length) throw Error('Truncated UE5 name batch');
  const names = [];
  for (let i = 0; i < count; i++) {
    const header = buf.readUInt16BE(headers + i * 2), length = (header & 0x7fff) * (header & 0x8000 ? 2 : 1);
    if (p + length > buf.length) throw Error('Truncated UE5 name');
    names.push(buf.toString(header & 0x8000 ? 'utf16le' : 'utf8', p, p + length)); p += length;
  }
  if (p !== headers + count * 2 + bytes) throw Error('UE5 name batch size mismatch');
  return { names, end: p };
}
let scriptNames, generation = -1;
function scriptObjects() {
  const next = require('./runtime').current().generation; if (generation !== next) { scriptNames = undefined; generation = next; }
  if (scriptNames) return scriptNames;
  const g = container('global'), byType = {};
  g.chunkIds.forEach((id, i) => { byType[id[11]] = i; });
  let names, meta, start = 0;
  if (g.toc.version >= 4) {
    meta = readChunk(g, byType[5]);
    const batch = nameBatch5(meta); names = batch.names; start = batch.end;
  } else {
    names = nameBatch(readChunk(g, byType[8]), readChunk(g, byType[9]));
    meta = readChunk(g, byType[7]);
  }
  const n = meta.readInt32LE(start); scriptNames = new Map();
  const entries = [];
  for (let i = 0; i < n; i++) {
    const o = start + 4 + i * 32, nameIdx = meta.readUInt32LE(o) & 0x3fffffff, num = meta.readUInt32LE(o + 4);
    entries.push({ name: names[nameIdx] + (num ? `_${num - 1}` : ''), global: meta.readBigUInt64LE(o + 8), outer: meta.readBigUInt64LE(o + 16) });
  }
  const byIdx = new Map(entries.map(e => [e.global, e]));
  for (const e of entries) {
    let full = e.name, o = e.outer;
    while (o !== 0xffffffffffffffffn && byIdx.has(o)) { full = byIdx.get(o).name + '.' + full; o = byIdx.get(o).outer; }
    scriptNames.set(e.global, full);
  }
  return scriptNames;
}
function parsePackage(buf) {
  if (buf.ioStore?.container.toc.version >= 4) return parsePackage5(buf);
  const s = {
    flags: buf.readUInt32LE(16), cookedHeaderSize: buf.readUInt32LE(20),
    namesOff: buf.readInt32LE(24), namesSize: buf.readInt32LE(28), hashesOff: buf.readInt32LE(32), hashesSize: buf.readInt32LE(36),
    importOff: buf.readInt32LE(40), exportOff: buf.readInt32LE(44), bundlesOff: buf.readInt32LE(48), graphOff: buf.readInt32LE(52), graphSize: buf.readInt32LE(56),
  };
  const names = nameBatch(buf.subarray(s.namesOff, s.namesOff + s.namesSize), buf.subarray(s.hashesOff, s.hashesOff + s.hashesSize));
  const N = o => { const i = buf.readUInt32LE(o) & 0x3fffffff, n = buf.readUInt32LE(o + 4); return (names[i] ?? `#${i}`) + (n ? `_${n - 1}` : ''); };
  const imports = []; for (let o = s.importOff; o < s.exportOff; o += 8) imports.push(buf.readBigUInt64LE(o));
  const exports = [];
  for (let o = s.exportOff; o < s.bundlesOff; o += 72) exports.push({
    serialOffset: Number(buf.readBigUInt64LE(o)), serialSize: Number(buf.readBigUInt64LE(o + 8)), name: N(o + 16),
    outer: buf.readBigUInt64LE(o + 24), cls: buf.readBigUInt64LE(o + 32), sup: buf.readBigUInt64LE(o + 40), tmpl: buf.readBigUInt64LE(o + 48),
    flags: buf.readUInt32LE(o + 64),
  });
  const entries = (s.graphOff - s.bundlesOff) / 8, bundleEntries = exports.length * 2, headers = entries - bundleEntries;
  const order = [];
  for (let i = 0; i < bundleEntries; i++) {
    const o = s.bundlesOff + headers * 8 + i * 8;
    if (buf.readUInt32LE(o + 4) === 1) order.push(buf.readUInt32LE(o));
  }
  let p = s.graphOff + s.graphSize;
  for (const i of order) { exports[i].dataOffset = p; p += exports[i].serialSize; }
  const so = scriptObjects();
  const className = v => { const type = v >> 62n; if (type === 1n) return so.get(v) ?? `script:${v.toString(16)}`; if (type === 0n) return `export:${v}`; if (type === 3n) return null; return `import:${v.toString(16)}`; };
  for (const e of exports) e.className = className(e.cls);
  return { summary: s, names, imports, exports, end: p, className };
}
function parsePackage5(buf, scripts) {
  if (buf.length < 44) throw Error('Truncated UE5 Zen summary');
  if (buf.subarray(0, 64).every(byte => !byte)) throw Error('Zero-filled UE5 package (absent from a partial build)');
  if (buf.readUInt32LE(0)) throw Error('Versioned UE5 Zen packages are not supported');
  const tocVersion = buf.ioStore?.container.toc.version;
  // UE5.3-5.5 (32.11, IoStore TOC v8-9): a 52-byte summary (export bundle entries, dependency bundles, imported
  // package names), then the name batch and a bulk data map like 43.11; exports are placed by their serial offsets.
  const middle = tocVersion >= 8 && tocVersion < 10, modern = tocVersion >= 10, mapped = modern || middle;
  const s = { format: 'ue5', headerSize: buf.readUInt32LE(4), flags: buf.readUInt32LE(16), cookedHeaderSize: buf.readUInt32LE(20),
    publicHashesOff: buf.readInt32LE(24), importOff: buf.readInt32LE(28), exportOff: buf.readInt32LE(32), bundlesOff: buf.readInt32LE(36), graphOff: buf.readInt32LE(40) };
  const namesAt = modern ? 60 : middle ? 52 : 44;
  const commandsAt = modern ? buf.readInt32LE(52) : s.bundlesOff;
  const exportEnd = modern ? s.bundlesOff : commandsAt;
  const offsets = [namesAt, s.publicHashesOff, s.importOff, s.exportOff, exportEnd, commandsAt, s.graphOff, s.headerSize, buf.length];
  if (offsets.some((v, i) => v < 0 || (i && v < offsets[i - 1])) || (s.importOff - s.publicHashesOff) % 8 ||
      (s.exportOff - s.importOff) % 8 || (exportEnd - s.exportOff) % 72 || (s.graphOff - commandsAt) % 8) throw Error('Invalid UE5 Zen tables');
  const { names, end: namesEnd } = nameBatch5(buf, namesAt);
  const bulkData = [];
  if (mapped) {
    const padding = Number(buf.readBigUInt64LE(namesEnd));
    const sizeAt = namesEnd + 8 + padding, start = sizeAt + 8;
    if (!Number.isSafeInteger(padding) || start > s.publicHashesOff) throw Error('Invalid UE5 bulk map alignment');
    const size = Number(buf.readBigUInt64LE(sizeAt));
    if (!Number.isSafeInteger(size) || size % 32 || start + size !== s.publicHashesOff) throw Error('Invalid UE5 bulk map extent');
    for (let at = start; at < start + size; at += 32) {
      bulkData.push({ offset: Number(buf.readBigUInt64LE(at)), duplicateOffset: Number(buf.readBigUInt64LE(at + 8)),
        size: Number(buf.readBigUInt64LE(at + 16)), flags: buf.readUInt32LE(at + 24), cookedIndex: buf[at + 28] });
    }
  } else if (namesEnd !== s.publicHashesOff) throw Error('Invalid UE5 Zen name map extent');
  // UE5.3-5.5 packages name their imported packages themselves (a name batch, then one FName number per name), so
  // imports resolve without the container header, which partial 32.11 builds lack.
  let importedPackageNames;
  if (middle) {
    const at = buf.readInt32LE(48);
    if (at > 0 && at < s.headerSize) {
      const batch = nameBatch5(buf, at);
      importedPackageNames = batch.names.map((name, i) => {
        const number = batch.end + i * 4 + 4 <= s.headerSize ? buf.readUInt32LE(batch.end + i * 4) : 0;
        return number ? name + '_' + (number - 1) : name;
      });
    }
  }
  const publicHashes = [];
  for (let o = s.publicHashesOff; o < s.importOff; o += 8) publicHashes.push(buf.readBigUInt64LE(o));
  const imports = []; for (let o = s.importOff; o < s.exportOff; o += 8) imports.push(buf.readBigUInt64LE(o));
  const N = o => { const i = buf.readUInt32LE(o) & 0x3fffffff, n = buf.readUInt32LE(o + 4); if (names[i] === undefined) throw Error('Invalid UE5 export name'); return names[i] + (n ? `_${n - 1}` : ''); };
  const exports = [];
  for (let o = s.exportOff; o < exportEnd; o += 72) exports.push({
    serialOffset: Number(buf.readBigUInt64LE(o)), serialSize: Number(buf.readBigUInt64LE(o + 8)), name: N(o + 16),
    outer: buf.readBigUInt64LE(o + 24), cls: buf.readBigUInt64LE(o + 32), sup: buf.readBigUInt64LE(o + 40), tmpl: buf.readBigUInt64LE(o + 48),
    publicHash: buf.readBigUInt64LE(o + 56), flags: buf.readUInt32LE(o + 64),
  });
  let p = s.headerSize;
  const seen = new Set();
  for (let o = commandsAt; o < s.graphOff; o += 8) if (buf.readUInt32LE(o + 4) === 1) {
    const i = buf.readUInt32LE(o); if (!exports[i] || seen.has(i)) throw Error('Invalid UE5 export bundle');
    const e = exports[i];
    e.dataOffset = mapped ? s.headerSize + e.serialOffset : p;
    const end = e.dataOffset + e.serialSize;
    if (!Number.isSafeInteger(end) || e.dataOffset < s.headerSize || end > buf.length) throw Error('Truncated UE5 export data');
    p = Math.max(p, end);
    seen.add(i);
  }
  if (seen.size !== exports.length || p > buf.length) throw Error('Truncated UE5 export data');
  const so = scripts || scriptObjects();
  const className = v => { const type = v >> 62n; if (type === 1n) return so.get(v) ?? `script:${v.toString(16)}`; if (type === 0n) return `export:${v}`; if (type === 3n) return null; return `import:${v.toString(16)}`; };
  for (const e of exports) e.className = className(e.cls);
  return { summary: s, names, imports, publicHashes, exports, bulkData, end: p, className, ioStore: buf.ioStore, importedPackageNames };
}
module.exports = { parsePackage, scriptObjects, nameBatch, nameBatch5, parsePackage5 };
