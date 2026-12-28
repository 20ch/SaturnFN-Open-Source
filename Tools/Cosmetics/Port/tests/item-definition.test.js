'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { Reader } = require('../lib/readprops');
const { readText, text, int, string, readSourceProperties, readLocalization, writeLocalization, mergeLocalization, localizationHash13 } = require('../item-definition');
test('localized FText retains its identity and accented English-source text', () => {
  const input = { flags: 0, history: 0, namespace: 'Cosmetics', key: 'Leviathan', source: 'An axe forged for Kratos.' };
  const bytes = text(input), r = new Reader(bytes, []); assert.deepEqual(readText(r), input); assert.equal(r.p, bytes.length);
  const invariant = readText(new Reader(text('Hache du Léviathan'), [])); assert.equal(invariant.source, 'Hache du Léviathan'); assert.equal(invariant.history, -1);
});
test('unversioned property reader respects FName enum keys inside maps', () => {
  const names = ['EPhysicalSurface::SurfaceType1', '/Game/Effects/Ice.Ice'];
  const bytes = Buffer.concat([Buffer.from([0, 3]), int(0), int(1), int(0), int(0), int(1), int(0), string('')]);
  const mappings = { enums: {}, structs: { WID: { count: 1, props: { 0: { name: 'Effects', type: 'MapProperty', inner: { type: 'EnumProperty', enum: 'EPhysicalSurface', inner: { type: 'ByteProperty' } }, value: { type: 'SoftObjectProperty' } } } } } };
  const result = readSourceProperties(bytes, names, 0, 'WID', mappings);
  assert.equal(result.end, bytes.length); assert.deepEqual(result.properties.Effects.entries, [{ key: names[0], value: { assetPathName: names[1], subPathString: '' } }]);
});
test('merges new translations into a Mac v2 resource without losing native entries', () => {
  const baseEntry = { namespace: '', namespaceHash: 0, key: 'Native', keyHash: localizationHash13('Native'), sourceHash: 25, value: 'Original' };
  const sourceEntry = { namespace: '', namespaceHash: 0, key: 'Imported', keyHash: 999, sourceHash: 42, value: 'Hache du Léviathan' };
  const base = new Map([['\0Native', baseEntry]]); base.version = 2;
  const source = new Map([['\0Imported', sourceEntry]]); source.version = 3;
  const merged = mergeLocalization(writeLocalization(base), writeLocalization(source), [{ namespace: '', key: 'Imported' }]);
  const check = readLocalization(merged.buffer); assert.equal(check.version, 2); assert.deepEqual(check.get('\0Native'), baseEntry);
  assert.equal(check.get('\0Imported').value, 'Hache du Léviathan'); assert.equal(check.get('\0Imported').sourceHash, 42); assert.equal(check.get('\0Imported').keyHash, localizationHash13('Imported'));
  assert.throws(() => mergeLocalization(writeLocalization(base), writeLocalization(source), [{ key: 'Missing' }]), /Missing source/);
});
test('Mac v2 localization hashes use four-byte TCHAR CRC32', () => { assert.equal(localizationHash13('DA4F4A4643EE650C11D24DB7B4B71696'), 3803348233); assert.equal(localizationHash13(''), 0); });
