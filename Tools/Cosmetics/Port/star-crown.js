'use strict';
const path = require('node:path');
const { Package13 } = require('./lib/package13');
const { Properties, int, soft, renameAsset } = require('./properties');
const { openCollection } = require('./emote');
const { readDependencies } = require('./outfit43');
const { objectPath, nslocText, writeRegistry, write, LANGUAGES } = require('./lib/collection');
const { SHARED } = require('./lib/layers');
const { text, addLocalization } = require('./item-definition');
const { readWeaponBundleProperties, weaponAssetBundles, serializeAssetBundles } = require('./asset-registry');
const { mips, writeInlineTexture } = require('./lib/textures');
const { decodeDxt1, encodeDxt1 } = require('./lib/dxt');

const items = '/Game/Athena/Items/';
const pickaxes = items + 'Cosmetics/Pickaxes/';
const harvest = items + 'Weapons/WID_Harvest_Pickaxe_';
const template = pickaxes + 'Pickaxe_ID_376_FNCS';
const original = harvest + 'FNCS';
const galaxy = harvest + 'Celestial';
const packageOf = ref => ref.split('.')[0];
const fileOf = asset => asset.replace(/^\/Game\//, 'FortniteGame/Content/');

// Bake a star field into the two locker thumbnails. BC3 stores alpha separately,
// so the silhouette and antialiased edges survive the RGB pass unchanged.
function starField(blocks, size) {
  const colors = Buffer.alloc(size * size / 2);
  for (let i = 0; i < blocks.length; i += 16) blocks.copy(colors, i / 2, i + 8, i + 16);
  const rgba = decodeDxt1(colors, size, size);
  const clamp = v => Math.max(0, Math.min(255, Math.round(v)));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4, u = x / size, v = y / size;
    const light = (rgba[i] + rgba[i+1] * 2 + rgba[i+2]) / 1020;
    const band = Math.sin(24*u + 15*v + 2*Math.sin(21*v) + Math.sin(39*u));
    const mist = .5 + .32*band + .18*Math.cos(43*v - 18*u);
    const blue = .5 + .5*Math.sin(12*u - 14*v + band);
    const hash = Math.sin(x*12.9898 + y*78.233)*43758.5453;
    const star = hash - Math.floor(hash) > 1 - 2.5/size ? 210 : 0;
    const shine = 255 * light ** 4 + star;
    const glow = (.4 + .8*light) * (.32 + .68*mist);
    rgba[i] = clamp(shine + (185 - 135*blue)*glow);
    rgba[i+1] = clamp(shine + (45 + 115*blue)*glow);
    rgba[i+2] = clamp(shine + 60*light + 245*glow);
  }
  const rgb = encodeDxt1(rgba, size, size), result = Buffer.from(blocks);
  for (let i = 0; i < result.length; i += 16) rgb.copy(result, i + 8, i / 2, i / 2 + 8);
  return result;
}

function build(ctx) {
  const { descriptor: d, tools } = ctx;
  const { base, series } = openCollection(ctx), { availablePackages } = readDependencies(d);
  if (!availablePackages.has(fileOf(series.path) + '.uasset')) throw Error('Missing SaturnFN series');
  const output = asset => path.join(ctx.outputDir, fileOf(asset));
  const read = (asset, ext) => tools.readTarget(asset + ext);
  const clone = (source, dest) => renameAsset(new Package13(read(source, '.uasset'), read(source, '.uexp')), source, dest);
  const item = pickaxes + d.id, wid = harvest + 'SaturnFN_StarCrown';
  const display = { namespace: 'SaturnFN', key: d.id + '_Name', source: d.name.en };
  const description = { namespace: 'SaturnFN', key: d.id + '_Description', source: d.description.en };

  // Keep the FNCS framing, model and sounds. The client already has the compiled
  // Celestial shader and effects. Only the new definition refers to this combination.
  const native = readWeaponBundleProperties(read(galaxy, '.uasset'), read(galaxy, '.uexp'));
  const materials = native.WeaponMaterialOverrides;
  if (materials?.length !== 1 || !materials[0].assetPathName.endsWith('.MI_FORT_Melee_Pick_Celestial'))
    throw Error('Expected the single native Galaxy material');
  const weapon = clone(original, wid), props = new Properties(weapon);
  props.set('WeaponMaterialOverrides', 'ArrayProperty',
    Buffer.concat([int(1), soft(weapon, materials[0].assetPathName)]), 'SoftObjectProperty');
  for (const key of ['IdleEffect', 'SwingEffect', 'AnimTrails'])
    props.set(key, 'SoftObjectProperty', soft(weapon, native[key].assetPathName));
  props.set('DisplayName', 'TextProperty', text(display));

  const icons = {};
  for (const [kind, suffix, size] of [['Small', '', 128], ['Large', '-L', 512]]) {
    const source = '/Game/UI/Foundation/Textures/Icons/Weapons/Items/T-Icon-Pickaxes-FNCSPickaxe' + suffix;
    const dest = '/Game/SaturnFN/StarCrown/T_StarCrown' + suffix;
    const icon = clone(source, dest), { loaded, e } = new Properties(icon);
    const [mip] = mips(loaded.body, e.propsEnd, e.offset + e.size, 'PF_DXT5').list;
    if (!mip.inlineAt || mip.x !== size || mip.y !== size || mip.size !== size*size) throw Error('Unexpected icon layout');
    const pixels = loaded.body.subarray(mip.inlineAt, mip.inlineAt + mip.size);
    writeInlineTexture(icon, output(dest), starField(pixels, size), 'PF_DXT5');
    icons[kind.toLowerCase()] = objectPath(dest);
    props.set(kind + 'PreviewImage', 'SoftObjectProperty', soft(weapon, objectPath(dest)));
  }
  const { ua, ue } = props.finish().write(output(wid));
  const bundles = weaponAssetBundles(readWeaponBundleProperties(ua, ue));
  for (const ref of bundles.EquippedCosmetic) {
    if (!tools.hasTarget(packageOf(ref) + '.uasset')) throw Error('Missing cosmetic dependency ' + ref);
  }

  const definition = renameAsset(clone(template, item), original, wid);
  const ref = definition.assetImport(series.path, series.id, 'FortItemSeriesDefinition', '/Script/FortniteGame');
  definition.addDependency(0, 1, ref);
  new Properties(definition).remove('GameplayTags')
    .set('DisplayName', 'TextProperty', text(display)).set('Description', 'TextProperty', text(description))
    .set('Series', 'ObjectProperty', int(ref)).finish().write(output(item));
  for (const lang of LANGUAGES) {
    const loc = SHARED.text(lang);
    write(path.join(ctx.outputDir, loc), addLocalization(base.files.get(loc), [
      { ...display, value: d.name[lang] }, { ...description, value: d.description[lang] },
    ]).buffer);
  }
  const registry = writeRegistry(ctx, base, {
    additions: [
      { templateObjectPath: objectPath(template), newObjectPath: objectPath(item), tags: { DisplayName: nslocText(display) } },
      { templateObjectPath: objectPath(original), newObjectPath: objectPath(wid),
        tags: { DisplayName: nslocText(display), AssetBundleData: serializeAssetBundles(bundles) } },
    ],
    dependencies: [
      { packageName: item, hard: [wid, series.path] },
      { packageName: wid, hard: bundles.Equipped.map(packageOf),
        soft: [...bundles.EquippedCosmetic, ...bundles.DroppedItem, ...Object.values(icons)].map(packageOf) },
    ],
  });
  const cosmeticManifest = { schemaVersion: 1, cosmetics: [{
    templateId: 'AthenaPickaxe:' + d.id, path: objectPath(item), name: d.name, description: d.description,
    series: { id: series.id, path: objectPath(series.path), name: { fr: series.name.fr, en: series.name.en } },
    rarity: 'Epic', variants: [], icon: icons.small, icons,
  }] };
  write(path.join(ctx.workDir, 'cosmetic-manifest.json'), JSON.stringify(cosmeticManifest, null, 2) + '\n');
  return { cosmeticManifest, availablePackages, shippedFiles: new Set(base.files.keys()), report: { bundles, registry } };
}

module.exports = { build, starField };
