'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { main } = require('../cli'), { validateDescriptor } = require('../lib/schema');
const { sourceFile } = require('../lib/outfit-analysis');

const descriptor = { schemaVersion: 1, id: 'PoloProdigy', type: 'skin', recipe: 'skin', analysisOnly: true,
  skins: [{ id: 'Character_StallionAviator' }] };
function args(t, command) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-outfit-analysis-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'descriptor.json'), keys = path.join(dir, 'keys.json'), mappings = path.join(dir, 'mapping.usmap');
  fs.writeFileSync(file, JSON.stringify(descriptor)); fs.writeFileSync(keys, '{}'); fs.writeFileSync(mappings, '');
  const out = path.join(dir, 'work/out'); fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'existing'), 'keep');
  return { dir, out, argv: [command, file, '--source-build', dir, '--target-build', dir, '--source-keys', keys,
    '--target-keys', keys, '--mappings', mappings, '--work', path.join(dir, 'work'), '--no-setup'] };
}
test('analysis-only descriptors refuse building before cleaning existing output', async t => {
  const { out, argv } = args(t, 'build');
  await assert.rejects(main(argv), /analysis-only/);
  assert.equal(fs.readFileSync(path.join(out, 'existing'), 'utf8'), 'keep');
});
test('outfit analysis refuses every installation and backend mutation flag', async t => {
  const { out, argv } = args(t, 'analyze');
  for (const flag of ['--install', '--register', '--prepare', '--update-launcher'])
    await assert.rejects(main([...argv, flag]), /does not install or register/);
  assert.equal(fs.readFileSync(path.join(out, 'existing'), 'utf8'), 'keep');
});
test('container selection is explicit, nonempty and restricted to container names', () => {
  assert.deepEqual(validateDescriptor({ ...descriptor, source: { containers: ['pakchunk10-WindowsClient'] } }).source.containers,
    ['pakchunk10-WindowsClient']);
  for (const containers of [[], 'pakchunk10', ['../pakchunk10'], ['pakchunk10.utoc'], [null]])
    assert.throws(() => validateDescriptor({ ...descriptor, source: { containers } }), /Source containers/);
});
test('outfit extraction keeps content roots and refuses traversal', () => {
  assert.equal(sourceFile('/Game/Characters/Body', '.ubulk'), 'FortniteGame/Content/Characters/Body.ubulk');
  assert.equal(sourceFile('/Engine/Textures/Default', '.uasset'), 'Engine/Content/Textures/Default.uasset');
  assert.equal(sourceFile('/Unknown/Body', '.uasset'), null);
  assert.throws(() => sourceFile('/Game/../Body', '.uasset'), /Unsafe outfit dependency path/);
});
