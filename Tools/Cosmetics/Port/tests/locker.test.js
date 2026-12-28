'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { syntheticPackage } = require('./fixture');
const { synthesize } = require('../outfit22');
const { updateLockerDefinitions } = require('../lib/locker');
const { load } = require('../lib/tagged'), { objectPath } = require('../lib/tagged-values');
const { text } = require('../item-definition');
const { readSeries } = require('../series');

test('SaturnFN outfits and dances share a locker rarity, including items from earlier layers', t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-locker-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const earlier = path.join(work, 'earlier'), output = path.join(work, 'output');
  const { id, path: series } = readSeries('saturnfn'), seriesPath = `${series}.${id}`;
  const description = { flags: 0, history: 0, namespace: 'Sample', key: 'Description', source: 'A sample description.' };
  const address = (category, name) => `/Game/Athena/Items/Cosmetics/${category}/${name}`;
  const outfit = address('Characters', 'Outfit'), dance = address('Dances', 'Dance'), follower = address('Dances', 'Follower');
  const relative = p => p.replace('/Game/', 'FortniteGame/Content/');
  const template = syntheticPackage().ua;
  const field = (name, type, value) => ({ name, field: { type }, value });
  const create = (outputDir, p, kind, extra, seriesReference = true) => synthesize({ outputDir }, p, kind, addImport => [
    ...(seriesReference ? [field('Series', 'ObjectProperty', addImport(seriesPath, '/Script/FortniteGame.FortItemSeriesDefinition'))] : []),
    field('ShortDescription', 'TextProperty', { history: -1, source: 'Generic item type' }),
    field('Description', 'TextProperty', description),
    ...extra,
  ], { template, schema13: {}, mappings: {} });
  create(earlier, outfit, 'AthenaCharacterItemDefinition', [field('ItemTypeNameOverride', 'TextProperty', description)]);
  create(earlier, follower, 'AthenaDanceItemDefinition', [field('bNeverPersisted', 'BoolProperty', true)]);
  create(output, dance, 'AthenaDanceItemDefinition', []);
  const inherited = new Map([outfit, follower].flatMap(p => ['.uasset', '.uexp'].map(ext => {
    const file = relative(p) + ext;
    return [file, fs.readFileSync(path.join(earlier, file))];
  })));
  const manifest = { cosmetics: [{ series: { id }, path: `${dance}.Dance`, rarity: 'Rare' }] };
  updateLockerDefinitions(output, manifest, inherited);

  for (const p of [outfit, dance]) {
    const file = path.join(output, relative(p));
    const pkg = load(fs.readFileSync(file + '.uasset'), fs.readFileSync(file + '.uexp'));
    const props = Object.fromEntries(pkg.exports[0].props.map(tag => [tag.name, tag]));
    const payload = tag => pkg.body.subarray(tag.valueAt, tag.valueAt + tag.size);
    assert.equal(objectPath(pkg, payload(props.Series).readInt32LE()), seriesPath);
    assert.equal(props.Rarity.value, 'EFortRarity::Mythic');
    assert.deepEqual(payload(props.Description), text(description));
    assert.equal(props.ItemTypeNameOverride, undefined);
    assert.deepEqual(payload(props.ShortDescription), p === outfit
      ? text({ namespace: '', key: '9658361F4EFF6B98FF153898E58C9D52', source: 'Outfit' })
      : text({ source: 'Generic item type' }));
  }
  assert.equal(manifest.cosmetics[0].rarity, 'Rare');
  assert(!fs.existsSync(path.join(output, relative(follower) + '.uasset')));

  create(output, dance, 'AthenaDanceItemDefinition', [], false);
  assert.throws(() => updateLockerDefinitions(output, manifest), /missing its SaturnFNSeries reference/);
});
