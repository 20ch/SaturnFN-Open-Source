'use strict';
// Rebuild only SaturnFN's original Skeleton data pak, leaving the shared registry
// (and newer cosmetics added since the outfit shipped) untouched.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { scanPak, writePak } = require('../lib/pak');
const { loadPakKey } = require('../lib/release-paks');
const { addStyles, variants } = require('./styles');
const { write } = require('../lib/collection');
const { load } = require('../lib/tagged');
const { readValues } = require('../lib/tagged-values');
const descriptor = require('../configs/skeleton.json');
function upgrade(source, directory, keyFile) {
  const encryption = loadPakKey(keyFile, { create: false });
  const original = scanPak(source, { key: encryption.key });
  const dest = path.join(directory, descriptor.encryption.pakName);
  assert.notEqual(path.resolve(source), path.resolve(dest));
  fs.mkdirSync(directory, { recursive: true });
  const work = fs.mkdtempSync(path.join(directory, 'style-'));
  const output = asset => path.join(work, asset.replace(/^\/Game\//, 'FortniteGame/Content/'));
  const cid = '/Game/Athena/Items/Cosmetics/Characters/' + descriptor.skin.id;
  for (const [name, entry] of original.files) write(path.join(work, name), entry.data);
  addStyles(output, cid);
  const result = writePak(work, dest, { compress: () => true, encryption });
  const check = scanPak(dest, { key: encryption.key });
  assert.equal(check.keyGuid, original.keyGuid);
  assert.equal(check.files.size, original.files.size + 6);
  for (const [name, entry] of original.files) {
    if (!name.includes(descriptor.skin.id + '.')) assert.deepEqual(check.files.get(name).data, entry.data);
  }
  const read = (asset, ext) => check.files.get(path.relative(work, output(asset)) + ext).data;
  const pkg = load(read(cid, '.uasset'), read(cid, '.uexp'));
  const item = readValues(pkg, pkg.exports[0]);
  assert.deepEqual(item.ItemVariants, ['export:' + pkg.exports[1].name]);
  const style = readValues(pkg, pkg.exports[1]);
  assert.deepEqual(style.MaterialOptions.map(o => o.CustomizationVariantTag.TagName.split('.').pop()), variants[0].owned);
  for (const option of style.MaterialOptions) {
    for (const ref of [option.PreviewImage, ...option.VariantMaterials.flatMap(m => [m.MaterialToSwap, m.OverrideMaterial])]) {
      const [asset] = ref.split('.');
      load(read(asset, '.uasset'), read(asset, '.uexp'));
    }
  }
  return { sha256: result.sha256, files: check.files.size, variants };
}
if (require.main === module) console.log(JSON.stringify(upgrade(...process.argv.slice(2))));
module.exports = { upgrade };
