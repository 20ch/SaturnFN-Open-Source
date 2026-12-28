'use strict';
const fs = require('node:fs'), path = require('node:path');
const { Package13 } = require('./lib/package13');
const { load } = require('./lib/tagged');
const { int, fname, soft, Properties, property, renameAsset } = require('./properties');
const { text } = require('./item-definition');
const objectPath = p => p + '.' + path.posix.basename(p);
function gameplayTags(pkg, names) { return Buffer.concat([int(names.length), ...names.map(n => fname(pkg, n))]); }
function softMap(pkg, map) { return Buffer.concat([int(map.removedKeys.length), ...map.removedKeys.map(n => fname(pkg, n)), int(map.entries.length), ...map.entries.flatMap(e => [fname(pkg, e.key), soft(pkg, e.value.assetPathName)])]); }
function configureOwnedMesh(pkg, meshIndex, spec) {
  if (meshIndex < 0 || !spec.mesh || !spec.componentTags?.includes('PickaxeOwned')) throw Error('Pickaxe actor requires its owned weapon mesh component');
  const meshRef = pkg.assetImport(spec.mesh, path.posix.basename(spec.mesh), 'SkeletalMesh');
  pkg.addDependency(meshIndex, 1, meshRef);
  // Keep the source component's hard mesh and ownership tag. A generic actor's
  // component is insufficient for the native frontend preview initialization.
  new Properties(pkg, meshIndex)
    .set('SkeletalMesh', 'ObjectProperty', int(meshRef))
    .set('ComponentTags', 'ArrayProperty', gameplayTags(pkg, spec.componentTags), 'NameProperty').finish();
}
/** `seriesPath` replaces the source weapon's series, as on the cosmetic definition. */
function buildWeapons(ctx, descriptor, original, { seriesPath }) {
  const target = p => path.join(ctx.targetDir, p.replace(/^\/Game\//, ''));
  const output = p => path.join(ctx.outputDir, 'FortniteGame/Content', p.replace(/^\/Game\//, ''));
  const reports = [];
  // Its own class keeps every other harvesting weapon's CDO and callbacks intact.
  {
    const spec = descriptor.actor, pkg = Package13.read(target(spec.template)), before = load(pkg.ua, pkg.ue);
    renameAsset(pkg, '/Game/' + spec.template, spec.path);
    for (const [from, to] of Object.entries(spec.references)) renameAsset(pkg, from, to);
    const index = before.exports.findIndex(e => e.name.startsWith('Default__'));
    new Properties(pkg, index).set('WeaponCoreAnimation', 'ByteProperty', fname(pkg, 'EFortWeaponCoreAnimation::MeleeOneHand'), 'EFortWeaponCoreAnimation').finish();
    const meshIndex = before.exports.findIndex(e => e.name === 'WeaponMesh0');
    configureOwnedMesh(pkg, meshIndex, spec);
    pkg.write(output(spec.path)); reports.push({ kind: 'actor', path: spec.path, core: 'MeleeOneHand' });
  }
  {
    const spec = descriptor.ability, pkg = Package13.read(target(spec.template));
    renameAsset(pkg, '/Game/' + spec.template, spec.path);
    renameAsset(pkg, spec.templateMontage, spec.montage);
    pkg.write(output(spec.path)); reports.push({ kind: 'ability', path: spec.path, montage: spec.montage });
  }
  {
    const spec = descriptor.stance, pkg = Package13.read(target(spec.template)), parsed = load(pkg.ua, pkg.ue), e = parsed.exports[0];
    renameAsset(pkg, '/Game/' + spec.template, spec.path);
    const additions = Buffer.concat(Object.entries(spec.swimmingOverrides).map(([name, value]) => {
      const ref = pkg.assetImport(value.path, path.posix.basename(value.path), value.class);
      pkg.addDependency(0, 1, ref); return property(pkg, name, 'ObjectProperty', int(ref));
    }));
    const edits = e.props.filter(p => /^(Male|Female)AnimAsset$/.test(p.name)).map(p => {
      const header = Buffer.from(parsed.body.subarray(p.start, p.valueAt)); header.writeInt32LE(p.size + additions.length, 16);
      return { start: p.start - e.offset, end: p.valueAt + p.size - e.offset, data: Buffer.concat([header, additions, parsed.body.subarray(p.valueAt, p.valueAt + p.size)]) };
    }).sort((a, b) => a.start - b.start);
    const old = pkg.exportData(0), chunks = []; let at = 0;
    for (const edit of edits) { chunks.push(old.subarray(at, edit.start), edit.data); at = edit.end; }
    chunks.push(old.subarray(at)); pkg.replaceExport(0, Buffer.concat(chunks)); pkg.write(output(spec.path));
    reports.push({ kind: 'stance', path: spec.path });
  }
  {
    const spec = descriptor.weapon, pkg = Package13.read(target(spec.template)), parsed = load(pkg.ua, pkg.ue), editor = new Properties(pkg);
    if (parsed.exports[0].className !== 'FortWeaponMeleeDualWieldItemDefinition') throw Error('Leviathan requires a matching dual-wield definition template class');
    renameAsset(pkg, '/Game/' + spec.template, spec.path);
    const enumTypes = { Rarity: 'EFortRarity', ItemType: 'EFortItemType', FilterOverride: 'EFortInventoryFilter' };
    const preserveStructs = new Set(['WeaponStatHandle', 'MiniMapIconBrush', 'LootLevelData']);
    // Drop template-only offhand meshes and particle presets before applying the source CDO values.
    for (const name of [...editor.entries.keys()]) if (!(name in original) && !preserveStructs.has(name)) editor.remove(name);
    for (const [name, value] of Object.entries(original)) {
      if (name === 'AnimClass') { editor.set(name, 'SoftObjectProperty', soft(pkg, 'None')); continue; }
      if (value && typeof value === 'object' && 'assetPathName' in value) editor.set(name, 'SoftObjectProperty', soft(pkg, value.assetPathName));
      else if (value && typeof value === 'object' && Array.isArray(value.entries)) editor.set(name, 'MapProperty', softMap(pkg, value), ['ByteProperty', 'SoftObjectProperty']);
      else if (name === 'Series') {
        const ref = pkg.assetImport(seriesPath, path.posix.basename(seriesPath), 'FortItemSeriesDefinition', '/Script/FortniteGame');
        pkg.addDependency(0, 1, ref); editor.set(name, 'ObjectProperty', int(ref));
      } else if (preserveStructs.has(name)) continue;
      else if (name === 'DisplayName') editor.set(name, 'TextProperty', text(value));
      else if (['AnalyticTags', 'PlayerGrantedGameplayTags', 'GameplayTags'].includes(name)) editor.set(name, 'StructProperty', gameplayTags(pkg, value), 'GameplayTagContainer');
      else if (name === 'ActualAnalyticFNames') editor.set(name, 'ArrayProperty', gameplayTags(pkg, value), 'NameProperty');
      else if (enumTypes[name]) editor.set(name, 'EnumProperty', fname(pkg, value), enumTypes[name]);
      else if (name === 'TriggerType') editor.set(name, 'ByteProperty', fname(pkg, value), 'EFortWeaponTriggerType');
      else if (/^b[A-Z]/.test(name)) editor.set(name, 'BoolProperty', !!value);
      else if (typeof value === 'string') editor.set(name, 'NameProperty', fname(pkg, value));
      else if (typeof value === 'boolean') editor.set(name, 'BoolProperty', value);
      else if (typeof value === 'number') editor.set(name, /MinLevel$/.test(name) ? 'IntProperty' : 'FloatProperty', /MinLevel$/.test(name) ? int(value) : require('./properties').float(value));
      else throw Error('Unimplemented weapon property ' + name);
    }
    editor.set('WeaponMeshOffhandOverride', 'SoftObjectProperty', soft(pkg, 'None'));
    editor.finish(); pkg.write(output(spec.path));
    reports.push({ kind: 'weapon', path: spec.path, class: parsed.exports[0].className, sourceProperties: Object.keys(original).length, unsupported: ['17.40 HighTower_Tapas_Axe_AnimBP (mesh return/glow logic)'] });
  }
  return reports;
}
module.exports = { buildWeapons, configureOwnedMesh, gameplayTags, softMap, objectPath };
