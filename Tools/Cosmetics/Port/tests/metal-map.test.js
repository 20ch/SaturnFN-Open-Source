'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { readMetalMap, appendMetalResource } = require('../lib/metal-map');
const { encodeRuntimeMetal } = require('../lib/metal-code');
const u = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
function fixture(capacity = 4) {
  const code = encodeRuntimeMetal('fragment float4 main0() { return float4(1); }', { Frequency: 3 }).data;
  const entry = Buffer.alloc(17); entry.writeUInt32LE(code.length, 8); entry.writeUInt32LE(code.length, 12); entry[16] = 3;
  return Buffer.concat([u(13), Buffer.from('SF_METAL_SM5\0'), u(1), u(capacity), u(1), Buffer.alloc(20, 1), u(1), Buffer.alloc(20, 2), u(1), u(0), u(1), u(0), u(0), u(1), entry, u(0), u(1), u(0), u(code.length), code]);
}
test('native Metal map appends runtime MSL while preserving every original table and code byte', () => {
  const before = fixture(), original = readMetalMap(before), program = encodeRuntimeMetal('fragment float4 main0() { return float4(0); }', { Frequency: 3 });
  const output = appendMetalResource(before, { resourceHash: '03'.repeat(20), programs: [{ hash: '04'.repeat(20), data: program.data, frequency: 3 }] }), after = readMetalMap(output.buffer);
  assert.equal(after.sections.shaders.count, 2); assert.equal(output.report.nativeCodePreserved, true);
  for (const [name, s] of Object.entries(original.sections)) assert.deepEqual(after.sections[name].data.subarray(0, s.data.length), s.data);
  assert.deepEqual(after.code.subarray(0, original.code.length), original.code);
  assert.deepEqual(after.code.subarray(original.code.length), program.data);
});
test('native Metal map rejects corrupt bounds, duplicate hashes and exhausted library capacity', () => {
  const code = encodeRuntimeMetal('fragment float4 main0() { return float4(1); }', { Frequency: 3 }).data;
  assert.throws(() => readMetalMap(fixture().subarray(0, 50)), /bounds|Truncated/);
  const args = { resourceHash: '03'.repeat(20), programs: [{ hash: '04'.repeat(20), data: code, frequency: 3 }] };
  assert.throws(() => appendMetalResource(fixture(1), args), /capacity/);
  assert.throws(() => appendMetalResource(fixture(), { ...args, resourceHash: '01'.repeat(20) }), /already exists/);
  assert.throws(() => appendMetalResource(fixture(), { ...args, programs: [{ ...args.programs[0], hash: '02'.repeat(20) }] }), /duplicate/);
});
const { appendMetalResources } = require('../lib/metal-map');
test('many shader maps append in one rebuild, sharing a program two maps use', () => {
  const program = n => ({ hash: String(n).padStart(2, '0').repeat(20), frequency: 3, data: encodeRuntimeMetal(`fragment float4 main0() { return float4(${n}); }`, { Frequency: 3 }).data });
  const [a, b, c] = [5, 6, 7].map(program), before = readMetalMap(fixture());
  const output = appendMetalResources(fixture(), [{ resourceHash: '0a'.repeat(20), programs: [a, b] }, { resourceHash: '0b'.repeat(20), programs: [b, c] }, { resourceHash: '0a'.repeat(20), programs: [a, b] }]);
  const after = readMetalMap(output.buffer);
  assert.deepEqual([output.report.appendedMaps, output.report.appendedPrograms, output.report.sharedPrograms], [2, 3, 1]);
  assert.equal(after.sections.maps.count, before.sections.maps.count + 2);
  const indices = i => after.sections.indices.data.readUInt32LE(i * 4);
  assert.deepEqual([indices(1), indices(2), indices(3), indices(4)], [1, 2, 2, 3], 'the second map reuses the shared program');
  assert.deepEqual(after.code.subarray(0, before.code.length), before.code);
});
test('appending past the native library capacity needs extra libraries', () => {
  const program = n => ({ hash: String(n).padStart(2, '0').repeat(20), frequency: 3, data: encodeRuntimeMetal(`fragment float4 main0() { return float4(${n}); }`, { Frequency: 3 }).data });
  const maps = [{ resourceHash: '0c'.repeat(20), programs: [program(5), program(6)] }];
  assert.throws(() => appendMetalResources(fixture(2), maps), /capacity exceeded/);
  const output = appendMetalResources(fixture(2), maps, { extraLibraries: 1 });
  assert.equal(readMetalMap(output.buffer).libraries, 2); assert.equal(output.report.capacity, 4);
  // Allowed but not needed: the map keeps the native count, so an engine without the extra files still opens it.
  const fits = appendMetalResources(fixture(), [{ resourceHash: '0d'.repeat(20), programs: [program(8)] }], { extraLibraries: 4 });
  assert.equal(readMetalMap(fits.buffer).libraries, readMetalMap(fixture()).libraries);
});
