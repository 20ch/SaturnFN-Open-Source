'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { syntheticPackage } = require('./fixture'), { Package13 } = require('../lib/package13'), { load } = require('../lib/tagged');
const { Properties, property, fname, int } = require('../properties');
function fixture() {
  const { ua, ue } = syntheticPackage(), pkg = new Package13(ua, ue);
  const sounds = [0, 6, 21].map(index => property(pkg, 'ImpactPhysicalSurfaceSounds', 'ObjectProperty', int(index === 6 ? -3 : -2), undefined, index));
  pkg.replaceExport(0, Buffer.concat([...sounds, property(pkg, 'Mode', 'IntProperty', int(4)), fname(pkg, 'None'), int(0)]));
  const built = pkg.build(); return new Package13(built.ua, built.ue);
}
function inspect(pkg) { const built = pkg.build(); return { built, parsed: load(built.ua, built.ue) }; }
function soundRows(parsed) { const e = parsed.exports[0]; return e.props.filter(p => p.name === 'ImpactPhysicalSurfaceSounds').map(p => ({ index: p.index, value: parsed.body.readInt32LE(p.valueAt), bytes: parsed.body.subarray(p.start, p.valueAt + p.size) })); }
test('editing another CDO field preserves every static array element byte for byte', () => {
  const pkg = fixture(), before = inspect(pkg), editor = new Properties(pkg);
  assert(editor.entries.has('ImpactPhysicalSurfaceSounds')); assert(editor.entries.has('ImpactPhysicalSurfaceSounds[6]'));
  editor.set('Mode', 'IntProperty', int(9)).finish();
  const after = inspect(pkg);
  assert.deepEqual(soundRows(after.parsed), soundRows(before.parsed));
  assert.equal(after.parsed.exports[0].props.find(p => p.name === 'Mode').value, 9);
});
test('an untouched static array package survives a Properties roundtrip exactly', () => {
  const pkg = fixture(), before = pkg.build(); new Properties(pkg).finish(); const after = pkg.build();
  assert.deepEqual(after.ua, before.ua); assert.deepEqual(after.ue, before.ue);
});
test('removing a property or a composite iteration key removes all its indices', () => {
  for (const name of ['ImpactPhysicalSurfaceSounds', 'ImpactPhysicalSurfaceSounds[6]']) {
    const pkg = fixture(); new Properties(pkg).remove(name).finish(); const { parsed } = inspect(pkg);
    assert.deepEqual(soundRows(parsed), []); assert.equal(parsed.exports[0].props.find(p => p.name === 'Mode').value, 4);
  }
  const pkg = fixture(), editor = new Properties(pkg); for (const name of [...editor.entries.keys()]) editor.remove(name); editor.finish();
  assert.deepEqual(inspect(pkg).parsed.exports[0].props, []);
});
test('setting one explicit static array index leaves the other elements intact', () => {
  const pkg = fixture(); new Properties(pkg).set('ImpactPhysicalSurfaceSounds', 'ObjectProperty', int(-1), undefined, 6).finish();
  assert.deepEqual(soundRows(inspect(pkg).parsed).map(({ index, value }) => [index, value]), [[0, -2], [6, -1], [21, -2]]);
  assert.throws(() => new Properties(pkg).set('X', 'IntProperty', int(0), undefined, -1), /static property/);
});
