'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { Package13 } = require('../lib/package13'), { syntheticPackage } = require('./fixture');
const { inspectBundle, stageBundle, inspectMetalLibrary, safeRelative, STAGING_ROOT } = require('../lib/shader-import');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const master = '/Game/Weapons/Test/Materials/M_Imported', sourceHash = 'ab'.repeat(32);
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-shader-bundle-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const material = syntheticPackage(), pkg = new Package13(material.ua, material.ue);
  pkg.rename('Object', 'Material'); pkg.rename('Asset', 'M_Imported'); pkg.rename('/Game/Test/Short', master);
  const built = pkg.build(), files = [];
  const add = (relative, data) => { const file = path.join(directory, relative); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); files.push({ path: relative, sha256: sha(data) }); };
  add('FortniteGame/Content/Weapons/Test/Materials/M_Imported.uasset', built.ua);
  add('FortniteGame/Content/Weapons/Test/Materials/M_Imported.uexp', built.ue);
  // Header fixtures exercise framing checks only; they are not compiler output
  // and no test treats them as GPU-loadable or authentic original materials.
  const metal = Buffer.alloc(96); metal.write('MTLB'); metal.writeUInt16LE(0x8001, 4); metal.writeUInt16LE(2, 6); metal.writeUInt16LE(3, 8); metal.writeBigUInt64LE(96n, 16); metal.writeBigUInt64LE(88n, 24); metal.writeBigUInt64LE(8n, 32);
  add('FortniteGame/Content/SaturnTest_SF_METAL_SM5.0.metallib', metal);
  const map = Buffer.alloc(29); map.writeInt32LE(13); map.write('SF_METAL_SM5\0', 4); map.writeInt32LE(1, 17); map.writeInt32LE(10000, 21);
  add('FortniteGame/Content/SaturnTest_SF_METAL_SM5.metalmap', map);
  const manifest = { schemaVersion: 1, kind: 'saturn-cooked-metal-material', source: { material: master, sha256: sourceHash }, target: { version: '13.40', changelist: 14190742, platform: 'Mac', shaderFormat: 'SF_METAL_SM5' }, files };
  const manifestFile = path.join(directory, 'bundle.json'), save = () => fs.writeFileSync(manifestFile, JSON.stringify(manifest)); save();
  return { directory, manifest, manifestFile, save };
}
test('shader bundle checks source identity, target, package pairs and native container headers without claiming rendering proof', t => {
  const f = fixture(t), report = inspectBundle(f.manifestFile, { expectedSourceHash: sourceHash });
  assert.equal(report.sourceHashMatched, true); assert.equal(report.materials[0].className, 'Material');
  assert.equal(report.shaderLibraries[0].libraries, 1); assert.equal(report.validation, 'structural-only');
  assert.equal(report.authenticRendering, null); assert.equal(report.runtimeCompatible, null);
  assert.throws(() => inspectBundle(f.manifestFile, { expectedSourceHash: 'cd'.repeat(32) }), /source hash/);
  f.manifest.target.platform = 'Windows'; f.save(); assert.throws(() => inspectBundle(f.manifestFile), /exact Mac 13.40/);
});
test('shader bundle refuses corruption, path escapes, symbolic links and files outside its material allowlist', t => {
  const f = fixture(t);
  for (const value of ['../secret', '/tmp/file', 'a//b', 'a/./b', 'a\\b', 'a/../../b']) assert.throws(() => safeRelative(value), /Unsafe/);
  f.manifest.files.push({ ...f.manifest.files[0], path: f.manifest.files[0].path.toUpperCase() }); f.save();
  assert.throws(() => inspectBundle(f.manifestFile), /case-colliding/); f.manifest.files.pop();
  f.manifest.files[0].sha256 = '00'.repeat(32); f.save(); assert.throws(() => inspectBundle(f.manifestFile), /SHA-256 mismatch/);
  f.manifest.files[0].sha256 = sha(fs.readFileSync(path.join(f.directory, f.manifest.files[0].path)));
  f.manifest.files.push({ path: 'Launcher/resources/file', sha256: '00'.repeat(32) }); f.save();
  assert.throws(() => inspectBundle(f.manifestFile), /allowlist/); f.manifest.files.pop(); f.save();
  const target = path.join(f.directory, f.manifest.files[1].path), renamed = target + '.original'; fs.renameSync(target, renamed); fs.symlinkSync(renamed, target);
  assert.throws(() => inspectBundle(f.manifestFile), /ordinary files/);
});
test('shader bundle refuses missing native libraries, unpaired materials and DirectX bytecode renamed as Metal', t => {
  const f = fixture(t), entries = f.manifest.files.slice();
  f.manifest.files = entries.filter(e => !e.path.endsWith('.uexp')); f.save(); assert.throws(() => inspectBundle(f.manifestFile), /both uasset and uexp/);
  f.manifest.files = entries.filter(e => !e.path.endsWith('.metallib')); f.save(); assert.throws(() => inspectBundle(f.manifestFile), /native metallib are required/);
  f.manifest.files = entries; const library = entries.find(e => e.path.endsWith('.metallib')), libraryFile = path.join(f.directory, library.path);
  fs.writeFileSync(libraryFile, Buffer.from('DXBC'.padEnd(96, '\0'))); library.sha256 = sha(fs.readFileSync(libraryFile)); f.save();
  assert.throws(() => inspectBundle(f.manifestFile), /MTLB/);
});
test('shader staging copies only verified allowlisted files into a new Saved directory and never marks them installed', t => {
  const f = fixture(t); fs.mkdirSync(STAGING_ROOT, { recursive: true });
  const parent = fs.mkdtempSync(path.join(STAGING_ROOT, '.shader-import-test-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const destination = path.join(parent, 'staged');
  assert.throws(() => stageBundle(f.manifestFile, destination), /extracted original material/);
  assert.throws(() => stageBundle(f.manifestFile, path.join(f.directory, 'runtime'), { expectedSourceHash: sourceHash }), /under Saved\/Cosmetics/);
  const report = stageBundle(f.manifestFile, destination, { expectedSourceHash: sourceHash });
  assert.equal(report.installed, false); assert.equal(report.staged, destination);
  for (const e of f.manifest.files) assert.equal(sha(fs.readFileSync(path.join(destination, e.path))), e.sha256);
  assert.equal(JSON.parse(fs.readFileSync(path.join(destination, 'shader-import-report.json'))).authenticRendering, null);
  assert.throws(() => stageBundle(f.manifestFile, destination, { expectedSourceHash: sourceHash }), /already exists/);
});
test('shader bundle rejects a source Zen package and missing metalmap library members even when their hashes match', t => {
  const f = fixture(t), map = f.manifest.files.find(e => e.path.endsWith('.metalmap'));
  const mapFile = path.join(f.directory, map.path), bytes = fs.readFileSync(mapFile); bytes.writeInt32LE(2, 17); fs.writeFileSync(mapFile, bytes); map.sha256 = sha(bytes); f.save();
  assert.throws(() => inspectBundle(f.manifestFile), /library count\/indices/);
  bytes.writeInt32LE(1, 17); fs.writeFileSync(mapFile, bytes); map.sha256 = sha(bytes);
  const asset = f.manifest.files.find(e => e.path.endsWith('.uasset')), assetFile = path.join(f.directory, asset.path), ua = fs.readFileSync(assetFile);
  ua.writeUInt32LE(0, 0); fs.writeFileSync(assetFile, ua); asset.sha256 = sha(ua); f.save();
  assert.throws(() => inspectBundle(f.manifestFile), /not a Zen\/IoStore/);
});
