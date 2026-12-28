'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { savedPath, pinnedFile, deriveParameterHashes, orderedTextureReferences } = require('../lib/metal-candidate');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-metal-candidate-'));
  fs.mkdirSync(path.join(root, 'Saved/Cosmetics'), { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root;
}
const uniform = rows => ({ scalarParameters: rows, vectorParameters: [], textureParameters: [[], [], [], [], []] });
const info = Name => ({ Name, Association: 'GlobalParameter', Index: -1 });

test('candidate pinning rejects changed data and paths outside Saved, including symlink escapes', t => {
  const root = temporary(t), file = path.join(root, 'Saved/input.json'), data = Buffer.from('{}\n');
  fs.writeFileSync(file, data);
  assert.deepEqual(pinnedFile({ file: 'Saved/input.json', sha256: hash(data) }, root, 'input').data, data);
  assert.throws(() => pinnedFile({ file: 'Saved/input.json', sha256: hash(Buffer.from('changed')) }, root, 'input'), /SHA256 mismatch/);
  assert.throws(() => savedPath('outside.json', root), /stay in Saved/);
  assert.throws(() => savedPath('Saved/output', root, { output: true }), /Saved\/Cosmetics/);
  assert.equal(savedPath('Saved/Cosmetics/new/output', root, { output: true }), path.join(root, 'Saved/Cosmetics/new/output'));
  fs.symlinkSync(root, path.join(root, 'Saved/escape'));
  assert.throws(() => savedPath('Saved/escape/outside', root, { output: true }), /Saved\/Cosmetics/);
  fs.writeFileSync(path.join(root, 'outside.json'), data);
  assert.throws(() => savedPath('Saved/escape/outside.json', root), /symlink/);
  fs.symlinkSync(file, path.join(root, 'Saved/alias.json'));
  assert.throws(() => pinnedFile({ file: 'Saved/alias.json', sha256: hash(data) }, root, 'input'), /ordinary file/);
});

test('candidate parameter hashes come from original metadata or an explicit native fallback', () => {
  const sourceProperties = { CachedExpressionData: { Parameters: { RuntimeEntries: [{ ParameterInfos: [info('Time')], NameHashes: ['0x1122334455667788'] }] } } };
  const uniforms = uniform([{ name: 'Time' }, { name: 'SelectionColor' }, { name: 'None' }]);
  const targetUniforms = [uniform([{ name: 'SelectionColor', nameHash: '9988776655443322' }])];
  assert.throws(() => deriveParameterHashes({ sourceProperties, uniforms, targetUniforms }), /Missing verified.*SelectionColor/);
  const result = deriveParameterHashes({ sourceProperties, uniforms, targetUniforms, allowedFallbackNames: ['SelectionColor'] });
  assert.equal(result.hashes.Time, '1122334455667788'); assert.equal(result.hashes.None, '0000000000000000');
  assert.equal(result.hashes.SelectionColor, '9988776655443322');
  assert.equal(result.provenance.Time, 'source-CachedExpressionData');
  assert.equal(result.provenance.SelectionColor, 'explicit-native-template-fallback');
  assert.throws(() => deriveParameterHashes({ sourceProperties, uniforms, targetUniforms: [...targetUniforms, uniform([{ name: 'SelectionColor', nameHash: '1' }])], allowedFallbackNames: ['SelectionColor'] }), /qualities disagree/);
});

test('candidate parameter hashes reject incomplete or layered source metadata', () => {
  const args = { uniforms: uniform([{ name: 'Time' }]), targetUniforms: [] };
  assert.throws(() => deriveParameterHashes({ ...args, sourceProperties: {} }), /cached parameter metadata/);
  const sourceProperties = { CachedExpressionData: { Parameters: { RuntimeEntries: [{ ParameterInfos: [info('Time')], NameHashes: [] }] } } };
  assert.throws(() => deriveParameterHashes({ ...args, sourceProperties }), /names and hashes disagree/);
  sourceProperties.CachedExpressionData.Parameters.RuntimeEntries[0] = { ParameterInfos: [{ Name: 'Time', Association: 'LayerParameter', Index: 1 }], NameHashes: ['1'] };
  assert.throws(() => deriveParameterHashes({ ...args, sourceProperties }), /global cached parameters/);
});

test('candidate texture manifest preserves source order and verifies every original global import ID', () => {
  const source = { CachedExpressionData: { ReferencedTextures: [-2, -1] } }, imports = [0xaabbccddeeff0011n, 0x1122334455667788n];
  // These names deliberately differ from any guessed D/N/S ordering.
  const manifest = [
    { textureIndex: 0, packageIndex: -2, globalImportId: '1122334455667788', match: { path: '/Game/Original/Specular', className: '/Script/Engine.Texture2D' } },
    { textureIndex: 1, packageIndex: -1, globalImportId: 'aabbccddeeff0011', match: { path: '/Game/Original/Atlas', className: '/Script/Engine.CurveLinearColorAtlas' } },
  ];
  assert.deepEqual(orderedTextureReferences(manifest, source, imports), [{ path: '/Game/Original/Specular', className: 'Texture2D' }, { path: '/Game/Original/Atlas', className: 'CurveLinearColorAtlas' }]);
  assert.throws(() => orderedTextureReferences([...manifest].reverse(), source, imports), /order/);
  assert.throws(() => orderedTextureReferences([{ ...manifest[0], globalImportId: '0000000000000000' }, manifest[1]], source, imports), /global import ID/);
  assert.throws(() => orderedTextureReferences([manifest[0]], source, imports), /count/);
});
