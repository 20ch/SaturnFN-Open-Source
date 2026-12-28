'use strict';
// The two meshes share one material. Swap it on the existing item so no
// extra outfit, entitlement, mesh or replacement registry is needed.
const { Package13 } = require('../lib/package13');
const { Properties, int, property, fname, soft } = require('../properties');
const { objectPath } = require('../lib/collection');
const { text } = require('../item-definition');
const { writeInlineTexture } = require('../lib/textures');
const { portrait, carbon } = require('./art');
const { load } = require('../lib/tagged');
const { readValues } = require('../lib/tagged-values');
const assert = require('node:assert/strict');
const variants = [{ channel: 'Material', active: 'Mat1', owned: ['Mat1', 'Mat2'] }];
const root = '/Game/SaturnFN/Skeleton/';
const pathOf = name => objectPath(root + name);
const cat = Buffer.concat;
function addStyles(output, definition) {
  const copy = (from, to) => {
    const p = Package13.read(output(root + from));
    p.rename(root + from, root + to);
    p.rename(from, to);
    return p;
  };
  writeInlineTexture(copy('T_Skeleton_D', 'T_Skeleton_White_D'), output(root + 'T_Skeleton_White_D'),
    carbon(false, true), 'PF_DXT1');
  writeInlineTexture(copy('T_Skeleton', 'T_Skeleton_White'), output(root + 'T_Skeleton_White'),
    portrait(128, true), 'PF_DXT5');
  const white = copy('MI_Skeleton_Carbon', 'MI_Skeleton_White');
  white.rename(root + 'T_Skeleton_D', root + 'T_Skeleton_White_D');
  white.rename('T_Skeleton_D', 'T_Skeleton_White_D');
  white.write(output(root + 'MI_Skeleton_White'));

  const p = Package13.read(output(definition));
  const props = new Properties(p);
  if (props.entries.has('ItemVariants')) throw Error('Expected the unstyled Skeleton definition');
  const field = (...args) => property(p, ...args);
  const row = (...fields) => cat([...fields, fname(p, 'None')]);
  const array = (key, type, rows) => field(key, 'ArrayProperty',
    cat([int(rows.length), field(key, 'StructProperty', cat(rows), type)]), 'StructProperty');
  const tag = (key, name) => field(key, 'StructProperty',
    row(field('TagName', 'NameProperty', fname(p, 'Cosmetics.Variant.' + name))), 'GameplayTag');
  const ref = (key, name) => field(key, 'SoftObjectProperty', soft(p, pathOf(name)));
  const swap = row(ref('MaterialToSwap', 'MI_Skeleton_Carbon'), field('MaterialOverrideIndex', 'IntProperty', int(0)),
    ref('OverrideMaterial', 'MI_Skeleton_White'));
  const options = variants[0].owned.map((name, index) => row(
    array('VariantMaterials', 'MaterialVariants', index ? [swap] : []),
    field('bStartUnlocked', 'BoolProperty', true), field('bIsDefault', 'BoolProperty', !index),
    tag('CustomizationVariantTag', 'Property.' + name),
    field('VariantName', 'TextProperty', text(index ? 'White' : 'Carbon')),
    ref('PreviewImage', index ? 'T_Skeleton_White' : 'T_Skeleton')));
  const data = row(array('MaterialOptions', 'MaterialVariantDef', options),
    tag('VariantChannelTag', 'Channel.Material'), field('VariantChannelName', 'TextProperty', text('Style')));
  const script = '/Script/FortniteGame', kind = 'FortCosmeticMaterialVariant';
  const cls = p.assetImport(script, kind, 'Class', '/Script/CoreUObject');
  const tmpl = p.assetImport(script, 'Default__' + kind, kind, script);
  const id = p.appendExport({ cls, tmpl, outer: 1, name: kind + '_0', flags: 8 }, cat([data, int(0)]));
  p.addDependency(0, 1, id);
  const { ua, ue } = props.set('ItemVariants', 'ArrayProperty', cat([int(1), int(id)]), 'ObjectProperty')
    .finish().write(output(definition));
  const parsed = load(ua, ue), style = parsed.exports[id - 1];
  assert.equal(style.className, kind);
  const values = readValues(parsed, style);
  assert.equal(values.VariantChannelTag.TagName, 'Cosmetics.Variant.Channel.Material');
  assert.deepEqual(values.MaterialOptions.map(o => o.bIsDefault), [true, false]);
  assert.ok(values.MaterialOptions.every(o => o.bStartUnlocked));
  assert.equal(values.MaterialOptions[1].VariantMaterials[0].OverrideMaterial, pathOf('MI_Skeleton_White'));
}
module.exports = { addStyles, variants };

// Preload the alternate material for both locker preview and equipped pawn.
function styleBundles(original) {
  const materials = ['MI_Skeleton_Carbon', 'MI_Skeleton_White'].map(pathOf);
  const add = (key, paths) => [...new Set([...(original[key] || []), ...paths])];
  return { ...original, AvatarDisplay: add('AvatarDisplay', materials),
    ItemDetails: add('ItemDetails', materials), Menu: add('Menu', [pathOf('T_Skeleton_White')]),
    Equipped: add('Equipped', materials) };
}
module.exports.styleBundles = styleBundles;
