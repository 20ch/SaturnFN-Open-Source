'use strict';
// UE4.26 MetalShaderResources.h serialization, checked against an actual
// Fortnite 13.40 archived shader header. FArchive bools are uint32 here.
const { splitShaderCode } = require('./shader-archive');
class Reader {
  constructor(data) { this.data = data; this.at = 0; }
  take(n) { if (!Number.isSafeInteger(n) || n < 0 || this.at + n > this.data.length) throw Error('Truncated Metal code header'); const b = this.data.subarray(this.at, this.at + n); this.at += n; return b; }
  u8() { return this.take(1)[0]; }
  i8() { return this.take(1).readInt8(); }
  u16() { return this.take(2).readUInt16LE(); }
  u32() { return this.take(4).readUInt32LE(); }
  f32() { const n = this.take(4).readFloatLE(); if (!Number.isFinite(n)) throw Error('Invalid Metal float'); return n; }
  bool() { const n = this.u32(); if (n > 1) throw Error('Invalid Metal archive bool'); return !!n; }
  array(read) { const count = this.take(4).readInt32LE(); if (count < 0 || count > 1000000) throw Error('Invalid Metal array size'); return Array.from({ length: count }, read); }
  string() { const n = this.take(4).readInt32LE(); if (!n) return ''; if (Math.abs(n) > 1048576) throw Error('Invalid Metal FString'); const b = this.take(Math.abs(n) * (n < 0 ? 2 : 1)); if (n < 0 ? b.readUInt16LE(b.length - 2) !== 0 : b[b.length - 1] !== 0) throw Error('Unterminated Metal FString'); return b.subarray(0, b.length - (n < 0 ? 2 : 1)).toString(n < 0 ? 'utf16le' : 'utf8'); }
}
const integer = (n, max, field) => { if (!Number.isInteger(n) || n < 0 || n > max) throw Error('Invalid Metal field ' + field); return n; };
const u8 = (n, f = '') => Buffer.from([integer(n, 255, f)]);
const u16 = (n, f = '') => { const b = Buffer.alloc(2); b.writeUInt16LE(integer(n, 65535, f)); return b; };
const u32 = (n, f = '') => { const b = Buffer.alloc(4); b.writeUInt32LE(integer(n, 0xffffffff, f)); return b; };
const f32 = n => { if (!Number.isFinite(n)) throw Error('Invalid Metal float'); const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const array = (items, encode) => { if (!Array.isArray(items) || items.length > 1000000) throw Error('Invalid Metal array'); return Buffer.concat([u32(items.length), ...items.map(encode)]); };
function string(s) { if (typeof s !== 'string') throw Error('Invalid Metal FString'); if (!s) return u32(0); const wide = /[^\x00-\x7f]/.test(s), b = Buffer.from(s + '\0', wide ? 'utf16le' : 'utf8'), n = Buffer.alloc(4); n.writeInt32LE(wide ? -(s.length + 1) : b.length); return Buffer.concat([n, b]); }
function readPacked(r) { return { Size: r.u16(), TypeName: r.u8(), TypeIndex: r.u8() }; }
function encodePacked(v) { return Buffer.concat([u16(v.Size), u8(v.TypeName), u8(v.TypeIndex)]); }
function readSrt(r) {
  const s = { ResourceTableBits: r.u32() };
  for (const name of ['ShaderResourceViewMap', 'SamplerMap', 'UnorderedAccessViewMap', 'ResourceTableLayoutHashes', 'TextureMap']) s[name] = r.array(() => r.u32());
  return s;
}
function encodeSrt(s = {}) {
  return Buffer.concat([u32(s.ResourceTableBits || 0), ...['ShaderResourceViewMap', 'SamplerMap', 'UnorderedAccessViewMap', 'ResourceTableLayoutHashes', 'TextureMap'].map(n => array(s[n] || [], v => u32(v)))]);
}
function readBindings(r) {
  const b = { PackedUniformBuffers: r.array(() => r.array(() => readPacked(r))), PackedGlobalArrays: r.array(() => readPacked(r)), ShaderResourceTable: readSrt(r), ArgumentBufferMasks: [] };
  const seen = new Set();
  b.ArgumentBufferMasks = r.array(() => { const key = r.u8(); if (seen.has(key)) throw Error('Duplicate Metal argument buffer'); seen.add(key); return { key, values: r.array(() => r.u8()) }; });
  for (const n of ['LinearBuffer', 'TypedBuffers', 'ConstantBuffers', 'ArgumentBuffers']) b[n] = r.u32();
  b.InOutMask = r.u16();
  for (const n of ['NumSamplers', 'NumUniformBuffers', 'NumUAVs']) b[n] = r.u8();
  b.bDiscards = r.bool(); return b;
}
function encodeBindings(b = {}) {
  const parts = [array(b.PackedUniformBuffers || [], a => array(a, encodePacked)), array(b.PackedGlobalArrays || [], encodePacked), encodeSrt(b.ShaderResourceTable), array(b.ArgumentBufferMasks || [], a => Buffer.concat([u8(a.key), array(a.values, v => u8(v))]))];
  for (const n of ['LinearBuffer', 'TypedBuffers', 'ConstantBuffers', 'ArgumentBuffers']) parts.push(u32(b[n] || 0, n));
  parts.push(u16(b.InOutMask || 0, 'InOutMask'));
  for (const n of ['NumSamplers', 'NumUniformBuffers', 'NumUAVs']) parts.push(u8(b[n] || 0, n));
  parts.push(u32(b.bDiscards ? 1 : 0)); return Buffer.concat(parts);
}
function readCopy(r) { return { SourceOffsetInFloats: r.u16(), SourceUBIndex: r.u8(), DestUBIndex: r.u8(), DestUBTypeName: r.u8(), DestOffsetInFloats: r.u16(), SizeInFloats: r.u16() }; }
function encodeCopy(c) { return Buffer.concat([u16(c.SourceOffsetInFloats), u8(c.SourceUBIndex), u8(c.DestUBIndex), u8(c.DestUBTypeName), u16(c.DestOffsetInFloats), u16(c.SizeInFloats)]); }
function readAttribute(r) { return { Index: r.u32(), Type: r.u8(), Components: r.u32(), Offset: r.u32(), Semantic: r.u32() }; }
function encodeAttribute(a) { return Buffer.concat([u32(a.Index), u8(a.Type), u32(a.Components), u32(a.Offset), u32(a.Semantic)]); }
function readTessellation(r) {
  const a = { HSIn: r.array(() => readAttribute(r)), HSOut: r.array(() => readAttribute(r)), PatchControlPointOut: r.array(() => readAttribute(r)), HSOutSize: r.u32(), HSTFOutSize: r.u32(), PatchControlPointOutSize: r.u32() };
  const h = { TessellationOutputAttribs: a };
  for (const n of ['TessellationOutputControlPoints', 'TessellationDomain', 'TessellationInputControlPoints', 'TessellationPatchesPerThreadGroup']) h[n] = r.u32();
  h.TessellationMaxTessFactor = r.f32();
  for (const n of ['TessellationPatchCountBuffer', 'TessellationIndexBuffer', 'TessellationHSOutBuffer', 'TessellationHSTFOutBuffer', 'TessellationControlPointOutBuffer', 'TessellationControlPointIndexBuffer']) h[n] = r.u32();
  h.TessellationOutputWinding = r.u8(); h.TessellationPartitioning = r.u8(); return h;
}
function encodeTessellation(h) {
  const a = h.TessellationOutputAttribs, parts = ['HSIn', 'HSOut', 'PatchControlPointOut'].map(n => array(a[n], encodeAttribute));
  for (const n of ['HSOutSize', 'HSTFOutSize', 'PatchControlPointOutSize']) parts.push(u32(a[n]));
  for (const n of ['TessellationOutputControlPoints', 'TessellationDomain', 'TessellationInputControlPoints', 'TessellationPatchesPerThreadGroup']) parts.push(u32(h[n]));
  parts.push(f32(h.TessellationMaxTessFactor));
  for (const n of ['TessellationPatchCountBuffer', 'TessellationIndexBuffer', 'TessellationHSOutBuffer', 'TessellationHSTFOutBuffer', 'TessellationControlPointOutBuffer', 'TessellationControlPointIndexBuffer']) parts.push(u32(h[n]));
  parts.push(u8(h.TessellationOutputWinding), u8(h.TessellationPartitioning)); return Buffer.concat(parts);
}
function decodeMetalCode(data) {
  if (!Buffer.isBuffer(data)) throw Error('Metal code must be a Buffer');
  const split = splitShaderCode(data); if (split.optionalDataBytes < 4) throw Error('Metal code requires a valid optional-data footer');
  const r = new Reader(split.code), offlineCompiled = r.u8(); if (offlineCompiled > 1) throw Error('Invalid Metal offline-compiled flag');
  const header = { Bindings: readBindings(r), UniformBuffersCopyInfo: r.array(() => readCopy(r)) };
  header.Tessellation = r.array(() => readTessellation(r));
  header.ShaderName = r.string(); header.CompilerBuild = '0x' + r.take(8).readBigUInt64LE().toString(16);
  for (const n of ['CompilerVersion', 'SourceLen', 'SourceCRC', 'NumThreadsX', 'NumThreadsY', 'NumThreadsZ', 'CompileFlags']) header[n] = r.u32();
  header.Frequency = r.u8(); header.Version = r.u8(); header.SideTable = r.i8(); header.bDeviceFunctionConstants = r.bool();
  const headerBytes = r.at - 1, body = r.take(split.code.length - r.at);
  if (!offlineCompiled && (!body.length || body[body.length - 1] !== 0)) throw Error('Runtime Metal source must be NUL terminated');
  return { offlineCompiled, header, headerBytes, body, optionalData: split.optionalData, optionalDataBytes: split.optionalDataBytes };
}
function encodeMetalCode({ offlineCompiled, header, body = Buffer.alloc(0), optionalData = [] }) {
  if (![0, 1].includes(offlineCompiled)) throw Error('Invalid Metal offline-compiled flag');
  if (!Buffer.isBuffer(body) || body.length > 64 * 1024 * 1024) throw Error('Invalid Metal shader body');
  if (!offlineCompiled && (!body.length || body[body.length - 1] !== 0)) throw Error('Runtime Metal source must be NUL terminated');
  const build = Buffer.alloc(8); build.writeBigUInt64LE(BigInt(header.CompilerBuild || 0));
  const parts = [u8(offlineCompiled), encodeBindings(header.Bindings), array(header.UniformBuffersCopyInfo || [], encodeCopy), array(header.Tessellation || [], encodeTessellation), string(header.ShaderName || ''), build];
  for (const n of ['CompilerVersion', 'SourceLen', 'SourceCRC', 'NumThreadsX', 'NumThreadsY', 'NumThreadsZ', 'CompileFlags']) parts.push(u32(header[n] || 0, n));
  const side = Buffer.alloc(1); const value = header.SideTable ?? -1; if (!Number.isInteger(value) || value < -128 || value > 127) throw Error('Invalid Metal side table'); side.writeInt8(value);
  parts.push(u8(header.Frequency), u8(header.Version), side, u32(header.bDeviceFunctionConstants ? 1 : 0), body);
  const attachments = optionalData.map(a => { if (!Buffer.isBuffer(a.data)) throw Error('Invalid Metal optional attachment'); return Buffer.concat([u8(typeof a.key === 'string' ? a.key.charCodeAt(0) : a.key), u32(a.data.length), a.data]); });
  const extras = Buffer.concat(attachments); parts.push(extras, u32(extras.length + 4)); return Buffer.concat(parts);
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) { crc ^= b; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (~crc) >>> 0;
}
/** options uses native FMetalCodeHeader names; resource fields live in Bindings.
 * Len/CRC identify the pre-renaming MSL, avoiding a self-referential name hash. */
function encodeRuntimeMetal(msl, options) {
  if (typeof msl !== 'string' || !msl || msl.includes('\0')) throw Error('Runtime Metal requires nonempty NUL-free MSL');
  if (!options || ![0, 3, 5].includes(options.Frequency)) throw Error('Runtime Metal adapter supports vertex/pixel/compute frequencies only');
  const bindings = options.Bindings || {}, inputEntry = options.entryPoint || 'main0';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(inputEntry)) throw Error('Invalid Metal input entry point');
  const stage = { 0: 'vertex', 3: 'fragment', 5: 'kernel' }[options.Frequency];
  if (!new RegExp('\\b' + stage + '\\s+[^;{]*?\\b' + inputEntry + '\\s*\\(').test(msl)) throw Error('MSL entry point does not match the requested shader frequency');
  if (bindings.PackedUniformBuffers?.length || bindings.PackedGlobalArrays?.length || options.UniformBuffersCopyInfo?.length || options.Tessellation?.length) throw Error('Runtime bridge requires ordinary uniform buffers; packed/copy/tessellation metadata is not inferred');
  const source = Buffer.from(msl, 'utf8'), SourceLen = source.length, SourceCRC = crc32(source);
  if (!SourceLen || !SourceCRC) throw Error('Invalid Metal source cache key');
  const entryPoint = 'Main_' + SourceLen.toString(16).padStart(8, '0') + '_' + SourceCRC.toString(16).padStart(8, '0');
  const renamed = msl.replace(new RegExp('\\b' + inputEntry + '\\b', 'g'), entryPoint), body = Buffer.from(renamed + '\0', 'utf8');
  const header = { Bindings: bindings, UniformBuffersCopyInfo: [], Tessellation: [], ShaderName: options.ShaderName || '', CompilerBuild: options.CompilerBuild || '0x0', CompilerVersion: options.CompilerVersion || 0,
    SourceLen, SourceCRC, NumThreadsX: options.NumThreadsX || 0, NumThreadsY: options.NumThreadsY || 0, NumThreadsZ: options.NumThreadsZ || 0, CompileFlags: options.CompileFlags || 0,
    Frequency: options.Frequency, Version: options.Version ?? 4, SideTable: options.SideTable ?? -1, bDeviceFunctionConstants: !!options.bDeviceFunctionConstants };
  if (header.Frequency === 5 && (![header.NumThreadsX, header.NumThreadsY, header.NumThreadsZ].every(n => Number.isInteger(n) && n > 0 && n <= 1024) || header.NumThreadsX * header.NumThreadsY * header.NumThreadsZ > 1024)) throw Error('Compute Metal code requires its verified nonzero threadgroup dimensions');
  if (![0, 1, 2, 3, 4, 5, 6].includes(header.Version)) throw Error('Unsupported Metal language version');
  const optionalData = options.OptionalData || [], data = encodeMetalCode({ offlineCompiled: 0, header, body, optionalData });
  const check = decodeMetalCode(data); if (check.body.toString('utf8') !== renamed + '\0' || check.header.SourceCRC !== SourceCRC) throw Error('Runtime Metal serialization readback failed');
  return { data, header, msl: renamed, entryPoint, offlineCompiled: 0, runtimeVerified: false };
}
module.exports = { decodeMetalCode, encodeMetalCode, encodeRuntimeMetal, crc32 };
