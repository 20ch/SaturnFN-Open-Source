'use strict';
// Native UE Metal libraries store a format header, FSerializedShaderArchive
// tables (without the standalone archive version), then a bytecode TArray.
const { decodeMetalCode } = require('./metal-code');
const HASH = /^[a-f0-9]{40}$/;
const int = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
function readMetalMap(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 29 || buffer.readInt32LE() !== 13 || buffer.toString('ascii', 4, 17) !== 'SF_METAL_SM5\0') throw Error('Expected native SF_METAL_SM5 map');
  const libraries = buffer.readUInt32LE(17), shadersPerLibrary = buffer.readUInt32LE(21);
  if (!libraries || libraries > 10000 || !shadersPerLibrary || shadersPerLibrary > 1000000) throw Error('Invalid native Metal library capacity');
  let at = 25;
  const sections = {};
  for (const [name, stride] of [['mapHashes', 20], ['shaderHashes', 20], ['maps', 16], ['shaders', 17], ['preloads', 16], ['indices', 4]]) {
    if (at + 4 > buffer.length) throw Error('Truncated native Metal tables');
    const count = buffer.readInt32LE(at); at += 4;
    if (count < 0 || count > 10000000 || at + count * stride > buffer.length) throw Error('Invalid native Metal table bounds');
    sections[name] = { count, stride, data: buffer.subarray(at, at + count * stride) }; at += count * stride;
  }
  if (at + 4 > buffer.length || buffer.readUInt32LE(at) !== buffer.length - at - 4) throw Error('Native Metal code array length mismatch');
  const code = buffer.subarray(at + 4), { mapHashes, shaderHashes, maps, shaders, preloads, indices } = sections;
  if (mapHashes.count !== maps.count || shaderHashes.count !== shaders.count || shaders.count > libraries * shadersPerLibrary) throw Error('Native Metal table counts disagree');
  let ignoredNativePreloadRanges = 0;
  for (let i = 0; i < maps.count; i++) {
    const off = i * 16, start = maps.data.readUInt32LE(off), num = maps.data.readUInt32LE(off + 4);
    if (start + num > indices.count) throw Error('Native Metal shader map exceeds index table');
    // Native Metal loads .metallib files, not these legacy IO preload ranges.
    // The shipped Mac13 map itself has two obsolete ranges. Preserve them.
    if (maps.data.readUInt32LE(off + 8) + maps.data.readUInt32LE(off + 12) > preloads.count) ignoredNativePreloadRanges++;
  }
  for (let i = 0; i < indices.count; i++) if (indices.data.readUInt32LE(i * 4) >= shaders.count) throw Error('Native Metal map has an invalid shader index');
  for (let i = 0; i < shaders.count; i++) {
    const off = i * 17, start = shaders.data.readBigUInt64LE(off), size = shaders.data.readUInt32LE(off + 8);
    if (!size || size !== shaders.data.readUInt32LE(off + 12) || start + BigInt(size) > BigInt(code.length)) throw Error('Native Metal code entry exceeds its uncompressed array');
  }
  return { buffer, libraries, shadersPerLibrary, sections, code, codeOffset: at + 4, ignoredNativePreloadRanges };
}
function appendMetalResource(buffer, { resourceHash, programs }) {
  const native = readMetalMap(buffer), sections = native.sections;
  if (!HASH.test(resourceHash || '') || !Array.isArray(programs) || !programs.length) throw Error('A shader resource hash and programs are required');
  if (sections.shaderHashes.count + programs.length > native.libraries * native.shadersPerLibrary) throw Error('Native Metal library capacity exceeded; supply a separately validated library layout');
  const existingMaps = new Set(), existingShaders = new Set();
  for (let i = 0; i < sections.mapHashes.count; i++) existingMaps.add(sections.mapHashes.data.subarray(i * 20, i * 20 + 20).toString('hex'));
  for (let i = 0; i < sections.shaderHashes.count; i++) existingShaders.add(sections.shaderHashes.data.subarray(i * 20, i * 20 + 20).toString('hex'));
  if (existingMaps.has(resourceHash)) throw Error('Shader resource already exists in the native Metal map');
  const entries = [], code = [], hashes = []; let offset = native.code.length;
  for (const p of programs) {
    if (!HASH.test(p.hash || '') || existingShaders.has(p.hash) || !Buffer.isBuffer(p.data) || ![0, 3, 5].includes(p.frequency)) throw Error('Invalid, duplicate or unsupported appended Metal program');
    existingShaders.add(p.hash);
    const decoded = decodeMetalCode(p.data);
    if (decoded.offlineCompiled !== 0 || decoded.header.Frequency !== p.frequency || decoded.body.length < 2) throw Error('Appended Metal programs must carry runtime MSL and matching frequency');
    const entry = Buffer.alloc(17); entry.writeBigUInt64LE(BigInt(offset)); entry.writeUInt32LE(p.data.length, 8); entry.writeUInt32LE(p.data.length, 12); entry[16] = p.frequency;
    entries.push(entry); hashes.push(Buffer.from(p.hash, 'hex')); code.push(p.data); offset += p.data.length;
  }
  const map = Buffer.concat([int(sections.indices.count), int(programs.length), int(sections.preloads.count), int(0)]);
  const additions = { mapHashes: Buffer.from(resourceHash, 'hex'), shaderHashes: Buffer.concat(hashes), maps: map, shaders: Buffer.concat(entries), preloads: Buffer.alloc(0), indices: Buffer.concat(programs.map((_, i) => int(sections.shaders.count + i))) };
  const parts = [buffer.subarray(0, 25)];
  for (const [name, s] of Object.entries(sections)) { const extra = additions[name]; parts.push(int(s.count + extra.length / s.stride), s.data, extra); }
  parts.push(int(offset), native.code, ...code); const result = Buffer.concat(parts), check = readMetalMap(result);
  if (check.sections.shaders.count !== sections.shaders.count + programs.length || check.sections.maps.count !== sections.maps.count + 1) throw Error('Appended Metal map readback failed');
  return { buffer: result, report: { resourceHash, nativeShadersPreserved: sections.shaders.count, appendedShaders: programs.length, libraryCount: native.libraries,
    nativeCodePreserved: check.code.subarray(0, native.code.length).equals(native.code), ignoredNativePreloadRanges: native.ignoredNativePreloadRanges, runtimeValidated: false } };
}
/** Appends many shader maps in one rebuild (the native map is over 100 MB). A program already in the map (same
 *  hash) is shared, as the cooker shares code between maps; a map already present is kept as it is (its resource
 *  hash is the hash of its program list). `extraLibraries` raises the library count when the native capacity
 *  (libraries × shaders per library) is exhausted: the client then needs that many more .metallib files. */
function appendMetalResources(buffer, maps, { extraLibraries = 0 } = {}) {
  const native = readMetalMap(buffer), sections = native.sections;
  const known = (section, n) => { const index = new Map(); for (let i = 0; i < n; i++) index.set(section.data.subarray(i * 20, i * 20 + 20).toString('hex'), i); return index; };
  const mapIndex = known(sections.mapHashes, sections.mapHashes.count), shaderIndex = known(sections.shaderHashes, sections.shaderHashes.count);
  const add = { mapHashes: [], shaderHashes: [], maps: [], shaders: [], indices: [], code: [] };
  let shaders = sections.shaders.count, indices = sections.indices.count, offset = native.code.length, appendedMaps = 0, sharedPrograms = 0;
  for (const { resourceHash, programs } of maps) {
    if (!HASH.test(resourceHash || '') || !Array.isArray(programs) || !programs.length) throw Error('A shader resource hash and programs are required');
    if (mapIndex.has(resourceHash)) continue;
    const list = programs.map(p => {
      if (!HASH.test(p.hash || '')) throw Error('Invalid appended Metal program hash');
      if (shaderIndex.has(p.hash)) { sharedPrograms++; return shaderIndex.get(p.hash); }
      if (!Buffer.isBuffer(p.data) || ![0, 3, 5].includes(p.frequency)) throw Error('Invalid or unsupported appended Metal program');
      const decoded = decodeMetalCode(p.data);
      if (decoded.offlineCompiled !== 0 || decoded.header.Frequency !== p.frequency || decoded.body.length < 2) throw Error('Appended Metal programs must carry runtime MSL and matching frequency');
      const entry = Buffer.alloc(17); entry.writeBigUInt64LE(BigInt(offset)); entry.writeUInt32LE(p.data.length, 8); entry.writeUInt32LE(p.data.length, 12); entry[16] = p.frequency;
      add.shaders.push(entry); add.shaderHashes.push(Buffer.from(p.hash, 'hex')); add.code.push(p.data); offset += p.data.length;
      shaderIndex.set(p.hash, shaders); return shaders++;
    });
    add.maps.push(Buffer.concat([int(indices), int(list.length), int(sections.preloads.count), int(0)])); add.mapHashes.push(Buffer.from(resourceHash, 'hex'));
    add.indices.push(...list.map(int)); indices += list.length; mapIndex.set(resourceHash, -1); appendedMaps++;
  }
  // Only as many libraries as the programs need: a map that still fits the native ones opens no extra file, so it
  // works with an engine that has not linked them (Tools/Lobby/runtime.js); extraLibraries is the most it may add.
  const libraries = Math.max(native.libraries, Math.ceil(shaders / native.shadersPerLibrary));
  if (libraries > native.libraries + extraLibraries) throw Error(`Native Metal library capacity exceeded: ${shaders} programs for ${native.libraries + extraLibraries} × ${native.shadersPerLibrary}; raise extraLibraries`);
  const header = Buffer.from(buffer.subarray(0, 25)); header.writeUInt32LE(libraries, 17);
  const parts = [header];
  for (const [name, s] of Object.entries(sections)) {
    const extra = name === 'preloads' ? [] : add[name];
    parts.push(int(s.count + extra.length), s.data, ...extra);
  }
  parts.push(int(offset), native.code, ...add.code);
  const result = Buffer.concat(parts), check = readMetalMap(result);
  if (check.sections.shaders.count !== shaders || check.sections.maps.count !== sections.maps.count + appendedMaps || !check.code.subarray(0, native.code.length).equals(native.code)) throw Error('Appended Metal map readback failed');
  return { buffer: result, report: { appendedMaps, appendedPrograms: shaders - sections.shaders.count, sharedPrograms, libraries, capacity: libraries * native.shadersPerLibrary, programs: shaders } };
}
module.exports = { readMetalMap, appendMetalResource, appendMetalResources };
