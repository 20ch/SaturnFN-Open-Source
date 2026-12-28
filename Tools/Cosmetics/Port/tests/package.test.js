'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { Package13 } = require('../lib/package13'), { parse } = require('../lib/legacy'), { syntheticPackage } = require('./fixture');
const { relocatedOffset } = require('../lib/clone');
const { summaryFields } = require('../lib/package13');
test('legacy package renaming preserves bytecode and relocates all serialized tables', () => {
  const { ua, ue } = syntheticPackage(), p = new Package13(ua, ue), baseline = parse(ua), roundtrip = p.build();
  assert.deepEqual(roundtrip.ua, ua); assert.deepEqual(roundtrip.ue, ue);
  p.rename('/Game/Test/Short', '/Game/Weapons/VeryLongCosmeticName/VeryLongCosmeticName'); p.rename('Asset', 'MyCosmetic');
  const result = p.build(), pkg = parse(result.ua);
  assert.equal(pkg.summary.totalHeaderSize, result.ua.length); assert.equal(pkg.exports[0].offset, result.ua.length);
  assert.equal(pkg.exports[0].name, 'MyCosmetic'); assert.equal(pkg.imports[1].name, 'Object');
  assert.equal(pkg.summary.bulkDataStart - baseline.summary.bulkDataStart, result.ua.length - ua.length);
  assert.deepEqual(result.ue, ue);
});
test('new imports and exports have valid names, dependency indices and byte ranges', () => {
  const { ua, ue } = syntheticPackage(), p = new Package13(ua, ue);
  const reference = p.assetImport('/Game/New/Texture', 'Texture', 'Texture2D'); p.addDependency(0, 1, reference);
  const id = p.appendExport({ cls: -2, tmpl: -3, outer: 1, name: 'Notify_2' }, Buffer.alloc(12));
  p.addDependency(0, 1, id);
  const result = p.build(), pkg = parse(result.ua);
  assert.equal(pkg.imports.length, 5); assert.equal(pkg.exports.length, 2); assert.equal(pkg.exports[1].name, 'Notify_2');
  assert.equal(pkg.exports[1].offset + pkg.exports[1].size + 4, result.ua.length + result.ue.length);
  const deps = Array.from({ length: pkg.summary.preloadCount }, (_, i) => result.ua.readInt32LE(pkg.summary.preloadOffset + i * 4));
  assert(deps.includes(reference)); assert(deps.includes(id)); assert.equal(pkg.imports[-reference - 1].name, 'Texture');
});
test('bulk relocation preserves the exact byte position when package header grows', () => {
  const sourceStart = 4096, destinationStart = 4671, oldOffset = -4096;
  const next = relocatedOffset(oldOffset, sourceStart, destinationStart);
  assert.equal(next + BigInt(destinationStart), BigInt(oldOffset + sourceStart));
  assert.equal(next, -4671n);
});
test('the first preload table starts before its data, with either an empty or zero source offset', () => {
  for (const zeroOffset of [false, true]) {
    const { ua, ue } = syntheticPackage(), empty = new Package13(ua, ue);
    empty.dependencies = [[[], [], [], []]];
    const baseline = empty.build();
    if (zeroOffset) baseline.ua.writeInt32LE(0, summaryFields(baseline.ua).fields.preloadOffset.at);
    const pkg = new Package13(baseline.ua, baseline.ue); pkg.addDependency(0, 1, -2);
    const result = pkg.build(), parsed = parse(result.ua);
    assert.equal(parsed.summary.tag, 0x9e2a83c1); assert.equal(parsed.summary.preloadCount, 1);
    assert(parsed.summary.preloadOffset > parsed.summary.summaryEnd);
    assert.equal(parsed.summary.preloadOffset + 4, result.ua.length);
    assert.equal(result.ua.readInt32LE(parsed.summary.preloadOffset), -2);
    assert.equal(parsed.exports[0].offset, result.ua.length);
  }
});
test('adding an export and first preload table at the same header boundary preserves both', () => {
  const { ua, ue } = syntheticPackage(), empty = new Package13(ua, ue);
  empty.dependencies = [[[], [], [], []]];
  const baseline = empty.build(); baseline.ua.writeInt32LE(0, summaryFields(baseline.ua).fields.preloadOffset.at);
  const pkg = new Package13(baseline.ua, baseline.ue), added = pkg.appendExport({ cls: -2, tmpl: -3, outer: 1, name: 'Notify_1' }, Buffer.alloc(12));
  pkg.addDependency(0, 1, added);
  const result = pkg.build(), parsed = parse(result.ua), start = parsed.summary.preloadOffset;
  const references = Array.from({ length: parsed.summary.preloadCount }, (_, i) => result.ua.readInt32LE(start + i * 4));
  assert.deepEqual(references, [2, -2, -3, 1]); assert.equal(start + references.length * 4, result.ua.length);
  assert.equal(parsed.exports.length, 2); assert.equal(parsed.exports[1].name, 'Notify_1');
  const depends = parsed.summary.dependsOffset; assert.equal(result.ua.readInt32LE(depends), 0); assert.equal(result.ua.readInt32LE(depends + 4), 0);
});
