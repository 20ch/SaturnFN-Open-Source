'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const season = require('../Tools/Lobby/season');
const { BATTLE_PASS } = require('../Tools/Lobby/season-progression');
const { selectionFile, readSelections, writeSelections, eligibleTemplates, validateSelection } = require('../Tools/Lobby/shop-selection');

const DAY = '2026-11-04', DATE = new Date(`${DAY}T12:00:00Z`);
const entry = (approved = null) => ({ revision: 0, draft: { featured: [], daily: [] }, approved,
  approvedBy: approved ? '42' : null, approvedAt: approved ? '2026-11-03T12:00:00.000Z' : null, messageId: null });
const state = approved => ({ schemaVersion: 1, days: { [DAY]: entry(approved) } });
const fixture = t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-shop-selection-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, file: path.join(directory, 'shared', 'shop.json') };
};
function build() {
  const prefixes = { AthenaCharacter: 'CID_', AthenaBackpack: 'BID_', AthenaPickaxe: 'Pickaxe_',
    AthenaGlider: 'Glider_', AthenaDance: 'EID_', AthenaItemWrap: 'Wrap_' };
  const templates = Object.entries(prefixes).flatMap(([type, prefix]) => Array.from({ length: 20 }, (_, i) => `${type}:${prefix}${i}`));
  const rarities = ['Uncommon', 'Rare', 'Epic', 'Legendary'];
  const metadata = Object.fromEntries(templates.map((template, i) => [template, { rarity: rarities[i % rarities.length] }]));
  return { templates, metadata };
}
function choose(pool) {
  const config = season.shopConfig(), eligible = eligibleTemplates(pool, config), used = new Set();
  return Object.fromEntries(['featured', 'daily'].map(section => [section, Object.entries(config[section]).flatMap(([type, count]) => {
    const chosen = eligible.filter(template => template.startsWith(`${type}:`) && !used.has(template)).slice(0, count);
    chosen.forEach(template => used.add(template));
    return chosen;
  })]));
}
const sectionOffers = catalog => Object.fromEntries(['featured', 'daily'].map(section => [section, catalog.storefronts
  .find(storefront => storefront.name === (section === 'featured' ? 'BRWeeklyStorefront' : 'BRDailyStorefront')).catalogEntries]));
const offeredIds = catalog => Object.fromEntries(Object.entries(sectionOffers(catalog)).map(([section, offers]) => [section, offers.map(offer => offer.offerId)]));

test('selection paths use the shared override or the repository Saved folder', () => {
  assert.equal(selectionFile({ SATURNFN_SHOP_SELECTION: '/shared/shop.json' }), '/shared/shop.json');
  assert.equal(selectionFile({}), path.resolve(__dirname, '../Saved/Discord/shop.json'));
});

test('missing state is empty; malformed or unsupported state is rejected instead of overwritten', t => {
  const { file } = fixture(t);
  assert.deepEqual(readSelections(file), { schemaVersion: 1, days: {} });
  fs.mkdirSync(path.dirname(file));
  for (const value of [null, [], {}, { schemaVersion: 2, days: {} }, { schemaVersion: 1, days: [] },
    { schemaVersion: 1, days: { '2026-02-30': entry() } }, { schemaVersion: 1, days: { [DAY]: {} } },
    { schemaVersion: 1, days: { [DAY]: { ...entry(), revision: -1 } } },
    { schemaVersion: 1, days: { [DAY]: { ...entry(), approvedAt: 'invalid' } } },
    { schemaVersion: 1, days: { [DAY]: { ...entry(), draft: { featured: [42], daily: [] } } } }]) {
    fs.writeFileSync(file, JSON.stringify(value));
    assert.throws(() => readSelections(file), /Invalid shop selection state/);
  }
  fs.writeFileSync(file, '{broken');
  assert.throws(() => readSelections(file), SyntaxError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('player persistence survives reloads, preserves extra entry fields and grants only group read access', t => {
  const { directory, file } = fixture(t), saved = state(choose(build()));
  saved.days[DAY].editor = 'extra metadata';
  const previousMask = process.umask(0o077);
  try { writeSelections(file, saved); } finally { process.umask(previousMask); }
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  assert.deepEqual(readSelections(file), saved);
  const loadedByAnotherProcess = spawnSync(process.execPath, ['-e',
    'process.stdout.write(JSON.stringify(require(process.argv[1]).readSelections(process.argv[2])))',
    path.resolve(__dirname, '../Tools/Lobby/shop-selection.js'), file], { encoding: 'utf8' });
  assert.equal(loadedByAnotherProcess.status, 0, loadedByAnotherProcess.stderr);
  assert.deepEqual(JSON.parse(loadedByAnotherProcess.stdout), saved);
  const invalid = structuredClone(saved); invalid.days[DAY].revision = -1;
  assert.throws(() => writeSelections(file, invalid), /Invalid/);
  assert.deepEqual(readSelections(file), saved);
  assert.deepEqual(fs.readdirSync(path.join(directory, 'shared')), ['shop.json']);
});

test('a failed player replacement leaves no temporary file behind', t => {
  const { directory } = fixture(t), target = path.join(directory, 'shop.json');
  fs.mkdirSync(target);
  assert.throws(() => writeSelections(target, state(null)));
  assert.deepEqual(fs.readdirSync(directory), ['shop.json']);
  assert.ok(fs.statSync(target).isDirectory());
});

test('approval validates build eligibility, exact type counts and uniqueness across sections', () => {
  const pool = build(), config = season.shopConfig(), selected = choose(pool);
  assert.deepEqual(validateSelection(selected, pool, config), selected);
  const lowerCase = Object.fromEntries(Object.entries(selected).map(([section, list]) => [section, list.map(template => ` ${template.toLowerCase()} `)]));
  assert.deepEqual(validateSelection(lowerCase, pool, config), selected);
  const removed = structuredClone(selected); removed.daily.pop();
  assert.throws(() => validateSelection(removed, pool, config), /Daily needs exactly 6 items/);
  const wrongType = structuredClone(selected); wrongType.featured[0] = pool.templates.find(template => template.startsWith('AthenaItemWrap:') && !selected.daily.includes(template));
  assert.throws(() => validateSelection(wrongType, pool, config), /Featured needs exactly 2 AthenaCharacter items/);
  const duplicated = structuredClone(selected); duplicated.daily[0] = duplicated.featured[0];
  assert.throws(() => validateSelection(duplicated, pool, config), /selected twice/);
  const absent = structuredClone(selected); absent.featured[0] = 'AthenaCharacter:CID_Absent';
  assert.throws(() => validateSelection(absent, pool, config), /not an eligible item in this build/);
  for (const suffix of ['NPC_Test', 'Default_Test', 'Common_Test']) {
    const unavailable = `AthenaCharacter:CID_${suffix}`;
    const changed = { templates: [...pool.templates, unavailable], metadata: { ...pool.metadata, [unavailable]: { rarity: suffix === 'Common_Test' ? 'Common' : 'Rare' } } };
    const invalid = structuredClone(selected); invalid.featured[0] = unavailable;
    assert.ok(!eligibleTemplates(changed, config).includes(unavailable));
    assert.throws(() => validateSelection(invalid, changed, config), /cannot be sold in the shop/);
  }
});

test('the random shop reserves featured slots for a favorite skin, pickaxe and emote outside both Battle Pass rows', () => {
  const { favorites } = season.shopConfig();
  const [skin, pickaxe, emote] = ['AthenaCharacter', 'AthenaPickaxe', 'AthenaDance']
    .map(type => favorites.find(template => template.startsWith(`${type}:`)));
  const passSkin = favorites.find(template => template.startsWith('AthenaCharacter:') && template !== skin);
  const passEmote = favorites.find(template => template.startsWith('AthenaDance:') && template !== emote);
  const commonPickaxe = favorites.find(template => template.startsWith('AthenaPickaxe:') && template !== pickaxe);
  const pool = build();
  pool.templates.push(skin, pickaxe, emote, passSkin, passEmote, commonPickaxe);
  pool.metadata[commonPickaxe] = { rarity: 'Common' };
  pool.battlePass = { ...BATTLE_PASS, tiers: { 1: {
    free: { cosmetics: [passSkin.toLowerCase()], vbucks: 0 },
    paid: { cosmetics: [passEmote.split(':')[1].toLowerCase()], vbucks: 0 },
  } } };
  const automatic = date => season.catalog(pool, date, { selection: null });
  for (let day = 1; day <= 31; day++) {
    const catalog = automatic(new Date(Date.UTC(2026, 11, day)));
    const featured = offeredIds(catalog).featured;
    for (const template of [skin, pickaxe, emote]) assert.ok(featured.includes(template), template);
    const offers = catalog.storefronts.filter(storefront => Object.hasOwn(season.SHOP_STOREFRONTS, storefront.name))
      .flatMap(storefront => storefront.catalogEntries.map(offer => offer.offerId));
    assert.equal(offers.length, 24);
    assert.equal(new Set(offers).size, offers.length);
    for (const template of [passSkin, passEmote, commonPickaxe]) assert.ok(!offers.includes(template), template);
  }

  pool.templates = pool.templates.filter(template => template !== emote);
  const fallback = offeredIds(automatic(DATE)).featured;
  assert.ok(fallback.includes(skin) && fallback.includes(pickaxe));
  assert.equal(fallback.filter(template => template.startsWith('AthenaDance:')).length, 1);
  assert.ok(!fallback.includes(passEmote));
});

test('an approval changes exactly its UTC day, keeps real prices and rereads later approvals without restarting', t => {
  const { file } = fixture(t), pool = build(), selected = choose(pool), saved = state(selected);
  const random = season.catalog(pool, DATE, { selection: null });
  const previousDay = new Date('2026-11-03T23:59:59.999Z'), followingDay = new Date('2026-11-05T00:00:00.000Z');
  writeSelections(file, saved);
  const approved = season.catalog(pool, DATE, { selectionFile: file });
  assert.deepEqual(offeredIds(approved), selected);
  const extra = approved.storefronts.filter(storefront => storefront.name.startsWith('BRSpecial'))
    .flatMap(storefront => storefront.catalogEntries.map(offer => offer.offerId));
  assert.equal(extra.length, 12);
  const primary = Object.values(selected).flat();
  assert.equal(new Set([...primary, ...extra]).size, primary.length + extra.length);
  assert.notDeepEqual(offeredIds(random), selected);
  assert.equal(approved.expiration, '2026-11-05T00:00:00.000Z');
  for (const [section, offers] of Object.entries(sectionOffers(approved))) for (const offer of offers) {
    const [type] = offer.offerId.split(':'), rarity = pool.metadata[offer.offerId].rarity;
    assert.equal(offer.prices[0].finalPrice, season.shopConfig().prices[type][rarity]);
    assert.equal(offer.prices[0].regularPrice, offer.prices[0].finalPrice);
    assert.deepEqual(offer.itemGrants, [{ templateId: offer.offerId, quantity: 1 }]);
    assert.equal(offer.meta.TileSize, section === 'daily' && type !== 'AthenaCharacter' ? 'Small' : 'Normal');
  }
  for (const date of [previousDay, followingDay]) assert.deepEqual(
    season.catalog(pool, date, { selectionFile: file }), season.catalog(pool, date, { selection: null }));
  assert.deepEqual(season.catalog(pool, new Date('2026-11-04T00:00:00Z'), { selectionFile: file }), approved);
  saved.days[DAY].approved.featured.reverse(); saved.days[DAY].revision++;
  writeSelections(file, saved);
  assert.deepEqual(offeredIds(season.catalog(pool, DATE, { selectionFile: file })), saved.days[DAY].approved);
  assert.deepEqual(season.catalog(pool, DATE, { selectionFile: file, selection: null }), random);
});

test('unapproved drafts, invalidated items, malformed files and unreadable paths all retain the seeded random shop', t => {
  const { file, directory } = fixture(t), pool = build(), selected = choose(pool);
  const random = season.catalog(pool, DATE, { selection: null }), saved = state(null);
  saved.days[DAY].draft = selected;
  writeSelections(file, saved);
  assert.deepEqual(season.catalog(pool, DATE, { selectionFile: file }), random);
  const warnings = [], oldError = console.error;
  console.error = text => warnings.push(text);
  try {
    const invalid = state(selected); invalid.days[DAY].approved.daily[0] = 'AthenaCharacter:CID_Missing';
    writeSelections(file, invalid);
    assert.deepEqual(season.catalog(pool, DATE, { selectionFile: file }), random);
    assert.deepEqual(season.catalog(pool, DATE, { selectionFile: file }), random);
    assert.equal(warnings.length, 1, 'an unchanged invalid selection is reported once');
    fs.writeFileSync(file, '{broken');
    assert.deepEqual(season.catalog(pool, DATE, { selectionFile: file }), random);
    assert.deepEqual(season.catalog(pool, DATE, { selectionFile: directory }), random);
    assert.equal(warnings.length, 3);
    writeSelections(file, state(selected));
    const removedPool = { ...pool, templates: pool.templates.filter(template => template !== selected.featured[0]) };
    assert.deepEqual(season.catalog(removedPool, DATE, { selectionFile: file }), season.catalog(removedPool, DATE, { selection: null }));
  } finally { console.error = oldError; }
});

test('findOffer uses the same persisted approval as the catalog', t => {
  const { file } = fixture(t), pool = build(), selected = choose(pool), today = new Date().toISOString().slice(0, 10);
  writeSelections(file, { schemaVersion: 1, days: { [today]: entry(selected) } });
  const previous = process.env.SATURNFN_SHOP_SELECTION;
  process.env.SATURNFN_SHOP_SELECTION = file;
  try {
    const catalog = season.catalog(pool), id = selected.featured[0];
    assert.deepEqual(season.findOffer(id, pool), sectionOffers(catalog).featured[0]);
    // The base catalog's BRSeasonStorefront is not shown by the game, so it cannot be bought either.
    const hidden = catalog.storefronts.find(storefront => storefront.name === 'BRSeasonStorefront').catalogEntries[0];
    assert.ok(hidden);
    assert.equal(season.findOffer(hidden.offerId, pool), undefined);
  } finally {
    if (previous === undefined) delete process.env.SATURNFN_SHOP_SELECTION;
    else process.env.SATURNFN_SHOP_SELECTION = previous;
  }
});
