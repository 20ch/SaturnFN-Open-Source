'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { starField } = require('../star-crown');
const { load } = require('../lib/tagged');
const { readValues } = require('../lib/tagged-values');
const { readRegistry, readAssetBundles } = require('../asset-registry');
const { SHARED } = require('../lib/layers');
const { readLocalization } = require('../item-definition');
const descriptor = require('../configs/star-crown.json');

test('Star Crown changes BC3 colors without altering the shape of either locker icon', () => {
  for (const size of [128, 512]) {
    const source = Buffer.alloc(size*size, 0x72);
    const result = starField(source, size);
    assert.notDeepEqual(result, source);
    for (let i = 0; i < result.length; i += 16)
      assert.equal(result.readBigUInt64LE(i), source.readBigUInt64LE(i));
  }
});

const work = process.env.STAR_CROWN_WORK;
test('built Star Crown pairs the FNCS mesh with Galaxy in the locker and equipped bundles', { skip: !work }, () => {
  const read = file => fs.readFileSync(path.join(work, 'out', file.replace(/^\/Game\//, 'FortniteGame/Content/')));
  const values = object => {
    const [p, name] = object.split('.'), pkg = load(read(p + '.uasset'), read(p + '.uexp'));
    return readValues(pkg, pkg.exports.find(e => e.name === name));
  };
  const [entry] = JSON.parse(fs.readFileSync(path.join(work, 'cosmetic-manifest.json'))).cosmetics;
  assert.equal(entry.templateId, 'AthenaPickaxe:' + descriptor.id);
  const item = values(entry.path), weapon = values(item.WeaponDefinition);
  assert.equal(item.Series, entry.series.path);
  assert.equal(entry.series.id, 'SaturnFNSeries');
  assert.equal(weapon.SmallPreviewImage, entry.icons.small);
  assert.equal(weapon.LargePreviewImage, entry.icons.large);
  assert.match(weapon.WeaponMeshOverride, /\.SK_Pickaxe_FNCS$/);
  assert.equal(weapon.WeaponMaterialOverrides.length, 1);
  assert.match(weapon.WeaponMaterialOverrides[0], /\.MI_FORT_Melee_Pick_Celestial$/);
  const registry = readRegistry(read(SHARED.registry), a => a.objectPath === item.WeaponDefinition);
  const equipped = readAssetBundles(registry.assets[0].tags.AssetBundleData).EquippedCosmetic;
  for (const asset of [weapon.WeaponMeshOverride, ...weapon.WeaponMaterialOverrides, weapon.SwingEffect, weapon.IdleEffect, weapon.AnimTrails])
    assert.ok(equipped.includes(asset), asset);
  for (const lang of ['fr', 'en']) {
    const loc = readLocalization(read(SHARED.text(lang)));
    for (const field of ['Name', 'Description'])
      assert.equal(loc.get('SaturnFN\0' + descriptor.id + '_' + field).value, entry[field.toLowerCase()][lang]);
  }
});
