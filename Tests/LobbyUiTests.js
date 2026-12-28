'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { syntheticPackage } = require('../Tools/Cosmetics/Port/tests/fixture');
const { Package13 } = require('../Tools/Cosmetics/Port/lib/package13');
const { Properties, property, fname, soft, str, int } = require('../Tools/Cosmetics/Port/properties');
const { load, readProps } = require('../Tools/Cosmetics/Port/lib/tagged');
const { R } = require('../Tools/Cosmetics/Port/lib/legacy');
const { readProperties } = require('../Tools/Lobby/uasset');
const { patchChallenge, patchMovie, patchShopNavigation, challengeArt, objectiveIcon } = require('../Tools/Lobby/build-lobby-ui-pak');
const { patchBattlePass } = require('../Tools/Lobby/battle-pass-preview');

function fixture(edit) {
  const { ua, ue } = syntheticPackage(), pkg = new Package13(ua, ue), props = new Properties(pkg);
  edit(pkg, props); props.finish(); return pkg.build();
}

function shopScreen(tabsFirst) {
  return fixture(pkg => {
    const widget = (name, type, ...props) => {
      const cls = pkg.assetImport('/Script/UMG', type, 'Class', '/Script/CoreUObject');
      const tmpl = pkg.assetImport('/Script/UMG', 'Default__' + type, type, '/Script/UMG');
      return pkg.appendExport({ name, cls, tmpl }, Buffer.concat([...props, fname(pkg, 'None'), int(0)]));
    };
    const content = index => property(pkg, 'Content', 'ObjectProperty', int(index));
    const tabs = widget('HorizontalBox_SelectionBox', 'HorizontalBox');
    const safe = widget('SafeZone_4', 'SafeZone');
    const slots = [widget('TabsSlot', 'VerticalBoxSlot', content(tabs)), widget('SafeSlot', 'VerticalBoxSlot', content(safe))];
    if (!tabsFirst) slots.reverse();
    widget('VerticalBox_Sections', 'VerticalBox', property(pkg, 'Slots', 'ArrayProperty',
      Buffer.concat([int(2), ...slots.map(int)]), 'ObjectProperty'));
    widget('SafeZoneSlot_0', 'SafeZoneSlot', content(widget('VerticalBox', 'VerticalBox')));
    widget('ScaleSlot', 'VerticalBoxSlot', content(widget('ScaleBox_3', 'ScaleBox')));
    widget('ScrollBox_Sections', 'ScrollBox', property(pkg, 'Orientation', 'ByteProperty', fname(pkg, 'Orient_Horizontal'), 'EOrientation'),
      property(pkg, 'bAnimateWheelScrolling', 'BoolProperty', true));
    widget('ScrollBoxSlot_0', 'ScrollBoxSlot', content(widget('HBox_Sections', 'HorizontalBox')));
  });
}

test('the shop scrolls through stacked storefronts, keeping the horizontal tabs below the viewport', () => {
  for (const tabsFirst of [true, false]) {
    const { ua, ue } = shopScreen(tabsFirst);
    const patched = patchShopNavigation(ua, ue);
    const screen = load(patched.ua, patched.ue), pkg = new Package13(patched.ua, patched.ue);
    const widget = name => screen.exports.find(entry => entry.name === name);
    const tag = (name, key) => widget(name).props.find(prop => prop.name === key);
    const panel = widget('HBox_Sections');
    assert.equal(panel.className, 'VerticalBox');
    assert.equal(screen.ref(panel.tmpl), 'Default__VerticalBox');
    assert.deepEqual(pkg.dependencies[screen.exports.indexOf(panel)][2], [panel.cls, panel.tmpl]);
    assert.equal(tag('ScrollBoxSlot_0', 'Content').value, panel.name);
    assert.equal(tag('ScrollBox_Sections', 'Orientation').value, 'Orient_Vertical');
    assert.equal(tag('ScrollBox_Sections', 'bAnimateWheelScrolling').value, 1);
    assert.equal(tag('ScaleBox_3', 'Stretch').value, 'EStretch::ScaleToFitX');
    assert.equal(tag('SafeZoneSlot_0', 'VAlign').value, 'VAlign_Fill');
    const size = readProps(new R(screen.body, tag('ScaleSlot', 'Size').valueAt), screen.names, screen.ref);
    assert.equal(size.props.find(prop => prop.name === 'SizeRule').value, 'ESlateSizeRule::Fill');
    const slots = tag('VerticalBox_Sections', 'Slots');
    assert.deepEqual([4, 8].map(offset => screen.ref(screen.body.readInt32LE(slots.valueAt + offset))), ['SafeSlot', 'TabsSlot']);
    assert.equal(widget('HorizontalBox_SelectionBox').className, 'HorizontalBox');
    assert.equal(patchShopNavigation(patched.ua, patched.ue), null);
  }
});

test('missing challenge art is filled without changing objective data, existing art or bundle colors', () => {
  const art = challengeArt('MissionBundle_S13_Week_01'), existing = '/Game/Test/Existing.Existing';
  const source = fixture((pkg, props) => {
    props.set('QuestCount', 'IntProperty', int(7)).set('SmallPreviewImage', 'SoftObjectProperty', soft(pkg, existing));
    props.set('DisplayStyle', 'StructProperty', Buffer.concat([
      property(pkg, 'DisplayImage', 'SoftObjectProperty', soft(pkg, existing)),
      property(pkg, 'PrimaryColor', 'StructProperty', Buffer.alloc(16, 42), 'LinearColor'), fname(pkg, 'None'),
    ]), 'FortChallengeSetStyle');
  });
  const patched = patchChallenge(source.ua, source.ue, { bundle: true, art }), read = readProperties(patched.ua, patched.ue);
  assert.equal(read.QuestCount, 7);
  assert.equal(read.SmallPreviewImage, existing);
  assert.equal(read.LargePreviewImage, art.background);
  assert.equal(read.DisplayStyle.DisplayImage, existing);
  assert.equal(read.DisplayStyle.CustomBackground, art.background);
  assert.ok(Buffer.concat([patched.ua, patched.ue]).includes(Buffer.alloc(16, 42)), 'bundle colors are preserved');
  assert.equal(patchChallenge(patched.ua, patched.ue, { bundle: true, art }), null, 'a completed patch is idempotent');
});

test('individual quest previews get valid textures without gaining bundle-only properties', () => {
  const source = fixture((pkg, props) => props.set('SmallPreviewImage', 'SoftObjectProperty', soft(pkg, 'None')));
  const art = challengeArt('quest_s13_fishing');
  const patched = patchChallenge(source.ua, source.ue, { bundle: false, art }), read = readProperties(patched.ua, patched.ue);
  assert.equal(read.SmallPreviewImage, art.image);
  assert.equal(read.LargePreviewImage, art.background);
  assert.equal(read.DisplayStyle, undefined);
});

test('map objectives receive native icons and retain their targets, backend names and existing gameplay tags', () => {
  const source = fixture((pkg, props) => {
    const row = Buffer.concat([property(pkg, 'BackendName', 'StrProperty', str('quest_s13_test')),
      property(pkg, 'Count', 'IntProperty', int(7)), property(pkg, 'HudIcon', 'SoftObjectProperty', soft(pkg, 'None')), fname(pkg, 'None')]);
    const header = Buffer.concat([int(1), property(pkg, 'Objectives', 'StructProperty', row, 'FortMcpQuestObjectiveInfo').subarray(0, 49)]);
    props.set('Objectives', 'ArrayProperty', Buffer.concat([header, row]), 'StructProperty')
      .set('GameplayTags', 'StructProperty', Buffer.concat([int(1), fname(pkg, 'Quest.Metadata.HideInAllChallengesMap')]), 'GameplayTagContainer');
  });
  const patched = patchChallenge(source.ua, source.ue, { bundle: false, art: challengeArt('quest_s13_test') });
  const data = readProperties(patched.ua, patched.ue);
  assert.equal(data.Objectives[0].BackendName, 'quest_s13_test');
  assert.equal(data.Objectives[0].Count, 7);
  assert.equal(data.Objectives[0].HudIcon, objectiveIcon({})[1]);
  assert.equal(data.SmallPreviewImage, data.Objectives[0].HudIcon);
  assert.deepEqual(data.GameplayTags, ['Quest.Metadata.HideInAllChallengesMap', 'Quest.ChallengeIcon.Find']);
  assert.equal(patchChallenge(patched.ua, patched.ue, { bundle: false, art: challengeArt('quest_s13_test') }), null);
  assert.equal(objectiveIcon({ InlineObjectiveStats: [{ Type: 'EFortQuestObjectiveStatEvent::Damage' }] })[0], 'Damage');
});

test('legacy Battle Pass media sources become HTTPS stream sources with no empty file path', () => {
  const source = fixture((pkg, props) => {
    pkg.rename('Object', 'FileMediaSource'); pkg.rename('Default__Object', 'Default__FileMediaSource');
    pkg.rename('/Script/Engine', '/Script/MediaAssets');
    props.set('FilePath', 'StrProperty', str('')).set('PrecacheFile', 'BoolProperty', true);
  });
  const url = 'https://saturnfn.invalid/releases/season13-battlepass.mp4';
  const patched = patchMovie(source.ua, source.ue, url), read = readProperties(patched.ua, patched.ue);
  assert.equal(load(patched.ua, patched.ue).exports[0].className, 'StreamMediaSource');
  assert.equal(read.StreamUrl, url);
  assert.equal(read.FilePath, undefined);
  assert.equal(read.PrecacheFile, undefined);
  for (const invalid of ['http://example.com/test.mp4', 'https://user:pass@example.com/test.mp4', 'https://example.com/test.m3u8'])
    assert.throws(() => patchMovie(source.ua, source.ue, invalid), /HTTPS MP4/);
});

test('the Battle Pass preview tracks configured cosmetics and V-Bucks replaces native tokens and keeps hidden rewards', () => {
  const original = '/Game/Athena/Items/Cosmetics/Dances/EID_Original.EID_Original';
  const dance = '/Game/Athena/Items/Cosmetics/Dances/EID_New.EID_New';
  const token = '/Game/Athena/Items/BannerToken/BannerToken_Test.BannerToken_Test';
  const hidden = '/Game/Athena/Items/Quests/Hidden_Test.Hidden_Test';
  const currency = '/Game/Items/Currency/MtxGiveaway.MtxGiveaway';
  const source = fixture((pkg, props) => {
    const struct = fields => Buffer.concat([...fields, fname(pkg, 'None')]);
    const array = (name, type, rows) => {
      const values = Buffer.concat(rows);
      const header = property(pkg, name, 'StructProperty', values, type).subarray(0, 49);
      return property(pkg, name, 'ArrayProperty', Buffer.concat([int(rows.length), header, values]), 'StructProperty');
    };
    const reward = (item, quantity = 1, type = 'Normal') => struct([property(pkg, 'ItemDefinition', 'SoftObjectProperty', soft(pkg, item)),
      property(pkg, 'Quantity', 'IntProperty', int(quantity)), property(pkg, 'RewardType', 'EnumProperty',
        fname(pkg, `EAthenaRewardItemType::${type}`), 'EAthenaRewardItemType')]);
    const level = (...rewards) => struct([array('Rewards', 'AthenaRewardItemReference', rewards)]);
    for (const name of ['BookXpScheduleFree', 'BookXpSchedulePaid']) props.set(name, 'StructProperty',
      struct([array('Levels', 'AthenaRewardScheduleLevel', [level(), level(reward(original)), level(reward(token), reward(hidden, 1, 'GiftboxHiddenReward'))])]), 'AthenaRewardSchedule');
    props.set('SeasonNumber', 'IntProperty', int(13));
  });
  const pass = { maxLevel: 2, tiers: { 1: { free: { cosmetics: ['AthenaDance:EID_New'], vbucks: 100 } },
    2: { paid: { cosmetics: ['EID_New'], vbucks: 0 } } } };
  const assets = new Map([['eid_new', dance], ['athenadance:eid_new', dance]]);
  const patched = patchBattlePass(source.ua, source.ue, pass, assets);
  const after = readProperties(patched.ua, patched.ue);
  const rewards = schedule => schedule.Levels.map(level => level.Rewards.map(item => [item.ItemDefinition, item.Quantity]));
  assert.deepEqual(rewards(after.BookXpScheduleFree), [[], [[dance, 1], [currency, 100]], [[hidden, 1]]]);
  assert.deepEqual(rewards(after.BookXpSchedulePaid), [[], [], [[dance, 1], [hidden, 1]]]);
  assert.equal(after.SeasonNumber, 13);
  assert.equal(patchBattlePass(patched.ua, patched.ue, pass, assets), null);
  assert.throws(() => patchBattlePass(source.ua, source.ue, pass, new Map()), /cosmetic absent from build/);
});

test('the client hotfix selects the Mac media fallback for both native video actions', () => {
  const text = fs.readFileSync(path.join(__dirname, '../Tools/Lobby/CloudStorage/DefaultGame.ini'), 'utf8');
  for (const field of ['WatchBattlePassMovie', 'ReplayCinematic']) {
    assert.ok(text.includes(`bAllowElectraFor${field}=false`));
    assert.ok(text.includes(`ProbabilityOfUsingElectraFor${field}=0.0`));
  }
});

test('shop portraits align with two compact cards and preserve adjacent widget data', () => {
  const { patchShopCards } = require('../Tools/Lobby/build-lobby-ui-pak');
  const { float } = require('../Tools/Cosmetics/Port/properties');
  function measure(name, width, height) {
    const { ua, ue } = fixture(pkg => {
      const type = width ? 'SizeBox' : 'DynamicEntryBox';
      const cls = pkg.assetImport('/Script/UMG', type, 'Class', '/Script/CoreUObject');
      const tmpl = pkg.assetImport('/Script/UMG', 'Default__' + type, type, '/Script/UMG');
      const tags = width ? [property(pkg, 'WidthOverride', 'FloatProperty', float(width)),
        property(pkg, 'HeightOverride', 'FloatProperty', float(height))] :
        [property(pkg, 'EntrySpacing', 'StructProperty', Buffer.concat([float(4), float(4)]), 'Vector2D')];
      pkg.appendExport({ name: width ? 'SBTileSize' : 'EntryBox_OfferEntries', cls, tmpl },
        Buffer.concat([...tags, fname(pkg, 'None'), int(0)]));
    });
    const result = patchShopCards(ua, ue, name);
    assert.deepEqual(result.ua, ua);
    assert.equal(result.ue.length, ue.length);
    const s = load(ua, result.ue);
    const tags = s.exports.at(-1).props;
    const at = tags[0].valueAt;
    if (!width) {
      assert.equal(s.body.readFloatLE(at), s.body.readFloatLE(at + 4));
      return s.body.readFloatLE(at);
    }
    assert.equal(s.body.readFloatLE(at), 304);
    assert.throws(() => patchShopCards(ua, result.ue, name), /Unexpected shop layout/);
    return s.body.readFloatLE(tags[1].valueAt);
  }
  const gap = measure('SmallTileStorefront');
  assert.equal(gap, measure('ResizableTileStorefront'));
  assert.equal(measure('AthenaDirectAcquisitionOfferWidgetResizable', 768, 608),
    2 * measure('AthenaDirectAcquisitionOfferWidgetSmall', 292, 256) + gap);
});
