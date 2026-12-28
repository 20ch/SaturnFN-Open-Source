'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createRegistry, readRegistry, patchRegistry, weaponAssetBundles, serializeAssetBundles, readAssetBundles } = require('../asset-registry');
const template = '/Game/Pickaxes/Native.Native', added = '/Game/Pickaxes/Imported.Imported';
function fixture() { return createRegistry([{ objectPath: template, assetClass: 'AthenaPickaxeItemDefinition', tags: { PrimaryAssetType: 'AthenaPickaxe', PrimaryAssetName: 'Native', DisplayName: 'Native axe' }, chunks: [10], flags: 0x40000 }, { objectPath: '/Game/Unrelated.Asset', assetClass: 'Texture2D', tags: { Sentinel: 'must survive intact' }, chunks: [7], flags: 17 }]); }
test('appends a primary asset while preserving existing records, name indices and dependencies', () => {
  const before = fixture(), original = readRegistry(before, () => true);
  const result = patchRegistry(before, { additions: [{ templateObjectPath: template, newObjectPath: added, tags: { DisplayName: 'Imported axe' } }], dependencies: [{ packageName: '/Game/Pickaxes/Imported', hard: ['/Game/Weapons/ImportedWID'], soft: ['/Game/Icons/Axe'] }] });
  const after = readRegistry(result.buffer, () => true);
  assert.equal(after.assetCount, 3); assert.deepEqual(after.names.slice(0, original.nameCount), original.names);
  for (let i = 0; i < original.assets.length; i++) assert.deepEqual(before.subarray(original.assets[i].start, original.assets[i].end), result.buffer.subarray(after.assets[i].start, after.assets[i].end));
  const item = after.assets.find(a => a.objectPath === added); assert.equal(item.tags.PrimaryAssetType, 'AthenaPickaxe'); assert.equal(item.tags.PrimaryAssetName, 'Imported'); assert.deepEqual(item.chunks, []);
  const node = after.dependencies.find(n => n.identifier.packageName === '/Game/Pickaxes/Imported');
  assert.equal(after.dependencies[node.groups[0][0]].identifier.packageName, '/Game/Weapons/ImportedWID');
  assert.equal(after.dependencies[node.groups[1][0]].identifier.packageName, '/Game/Icons/Axe');
  const primary = after.dependencies.find(n => n.identifier.primaryAssetType === 'AthenaPickaxe'); assert.equal(primary.identifier.objectName, 'Imported'); assert.deepEqual(primary.groups[4], [node.index]);
});
test('refuses duplicate primary objects, missing templates and truncated registries', () => {
  assert.throws(() => patchRegistry(fixture(), { additions: [{ templateObjectPath: template, newObjectPath: template }] }), /already exists/);
  assert.throws(() => patchRegistry(fixture(), { additions: [{ templateObjectPath: '/Game/Missing.Missing', newObjectPath: added }] }), /template missing/);
  const bytes = fixture(); assert.throws(() => readRegistry(bytes.subarray(0, bytes.length - 1)), /Truncated/);
});
test('weapon bundles preload the actual target mesh, effects, sounds, actor and ability', () => {
  const object = p => ({ assetPathName: '/Game/' + p + '.' + p.split('/').pop(), subPathString: '' });
  const properties = {
    WeaponActorClass: object('Actors/ImportedActor_C'), PrimaryFireAbility: object('Abilities/ImportedAbility_C'),
    WeaponMaterialOverrides: [object('Materials/Galaxy')], WeaponMeshOverride: object('Meshes/ImportedAxe'), WeaponMeshOffhandOverride: { assetPathName: 'None' }, AnimClass: { assetPathName: 'None' },
    IdleEffectNiagara: object('FX/ImportedIdle'), ImpactNiagaraPhysicalSurfaceEffectsMap: [{ assetPathName: 'None' }, object('FX/ImportedImpact')],
    PrimaryFireSoundMap: [object('Sounds/ImportedSwing'), object('Sounds/ImportedSwing')], ReloadSoundsMap: [object('Sounds/ImportedReady')],
    BaseAlteration: object('Alterations/ImpactDamage'), BaseCosmeticAlteration: { assetPathName: 'None' },
    PickupSkeletalMesh: object('Meshes/Pickup'), DropSound: object('Sounds/Collect'), SmallPreviewImage: object('Icons/Axe'),
  };
  const bundles = weaponAssetBundles(properties), encoded = serializeAssetBundles(bundles);
  assert.deepEqual(readAssetBundles(encoded), bundles);
  assert(bundles.EquippedCosmetic.includes(properties.WeaponMaterialOverrides[0].assetPathName));
  assert.equal(bundles.EquippedCosmetic.length, 6); assert(bundles.EquippedCosmetic.includes(properties.WeaponMeshOverride.assetPathName));
  assert.deepEqual(bundles.ServerAthenaPreload, [properties.WeaponActorClass.assetPathName]);
  assert.deepEqual(bundles.ItemsInInventoryInZone, [properties.PrimaryFireAbility.assetPathName]);
  assert.deepEqual(bundles.DroppedItem, [properties.PickupSkeletalMesh.assetPathName, properties.DropSound.assetPathName]);
  assert(!encoded.includes('None')); assert(!encoded.includes('/Icons/')); assert(!encoded.includes('HighTower'));
  assert.throws(() => weaponAssetBundles({ WeaponMeshOverride: object('Meshes/Axe') }), /mesh, actor and ability/);
});
test('registers Weapon primary bundles instead of keeping native template bundle references', () => {
  const originalWID = '/Game/Weapons/NativeWID.NativeWID', newWID = '/Game/Weapons/ImportedWID.ImportedWID';
  const before = createRegistry([{ objectPath: template, assetClass: 'AthenaPickaxeItemDefinition', tags: { PrimaryAssetType: 'AthenaPickaxe', PrimaryAssetName: 'Native' } },
    { objectPath: originalWID, assetClass: 'FortWeaponMeleeDualWieldItemDefinition', tags: { PrimaryAssetType: 'Weapon', PrimaryAssetName: 'NativeWID', AssetBundleData: '(Bundles=((BundleName="EquippedCosmetic",BundleAssets=(/Game/NativeMesh.NativeMesh))))' } }]);
  const data = serializeAssetBundles({ EquippedCosmetic: ['/Game/ImportedMesh.ImportedMesh'], Equipped: ['/Game/ImportedActor.ImportedActor_C'] });
  const result = patchRegistry(before, { additions: [{ templateObjectPath: template, newObjectPath: added }, { templateObjectPath: originalWID, newObjectPath: newWID, tags: { AssetBundleData: data } }] });
  const after = readRegistry(result.buffer, a => a.objectPath === newWID);
  assert.equal(after.assetCount, 4); assert.equal(after.assets[0].tags.PrimaryAssetType, 'Weapon'); assert.equal(after.assets[0].tags.PrimaryAssetName, 'ImportedWID');
  assert.equal(after.assets[0].tags.AssetBundleData, data); assert(!data.includes('NativeMesh'));
  assert(after.dependencies.some(n => n.identifier.primaryAssetType === 'Weapon' && n.identifier.objectName === 'ImportedWID'));
});
