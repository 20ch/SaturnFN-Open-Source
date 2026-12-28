'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const dgram = require('node:dgram');
const { createTcpXmpp } = require('../Tools/Lobby/xmpp');
const { createQosServer } = require('../Tools/Lobby/qos');
const { Profiles, ACCOUNT_ID, BASE_ITEMS, readDisplayName, readIdentity, readOwnership, accountDir } = require('../Tools/Lobby/profiles');
const { decrypt, cosmeticTemplate, Reader } = require('../Tools/Lobby/pak');
const { cosmeticInfo, cosmeticVariants, ownsVariant } = require('../Tools/Lobby/cosmetic-variants');
const { readLocres, isGameLocres, localizedName } = require('../Tools/Lobby/localization');
const { createServer } = require('../Tools/Lobby/server');
const { LocalSessions } = require('../Tools/Lobby/sessions');
const season = require('../Tools/Lobby/season');
const { MatchStats } = require('../Tools/Lobby/match-stats');
const { grantDailyQuests, applyQuestProgress } = require('../Tools/Lobby/quests');

const templates = ['AthenaCharacter:CID_028_Athena_Commando_F', 'AthenaCharacter:CID_Test', 'AthenaPickaxe:DefaultPickaxe', 'AthenaGlider:DefaultGlider', 'AthenaItemWrap:Wrap_Test', 'AthenaDance:EID_Test'];
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fort-lobby-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'cosmetics.json'), JSON.stringify(templates));
  fs.writeFileSync(path.join(directory, 'keys.json'), JSON.stringify({ main: '00'.repeat(32), dynamic: { ['12'.repeat(16)]: '34'.repeat(32) } }));
  return directory;
}
test('AES decrypts known blocks and rejects malformed keys', () => {
  const key = 'ab'.repeat(32), data = Buffer.from('a sixteen bytes!');
  const cipher = crypto.createCipheriv('aes-256-ecb', Buffer.from(key, 'hex'), null); cipher.setAutoPadding(false);
  assert.deepEqual(decrypt(Buffer.concat([cipher.update(data), cipher.final()]), key), data);
  assert.throws(() => decrypt(data, 'bad-key'));
});
// The flood Blueprint (Apollo_WaterSetup) reads its water level from the calendar events WL0..WL7; without one it
// keeps the season-start flood (7). Version 13.40 is the end of the season: the lowest water, WL0.
test('the local timeline gives the 13.40 low-water level and nothing else to the flood Blueprint', async t => {
  assert.deepEqual(season.calendarEvents().map(event => event.eventType), ['EventFlag.Season13', 'EventFlag.LobbySeason13', 'WL0']);
  const server = createServer(fixture(t));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const timeline = (await request(server.address().port, '/fortnite/api/calendar/v1/timeline')).json;
  assert.deepEqual(timeline.channels['client-events'].states[0].activeEvents, season.calendarEvents());
});

test('catalog grants cosmetic definitions, excluding textures and random entries', () => {
  assert.equal(cosmeticTemplate('FortniteGame/Content/Athena/Items/Cosmetics/Characters/CID_Test.uasset'), 'AthenaCharacter:CID_Test');
  assert.equal(cosmeticTemplate('FortniteGame/Content/Weapons/Textures/Wrap_Test.uasset'), null);
  assert.equal(cosmeticTemplate('FortniteGame/Content/Athena/Items/Cosmetics/Characters/CID_Random.uasset'), null);
  assert.equal(cosmeticTemplate('FortniteGame/Content/Athena/Items/Cosmetics/Contrails/Trails_ID_003_Fire.uasset'), 'AthenaSkyDiveContrail:Trails_ID_003_Fire');
  assert.equal(cosmeticTemplate('FortniteGame/Content/Athena/Items/Cosmetics/Gliders/Umbrella_BuildABrella.uasset'), 'AthenaGlider:Umbrella_BuildABrella');
  assert.throws(() => new Reader(Buffer.alloc(2)).i32(), /Truncated/);
});
test('cooked variants use exported options and their default, ignoring unrelated name-table tags', () => {
  const names = ['None', 'NameProperty', 'StructProperty', 'ArrayProperty', 'BoolProperty', 'GameplayTag',
    'TagName', 'VariantChannelTag', 'VariantOptions', 'Option', 'CustomizationVariantTag', 'bIsDefault',
    'Cosmetics.Variant.Channel.Parts', 'Cosmetics.Variant.Property.Stage1', 'Cosmetics.Variant.Property.Stage2',
    'Cosmetics.Variant.Property.PreviewOnly', 'Cosmetics.Variant.Channel.Numeric', 'ZerosDigitParamName', 'TensDigitParamName',
    'MinNumericalValue', 'MaxNumbericalValue', 'DefaultStartingNumeric', 'IntProperty', 'TextProperty', 'DisplayName',
    'InlineVariant', 'RichColorVariantDef', 'RichColorVar', 'RichColorVariant', 'DefaultStartingColor', 'LinearColor',
    'Cosmetics.Variant.Channel.RichColor2', 'Cosmetics.Variant.Property.RichColor'];
  const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
  const fname = name => Buffer.concat([i32(names.indexOf(name)), i32(0)]);
  const bag = fields => Buffer.concat([...fields, fname('None')]);
  const tag = (name, type, data, inner, value = false) => Buffer.concat([
    fname(name), fname(type), i32(data.length), i32(0),
    ...(inner ? [fname(inner), ...(type === 'StructProperty' ? [Buffer.alloc(16)] : [])] : []),
    ...(type === 'BoolProperty' ? [Buffer.from([value ? 1 : 0])] : []), Buffer.from([0]), data,
  ]);
  const gameplayTag = (name, value) => tag(name, 'StructProperty', bag([tag('TagName', 'NameProperty', fname(value))]), 'GameplayTag');
  const option = (value, isDefault) => bag([gameplayTag('CustomizationVariantTag', value), tag('bIsDefault', 'BoolProperty', Buffer.alloc(0), null, isDefault)]);
  const elements = Buffer.concat([option('Cosmetics.Variant.Property.Stage1', false), option('Cosmetics.Variant.Property.Stage2', true)]);
  const exports = bag([gameplayTag('VariantChannelTag', 'Cosmetics.Variant.Channel.Parts'),
    tag('VariantOptions', 'ArrayProperty', Buffer.concat([i32(2), tag('Option', 'StructProperty', elements, 'GameplayTag')]), 'StructProperty')]);
  const nameTable = Buffer.concat(names.flatMap(name => [i32(name.length + 1), Buffer.from(name + '\0'), Buffer.alloc(4)]));
  const header = Buffer.alloc(72), exportEntry = Buffer.alloc(44);
  header.writeUInt32LE(0x9e2a83c1); header.writeInt32LE(-7, 4);
  header.writeInt32LE(names.length, 36); header.writeInt32LE(header.length, 40);
  header.writeInt32LE(1, 52); header.writeInt32LE(header.length + nameTable.length, 56);
  const assetSize = header.length + nameTable.length + exportEntry.length;
  header.writeInt32LE(assetSize, 24); header.writeInt32LE(assetSize, 68);
  exportEntry.writeBigInt64LE(BigInt(exports.length), 28); exportEntry.writeBigInt64LE(BigInt(assetSize), 36);
  const asset = Buffer.concat([header, nameTable, exportEntry]);
  assert.deepEqual(cosmeticVariants(asset, exports), [{ channel: 'Parts', active: 'Stage2', owned: ['Stage1', 'Stage2'] }]);
  assert.throws(() => cosmeticVariants(asset, exports.subarray(0, exports.length - 1)), /range|Truncated/);
  const numeric = bag([gameplayTag('VariantChannelTag', 'Cosmetics.Variant.Channel.Numeric'),
    tag('ZerosDigitParamName', 'NameProperty', fname('Option')), tag('TensDigitParamName', 'NameProperty', fname('Option')),
    tag('MinNumericalValue', 'IntProperty', i32(19)), tag('MaxNumbericalValue', 'IntProperty', i32(21)),
    tag('DefaultStartingNumeric', 'IntProperty', i32(20))]);
  const numericAsset = Buffer.from(asset);
  numericAsset.writeBigInt64LE(BigInt(numeric.length), header.length + nameTable.length + 28);
  assert.deepEqual(cosmeticVariants(numericAsset, numeric), [{ channel: 'Numeric', active: 'Numeric.20', owned: ['Numeric.19', 'Numeric.20', 'Numeric.21'] }]);
  // A rich colour channel: the client accepts `RichColor.<four float bit patterns>` when the profile owns RichColor;
  // a channel left at the class default is RichColor.
  const color = Buffer.alloc(16); [0.9, 0.03, 0.01, 1].forEach((v, i) => color.writeFloatLE(v, i * 4));
  const inline = bag([gameplayTag('CustomizationVariantTag', 'Cosmetics.Variant.Property.RichColor'),
    tag('RichColorVar', 'StructProperty', bag([tag('DefaultStartingColor', 'StructProperty', color, 'LinearColor')]), 'RichColorVariant')]);
  const richColor = (...channel) => bag([...channel, tag('InlineVariant', 'StructProperty', inline, 'RichColorVariantDef')]);
  const richVariants = data => { const copy = Buffer.from(asset); copy.writeBigInt64LE(BigInt(data.length), header.length + nameTable.length + 28); return cosmeticVariants(copy, data); };
  assert.deepEqual(richVariants(richColor()), [{ channel: 'RichColor', active: 'RichColor.3F6666663CF5C28F3C23D70A3F800000', owned: ['RichColor'] }]);
  const second = richVariants(richColor(gameplayTag('VariantChannelTag', 'Cosmetics.Variant.Channel.RichColor2')))[0];
  assert.equal(second.channel, 'RichColor2');
  assert.ok(ownsVariant(second, 'RichColor.3F8000003F8000003F8000003F800000'));
  assert.ok(!ownsVariant(second, 'RichColor.3F800000') && !ownsVariant(second, 'Stage1') && !ownsVariant(second, undefined));
  // DisplayName is an FText: flags, history type, then the Base history's namespace, key and English source string.
  const fstring = text => text ? Buffer.concat([i32(text.length + 1), Buffer.from(text + '\0')]) : i32(0);
  const ftext = (history, ...strings) => Buffer.concat([i32(0), Buffer.from([history & 0xff]), ...strings.map(fstring)]);
  const withExports = data => { const copy = Buffer.from(asset); copy.writeBigInt64LE(BigInt(data.length), header.length + nameTable.length + 28); return copy; };
  const named = bag([tag('DisplayName', 'TextProperty', ftext(0, '', '094862454753438A26B064B5530BFBC7', 'Skull Trooper '))]);
  assert.deepEqual(cosmeticInfo(withExports(named), named),
    { variants: [], rarity: 'Uncommon', displayName: { namespace: '', key: '094862454753438A26B064B5530BFBC7', source: 'Skull Trooper ' } });
  const invariant = bag([tag('DisplayName', 'TextProperty', Buffer.concat([i32(0), Buffer.from([0xff]), i32(1), fstring('Floss')]))]);
  assert.deepEqual(cosmeticInfo(withExports(invariant), invariant).displayName, { source: 'Floss' });
  const unnamed = bag([tag('DisplayName', 'TextProperty', ftext(11))]);
  assert.equal(cosmeticInfo(withExports(unnamed), unnamed).displayName, null);
});
test('cosmetic names come from the build string tables in each launcher language, else the English source', () => {
  const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
  // Non-ASCII strings are UTF-16 with a negative length, as UE writes them.
  const fstring = text => /^[\x00-\x7f]*$/.test(text) ? Buffer.concat([i32(text.length + 1), Buffer.from(text + '\0')])
    : Buffer.concat([i32(-(text.length + 1)), Buffer.from(text + '\0', 'utf16le')]);
  const locres = (namespaces, strings) => {
    const table = Buffer.concat([i32(0), i32(namespaces.length), ...namespaces.flatMap(([namespace, keys]) => [i32(0), fstring(namespace), i32(keys.length),
      ...keys.flatMap(([key, index]) => [i32(0), fstring(key), i32(0), i32(index)])])]);
    const head = Buffer.concat([Buffer.from('0e147475674a03fc4a15909dc3377f1b', 'hex'), Buffer.from([3]), Buffer.alloc(8)]);
    head.writeBigInt64LE(BigInt(head.length + table.length), 17);
    return Buffer.concat([head, table, i32(strings.length), ...strings.flatMap(text => [fstring(text), i32(1)])]);
  };
  const fr = readLocres(locres([['', [['SKULL', 0], ['GLIDER', 1]]], ['Other', [['SKULL', 2]]]], ['Soldat au crâne', 'Planeur d’assaut', 'Autre']));
  assert.deepEqual([...fr], [['\0SKULL', 'Soldat au crâne'], ['\0GLIDER', 'Planeur d’assaut'], ['Other\0SKULL', 'Autre']]);
  assert.throws(() => readLocres(Buffer.alloc(32)), /Unsupported localization file/);
  const tables = { en: new Map([['\0SKULL', 'Skull Trooper']]), fr };
  assert.deepEqual(localizedName({ namespace: '', key: 'SKULL', source: 'Skull Trooper ' }, tables), { en: 'Skull Trooper', fr: 'Soldat au crâne' });
  // A proper noun kept in French has no French entry: the English source is the French name too.
  assert.deepEqual(localizedName({ namespace: '', key: 'WUKONG', source: '  Wukong ' }, tables), { en: 'Wukong', fr: 'Wukong' });
  assert.deepEqual(localizedName({ source: 'Floss' }, tables), { en: 'Floss', fr: 'Floss' });
  assert.equal(localizedName({ namespace: '', key: 'EMPTY', source: ' ' }, tables), null);
  assert.equal(localizedName(null, tables), null);
  assert.equal(isGameLocres('FortniteGame/Content/Localization/Fortnite/fr/Fortnite.locres'), 'fr');
  assert.equal(isGameLocres('FortniteGame/Content/Localization/Fortnite_locchunk1003/en/Fortnite_locchunk1003.locres'), 'en');
  assert.equal(isGameLocres('FortniteGame/Content/Localization/Fortnite/de/Fortnite.locres'), null);
  assert.equal(isGameLocres('FortniteGame/Content/Localization/EngineOverrides/fr/EngineOverrides.locres'), null);
});
test('locker equips persist across restart and cannot equip missing or incompatible items', t => {
  const directory = fixture(t), profiles = new Profiles(directory, templates);
  profiles.command('athena', 'SetCosmeticLockerSlot', { lockerItem: 'sandbox_loadout', category: 'Character', itemToSlot: 'AthenaCharacter:cid_test', slotIndex: 0 });
  profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'ItemWrap', itemToSlot: 'AthenaItemWrap:wrap_test', slotIndex: -1 });
  profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Dance', itemToSlot: 'AthenaDance:eid_test', slotIndex: 2 });
  const reloaded = new Profiles(directory, templates), profile = reloaded.command('athena', 'QueryProfile').profileChanges[0].profile;
  assert.equal(profile.stats.attributes.favorite_character, 'AthenaCharacter:CID_Test');
  assert.deepEqual(profile.items.sandbox_loadout.attributes.locker_slots_data.slots.ItemWrap.items, Array(7).fill('AthenaItemWrap:Wrap_Test'));
  assert.equal(profile.stats.attributes.favorite_dance[2], 'AthenaDance:EID_Test');
  assert.throws(() => profiles.command('athena', 'SetCosmeticLockerSlot', { slotName: 'Character', itemToSlot: 'AthenaCharacter:Missing' }));
  assert.throws(() => profiles.command('athena', 'SetCosmeticLockerSlot', { slotName: 'Character', itemToSlot: 'AthenaPickaxe:DefaultPickaxe' }));
});
test('locker presets are saved, kept across restart, put on, renamed and deleted', t => {
  const directory = fixture(t), profiles = new Profiles(directory, templates);
  profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Character', itemToSlot: 'AthenaCharacter:CID_Test', slotIndex: 0 });
  profiles.command('athena', 'CopyCosmeticLoadout', { sourceIndex: 0, targetIndex: 1, optNewNameForTarget: 'Tryhard' });
  let athena = new Profiles(directory, templates).command('athena', 'QueryProfile').profileChanges[0].profile;
  const presetId = athena.stats.attributes.loadouts[1];
  assert.equal(athena.stats.attributes.loadouts[0], 'sandbox_loadout');
  assert.equal(athena.items[presetId].templateId, 'CosmeticLocker:cosmeticlocker_athena');
  assert.equal(athena.items[presetId].attributes.locker_name, 'Tryhard');
  assert.equal(athena.items[presetId].attributes.locker_slots_data.slots.Character.items[0], 'AthenaCharacter:CID_Test');
  // Change the worn outfit, then put the preset back on.
  profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Character', itemToSlot: '', slotIndex: 0 });
  athena = profiles.command('athena', 'CopyCosmeticLoadout', { sourceIndex: 1, targetIndex: 0 }).profileChanges[0].profile;
  assert.equal(athena.stats.attributes.favorite_character, 'AthenaCharacter:CID_Test');
  assert.equal(athena.items.sandbox_loadout.attributes.locker_slots_data.slots.Character.items[0], 'AthenaCharacter:CID_Test');
  assert.equal(athena.stats.attributes.last_applied_loadout, presetId);
  profiles.command('athena', 'SetCosmeticLockerName', { lockerItem: presetId, name: 'Chill' });
  assert.equal(profiles.data.athena.items[presetId].attributes.locker_name, 'Chill');
  assert.throws(() => profiles.command('athena', 'CopyCosmeticLoadout', { sourceIndex: 4, targetIndex: 0 }));
  assert.throws(() => profiles.command('athena', 'DeleteCosmeticLoadout', { index: 0 }));
  profiles.command('athena', 'DeleteCosmeticLoadout', { index: 1, fallbackLoadoutIndex: 0, leaveNullSlot: true });
  athena = new Profiles(directory, templates).command('athena', 'QueryProfile').profileChanges[0].profile;
  assert.deepEqual(athena.stats.attributes.loadouts, ['sandbox_loadout']);
  assert.ok(!athena.items[presetId]);
  assert.equal(athena.stats.attributes.last_applied_loadout, 'sandbox_loadout');
});
test('queries preserve revision; commands advance it and return the correct profile', t => {
  const profiles = new Profiles(fixture(t), templates);
  const initial = profiles.command('athena', 'QueryProfile');
  const login = profiles.command('athena', 'ClientQuestLogin');
  assert.equal(login.profileRevision, initial.profileRevision + 1);
  assert.equal(login.profileChangesBaseRevision, initial.profileRevision);
  assert.equal(profiles.command('athena', 'QueryProfile').profileRevision, login.profileRevision);
  assert.equal(profiles.command('common_core', 'QueryProfile').profileChanges[0].profile.profileId, 'common_core');
  assert.equal(profiles.command('common_core', 'ClaimMfaEnabled').profileChanges[0].profile.wipeNumber, 1);
});

test('quest login replaces legacy dailies with five official Season 13 quick challenges, and a reroll keeps their boost', t => {
  const profiles = new Profiles(fixture(t), templates);
  profiles.data.athena.items.legacyDaily = { templateId: 'Quest:Quest_S12_Daily_Elim', attributes: { quest_state: 'Active' }, quantity: 1 };
  profiles.command('athena', 'ClientQuestLogin');
  const items = profiles.data.athena.items, dailyIds = () => Object.keys(items).filter(id => /^quest:quest_s13_repeatable_/i.test(items[id].templateId));
  assert.ok(!items.legacyDaily);
  assert.equal(dailyIds().length, 5);
  for (const id of dailyIds()) {
    const rule = season.questRules.quests[items[id].templateId.toLowerCase()];
    assert.ok(rule?.daily && rule.xp > 0 && items[id].attributes.quest_state === 'Active');
    for (const name of Object.keys(rule.objectives)) assert.equal(items[id].attributes[`completion_${name}`], 0);
  }
  profiles.command('athena', 'ClientQuestLogin');
  assert.equal(dailyIds().length, 5, 'a second login the same day adds none');
  const [first] = dailyIds();
  profiles.command('athena', 'FortRerollDailyQuest', { questId: first });
  assert.ok(!items[first] && dailyIds().length === 5);
  assert.equal(profiles.data.athena.stats.attributes.quest_manager.dailyQuestRerolls, 0);
  assert.throws(() => profiles.command('athena', 'FortRerollDailyQuest', { questId: dailyIds()[0] }));
  assert.equal(profiles.data.athena.stats.attributes.quest_manager.quickChallengeBoostsGranted, 5);
  const [completed] = dailyIds();
  items[completed].attributes.quest_state = 'Claimed';
  profiles.command('athena', 'ClientQuestLogin');
  assert.ok(!items[completed]);
  assert.equal(dailyIds().length, 5);
  assert.equal(dailyIds().filter(id => items[id].attributes.xp_reward_scalar === 0.1).length, 1);
  assert.ok(profiles.trackedQuests().some(quest => quest.xp === 1400));
});

test('quick challenge replacements pay reduced XP and the next UTC day boosts five slots without losing progress', () => {
  const athena = { stats: { attributes: {} }, items: {} }, rules = season.questRules;
  const login = time => grantDailyQuests(athena, rules, { time, random: () => 0 });
  login('2026-11-17T20:00:00Z');
  const first = Object.values(athena.items)[0], rule = rules.quests[first.templateId.toLowerCase()];
  const added = Object.fromEntries(Object.entries(rule.objectives).map(([name, objective]) => [name, objective.count]));
  assert.equal(applyQuestProgress(athena, rules, added).xp, 14000);
  login('2026-11-17T20:01:00Z');
  assert.equal(applyQuestProgress(athena, rules, added).xp, 1400, 'a replacement cannot reset the boosted reward');
  login('2026-11-17T20:02:00Z');
  const remaining = Object.values(athena.items)[0], objective = Object.keys(rules.quests[remaining.templateId.toLowerCase()].objectives)[0];
  remaining.attributes[`completion_${objective}`] = 1;
  login('2026-11-18T00:00:00Z');
  assert.equal(remaining.attributes[`completion_${objective}`], 1);
  assert.equal(Object.values(athena.items).length, 5);
  assert.ok(Object.values(athena.items).every(item => item.attributes.xp_reward_scalar === 1));
  assert.equal(athena.stats.attributes.quest_manager.quickChallengeBoostsGranted, 5);
});

test('the host\'s quest counts progress quests once per match and completed ones give their XP', t => {
  const profiles = new Profiles(fixture(t), templates);
  profiles.command('athena', 'ClientQuestLogin');
  const items = profiles.data.athena.items;
  const tracked = profiles.trackedQuests();
  assert.ok(tracked.length >= 3 && tracked.slice(0, 3).every(quest => items[quest.id] && season.questRules.quests[items[quest.id].templateId.toLowerCase()].daily));
  const card = Object.entries(items).find(([, item]) => item.templateId.toLowerCase() === 'quest:quest_s13_punchcard_elim_01');
  assert.ok(card, 'the first elimination punch card is granted');
  const before = profiles.data.progression.totalXp, matchId = 'a'.repeat(32);
  assert.deepEqual(profiles.recordQuestProgress(matchId, { quest_s13_punchcard_elim: 3 }), []);
  assert.equal(card[1].attributes.completion_quest_s13_punchcard_elim, 3);
  assert.deepEqual(profiles.recordQuestProgress(matchId, { quest_s13_punchcard_elim: 3 }), [], 'a repeated report adds nothing');
  const completed = profiles.recordQuestProgress(matchId, { quest_s13_punchcard_elim: 6 });
  assert.ok(completed.includes(card[1].templateId));
  assert.equal(card[1].attributes.quest_state, 'Claimed');
  assert.equal(card[1].attributes.completion_quest_s13_punchcard_elim, 5);
  assert.equal(profiles.data.progression.totalXp - before, 3500);
  const second = Object.values(items).find(item => item.templateId.toLowerCase() === 'quest:quest_s13_punchcard_elim_02');
  assert.equal(second.attributes.completion_quest_s13_punchcard_elim, 6, 'every tier of the card counts the same eliminations');
  assert.ok(!profiles.trackedQuests().some(quest => quest.id === card[0]));
  assert.throws(() => profiles.recordQuestProgress(matchId, { quest_s13_punchcard_elim: -1 }));
});

test('styles migrate without losing equipment and rejected styles leave the locker unchanged', t => {
  const directory = fixture(t);
  const original = new Profiles(directory, templates);
  original.command('athena', 'SetCosmeticLockerSlot', { category: 'Character', itemToSlot: 'AthenaCharacter:CID_Test' });
  original.command('athena', 'SetItemFavoriteStatus', { itemId: 'AthenaCharacter:CID_Test', bFavorite: true });
  const metadata = { 'AthenaCharacter:CID_Test': { variants: [{ channel: 'Parts', active: 'Stage1', owned: ['Stage1', 'Stage2'] }] } };
  fs.writeFileSync(path.join(directory, 'cosmetic-metadata.json'), JSON.stringify(metadata));
  const upgraded = new Profiles(directory, templates);
  assert.equal(upgraded.data.athena.stats.attributes.favorite_character, 'AthenaCharacter:CID_Test');
  assert.equal(upgraded.data.athena.items['AthenaCharacter:CID_Test'].attributes.favorite, true);
  upgraded.command('athena', 'SetCosmeticLockerSlot', { category: 'Character', itemToSlot: 'AthenaCharacter:CID_Test', variantUpdates: [{ channel: 'parts', active: 'Stage2' }] });
  const before = JSON.stringify(upgraded.data.athena);
  assert.throws(() => upgraded.command('athena', 'SetCosmeticLockerSlot', { category: 'Character', itemToSlot: 'AthenaCharacter:CID_028_Athena_Commando_F', variantUpdates: [{ channel: 'Parts', active: 'Invalid' }] }), /Variante/);
  assert.equal(JSON.stringify(upgraded.data.athena), before);
  const reloaded = new Profiles(directory, templates);
  assert.equal(reloaded.data.athena.items['AthenaCharacter:CID_Test'].attributes.variants[0].active, 'Stage2');
  assert.deepEqual(reloaded.data.athena.items.sandbox_loadout.attributes.locker_slots_data.slots.Character.activeVariants, [{ channel: 'Parts', active: 'Stage2' }]);
});

test('a picked rich colour is saved, kept across reloads, and only a colour value is accepted', t => {
  const directory = fixture(t);
  const metadata = { 'AthenaCharacter:CID_Test': { variants: [{ channel: 'RichColor2', active: 'RichColor.3F6666663CF5C28F3C23D70A3F800000', owned: ['RichColor'] }] } };
  fs.writeFileSync(path.join(directory, 'cosmetic-metadata.json'), JSON.stringify(metadata));
  const profiles = new Profiles(directory, templates), picked = 'RichColor.3CDD2F1B3E4CCCCD3F6666663F800000';
  profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Character', itemToSlot: 'AthenaCharacter:CID_Test', variantUpdates: [{ channel: 'RichColor2', active: picked }] });
  assert.throws(() => profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Character', itemToSlot: 'AthenaCharacter:CID_Test', variantUpdates: [{ channel: 'RichColor2', active: 'RichColor' }] }), /Variante/);
  const reloaded = new Profiles(directory, templates);
  assert.equal(reloaded.data.athena.items['AthenaCharacter:CID_Test'].attributes.variants[0].active, picked);
  assert.deepEqual(reloaded.data.athena.items.sandbox_loadout.attributes.locker_slots_data.slots.Character.activeVariants, [{ channel: 'RichColor2', active: picked }]);
});

test('the locker accepts the build random choices, each in its own slot', t => {
  const profiles = new Profiles(fixture(t), templates);
  profiles.command('athena', 'SetCosmeticLockerSlot', { lockerItem: 'sandbox_loadout', category: 'LoadingScreen', itemToSlot: 'AthenaLoadingScreen:lsid_random', slotIndex: 0, variantUpdates: [] });
  profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Character', itemToSlot: 'AthenaCharacter:cid_random', slotIndex: 0, variantUpdates: [] });
  profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'ItemWrap', itemToSlot: 'AthenaItemWrap:wrap_random', slotIndex: -1, variantUpdates: [] });
  const attributes = profiles.data.athena.stats.attributes;
  assert.equal(attributes.favorite_loadingscreen, 'AthenaLoadingScreen:LSID_Random');
  assert.equal(attributes.favorite_character, 'AthenaCharacter:CID_Random');
  assert.deepEqual(attributes.favorite_itemwraps, Array(7).fill('AthenaItemWrap:Wrap_Random'));
  assert.equal(profiles.data.athena.items['AthenaCharacter:CID_Random'], undefined);
  assert.throws(() => profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Glider', itemToSlot: 'AthenaCharacter:CID_Random' }));
  assert.throws(() => profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Dance', itemToSlot: 'AthenaDance:EID_Random' }));
});

test('a played match awards season XP, so the client reshuffles random locker slots', t => {
  // The client seeds its shuffle with xp * account hash + accountLevel + lifetime_wins.
  const directory = fixture(t), profiles = new Profiles(directory, templates);
  const before = profiles.command('athena', 'QueryProfile').profileRevision, xp = profiles.data.athena.stats.attributes.xp;
  profiles.recordMatchPlayed();
  const after = profiles.command('athena', 'QueryProfile');
  assert.equal(after.profileRevision, before + 1);
  assert.ok(after.profileChanges[0].profile.stats.attributes.xp > xp);
  assert.equal(new Profiles(directory, templates).data.athena.stats.attributes.xp, after.profileChanges[0].profile.stats.attributes.xp);
});

test('toys, sprays, emojis and pets use their native locker slots', t => {
  const additions = ['AthenaToy:Toy_Test', 'AthenaSpray:SPID_Test', 'AthenaEmoji:Emoji_Test', 'AthenaPetCarrier:Pet_Test'];
  const profiles = new Profiles(fixture(t), [...templates, ...additions]);
  for (const [index, template] of additions.slice(0, 3).entries())
    profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Dance', slotIndex: index, itemToSlot: template });
  profiles.command('athena', 'SetCosmeticLockerSlot', { category: 'Backpack', itemToSlot: additions[3] });
  assert.deepEqual(profiles.data.athena.stats.attributes.favorite_dance.slice(0, 3), additions.slice(0, 3));
  assert.equal(profiles.data.athena.stats.attributes.favorite_backpack, additions[3]);
});
test('legacy items and unavailable active styles migrate to the cooked default', t => {
  const directory = fixture(t), original = new Profiles(directory, templates);
  original.command('athena', 'SetCosmeticLockerSlot', { category: 'Character', itemToSlot: 'AthenaCharacter:CID_Test' });
  delete original.data.athena.items['AthenaDance:EID_Test'].attributes;
  original.data.athena.items['AthenaCharacter:CID_Test'].attributes.variants = [{ channel: 'Parts', active: 'Removed', owned: ['Removed'] }];
  original.save();
  fs.writeFileSync(path.join(directory, 'cosmetic-metadata.json'), JSON.stringify({
    'AthenaCharacter:CID_Test': { variants: [{ channel: 'Parts', active: 'Stage2', owned: ['Stage1', 'Stage2'] }] },
  }));
  const migrated = new Profiles(directory, templates);
  assert.deepEqual(migrated.data.athena.items['AthenaDance:EID_Test'].attributes.variants, []);
  assert.equal(migrated.data.athena.stats.attributes.favorite_character, 'AthenaCharacter:CID_Test');
  assert.deepEqual(migrated.data.athena.items.sandbox_loadout.attributes.locker_slots_data.slots.Character.activeVariants, [{ channel: 'Parts', active: 'Stage2' }]);
});

function request(port, route, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: { ...(payload ? { 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json', 'Content-Length': payload.length } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => {
        const raw = Buffer.concat(chunks); resolve({ status: res.statusCode, raw, json: (res.headers['content-type'] || '').includes('json') ? JSON.parse(raw) : null });
      });
    }); req.on('error', reject); req.end(payload);
  });
}

test('the offline lobby has no content controls profile or rules by default', async t => {
  const server = createServer(fixture(t));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const suffix of ['', '/rules/namespaces/fn']) {
    const response = await request(server.address().port, `/content-controls/${ACCOUNT_ID}${suffix}`);
    assert.equal(response.status, 404);
    assert.equal(response.json.errorCode, 'errors.com.epicgames.common.not_found');
  }
});

test('HTTP login, keychain, profiles, settings persistence and authenticated matchmaking', async t => {
  const server = createServer(fixture(t));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const login = await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'password' } });
  assert.equal(login.json.account_id, ACCOUNT_ID);
  assert.equal((await request(port, '/account/api/oauth/verify', { headers: { authorization: `bearer ${login.json.access_token}` } })).status, 200);
  assert.equal((await request(port, '/account/api/oauth/verify', { headers: { authorization: 'bearer unknown' } })).status, 401);
  const platform = await request(port, `/fortnite/api/game/v2/tryPlayOnPlatform/account/${ACCOUNT_ID}`, { method: 'POST', body: {} });
  assert.equal(platform.status, 200); assert.equal(platform.raw.toString(), 'true'); assert.equal(platform.json, null);
  const keychain = (await request(port, '/fortnite/api/storefront/v2/keychain')).json;
  const [guid, key] = keychain[0].split(':');
  assert.equal(guid, '12'.repeat(16)); assert.deepEqual(Buffer.from(key, 'base64'), Buffer.from('34'.repeat(32), 'hex'));
  const response = await request(port, `/fortnite/api/game/v2/profile/${ACCOUNT_ID}/client/QueryProfile?profileId=athena`, { method: 'POST', body: {} });
  assert.equal(response.json.profileChanges[0].profile.items['AthenaCharacter:CID_Test'].quantity, 1);
  const equipped = await request(port, `/fortnite/api/game/v2/profile/${ACCOUNT_ID}/client/SetCosmeticLockerSlot?profileId=athena`, { method: 'POST', body: { category: 'Dance', slotIndex: 1, lockerItem: 'sandbox_loadout', itemToSlot: 'AthenaDance:eid_test', variantUpdates: [] } });
  assert.equal(equipped.status, 200);
  assert.equal(equipped.json.profileChanges[0].profile.stats.attributes.favorite_dance[1], 'AthenaDance:EID_Test');
  const settingsRoute = `/fortnite/api/cloudstorage/user/${ACCOUNT_ID}/ClientSettings.Sav`, settings = Buffer.from([0, 1, 2, 255]);
  assert.equal((await request(port, settingsRoute, { method: 'PUT', body: settings })).status, 204);
  assert.deepEqual((await request(port, settingsRoute)).raw, settings);
  assert.equal((await request(port, `/fortnite/api/cloudstorage/user/${ACCOUNT_ID}`)).json[0].filename, 'ClientSettings.Sav');
  assert.equal((await request(port, '/fortnite/api/game/v2/matchmakingservice/ticket/player/' + ACCOUNT_ID)).status, 401);
  assert.equal((await request(port, '/unknown')).status, 404);
  assert.deepEqual((await request(port, '/api/v1/user/setting', { method: 'POST', body: {} })).json, { avatarInfos: [] });
  assert.deepEqual((await request(port, `/statsproxy/api/statsv2/account/${ACCOUNT_ID}`)).json.stats, {});
  await request(port, '/party/api/v1/Fortnite/parties', { method: 'POST', body: {} });
  assert.equal((await request(port, `/party/api/v1/Fortnite/user/${ACCOUNT_ID}`)).json.current.length, 1);
  await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'password' } });
  assert.equal((await request(port, `/party/api/v1/Fortnite/user/${ACCOUNT_ID}`)).json.current.length, 0);
});

test('local authentication survives backend restart and preserves revocation', async t => {
  const directory = fixture(t);
  let server = createServer(directory);
  const listen = () => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const restart = async () => {
    await new Promise(resolve => server.close(resolve));
    server = createServer(directory); await listen();
  };
  await listen();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const login = await request(server.address().port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'password' } });
  const { access_token: access, refresh_token: refresh } = login.json;
  const persisted = fs.readFileSync(path.join(directory, 'sessions.json'), 'utf8');
  assert.ok(!persisted.includes(access) && !persisted.includes(refresh));
  assert.equal(fs.statSync(path.join(directory, 'sessions.json')).mode & 0o777, 0o600);
  await restart();
  let port = server.address().port;
  const verified = await request(port, '/account/api/oauth/verify', { headers: { authorization: `bearer ${access}` } });
  assert.equal(verified.status, 200);
  assert.equal(verified.json.expires_at, login.json.expires_at);
  const renewed = await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: refresh } });
  assert.equal(renewed.status, 200);
  assert.equal(renewed.json.account_id, ACCOUNT_ID);
  const unknown = 'ff'.repeat(32);
  assert.equal((await request(port, '/account/api/oauth/verify', { headers: { authorization: `bearer ${unknown}` } })).status, 401);
  assert.equal((await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: unknown } })).status, 401);
  await request(port, '/account/api/oauth/sessions/kill/' + access, { method: 'DELETE' });
  await request(port, '/account/api/oauth/sessions/kill/' + refresh, { method: 'DELETE' });
  await restart(); port = server.address().port;
  assert.equal((await request(port, '/account/api/oauth/verify', { headers: { authorization: `bearer ${access}` } })).status, 401);
  assert.equal((await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'refresh_token', refresh_token: refresh } })).status, 401);
  assert.equal((await request(port, '/account/api/oauth/verify', { headers: { authorization: `bearer ${renewed.json.access_token}` } })).status, 200);
});

test('persisted local tokens expire and client credentials do not leave refresh tokens', async t => {
  const directory = fixture(t), token = 'ab'.repeat(32);
  let time = 1000;
  const clock = () => time;
  const sessions = new LocalSessions(directory, clock);
  sessions.set(token, ACCOUNT_ID, 2000);
  assert.equal(new LocalSessions(directory, clock).get(token), ACCOUNT_ID);
  time = 2000;
  assert.equal(sessions.has(token), false);
  assert.equal(sessions.get(token), undefined);
  assert.equal(new LocalSessions(directory, clock).has(token), false);
  const server = createServer(directory);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const login = await request(server.address().port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'client_credentials' } });
  assert.equal(login.status, 200);
  assert.equal(login.json.refresh_token, undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'sessions.json'))).tokens.length, 1);
});

test('health reports service readiness and the supervising process', async t => {
  let ready = false;
  const server = createServer(fixture(t), { isReady: () => ready, supervisorPid: 1234 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  let health = await request(port, '/health');
  assert.equal(health.json.ready, false);
  assert.equal(health.json.supervisorPid, 1234);
  ready = true;
  health = await request(port, '/health');
  assert.equal(health.json.ready, true);
});

test('the local client log access request returns a usable feedback upload link', async t => {
  const server = createServer(fixture(t));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const login = await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'password' } });
  const headers = { authorization: `Bearer ${login.json.access_token}` };
  const filename = 'ReturnToMenuError-2026.11.07-19.24.49-PrimaryPlayer.log.gz';
  const access = key => '/api/v1/access/fortnite/' + encodeURIComponent(key);
  const key = `client-logs/Fortnite/user/${ACCOUNT_ID}/${filename}`;
  assert.equal((await request(port, access(key))).status, 401);
  const response = await request(port, access(key), { headers });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { readLink: '', writeLink: `http://127.0.0.1:${port}/fortnite/api/feedback/log-snapshot/${filename}`, fileLocked: false });
  const upload = await fetch(response.json.writeLink, { method: 'PUT', headers: { 'Content-Type': 'application/gzip' }, body: require('node:zlib').gzipSync('client log snapshot') });
  assert.equal(upload.status, 204);
  assert.equal((await upload.arrayBuffer()).byteLength, 0);
  assert.equal((await request(port, access(key.replace(ACCOUNT_ID, 'f'.repeat(32))), { headers })).status, 403);
  assert.equal((await request(port, access(key), { headers, method: 'POST' })).status, 405);
  for (const invalid of [key.replace(filename, '../' + filename), key.replace(filename, 'arbitrary.bin')])
    assert.equal((await request(port, access(invalid), { headers })).status, 400);
  assert.equal((await request(port, '/api/v1/access/fortnite/%ZZ', { headers })).status, 400);
  assert.equal((await request(port, '/api/v1/access/other/' + encodeURIComponent(key), { headers })).status, 404);
});

test('Season 13 lobby pages, shop and Compete cups are served in the client language, with no third-party branding', async t => {
  const server = createServer(fixture(t));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port, branding = /lawin|discord/i;
  const pages = await request(port, '/content/api/pages/fortnite-game/', { headers: { 'accept-language': 'fr-FR,fr;q=0.9' } });
  assert.deepEqual(pages.json.dynamicbackgrounds.backgrounds.backgrounds.map(background => background.stage), ['season13', 'season13']);
  assert.equal(pages.json.battleroyalenews.news.motds[0].title, 'Optimizations');
  assert.deepEqual(pages.json.shopSections.sectionList.sections.map(section => section.sectionDisplayName), ['À la une', 'Du jour', 'Offres spéciales', 'Plus d’objets']);
  const supported = ['Playlist_Showdown_Solo', 'Playlist_Showdown_Duos', 'Playlist_DefaultSolo', 'Playlist_DefaultDuo'];
  const playlists = pages.json.playlistinformation.playlist_info.playlists;
  assert.deepEqual(playlists.map(playlist => playlist.playlist_name), supported);
  assert.ok(playlists.every(playlist => playlist.hidden === false && playlist.image));
  assert.deepEqual(playlists.map(playlist => playlist.display_name), ['LATEGAME ARENA SOLO', 'LATEGAME ARENA DUO', 'Solo', 'Duo']);
  assert.ok(!playlists.some(playlist => playlist.playlist_name === 'Playlist_ShowdownAlt_Solo'));
  assert.deepEqual(pages.json.playlistimages.playlistimages.images.map(image => image.playlistname), supported);
  assert.equal((await request(port, '/content/api/pages/fortnite-game/')).json.battleroyalenews.news.motds[0].title, 'Optimizations');
  const catalog = (await request(port, '/fortnite/api/storefront/v2/catalog')).json;
  const daily = catalog.storefronts.find(storefront => storefront.name === 'BRDailyStorefront').catalogEntries;
  assert.ok(daily.length > 0 && daily.every(entry => entry.meta.TileSize === (entry.offerId.startsWith('AthenaCharacter:') ? 'Normal' : 'Small') && entry.prices[0].currencyType === 'MtxCurrency'));
  assert.ok(catalog.storefronts.find(storefront => storefront.name === 'BRWeeklyStorefront').catalogEntries.length > 0);
  const events = (await request(port, `/api/v1/events/Fortnite/download/${ACCOUNT_ID}`)).json;
  assert.equal(events.player.accountId, ACCOUNT_ID);
  assert.ok(events.events[0].platforms.includes('Mac'));
  const cups = JSON.parse(fs.readFileSync(path.join(__dirname, '../Tools/Lobby/Season13/cups.json')));
  const displays = pages.json.tournamentinformation.tournament_info.tournaments;
  assert.equal(events.events.length, cups.length + 2);
  assert.deepEqual(displays.map(display => display.tournament_display_id).sort(), events.events.map(event => event.displayDataId).sort());
  assert.ok(events.events.every(event => event.eventId !== 'solo_cup'));
  assert.ok(events.templates.every(template => template.eventTemplateId !== 'EventTemplate_solo_cup_window'));
  assert.ok(!Object.hasOwn(events.resolvedWindowLocations, 'Fortnite:solo_cup:solo_cup_window'));
  assert.deepEqual((await request(port, `/api/v1/events/Fortnite/solo_cup/history/${ACCOUNT_ID}`)).json, []);
  for (const cup of cups) {
    const event = events.events.find(entry => entry.eventId === cup.id);
    assert.ok(event, `Missing upcoming event ${cup.id}`);
    const display = displays.find(entry => entry.tournament_display_id === event.displayDataId);
    assert.equal(display?.title_line_1, cup.title.fr);
    for (const field of ['poster_front_image', 'poster_back_image', 'square_poster_image', 'playlist_tile_image',
      'tournament_view_background_image', 'loading_screen_image']) {
      const image = await request(port, new URL(display[field]).pathname);
      assert.equal(image.status, 200, `Missing ${field} for ${cup.id}`);
      assert.deepEqual(image.raw, season.image(cup.image));
      assert.deepEqual(image.raw.subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'));
    }
  }
  const board = (await request(port, `/api/v1/leaderboards/Fortnite/solo_cup/solo_cup_window/${ACCOUNT_ID}`)).json;
  assert.deepEqual(board.entries, []);
  const upcoming = events.events[0], upcomingWindow = upcoming.eventWindows[0];
  const upcomingBoard = (await request(port, `/api/v1/leaderboards/Fortnite/${upcoming.eventId}/${upcomingWindow.eventWindowId}/${ACCOUNT_ID}`)).json;
  assert.equal(upcomingBoard.eventId, upcoming.eventId);
  assert.equal(upcomingBoard.eventWindowId, upcomingWindow.eventWindowId);
  assert.equal(upcomingBoard.totalPages, 0);
  assert.deepEqual(upcomingBoard.entries, []);
  assert.deepEqual((await request(port, `/api/v1/events/Fortnite/${upcoming.eventId}/history/${ACCOUNT_ID}`)).json, []);
  for (const response of [pages, { raw: Buffer.from(JSON.stringify(catalog)) }, { raw: Buffer.from(JSON.stringify(events)) }, { raw: Buffer.from(JSON.stringify(board)) }])
    assert.doesNotMatch(response.raw.toString(), branding);
  const image = await request(port, '/images/news.png');
  assert.equal(image.status, 200); assert.deepEqual(image.raw.subarray(1, 4), Buffer.from('PNG'));
  assert.equal((await request(port, '/images/..%2Fshop.json')).status, 404);
  assert.equal((await request(port, '/affiliate/api/public/affiliates/slug/anycode')).json.status, 'ACTIVE');
});

test('the four weekly cups use their requested posters and days with distinct event references', () => {
  const date = new Date('2026-12-31T23:59:59.999Z');
  const cups = JSON.parse(fs.readFileSync(path.join(__dirname, '../Tools/Lobby/Season13/cups.json')));
  const result = season.events(ACCOUNT_ID, date);
  const displays = season.contentPages('fr', date).tournamentinformation.tournament_info.tournaments;
  const expected = [
    ['Platform Cash Cup', 'Every Wednesday', 3, 'platform_cash_cup.png'],
    ['Contender’s Cash Cup', 'Every Thursday', 4, 'contenders_cash_cup.png'],
    ['Friday Nite Fortnite', 'Every Friday', 5, 'friday_nite_fortnite.png'],
    ['Hype Nite', 'Every Saturday', 6, 'hype_nite.png'],
  ];
  assert.equal(cups.length, expected.length);
  assert.equal(result.events[0].eventId, cups[0].id);
  assert.equal(new Set(result.events.map(event => event.eventId)).size, result.events.length);
  assert.equal(new Set(displays.map(display => display.tournament_display_id)).size, displays.length);
  assert.equal(new Set(result.templates.map(template => template.eventTemplateId)).size, result.templates.length);
  assert.equal(new Set(result.leaderboardDefs.map(definition => definition.leaderboardDefId)).size, result.leaderboardDefs.length);
  const playlists = { solo: 'Playlist_DefaultSolo', duo: 'Playlist_DefaultDuo', squad: 'Playlist_DefaultSquad' };
  const english = season.contentPages('en', date).tournamentinformation.tournament_info.tournaments;
  for (const [index, cup] of cups.entries()) {
    const event = result.events.find(entry => entry.eventId === cup.id);
    assert.ok(event, `Missing upcoming event ${cup.id}`);
    assert.ok(event.platforms.includes('Mac'));
    assert.ok(Date.parse(event.beginTime) > date.getTime());
    assert.ok(Date.parse(event.announcementTime) <= date.getTime());
    const display = displays.find(entry => entry.tournament_display_id === event.displayDataId);
    assert.equal(display?.title_line_1, cup.title.fr);
    const [title, schedule, weekday, image] = expected[index];
    assert.equal(display.title_line_1, title);
    assert.equal(english.find(entry => entry.tournament_display_id === cup.id).title_line_1, title);
    assert.equal(display.schedule_info, schedule);
    assert.equal(new Date(event.beginTime).getUTCDay(), weekday);
    assert.equal(display.poster_front_image, `https://fortnite-public-service-prod11.ol.epicgames.com/images/${image}`);
    assert.match(display.background_left_color, /^[0-9a-f]{6}$/i);
    assert.match(display.background_right_color, /^[0-9a-f]{6}$/i);
    assert.match(display.highlight_color, /^[0-9a-f]{6}$/i);
    for (const window of event.eventWindows) {
      assert.equal(window.beginTime, event.beginTime);
      assert.equal(window.endTime, event.endTime);
      assert.ok(Date.parse(window.countdownBeginTime) < Date.parse(window.beginTime));
      assert.equal(Date.parse(window.endTime) - Date.parse(window.beginTime), 3 * 3600 * 1000);
      const template = result.templates.find(entry => entry.eventTemplateId === window.eventTemplateId);
      assert.equal(template?.playlistId, playlists[cup.mode]);
      assert.equal(template.matchCap, 10);
      assert.deepEqual(template.payoutTable, []);
      const definition = result.leaderboardDefs.find(entry => entry.leaderboardDefId === window.leaderboardId);
      assert.ok(result.scoringRuleSets[definition?.scoringRuleSetId]);
      for (const location of window.scoreLocations) {
        assert.equal(location.leaderboardId, window.leaderboardId);
        assert.ok(result.leaderboardDefs.some(entry => entry.leaderboardDefId === location.leaderboardDefId));
      }
      const location = `Fortnite:${event.eventId}:${window.eventWindowId}`;
      assert.deepEqual(result.resolvedWindowLocations[location], [location]);
    }
  }
  const windowIds = result.events.flatMap(event => event.eventWindows.map(window => window.eventWindowId));
  assert.equal(new Set(windowIds).size, windowIds.length);
});

test('weekly cup sessions stay stable until they end, cross the year, and cannot mutate their source', () => {
  const morning = new Date('2026-12-31T00:00:00.000Z');
  const evening = new Date('2026-12-31T19:59:59.999Z');
  const tomorrow = new Date('2027-01-01T00:00:00.000Z');
  const first = season.events(ACCOUNT_ID, morning);
  const original = structuredClone(first);
  assert.deepEqual(season.events(ACCOUNT_ID, evening), first);
  const next = season.events(ACCOUNT_ID, tomorrow);
  const upcoming = first.events.filter(event => event.eventId.startsWith('local_cup_')),
    nextUpcoming = next.events.filter(event => event.eventId.startsWith('local_cup_'));
  assert.deepEqual(upcoming.map(event => event.beginTime), [
    '2027-01-06T17:00:00.000Z', '2026-12-31T17:00:00.000Z',
    '2027-01-01T17:00:00.000Z', '2027-01-02T17:00:00.000Z',
  ]);
  for (let index = 0; index < upcoming.length; index++) {
    assert.equal(Date.parse(nextUpcoming[index].beginTime) - Date.parse(upcoming[index].beginTime), index === 1 ? 7 * 24 * 3600 * 1000 : 0);
    assert.ok(Date.parse(nextUpcoming[index].beginTime) > tomorrow.getTime());
  }
  const french = season.contentPages('fr', morning).tournamentinformation.tournament_info.tournaments;
  const english = season.contentPages('en', morning).tournamentinformation.tournament_info.tournaments;
  assert.notEqual(french[1].flavor_description, english[1].flavor_description);
  first.events[1].eventWindows[0].beginTime = 'broken';
  first.templates[1].playlistId = 'broken';
  french[1].title_line_1 = 'broken';
  assert.deepEqual(season.events(ACCOUNT_ID, morning), original);
  assert.notEqual(season.contentPages('fr', morning).tournamentinformation.tournament_info.tournaments[1].title_line_1, 'broken');
});

test('each weekly cup remains visible on its day and advances only when its session ends', () => {
  const cups = JSON.parse(fs.readFileSync(path.join(__dirname, '../Tools/Lobby/Season13/cups.json')));
  for (const cup of cups) {
    const today = `2026-11-${15 + cup.weekday}`;
    const eventAt = time => season.events(ACCOUNT_ID, new Date(`${today}T${time}Z`)).events.find(event => event.eventId === cup.id);
    const session = eventAt('00:00:00.000');
    assert.equal(session.beginTime, `${today}T17:00:00.000Z`);
    assert.equal(eventAt('17:00:00.000').beginTime, session.beginTime);
    assert.equal(eventAt('19:59:59.999').beginTime, session.beginTime);
    assert.equal(Date.parse(eventAt('20:00:00.000').beginTime) - Date.parse(session.beginTime), 7 * 86400000);
  }
});

test('quest login grants the Season 13 challenges once and keeps their progress', t => {
  const profiles = new Profiles(fixture(t), templates);
  const items = profiles.command('athena', 'ClientQuestLogin').profileChanges[0].profile.items;
  const bundles = Object.values(items).filter(item => item.templateId.startsWith('ChallengeBundle:'));
  assert.ok(bundles.length > 0 && Object.values(items).some(item => item.templateId.startsWith('ChallengeBundleSchedule:')));
  const [questId] = bundles[0].attributes.grantedquestinstanceids;
  assert.equal(items[questId].attributes.quest_state, 'Active');
  items[questId].attributes.quest_state = 'Claimed';
  items['QS12-old_quest'] = { templateId: 'Quest:old_quest', quantity: 1, attributes: {} };
  const again = profiles.command('athena', 'ClientQuestLogin').profileChanges[0].profile.items;
  assert.equal(again[questId].attributes.quest_state, 'Claimed');
  assert.equal(again['QS12-old_quest'], undefined);
  profiles.command('athena', 'AthenaPinQuest', { pinnedQuest: questId });
  assert.equal(profiles.data.athena.stats.attributes.pinned_quest, questId);
  const revision = profiles.data.athena.rvn;
  assert.equal(profiles.command('athena', 'SetHardcoreModifier', {}).profileRevision, revision);
});

test('the item shop is random each UTC day, stable within it, priced by rarity and without default or NPC items', () => {
  const rarities = ['Uncommon', 'Rare', 'Epic', 'Legendary'];
  const templates = [...Array(60).keys()].flatMap(i => [`AthenaCharacter:CID_${i}`, `AthenaPickaxe:Pickaxe_ID_${i}`, `AthenaGlider:Glider_ID_${i}`, `AthenaDance:EID_${i}`, `AthenaItemWrap:Wrap_${i}`, `AthenaBackpack:BID_${i}`])
    .concat(['AthenaCharacter:CID_NPC_Test', 'AthenaCharacter:CID_001_Athena_Commando_F_Default', 'AthenaPickaxe:Pickaxe_Common']);
  const metadata = Object.fromEntries(templates.map((template, i) => [template, { rarity: template.endsWith('_Common') ? 'Common' : rarities[i % 4] }]));
  const offers = date => season.catalog({ templates, metadata }, date).storefronts
    .filter(storefront => Object.hasOwn(season.SHOP_STOREFRONTS, storefront.name)).flatMap(storefront => storefront.catalogEntries);
  const morning = offers(new Date('2026-10-12T00:00:01Z')), evening = offers(new Date('2026-10-12T23:59:59Z')), tomorrow = offers(new Date('2026-10-13T00:00:01Z'));
  const ids = list => list.map(entry => entry.offerId);
  assert.equal(morning.length, 24);
  const rows = season.contentPages('en').shopSections.sectionList.sections;
  assert.deepEqual(rows.map(row => row.sectionDisplayName), ['Featured', 'Daily', 'Special Offers', 'More Items']);
  assert.deepEqual(Object.keys(season.shopSectionEnds('end')), rows.map(row => row.sectionId));
  for (const { sectionId } of rows) {
    const items = morning.filter(entry => entry.meta.SectionId === sectionId);
    assert.equal(items.length, 6);
    assert.equal(items.filter(item => item.meta.TileSize === 'Normal').length, sectionId.startsWith('Daily') ? 2 : 6);
    assert.ok(items.every(entry => entry.meta.LayoutId === sectionId + '.99' && entry.meta.textBackgroundColor === '#080E19'));
  }
  const display = season.catalog({ templates, metadata }, new Date('2026-10-12T00:00:01Z'), { gameLayout: true })
    .storefronts.filter(store => Object.hasOwn(season.SHOP_STOREFRONTS, store.name));
  const entries = name => display.find(store => store.name === name).catalogEntries;
  const featured = entries('BRWeeklyStorefront');
  assert.equal(featured.length, 4);
  assert.ok(featured.every(e => e.offerId.startsWith('AthenaCharacter:')));
  for (const name of ['BRDailyStorefront', 'BRSpecialDaily']) {
    const cards = entries(name);
    assert.equal(cards.length, 8);
    assert.ok(cards.slice(0, 2).every(e => e.offerId.startsWith('AthenaCharacter:') && e.meta.TileSize === 'Normal'));
    assert.ok(cards.slice(2).every(e => e.meta.TileSize === 'Small'));
  }
  const displayed = display.flatMap(store => store.catalogEntries);
  const purchases = list => list.map(({ offerId, prices, itemGrants, requirements }) =>
    JSON.stringify([offerId, prices, itemGrants, requirements])).sort();
  assert.deepEqual(purchases(displayed), purchases(morning));
  for (const entry of displayed)
    assert.deepEqual(Object.fromEntries(entry.metaInfo.map(m => [m.key, m.value])), entry.meta);
  assert.deepEqual(ids(evening), ids(morning));
  assert.notDeepEqual(ids(tomorrow), ids(morning));
  assert.equal(new Set(ids(morning)).size, morning.length);
  assert.ok([...morning, ...tomorrow].every(entry => !/NPC|Default|_Common/.test(entry.offerId)));
  const characters = morning.filter(entry => entry.offerId.startsWith('AthenaCharacter:'));
  assert.ok(characters.every(entry => entry.prices[0].finalPrice === { Uncommon: 800, Rare: 1200, Epic: 1500, Legendary: 2000 }[metadata[entry.offerId].rarity]));
  assert.equal(season.catalog({ templates, metadata }, new Date('2026-10-12T15:00:00Z')).expiration, '2026-10-13T00:00:00.000Z');
});

test('wallets start with 3000 V-Bucks and keep subsequent credits across restarts', t => {
  const directory = fixture(t), profiles = new Profiles(directory, templates);
  assert.equal(profiles.wallet().quantity, 3000);
  const core = profiles.data.common_core, revision = core.rvn;
  assert.equal(profiles.addVbucks(1250), 4250);
  assert.equal(core.rvn, revision + 1);
  assert.equal(new Profiles(directory, templates).wallet().quantity, 4250);
});
test('the legacy automatic starting grant migrates once while preserving rewards and purchase history', t => {
  const directory = fixture(t), profiles = new Profiles(directory, templates);
  delete profiles.data.vbucksStartingBalanceVersion;
  profiles.wallet().quantity = 10000000;
  profiles.save();
  assert.equal(new Profiles(directory, templates).wallet().quantity, 3000);
  assert.equal(new Profiles(directory, templates).wallet().quantity, 3000);

  delete profiles.data.vbucksStartingBalanceVersion;
  profiles.data.matchRewards = { ['ab'.repeat(16)]: { kills: 2, victory: true } };
  profiles.data.common_core.stats.attributes.mtx_purchase_history.purchases = [
    { totalMtxPaid: 1200 }, { totalMtxPaid: 2000, refundDate: '2026-10-17T12:00:00.000Z' },
  ];
  profiles.wallet().quantity = 10000000 + 450 - 1200;
  const revision = profiles.data.common_core.rvn;
  profiles.save();
  const migrated = new Profiles(directory, templates);
  assert.equal(migrated.wallet().quantity, 2250);
  assert.equal(migrated.data.common_core.rvn, revision + 1);
  assert.equal(migrated.data.common_core.stats.attributes.mtx_purchase_history.purchases.length, 2);
  assert.deepEqual(migrated.data.matchRewards, profiles.data.matchRewards);
  migrated.addVbucks(10000);
  assert.equal(new Profiles(directory, templates).wallet().quantity, 12250);

  delete migrated.data.vbucksStartingBalanceVersion;
  migrated.wallet().quantity = 4567; migrated.save();
  assert.equal(new Profiles(directory, templates).wallet().quantity, 4567, 'custom balances are preserved');
});
test('V-Bucks additions validate amounts and roll back a failed save', t => {
  const profiles = new Profiles(fixture(t), templates), core = profiles.data.common_core, revision = core.rvn;
  for (const amount of [-100, 0, 1.5, '100', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER])
    assert.throws(() => profiles.addVbucks(amount), /V-Bucks invalide/);
  assert.equal(profiles.wallet().quantity, 3000);
  assert.equal(core.rvn, revision);
  const save = profiles.save;
  profiles.save = () => { throw new Error('disk unavailable'); };
  assert.throws(() => profiles.addVbucks(100), /disk unavailable/);
  assert.equal(profiles.wallet().quantity, 3000);
  assert.equal(core.rvn, revision);
  profiles.save = save;
  assert.equal(profiles.addVbucks(100), 3100);
});
test('shop purchases spend V-Bucks, grant the item and can be refunded', t => {
  const directory = fixture(t), profiles = new Profiles(directory, templates);
  const core = profiles.command('common_core', 'QueryProfile').profileChanges[0].profile;
  assert.ok(Object.values(core.items).some(item => item.templateId.startsWith('HomebaseBannerIcon:')));
  const vbucks = core.items.Currency.quantity;
  // Every build cosmetic is owned, so give up one of today's offers first.
  const offer = season.catalog(profiles).storefronts.flatMap(s => s.catalogEntries).find(o => o.refundable && o.offerId.startsWith('AthenaCharacter:'));
  const offerId = offer.offerId, price = offer.prices[0].finalPrice;
  delete profiles.data.athena.items[offerId];
  const bought = profiles.command('common_core', 'PurchaseCatalogEntry', { offerId, purchaseQuantity: 1, currency: 'MtxCurrency', expectedTotalPrice: price });
  assert.equal(bought.profileChanges[0].profile.items.Currency.quantity, vbucks - price);
  assert.equal(bought.notifications[0].lootResult.items[0].itemType, offerId);
  assert.equal(bought.multiUpdate[0].profileId, 'athena');
  assert.ok(bought.multiUpdate[0].profileChanges[0].profile.items[offerId]);
  assert.throws(() => profiles.command('common_core', 'PurchaseCatalogEntry', { offerId }), /déjà possédé/);
  const [purchase] = profiles.data.common_core.stats.attributes.mtx_purchase_history.purchases;
  // Reload a receipt saved before the native history flags were added.
  delete purchase.bHasBeenRefunded;
  delete purchase.refundable;
  purchase.gameContext = '';
  profiles.save();
  const restored = new Profiles(directory, templates);
  const history = restored.data.common_core.stats.attributes.mtx_purchase_history;
  assert.equal(history.purchases[0].refundable, true);
  assert.equal(history.purchases[0].gameContext, 'Athena');
  assert.equal(history.purchases[0].bHasBeenRefunded, false);
  const refunded = restored.command('common_core', 'RefundMtxPurchase', { purchaseId: purchase.purchaseId });
  assert.equal(history.purchases[0].bHasBeenRefunded, true);
  assert.equal(refunded.profileChanges[0].profile.items.Currency.quantity, vbucks);
  assert.equal(refunded.multiUpdate[0].profileChanges[0].profile.items[offerId], undefined);
  restored.command('common_core', 'SetAffiliateName', { affiliateName: 'mycode' });
  assert.equal(new Profiles(directory, templates).data.common_core.stats.attributes.mtx_affiliate, 'mycode');
});

test('lobby hotfix replaces the cooked frontend modes with Solo, Duo and both LateGame modes', async t => {
  const server = createServer(fixture(t));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const files = (await request(port, '/fortnite/api/cloudstorage/system')).json;
  const runtimeOptions = await request(port, '/fortnite/api/cloudstorage/system/DefaultRuntimeOptions.ini');
  assert.equal(runtimeOptions.status, 200);
  const optionsText = runtimeOptions.raw.toString();
  assert.match(optionsText, /^\[\/Script\/FortniteGame\.FortRuntimeOptions\]\s*(?:;[^\n]*\s*)*bUseTournamentAnonymousOverrideEnabled=false$/m);
  assert.doesNotMatch(optionsText, /^(?:bUseTournamentAnonymousOverrideEnabled=true|bAnonymousMode=|bHideOtherPlayerNames=)/mi);
  const file = files.find(entry => entry.filename === 'DefaultGame.ini');
  assert.ok(file);
  const response = await request(port, '/fortnite/api/cloudstorage/system/DefaultGame.ini');
  assert.equal(response.status, 200);
  assert.equal(file.hash256, crypto.createHash('sha256').update(response.raw).digest('hex'));
  const section = response.raw.toString().split(/^\[/m).find(block => block.startsWith('/Script/FortniteGame.FortGameInstance]')) || '';
  assert.match(section, /^!FrontEndPlaylistData=ClearArray$/m);
  const entries = [...section.matchAll(/^\+FrontEndPlaylistData=\(PlaylistName=(\w+), PlaylistAccess=\((.*)\)\)$/gm)];
  assert.deepEqual(entries.map(entry => entry[1]), ['Playlist_Showdown_Solo', 'Playlist_Showdown_Duos', 'Playlist_DefaultSolo', 'Playlist_DefaultDuo']);
  for (const entry of entries) assert.match(entry[2], /(?:^|, )bEnabled=true(?:,|$)/);
});

test('device profile hotfix stops the lobby from queuing the match shader set', async t => {
  const server = createServer(fixture(t));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  assert.ok((await request(port, '/fortnite/api/cloudstorage/system')).json.some(file => file.filename === 'DefaultDeviceProfiles.ini'));
  const ini = (await request(port, '/fortnite/api/cloudstorage/system/DefaultDeviceProfiles.ini')).raw.toString();
  // The Mac profile sets the mask to 1 and the first entry wins, so the hotfix must remove it.
  const section = ini.split(/^\[/m).find(block => block.startsWith('MacClient DeviceProfile]')) || '';
  assert.match(section, /^-CVars=r\.ShaderPipelineCache\.GameFileMaskEnabled=1$/m);
  assert.match(section, /^\+CVars=r\.ShaderPipelineCache\.GameFileMaskEnabled=0$/m);
});

test('Mac TCP XMPP handles fragmented authentication, stream restart, binding and roster', async t => {
  const tokens = new Map([['local-test-token', ACCOUNT_ID]]), server = createTcpXmpp(tokens);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const socket = net.connect(server.address().port, '127.0.0.1');
  t.after(() => { socket.destroy(); server.closeClients(); server.close(); });
  let received = '';
  socket.on('data', chunk => { received += chunk.toString(); });
  const until = fragment => new Promise((resolve, reject) => {
    if (received.includes(fragment)) return resolve();
    const timer = setTimeout(() => { socket.off('data', check); reject(new Error(`TCP XMPP did not return ${fragment}`)); }, 2000);
    const check = () => { if (received.includes(fragment)) { clearTimeout(timer); socket.off('data', check); resolve(); } };
    socket.on('data', check);
  });
  const stream = '<stream:stream xmlns="jabber:client" xmlns:stream="http://etherx.jabber.org/streams" to="localhost" version="1.0">';
  socket.write('<?xml version="1.0"?>' + stream.slice(0, 25));
  socket.write(stream.slice(25));
  await until('<mechanism>PLAIN</mechanism>');
  const auth = Buffer.from(`\0${ACCOUNT_ID}\0local-test-token`).toString('base64');
  socket.write(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${auth}</auth>`);
  await until('<success');
  socket.write(stream); await until('<bind xmlns=');
  socket.write('<iq type="set" id="bind-mac"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>Fortnite:Mac:local</resource></bind></iq>');
  await until(`<jid>${ACCOUNT_ID}@localhost/Fortnite:Mac:local</jid>`);
  socket.write('<iq type="get" id="roster"><query xmlns="jabber:iq:roster"/></iq>');
  await until('<query xmlns="jabber:iq:roster"/>');
  const invalid = net.connect(server.address().port, '127.0.0.1');
  t.after(() => invalid.destroy());
  const failed = new Promise(resolve => { invalid.on('data', data => resolve(data.toString())); });
  invalid.write('<auth mechanism="PLAIN">' + Buffer.from('\0local\0invalid').toString('base64') + '</auth>');
  assert.match(await failed, /not-authorized/);
});

test('local region probe echoes UDP payload unchanged', async t => {
  const server = createQosServer(0), client = dgram.createSocket('udp4');
  t.after(() => { client.close(); server.close(); });
  await new Promise(resolve => server.once('listening', resolve));
  const payload = crypto.randomBytes(24);
  const response = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Local QoS did not respond')), 2000);
    client.once('message', data => { clearTimeout(timer); resolve(data); });
  });
  client.send(payload, server.address().port, '127.0.0.1');
  assert.deepEqual(await response, payload);
});

test('XMPP WebSocket authenticates a local token and binds the Fortnite resource', async t => {
  const server = createServer(fixture(t));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const login = await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'password' } });
  const socket = net.connect(port, '127.0.0.1');
  t.after(() => { socket.destroy(); server.close(); });
  let received = '';
  socket.on('data', chunk => { received += chunk.toString(); });
  const until = fragment => new Promise((resolve, reject) => {
    if (received.includes(fragment)) return resolve();
    const timer = setTimeout(() => { socket.off('data', check); reject(new Error(`XMPP did not return ${fragment}`)); }, 2000);
    const check = () => { if (received.includes(fragment)) { clearTimeout(timer); socket.off('data', check); resolve(); } };
    socket.on('data', check);
  });
  const send = text => {
    const payload = Buffer.from(text), mask = crypto.randomBytes(4);
    const header = Buffer.alloc(payload.length < 126 ? 2 : 4); header[0] = 0x81;
    if (payload.length < 126) header[1] = 128 | payload.length;
    else { header[1] = 128 | 126; header.writeUInt16BE(payload.length, 2); }
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    socket.write(Buffer.concat([header, mask, payload]));
  };
  socket.write('GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: xmpp\r\nSec-WebSocket-Key: ' + crypto.randomBytes(16).toString('base64') + '\r\n\r\n');
  await until('101 Switching Protocols');
  send('<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="localhost" version="1.0"/>');
  await until('<mechanism>PLAIN</mechanism>');
  const auth = Buffer.from(`\0${ACCOUNT_ID}\0${login.json.access_token}`).toString('base64');
  send(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${auth}</auth>`);
  await until('<success');
  send('<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="localhost" version="1.0"/>');
  await until('<bind xmlns=');
  send('<iq xmlns="jabber:client" type="set" id="bind-local"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>Fortnite:Mac</resource></bind></iq>');
  await until(`<jid>${ACCOUNT_ID}@localhost/Fortnite:Mac</jid>`);
});

test('display name comes from account.json and falls back to player', t => {
  const dir = fixture(t), file = path.join(dir, 'account.json');
  assert.equal(readDisplayName(dir), 'player');
  fs.writeFileSync(file, JSON.stringify({ displayName: 'Saturne_42' }));
  assert.equal(readDisplayName(dir), 'Saturne_42');
  fs.writeFileSync(file, '{bad');
  assert.equal(readDisplayName(dir), 'player');
  fs.writeFileSync(file, JSON.stringify({ displayName: 'Jean Luc' }));
  assert.equal(readDisplayName(dir), 'player');
});
test('account routes, login and the public profile use the chosen display name', async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'account.json'), JSON.stringify({ displayName: 'Nova' }));
  const server = createServer(dir);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  assert.equal((await request(port, `/account/api/public/account/${ACCOUNT_ID}`)).json.displayName, 'Nova');
  const login = await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'password' } });
  assert.equal(login.json.displayName, 'Nova');
  const verified = await request(port, '/account/api/oauth/verify', { headers: { authorization: `bearer ${login.json.access_token}` } });
  assert.equal(verified.json.displayName, 'Nova');
  assert.equal(new Profiles(dir, templates).data.common_public.stats.attributes.homebase_name, 'Nova');
});
test('a SaturnFN server account gets its own id, locker and stats beside the local ones', async t => {
  const dir = fixture(t), accountId = 'ab'.repeat(16);
  assert.deepEqual(readIdentity(dir), { accountId: ACCOUNT_ID, displayName: 'player' });
  fs.writeFileSync(path.join(dir, 'account.json'), JSON.stringify({ displayName: 'Player', accountId: 'not-hex' }));
  assert.deepEqual(readIdentity(dir), { accountId: ACCOUNT_ID, displayName: 'Player' });
  const local = new Profiles(dir, templates);
  local.equip({ slotName: 'Character', itemToSlot: 'AthenaCharacter:CID_Test', indexWithinSlot: 0 }); local.save();
  const localToken = 'c'.repeat(64);
  new LocalSessions(dir).set(localToken, ACCOUNT_ID, Date.now() + 60000);

  fs.writeFileSync(path.join(dir, 'account.json'), JSON.stringify({ displayName: 'Nova', accountId, server: 'https://saturn.example' }));
  assert.deepEqual(readIdentity(dir), { accountId, displayName: 'Nova' });
  assert.equal(accountDir(dir, accountId), path.join(dir, 'accounts', accountId));
  assert.equal(accountDir(dir, ACCOUNT_ID), dir);
  const server = createServer(dir);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const login = await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'password' } });
  assert.deepEqual([login.json.account_id, login.json.displayName], [accountId, 'Nova']);
  assert.equal((await request(port, '/account/api/oauth/verify', { headers: { authorization: `bearer ${localToken}` } })).status, 401,
    'a token of the local account does not open the server account');
  const profile = await request(port, `/fortnite/api/game/v2/profile/${accountId}/client/QueryProfile?profileId=athena`, { method: 'POST', body: {} });
  assert.equal(profile.json.profileChanges[0].profile.accountId, accountId);
  assert.equal((await request(port, `/fortnite/api/game/v2/profile/${ACCOUNT_ID}/client/QueryProfile?profileId=athena`, { method: 'POST', body: {} })).status, 404);
  assert.ok(fs.existsSync(path.join(dir, 'accounts', accountId, 'profiles.json')));
  const localLocker = JSON.parse(fs.readFileSync(path.join(dir, 'profiles.json'))).athena;
  assert.equal(localLocker.accountId, ACCOUNT_ID);
  assert.equal(localLocker.items.sandbox_loadout.attributes.locker_slots_data.slots.Character.items[0], 'AthenaCharacter:CID_Test');
  assert.equal(server.matchmaking.accountId, accountId);
});
test('match stats record start and end with duration and xp, keeping the last entries', t => {
  const dir = fixture(t); let clock = new Date('2026-10-16T18:00:00.000Z');
  const stats = new MatchStats(dir, { now: () => clock, limit: 3 });
  stats.start({ matchId: 'm1', mode: 'solo' }, 640);
  clock = new Date('2026-10-16T18:20:34.000Z');
  stats.finish({ matchId: 'm1' }, 'completed');
  assert.deepEqual(stats.read().matches[0], { id: 'm1', mode: 'solo', startedAt: '2026-10-16T18:00:00.000Z',
    endedAt: '2026-10-16T18:20:34.000Z', durationSeconds: 1234, xpGained: 640, result: 'completed' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'))), stats.read());
  for (const id of ['m2', 'm3', 'm4', 'm5']) stats.start({ matchId: id, mode: 'duo' }, 100);
  assert.deepEqual(stats.read().matches.map(m => m.id), ['m3', 'm4', 'm5']);
  const before = JSON.stringify(stats.read());
  stats.finish({ matchId: 'unknown' }, 'failed');
  assert.equal(JSON.stringify(stats.read()), before);
  fs.writeFileSync(path.join(dir, 'stats.json'), '{"schema":1,"matc');
  assert.deepEqual(new MatchStats(dir).read(), { schema: 1, matches: [] });
});
test('recordMatchPlayed returns the xp it added', t => {
  const profiles = new Profiles(fixture(t), templates), attributes = profiles.data.athena.stats.attributes;
  const before = attributes.xp, gained = profiles.recordMatchPlayed();
  assert.ok(Number.isInteger(gained) && gained >= 25 && gained <= 249);
  assert.equal(attributes.xp, before + gained);
});
test('match rewards credit cumulative kills and one victory, with wallet revisions and replay protection across restarts', t => {
  const directory = fixture(t), match = 'ab'.repeat(16), second = 'cd'.repeat(16);
  let profiles = new Profiles(directory, templates);
  const core = profiles.data.common_core, athena = profiles.data.athena;
  const before = { balance: profiles.wallet().quantity, coreRevision: core.rvn, coreCommand: core.commandRevision,
    athenaRevision: athena.rvn, wins: athena.stats.attributes.lifetime_wins };
  assert.equal(profiles.recordMatchRewards(match, { kills: 0, victory: false }), 0);
  assert.equal(profiles.recordMatchRewards(match, { kills: 2, victory: false }), 100);
  assert.throws(() => profiles.command('matchRewards', 'QueryProfile'), /Unknown profile/, 'the reward ledger is private server data');
  assert.equal(core.rvn, before.coreRevision + 1);
  assert.equal(core.commandRevision, before.coreCommand + 1);
  assert.equal(athena.rvn, before.athenaRevision + 1, 'eliminations earn season XP');
  assert.equal(profiles.data.progression.totalXp, 2 * 1875);
  assert.equal(profiles.recordMatchRewards(match, { kills: 5, victory: true }), 250);
  assert.equal(profiles.wallet().quantity, before.balance + 350);
  assert.equal(athena.stats.attributes.lifetime_wins, before.wins + 1);
  assert.equal(athena.rvn, before.athenaRevision + 2);
  assert.equal(profiles.data.progression.totalXp, 5 * 1875 + 10000, 'each elimination and the win count once');
  assert.deepEqual([athena.stats.attributes.level, athena.stats.attributes.xp, athena.stats.attributes.book_level], [1, 19375, 1]);
  profiles = new Profiles(directory, templates);
  const revision = profiles.data.common_core.rvn;
  assert.equal(profiles.recordMatchRewards(match, { kills: 5, victory: true }), 0);
  assert.equal(profiles.recordMatchRewards(match, { kills: 2, victory: false }), 0);
  assert.equal(profiles.data.common_core.rvn, revision);
  assert.equal(profiles.wallet().quantity, before.balance + 350);
  assert.equal(profiles.data.athena.stats.attributes.lifetime_wins, before.wins + 1);
  assert.equal(profiles.recordMatchRewards(second, { kills: 0, victory: true }), 100, 'a win needs no kill');
  assert.equal(new Profiles(directory, templates).wallet().quantity, before.balance + 450);
});
test('match rewards reject malformed counters and retry a credit whose persistence failed', t => {
  const profiles = new Profiles(fixture(t), templates), match = 'ab'.repeat(16), before = profiles.wallet().quantity;
  for (const rewards of [{ kills: -1, victory: false }, { kills: 1001, victory: false }, { kills: 1.5, victory: false },
    { kills: '1', victory: false }, { kills: 1, victory: 1 }, { kills: 1 }, { victory: true }])
    assert.throws(() => profiles.recordMatchRewards(match, rewards), /invalides/);
  assert.throws(() => profiles.recordMatchRewards('__proto__', { kills: 1, victory: false }), /invalides/);
  assert.equal(profiles.wallet().quantity, before);
  const save = profiles.save;
  profiles.save = () => { throw new Error('disk unavailable'); };
  assert.throws(() => profiles.recordMatchRewards(match, { kills: 1, victory: true }), /disk unavailable/);
  assert.equal(profiles.wallet().quantity, before);
  assert.equal(profiles.data.athena.stats.attributes.lifetime_wins, 0);
  profiles.save = save;
  assert.equal(profiles.recordMatchRewards(match, { kills: 1, victory: true }), 150);
  assert.equal(profiles.recordMatchRewards('cd'.repeat(16), { kills: 1000, victory: false }), 50000, 'placed NPCs also count');
});
test('LateGame V-Bucks pay 50 per elimination and 100 for a win, once per match', t => {
  const directory = fixture(t), match = 'ab'.repeat(16);
  let profiles = new Profiles(directory, templates);
  const before = profiles.wallet().quantity, wins = profiles.data.athena.stats.attributes.lifetime_wins;
  assert.equal(profiles.recordLateGameVbucks(match, { kills: 1, victory: false }), 50);
  assert.equal(profiles.recordLateGameVbucks(match, { kills: 3, victory: true }), 200);
  profiles = new Profiles(directory, templates);
  assert.equal(profiles.recordLateGameVbucks(match, { kills: 3, victory: true }), 0, 'a repeated table never pays twice');
  assert.equal(profiles.recordLateGameVbucks('cd'.repeat(16), { kills: 0, victory: true }), 100);
  assert.equal(profiles.wallet().quantity, before + 350);
  assert.equal(profiles.data.athena.stats.attributes.lifetime_wins, wins, 'LateGame wins stay out of the Battle Royale count');
  for (const rewards of [{ kills: -1, victory: false }, { kills: 101, victory: false }, { kills: 1 }])
    assert.throws(() => profiles.recordLateGameVbucks(match, rewards), /invalides/);
});
test('a SaturnFN account holds only what the admin gave it; the local account keeps the whole build', t => {
  const dir = fixture(t), accountId = 'cd'.repeat(16), folder = path.join(dir, 'accounts', accountId);
  const build = [...templates, 'AthenaCharacter:CID_556_Athena_Commando_F_RebirthDefaultA'];
  const cosmetics = profiles => Object.keys(profiles.data.athena.items).filter(id => id.startsWith('Athena')).sort();
  assert.equal(readOwnership(dir, ACCOUNT_ID), null);
  assert.deepEqual(cosmetics(new Profiles(dir, build)), [...build].sort());
  assert.ok(BASE_ITEMS.includes('AthenaPickaxe:DefaultPickaxe') && BASE_ITEMS.includes('AthenaDance:EID_DanceMoves'));

  const identity = { accountId, displayName: 'Nova' };
  let account = new Profiles(dir, build, identity);
  assert.deepEqual(cosmetics(account), ['AthenaCharacter:CID_556_Athena_Commando_F_RebirthDefaultA', 'AthenaGlider:DefaultGlider', 'AthenaPickaxe:DefaultPickaxe']);
  assert.equal(account.data.athena.items.sandbox_loadout.attributes.locker_slots_data.slots.Character.items[0], 'AthenaCharacter:CID_556_Athena_Commando_F_RebirthDefaultA');
  assert.throws(() => account.equip({ slotName: 'Character', itemToSlot: 'AthenaCharacter:CID_Test' }), /non débloqué/);
  assert.throws(() => account.command('common_core', 'PurchaseCatalogEntry', { offerId: 'any' }), /Boutique fermée/);

  fs.writeFileSync(path.join(folder, 'locker.json'), JSON.stringify({ fullLocker: false, items: ['athenacharacter:cid_test', 'AthenaDance:EID_Test'] }));
  account = new Profiles(dir, build, identity);
  account.equip({ slotName: 'Character', itemToSlot: 'AthenaCharacter:CID_Test', indexWithinSlot: 0 });
  account.equip({ slotName: 'Dance', itemToSlot: 'AthenaDance:EID_Test', indexWithinSlot: 2 });
  account.save();
  // Taken back by the admin: the items and their slots go, the other choices stay.
  fs.writeFileSync(path.join(folder, 'locker.json'), JSON.stringify({ fullLocker: false, items: ['AthenaDance:EID_Test'] }));
  account = new Profiles(dir, build, identity);
  const { slots } = account.data.athena.items.sandbox_loadout.attributes.locker_slots_data;
  assert.equal(account.data.athena.items['AthenaCharacter:CID_Test'], undefined);
  assert.equal(slots.Character.items[0], 'AthenaCharacter:CID_556_Athena_Commando_F_RebirthDefaultA');
  assert.equal(slots.Dance.items[2], 'AthenaDance:EID_Test');
  assert.equal(account.data.athena.stats.attributes.favorite_dance[2], 'AthenaDance:EID_Test');

  fs.writeFileSync(path.join(folder, 'locker.json'), JSON.stringify({ fullLocker: true, items: [] }));
  assert.equal(readOwnership(dir, accountId), null);
  assert.deepEqual(cosmetics(new Profiles(dir, build, identity)), [...build].sort());
  fs.writeFileSync(path.join(folder, 'locker.json'), '{broken');
  assert.deepEqual([...readOwnership(dir, accountId)].sort(), BASE_ITEMS.map(item => item.toLowerCase()).sort());
});
test('the host answers another Mac player’s profile with the base items, kept in memory only', async t => {
  const dir = fixture(t), visitor = 'ef'.repeat(16);
  const server = createServer(dir);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const query = route => request(port, `/fortnite/api/game/v2/profile/${visitor}/${route}/QueryProfile?profileId=athena`, { method: 'POST', body: {} });
  const answer = await query('dedicated_server');
  assert.equal(answer.status, 200);
  const profile = answer.json.profileChanges[0].profile;
  assert.equal(profile.accountId, visitor);
  assert.deepEqual(Object.keys(profile.items).filter(id => id.startsWith('Athena')).sort(), ['AthenaGlider:DefaultGlider', 'AthenaPickaxe:DefaultPickaxe']);
  assert.equal((await query('public')).status, 200);
  assert.equal((await query('client')).status, 404, 'a client never reads another account’s profile');
  assert.equal(fs.existsSync(path.join(dir, 'accounts', visitor)), false);
});

test('What-A-World uses the existing first landing quest once, separately from ordinary host XP', t => {
  const directory = fixture(t), profile = new Profiles(directory, templates);
  profile.command('athena', 'ClientQuestLogin');
  const objective = 'quest_s13_feat_land_firsttime_obj0';
  assert.equal(profile.needsLandingFeat(), true);
  assert.ok(!profile.trackedQuests().some(q => q.objectives.some(o => o.name === objective)));
  assert.deepEqual(profile.recordQuestProgress('landing1', { [objective]: 1 }), ['Quest:quest_s13_feat_land_firsttime']);
  const again = new Profiles(directory, templates);
  again.command('athena', 'ClientQuestLogin');
  assert.equal(again.needsLandingFeat(), false);
  assert.deepEqual(again.recordQuestProgress('landing2', { [objective]: 1 }), []);
});

test('all 63 native legacy definitions accept only their own objectives and complete once', t => {
  const profile = new Profiles(fixture(t), templates);
  profile.command('athena', 'ClientQuestLogin');
  const feats = Object.values(season.quests.Quests).filter(q => q.templateId.startsWith('Quest:quest_s13_feat_'));
  assert.equal(feats.length, 63);
  for (const [i, feat] of feats.entries()) {
    const counts = Object.entries(feat.objectives).slice(0, feat.objectiveCompletionCount);
    assert.deepEqual(profile.recordNativeFeats('match' + i, Object.fromEntries(counts)), [feat.templateId], feat.templateId);
    assert.deepEqual(profile.recordNativeFeats('again' + i, Object.fromEntries(counts)), []);
  }
});

test('specialists and charge shotgun require one match, wins accumulate by format', t => {
  const profile = new Profiles(fixture(t), templates);
  profile.command('athena', 'ClientQuestLogin');
  const add = (id, key, n = 1) => profile.recordNativeFeats(id, { ['quest_s13_feat_' + key]: n });
  const spec = 'accolade_weaponspecialist__samematch_2_obj';
  assert.deepEqual(add('a', spec + 0), []);
  assert.deepEqual(add('b', spec + 1), []);
  assert.equal(add('b', spec + 4).length, 1);
  const charge = 'kill_chargeshotgun_singlematch_obj0';
  assert.deepEqual(add('a', charge, 3), []);
  assert.deepEqual(add('b', charge), []);
  assert.deepEqual(add('b', charge, 5), []);
  assert.equal(add('a', charge, 4).length, 1);
  for (let n = 0; n < 10; n++) profile.recordWinFeats('win' + n, n % 2 ? 'solo' : 'lategame_solo', 9);
  profile.recordWinFeats('win9', 'solo', 9);
  const state = key => profile.data.athena.items['QS13-quest_s13_feat_athenarank_' + key].attributes;
  assert.equal(state('solo_10x').quest_state, 'Claimed');
  assert.equal(state('solo_100x').completion_quest_s13_feat_athenarank_solo_100x_obj0, 10);
  assert.equal(state('solo_10elims').quest_state, 'Active');
  profile.recordWinFeats('duo', 'lategame_duo', 12);
  assert.equal(state('duo_1x').quest_state, 'Claimed');
  assert.equal(state('solo_10elims').quest_state, 'Active');
  profile.recordWinFeats('solo', 'solo', 10);
  assert.equal(state('solo_10elims').quest_state, 'Claimed');
});
