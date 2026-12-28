'use strict';
// Binary contracts: UE4.26 RenderCore/ShaderCore.h FBaseShaderResourceTable,
// and Microsoft DirectX-Headers D3D12TokenizedProgramFormat.hpp.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { splitShaderCode } = require('./shader-archive');
const { direct3DContainer } = require('./shader-source');
const RESOURCE_FIELDS = ['ShaderResourceViewMap', 'SamplerMap', 'UnorderedAccessViewMap', 'ResourceTableLayoutHashes', 'TextureMap'];
const DECLARATIONS = { 88: 'D3D10_SB_OPCODE_DCL_RESOURCE', 89: 'D3D10_SB_OPCODE_DCL_CONSTANT_BUFFER', 90: 'D3D10_SB_OPCODE_DCL_SAMPLER',
  155: 'D3D11_SB_OPCODE_DCL_THREAD_GROUP', 156: 'D3D11_SB_OPCODE_DCL_UNORDERED_ACCESS_VIEW_TYPED', 157: 'D3D11_SB_OPCODE_DCL_UNORDERED_ACCESS_VIEW_RAW',
  158: 'D3D11_SB_OPCODE_DCL_UNORDERED_ACCESS_VIEW_STRUCTURED', 161: 'D3D11_SB_OPCODE_DCL_RESOURCE_RAW', 162: 'D3D11_SB_OPCODE_DCL_RESOURCE_STRUCTURED' };
const STAGES = { 0: 'vertex', 1: 'hull', 2: 'domain', 3: 'pixel', 4: 'geometry', 5: 'compute', 8: 'ray-hit-group' };
const D3D_STAGES = ['pixel', 'vertex', 'geometry', 'hull', 'domain', 'compute'];
function signature(bytes, extended = false) {
  if (bytes.length < 8) throw Error('Truncated DXBC signature'); const count = bytes.readUInt32LE();
  const stride = extended ? 32 : 24, namesStart = 8 + count * stride;
  if (count > 256 || namesStart > bytes.length) throw Error('Invalid DXBC signature count');
  return Array.from({ length: count }, (_, i) => {
    const at = 8 + i * stride + (extended ? 4 : 0), offset = bytes.readUInt32LE(at), zero = bytes.indexOf(0, offset);
    if (offset < namesStart || offset >= bytes.length || zero < offset) throw Error('Invalid DXBC signature name');
    return { name: bytes.toString('ascii', offset, zero), semanticIndex: bytes.readUInt32LE(at + 4), systemValue: bytes.readUInt32LE(at + 8),
      componentType: bytes.readUInt32LE(at + 12), register: bytes.readUInt32LE(at + 16), mask: bytes[at + 20], readWriteMask: bytes[at + 21],
      ...(extended && { stream: bytes.readUInt32LE(at - 4), minimumPrecision: bytes.readUInt32LE(at + 24) }) };
  });
}
function uniformNames(bytes) {
  if (bytes.length < 4) throw Error('Truncated uniform-buffer names'); let at = 4; const count = bytes.readUInt32LE();
  if (count > 256) throw Error('Invalid uniform-buffer name count');
  const names = Array.from({ length: count }, () => {
    if (at + 4 > bytes.length) throw Error('Truncated uniform-buffer string'); const length = bytes.readInt32LE(at); at += 4;
    const size = Math.abs(length) * (length < 0 ? 2 : 1); if (size > 65536 || at + size > bytes.length) throw Error('Invalid uniform-buffer string bounds');
    const value = length ? bytes.toString(length < 0 ? 'utf16le' : 'utf8', at, at + size - (length < 0 ? 2 : 1)) : ''; at += size; return value;
  });
  if (at !== bytes.length) throw Error('Unexpected uniform-buffer name tail'); return names;
}
function decodedTokens(tokens, bits) {
  if (!tokens.length) return []; let slots = 0; for (let i = 0; i < 32; i++) if (bits & (1 << i)) slots = i + 1;
  const start = tokens.slice(0, slots).filter(v => v > 0).reduce((n, v) => Math.min(n, v), tokens.length);
  if (start > tokens.length) throw Error('Resource table offset exceeds token stream');
  return tokens.slice(start).filter(v => v !== 0xffffffff).map(v => ({ uniformBufferIndex: v >>> 24, resourceIndex: (v >>> 8) & 65535, binding: v & 255 }));
}
function readShaderBindings(uecode, { hash, frequency, archiveIndex, ioStore = false } = {}) {
  if (!Buffer.isBuffer(uecode) || uecode.length < 28 || uecode.length > 64 * 1024 * 1024) throw Error('Invalid UE shader bytes');
  const split = splitShaderCode(uecode), code = split.code, container = direct3DContainer(code);
  if (!container) throw Error('No bounded Direct3D shader container');
  let at = 0; const uint = () => { if (at + 4 > container.offset) throw Error('Truncated UE shader resource table'); const v = code.readUInt32LE(at); at += 4; return v; };
  const table = { ResourceTableBits: uint() };
  const array = () => {
    const count = uint();
    if (count > 65536 || at + count * 4 > container.offset) throw Error('Invalid UE resource table count');
    return Array.from({ length: count }, uint);
  };
  for (const field of RESOURCE_FIELDS) table[field] = array();
  if (ioStore) {
    // The 43.11 shader maps include two additional token streams beyond the
    // UE4 table. Only empty streams have been verified against these materials.
    const extra = [array(), array()];
    if (at !== container.offset || extra.flat().some(token => token !== 0 && token !== 0xffffffff))
      throw Error('Unrecognized 43.11 shader resource table');
  }
  table.bytes = at; table.hex = code.subarray(0, at).toString('hex'); table.matchesFullUEPrefix = at === container.offset;
  table.extraNativePrefixHex = code.subarray(at, container.offset).toString('hex');
  for (const field of RESOURCE_FIELDS.filter(n => n !== 'ResourceTableLayoutHashes')) table[field + 'Decoded'] = decodedTokens(table[field], table.ResourceTableBits);
  const names = split.optionalData.find(d => d.key === 117), counts = split.optionalData.find(d => d.key === 112)?.data;
  if (counts && counts.length !== (ioStore ? 5 : 8)) throw Error('Unsupported packed shader resource counts');
  const result = { hash, archiveIndex, frequency, stage: STAGES[frequency] || 'unknown', sourceSha256: crypto.createHash('sha256').update(uecode).digest('hex'),
    resourceTable: table, uniformBufferNames: names ? uniformNames(names.data) : [],
    resourceCounts: counts ? { samplers: counts[1], srvs: counts[2], constantBuffers: counts[3], uavs: counts[4],
      ...(ioStore ? { usageFlags: counts[0] } : { globalUniformBufferUsed: !!counts[0], outputMask: counts.readUInt16LE(6) }) } : null,
    optionalAttachments: split.optionalData.map(d => ({ key: String.fromCharCode(d.key), bytes: d.data.length, hex: d.data.toString('hex') })), chunks: [] };
  result.uniformLayouts = table.ResourceTableLayoutHashes.map((value, index) => ({ index, name: result.uniformBufferNames[index] || null, hash: value, hex: '0x' + value.toString(16).padStart(8, '0') }));
  const dxbc = container.data;
  for (let i = 0; i < dxbc.readUInt32LE(28); i++) {
    const offset = dxbc.readUInt32LE(32 + i * 4), name = dxbc.toString('ascii', offset, offset + 4), length = dxbc.readUInt32LE(offset + 4), bytes = dxbc.subarray(offset + 8, offset + 8 + length);
    result.chunks.push({ name, length });
    if (['ISGN', 'OSGN', 'ISG1', 'OSG1'].includes(name))
      result[name[0] === 'I' ? 'inputs' : 'outputs'] = signature(bytes, name.endsWith('1'));
    if (name !== 'SHEX' && name !== 'SHDR') continue;
    if (bytes.length < 8 || bytes.readUInt32LE(4) * 4 !== bytes.length) throw Error('Invalid tokenized Direct3D program length');
    const version = bytes.readUInt32LE(), stage = D3D_STAGES[version >>> 16];
    if (!stage || (frequency !== undefined && STAGES[frequency] !== stage)) throw Error('Direct3D stage differs from archive frequency');
    result.stage = stage; result.shaderModel = { stage, major: (version >>> 4) & 15, minor: version & 15 }; result.declarations = [];
    for (let pos = 8; pos < bytes.length;) {
      const token = bytes.readUInt32LE(pos), opcode = token & 2047;
      if (opcode === 53 && pos + 8 > bytes.length) throw Error('Truncated Direct3D custom-data instruction');
      const words = opcode === 53 ? bytes.readUInt32LE(pos + 4) : (token >>> 24) & 127;
      if (!words || pos + words * 4 > bytes.length) throw Error('Invalid Direct3D instruction bounds');
      if (DECLARATIONS[opcode]) {
        const tokens = Array.from({ length: words }, (_, j) => bytes.readUInt32LE(pos + j * 4)), row = { opcode: DECLARATIONS[opcode], tokens: tokens.map(v => '0x' + v.toString(16).padStart(8, '0')) };
        if (opcode === 89 && words === 4) { row.register = tokens[2]; row.float4Count = tokens[3]; row.bytes = tokens[3] * 16; row.uniformBufferName = result.uniformBufferNames[tokens[2]] || null; }
        if ((opcode === 88 || opcode === 90) && words >= 3) row.register = tokens[2];
        result.declarations.push(row);
      }
      pos += words * 4;
    }
  }
  result.direct3DKind = result.chunks.some(c => c.name === 'DXIL') ? 'DXIL' : 'DXBC'; return result;
}
function buildBindingsMetadata(extractReportFile) {
  const report = JSON.parse(fs.readFileSync(extractReportFile, 'utf8'));
  const ioStore = report.archive?.format === 'iostore', hashPattern = ioStore ? /^[a-f0-9]{16}$/ : /^[a-f0-9]{40}$/;
  if (!hashPattern.test(report.selectedShaderMap || '') || !Array.isArray(report.extracted) || report.extracted.length > 10000) throw Error('Invalid extracted shader report');
  const seen = new Set(), programs = report.extracted.map(entry => {
    if (!hashPattern.test(entry.hash || '') || seen.has(entry.hash)) throw Error('Invalid or duplicate shader hash'); seen.add(entry.hash);
    const file = path.join(path.dirname(path.resolve(extractReportFile)), 'programs', report.selectedShaderMap, entry.hash + '.uecode');
    if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) throw Error('Expected an ordinary extracted UE shader file');
    const data = fs.readFileSync(file);
    if (entry.dataSha1 && crypto.createHash('sha1').update(data).digest('hex') !== entry.dataSha1)
      throw Error('Extracted UE shader data changed: ' + entry.hash);
    return readShaderBindings(data, { hash: entry.hash, frequency: entry.frequency, archiveIndex: entry.index, ioStore });
  });
  return { schemaVersion: 1, sourceMaterial: report.source?.material || null, sourceHash: report.source?.sha256 || null, shaderMapCandidate: report.selectedShaderMap, programs,
    notes: ['Material association retains the original extraction report candidate status.', 'Register/semantic/resource metadata does not prove uniform-member ABI compatibility across game builds.'] };
}
module.exports = { readShaderBindings, buildBindingsMetadata };
