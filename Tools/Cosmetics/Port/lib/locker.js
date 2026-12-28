'use strict';
const fs = require('node:fs'), path = require('node:path');
const { Package13 } = require('./package13');
const { objectPath } = require('./tagged-values');
const { Properties, fname } = require('../properties');
const { text } = require('../item-definition');
const { readSeries } = require('../series');

const DEFINITION = /^FortniteGame\/Content\/Athena\/Items\/Cosmetics\/(?:Characters|Dances)\/[\w-]+\.(?:uasset|uexp)$/;
const CLASSES = new Set(['AthenaCharacterItemDefinition', 'AthenaDanceItemDefinition']);
// The locker sorts by rarity. Native 13.40 outfits and dances use Common through Legendary.
// Mythic gives the series its own sort group while the shop keeps the source rarity for pricing.
const LOCKER_RARITY = 'EFortRarity::Mythic';
// The shared 13.40 outfit label in Fortnite_locchunk10 ("Tenue" in French).
const OUTFIT_LABEL = text({ namespace: '', key: '9658361F4EFF6B98FF153898E58C9D52', source: 'Outfit' });

/** Rewrites locker presentation in a cooked definition, preserving its imports and localized description. */
function lockerDefinition(ua, ue, seriesPath) {
  const pkg = new Package13(ua, ue);
  const index = pkg.pkg.exports.findIndex(e => CLASSES.has(e.className));
  if (index < 0) return null;
  const props = new Properties(pkg, index), { loaded, e } = props;
  if (e.props.some(t => t.error)) throw Error(`Invalid cosmetic definition ${e.name}`);
  const series = e.props.find(t => t.name === 'Series' && t.type === 'ObjectProperty');
  if (!series || objectPath(loaded, loaded.body.readInt32LE(series.valueAt)) !== seriesPath) return null;
  if (e.props.find(t => t.name === 'bNeverPersisted')?.value) return null;

  props.set('Rarity', 'EnumProperty', fname(pkg, LOCKER_RARITY), 'EFortRarity');
  if (e.className === 'AthenaCharacterItemDefinition') {
    props.set('ShortDescription', 'TextProperty', OUTFIT_LABEL);
    props.remove('ItemTypeNameOverride');
  }
  return props.finish().build();
}

/** Updates new series items and carries matching definitions from older content layers into the current patch. */
function updateLockerDefinitions(directory, manifest, inherited = new Map()) {
  const series = readSeries('saturnfn'), seriesPath = `${series.path}.${series.id}`;
  const items = (manifest?.cosmetics || []).filter(item => item.series?.id === series.id);
  const current = new Set(items.map(item => item.path.split('.')[0].replace(/^\/Game\//, 'FortniteGame/Content/') + '.uasset')
    .filter(file => DEFINITION.test(file)));
  const files = new Set([...current, ...Array.from(inherited.keys()).filter(file => file.endsWith('.uasset'))]);
  for (const file of files) {
    const exportFile = file.replace(/\.uasset$/, '.uexp');
    const assetPath = path.join(directory, file), exportPath = path.join(directory, exportFile);
    const local = fs.existsSync(assetPath);
    const ua = local ? fs.readFileSync(assetPath) : inherited.get(file);
    const ue = local ? fs.readFileSync(exportPath) : inherited.get(exportFile);
    if (!ua || !ue) throw Error(`Incomplete locker definition ${file}`);
    const result = lockerDefinition(ua, ue, seriesPath);
    if (!result) {
      if (current.has(file)) throw Error(`Locker definition ${file} is missing its ${series.id} reference`);
      continue;
    }
    fs.mkdirSync(path.dirname(assetPath), { recursive: true });
    fs.writeFileSync(assetPath, result.ua);
    fs.writeFileSync(exportPath, result.ue);
  }
}

module.exports = { DEFINITION, lockerDefinition, updateLockerDefinitions };
