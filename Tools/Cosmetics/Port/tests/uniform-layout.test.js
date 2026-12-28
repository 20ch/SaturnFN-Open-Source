'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { readPEUniformLayout, parseProbeUniformLayout } = require('../lib/uniform-layout');
function fixture() {
  const b = Buffer.alloc(0x1600), pe = 0x80, optional = pe + 24;
  b.write('MZ'); b.writeUInt32LE(pe, 60); b.writeUInt32LE(0x4550, pe); b.writeUInt16LE(0x8664, pe + 4); b.writeUInt16LE(3, pe + 6); b.writeUInt16LE(240, pe + 20); b.writeUInt16LE(0x20b, optional); b.writeBigUInt64LE(0x140000000n, optional + 24); b.writeUInt32LE(0x3000, optional + 136); b.writeUInt32LE(48, optional + 140);
  const sections = [{ name: '.text', rva: 0x1000, raw: 0x400, size: 0x800 }, { name: '.rdata', rva: 0x2000, raw: 0xc00, size: 0x400 }, { name: '.pdata', rva: 0x3000, raw: 0x1000, size: 0x200 }];
  for (const [i, s] of sections.entries()) {
    const at = optional + 240 + 40 * i; b.write(s.name, at); b.writeUInt32LE(s.size, at + 8); b.writeUInt32LE(s.rva, at + 12); b.writeUInt32LE(s.size, at + 16); b.writeUInt32LE(s.raw, at + 20);
  }
  const off = rva => { const s = sections.find(x => rva >= x.rva && rva < x.rva + x.size); return s.raw + rva - s.rva; };
  const bytes = (rva, value) => Buffer.from(value).copy(b, off(rva));
  const rip = (rva, prefix, target) => { bytes(rva, [...prefix, 0, 0, 0, 0]); b.writeInt32LE(target - rva - 7, off(rva) + 3); };
  const call = (rva, target) => { bytes(rva, [0xe8, 0, 0, 0, 0]); b.writeInt32LE(target - rva - 5, off(rva) + 1); };
  for (const [rva, name] of [[0x2000, 'FExampleParameters'], [0x2040, 'First'], [0x2080, 'Second'], [0x20c0, 'float4']]) bytes(rva, Buffer.from(name + '\0', 'utf16le'));
  call(0x1001, 0x1100); rip(0x1010, [0x4c, 0x8d, 0x0d], 0x2000); bytes(0x1020, [0xc7, 0x44, 0x24, 0x30, 32, 0, 0, 0]);
  rip(0x1108, [0x48, 0x8d, 0x05], 0x1300); bytes(0x1110, [0xff, 0xd0]);
  function member(rva, nameRva, offset, next) {
    rip(rva, [0x48, 0x8d, 0x05], nameRva); rip(rva + 8, [0x48, 0x8d, 0x05], 0x20c0);
    bytes(rva + 16, [0xc7, 0x45, 0xe0, offset, 0, 0, 0]); bytes(rva + 24, [0xc6, 0x45, 0xe4, 4]);
    bytes(rva + 32, [0x0f, 0x11, 0x44, 0xc8, 0x20]); rip(rva + 40, [0x48, 0x8d, 0x05], next);
  }
  member(0x1200, 0x2040, 0, 0x1400); member(0x1300, 0x2080, 16, 0x1200); bytes(0x1400, [0x33, 0xc0, 0xc3]);
  for (let i = 0; i < 4; i++) { b.writeUInt32LE(0x1000 + i * 0x100, off(0x3000) + i * 12); b.writeUInt32LE(0x1060 + i * 0x100, off(0x3000) + i * 12 + 4); }
  return { b, off, rip };
}
test('derives generated uniform layout by PE structure names without fixed client addresses', () => {
  const { b } = fixture(), layout = readPEUniformLayout(b, 'FExampleParameters');
  assert.equal(layout.size, 32); assert.equal(layout.initializerRva, 0x1000); assert.equal(layout.getMembersRva, 0x1100); assert.equal(layout.memberCount, 2);
  assert.deepEqual(layout.members.map(m => [m.name, m.offset, m.baseType, m.shaderType]), [['First', 0, 4, 'float4'], ['Second', 16, 4, 'float4']]); assert.match(layout.imageSha256, /^[0-9a-f]{64}$/);
});
test('rejects truncated PE images and unknown/cyclic/oversized generated layouts', () => {
  const { b, off, rip } = fixture();
  assert.throws(() => readPEUniformLayout(b.subarray(0, 100), 'FExampleParameters'), /Truncated/);
  assert.throws(() => readPEUniformLayout(b, 'FMissingParameters'), /not found/);
  b.writeUInt32LE(16, off(0x1024)); assert.throws(() => readPEUniformLayout(b, 'FExampleParameters'), /exceeds/); b.writeUInt32LE(32, off(0x1024));
  rip(0x1228, [0x48, 0x8d, 0x05], 0x1300); assert.throws(() => readPEUniformLayout(b, 'FExampleParameters'), /Cyclic/);
});
test('parses native probe metadata including resource indices and refuses partial logs', () => {
  const log = '== uniform-layout:FExampleParameters\n metadata=0x1234 variable=Example members=2 memberArrayOffset=104\n member=First offset=0 base=4 precision=0 rows=1 columns=4 elements=0 nested=0x0\n member=Texture offset=16 base=5 precision=0 rows=1 columns=1 elements=0 nested=0x0\n layouts=1 literalMatches=2\n';
  const layout = parseProbeUniformLayout(log, 'FExampleParameters');
  assert.equal(layout.variable, 'Example'); assert.equal(layout.memberCount, 2); assert.equal(layout.resourceCount, 1); assert.equal(layout.members[1].resourceIndex, 0);
  assert.throws(() => parseProbeUniformLayout(log.replace('members=2', 'members=3'), 'FExampleParameters'), /Incomplete/);
  assert.throws(() => parseProbeUniformLayout(log, 'FOtherParameters'), /has no/);
});
test('decodes the generated zero offset variant and resource indices without assuming all fields are constants', () => {
  const { b, off } = fixture();
  b.fill(0x90, off(0x1210), off(0x1217)); Buffer.from([0x33, 0xc9, 0x89, 0x4d, 0xe0]).copy(b, off(0x1210));
  b[off(0x131b)] = 6;
  const layout = readPEUniformLayout(b, 'FExampleParameters');
  assert.equal(layout.members[0].offset, 0); assert.equal(layout.members[1].baseType, 6); assert.equal(layout.members[1].resourceIndex, 0); assert.equal(layout.resourceCount, 1);
});
