'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { updateManifest } = require('../lib/launcher'), { argumentsOf } = require('../cli'), { validateDescriptor } = require('../lib/schema');
test('launcher update keeps all previous fingerprints and is idempotent', () => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
  const old = `export const SATURN_COSMETIC_FILES = [{ name: 'z_Test_P.pak', size: 10, sha256: '${a}', previous: [{ size: 9, sha256: '${b}' }] }] as const;\nconst remain = 1;`;
  const next = updateManifest(old, 'z_Test_P.pak', { size: 11, sha256: c });
  assert.deepEqual(next.previous, [{ size: 10, sha256: a }, { size: 9, sha256: b }]); assert(next.text.endsWith('const remain = 1;'));
  assert.equal(updateManifest(next.text, 'z_Test_P.pak', { size: 11, sha256: c }).text, next.text);
});
test('descriptor and command parser reject unknown mutation options and unsafe recipes', () => {
  assert.equal(argumentsOf(['build', 'pickaxe.json', '--register'])['register'], true);
  assert.throws(() => argumentsOf(['build', '--deploy']), /Unknown option/);
  assert.throws(() => validateDescriptor({ schemaVersion: 1, id: 'Axe', type: 'pickaxe', recipe: '../../escape' }), /recipe/);
  assert.equal(validateDescriptor({ schemaVersion: 1, id: 'Axe', type: 'pickaxe', recipe: 'custom' }).recipe, 'custom');
});
