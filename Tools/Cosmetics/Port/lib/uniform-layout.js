'use strict';
// Read cooked shader parameter metadata from its generated PE constructors.
// This decodes data initialization only: no source client code is executed.
const crypto = require('node:crypto');
function checkedRange(buffer, offset, size, label) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > buffer.length) throw Error(`Truncated ${label}`);
  return buffer.subarray(offset, offset + size);
}
function peReader(buffer) {
  if (!Buffer.isBuffer(buffer)) throw Error('PE image must be a Buffer');
  if (checkedRange(buffer, 0, 64, 'DOS header').toString('ascii', 0, 2) !== 'MZ') throw Error('Not a DOS/PE executable');
  const header = buffer.readUInt32LE(60);
  if (checkedRange(buffer, header, 24, 'PE header').readUInt32LE(0) !== 0x4550) throw Error('Not a PE executable');
  if (buffer.readUInt16LE(header + 4) !== 0x8664) throw Error('Uniform layout decoder requires an x64 PE');
  const count = buffer.readUInt16LE(header + 6), optionalSize = buffer.readUInt16LE(header + 20), optional = header + 24;
  if (!count || count > 96 || optionalSize < 144) throw Error('Invalid PE header sizes');
  checkedRange(buffer, optional, optionalSize + count * 40, 'PE optional header/sections');
  if (buffer.readUInt16LE(optional) !== 0x20b) throw Error('Uniform layout decoder requires PE32+');
  const imageBase = Number(buffer.readBigUInt64LE(optional + 24));
  if (!Number.isSafeInteger(imageBase)) throw Error('PE image base exceeds safe address range');
  const sections = [];
  for (let i = 0; i < count; i++) {
    const start = optional + optionalSize + i * 40;
    const name = buffer.toString('ascii', start, start + 8).replace(/\0.*$/, '');
    const virtualSize = buffer.readUInt32LE(start + 8), rva = buffer.readUInt32LE(start + 12), rawSize = buffer.readUInt32LE(start + 16), raw = buffer.readUInt32LE(start + 20);
    checkedRange(buffer, raw, rawSize, `PE section ${name}`);
    sections.push({ name, rva, virtualSize, rawSize, raw });
  }
  function at(rva, length = 1) {
    const section = sections.find(s => rva >= s.rva && rva + length <= s.rva + s.rawSize);
    if (!section) throw Error(`Unmapped PE RVA 0x${rva.toString(16)}`);
    return section.raw + rva - section.rva;
  }
  const exceptionRva = buffer.readUInt32LE(optional + 112 + 3 * 8), exceptionBytes = buffer.readUInt32LE(optional + 116 + 3 * 8);
  if (!exceptionBytes || exceptionBytes % 12 || exceptionBytes > 64 * 1024 * 1024) throw Error('Invalid x64 exception/function table');
  const exceptionOffset = at(exceptionRva, exceptionBytes), functionCount = exceptionBytes / 12;
  const text = sections.find(s => s.name === '.text');
  if (!text) throw Error('Missing PE .text section');
  function functionAt(rva) {
    let low = 0, high = functionCount;
    while (low < high) {
      const middle = (low + high) >>> 1, begin = buffer.readUInt32LE(exceptionOffset + middle * 12);
      if (begin <= rva) low = middle + 1; else high = middle;
    }
    if (!low) throw Error('Missing PE function');
    const entry = exceptionOffset + (low - 1) * 12, begin = buffer.readUInt32LE(entry), end = buffer.readUInt32LE(entry + 4);
    if (rva < begin || rva >= end || end <= begin || end - begin > 65536) throw Error('Missing or oversized PE function');
    const bytes = checkedRange(buffer, at(begin, end - begin), end - begin, 'PE function');
    return { rva: begin, end, bytes };
  }
  function textAt(rva, size) { return checkedRange(buffer, at(rva, size), size, 'PE code'); }
  function stringAt(rva) {
    let offset;
    try { offset = at(rva, 2); } catch { return null; }
    const units = [];
    for (let i = 0; i < 256 && offset + i * 2 + 2 <= buffer.length; i++) {
      const value = buffer.readUInt16LE(offset + i * 2);
      if (!value) return units.length ? String.fromCharCode(...units) : null;
      if (value < 32 || value > 126) return null;
      units.push(value);
    }
    return null;
  }
  return { imageBase, sections, text, at, functionAt, textAt, stringAt };
}
function ripLeas(bytes, functionRva, rex = 0x48, modrm = 0x05) {
  const result = [];
  for (let i = 0; i + 7 <= bytes.length; i++) if (bytes[i] === rex && bytes[i + 1] === 0x8d && bytes[i + 2] === modrm) {
    result.push({ instructionRva: functionRva + i, targetRva: functionRva + i + 7 + bytes.readInt32LE(i + 3), offset: i });
  }
  return result;
}
function readPEUniformLayout(buffer, structName) {
  if (!/^F[A-Za-z0-9_]+$/.test(structName || '')) throw Error('Expected a shader parameter structure name');
  const pe = peReader(buffer), textBytes = checkedRange(buffer, pe.text.raw, pe.text.rawSize, '.text');
  const literal = Buffer.from(`${structName}\0`, 'utf16le'), targets = new Set();
  let position = -1;
  while ((position = buffer.indexOf(literal, position + 1)) !== -1) {
    const section = pe.sections.find(s => position >= s.raw && position + literal.length <= s.raw + s.rawSize);
    if (section) targets.add(section.rva + position - section.raw);
    if (targets.size > 64) throw Error('Too many shader parameter structure literals');
  }
  if (!targets.size) throw Error(`Shader parameter structure ${structName} was not found`);
  const candidates = new Map();
  // Generated constructors pass the structure literal in r8/r9. This avoids
  // selecting unrelated check/assert functions that also mention its name.
  for (const modrm of [0x05, 0x0d]) {
    const prefix = Buffer.from([0x4c, 0x8d, modrm]); let offset = -1;
    while ((offset = textBytes.indexOf(prefix, offset + 1)) !== -1 && offset + 7 <= textBytes.length) {
      const rva = pe.text.rva + offset, target = rva + 7 + textBytes.readInt32LE(offset + 3);
      if (!targets.has(target)) continue;
      const fn = pe.functionAt(rva), sizeOffset = fn.bytes.indexOf(Buffer.from([0xc7, 0x44, 0x24, 0x30]));
      if (sizeOffset < 0 || sizeOffset + 8 > fn.bytes.length) continue;
      const size = fn.bytes.readUInt32LE(sizeOffset + 4);
      if (!size || size > 1024 * 1024) continue;
      const calls = [];
      for (let i = 0; i + 5 <= rva - fn.rva; i++) if (fn.bytes[i] === 0xe8) calls.push(fn.rva + i + 5 + fn.bytes.readInt32LE(i + 1));
      if (!calls.length) continue;
      candidates.set(fn.rva, { fn, size, getMembersRva: calls[0] });
    }
  }
  if (candidates.size !== 1) throw Error(`Expected one generated ${structName} initializer, found ${candidates.size}`);
  const initial = [...candidates.values()][0], getMembers = pe.functionAt(initial.getMembersRva);
  if (getMembers.rva !== initial.getMembersRva || !getMembers.bytes.includes(Buffer.from([0xff, 0xd0]))) throw Error('Unsupported GetMembers constructor loop');
  const first = ripLeas(getMembers.bytes, getMembers.rva)[0];
  if (!first) throw Error('Missing shader parameter constructor chain');
  let current = first.targetRva; const reverse = [], seen = new Set();
  for (;;) {
    if (seen.has(current)) throw Error('Cyclic shader parameter constructor chain');
    if (seen.size >= 1024) throw Error('Shader parameter constructor chain exceeds limit');
    seen.add(current);
    if (pe.textAt(current, 3).equals(Buffer.from([0x33, 0xc0, 0xc3]))) break;
    const fn = pe.functionAt(current);
    if (fn.rva !== current || !fn.bytes.includes(Buffer.from([0x0f, 0x11, 0x44, 0xc8, 0x20]))) throw Error('Unsupported shader parameter member constructor');
    const leas = ripLeas(fn.bytes, fn.rva), name = leas.length ? pe.stringAt(leas[0].targetRva) : null;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name || '') || leas.length < 2) throw Error('Invalid shader parameter member name/chain');
    const immediate = fn.bytes.indexOf(Buffer.from([0xc7, 0x45, 0xe0])); let offset;
    if (immediate >= 0 && immediate + 7 <= fn.bytes.length) offset = fn.bytes.readUInt32LE(immediate + 3);
    // A zero offset is stored from a cleared register: ecx or eax.
    else if (fn.bytes.includes(Buffer.from([0x33, 0xc9])) && fn.bytes.includes(Buffer.from([0x89, 0x4d, 0xe0]))) offset = 0;
    else if (fn.bytes.includes(Buffer.from([0x33, 0xc0])) && fn.bytes.includes(Buffer.from([0x89, 0x45, 0xe0]))) offset = 0;
    else throw Error(`Unknown generated member offset for ${name}`);
    if (offset >= initial.size) throw Error(`Member ${name} exceeds uniform structure size`);
    const next = leas.at(-1).targetRva;
    const baseOffset = fn.bytes.indexOf(Buffer.from([0xc6, 0x45, 0xe4]));
    let baseType = baseOffset < 0 ? null : fn.bytes[baseOffset + 3];
    if (baseType === null && fn.bytes.includes(Buffer.from([0x88, 0x45, 0xe4])) && (fn.bytes.includes(Buffer.from([0xb8, 4, 0, 0, 0])) || fn.bytes.includes(Buffer.from([0x8d, 0x41, 4])))) baseType = 4;
    const shaderType = leas.length >= 3 ? pe.stringAt(leas[1].targetRva) : null;
    reverse.push({ name, offset, baseType, shaderType, constructorRva: fn.rva, constructorEndRva: fn.end, nextConstructorRva: next });
    current = next;
  }
  const members = reverse.reverse(), names = new Set();
  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    if (names.has(member.name) || (i && member.offset < members[i - 1].offset)) throw Error('Duplicate or unordered shader parameter members');
    names.add(member.name);
  }
  if (!members.length || members[0].offset !== 0) throw Error('Shader parameter layout has no first member at zero');
  let resourceIndex = 0;
  for (const member of members) if (member.baseType >= 5 && member.baseType <= 8) member.resourceIndex = resourceIndex++;
  return {
    format: 'ue-generated-pe-uniform-layout-v1', struct: structName,
    imageSha256: crypto.createHash('sha256').update(buffer).digest('hex'), imageBase: `0x${pe.imageBase.toString(16)}`,
    size: initial.size, initializerRva: initial.fn.rva, getMembersRva: initial.getMembersRva,
    constructorChainStartRva: first.targetRva, memberCount: members.length, resourceCount: resourceIndex, members,
  };
}
function parseProbeUniformLayout(log, structName) {
  if (typeof log !== 'string' || !/^F[A-Za-z0-9_]+$/.test(structName || '')) throw Error('Expected probe log and structure name');
  const marker = `== uniform-layout:${structName}`, start = log.indexOf(marker);
  if (start < 0) throw Error(`Probe log has no ${structName} layout`);
  const next = log.indexOf('\n== ', start + marker.length), body = log.slice(start, next < 0 ? undefined : next);
  const metadata = /metadata=(0x[0-9a-f]+) variable=(\w+) members=(\d+) memberArrayOffset=(\d+)/i.exec(body);
  if (!metadata) throw Error('Probe did not find a uniform layout');
  const members = [], regex = /member=(\w+) offset=(\d+) base=(\d+) precision=(\d+) rows=(\d+) columns=(\d+) elements=(\d+) nested=(0x[0-9a-f]+)(?: type=(\w+))?/gi; let match;
  while ((match = regex.exec(body))) members.push({ name: match[1], offset: +match[2], baseType: +match[3], precision: +match[4], rows: +match[5], columns: +match[6], elements: +match[7], nested: match[8], ...(match[9] ? { structType: match[9] } : {}) });
  if (members.length !== +metadata[3] || !members.length || members[0].offset !== 0 || new Set(members.map(m => m.name)).size !== members.length) throw Error('Incomplete or duplicate probe uniform members');
  if (members.some((m, i) => i && m.offset < members[i - 1].offset)) throw Error('Unordered probe uniform members');
  let resourceIndex = 0;
  for (const member of members) if (member.baseType >= 5 && member.baseType <= 8) member.resourceIndex = resourceIndex++;
  return { format: 'ue-probe-uniform-layout-v1', struct: structName, variable: metadata[2], metadataAddress: metadata[1], memberArrayOffset: +metadata[4], memberCount: members.length, resourceCount: resourceIndex, members };
}
module.exports = { readPEUniformLayout, parseProbeUniformLayout };
