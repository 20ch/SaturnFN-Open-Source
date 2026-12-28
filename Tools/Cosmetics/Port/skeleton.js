'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Package13 } = require('./lib/package13');
const { Properties, int, soft, renameAsset } = require('./properties');
const { openCollection } = require('./emote');
const { readDependencies } = require('./outfit43');
const { TEMPLATES } = require('./skin');
const { serializeAssetBundles } = require('./asset-registry');
const { objectPath, nslocText, writeRegistry, write } = require('./lib/collection');
const { SHARED } = require('./lib/layers');
const { text, addLocalization } = require('./item-definition');
const { referencePose, writeMesh } = require('./skeleton/mesh');
const { addStyles, variants, styleBundles } = require('./skeleton/styles');
const { buildArt } = require('./skeleton/art');

const root = '/Game/SaturnFN/Skeleton/';
const hero = '/Game/Athena/Heroes/HID_SaturnFN_Skeleton';
const specialization = '/Game/Athena/Heroes/Specializations/HS_SaturnFN_Skeleton';
const parts = [
  { type: 'Head', part: '/Game/Athena/Heroes/Meshes/Heads/M_Med_Soldier_Head_01_ATH',
    mesh: '/Game/Characters/Player/Male/Medium/Heads/M_MED_CAU_Jonesy_Head_01/Meshes/M_MED_CAU_Jonesy_Head_03' },
  { type: 'Body', part: '/Game/Athena/Heroes/Meshes/Bodies/CP_005_Athena_Body',
    mesh: '/Game/Characters/Player/Male/Medium/Bodies/M_Med_Soldier_04/Meshes/SK_M_Med_Soldier_04' },
].map(p => ({ ...p, target: root + 'CP_Skeleton_' + p.type, model: root + 'SK_Skeleton_' + p.type }));

function models(ctx, clone, output, material) {
  const meshes = parts.map(p => clone(p.mesh, p.model));
  const [head, body] = meshes.map(pkg => referencePose(new Properties(pkg)).bones);
  const joint = bones => bones.find(b => b.name === 'head').pose;
  if (joint(head).some((v, i) => Math.abs(v - joint(body)[i]) > .01)) throw Error('Head joint mismatch');
  write(path.join(ctx.workDir, 'bones.json'), JSON.stringify(body));
  execFileSync('uv', ['run', '--no-project', path.join(__dirname, 'skeleton/model.py'), ctx.workDir], { stdio: 'inherit' });
  const lods = [0, 1, 2, 3].map(i => JSON.parse(fs.readFileSync(path.join(ctx.workDir, 'lod' + i + '.json'))));
  const report = {};
  for (const [i, part] of parts.entries()) {
    report[part.type] = writeMesh(meshes[i], lods.map(lod => lod[part.type]), material, output(part.model));
    const pkg = clone(part.part, part.target);
    const data = new Properties(pkg, 0);
    for (const name of ['SkinColorSwatch', 'HairColorSwatch', 'CapMorphTargets', 'HelmetMorphTargets', 'HatMorphTargets'])
      data.remove(name);
    data.finish();
    const props = new Properties(pkg, 1);
    props.remove('MaterialOverrides').remove('MaterialOverrideFlags');
    props.set('SkeletalMesh', 'SoftObjectProperty', soft(pkg, objectPath(part.model)));
    props.finish().write(output(part.target));
  }
  return report;
}

function build(ctx) {
  const { descriptor, tools } = ctx, { skin } = descriptor;
  const { base, series } = openCollection(ctx), { availablePackages } = readDependencies(descriptor);
  const file = asset => asset.replace(/^\/Game\//, 'FortniteGame/Content/');
  if (!availablePackages.has(file(series.path) + '.uasset')) throw Error('Missing SaturnFN series');
  const output = asset => path.join(ctx.outputDir, file(asset));
  const clone = (source, dest) => {
    const pkg = new Package13(tools.readTarget(source + '.uasset'), tools.readTarget(source + '.uexp'));
    // Sibling materials and skeletons often share the export's prefix. Keep their paths intact.
    pkg.rename(source, dest);
    pkg.rename(path.basename(source), path.basename(dest));
    return pkg;
  };
  const { small, large, material } = buildArt(clone, output, root);
  const meshes = models(ctx, clone, output, material);
  const definition = '/Game/Athena/Items/Cosmetics/Characters/' + skin.id;
  const display = { namespace: 'SaturnFN', key: skin.id + '_Name', source: skin.name.en };
  const description = { namespace: 'SaturnFN', key: skin.id + '_Description', source: skin.description.en };
  const icons = { small: objectPath(small), large: objectPath(large) };
  const partObjects = parts.map(p => objectPath(p.target));
  const softArray = (pkg, paths) => Buffer.concat([int(paths.length), ...paths.map(p => soft(pkg, p))]);
  const spec = clone('/Game/Athena/Heroes/Specializations/HS_005_Athena_Commando_M', specialization);
  new Properties(spec).set('CharacterParts', 'ArrayProperty', softArray(spec, partObjects), 'SoftObjectProperty')
    .finish().write(output(specialization));

  // Keep the native pawn, attributes, mesh physics, attachment sockets and movement defaults.
  const nativeHero = '/Game/Athena/Heroes/HID_005_Athena_Commando_M';
  const hid = clone(nativeHero, hero);
  const cid = clone('/Game/Athena/Items/Cosmetics/Characters/CID_005_Athena_Commando_M_Default', definition);
  renameAsset(cid, nativeHero, hero);
  for (const [pkg, dest] of [[hid, hero], [cid, definition]]) {
    const props = new Properties(pkg);
    props.set('DisplayName', 'TextProperty', text(display)).set('Description', 'TextProperty', text(description));
    props.set('SmallPreviewImage', 'SoftObjectProperty', soft(pkg, icons.small));
    props.set('LargePreviewImage', 'SoftObjectProperty', soft(pkg, icons.large));
    if (pkg === hid) {
      props.set('Specializations', 'ArrayProperty', softArray(pkg, [objectPath(specialization)]), 'SoftObjectProperty');
    } else {
      const ref = pkg.assetImport(series.path, series.id, 'FortItemSeriesDefinition', '/Script/FortniteGame');
      pkg.addDependency(0, 1, ref);
      props.set('Series', 'ObjectProperty', int(ref)).remove('GameplayTags');
    }
    props.finish().write(output(dest));
  }
  addStyles(output, definition);
  for (const lang of ['fr', 'en']) {
    const loc = SHARED.text(lang);
    write(path.join(ctx.outputDir, loc), addLocalization(base.files.get(loc), [
      { ...display, value: skin.name[lang] }, { ...description, value: skin.description[lang] },
    ]).buffer);
  }
  const avatar = [objectPath(specialization)];
  const bundles = serializeAssetBundles({ AvatarDisplay: avatar, ItemDetails: avatar, Menu: Object.values(icons) });
  const styled = serializeAssetBundles(styleBundles({ AvatarDisplay: avatar, ItemDetails: avatar, Menu: Object.values(icons) }));
  const row = (template, asset, tags) => ({ templateObjectPath: objectPath(template), newObjectPath: objectPath(asset), tags });
  const item = (type, persist) => ({ PrimaryAssetType: type, ItemType: type, DisplayName: nslocText(display),
    bNeverPersisted: persist ? 'False' : 'True', AssetBundleData: bundles });
  const registry = writeRegistry(ctx, base, {
    additions: [
      row(TEMPLATES.character, definition, { ...item('AthenaCharacter', true), AssetBundleData: styled }),
      row(TEMPLATES.hero, hero, item('Hero', false)),
      row(TEMPLATES.specialization, specialization, { AssetBundleData: serializeAssetBundles({ Server: partObjects, AvatarDisplay: partObjects }) }),
      ...parts.map(p => row(TEMPLATES.part, p.target, { CharacterPartType: p.type, SkeletalMesh: objectPath(p.model),
        GenderPermitted: 'Male', BodyTypesPermitted: 'Medium' })),
    ],
    dependencies: [
      { packageName: definition, hard: [hero, series.path], soft: [small, large] },
      { packageName: hero, soft: [specialization, small, large] },
      { packageName: specialization, soft: parts.map(p => p.target) },
      ...parts.map(p => ({ packageName: p.target, soft: [p.model] })),
    ],
  });
  const cosmeticManifest = { schemaVersion: 1, cosmetics: [{
    templateId: 'AthenaCharacter:' + skin.id, path: objectPath(definition), name: skin.name, description: skin.description,
    rarity: 'Epic', series: { id: series.id, path: objectPath(series.path), name: { fr: series.name.fr, en: series.name.en } },
    variants, icon: icons.small, icons,
  }] };
  write(path.join(ctx.workDir, 'cosmetic-manifest.json'), JSON.stringify(cosmeticManifest, null, 2) + '\n');
  return { cosmeticManifest, availablePackages, shippedFiles: new Set(base.files.keys()), report: { meshes, registry } };
}
module.exports = { build };
