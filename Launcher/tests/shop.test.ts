import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test } from 'vitest';
import type { Language, ShopCatalog, ShopOffer } from '@shared/types';
import { createController } from '../src/main/controller';
import { OnlineClient } from '../src/main/online';
import { resolvePaths } from '../src/main/paths';
import { SessionStore, type SecretBox } from '../src/main/session-store';
import { ShopTile } from '../src/renderer/src/pages/Shop';

const require = createRequire(import.meta.url);
const { createServer, createGameService } = require('../../Server/Multiplayer/server.js');
const { AccountStore } = require('../../Server/Multiplayer/store.js');
const { createSocial } = require('../../Server/Multiplayer/social.js');
const { loadGameData } = require('../../Server/Multiplayer/game-profiles.js');
const { BASE_ITEMS } = require('../../Tools/Lobby/profiles.js');

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'saturn-shop-')); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const PASSWORD = 'secret123';
const ITEMS = [
  ...['One', 'Two', 'Three', 'Four'].map(id => `AthenaCharacter:CID_Shop${id}`),
  'AthenaBackpack:BID_Shop', 'AthenaPickaxe:Pickaxe_ShopOne', 'AthenaPickaxe:Pickaxe_ShopTwo',
  'AthenaGlider:Glider_ShopOne', 'AthenaGlider:Glider_ShopTwo',
  'AthenaDance:EID_ShopOne', 'AthenaDance:EID_ShopTwo', 'AthenaItemWrap:Wrap_Shop',
];
// In-game names prepare.js read from the build; the other items have none, as in metadata prepared before names.
const NAMES: Record<string, { en: string; fr: string }> = {
  'AthenaCharacter:CID_ShopOne': { en: 'Ghoul Trooper', fr: 'Soldat goule' }, 'AthenaCharacter:CID_ShopTwo': { en: 'Skull Trooper', fr: 'Soldat au crâne' },
  'AthenaBackpack:BID_Shop': { en: 'Galactic Disc', fr: 'Disque galactique' }, 'AthenaGlider:Glider_ShopOne': { en: 'Aerial Assault One', fr: 'Planeur d’assaut' },
};
const named = (grant: { templateId: string; quantity: number }) => ({ ...grant, ...(NAMES[grant.templateId] ? { name: NAMES[grant.templateId] } : {}) });

function serviceFiles() {
  const dir = temp(), data = join(dir, 'data');
  mkdirSync(data);
  writeFileSync(join(data, 'cosmetics.json'), JSON.stringify([...BASE_ITEMS, ...ITEMS]));
  writeFileSync(join(data, 'cosmetic-metadata.json'), JSON.stringify(Object.fromEntries([
    ...BASE_ITEMS.map((id: string) => [id, { rarity: 'Common' }]), ...ITEMS.map(id => [id, { rarity: 'Epic', ...(NAMES[id] ? { name: NAMES[id] } : {}) }]),
  ])));
  writeFileSync(join(data, 'keys.json'), JSON.stringify({ dynamic: {} }));
  return { database: join(dir, 'saturnfn.db'), data };
}

/** A real VPS with the lobby's rotating shop and a throwaway SQLite database. */
async function startService(files = serviceFiles()) {
  const clock = { now: Date.now() }, store = new AccountStore(files.database, { clock: () => clock.now });
  const social = createSocial({ store });
  const game = createGameService({ store, social, game: loadGameData({ lobby: join(import.meta.dirname, '../../Tools/Lobby'), data: files.data }), log: () => {},
    network: { xmpp: { host: 'saturnfn.test', port: 5222, domain: 'saturnfn.test', tls: true }, qos: { address: '203.0.113.7', port: 3552 } } });
  const server: Server = createServer({ store, social, game, log: () => {} });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    store.close();
  };
  cleanups.push(stop);
  return { store, game, clock, files, stop, url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}` };
}

const secrets: SecretBox = {
  isEncryptionAvailable: () => true,
  encryptString: text => Buffer.from(text.split('').reverse().join('')),
  decryptString: data => data.toString().split('').reverse().join(''),
};

/** No Fortnite build, preparation or launch is available to this launcher. */
async function launcher(url: string, fetchImpl?: typeof fetch) {
  const dir = temp(), paths = resolvePaths({ userData: join(dir, 'userData'), appPath: join(dir, 'Launcher'), resourcesPath: join(dir, 'resources'), home: dir });
  const activity = { launches: 0, preparations: 0, hosts: 0 };
  const controller = createController({
    paths, manifestUrl: '', serverUrl: url, secrets, execPath: process.execPath, emit: () => {}, fetchImpl,
    system: { detect: async () => ({ arch: 'arm64', rosettaNeeded: false, rosettaInstalled: true, macosVersion: '26.1' }), installRosetta: async () => ({ ok: true }), freeSpace: async () => 1e12 },
    launcher: { launch: async () => { activity.launches++; }, prepare: async () => { activity.preparations++; } },
    runHost: async () => { activity.hosts++; }, readStatus: async () => ({ backend: 'stopped', client: 'stopped', match: 'idle' }), stopBackend: () => false,
  });
  await controller.init();
  cleanups.push(() => controller.logout());
  return { controller, paths, activity };
}

test('the launcher shows the real in-game shop and wallet, buys and keeps its items after a VPS restart without Fortnite', async () => {
  const service = await startService(), mac = await launcher(service.url);
  await expect(mac.controller.getShop()).rejects.toThrow('Connecte-toi');
  expect(await mac.controller.register('Nova', PASSWORD, service.store.createInvite(), { privacy: true, terms: true })).toEqual({ ok: true });
  const catalog = await mac.controller.getShop();
  expect(catalog.vbucks).toBe(3000);
  expect(catalog.offers).toHaveLength(12);
  expect(new Set(catalog.offers.map(offer => offer.section))).toEqual(new Set(['daily', 'featured']));
  const inGame = await (await fetch(`${service.url}/fortnite/api/storefront/v2/catalog`)).json() as any;
  const inGameOffers = inGame.storefronts.filter((front: any) => ['BRWeeklyStorefront', 'BRDailyStorefront'].includes(front.name))
    .flatMap((front: any) => front.catalogEntries.map((entry: any) => ({ offerId: entry.offerId, section: front.name === 'BRDailyStorefront' ? 'daily' : 'featured',
      price: entry.prices[0].finalPrice, regularPrice: entry.prices[0].regularPrice, currency: entry.prices[0].currencyType, owned: false, items: entry.itemGrants.map(named) })));
  expect(catalog).toEqual({ vbucks: 3000, expiresAt: inGame.expiration, offers: inGameOffers });
  // The real names reach the launcher with each offer; items without one keep none and are named from their id.
  const items = catalog.offers.flatMap(offer => offer.items);
  expect(items.filter(item => item.name).map(item => item.templateId).sort()).toEqual(Object.keys(NAMES).sort());
  expect(items.find(item => item.templateId === 'AthenaBackpack:BID_Shop')?.name).toEqual({ en: 'Galactic Disc', fr: 'Disque galactique' });

  const offer = catalog.offers[0], accountId = service.store.accountIdOf('Nova');
  const bought = await mac.controller.purchaseShopOffer(offer.offerId, offer.price);
  expect(bought.vbucks).toBe(catalog.vbucks - offer.price);
  expect(bought.offers.find(item => item.offerId === offer.offerId)?.owned).toBe(true);
  expect((await mac.controller.accountSummary()).vbucks).toBe(bought.vbucks);
  const profile = service.store.gameProfile(accountId);
  for (const item of offer.items) expect(Object.values(profile.athena.items)).toContainEqual(expect.objectContaining({ templateId: item.templateId, quantity: item.quantity }));
  expect(service.store.locker(accountId).items).toEqual(expect.arrayContaining(offer.items.map(item => item.templateId)));
  // A rebuild after a separate admin credit must retain the bought cosmetic and the exact wallet balance.
  service.store.grantVbucks('Nova', 100);
  expect(await mac.controller.getShop()).toMatchObject({ vbucks: bought.vbucks + 100, offers: expect.arrayContaining([expect.objectContaining({ offerId: offer.offerId, owned: true })]) });
  expect(mac.activity).toEqual({ launches: 0, preparations: 0, hosts: 0 });
  expect((await mac.controller.getState()).settings.buildRoot).toBeNull();
  expect(existsSync(join(mac.paths.saved, 'profiles.json'))).toBe(false);

  await mac.controller.logout();
  await service.stop();
  const restarted = await startService(service.files), again = await launcher(restarted.url);
  expect(await again.controller.login('Nova', PASSWORD)).toEqual({ ok: true });
  expect(await again.controller.getShop()).toMatchObject({ vbucks: bought.vbucks + 100, offers: expect.arrayContaining([expect.objectContaining({ offerId: offer.offerId, owned: true })]) });
  expect(again.activity).toEqual({ launches: 0, preparations: 0, hosts: 0 });
});

test('the VPS rejects forged prices, duplicate purchases and insufficient funds, and keeps accounts separate', async () => {
  const { store, url } = await startService(), nova = await launcher(url), orion = await launcher(url);
  await nova.controller.register('Nova', PASSWORD, store.createInvite(), { privacy: true, terms: true });
  await orion.controller.register('Orion', PASSWORD, store.createInvite(), { privacy: true, terms: true });
  const catalog = await nova.controller.getShop(), characters = catalog.offers.filter(offer => offer.items[0].templateId.startsWith('AthenaCharacter:'));
  expect(characters).toHaveLength(4);
  const [first, second, third] = characters;
  await expect(nova.controller.purchaseShopOffer(first.offerId, first.price - 1)).rejects.toThrow();
  await expect(nova.controller.purchaseShopOffer('missing-offer', 0)).rejects.toThrow();
  expect(await nova.controller.getShop()).toEqual(catalog);
  const purchased = await nova.controller.purchaseShopOffer(first.offerId, first.price);
  await expect(nova.controller.purchaseShopOffer(first.offerId, first.price)).rejects.toThrow();
  expect(await nova.controller.getShop()).toEqual(purchased);
  expect(await orion.controller.getShop()).toEqual(catalog);
  const empty = await nova.controller.purchaseShopOffer(second.offerId, second.price);
  expect(empty.vbucks).toBe(0);
  await expect(nova.controller.purchaseShopOffer(third.offerId, third.price)).rejects.toThrow();
  expect(await nova.controller.getShop()).toEqual(empty);
  expect(store.locker(store.accountIdOf('Orion')).items).toEqual([]);
});

test('one pending purchase is sent through the native session, invalid arguments never reach the VPS', async () => {
  const { store, url } = await startService();
  let release: () => void = () => {}, started: () => void = () => {}, posts = 0;
  const gate = new Promise<void>(resolve => { release = resolve; }), posted = new Promise<void>(resolve => { started = resolve; });
  cleanups.push(release);
  const requests: RequestInit[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/v1/shop/purchase')) { posts++; requests.push(init!); started(); await gate; }
    return fetch(input, init);
  }) as typeof fetch;
  const mac = await launcher(url, fetchImpl);
  await mac.controller.register('Nova', PASSWORD, store.createInvite(), { privacy: true, terms: true });
  const offer = (await mac.controller.getShop()).offers[0];
  for (const [id, price] of [['', 1], ['x', -1], ['x', 0.5], ['x', Number.NaN], ['x', Number.MAX_SAFE_INTEGER + 1], [42, 1]]) {
    await expect(mac.controller.purchaseShopOffer(id as string, price as number)).rejects.toThrow('invalide');
  }
  expect(posts).toBe(0);
  const purchase = mac.controller.purchaseShopOffer(offer.offerId, offer.price);
  await posted;
  await expect(mac.controller.purchaseShopOffer(offer.offerId, offer.price)).rejects.toThrow('déjà en cours');
  expect(posts).toBe(1);
  const token = new SessionStore(mac.paths.sessionFile, secrets).load(url)!.token;
  expect(requests[0].headers).toMatchObject({ Authorization: `Bearer ${token}` });
  expect(JSON.parse(requests[0].body as string)).toEqual({ offerId: offer.offerId, expectedPrice: offer.price });
  release();
  expect((await purchase).offers.find(item => item.offerId === offer.offerId)?.owned).toBe(true);
});

test('an expired session cannot read or buy in the shop and is cleared from the launcher', async () => {
  const service = await startService(), mac = await launcher(service.url);
  await mac.controller.register('Nova', PASSWORD, service.store.createInvite(), { privacy: true, terms: true });
  const offer = (await mac.controller.getShop()).offers[0];
  service.clock.now += 31 * 24 * 60 * 60 * 1000;
  await expect(mac.controller.purchaseShopOffer(offer.offerId, offer.price)).rejects.toMatchObject({ kind: 'unauthorized' });
  expect((await mac.controller.getState()).online).toMatchObject({ account: null });
  expect(new SessionStore(mac.paths.sessionFile, secrets).load(service.url)).toBeNull();
  await expect(mac.controller.getShop()).rejects.toThrow('Connecte-toi');
  expect(service.store.locker(service.store.accountIdOf('Nova')).items).toEqual([]);
  const profile = service.store.gameProfile(service.store.accountIdOf('Nova'));
  expect(Object.values(profile.common_core.items)).toContainEqual(expect.objectContaining({ templateId: 'Currency:MtxPurchased', quantity: 3000 }));
});

const validCatalog = (): ShopCatalog => ({ vbucks: 3200, expiresAt: '2026-10-20T00:00:00.000Z', offers: [
  { offerId: 'AthenaCharacter:CID_ShopOne', section: 'featured', price: 1200, regularPrice: 1500, currency: 'MtxCurrency', owned: false,
    items: [{ templateId: 'AthenaCharacter:CID_ShopOne', quantity: 1 }] },
] });
const responseClient = (body: unknown) => new OnlineClient('https://saturnfn.test', (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch);

test('the client preserves the server’s exact prices and rejects a malformed purchase response', async () => {
  expect(await responseClient(validCatalog()).shop('a'.repeat(64))).toEqual(validCatalog());
  await expect(responseClient({ ok: true }).purchase('a'.repeat(64), 'offer', 1200)).rejects.toMatchObject({ kind: 'rejected' });
});

test('the client keeps valid in-game names and drops malformed ones without rejecting the shop', async () => {
  const json: any = validCatalog();
  json.offers.push(...['bundle', 'blank', 'long', 'partial', 'number'].map(offerId => ({ ...structuredClone(json.offers[0]), offerId })));
  json.offers[0].items[0].name = { en: ' Ghoul Trooper ', fr: 'Soldat goule', de: 'ignored' };
  json.offers[1].items = [{ templateId: 'AthenaBackpack:BID_Shop', quantity: 1, name: { en: 'Galactic Disc', fr: 'Disque galactique' } },
    { templateId: 'AthenaGlider:Glider_ShopOne', quantity: 1 }];
  json.offers[2].items[0].name = { en: ' ', fr: 'Vide' };
  json.offers[3].items[0].name = { en: 'x'.repeat(101), fr: 'Long' };
  json.offers[4].items[0].name = { en: 'Only English' };
  json.offers[5].items[0].name = 'Ghoul Trooper';
  const catalog = await responseClient(json).shop('a'.repeat(64));
  expect(catalog.offers.map(offer => offer.items.map(item => item.name ?? null))).toEqual([
    [{ en: 'Ghoul Trooper', fr: 'Soldat goule' }], [{ en: 'Galactic Disc', fr: 'Disque galactique' }, null], [null], [null], [null], [null],
  ]);
  expect(catalog.offers[2].items[0]).not.toHaveProperty('name');
});

test('shop tiles show the in-game name in the launcher language, or one read from the id', () => {
  const tile = (offer: ShopOffer, language: Language) => renderToStaticMarkup(createElement(ShopTile,
    { offer, disabled: false, onSelect: () => {}, t: (fr: string, en: string) => language === 'fr' ? fr : en, language }));
  const offer = (templateId: string, name?: { en: string; fr: string }): ShopOffer => ({ offerId: templateId, section: 'featured', price: 1500, regularPrice: 1500,
    currency: 'MtxCurrency', owned: false, items: [{ templateId, quantity: 1, ...(name ? { name } : {}) }] });
  const ghoul = offer('AthenaCharacter:CID_029_Athena_Commando_F_Halloween', { en: 'Ghoul Trooper', fr: 'Soldat goule' });
  expect(tile(ghoul, 'fr')).toContain('<span class="tile-name">Soldat goule</span>');
  expect(tile(ghoul, 'en')).toContain('<span class="tile-name">Ghoul Trooper</span>');
  expect(tile(offer('AthenaGlider:Glider_ID_196_CycloneMale'), 'fr')).toContain('<span class="tile-name">Cyclone Male</span>');
});

test.each([
  ['missing balance', (json: any) => { delete json.vbucks; }],
  ['negative balance', (json: any) => { json.vbucks = -1; }],
  ['fractional balance', (json: any) => { json.vbucks = 2.5; }],
  ['missing expiration', (json: any) => { delete json.expiresAt; }],
  ['invalid expiration', (json: any) => { json.expiresAt = 'later'; }],
  ['missing offers', (json: any) => { delete json.offers; }],
  ['missing price', (json: any) => { delete json.offers[0].price; }],
  ['string price', (json: any) => { json.offers[0].price = '1200'; }],
  ['fractional price', (json: any) => { json.offers[0].price = 1.5; }],
  ['negative price', (json: any) => { json.offers[0].price = -1; }],
  ['regular price below price', (json: any) => { json.offers[0].regularPrice = 100; }],
  ['unsupported currency', (json: any) => { json.offers[0].currency = 'EUR'; }],
  ['foreign section', (json: any) => { json.offers[0].section = 'battlepass'; }],
  ['unknown ownership', (json: any) => { delete json.offers[0].owned; }],
  ['duplicate offer ID', (json: any) => { json.offers.push(structuredClone(json.offers[0])); }],
  ['empty grants', (json: any) => { json.offers[0].items = []; }],
  ['invalid template', (json: any) => { json.offers[0].items[0].templateId = '../../etc/passwd'; }],
  ['zero quantity', (json: any) => { json.offers[0].items[0].quantity = 0; }],
])('the client rejects %s instead of inventing shop data', async (_name, change) => {
  const json = validCatalog();
  change(json);
  await expect(responseClient(json).shop('a'.repeat(64))).rejects.toMatchObject({ kind: 'rejected' });
});
