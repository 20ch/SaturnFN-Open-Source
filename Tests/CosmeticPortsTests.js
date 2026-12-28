'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { validateCosmeticPorts, readCosmeticPorts, mergeCosmeticPorts, registerCosmeticPorts } = require('../Tools/Lobby/cosmetic-ports');
const { Profiles, ACCOUNT_ID, BASE_ITEMS } = require('../Tools/Lobby/profiles');
const { loadGameData, GameProfiles } = require('../Server/Multiplayer/game-profiles');
const { AccountStore } = require('../Server/Multiplayer/store');
const { computeBackendRevision } = require('../Tools/Lobby/service-version');

const NATIVE = 'AthenaPickaxe:Pickaxe_ID_021_Megalodon';
const PORT = 'AthenaPickaxe:Pickaxe_ID_TestPort';
const item = () => ({ templateId: PORT, path: '/Game/Athena/Items/Cosmetics/Pickaxes/Pickaxe_ID_TestPort.Pickaxe_ID_TestPort',
  name: { en: 'Source axe', fr: 'Hache source' }, description: { en: 'Source description', fr: 'Description source' },
  rarity: 'Epic', icon: '/Game/UI/TestIcon.TestIcon', icons: { small: '/Game/UI/TestIcon.TestIcon' },
  series: { id: 'TestSeries', path: '/Game/Series/TestSeries.TestSeries', name: { en: 'Source series', fr: 'Série source' } }, variants: [] });
const document = () => ({ schemaVersion: 1, cosmetics: [item()] });
const nativeMetadata = () => ({ [NATIVE]: { path: '/Game/Athena/Items/Cosmetics/Pickaxes/Pickaxe_ID_021_Megalodon.Pickaxe_ID_021_Megalodon',
  name: { en: 'Toothpick', fr: 'Préhistorique' }, rarity: 'Rare', variants: [] } });
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-port-catalog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('port manifest validates identity, source localization and independently owned presentation data', () => {
  const source = document(), normalized = validateCosmeticPorts(source);
  assert.deepEqual(normalized, source);
  normalized.cosmetics[0].name.fr = 'changed';
  assert.equal(source.cosmetics[0].name.fr, 'Hache source');
  const nativeIcon = document();
  nativeIcon.cosmetics[0].icon = '/Game/UI/Icons/T-Icon-Pickaxes-HistorianPickaxe.T-Icon-Pickaxes-HistorianPickaxe';
  assert.equal(validateCosmeticPorts(nativeIcon).cosmetics[0].icon, nativeIcon.cosmetics[0].icon);
  for (const change of [
    value => { value.schemaVersion = 2; },
    value => { value.cosmetics.push(item()); },
    value => { value.cosmetics[0].path = '/Game/Athena/Pickaxe_ID_Other.Pickaxe_ID_Other'; },
    value => { delete value.cosmetics[0].name.fr; },
    value => { value.cosmetics[0].rarity = 'Invented'; },
    value => { value.cosmetics[0].icon = '../outside'; },
    value => { value.cosmetics[0].variants = [{ channel: 'Material', active: 'Unknown', owned: ['Known'] }]; },
  ]) {
    const invalid = document(); change(invalid); assert.throws(() => validateCosmeticPorts(invalid));
  }
});

test('new ids extend the native catalog without changing Toothpick and repeated merges are stable', () => {
  const templates = [NATIVE], metadata = nativeMetadata(), before = structuredClone(metadata);
  const merged = mergeCosmeticPorts(templates, metadata, document());
  assert.deepEqual(merged.templates, [NATIVE, PORT].sort());
  assert.deepEqual(merged.metadata[NATIVE], before[NATIVE]);
  assert.deepEqual(metadata, before);
  assert.deepEqual(templates, [NATIVE]);
  assert.deepEqual(merged.metadata[PORT].name, item().name);
  assert.deepEqual(mergeCosmeticPorts(merged.templates, merged.metadata, document()), merged);
  const replacement = document(); replacement.cosmetics[0].templateId = NATIVE; replacement.cosmetics[0].path = metadata[NATIVE].path;
  assert.throws(() => mergeCosmeticPorts(templates, metadata, replacement), /cannot replace a native item/);
});

test('registration persists catalog additions once, protects native data and changes no files on invalid input', t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'cosmetics.json'), JSON.stringify([NATIVE]));
  fs.writeFileSync(path.join(dir, 'cosmetic-metadata.json'), JSON.stringify(nativeMetadata()));
  const result = registerCosmeticPorts(dir, document());
  assert.equal(result.count, 2);
  const files = ['cosmetics.json', 'cosmetic-metadata.json', 'cosmetic-ports.json'];
  const snapshot = files.map(name => fs.readFileSync(path.join(dir, name), 'utf8'));
  registerCosmeticPorts(dir, document());
  assert.deepEqual(files.map(name => fs.readFileSync(path.join(dir, name), 'utf8')), snapshot);
  const replacement = document(); replacement.cosmetics[0].templateId = NATIVE; replacement.cosmetics[0].path = nativeMetadata()[NATIVE].path;
  assert.throws(() => registerCosmeticPorts(dir, replacement), /cannot replace a native item/);
  assert.deepEqual(files.map(name => fs.readFileSync(path.join(dir, name), 'utf8')), snapshot);
  assert.deepEqual(readCosmeticPorts(path.join(dir, 'absent.json')), { schemaVersion: 1, cosmetics: [] });
});

test('catalog registration changes the next backend startup revision while unrelated files and keys do not', t => {
  const dir = fixture(t), before = computeBackendRevision({ savedDir: dir });
  fs.writeFileSync(path.join(dir, 'keys.json'), '{"not":"catalog content"}');
  fs.writeFileSync(path.join(dir, 'profiles.json'), '{}');
  assert.equal(computeBackendRevision({ savedDir: dir }), before);
  registerCosmeticPorts(dir, document());
  const after = computeBackendRevision({ savedDir: dir });
  assert.notEqual(after, before);
  assert.equal(computeBackendRevision({ savedDir: dir }), after);
});

test('local full locker automatically owns the new id while its previous equipment is preserved', t => {
  const dir = fixture(t), identity = { accountId: ACCOUNT_ID, displayName: 'Test' };
  const original = new Profiles(dir, [NATIVE], identity, null, { metadata: nativeMetadata() });
  original.equip({ slotName: 'Pickaxe', itemToSlot: NATIVE }); original.save();
  const merged = mergeCosmeticPorts([NATIVE], nativeMetadata(), document());
  const profiles = new Profiles(dir, merged.templates, identity, null, { metadata: merged.metadata });
  assert(profiles.owned.has(PORT));
  assert.equal(profiles.data.athena.stats.attributes.favorite_pickaxe, NATIVE);
  profiles.equip({ slotName: 'Pickaxe', itemToSlot: PORT });
  assert.equal(profiles.data.athena.stats.attributes.favorite_pickaxe, PORT);
  assert(profiles.data.athena.items[NATIVE]);
});

test('VPS loads the same port manifest, prices by source rarity and exposes its names and icons in the shop', t => {
  const dir = fixture(t), metadata = nativeMetadata();
  for (const id of BASE_ITEMS) metadata[id] = { path: `/Game/Base/${id.split(':')[1]}.${id.split(':')[1]}`, rarity: 'Common' };
  fs.writeFileSync(path.join(dir, 'cosmetics.json'), JSON.stringify([...BASE_ITEMS, NATIVE]));
  fs.writeFileSync(path.join(dir, 'cosmetic-metadata.json'), JSON.stringify(metadata));
  fs.writeFileSync(path.join(dir, 'cosmetic-ports.json'), JSON.stringify(document()));
  fs.writeFileSync(path.join(dir, 'keys.json'), JSON.stringify({ dynamic: {} }));
  const game = loadGameData({ lobby: path.resolve(__dirname, '../Tools/Lobby'), data: dir });
  assert(game.templates.includes(PORT));
  assert.deepEqual(game.metadata[NATIVE], metadata[NATIVE]);
  const store = new AccountStore(path.join(dir, 'accounts.db')); t.after(() => store.close());
  const account = store.register({ username: 'PortTest', invite: store.createInvite(), passwordHash: 'fixture' });
  const manager = new GameProfiles({ store, game });
  const offer = manager.get(account).shop().offers.find(offer => offer.items.some(entry => entry.templateId === PORT));
  assert(offer);
  const presentation = offer.items.find(entry => entry.templateId === PORT);
  assert.deepEqual(presentation.name, item().name);
  assert.deepEqual(presentation.description, item().description);
  assert.equal(presentation.rarity, 'Epic');
  assert.equal(presentation.icon, item().icon);
  assert.deepEqual(presentation.series, item().series);
  assert.equal(offer.price, require('../Tools/Lobby/Season13/shop.json').prices.AthenaPickaxe.Epic);
  assert.equal(offer.owned, false);
  store.grantItems(account.username, [PORT]);
  assert(manager.get(account).owned.has(PORT));
});

test('Leviathan Axe requires an admin gift: absent from base and shop, owned grants survive reloads and can be revoked', t => {
  const dir = fixture(t), id = 'Pickaxe_ID_508_HistorianMale_6BQSW', template = `AthenaPickaxe:${id}`;
  const port = { ...item(), templateId: template, path: `/Game/Athena/Items/Cosmetics/Pickaxes/${id}.${id}`,
    name: { en: 'Leviathan Axe', fr: 'Hache Léviathan' } };
  const merged = mergeCosmeticPorts([...BASE_ITEMS, NATIVE], nativeMetadata(), { schemaVersion: 1, cosmetics: [port] });
  const store = new AccountStore(path.join(dir, 'accounts.db')); t.after(() => store.close());
  const register = username => store.register({ username, invite: store.createInvite(), passwordHash: 'fixture' });
  const account = register('Nova'), other = register('Other');
  const manager = new GameProfiles({ store, game: { lobby: path.resolve(__dirname, '../Tools/Lobby'), ...merged } });
  let profiles = manager.get(account);
  assert.equal(BASE_ITEMS.includes(template), false);
  assert.deepEqual(store.locker(account.accountId), { fullLocker: false, items: [] });
  assert.equal(profiles.data.athena.items[template], undefined);
  assert.throws(() => profiles.equip({ slotName: 'Pickaxe', itemToSlot: template }), /non débloqué/);
  const offers = profiles.shop().offers.flatMap(offer => offer.items.map(item => item.templateId));
  assert(offers.includes(NATIVE), 'ordinary pickaxes remain available in the shop');
  assert.equal(offers.includes(template), false, 'the axe cannot be bought instead of gifted');
  assert.throws(() => profiles.purchase({ offerId: template, purchaseQuantity: 1, expectedTotalPrice: 1200 }),
    error => error.code === 'offer_unavailable');

  store.grantItems(account.username, [template]);
  profiles = manager.get(account);
  profiles.equip({ slotName: 'Pickaxe', itemToSlot: template });
  store.saveGameProfile(account.accountId, profiles.data);
  manager.forget(account.accountId);
  profiles = manager.get(account);
  assert(profiles.owned.has(template));
  assert.equal(profiles.data.athena.stats.attributes.favorite_pickaxe, template);
  assert.equal(manager.get(other).owned.has(template), false, 'a gift only unlocks its recipient');

  store.revokeItems(account.username, [template]);
  profiles = manager.get(account);
  assert.equal(profiles.data.athena.items[template], undefined, 'saved inventory cannot retain an unowned axe');
  assert.equal(profiles.data.athena.stats.attributes.favorite_pickaxe, 'AthenaPickaxe:DefaultPickaxe');

  store.setFullLocker(account.username, true);
  profiles = manager.get(account);
  assert(profiles.owned.has(template));
  const gift = Object.values(profiles.data.common_core.items).find(item => item.templateId.startsWith('GiftBox:'));
  assert(gift.attributes.lootList.some(loot => loot.itemType === template), 'a full-locker gift also includes the axe');
  store.setFullLocker(account.username, false);
  assert.equal(manager.get(account).owned.has(template), false);
});

test('VPS admin finds a ported item by its name and gives the whole SaturnFN series to an account', async t => {
  const { loadCatalog, loadNames } = require('../Server/Multiplayer/cosmetics');
  const { run } = require('../Server/Multiplayer/admin');
  const dir = fixture(t);
  // An older cosmetics.json without the port: the ports manifest next to it still makes the item giftable.
  fs.writeFileSync(path.join(dir, 'cosmetics.json'), JSON.stringify([NATIVE]));
  fs.writeFileSync(path.join(dir, 'cosmetic-metadata.json'), JSON.stringify(nativeMetadata()));
  fs.writeFileSync(path.join(dir, 'cosmetic-ports.json'), JSON.stringify(document()));
  const catalog = loadCatalog(dir), names = loadNames(dir);
  assert.deepEqual(catalog, [NATIVE, PORT]);
  assert.deepEqual(names.get(PORT), { en: 'Source axe', fr: 'Hache source', saturnfn: true });
  assert.equal(names.get(NATIVE).saturnfn, false);
  const store = new AccountStore(path.join(dir, 'accounts.db')); t.after(() => store.close());
  const account = store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'fixture' });
  const lines = [], admin = args => run(args, { store, catalog, names, print: line => lines.push(line) });
  await admin(['search', 'hache', 'SOURCE']);
  assert.deepEqual(lines, [`${PORT}  Hache source / Source axe  (Série SaturnFN)`]);
  lines.length = 0;
  await admin(['saturnfn']);
  assert.match(lines[0], /Série SaturnFN : 1 objet/);
  assert.equal(lines[1], `  ${PORT}  Hache source / Source axe  (Série SaturnFN)`);
  lines.length = 0;
  await admin(['give', 'Nova', 'hache source']);
  assert.deepEqual(lines, [`Donné à Nova : Hache source (${PORT})`]);
  await admin(['take', 'Nova', 'Source Axe']);
  assert.deepEqual(store.locker(account.accountId).items, []);
  await admin(['give', 'Nova', 'saturnfn', 'Préhistorique']);
  assert.deepEqual(store.locker(account.accountId).items, [NATIVE, PORT]);
  await assert.rejects(admin(['give', 'Nova', 'Hache']), /absent du build.*Tu voulais peut-être : AthenaPickaxe:Pickaxe_ID_TestPort/);
  const empty = (args, options) => run(args, { store, print: () => {}, ...options });
  await assert.rejects(empty(['give', 'Nova', 'saturnfn'], { catalog: [NATIVE], names: loadNames(path.join(dir, 'missing')) }), /Aucun objet de la Série SaturnFN/);
});

test('ported emotes are ordinary shop items: the bot can pick them, a full locker owns them, a selection sells them', t => {
  const dir = fixture(t), season = require('../Tools/Lobby/season'), { eligibleTemplates, validateSelection } = require('../Tools/Lobby/shop-selection');
  const emote = id => ({ ...item(), templateId: `AthenaDance:${id}`, path: `/Game/Athena/Items/Cosmetics/Dances/${id}.${id}`, rarity: 'Rare' });
  const [jabba, mufasa] = ['AthenaDance:EID_JanuaryBop', 'AthenaDance:EID_SandwichBop'];
  const merged = mergeCosmeticPorts([...BASE_ITEMS, NATIVE], nativeMetadata(), { schemaVersion: 1, cosmetics: [emote('EID_JanuaryBop'), emote('EID_SandwichBop')] });
  const config = season.shopConfig(), pool = { templates: [...merged.templates], metadata: { ...merged.metadata } };
  for (const template of [jabba, mufasa]) assert(eligibleTemplates(pool, config).includes(template), `the Discord bot can choose ${template}`);

  const store = new AccountStore(path.join(dir, 'accounts.db')); t.after(() => store.close());
  const register = username => store.register({ username, invite: store.createInvite(), passwordHash: 'fixture' });
  const full = register('Full'), base = register('Base');
  const manager = new GameProfiles({ store, game: { lobby: path.resolve(__dirname, '../Tools/Lobby'), ...merged } });
  store.setFullLocker(full.username, true);
  for (const template of [jabba, mufasa]) assert(manager.get(full).owned.has(template), `a full locker gives ${template}`);
  assert.equal(manager.get(base).owned.has(jabba), false, 'a base account does not get them for free');

  // One emote per section, as the bot approves it; every other slot gets a stand-in of its type.
  const standIn = (type, section, i) => { const template = `${type}:${type}_${section}_${i}`; pool.templates.push(template); pool.metadata[template] = { rarity: 'Epic' }; return template; };
  const pick = (section, chosen) => Object.entries(config[section]).flatMap(([type, count]) =>
    Array.from({ length: count }, (_, i) => type === 'AthenaDance' && i === 0 ? chosen : standIn(type, section, i)));
  const selection = validateSelection({ featured: pick('featured', jabba), daily: pick('daily', mufasa) }, pool, config);
  const offers = season.catalog(pool, new Date('2026-11-11T12:00:00Z'), { selection }).storefronts.flatMap(storefront => storefront.catalogEntries);
  for (const template of [jabba, mufasa]) assert.equal(offers.find(entry => entry.offerId === template)?.prices[0].finalPrice, config.prices.AthenaDance.Rare);
});
