'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BATTLE_PASS, PASS_OFFER_ID, LEVEL_OFFER_ID, loadBattlePass, MAX_LEVEL, MAX_SEASON_LEVEL, MAX_TOTAL_XP, MATCH_XP,
  xpForLevel, progressFor, rewardsBetween, survivalXp } = require('../Tools/Lobby/season-progression');
const { Profiles } = require('../Tools/Lobby/profiles');
const season = require('../Tools/Lobby/season');
const { eligibleTemplates } = require('../Tools/Lobby/shop-selection');

const ACCOUNT = 'ef'.repeat(16);
const PASS_ITEMS = ['AthenaCharacter:CID_161_Athena_Commando_M_Drift', 'AthenaCharacter:CID_286_Athena_Commando_F_NeonCat',
  'AthenaDance:EID_Fresh', 'AthenaSkyDiveContrail:Trails_ID_074_DriftLightning', 'AthenaBackpack:BID_026_Brite'];
const TEMPLATES = ['AthenaCharacter:CID_556_Athena_Commando_F_RebirthDefaultA', 'AthenaPickaxe:DefaultPickaxe', 'AthenaGlider:DefaultGlider', ...PASS_ITEMS];

/** A SaturnFN server account that owns only its base items, as the VPS builds it. */
function account(t) {
  const saved = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-progression-'));
  t.after(() => fs.rmSync(saved, { recursive: true, force: true }));
  fs.writeFileSync(path.join(saved, 'account.json'), JSON.stringify({ accountId: ACCOUNT, displayName: 'Progress' }));
  fs.mkdirSync(path.join(saved, 'accounts', ACCOUNT), { recursive: true });
  fs.writeFileSync(path.join(saved, 'accounts', ACCOUNT, 'locker.json'), JSON.stringify({ fullLocker: false, items: [] }));
  fs.writeFileSync(path.join(saved, 'cosmetic-metadata.json'), '{}');
  return saved;
}

const buy = (profiles, offerId = PASS_OFFER_ID, purchaseQuantity = 1, expectedTotalPrice =
  profiles.battlePass.prices[offerId === PASS_OFFER_ID ? 'pass' : 'level'] * purchaseQuantity) =>
  profiles.command('common_core', 'PurchaseCatalogEntry', { offerId, purchaseQuantity, expectedTotalPrice, currency: 'MtxCurrency' });

test('the Season 13 curve: level 1 at 0 XP, 40,000 to level 2, level 100 at 7,570,000, level 200 at 13,741,250', () => {
  assert.equal(MAX_LEVEL, 100);
  assert.equal(MAX_SEASON_LEVEL, 200);
  assert.equal(xpForLevel(100), 7570000);
  assert.equal(MAX_TOTAL_XP, 13741250);
  assert.deepEqual(progressFor(0), { level: 1, xp: 0, xpToNext: 40000 });
  assert.deepEqual(progressFor(39999), { level: 1, xp: 39999, xpToNext: 40000 });
  assert.deepEqual(progressFor(40000), { level: 2, xp: 0, xpToNext: 40000 });
  assert.deepEqual(progressFor(125000), { level: 4, xp: 5000, xpToNext: 50000 });
  // Past the pass: Athena_Season13_ExtendedXP, 50,000 from 100 to 101 up to 75,000 from 199 to 200.
  assert.deepEqual(progressFor(7570000), { level: 100, xp: 0, xpToNext: 50000 });
  assert.deepEqual(progressFor(7620000 + 10), { level: 101, xp: 10, xpToNext: 50250 });
  assert.deepEqual(progressFor(MAX_TOTAL_XP - 1), { level: 199, xp: 74999, xpToNext: 75000 });
  assert.deepEqual(progressFor(MAX_TOTAL_XP), { level: 200, xp: 0, xpToNext: 0 });
  assert.deepEqual(progressFor(MAX_TOTAL_XP * 2), progressFor(MAX_TOTAL_XP), 'nothing past level 200');
  assert.deepEqual(progressFor(-5), progressFor(0));
});

test('past level 100 the season level climbs to 200 while the pass stays at its last tier', t => {
  const profiles = new Profiles(account(t), TEMPLATES);
  buy(profiles);
  profiles.addSeasonXp(3 * xpForLevel(100) + xpForLevel(150) + 1234);
  const owned = profiles.owned.size, wallet = profiles.wallet().quantity, attributes = profiles.data.athena.stats.attributes;
  assert.equal(attributes.level, 150);
  assert.equal(attributes.accountLevel, 150);
  assert.equal(attributes.xp, 1234);
  assert.equal(attributes.book_level, 100);
  assert.equal(profiles.data.progression.freeRewardedLevel, 100);
  assert.equal(profiles.data.progression.paidRewardedLevel, 100);
  assert.equal(profiles.addSeasonXp(MAX_TOTAL_XP), MAX_TOTAL_XP - xpForLevel(150) - 1234, 'XP stops at level 200');
  assert.equal(attributes.level, 200);
  assert.equal(attributes.xp, 0);
  assert.equal(profiles.owned.size, owned, 'no reward past the pass');
  assert.equal(profiles.wallet().quantity, wallet);
  assert.throws(() => buy(profiles, LEVEL_OFFER_ID), /désactivé/);
});

test('the Battle Pass rows: both rows of each tier, the whole pass worth 1,500 V-Bucks', () => {
  const first = rewardsBetween(0, 1);
  assert.ok(first.cosmetics.includes('AthenaCharacter:CID_161_Athena_Commando_M_Drift') && first.cosmetics.includes('AthenaCharacter:CID_286_Athena_Commando_F_NeonCat'));
  assert.equal(first.vbucks, 0);
  assert.equal(rewardsBetween(3, 4).vbucks, 100, 'tier 4 of the free row');
  assert.equal(rewardsBetween(0, 100).vbucks, 1500);
  assert.equal(rewardsBetween(0, 100, 'free').vbucks, 300);
  assert.equal(rewardsBetween(0, 100, 'paid').vbucks, 1200);
  assert.deepEqual(rewardsBetween(0, 1, 'free').cosmetics, []);
  assert.deepEqual(rewardsBetween(5, 5), { cosmetics: [], vbucks: 0 });
});

test('every level pays something, no cosmetic appears twice, and level 100 is a SaturnFN Series outfit', () => {
  for (let level = 1; level <= MAX_LEVEL; level++) {
    const { cosmetics, vbucks } = rewardsBetween(level - 1, level);
    assert.ok(cosmetics.length || vbucks, `niveau ${level} vide`);
  }
  const all = rewardsBetween(0, MAX_LEVEL).cosmetics;
  assert.equal(new Set(all.map(item => item.toLowerCase())).size, all.length);
  assert.deepEqual(rewardsBetween(99, 100, 'paid').cosmetics, ['AthenaCharacter:Character_FaithPerch']);
  assert.equal(require('../Tools/Cosmetics/Port/configs/lucyna-kushinada.json').series, 'saturnfn');
  const shop = require('../Tools/Lobby/Season13/shop.json'), exclusive = 'AthenaCharacter:Character_FaithPerch';
  const other = 'AthenaCharacter:Character_PlayfulAero';
  assert.deepEqual(eligibleTemplates({ templates: [exclusive, other] }, shop), [other], 'the level 100 outfit is never sold');
});

test('time played earns XP per minute, up to a cap', () => {
  assert.equal(survivalXp(0), 0);
  assert.equal(survivalXp(10 * 60000), 10 * MATCH_XP.perMinute);
  assert.equal(survivalXp(90 * 60000), MATCH_XP.maxMinutes * MATCH_XP.perMinute);
});

test('free rewards follow XP; buying the pass grants reached paid tiers, and progress survives restarts', t => {
  const saved = account(t), granted = [];
  class ServerProfiles extends Profiles { passItemsGranted(templates) {
    granted.push(...templates);
    fs.writeFileSync(path.join(saved, 'accounts', ACCOUNT, 'locker.json'), JSON.stringify({ fullLocker: false, items: [...this.owned] }));
  } }
  let profiles = new ServerProfiles(saved, TEMPLATES);
  const attributes = () => profiles.data.athena.stats.attributes;
  assert.deepEqual([attributes().level, attributes().xp, attributes().book_level, attributes().book_purchased], [1, 0, 1, false]);
  assert.ok(!profiles.owned.has(PASS_ITEMS[0]), 'paid rewards require a purchase');
  assert.ok(!profiles.owned.has(PASS_ITEMS[2]));
  const wallet = profiles.wallet().quantity, match = '12'.repeat(16);

  assert.equal(profiles.recordMatchTime(match, 20 * 60000), 15000);
  profiles.recordMatchXp("extra", "survival", 180000);
  assert.equal(profiles.recordMatchTime(match, 20 * 60000), 0, 'the same match counts once');
  assert.deepEqual([attributes().level, attributes().xp], [2, 20000]);
  assert.ok(profiles.owned.has(PASS_ITEMS[2]), 'tier 2 (free row)');
  assert.equal(profiles.recordLateGameResult(match, { kills: 2, placement: 1 }), 13750);
  profiles.recordMatchXp("extra2", "survival", 165000);
  assert.equal(attributes().level, 3);
  assert.ok(!profiles.owned.has('AthenaSkyDiveContrail:Trails_ID_074_DriftLightning'), 'tier 3 is withheld without the paid pass');
  const purchased = buy(profiles);
  assert.equal(attributes().book_purchased, true);
  for (const template of [PASS_ITEMS[0], PASS_ITEMS[1], PASS_ITEMS[3]]) {
    assert.ok(profiles.owned.has(template), 'purchasing catches up all reached paid tiers');
    assert.equal(profiles.data.athena.items[template].attributes.item_seen, false);
    assert.ok(purchased.notifications[0].lootResult.items.some(item => item.itemType === template));
  }
  assert.equal(purchased.multiUpdate[0].profileId, 'athena');
  assert.equal(profiles.wallet().quantity, wallet - 950);
  profiles.recordMatchXp('34'.repeat(16), 'survival', 40000);
  assert.equal(attributes().level, 4);
  assert.equal(profiles.wallet().quantity, wallet - 950 + 100, 'tier 4 pays its free V-Bucks once');
  assert.equal(new Set(granted).size, granted.length, 'nothing is granted twice');

  // The saved profile keeps its level; reopening grants nothing new.
  const before = granted.length;
  profiles = new ServerProfiles(saved, TEMPLATES);
  assert.deepEqual([attributes().level, profiles.data.progression.totalXp], [4, 125000]);
  assert.equal(granted.length, before);
  assert.equal(attributes().book_purchased, true);
  assert.ok(profiles.owned.has(PASS_ITEMS[0]));
  assert.equal(profiles.wallet().quantity, wallet - 950 + 100);
  assert.throws(() => profiles.recordMatchXp('bad id!', 'survival', 1), /invalide/);
  assert.throws(() => profiles.recordMatchXp(match, 'kills', 1), /invalide/);
});

test('the native Season 13 storefront exposes only the pass at the configured server prices', t => {
  const profiles = new Profiles(account(t), TEMPLATES);
  const entries = season.catalog(profiles).storefronts.find(store => store.name === 'BRSeason13').catalogEntries;
  assert.deepEqual(entries.map(entry => [entry.offerId, entry.prices[0].finalPrice, entry.refundable]),
    [[PASS_OFFER_ID, 950, false]]);
  profiles.battlePass = { ...BATTLE_PASS, prices: { pass: 1000, level: 200 } };
  assert.deepEqual(season.catalog(profiles).storefronts.find(store => store.name === 'BRSeason13').catalogEntries.map(entry => entry.prices[0].finalPrice), [1000]);
  assert.throws(() => buy(profiles, PASS_OFFER_ID, 1, 950), /prix/);
  buy(profiles);
  assert.equal(profiles.wallet().quantity, 2000);
});

test('pass purchases queue their native presentation boxes once, including for already owned rewards', t => {
  const profiles = new Profiles(account(t), TEMPLATES);
  const boxChanges = result => result.profileChanges.filter(change => change.changeType === 'itemAdded' && change.item.templateId.startsWith('GiftBox:'));
  const purchased = buy(profiles), [pass] = boxChanges(purchased);
  assert.equal(pass.item.templateId, 'GiftBox:GB_BattlePassPurchased');
  assert.ok(pass.item.attributes.lootList.some(loot => loot.itemType === PASS_ITEMS[0]));
  assert.equal(boxChanges(buy(profiles)).length, 0, 'a repeated callback never replays the purchase animation');
  profiles.command('common_core', 'RemoveGiftBox', { giftBoxItemIds: [pass.itemId] });
  assert.ok(!profiles.data.common_core.items[pass.itemId]);
  const full = new Profiles(account(t), TEMPLATES, undefined, new Set(TEMPLATES.map(template => template.toLowerCase())));
  const [owned] = boxChanges(buy(full));
  assert.ok(owned.item.attributes.lootList.some(loot => loot.itemType === PASS_ITEMS[0]), 'existing ownership does not skip the unlock animation');
});

test('cached tier IDs never grant levels or charge the wallet, even with a paid pass', t => {
  const profiles = new Profiles(account(t), TEMPLATES);
  for (const paid of [false, true]) {
    if (paid) buy(profiles);
    const before = structuredClone(profiles.data);
    for (const n of [1, 3, 99]) assert.throws(() => buy(profiles, LEVEL_OFFER_ID.toLowerCase(), n, n * 150), /désactivé/);
    assert.deepEqual(profiles.data, before);
  }
});

test('quarter XP survives reload, duplicate reports and crossing the pass cap', t => {
  const saved = account(t);
  let p = new Profiles(saved, TEMPLATES);
  assert.equal(p.recordMatchXp('a', 'survival', 159999), 39999);
  p = new Profiles(saved, TEMPLATES);
  assert.equal(p.recordMatchXp('a', 'survival', 159999), 0);
  assert.equal(p.recordMatchXp('a', 'survival', 160000), 1);
  assert.equal(p.data.athena.stats.attributes.level, 2);
  p.addSeasonXp((xpForLevel(100) - 40000) * 4 - 1);
  assert.equal(p.addSeasonXp(101), 101);
  assert.equal(p.data.progression.totalXp, xpForLevel(100) + 100);
});

test('invalid, unaffordable and failed purchases cannot change balances, rewards or history', t => {
  const profiles = new Profiles(account(t), TEMPLATES);
  const unchanged = attempt => {
    const before = structuredClone(profiles.data), owned = [...profiles.owned];
    assert.throws(attempt);
    assert.deepEqual(profiles.data, before);
    assert.deepEqual([...profiles.owned], owned);
  };
  profiles.wallet().quantity = 949;
  unchanged(() => buy(profiles));
  profiles.wallet().quantity = 950;
  for (const purchaseQuantity of [0, -1, 2, 1.5, '1', null, Number.MAX_SAFE_INTEGER]) unchanged(() => buy(profiles, PASS_OFFER_ID, purchaseQuantity));
  for (const expectedTotalPrice of [-1, 0, 949, '950', null]) unchanged(() => buy(profiles, PASS_OFFER_ID, 1, expectedTotalPrice));
  unchanged(() => profiles.command('athena', 'PurchaseCatalogEntry', { offerId: PASS_OFFER_ID, purchaseQuantity: 1, expectedTotalPrice: 950 }));
  unchanged(() => profiles.command('common_core', 'PurchaseCatalogEntry', { offerId: PASS_OFFER_ID, purchaseQuantity: 1, expectedTotalPrice: 950, currency: 'OtherCurrency' }));
  const save = profiles.save;
  profiles.save = () => { throw new Error('disk unavailable'); };
  unchanged(() => buy(profiles));
  profiles.save = save;
  buy(profiles);
  assert.equal(profiles.wallet().quantity, 0, 'an exact balance can purchase the pass');
  const bought = structuredClone(profiles.data);
  const repeated = buy(profiles);
  assert.deepEqual(profiles.data, bought);
  assert.deepEqual(repeated.profileChanges, []);
  assert.deepEqual(repeated.notifications, []);
  unchanged(() => buy(profiles, LEVEL_OFFER_ID));
});

test('purchasing late catches up paid V-Bucks without paying the free row twice', t => {
  const profiles = new Profiles(account(t), TEMPLATES);
  profiles.addSeasonXp(MAX_TOTAL_XP * 4);
  assert.equal(profiles.wallet().quantity, 3300);
  buy(profiles);
  assert.equal(profiles.wallet().quantity, 3300 - 950 + 1200);
  assert.equal(profiles.data.progression.paidRewardedLevel, 100);
  profiles.applyProgression();
  assert.equal(profiles.wallet().quantity, 3550);
});

test('native purchase deltas update wallet, pass, levels and rewards without replacing the open screen inventory', t => {
  const profiles = new Profiles(account(t), TEMPLATES);
  profiles.grantSeasonQuests();
  const client = structuredClone({ athena: profiles.data.athena, common_core: profiles.data.common_core });
  const apply = result => {
    const profile = client[result.profileId];
    assert.equal(result.profileChangesBaseRevision, profile.rvn);
    for (const change of result.profileChanges) {
      switch (change.changeType) {
        case 'statModified': profile.stats.attributes[change.name] = structuredClone(change.value); break;
        case 'itemAdded': profile.items[change.itemId] = structuredClone(change.item); break;
        case 'itemQuantityChanged': profile.items[change.itemId].quantity = change.quantity; break;
        default: assert.fail(`Unexpected screen reset/change: ${change.changeType}`);
      }
    }
    profile.rvn = result.profileRevision;
    profile.commandRevision = result.profileCommandRevision;
  };
  for (const [offer, quantity] of [[PASS_OFFER_ID, 1]]) {
    const result = buy(profiles, offer, quantity);
    for (const update of result.multiUpdate) apply(update);
    apply(result);
    for (const id of ['athena', 'common_core']) {
      assert.deepEqual(client[id].stats, profiles.data[id].stats);
      assert.deepEqual(client[id].items, profiles.data[id].items);
      assert.equal(client[id].rvn, profiles.data[id].rvn);
    }
  }
  assert.equal(client.athena.stats.attributes.book_purchased, true);
  assert.equal(client.athena.stats.attributes.level, 1);
  assert.equal(client.common_core.items.Currency.quantity, 2050);
});

test('legacy automatically granted passes migrate without resetting XP or duplicating tier rewards', t => {
  const saved = account(t), profiles = new Profiles(saved, TEMPLATES);
  profiles.data.progression = { version: 1, totalXp: xpForLevel(12), rewardedLevel: 12 };
  profiles.data.athena.stats.attributes.book_purchased = true;
  profiles.wallet().quantity = 3200;
  profiles.save();
  const migrated = new Profiles(saved, TEMPLATES);
  assert.equal(migrated.data.athena.stats.attributes.book_purchased, false);
  assert.equal(migrated.data.athena.stats.attributes.level, 12);
  assert.equal(migrated.wallet().quantity, 3200);
  buy(migrated);
  assert.equal(migrated.wallet().quantity, 2250, 'the previously granted paid currency is not granted again');
  const reloaded = new Profiles(saved, TEMPLATES);
  assert.equal(reloaded.data.progression.totalXp, xpForLevel(12));
  assert.equal(reloaded.data.athena.stats.attributes.book_purchased, true);
  assert.equal(reloaded.wallet().quantity, 2250);
});

test('editable tiers control free and paid cosmetics and V-Bucks, with validation of invalid configurations', t => {
  const saved = account(t), file = path.join(saved, 'battlepass.json');
  const config = { ...BATTLE_PASS, tiers: { 1: { free: { cosmetics: [PASS_ITEMS[2], 'AthenaCharacter:CID_Random', 'AthenaCharacter:CID_Missing'], vbucks: 10 },
    paid: { cosmetics: [PASS_ITEMS[4].split(':')[1]], vbucks: 20 } },
    2: { paid: { cosmetics: [PASS_ITEMS[3]], vbucks: 30 } } } };
  const write = value => fs.writeFileSync(file, JSON.stringify(value));
  write(config);
  const profiles = new Profiles(saved, TEMPLATES, undefined, undefined, { battlePass: loadBattlePass(file) });
  assert.ok(profiles.owned.has(PASS_ITEMS[2]));
  assert.ok(!profiles.owned.has('AthenaCharacter:CID_Random') && !profiles.owned.has('AthenaCharacter:CID_Missing'));
  assert.ok(!profiles.owned.has(PASS_ITEMS[4]));
  assert.equal(profiles.wallet().quantity, 3010);
  buy(profiles);
  assert.ok(profiles.owned.has(PASS_ITEMS[4]));
  assert.ok(!profiles.owned.has(PASS_ITEMS[0]), 'the replaced default reward is not granted');
  assert.equal(profiles.wallet().quantity, 2080);
  profiles.addSeasonXp(160000);
  assert.ok(profiles.owned.has(PASS_ITEMS[3]));
  assert.equal(profiles.wallet().quantity, 2110);
  for (const edit of [p => { p.prices.pass = -1; }, p => { p.prices.level = 1.5; },
    p => { p.tiers[101] = {}; }, p => { p.tiers[1].free.vbucks = -100; },
    p => { p.tiers[1].free.cosmetics = ['Currency:MtxPurchased']; },
    p => { p.tiers[1].free.cosmetics = [PASS_ITEMS[0], PASS_ITEMS[0].toLowerCase()]; },
    p => { p.xpToNextLevel = []; }, p => { p.tiers[1].premium = {}; }, p => { p.cosmeticRevision = 0; }]) {
    const invalid = structuredClone(config); edit(invalid); write(invalid);
    assert.throws(() => loadBattlePass(file), /battlepass.json/);
  }
  for (const invalid of [null, [], 'bad config']) { write(invalid); assert.throws(() => loadBattlePass(file), /configuration invalide/); }
});

test('the refreshed pass catches up cosmetics for reached tiers once, with no extra V-Bucks', t => {
  const saved = account(t);
  const oldDance = 'AthenaDance:EID_SuperheroBackflip', britePickaxe = 'AthenaPickaxe:Pickaxe_ID_026_Brite';
  const templates = [...TEMPLATES, oldDance, britePickaxe];
  const oldPass = structuredClone(BATTLE_PASS);
  delete oldPass.cosmeticRevision;
  oldPass.tiers[2].free.cosmetics = [oldDance];
  oldPass.tiers[11].paid.cosmetics = [];

  for (const paid of [false, true]) {
    let data;
    const storage = { load: () => structuredClone(data), save: profile => { data = structuredClone(profile); } };
    const old = new Profiles(saved, templates, undefined, new Set(), { storage, battlePass: oldPass });
    old.addSeasonXp(4 * xpForLevel(12));
    if (paid) buy(old);
    old.save();
    assert.ok(old.owned.has(oldDance));
    assert.ok(!old.owned.has(PASS_ITEMS[2]) && !old.owned.has(britePickaxe));
    const balance = old.wallet().quantity;
    const reopen = profile => new Profiles(saved, templates, undefined,
      new Set([...profile.owned].map(id => id.toLowerCase())), { storage });

    const updated = reopen(old);
    assert.equal(updated.wallet().quantity, balance);
    assert.equal(updated.data.athena.stats.attributes.level, 12);
    assert.equal(updated.owned.has(britePickaxe), paid);
    assert.ok(updated.owned.has(oldDance) && updated.owned.has(PASS_ITEMS[2]));
    assert.equal(updated.data.athena.items[PASS_ITEMS[2]].attributes.item_seen, false);
    const restarted = reopen(updated);
    assert.equal(restarted.wallet().quantity, balance);
    assert.equal(restarted.data.athena.rvn, updated.data.athena.rvn);

    if (!paid) {
      buy(restarted);
      assert.ok(restarted.owned.has(britePickaxe));
      assert.equal(restarted.wallet().quantity, balance - BATTLE_PASS.prices.pass + BATTLE_PASS.tiers[12].paid.vbucks);
    }
  }
});

test('a failed save leaves the XP and the locker as they were', t => {
  const profiles = new Profiles(account(t), TEMPLATES), save = profiles.save;
  profiles.save = () => { throw new Error('disk unavailable'); };
  assert.throws(() => profiles.recordMatchTime('56'.repeat(16), 25 * 60000), /disk unavailable/);
  assert.equal(profiles.data.progression.totalXp, 0);
  assert.equal(profiles.data.athena.stats.attributes.level, 1);
  assert.ok(!profiles.owned.has(PASS_ITEMS[2]));
  profiles.save = save;
  assert.equal(profiles.recordMatchTime('56'.repeat(16), 25 * 60000), 18750);
});
