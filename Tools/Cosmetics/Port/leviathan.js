'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { Package13 } = require('./lib/package13'), { load } = require('./lib/tagged');
const { parsePackage } = require('./lib/zen');
const { int, float, fname, Properties, renameAsset } = require('./properties');
const items = require('./item-definition'), { patchRegistry, readWeaponBundleProperties, weaponAssetBundles, serializeAssetBundles, readAssetBundles } = require('./asset-registry');
const { texture, material } = require('./art'), { buildWeapons } = require('./weapons'), { buildSounds } = require('./sounds');
const { readSeries, seriesTemplates, seriesText, buildSeries } = require('./series');
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const object = p => p + '.' + path.posix.basename(p);
function write(file, buffer) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, buffer); }
/** The pickaxe montages' own notifies: the equip sound (a native 13.40 SoundCue the catalog does not hold) and, on the
 *  equip montage, the emote retargeting state its 13.40 template has no export for. */
function montageOptions(meta) {
  if (meta.name.includes('Harvesting_Combo')) return {};
  const cue = meta.names.find(n => n.endsWith('/Player_Equip_Melee_Cue'));
  const options = { imports: [{ source: meta.exportProperties.AnimNotify_PlaySound_C_1.Sound, path: cue, name: 'Player_Equip_Melee_Cue', className: 'SoundCue' }] };
  if (meta.name === 'Tapas1H_Pickaxe_Equip_CMM_M') options.appendExports = [{ source: 'FortAnimNotifyState_EmoteRetargeting_1', className: 'FortAnimNotifyState_EmoteRetargeting', classPackage: '/Script/FortniteGame' }];
  return options;
}
async function build(ctx) {
  const d = ctx.descriptor, source = p => path.join(ctx.sourceDir, p), target = p => path.join(ctx.targetDir, p);
  const output = p => path.join(ctx.outputDir, 'FortniteGame/Content', p.replace(/^\/Game\//, ''));
  const report = { stages: {}, compatibility: [
    'Original 17.40 D/N/S/E/FX texture mip payloads; native13 cooked emissive/panning material permutation.',
    'Native13 Niagara adapters at original Historian paths; these are not the original17 GPU shaders or Niagara simulation.',
    'Original17 HighTower_Tapas mesh AnimBP and built-in emote are not ported; static runic glow and native compatible FX are used.',
    'Original17 FortBlendBehaviorAnimMetaData omitted because its class is absent13; original motion tracks/timing preserved.',
  ] };
  // Every ported item belongs to SaturnFN's own series, never to its original one.
  const series = readSeries(d.item.series);
  const sourcePackages = [d.item.source, d.weapon.source, d.mesh.source,
    ...d.textures.map(t => t.source), d.animations.skeleton,
    'Animation/Game/MainPlayer/Combat/Melee/DualWield/Crouch_DualWield_Pose_Hold',
    'Animation/Game/MainPlayer/Combat/Melee/OneHanded/Ethereal/Ethereal_Pickaxe_Bounce_CMF'];
  const targetPackages = [d.item.template, ...seriesTemplates(series), d.mesh.template, d.material.template,
    ...d.textures.map(t => t.template), d.weapon.template, d.actor.template, d.ability.template, d.stance.template,
    d.animations.skeleton, d.animations.normalTemplate, d.animations.additiveTemplate, d.animations.comboTemplate, d.animations.equipTemplate,
    ...d.audio.groups.flatMap(g => [g.templateWave, g.templateCue]), ...d.effects.systems.map(e => e.template)];
  console.log('Extracting original source and native template packages');
  ctx.extractSource(new RegExp('Content/(?:' + [...new Set(sourcePackages)].map(escape).join('|') + ')\\.(uasset|uexp|ubulk|uptnl)$', 'i'));
  ctx.extractSource(new RegExp('Content/(?:' + escape(d.animations.sourceDirectory) + '|' + escape(d.audio.sourceDirectory) + ')/', 'i'));
  ctx.extractTarget(new RegExp('Content/(?:' + [...new Set(targetPackages)].map(escape).join('|') + ')\\.(uasset|uexp|ubulk|uptnl)$', 'i'));
  for (const p of targetPackages) if (!fs.existsSync(target(p + '.uasset'))) throw Error('Missing target template: ' + p);
  const definition = items.readSourceAsset(source(d.item.source + '.uasset'));
  const weapon = items.readSourceAsset(source(d.weapon.source + '.uasset'));
  const texts = [definition.properties.DisplayName, definition.properties.Description, definition.properties.ShortDescription];
  const languages = {}, localizationProof = {};
  for (const language of ['en', 'fr']) {
    const sourcePath = `FortniteGame/Content/Localization/${d.item.sourceLocalizationTarget}/${language}/${d.item.sourceLocalizationTarget}.locres`;
    const src = ctx.tools.readSource(sourcePath), table = items.readLocalization(src);
    const nativePath = `FortniteGame/Content/Localization/Fortnite/${language}/Fortnite.locres`;
    const merged = items.mergeLocalization(ctx.tools.readTarget(nativePath), src, texts);
    const own = items.addLocalization(merged.buffer, [{ ...seriesText(series), value: series.name[language] }]);
    write(path.join(ctx.outputDir, nativePath), own.buffer);
    languages[language] = t => { const entry = table.get((t.namespace || '') + '\0' + t.key); if (!entry) throw Error('Missing authentic localization ' + t.key); return entry.value; };
    localizationProof[language] = { file: sourcePath, entries: merged.added };
  }
  console.log('Converting original mesh, sockets and full-resolution textures');
  const scratch = path.join(ctx.workDir, 'converted-mesh');
  report.stages.mesh = ctx.tools.mesh.convertSkeletalMesh({ templateBase: target(d.mesh.template), sourceAsset: source(d.mesh.source + '.uasset'), sourceBulk: source(d.mesh.source + '.ubulk'), outBase: scratch, sourceNativeOffset: d.source.nativeMeshOffset });
  {
    const pkg = Package13.read(scratch), before = load(pkg.ua, pkg.ue), oldPath = '/Game/' + d.mesh.template, newPath = '/Game/' + d.mesh.source;
    // The native template uses an FName numeric suffix, not a literal full name-map string.
    pkg.ua.writeInt32LE(pkg.nameIndex(path.posix.basename(d.mesh.source)), before.exports[0].at + 16);
    pkg.ua.writeInt32LE(0, before.exports[0].at + 20);
    pkg.names = pkg.names.map(n => n === oldPath.replace(/_17$/, '') ? newPath : n);
    // Package and object import names can also carry the FName numeric suffix.
    // Change their explicit table fields, rather than searching arbitrary native bytes.
    for (const [i, imp] of before.imports.entries()) {
      let replacement;
      if (imp.name === '/Game/Weapons/FORT_Melee/Pickaxe_17/Materials/MI_Pickaxe_17') replacement = d.mesh.material;
      if (imp.className === 'MaterialInstanceConstant' && imp.name === 'MI_Pickaxe_17') replacement = path.posix.basename(d.mesh.material);
      if (replacement) {
        pkg.ua.writeInt32LE(pkg.nameIndex(replacement), before.summary.importOffset + i * 28 + 20);
        pkg.ua.writeInt32LE(0, before.summary.importOffset + i * 28 + 24);
      }
    }
    const src = fs.readFileSync(source(d.mesh.source + '.uasset')), z = parsePackage(src), maps = require('./lib/usmap').read();
    const sockets = z.exports.filter(e => e.className.endsWith('.SkeletalMeshSocket'));
    const targetSockets = before.exports.map((e, i) => ({ e, i })).filter(x => x.e.className === 'SkeletalMeshSocket');
    sockets.forEach((socket, i) => {
      const values = items.readSourceProperties(src, z.names, socket.dataOffset, 'SkeletalMeshSocket', maps).properties;
      const editor = new Properties(pkg, targetSockets[i].i);
      for (const key of [...editor.entries.keys()]) editor.remove(key);
      for (const [key, value] of Object.entries(values)) {
        if (typeof value === 'string') editor.set(key, 'NameProperty', fname(pkg, value));
        else if (value && 'x' in value) editor.set(key, 'StructProperty', Buffer.concat([float(value.x), float(value.y), float(value.z)]), /Rotation/.test(key) ? 'Rotator' : 'Vector');
        else if (typeof value === 'boolean') editor.set(key, 'BoolProperty', value);
      }
      editor.finish();
    });
    const root = new Properties(pkg).set('PhysicsAsset', 'ObjectProperty', int(0));
    root.set('Sockets', 'ArrayProperty', Buffer.concat([int(sockets.length), ...targetSockets.slice(0, sockets.length).map(s => int(s.i + 1))]), 'ObjectProperty').finish();
    pkg.write(output(d.mesh.source)); report.stages.mesh.sockets = sockets.length;
  }
  report.stages.textures = d.textures.map(t => texture({ templateBase: target(t.template), sourceAsset: source(t.source + '.uasset'), sourcePath: '/Game/' + t.source, outBase: output(t.source), format: t.format, srgb: t.srgb }));
  report.stages.material = material({ ...d.material, targetPath: d.material.path, templateBase: target(d.material.template), outBase: output(d.material.path) });
  report.stages.effects = d.effects.systems.map(effect => {
    ctx.tools.cloneAsset({ templateBase: target(effect.template), outBase: output(effect.path), replacements: [['/Game/' + effect.template, '/Game/' + effect.path], [path.posix.basename(effect.template), path.posix.basename(effect.path)]], relocateBulk: false });
    return { path: '/Game/' + effect.path, native13Template: effect.template, adaptation: true };
  });
  console.log('Decoding ACL and writing native animation sequences and montages');
  const metadata = ctx.tools.metadata.animationMetadata({ assetDirectories: [source(d.animations.sourceDirectory)], skeletonFile: source(d.animations.skeleton + '.uasset'), outputFile: path.join(ctx.workDir, 'animation-metadata.json') });
  const bone = ctx.tools.skeletons.compareSkeletons({ targetBase: target(d.animations.skeleton), sourceSkeleton: metadata.skeleton, sourceSkeletonFile: source(d.animations.skeleton + '.uasset'), metadata: metadata.animations, outDir: path.join(ctx.workDir, 'skeleton-check') });
  const decoded = path.join(ctx.workDir, 'decoded-acl');
  report.stages.acl = ctx.tools.decodeAnimations(metadata.animations, decoded);
  report.stages.animations = metadata.animations.filter(m => m.className.endsWith('.AnimSequence')).map(m => ctx.tools.animations.convertSequence(m, path.join(decoded, m.name + '.acld'), output(m.path), { boneRemap: bone.boneRemap, templateBase: target(m.properties.AdditiveAnimType ? d.animations.additiveTemplate : d.animations.normalTemplate) }));
  report.stages.montages = [];
  for (const [name, template] of [['Sythe_Pickaxe_Harvesting_Combo_CMM_M', d.animations.comboTemplate], ['Tapas1H_Pickaxe_Equip_CMM_M', d.animations.equipTemplate]]) {
    const meta = metadata.animations.find(m => m.name === name);
    const result = ctx.tools.montages.encodeMontage(meta, target(template), output(meta.path), { metadata: metadata.animations, catalogRoots: [ctx.sourceDir], ...montageOptions(meta) });
    report.stages.montages.push({ name, importsResolved: Object.keys(result.resolved).length });
  }
  console.log('Building own audio cues, weapon, actor, ability and cosmetic definition');
  report.stages.audio = buildSounds(ctx, d.audio);
  report.stages.series = buildSeries(series, { target, output });
  report.stages.weapon = buildWeapons(ctx, d, weapon.properties, { seriesPath: series.path });
  const itemPath = '/Game/' + d.item.source, seriesPath = series.path;
  const icon = '/Game/UI/Foundation/Textures/Icons/Weapons/Items/T-Icon-Pickaxes-HistorianPickaxe';
  items.buildDefinition({ templateBase: target(d.item.template), sourceMetadata: definition, outBase: output(d.item.source), packagePath: itemPath, weaponPath: d.weapon.path, seriesPath, iconSmall: object(icon), iconLarge: object(icon + '-L'), omittedTags: d.item.omittedTags });
  // The frontend asks AssetManager to load Weapon:<WID> bundles before it
  // unhides the actor. Registering AthenaPickaxe alone permits direct loads
  // but leaves that async request empty, so the locker preview stays hidden.
  const cookedWeapon = output(d.weapon.path);
  const bundles = weaponAssetBundles(readWeaponBundleProperties(fs.readFileSync(cookedWeapon + '.uasset'), fs.readFileSync(cookedWeapon + '.uexp')));
  const bundleData = serializeAssetBundles(bundles), bundleAssets = [...new Set(Object.values(bundles).flat())];
  if (JSON.stringify(readAssetBundles(bundleData)) !== JSON.stringify(bundles)) throw Error('Weapon AssetBundleData roundtrip failed');
  const nativeAssets = new Set([...ctx.tools.targetCatalog().keys()].map(p => p.toLowerCase()));
  const bundlePackage = p => p.slice(0, p.lastIndexOf('.'));
  const missingBundleAssets = bundleAssets.filter(asset => {
    const packagePath = bundlePackage(asset), file = packagePath.replace(/^\/Game\//, 'FortniteGame/Content/').replace(/^\/Engine\//, 'Engine/Content/') + '.uasset';
    return !fs.existsSync(path.join(ctx.outputDir, file)) && !nativeAssets.has(file.toLowerCase());
  });
  if (missingBundleAssets.length) throw Error('Weapon bundle contains unavailable assets: ' + missingBundleAssets.join(', '));
  report.stages.weaponBundles = { primaryAssetId: 'Weapon:' + path.posix.basename(d.weapon.path), bundles, validatedAssets: bundleAssets.length };
  const registered = patchRegistry(ctx.tools.readTarget('FortniteGame/AssetRegistry.bin'), {
    additions: [{ templateObjectPath: object('/Game/' + d.item.template), newObjectPath: object(itemPath), tags: {
      DisplayName: `NSLOCTEXT("${definition.properties.DisplayName.namespace}", "${definition.properties.DisplayName.key}", "${definition.properties.DisplayName.source}")`, PrimaryAssetType: 'AthenaPickaxe', PrimaryAssetName: d.id,
    } }, { templateObjectPath: object('/Game/' + d.weapon.template), newObjectPath: object(d.weapon.path), tags: {
      PrimaryAssetType: 'Weapon', PrimaryAssetName: path.posix.basename(d.weapon.path), AssetBundleData: bundleData,
    } }], dependencies: [
      { packageName: itemPath, hard: [d.weapon.path, seriesPath] },
      { packageName: d.weapon.path, hard: bundles.Equipped.map(bundlePackage), soft: [...new Set([...bundles.EquippedCosmetic, ...bundles.DroppedItem].map(bundlePackage))] },
    ],
  });
  write(path.join(ctx.outputDir, 'FortniteGame/AssetRegistry.bin'), registered.buffer); report.stages.registry = registered.report;
  const localized = t => Object.fromEntries(['en', 'fr'].map(l => [l, languages[l](t)]));
  const cosmeticManifest = { schemaVersion: 1, cosmetics: [{ templateId: 'AthenaPickaxe:' + d.id, path: object(itemPath), name: localized(definition.properties.DisplayName), description: localized(definition.properties.Description), rarity: definition.properties.Rarity.split('::').pop(), series: { id: series.id, path: object(seriesPath), name: { en: series.name.en, fr: series.name.fr } }, icon: object(icon), icons: { small: object(icon), large: object(icon + '-L') }, variants: [], source: { build: `Fortnite ${d.source.version} CL-${d.source.changelist}`, localization: localizationProof, compatibility: report.compatibility } }] };
  write(path.join(ctx.workDir, 'cosmetic-manifest.json'), Buffer.from(JSON.stringify(cosmeticManifest, null, 2) + '\n'));
  write(path.join(ctx.workDir, 'conversion-report.json'), Buffer.from(JSON.stringify(report, null, 2) + '\n'));
  return { cosmeticManifest, report };
}
module.exports = { build, montageOptions };
