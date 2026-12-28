'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { Reader, decrypt } = require('../../../Lobby/pak');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
function bounds(size, offset, length) {
  if (![size, offset, length].every(Number.isSafeInteger) || offset < 0 || length < 0 || offset + length > size || length > 64 * 1024 * 1024) throw Error('Invalid shader archive read range');
}
function fileReader(filename) {
  const fd = fs.openSync(filename, 'r'), size = fs.fstatSync(fd).size;
  return { size, read(offset, length) { bounds(size, offset, length); const b = Buffer.alloc(length); if (fs.readSync(fd, b, 0, length, offset) !== length) throw Error('Truncated shader archive'); return b; }, close() { fs.closeSync(fd); } };
}
// Large cooked archives exceed Pak.readAt's 128 MiB ceiling. Read only the
// requested metadata/code range, with independent AES-ECB block alignment.
function pakReader(item) {
  if (!item?.pak) throw Error('Random shader access currently requires a legacy pak entry or an extracted file');
  const { pak, file } = item, location = pak.files.get(file);
  if (!Number.isSafeInteger(location) || location < 0) throw Error('Missing shader pak entry');
  const r = new Reader(pak.encoded); r.pos = location; const flags = r.u32(); if ((flags & 63) === 63) r.take(4);
  const offset = flags & 0x80000000 ? r.u32() : r.u64();
  const h = new Reader(pak.readAt(offset, Math.min(65536, fs.fstatSync(pak.fd).size - offset)));
  h.take(8); const compressed = h.u64(), size = h.u64(), method = h.u32(); h.take(20);
  if (method) for (let n = h.i32(); n--;) h.take(16);
  const encrypted = !!(h.take(1)[0] & 1); h.take(4);
  if (method || compressed !== size) throw Error('Compressed shader pak entry: extract it with a compatible UnrealPak before using --archive-file');
  const payload = offset + h.pos;
  return { size, read(at, length) {
    bounds(size, at, length); if (!length) return Buffer.alloc(0);
    const aligned = encrypted ? Math.floor(at / 16) * 16 : at;
    const bytes = encrypted ? Math.ceil((at - aligned + length) / 16) * 16 : length;
    const raw = pak.readAt(payload + aligned, bytes), decoded = encrypted ? decrypt(raw, pak.key) : raw;
    return decoded.subarray(at - aligned, at - aligned + length);
  }, close() {} };
}
function copyRange(reader, filename) {
  fs.mkdirSync(path.dirname(filename), { recursive: true }); const fd = fs.openSync(filename, 'wx'), digest = crypto.createHash('sha256');
  try { for (let at = 0; at < reader.size;) { const b = reader.read(at, Math.min(8 * 1024 * 1024, reader.size - at)); fs.writeSync(fd, b); digest.update(b); at += b.length; } }
  finally { fs.closeSync(fd); }
  return { size: reader.size, sha256: digest.digest('hex') };
}
function materialEvidence(buffer, parsed) {
  return { sha256: hash(buffer), bytes: buffer.length, exports: parsed.exports.map(e => ({ name: e.name, className: e.className })),
    editableExpressions: parsed.exports.filter(e => /MaterialExpression/.test(e.className || '')).length,
    parameterNames: parsed.names.filter(n => /Emissive|SphereMask|HistorianCurve|Roughness|Fresnel|Time|Texture|FX_|Ice/i.test(n)),
    graphRecovered: false };
}
function direct3DContainer(code) {
  // UE adds a resource-table header before the D3D program. Validate the DXBC
  // container and chunk table rather than treating the whole UE blob as DXBC.
  for (let at = code.indexOf('DXBC'); at >= 0; at = code.indexOf('DXBC', at + 4)) {
    if (at + 32 > code.length) continue;
    const size = code.readUInt32LE(at + 24), count = code.readUInt32LE(at + 28);
    if (!count || count > 4096 || size < 32 + count * 4 || at + size > code.length) continue;
    const chunks = []; let valid = true;
    for (let i = 0; i < count; i++) {
      const off = code.readUInt32LE(at + 32 + i * 4);
      if (off < 32 + count * 4 || off + 8 > size) { valid = false; break; }
      const bytes = code.readUInt32LE(at + off + 4);
      if (off + 8 + bytes > size) { valid = false; break; }
      chunks.push(code.toString('ascii', at + off, at + off + 4));
    }
    if (valid && chunks.some(n => ['SHDR', 'SHEX', 'DXIL'].includes(n))) return { offset: at, size, chunks, data: code.subarray(at, at + size) };
  }
  return null;
}
module.exports = { hash, bounds, fileReader, pakReader, copyRange, materialEvidence, direct3DContainer };
