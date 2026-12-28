'use strict';
// Extend the CURRENT registry, not the registry that originally shipped
// with Skeleton. Local development and production have different pack lists.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { readRegistry, readAssetBundles, serializeAssetBundles } = require('../asset-registry');
const { scanPak, writePak } = require('../lib/pak');
const { write } = require('../lib/collection');
const { SHARED } = require('../lib/layers');
const { str } = require('../properties');
const { variants, styleBundles } = require('./styles');
const { skin, pakName } = require('../configs/skeleton.json');
function patch(bytes) {
  const select = a => a.assetName === skin.id;
  const before = readRegistry(bytes, select);
  assert.equal(before.assets.length, 1);
  const [item] = before.assets, old = item.tags.AssetBundleData;
  const updated = serializeAssetBundles(styleBundles(readAssetBundles(old)));
  const at = bytes.indexOf(str(old), item.start);
  assert.ok(at >= item.start && at + str(old).length <= item.end);
  const out = Buffer.concat([bytes.subarray(0, at), str(updated), bytes.subarray(at + str(old).length)]);
  out.writeBigInt64LE(BigInt(before.namesOffset + out.length - bytes.length), 20);
  const after = readRegistry(out, select);
  assert.equal(before.assetCount, after.assetCount);
  assert.equal(before.dependencyCount, after.dependencyCount);
  assert.equal(after.assets[0].tags.AssetBundleData, updated);
  return out;
}
function prepare(directory) {
  const orig = scanPak(path.join(directory, pakName));
  const work = fs.mkdtempSync(path.join(directory, 'registry-'));
  for (const [name, entry] of orig.files)
    write(path.join(work, name), name === SHARED.registry ? patch(entry.data) : entry.data);
  const result = writePak(work, path.join(directory, 'release', pakName), { compress: () => true });
  const check = scanPak(result.path);
  assert.equal(check.files.size, orig.files.size);
  for (const [name, entry] of orig.files)
    if (name !== SHARED.registry) assert.deepEqual(check.files.get(name).data, entry.data);
  const ports = JSON.parse(fs.readFileSync(path.join(directory, 'cosmetic-ports.json')));
  const selected = ports.cosmetics.filter(item => item.templateId === 'AthenaCharacter:' + skin.id);
  assert.equal(selected.length, 1);
  if (selected[0].variants?.length) assert.deepEqual(selected[0].variants, variants);
  selected[0].variants = variants;
  write(path.join(directory, 'release/cosmetic-ports.json'), JSON.stringify(ports, null, 2) + '\n');
  return result.sha256;
}
if (require.main === module) console.log(prepare(process.argv[2]));
module.exports = { patch, prepare };
