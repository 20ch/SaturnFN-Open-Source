'use strict';
// The game's services on the SaturnFN server (Server/Multiplayer/game.js, matchmaking.js, xmpp.js): what the Fortnite client and the
// launcher do against it, with the real lobby content (Tools/Lobby) and a small build catalog.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { spawnSync } = require('node:child_process');
const { AccountStore } = require('../Server/Multiplayer/store');
const { createServer, createGameService } = require('../Server/Multiplayer/server');
const { createSocial } = require('../Server/Multiplayer/social');
const { loadGameData, GIFT_SENDER } = require('../Server/Multiplayer/game-profiles');
const { run: admin } = require('../Server/Multiplayer/admin');
const { loadout, MatchCoordinator } = require('../Server/Multiplayer/matchmaking');
const { buildMatchConfig } = require('../Server/Multiplayer/match-config');
const { PASS_OFFER_ID, LEVEL_OFFER_ID } = require('../Tools/Lobby/season-progression');

test('arena native configuration strips all bot assets and fixes season and human minimum', () => {
  const skin = 'AthenaCharacter:CID_Test';
  const selected = { stats: { attributes: { favorite_character: skin } },
    items: { [skin]: { templateId: skin, attributes: {} } } };
  const metadata = { [skin]: { path: '/Game/Cosmetics/CID_Test.CID_Test' },
    'AthenaGlider:Glider_Bot': { path: '/Game/Cosmetics/Glider_Bot.Glider_Bot' } };
  const config = buildMatchConfig('arena', selected, metadata);
  assert.equal(config.mode, 'arena');
  assert.deepEqual(config.arena, { season: 13, minHumans: 2, bots: 0 });
  assert.deepEqual(config.botCosmetics, []);
  assert.equal(config.cosmetics[0].id, 'CID_Test');
  assert.equal(buildMatchConfig('solo', selected, metadata).botCosmetics.length, 2);
  const ids = ['1'.repeat(32), '2'.repeat(32)], reserved = buildMatchConfig('arena', selected, metadata, ids);
  assert.deepEqual(reserved.reservedPlayers, ids);
  assert.notEqual(reserved.reservedPlayers, ids, 'native reservation configuration owns its roster');
  for (const invalid of [null, [], ['invalid'], [ids[0], ids[0]], Array.from({ length: 17 }, (_, i) => i.toString(16).padStart(32, '0'))])
    assert.throws(() => buildMatchConfig('arena', selected, metadata, invalid));
});

test('a picked rich colour does not block the match and stays out of the host styles', () => {
  const skin = 'AthenaCharacter:CID_Test', color = 'RichColor.3CDD2F1B3E4CCCCD3F6666663F800000';
  const selected = { stats: { attributes: { favorite_character: skin } }, items: { [skin]: { templateId: skin, attributes: { variants: [
    { channel: 'Parts', active: 'Stage2', owned: ['Stage1', 'Stage2'] }, { channel: 'RichColor2', active: color, owned: ['RichColor'] }] } } } };
  const metadata = { [skin]: { path: '/Game/Cosmetics/CID_Test.CID_Test' } };
  assert.deepEqual(buildMatchConfig('solo', selected, metadata).cosmetics[0].variants, [{ channel: 'Parts', active: 'Stage2' }]);
  selected.items[skin].attributes.variants[1].active = 'RichColor';
  assert.throws(() => buildMatchConfig('solo', selected, metadata), /Variante invalide/);
});
const { createXmppServer, certificateLoader } = require('../Server/Multiplayer/xmpp');
const { BASE_ITEMS } = require('../Tools/Lobby/profiles');

const EXTRA = ['AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', 'AthenaPickaxe:Pickaxe_ID_138_Gnome', 'AthenaBackpack:BID_004_BlackKnight',
  'AthenaDance:EID_Floss'];
// In the real build, as in the base catalog's BRSeasonStorefront, which the game never shows.
const SEASON_STOREFRONT_ITEM = 'AthenaCharacter:CID_028_Athena_Commando_F';
const BUCKET = '14190742:0:EU:playlist_defaultsolo';
// In-game names as prepare.js reads them from the build; the Floss emote has none, as in metadata prepared before names.
const NAMES = { 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor': { en: 'Wonder', fr: 'Colora' },
  'AthenaPickaxe:Pickaxe_ID_138_Gnome': { en: 'Cold Snap', fr: 'Branche givrée' }, 'AthenaBackpack:BID_004_BlackKnight': { en: 'Black Shield', fr: 'Bouclier noir' } };

function gameData(dir, buildItems = [], ports = null) {
  const data = path.join(dir, 'game');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'cosmetics.json'), JSON.stringify([...BASE_ITEMS, ...EXTRA, ...buildItems].sort()));
  fs.writeFileSync(path.join(data, 'cosmetic-metadata.json'), JSON.stringify(Object.fromEntries([...BASE_ITEMS, ...EXTRA, ...buildItems].map(template => {
    const id = template.split(':')[1];
    return [template, { path: `/Game/Cosmetics/${id}.${id}`, ...(NAMES[template] ? { name: NAMES[template] } : {}) }];
  }))));
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify({ dynamic: { '0123456789ABCDEF0123456789ABCDEF': '0x' + '11'.repeat(32) } }));
  if (ports) fs.writeFileSync(path.join(data, 'cosmetic-ports.json'), JSON.stringify({ schemaVersion: 1, cosmetics: ports }));
  return loadGameData({ lobby: path.join(__dirname, '../Tools/Lobby'), data });
}

async function start(t, { matchOptions = {}, buildItems = [], ports = null, publicUrl = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-game-test-'));
  const store = new AccountStore(path.join(dir, 'saturnfn.db'));
  const social = createSocial({ store });
  const network = { xmpp: { host: 'saturnfn.test', port: 5222, domain: 'saturnfn.test', tls: true }, qos: { address: '203.0.113.7', port: 3552 } };
  const game = createGameService({ store, social, game: gameData(dir, buildItems, ports), network, publicUrl, log: () => {}, matchOptions: { queueWaitMs: 0, ...matchOptions } });
  const server = createServer({ store, social, game, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve));
    // A closing launcher stream reads its friends: let the sockets' close handlers run before the database closes.
    for (let i = 0; i < 400 && social.launcherAccountIds().length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    store.close(); fs.rmSync(dir, { recursive: true, force: true });
  });
  const root = `http://127.0.0.1:${server.address().port}`;
  const call = async (route, { method = 'GET', body, token, form, raw, headers = {} } = {}) => {
    const response = await fetch(root + route, { method, headers: {
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `bearer ${token}` } : {}), ...headers },
      body: form ? new URLSearchParams(form).toString() : raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const buffer = Buffer.from(await response.arrayBuffer());
    let json = null; try { json = JSON.parse(buffer); } catch { /* not JSON */ }
    return { status: response.status, json, buffer, headers: response.headers };
  };
  const register = async username => (await call('/v1/auth/register', { method: 'POST', body: { username, password: 'secret123', invite: store.createInvite() } })).json;
  /** The launcher's Jouer then the game's login: the game's tokens. */
  const gameLogin = async launcher => {
    const { code } = (await call('/v1/auth/exchange', { method: 'POST', token: launcher.token })).json;
    return (await call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'exchange_code', exchange_code: code, token_type: 'eg1' } })).json;
  };
  return { store, social, game, server, root, call, register, gameLogin, dir };
}

/** The launcher's /v1/launcher/events stream: its events, as they arrive. */
async function agentStream(t, root, token, headers = {}) {
  const abort = new AbortController(), events = [], waiters = [];
  const response = await fetch(`${root}/v1/launcher/events`, { headers: { Authorization: `Bearer ${token}`, ...headers }, signal: abort.signal });
  assert.equal(response.status, 200);
  (async () => {
    const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const line = buffer.slice(0, end).split('\n').find(part => part.startsWith('data: ')); buffer = buffer.slice(end + 2);
          if (line) { events.push(JSON.parse(line.slice(6))); waiters.splice(0).forEach(resolve => resolve()); }
        }
      }
    } catch { /* aborted */ }
  })();
  t.after(() => abort.abort());
  const next = async type => {
    for (let i = 0; i < 100; i++) {
      const event = events.find(entry => entry.type === type && !entry.seen);
      if (event) { event.seen = true; const { seen, ...rest } = event; return rest; }
      await new Promise(resolve => { waiters.push(resolve); setTimeout(resolve, 50); });
    }
    throw new Error(`no ${type} event`);
  };
  return { events, next, close: () => abort.abort() };
}

test('the game logs in with the launcher’s one-time code, verifies and refreshes its token', async t => {
  const { call, register } = await start(t);
  const launcher = await register('Player');
  assert.equal((await call('/v1/auth/exchange', { method: 'POST' })).status, 401);
  const { code } = (await call('/v1/auth/exchange', { method: 'POST', token: launcher.token })).json;
  assert.match(code, /^[a-f0-9]{32}$/);
  const login = await call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'exchange_code', exchange_code: code } });
  assert.equal(login.status, 200);
  assert.equal(login.json.account_id, launcher.accountId);
  assert.equal(login.json.displayName, 'Player');
  assert.match(login.json.access_token, /^[a-f0-9]{64}$/);
  // A code works once.
  const again = await call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'exchange_code', exchange_code: code } });
  assert.deepEqual([again.status, again.json.errorCode], [400, 'errors.com.epicgames.account.oauth.exchange_code_not_found']);
  const verify = await call('/account/api/oauth/verify', { token: login.json.access_token });
  assert.deepEqual([verify.status, verify.json.account_id], [200, launcher.accountId]);
  assert.ok(verify.json.expires_in > 5 * 3600 && verify.json.expires_in <= 6 * 3600);
  assert.equal((await call('/account/api/oauth/verify', { token: login.json.refresh_token })).status, 401);
  for (const token of [login.json.access_token, login.json.refresh_token]) {
    assert.equal((await call('/v1/auth/game-token/refresh', { method: 'POST', token })).status, 401);
    assert.equal((await call('/v1/auth/refresh', { method: 'POST', token })).status, 401);
  }
  assert.equal((await call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: login.json.access_token } })).status, 400);
  // A game token is not a launcher session, and the reverse.
  assert.equal((await call('/v1/me', { token: login.json.access_token })).status, 401);
  assert.equal((await call('/account/api/oauth/verify', { token: launcher.token })).status, 401);
  const refreshed = await call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: login.json.refresh_token } });
  assert.equal(refreshed.status, 200);
  assert.equal((await call('/account/api/oauth/verify', { token: login.json.access_token })).status, 401);
  assert.equal((await call('/account/api/oauth/verify', { token: refreshed.json.access_token })).status, 200);
  assert.notEqual(refreshed.json.access_token, login.json.access_token);
  assert.equal((await call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: login.json.refresh_token } })).status, 400);
  // The old local login no longer opens anything.
  const password = await call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'password', username: 'local', password: 'local' } });
  assert.equal(password.status, 400);
  assert.match(password.json.errorMessage, /launcher SaturnFN/);
  assert.equal((await call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'client_credentials' } })).status, 200);
  // Logging out of the launcher ends the game's tokens too.
  assert.equal((await call('/v1/auth/logout', { method: 'POST', token: launcher.token })).status, 204);
  assert.equal((await call('/account/api/oauth/verify', { token: refreshed.json.access_token })).status, 401);
  assert.equal((await call(`/account/api/public/account/${launcher.accountId}`, { token: refreshed.json.access_token })).status, 401);
});

test('accounts have no content controls profile or rules on first login or reconnect', async t => {
  const { call, register, gameLogin } = await start(t);
  const first = await register('Player'), second = await register('Other');
  for (const account of [first, second, first]) {
    const token = (await gameLogin(account)).access_token;
    assert.equal((await call('/account/api/oauth/verify', { token })).json.account_id, account.accountId);
    for (const suffix of ['', '/rules/namespaces/fn']) {
      const response = await call(`/content-controls/${account.accountId}${suffix}`, { token });
      assert.equal(response.status, 404);
      assert.equal(response.json.errorCode, 'errors.com.epicgames.common.not_found');
    }
  }
});

test('client log access uses the feedback sink and requires the account’s game session', async t => {
  const { call, register, gameLogin, root } = await start(t);
  const launcher = await register('Logs'), login = await gameLogin(launcher), token = login.access_token;
  const filename = 'ReturnToMenuError-2026.11.07-19.24.49-PrimaryPlayer.log.gz';
  const key = `client-logs/Fortnite/user/${launcher.accountId}/${filename}`;
  const access = key => '/api/v1/access/fortnite/' + encodeURIComponent(key);
  for (const invalidToken of [undefined, launcher.token, 'f'.repeat(64)])
    assert.equal((await call(access(key), { token: invalidToken })).status, 401);
  const response = await call(access(key), { token, headers: { Host: 'untrusted.example' } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { readLink: '', writeLink: `${root}/fortnite/api/feedback/log-snapshot/${filename}`, fileLocked: false });
  const upload = await fetch(response.json.writeLink, { method: 'PUT', headers: { 'Content-Type': 'application/gzip' }, body: require('node:zlib').gzipSync('client log snapshot') });
  assert.equal(upload.status, 204);
  assert.equal((await upload.arrayBuffer()).byteLength, 0);
  assert.equal((await call(access(key.replace(launcher.accountId, 'f'.repeat(32))), { token })).status, 403);
  assert.equal((await call(access(key), { token, method: 'POST' })).status, 405);
  for (const invalid of [key.replace(filename, '../' + filename), key.replace(filename, 'arbitrary.bin')])
    assert.equal((await call(access(invalid), { token })).status, 400);
  assert.equal((await call('/api/v1/access/fortnite/%ZZ', { token })).status, 400);
  assert.equal((await call('/api/v1/access/other/' + encodeURIComponent(key), { token })).status, 404);
});

test('client log write links use the configured public HTTPS origin behind the proxy', async t => {
  const { call, register, gameLogin } = await start(t, { publicUrl: 'https://saturnfn.test' });
  const launcher = await register('LogProxy'), token = (await gameLogin(launcher)).access_token;
  const filename = 'ReturnToMenuError-2026.11.07-19.24.49-PrimaryPlayer.log.gz';
  const key = `client-logs/Fortnite/user/${launcher.accountId}/${filename}`;
  const response = await call('/api/v1/access/fortnite/' + encodeURIComponent(key), { token, headers: { Host: 'untrusted.example', 'X-Forwarded-Proto': 'http' } });
  assert.equal(response.status, 200);
  assert.equal(response.json.writeLink, `https://saturnfn.test/fortnite/api/feedback/log-snapshot/${filename}`);
});

test('the game timeline puts the flood Blueprint at the 13.40 low-water level', async t => {
  const { call, register } = await start(t);
  const launcher = await register('Tide');
  const { code } = (await call('/v1/auth/exchange', { method: 'POST', token: launcher.token })).json;
  const login = await call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'exchange_code', exchange_code: code } });
  const timeline = await call('/fortnite/api/calendar/v1/timeline', { token: login.json.access_token });
  assert.equal(timeline.status, 200);
  const events = timeline.json.channels['client-events'].states[0].activeEvents.map(event => event.eventType);
  assert.deepEqual(events, ['EventFlag.Season13', 'EventFlag.LobbySeason13', 'WL0']);
});

test('an account keeps at most 16 unused exchange codes and 8 launcher streams', async t => {
  const { root, call, register } = await start(t);
  const launcher = await register('codes');
  const codes = [];
  for (let i = 0; i < 17; i++) codes.push((await call('/v1/auth/exchange', { method: 'POST', token: launcher.token })).json.code);
  const redeem = code => call('/account/api/oauth/token', { method: 'POST', form: { grant_type: 'exchange_code', exchange_code: code } });
  assert.equal((await redeem(codes[0])).status, 400, 'the oldest code is dropped');
  assert.equal((await redeem(codes[1])).status, 200);
  assert.equal((await redeem(codes[16])).status, 200);
  const streams = [];
  for (let i = 0; i < 8; i++) streams.push(await agentStream(t, root, launcher.token));
  const refused = await fetch(`${root}/v1/launcher/events`, { headers: { Authorization: `Bearer ${launcher.token}` } });
  assert.equal(refused.status, 429);
  await refused.arrayBuffer();
  const other = await register('codes2');
  await agentStream(t, root, other.token);
});

test('each account’s profile lives on the server: base items, admin grants, locker kept between sessions', async t => {
  const { call, register, gameLogin, store, game } = await start(t);
  const player = await register('Player'), other = await register('Other');
  const token = (await gameLogin(player)).access_token, id = player.accountId;
  const profile = (command, body = {}, profileId = 'athena', owner = id, kind = 'client', as = token) =>
    call(`/fortnite/api/game/v2/profile/${owner}/${kind}/${command}?profileId=${profileId}&rvn=-1`, { method: 'POST', token: as, body });
  const athena = (await profile('QueryProfile')).json.profileChanges[0].profile;
  const owned = Object.values(athena.items).map(item => item.templateId).filter(template => template.startsWith('Athena'));
  for (const item of BASE_ITEMS) assert.ok(owned.includes(item), item);
  assert.ok(!owned.includes(EXTRA[0]));
  assert.match(athena.stats.attributes.favorite_character, /RebirthDefault/);
  const refused = await profile('SetCosmeticLockerSlot', { category: 'Character', itemToSlot: EXTRA[0], slotIndex: 0, lockerItem: 'sandbox_loadout' });
  assert.deepEqual([refused.status, refused.json.errorCode], [400, 'errors.com.epicgames.modules.profiles.operation_forbidden']);
  assert.match(refused.json.errorMessage, /non débloqué/);
  // The admin gives the skin: the next request already sees it, without any restart.
  store.grantItems('Player', [EXTRA[0]]);
  const equipped = await profile('SetCosmeticLockerSlot', { category: 'Character', itemToSlot: EXTRA[0], slotIndex: 0, lockerItem: 'sandbox_loadout' });
  assert.equal(equipped.status, 200);
  assert.equal(equipped.json.profileChanges[0].profile.stats.attributes.favorite_character, EXTRA[0]);
  // Kept in the base: a restarted service reads it back.
  game.profiles.forget(id);
  assert.equal((await profile('QueryProfile')).json.profileChanges[0].profile.stats.attributes.favorite_character, EXTRA[0]);
  assert.equal(store.gameProfile(id).athena.stats.attributes.favorite_character, EXTRA[0]);
  // Taken back: it leaves the locker.
  store.revokeItems('Player', [EXTRA[0]]);
  assert.notEqual((await profile('QueryProfile')).json.profileChanges[0].profile.stats.attributes.favorite_character, EXTRA[0]);
  // Purchases validate the live offer even for managed accounts.
  const buy = await profile('PurchaseCatalogEntry', { offerId: 'x', purchaseQuantity: 1 }, 'common_core');
  assert.match(buy.json.errorMessage, /prix sont requis/);
  // Another player's public profile is readable, never writable.
  const otherToken = (await gameLogin(other)).access_token;
  assert.equal((await profile('QueryProfile', {}, 'common_public', id, 'public', otherToken)).status, 200);
  const renamed = await profile('SetCosmeticLockerName', { lockerName: 'x' }, 'athena', id, 'public', otherToken);
  assert.equal(renamed.json.profileChanges[0].profile.items.sandbox_loadout.attributes.locker_name, 'Casier');
  assert.equal((await profile('QueryProfile', {}, 'athena', id, 'client', otherToken)).status, 403);
  assert.equal((await profile('QueryProfile', {}, 'athena', id, 'client', 'f'.repeat(64))).status, 401);
});

test('the launcher reads the VPS wallet and both pages of the game’s current shop before launching Fortnite', async t => {
  const moreOutfits = Array.from({ length: 8 }, (_, index) => `AthenaCharacter:CID_Shop${index}`);
  const { call, register, gameLogin, store, game } = await start(t, { buildItems: [SEASON_STOREFRONT_ITEM, ...moreOutfits] });
  const account = await register('Shopper'), other = await register('Other');
  assert.equal(store.gameProfile(account.accountId), null);
  assert.equal((await call('/v1/shop')).status, 401);
  assert.equal((await call('/v1/shop/purchase', { method: 'POST', body: { offerId: 'x', expectedPrice: 0 } })).status, 401);
  store.grantVbucks('Shopper', 700);
  const snapshot = await call('/v1/shop', { token: account.token });
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.headers.get('cache-control'), 'no-store');
  assert.equal(snapshot.json.vbucks, 3700);
  assert.ok(Date.parse(snapshot.json.expiresAt) > Date.now());
  assert.equal(store.pendingVbucksGrants(account.accountId).length, 0);
  assert.equal((await call('/v1/shop', { token: other.token })).json.vbucks, 3000);
  const token = (await gameLogin(account)).access_token;
  assert.equal((await call('/v1/shop', { token })).status, 401, 'game tokens cannot spend through launcher routes');
  const catalog = (await call('/fortnite/api/storefront/v2/catalog', { token })).json;
  assert.equal(snapshot.json.expiresAt, catalog.expiration);
  const raw = catalog.storefronts.filter(storefront => ['BRWeeklyStorefront', 'BRDailyStorefront', 'BRSpecialFeatured', 'BRSpecialDaily'].includes(storefront.name))
    .flatMap(storefront => storefront.catalogEntries).filter(entry => entry.itemGrants.every(grant => game.profiles.game.templates.includes(grant.templateId)));
  assert.equal(snapshot.json.offers.length, raw.length);
  const eligible = catalog.storefronts.flatMap(s => s.catalogEntries).filter(e => e.refundable);
  assert.ok(eligible.length && eligible.every(e => e.offerId.startsWith('AthenaCharacter:')));
  const seasonOffers = catalog.storefronts.find(storefront => storefront.name === 'BRSeasonStorefront').catalogEntries
    .filter(entry => entry.itemGrants.every(grant => grant.templateId === SEASON_STOREFRONT_ITEM));
  assert.equal(seasonOffers.length, 1);
  assert.ok(snapshot.json.offers.every(offer => !seasonOffers.some(entry => entry.offerId === offer.offerId)));
  const hiddenPurchase = await call('/v1/shop/purchase', { method: 'POST', token: account.token,
    body: { offerId: seasonOffers[0].offerId, expectedPrice: seasonOffers[0].prices[0].finalPrice } });
  assert.equal(hiddenPurchase.status, 409);
  assert.equal(hiddenPurchase.json.error, 'offer_unavailable');
  for (const offer of snapshot.json.offers) {
    const original = raw.find(entry => entry.offerId === offer.offerId);
    assert.equal(offer.price, original.prices[0].finalPrice);
    assert.equal(offer.regularPrice, original.prices[0].regularPrice);
    assert.equal(offer.currency, 'MtxCurrency');
    assert.equal(offer.owned, offer.items.every(item => BASE_ITEMS.includes(item.templateId)));
    assert.ok(['featured', 'daily'].includes(offer.section));
    // The launcher shows each item's in-game name; the game's own catalog stays as Fortnite sent it.
    assert.deepEqual(offer.items, original.itemGrants.map(grant => ({ ...grant, ...(NAMES[grant.templateId] ? { name: NAMES[grant.templateId] } : {}) })));
    assert.ok(original.itemGrants.every(grant => !('name' in grant)));
  }
  const items = snapshot.json.offers.flatMap(offer => offer.items);
  // The daily rotation decides which of these are on show (since 22/11 the Wonder outfit can be out of it).
  for (const [templateId, name] of Object.entries(NAMES)) {
    const shown = items.find(item => item.templateId === templateId);
    if (shown) assert.deepEqual(shown.name, name);
  }
  const floss = items.find(item => item.templateId === 'AthenaDance:EID_Floss');
  if (floss) assert.equal(floss.name, undefined);
  const extra = raw.find(entry => entry.meta.SectionId === 'Featured2');
  assert.ok(extra);
  const purchased = await call('/v1/shop/purchase', { method: 'POST', token: account.token,
    body: { offerId: extra.offerId, expectedPrice: extra.prices[0].finalPrice } });
  assert.equal(purchased.status, 200);
  assert.ok(purchased.json.offers.find(offer => offer.offerId === extra.offerId).owned);
});

test('launcher purchases persist the wallet and ownership for the game, rebuilds and refunds', async t => {
  const { call, register, gameLogin, store, game } = await start(t);
  const account = await register('Shopper'), other = await register('Other');
  const snapshot = (await call('/v1/shop', { token: account.token })).json;
  const offer = snapshot.offers.find(offer => !offer.owned && offer.offerId.startsWith('AthenaCharacter:')), body = { offerId: offer.offerId, expectedPrice: offer.price };
  const buy = () => call('/v1/shop/purchase', { method: 'POST', token: account.token, body });
  const results = await Promise.all([buy(), buy()]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  assert.equal(results.find(result => result.status === 409).json.error, 'already_owned');
  const bought = results.find(result => result.status === 200).json;
  assert.equal(bought.vbucks, snapshot.vbucks - offer.price);
  assert.equal(bought.offers.find(item => item.offerId === offer.offerId).owned, true);
  assert.equal((await call('/v1/me/summary', { token: account.token })).json.vbucks, bought.vbucks);
  assert.ok(store.locker(account.accountId).items.includes(offer.items[0].templateId));
  assert.ok(!store.locker(other.accountId).items.includes(offer.items[0].templateId));
  game.profiles.forget(account.accountId);
  const token = (await gameLogin(account)).access_token;
  const command = (name, body = {}, profileId = 'common_core') =>
    call(`/fortnite/api/game/v2/profile/${account.accountId}/client/${name}?profileId=${profileId}`, { method: 'POST', token, body });
  const athena = (await command('QueryProfile', {}, 'athena')).json.profileChanges[0].profile;
  assert.equal(athena.items[offer.items[0].templateId].templateId, offer.items[0].templateId);
  const core = (await command('QueryProfile')).json.profileChanges[0].profile;
  assert.equal(core.items.Currency.quantity, bought.vbucks);
  const duplicate = await command('PurchaseCatalogEntry', { offerId: offer.offerId, expectedTotalPrice: offer.price, purchaseQuantity: 1, currency: 'MtxCurrency' });
  assert.equal(duplicate.status, 400);
  assert.match(duplicate.json.errorMessage, /déjà/);
  const purchaseId = core.stats.attributes.mtx_purchase_history.purchases[0].purchaseId;
  assert.equal((await command('RefundMtxPurchase', { purchaseId })).status, 200);
  assert.ok(!store.locker(account.accountId).items.includes(offer.items[0].templateId));
  game.profiles.forget(account.accountId);
  assert.equal((await call('/v1/shop', { token: account.token })).json.vbucks, snapshot.vbucks);
  assert.equal(game.profiles.get(account).owned.has(offer.items[0].templateId), false);
  assert.equal((await command('RefundMtxPurchase', { purchaseId })).status, 400);
  assert.equal((await call('/v1/shop', { token: account.token })).json.vbucks, snapshot.vbucks);
  // Buying directly in the game uses the same checks and persists ownership too.
  assert.equal((await command('PurchaseCatalogEntry', { offerId: offer.offerId, expectedTotalPrice: offer.price, purchaseQuantity: 1 })).status, 200);
  game.profiles.forget(account.accountId);
  assert.equal((await call('/v1/shop', { token: account.token })).json.offers.find(item => item.offerId === offer.offerId).owned, true);
});

test('the shop and account summary use the same spendable wallet when several platforms have V-Bucks', async t => {
  const { call, register, game } = await start(t);
  const account = await register('Shopper'), profile = game.profiles.get(account);
  profile.data.common_core.items = {
    consoleVbucks: { templateId: 'Currency:MtxPurchased', quantity: 10000, attributes: { platform: 'PSN' } },
    ...profile.data.common_core.items,
  };
  profile.save();
  const snapshot = (await call('/v1/shop', { token: account.token })).json;
  assert.equal(snapshot.vbucks, 3000);
  assert.equal((await call('/v1/me/summary', { token: account.token })).json.vbucks, snapshot.vbucks);
  const offer = snapshot.offers.find(offer => !offer.owned);
  const purchase = await call('/v1/shop/purchase', { method: 'POST', token: account.token,
    body: { offerId: offer.offerId, expectedPrice: offer.price } });
  assert.equal(purchase.status, 200);
  assert.equal(purchase.json.vbucks, snapshot.vbucks - offer.price);
  assert.equal((await call('/v1/me/summary', { token: account.token })).json.vbucks, purchase.json.vbucks);
  assert.equal(game.profiles.get(account).data.common_core.items.consoleVbucks.quantity, 10000);
});

test('shop refuses stale prices, unknown offers, extra fields, insufficient funds and already-owned full lockers', async t => {
  const { call, register, store, game } = await start(t);
  const account = await register('Shopper');
  const snapshot = (await call('/v1/shop', { token: account.token })).json, offer = snapshot.offers.find(offer => !offer.owned);
  const purchase = body => call('/v1/shop/purchase', { method: 'POST', token: account.token, body });
  for (const body of [{ offerId: offer.offerId }, { offerId: offer.offerId, expectedPrice: -1 },
    { offerId: offer.offerId, expectedPrice: '0' }, { offerId: offer.offerId, expectedPrice: offer.price, accountId: account.accountId },
    { offerId: offer.offerId, expectedPrice: offer.price, purchaseQuantity: -1 }, { offerId: offer.offerId, expectedPrice: offer.price, items: [EXTRA[0]] }]) {
    const result = await purchase(body);
    assert.deepEqual([result.status, result.json.error], [400, 'invalid_shop_purchase']);
  }
  const stale = await purchase({ offerId: offer.offerId, expectedPrice: offer.price + 1 });
  assert.deepEqual([stale.status, stale.json.error], [409, 'price_changed']);
  const missing = await purchase({ offerId: 'expired-offer', expectedPrice: 0 });
  assert.deepEqual([missing.status, missing.json.error], [409, 'offer_unavailable']);
  const profiles = game.profiles.get(account);
  for (const quantity of [0, -1, 2, 1.5, '1']) assert.throws(() => profiles.command('common_core', 'PurchaseCatalogEntry', {
    offerId: offer.offerId, expectedTotalPrice: offer.price, purchaseQuantity: quantity,
  }), error => error.code === 'invalid_shop_purchase');
  profiles.wallet().quantity = 0; profiles.save();
  const poor = await purchase({ offerId: offer.offerId, expectedPrice: offer.price });
  assert.deepEqual([poor.status, poor.json.error], [409, 'insufficient_vbucks']);
  assert.equal(profiles.wallet().quantity, 0);
  assert.equal(store.locker(account.accountId).items.length, 0);
  store.setFullLocker('Shopper', true);
  const full = (await call('/v1/shop', { token: account.token })).json;
  assert.ok(full.offers.every(offer => offer.owned));
  const owned = await purchase({ offerId: offer.offerId, expectedPrice: offer.price });
  assert.deepEqual([owned.status, owned.json.error], [409, 'already_owned']);
  assert.equal((await call('/v1/shop', { token: account.token })).json.vbucks, 0);
});

test('failed shop writes roll back both SQLite ownership and the cached wallet', async t => {
  const { call, register, store, game } = await start(t);
  const account = await register('Shopper');
  const snapshot = (await call('/v1/shop', { token: account.token })).json, offer = snapshot.offers.find(offer => !offer.owned);
  const profile = game.profiles.get(account), data = structuredClone(store.gameProfile(account.accountId));
  for (const table of ['granted_items', 'game_profiles']) {
    store.db.exec(`CREATE TRIGGER reject_shop_write BEFORE ${table === 'granted_items' ? 'INSERT' : 'UPDATE'} ON ${table}
      BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
    assert.throws(() => profile.command('common_core', 'PurchaseCatalogEntry', {
      offerId: offer.offerId, expectedTotalPrice: offer.price, purchaseQuantity: 1,
    }), /disk full/);
    store.db.exec('DROP TRIGGER reject_shop_write');
    assert.equal(store.locker(account.accountId).items.length, 0);
    assert.deepEqual(store.gameProfile(account.accountId), data);
  }
  assert.equal(profile.wallet().quantity, snapshot.vbucks);
  assert.equal(profile.owned.has(offer.items[0].templateId), false);
  assert.equal(store.locker(account.accountId).items.length, 0);
  assert.deepEqual(store.gameProfile(account.accountId), data);
  assert.deepEqual((await call('/v1/shop', { token: account.token })).json, snapshot);
});

test('the native shop delivers a gift to a newly accepted friend and debits the sender only once', async t => {
  const { call, register, gameLogin, store, game, social } = await start(t);
  const sender = await register('Sender'), friend = await register('Friend');
  const token = (await gameLogin(sender)).access_token;
  const catalog = (await call('/fortnite/api/storefront/v2/catalog')).json;
  const offer = catalog.storefronts.flatMap(section => section.catalogEntries)
    .find(entry => entry.giftInfo?.bIsEnabled && entry.itemGrants.every(item => EXTRA.includes(item.templateId)));
  assert.ok(offer, 'the client catalog advertises gifting for cosmetics');
  assert.ok(catalog.storefronts.find(section => section.name === 'BRSeason13').catalogEntries.every(entry => !entry.giftInfo?.bIsEnabled));
  const hotfix = await call('/fortnite/api/cloudstorage/system/DefaultEngine.ini');
  assert.match(hotfix.buffer.toString(), /^Gifting\.DaysOfFriendshipBeforeCanGift=0$/m);
  const eligibility = `/fortnite/api/storefront/v2/gift/check_eligibility/recipient/${friend.accountId}/offer/${encodeURIComponent(offer.offerId)}`;
  const pathFor = (account, cmd) => `/fortnite/api/game/v2/profile/${account.accountId}/client/${cmd}?profileId=common_core`;
  const request = { offerId: offer.offerId, currency: 'MtxCurrency', expectedTotalPrice: offer.prices[0].finalPrice,
    receiverAccountIds: [friend.accountId], giftWrapTemplateId: 'GiftBox:gb_giftwrap2', personalMessage: 'Bon anniversaire !' };
  const send = (body = request) => call(pathFor(sender, 'GiftCatalogEntry'), { method: 'POST', token, body });
  assert.equal((await call(eligibility)).status, 401);
  assert.equal((await send({ ...request, receiverAccountIds: [sender.accountId] })).status, 400);
  store.requestFriend(sender.accountId, friend.accountId);
  assert.equal((await call(eligibility, { token })).status, 403);
  assert.equal((await send()).status, 403);
  store.requestFriend(friend.accountId, sender.accountId);
  assert.deepEqual((await call(eligibility, { token })).json, { price: offer.prices[0], items: offer.itemGrants });
  assert.equal((await send({ ...request, expectedTotalPrice: request.expectedTotalPrice + 1 })).status, 409);
  const before = game.profiles.get(sender).wallet().quantity;
  game.profiles.get(sender).command('common_core', 'SetAffiliateName', { affiliateName: 'Friend' });
  const gift = await send();
  assert.equal(game.profiles.get(friend).wallet().quantity, 3000 + Math.floor(request.expectedTotalPrice / 5));
  assert.equal(gift.status, 200);
  assert.equal(game.profiles.get(sender).wallet().quantity, before - request.expectedTotalPrice);
  assert.deepEqual(store.locker(sender.accountId).items, []);
  assert.deepEqual(store.locker(friend.accountId).items, offer.itemGrants.map(item => item.templateId));
  assert.equal((await send()).status, 409);
  assert.equal(game.profiles.get(sender).wallet().quantity, before - request.expectedTotalPrice);
  assert.deepEqual(gift.json.profileChanges[0].profile.stats.attributes.mtx_purchase_history.purchases, []);
  const purchase = store.gameProfile(sender.accountId).common_core.stats.attributes.mtx_purchase_history.purchases.at(-1);
  assert.equal((await call(pathFor(sender, 'RefundMtxPurchase'), { method: 'POST', token, body: { purchaseId: purchase.purchaseId } })).status, 400);

  const friendToken = (await gameLogin(friend)).access_token, events = [];
  t.after(social.connect(friend.accountId, event => events.push(event)));
  game.profiles.refreshOnline(social);
  game.profiles.refreshOnline(social);
  assert.equal(events.filter(event => event.body?.includes('com.epicgames.gift.received')).length, 1);
  const command = (cmd, body = {}) => call(pathFor(friend, cmd), { method: 'POST', token: friendToken, body });
  const items = (await command('QueryProfile')).json.profileChanges[0].profile.items;
  const [giftId, box] = Object.entries(items).find(([, item]) => item.templateId === 'GiftBox:gb_giftwrap2');
  assert.equal(box.attributes.fromAccountId, sender.accountId);
  assert.equal(box.attributes.params.userMessage, request.personalMessage);
  assert.deepEqual(box.attributes.lootList.map(item => item.itemType), offer.itemGrants.map(item => item.templateId));
  assert.equal((await command('RemoveGiftBox', { giftBoxItemIds: [giftId] })).status, 200);
  game.profiles.forget(friend.accountId);
  assert.equal((await command('QueryProfile')).json.profileChanges[0].profile.items[giftId], undefined);
  assert.equal(game.profiles.get(friend).owned.has(offer.itemGrants[0].templateId), true);
});

test('shop gifts respect the recipient setting and roll back every delivery if a write fails', async t => {
  const { call, register, gameLogin, store, game } = await start(t);
  const sender = await register('Sender'), first = await register('First'), second = await register('Second');
  const token = (await gameLogin(sender)).access_token, secondToken = (await gameLogin(second)).access_token;
  for (const friend of [first, second]) {
    store.requestFriend(sender.accountId, friend.accountId);
    store.requestFriend(friend.accountId, sender.accountId);
  }
  const senderProfile = game.profiles.get(sender), { offers, vbucks } = senderProfile.shop();
  const offer = offers.find(offer => !offer.owned && offer.price * 2 <= vbucks);
  assert.ok(offer);
  const options = bReceiveGifts => call(`/fortnite/api/game/v2/profile/${second.accountId}/client/SetReceiveGiftsEnabled?profileId=common_core`,
    { method: 'POST', token: secondToken, body: { bReceiveGifts } });
  const send = () => call(`/fortnite/api/game/v2/profile/${sender.accountId}/client/GiftCatalogEntry?profileId=common_core`,
    { method: 'POST', token, body: { offerId: offer.offerId, receiverAccountIds: [first.accountId, second.accountId],
      purchaseQuantity: 1, currency: 'MtxCurrency', expectedTotalPrice: offer.price * 2 } });
  assert.equal((await options(false)).status, 200);
  game.profiles.forget(second.accountId);
  assert.match((await send()).json.errorCode, /receiver_will_not_accept_gifts$/);
  assert.equal((await options(true)).status, 200);
  store.db.exec(`CREATE TRIGGER reject_second_gift BEFORE INSERT ON granted_items WHEN NEW.account_id = '${second.accountId}'
    BEGIN SELECT RAISE(ABORT, 'test delivery failed'); END`);
  const body = { offerId: offer.offerId, receiverAccountIds: [first.accountId, second.accountId], purchaseQuantity: 1,
    currency: 'MtxCurrency', expectedTotalPrice: offer.price * 2 };
  assert.throws(() => game.profiles.sendGift(sender, body), /test delivery failed/);
  store.db.exec('DROP TRIGGER reject_second_gift');
  assert.equal(senderProfile.wallet().quantity, vbucks);
  assert.deepEqual(store.locker(first.accountId).items, []);
  assert.equal(store.gameProfile(first.accountId), null);
  assert.equal((await send()).status, 200);
  for (const friend of [first, second]) assert.deepEqual(store.locker(friend.accountId).items, offer.items.map(item => item.templateId));
  assert.equal(game.profiles.get(sender).wallet().quantity, vbucks - offer.price * 2);
});

test('native battle pass purchases spend the real wallet once and persist rewards, tiers and ownership per account', async t => {
  const rewards = ['AthenaCharacter:CID_161_Athena_Commando_M_Drift', 'AthenaCharacter:CID_286_Athena_Commando_F_NeonCat',
    'AthenaDance:EID_Fresh', 'AthenaSkyDiveContrail:Trails_ID_074_DriftLightning'];
  const { call, register, store, game, gameLogin } = await start(t, { buildItems: rewards });
  const account = await register('PassBuyer'), other = await register('FreePlayer');
  const token = (await gameLogin(account)).access_token;
  const command = (name, body = {}, profileId = 'common_core') =>
    call(`/fortnite/api/game/v2/profile/${account.accountId}/client/${name}?profileId=${profileId}`, { method: 'POST', token, body });
  const buy = (offerId, purchaseQuantity, expectedTotalPrice) => command('PurchaseCatalogEntry', { offerId, purchaseQuantity, expectedTotalPrice, currency: 'MtxCurrency' });
  assert.equal((await command('QueryProfile', {}, 'athena')).json.profileChanges[0].profile.stats.attributes.book_purchased, false);
  const catalog = (await call('/fortnite/api/storefront/v2/catalog', { token })).json;
  assert.deepEqual(catalog.storefronts.find(store => store.name === 'BRSeason13').catalogEntries.map(entry => entry.offerId), [PASS_OFFER_ID]);
  assert.equal((await buy(LEVEL_OFFER_ID, 1, 150)).status, 400);
  const creator = await register('PassCreator');
  assert.equal((await command('SetAffiliateName', { affiliateName: 'PassCreator' })).status, 200);
  const results = await Promise.all([buy(PASS_OFFER_ID, 1, 950), buy(PASS_OFFER_ID, 1, 950)]);
  assert.deepEqual(results.map(result => result.status), [200, 200], 'a native repeat acknowledges the already successful purchase');
  const purchase = results.find(result => result.json.multiUpdate.length).json;
  assert.ok(purchase.multiUpdate[0].profileChanges.some(change => change.changeType === 'statModified' && change.name === 'book_purchased' && change.value === true));
  assert.ok(!purchase.multiUpdate[0].profileChanges.some(change => change.changeType === 'fullProfileUpdate'));
  assert.equal(store.gameProfile(account.accountId).common_core.items.Currency.quantity, 2050);
  assert.ok(rewards.slice(0, 2).every(template => store.locker(account.accountId).items.includes(template)));
  assert.equal((await buy(LEVEL_OFFER_ID, 3, 450)).status, 400);
  assert.equal(store.gameProfile(account.accountId).common_core.items.Currency.quantity, 2050);
  game.profiles.get(account).recordMatchXp('earned', 'survival', 480000);
  game.profiles.forget(account.accountId);
  let profile = game.profiles.get(account);
  assert.equal(profile.wallet().quantity, 2150, '100 from the free tier 4');
  assert.deepEqual([profile.data.athena.stats.attributes.level, profile.data.athena.stats.attributes.book_level,
    profile.data.athena.stats.attributes.book_purchased], [4, 4, true]);
  assert.ok(rewards.every(template => profile.owned.has(template) && store.locker(account.accountId).items.includes(template)));
  assert.deepEqual((await command('QueryProfile')).json.profileChanges[0].profile.stats.attributes.mtx_purchase_history.purchases, []);
  assert.deepEqual(purchase.profileChanges.find(c => c.name === 'mtx_purchase_history').value.purchases, []);
  const history = profile.data.common_core.stats.attributes.mtx_purchase_history.purchases;
  assert.deepEqual(history.map(purchase => purchase.totalMtxPaid), [950]);
  assert.equal(game.profiles.get(creator).wallet().quantity, 3000 + 190);
  for (const purchase of history) assert.equal((await command('RefundMtxPurchase', { purchaseId: purchase.purchaseId })).status, 400);
  game.profiles.forget(account.accountId);
  profile = game.profiles.get(account);
  assert.equal(profile.wallet().quantity, 2150);
  assert.equal(profile.data.common_core.stats.attributes.mtx_purchase_history.refundCredits, 3);
  // An old pass grant with a mistaken shop flag must not unlock a refund.
  const fake = { ...history[0], purchaseId: 'legacy-pass', refundable: true, offerId: rewards[0],
    metadata: {}, fulfillments: [], lootResult: [{ itemType: rewards[0], itemGuid: rewards[0], itemProfile: 'athena', quantity: 1 }] };
  profile.data.common_core.stats.attributes.mtx_purchase_history.purchases.push(fake);
  assert.equal(profile.shopSkinReceipt(fake), false);
  assert.throws(() => profile.command('common_core', 'RefundMtxPurchase', { purchaseId: fake.purchaseId }), /pas remboursables/);
  assert.equal(profile.wallet().quantity, 2150);
  assert.equal(profile.data.common_core.stats.attributes.mtx_purchase_history.refundCredits, 3);
  assert.ok(store.locker(account.accountId).items.includes(rewards[0]));
  profile.command('athena', 'SetCosmeticLockerSlot', { slotName: 'Character', itemToSlot: rewards[0], indexWithinSlot: 0 });
  assert.equal(profile.data.athena.stats.attributes.favorite_character, rewards[0]);
  assert.equal(game.profiles.get(other).wallet().quantity, 3000);
  assert.equal(game.profiles.get(other).data.athena.stats.attributes.book_purchased, false);
  assert.ok(rewards.every(template => !game.profiles.get(other).owned.has(template)));
});

test('failed battle pass and tier writes roll back SQLite ownership, paid state, rewards and wallet together', async t => {
  const rewards = ['AthenaCharacter:CID_161_Athena_Commando_M_Drift', 'AthenaDance:EID_Fresh'];
  const { register, store, game } = await start(t, { buildItems: rewards });
  const account = await register('PassRollback');
  const buy = (profile, offerId, purchaseQuantity, expectedTotalPrice) => profile.command('common_core', 'PurchaseCatalogEntry',
    { offerId, purchaseQuantity, expectedTotalPrice, currency: 'MtxCurrency' });
  for (const apply of [profile => buy(profile, PASS_OFFER_ID, 1, 950),
    profile => profile.recordMatchXp('earned', 'survival', 480000)]) {
    const profile = game.profiles.get(account), before = structuredClone(store.gameProfile(account.accountId));
    const ownedBefore = [...profile.owned], lockerBefore = store.locker(account.accountId);
    for (const table of ['granted_items', 'game_profiles']) {
      store.db.exec(`CREATE TRIGGER reject_pass_write BEFORE ${table === 'granted_items' ? 'INSERT' : 'UPDATE'} ON ${table}
        BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
      assert.throws(() => apply(profile), /disk full/);
      store.db.exec('DROP TRIGGER reject_pass_write');
      assert.deepEqual(profile.data, before);
      assert.deepEqual(store.gameProfile(account.accountId), before);
      assert.deepEqual([...profile.owned], ownedBefore);
      assert.deepEqual(store.locker(account.accountId), lockerBefore);
    }
    apply(profile);
  }
  game.profiles.forget(account.accountId);
  assert.equal(game.profiles.get(account).wallet().quantity, 2150);
  assert.ok(rewards.every(template => game.profiles.get(account).owned.has(template)));
});

test('shop refunds roll back failed writes and preserve a later full-locker grant', async t => {
  const { call, register, store, game } = await start(t);
  const account = await register('Shopper');
  const snapshot = (await call('/v1/shop', { token: account.token })).json, offer = snapshot.offers.find(offer => !offer.owned && offer.offerId.startsWith('AthenaCharacter:'));
  assert.equal((await call('/v1/shop/purchase', { method: 'POST', token: account.token,
    body: { offerId: offer.offerId, expectedPrice: offer.price } })).status, 200);
  const profile = game.profiles.get(account), data = structuredClone(store.gameProfile(account.accountId));
  const purchaseId = data.common_core.stats.attributes.mtx_purchase_history.purchases[0].purchaseId;
  for (const table of ['granted_items', 'game_profiles']) {
    store.db.exec(`CREATE TRIGGER reject_shop_refund BEFORE ${table === 'granted_items' ? 'DELETE' : 'UPDATE'} ON ${table}
      BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
    assert.throws(() => profile.command('common_core', 'RefundMtxPurchase', { purchaseId }), /disk full/);
    store.db.exec('DROP TRIGGER reject_shop_refund');
    assert.equal(profile.wallet().quantity, snapshot.vbucks - offer.price);
    assert.equal(profile.owned.has(offer.items[0].templateId), true);
    assert.ok(store.locker(account.accountId).items.includes(offer.items[0].templateId));
    assert.deepEqual(store.gameProfile(account.accountId), data);
  }
  store.setFullLocker('Shopper', true);
  const full = game.profiles.get(account);
  const refund = full.command('common_core', 'RefundMtxPurchase', { purchaseId });
  assert.equal(full.wallet().quantity, snapshot.vbucks);
  assert.equal(full.owned.has(offer.items[0].templateId), true);
  assert.ok(refund.multiUpdate[0].profileChanges[0].profile.items[offer.items[0].templateId]);
  assert.ok(!store.locker(account.accountId).items.includes(offer.items[0].templateId));
  game.profiles.forget(account.accountId);
  assert.equal((await call('/v1/shop', { token: account.token })).json.offers.find(entry => entry.offerId === offer.offerId).owned, true);
  store.setFullLocker('Shopper', false);
  assert.equal((await call('/v1/shop', { token: account.token })).json.offers.find(entry => entry.offerId === offer.offerId).owned, false);
});

test('an account that had sent a locker document starts its game profile from it', async t => {
  const { call, register, gameLogin, store } = await start(t);
  const player = await register('Player');
  store.grantItems('Player', [EXTRA[1]]);
  const slots = { Character: ['AthenaCharacter:CID_557_Athena_Commando_F_RebirthDefaultB'], Pickaxe: [EXTRA[1]] };
  store.saveProfile(player.accountId, { revision: 0, profile: { locker: { slots, bannerIconTemplate: 'brs13', bannerColorTemplate: 'defaultcolor3', lockerName: 'Mon casier' },
    banner: { icon: 'brs13', color: 'defaultcolor3' }, favorites: [EXTRA[1]], variants: {}, progression: { xp: 900 } } });
  const token = (await gameLogin(player)).access_token;
  const athena = (await call(`/fortnite/api/game/v2/profile/${player.accountId}/client/QueryProfile?profileId=athena`, { method: 'POST', token, body: {} })).json.profileChanges[0].profile;
  assert.equal(athena.stats.attributes.favorite_character, 'AthenaCharacter:CID_557_Athena_Commando_F_RebirthDefaultB');
  assert.equal(athena.stats.attributes.favorite_pickaxe, EXTRA[1]);
  // Levels started again for everyone with the season's progression: an older document's XP is not carried over.
  assert.deepEqual([athena.stats.attributes.level, athena.stats.attributes.xp], [1, 0]);
  assert.equal(athena.items[EXTRA[1]].attributes.favorite, true);
  assert.equal(athena.items.sandbox_loadout.attributes.locker_name, 'Mon casier');
});

test('admin V-Bucks queued before first login add to the 3000 starting balance and survive profile reloads', async t => {
  const { call, register, gameLogin, store, game, dir } = await start(t);
  const player = await register('Player'), other = await register('Other');
  const cli = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => cli.close());
  await admin(['vbucks', 'Player', '700'], { store: cli, print: () => {} });
  await admin(['vbucks', player.accountId, '300'], { store: cli, print: () => {} });
  assert.equal(store.gameProfile(player.accountId), null, 'the admin does not create or replace the game profile');
  assert.equal(cli.pendingVbucksGrants(player.accountId).length, 2);
  const token = (await gameLogin(player)).access_token;
  const route = `/fortnite/api/game/v2/profile/${player.accountId}/client/QueryProfile?profileId=common_core`;
  const first = await call(route, { method: 'POST', token, body: {} });
  assert.equal(first.status, 200);
  assert.equal(first.json.profileChanges[0].profile.items.Currency.quantity, 4000);
  assert.deepEqual(cli.pendingVbucksGrants(player.accountId), []);
  assert.equal(game.profiles.get(other).wallet().quantity, 3000);
  game.profiles.forget(player.accountId);
  assert.equal((await call(route, { method: 'POST', token, body: {} })).json.profileChanges[0].profile.items.Currency.quantity, 4000);
});

test('the real V-Bucks admin command refreshes a cached account without losing its match rewards', async t => {
  const { register, store, game, dir } = await start(t);
  const player = await register('Player'), other = await register('Other');
  const before = game.profiles.get(player);
  before.recordMatchRewards('ab'.repeat(16), { kills: 2, victory: true });
  const otherBefore = structuredClone(game.profiles.get(other).data);
  const revision = before.data.common_core.rvn;
  const grant = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '../Server/Multiplayer/admin.js'), 'vbucks', 'Player', '700'],
    { env: { ...process.env, SATURNFN_DATA: dir }, encoding: 'utf8' });
  assert.equal(grant.status, 0, grant.stderr);
  assert.match(grant.stdout, /\+700 V-Bucks/);
  const profile = game.profiles.get(player);
  assert.notEqual(profile, before, 'the queued credit invalidates the existing cache');
  assert.equal(profile.wallet().quantity, 3900);
  assert.equal(profile.data.common_core.rvn, revision + 1);
  assert.equal(profile.data.athena.stats.attributes.lifetime_wins, 1);
  assert.equal(profile.recordMatchRewards('ab'.repeat(16), { kills: 3, victory: true }), 50);
  assert.equal(store.gameProfile(player.accountId).common_core.items.Currency.quantity, 3950);
  assert.deepEqual(store.pendingVbucksGrants(player.accountId), []);
  assert.deepEqual(game.profiles.get(other).data, otherBefore);
  game.profiles.forget(player.accountId);
  assert.equal(game.profiles.get(player).wallet().quantity, 3950);
});

test('a failed admin V-Bucks acknowledgement leaves both wallet and queued credit retryable', async t => {
  const { register, store, game, dir } = await start(t);
  const account = await register('Player'), original = game.profiles.get(account);
  original.recordMatchRewards('ab'.repeat(16), { kills: 1, victory: false });
  const previous = structuredClone(original.data), cli = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => cli.close());
  cli.grantVbucks('Player', 600);
  const pending = cli.pendingVbucksGrants(account.accountId);
  store.db.exec(`CREATE TRIGGER fail_vbucks_delivery BEFORE DELETE ON pending_vbucks_grants BEGIN SELECT RAISE(ABORT, 'test credit acknowledgement failed'); END`);
  assert.throws(() => game.profiles.get(account), /test credit acknowledgement failed/);
  assert.deepEqual(store.gameProfile(account.accountId), previous);
  assert.deepEqual(cli.pendingVbucksGrants(account.accountId), pending);
  assert.equal(original.wallet().quantity, 3050, 'the failed rebuild never replaces the cached object');
  store.db.exec('DROP TRIGGER fail_vbucks_delivery');
  assert.equal(game.profiles.get(account).wallet().quantity, 3650);
  assert.deepEqual(cli.pendingVbucksGrants(account.accountId), []);
  game.profiles.forget(account.accountId);
  assert.equal(game.profiles.get(account).wallet().quantity, 3650);
});

test('full locker: a persistent SaturnFN gift contains only newly unlocked items and is removed once opened', async t => {
  const { call, register, gameLogin, store, game, dir } = await start(t);
  const player = await register('Player'), other = await register('Other');
  const cli = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => cli.close());
  cli.grantItems('Player', [EXTRA[0]]);
  const before = game.profiles.get(player).data.athena.rvn;
  await admin(['locker', 'Player', 'full'], { store: cli, catalog: EXTRA, print: () => {} });
  assert.equal(cli.pendingLockerGifts(player.accountId).length, 1);
  // No online connection is necessary: a later login materializes the queued gift.
  const token = (await gameLogin(player)).access_token;
  const profile = (command, body = {}, as = token) => call(`/fortnite/api/game/v2/profile/${player.accountId}/client/${command}?profileId=common_core`,
    { method: 'POST', body, token: as });
  const core = (await profile('QueryProfile')).json.profileChanges[0].profile;
  const gifts = Object.entries(core.items).filter(([, item]) => item.templateId.startsWith('GiftBox:'));
  assert.equal(gifts.length, 1);
  const [giftId, gift] = gifts[0];
  assert.equal(gift.templateId, 'GiftBox:gb_giftwrap1');
  assert.equal(gift.attributes.fromAccountId, GIFT_SENDER.accountId);
  assert.match(gift.attributes.params.userMessage, /SaturnFN.*full locker/);
  assert.deepEqual(gift.attributes.lootList.map(item => item.itemType).sort(), EXTRA.slice(1).sort());
  for (const loot of gift.attributes.lootList) {
    assert.deepEqual(loot, { itemType: loot.itemType, itemGuid: loot.itemType, itemProfile: 'athena', quantity: 1 });
    assert.ok(store.gameProfile(player.accountId).athena.items[loot.itemGuid]);
  }
  assert.ok(store.gameProfile(player.accountId).athena.rvn > before);
  assert.deepEqual(cli.pendingLockerGifts(player.accountId), []);
  assert.equal(Object.values(game.profiles.get(other).data.common_core.items).some(item => item.templateId.startsWith('GiftBox:')), false);
  const sender = await call(`/account/api/public/account/${GIFT_SENDER.accountId}`, { token });
  assert.deepEqual([sender.status, sender.json.id, sender.json.displayName], [200, GIFT_SENDER.accountId, 'SaturnFN']);
  assert.equal((await call(`/account/api/public/account/${GIFT_SENDER.accountId}`)).status, 401);
  const bulk = await call(`/account/api/public/account?accountId=${GIFT_SENDER.accountId}&accountId=${other.accountId}`, { token });
  assert.deepEqual(bulk.json.map(account => account.displayName).sort(), ['Other', 'SaturnFN']);
  // Forgetting the cache simulates the profile being read after a service restart.
  game.profiles.forget(player.accountId);
  assert.ok((await profile('QueryProfile')).json.profileChanges[0].profile.items[giftId]);
  const otherToken = (await gameLogin(other)).access_token;
  assert.equal((await profile('RemoveGiftBox', { giftBoxItemIds: [giftId] }, otherToken)).status, 403);
  assert.equal((await profile('RemoveGiftBox', { giftBoxItemIds: [giftId] })).status, 200);
  assert.equal(cli.setFullLocker('Player', true), false);
  game.profiles.forget(player.accountId);
  assert.equal((await profile('QueryProfile')).json.profileChanges[0].profile.items[giftId], undefined);
  for (const item of EXTRA) assert.ok(game.profiles.get(player).data.athena.items[item], 'opening the box keeps the cosmetics');
});

test('full locker for everyone: every current account gets its gift, new accounts get it at signup, off keeps what was given', async t => {
  const { register, store, dir } = await start(t);
  const player = await register('Player'), owner = await register('Owner');
  const cli = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => cli.close());
  cli.setFullLocker('Owner', true);
  const lines = [];
  await admin(['locker-all'], { store: cli, catalog: EXTRA, print: line => lines.push(line) });
  assert.match(lines.pop(), /seulement/);
  await admin(['locker-all', 'full'], { store: cli, catalog: EXTRA, print: line => lines.push(line) });
  // Owner already had it: one new gift only, for Player.
  assert.match(lines.pop(), /offert à 1 compte /);
  assert.equal(store.locker(player.accountId).fullLocker, true);
  assert.equal(cli.pendingLockerGifts(player.accountId).length, 1);
  assert.equal(cli.pendingLockerGifts(owner.accountId).length, 1);
  const late = await register('Late');
  assert.equal(store.locker(late.accountId).fullLocker, true);
  assert.equal(cli.pendingLockerGifts(late.accountId).length, 1);
  await admin(['locker-all'], { store: cli, catalog: EXTRA, print: line => lines.push(line) });
  assert.match(lines.pop(), /Tous les comptes/);
  await admin(['locker-all', 'off'], { store: cli, catalog: EXTRA, print: () => {} });
  const after = await register('After');
  assert.equal(store.locker(after.accountId).fullLocker, false);
  assert.equal(store.locker(late.accountId).fullLocker, true);
  await assert.rejects(admin(['locker-all', 'maybe'], { store: cli, catalog: EXTRA, print: () => {} }), /full ou off/);
});

test('full locker: revoking or replacing the grant clears old gifts and failed delivery is retried atomically', async t => {
  const { register, store, game } = await start(t);
  const account = await register('Player');
  const previous = structuredClone(game.profiles.get(account).data);
  store.setFullLocker('Player', true);
  const queued = store.pendingLockerGifts(account.accountId);
  store.db.exec(`CREATE TRIGGER fail_gift_delivery BEFORE DELETE ON pending_locker_gifts BEGIN SELECT RAISE(ABORT, 'test delivery failed'); END`);
  assert.throws(() => game.profiles.get(account), /test delivery failed/);
  assert.deepEqual(store.gameProfile(account.accountId), previous);
  assert.deepEqual(store.pendingLockerGifts(account.accountId), queued);
  store.db.exec('DROP TRIGGER fail_gift_delivery');
  const first = game.profiles.get(account);
  const giftIds = () => Object.keys(game.profiles.get(account).data.common_core.items).filter(id => !id.includes(':') && id !== 'Currency');
  assert.ok(first.data.common_core.items[queued[0].giftId]);
  // Both changes can happen between two game requests.
  store.setFullLocker('Player', false);
  store.setFullLocker('Player', true);
  const replacement = store.pendingLockerGifts(account.accountId)[0];
  assert.deepEqual(giftIds(), [replacement.giftId]);
  store.setFullLocker('Player', false);
  assert.deepEqual(giftIds(), []);
  for (const item of EXTRA) assert.equal(game.profiles.get(account).data.athena.items[item], undefined);
  store.setFullLocker('Player', true);
  store.setFullLocker('Player', false);
  assert.deepEqual(store.pendingLockerGifts(account.accountId), []);
  assert.deepEqual(giftIds(), []);
});

test('locker reset: the admin restores an online player to base items and clears an unopened gift without losing progress', async t => {
  const { call, register, gameLogin, store, game, dir } = await start(t);
  const player = await register('Player'), other = await register('Other');
  const token = (await gameLogin(player)).access_token, id = player.accountId;
  const cli = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => cli.close());
  const profile = (command = 'QueryProfile', body = {}, profileId = 'athena') =>
    call(`/fortnite/api/game/v2/profile/${id}/client/${command}?profileId=${profileId}`, { method: 'POST', token, body });
  const query = async (profileId = 'athena') => (await profile('QueryProfile', {}, profileId)).json.profileChanges[0].profile;
  const cosmetics = athena => Object.values(athena.items).map(item => item.templateId).filter(template => template.startsWith('Athena')).sort();
  await admin(['give', 'Player', EXTRA[0]], { store: cli, catalog: EXTRA, print: () => {} });
  await admin(['locker', 'Player', 'full'], { store: cli, catalog: EXTRA, print: () => {} });
  for (const [category, itemToSlot] of [['Character', EXTRA[0]], ['Pickaxe', EXTRA[1]], ['Backpack', EXTRA[2]], ['Dance', EXTRA[3]]]) {
    assert.equal((await profile('SetCosmeticLockerSlot', { category, itemToSlot, slotIndex: 0, lockerItem: 'sandbox_loadout' })).status, 200);
  }
  // Keep an unopened gift and real saved state in the warm game profile while the CLI uses its own connection.
  const saved = game.profiles.get(player);
  saved.data.progression.totalXp = 4321;
  saved.data.athena.stats.attributes.lifetime_wins = 7;
  saved.data.common_core.items.Currency.quantity = 4567;
  saved.save();
  assert.equal(Object.values((await query('common_core')).items).filter(item => item.templateId.startsWith('GiftBox:')).length, 1);
  const settings = Buffer.from('custom keybinds and video settings');
  store.putCloudFile(id, 'ClientSettings.Sav', settings);
  store.setSetting(id, 'privacy', { optOutOfPublicLeaderboards: false });
  const accountBefore = (await call('/v1/me', { token: player.token })).json;
  cli.grantItems('Other', [EXTRA[0]]);
  cli.setFullLocker('Other', true);
  const otherBefore = structuredClone(game.profiles.get(other).data);

  await admin(['locker', 'Player', 'reset'], { store: cli, catalog: EXTRA, print: () => {} });
  const athena = await query(), core = await query('common_core');
  assert.deepEqual(cosmetics(athena), [...BASE_ITEMS].sort());
  assert.deepEqual(cli.locker(id), { fullLocker: false, items: [] });
  assert.deepEqual(cli.pendingLockerGifts(id), []);
  assert.equal(Object.values(core.items).some(item => item.templateId.startsWith('GiftBox:')), false);
  assert.ok(BASE_ITEMS.includes(athena.stats.attributes.favorite_character));
  assert.equal(athena.stats.attributes.favorite_pickaxe, 'AthenaPickaxe:DefaultPickaxe');
  assert.equal(athena.stats.attributes.favorite_backpack, '');
  assert.equal(athena.stats.attributes.favorite_dance[0], '');
  const slots = athena.items.sandbox_loadout.attributes.locker_slots_data.slots;
  for (const slot of Object.values(slots)) assert.ok(slot.items.every(item => !EXTRA.includes(item)));
  assert.equal(athena.stats.attributes.xp, 4321);
  assert.equal(athena.stats.attributes.lifetime_wins, 7);
  assert.equal(core.items.Currency.quantity, 4567);
  assert.deepEqual((await call(`/fortnite/api/cloudstorage/user/${id}/ClientSettings.Sav`, { token })).buffer, settings);
  assert.deepEqual(store.setting(id, 'privacy'), { optOutOfPublicLeaderboards: false });
  assert.deepEqual((await call('/v1/me', { token: player.token })).json, accountBefore);
  assert.deepEqual(game.profiles.get(other).data, otherBefore);
  // A repeated reset and a service cache reload cannot bring revoked gear or its gift back.
  const afterReset = structuredClone(game.profiles.get(player).data);
  await admin(['locker', 'Player', 'reset'], { store: cli, catalog: EXTRA, print: () => {} });
  game.profiles.forget(id);
  assert.deepEqual(game.profiles.get(player).data, afterReset);
  assert.deepEqual(store.gameProfile(id), afterReset);
});

test('locker reset: queued gifts are cancelled before login and base still keeps individual grants', async t => {
  const { register, store, game, dir } = await start(t);
  const player = await register('Player');
  const cli = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => cli.close());
  cli.grantItems('Player', [EXTRA[0]]);
  cli.setFullLocker('Player', true);
  await admin(['locker', 'Player', 'base'], { store: cli, catalog: EXTRA, print: () => {} });
  const base = game.profiles.get(player).data;
  assert.ok(base.athena.items[EXTRA[0]]);
  assert.equal(base.athena.items[EXTRA[1]], undefined);
  assert.deepEqual(cli.locker(player.accountId), { fullLocker: false, items: [EXTRA[0]] });
  assert.deepEqual(cli.pendingLockerGifts(player.accountId), []);
  cli.setFullLocker('Player', true);
  assert.equal(cli.pendingLockerGifts(player.accountId).length, 1);
  await admin(['locker', 'Player', 'reset'], { store: cli, catalog: EXTRA, print: () => {} });
  assert.deepEqual(cli.pendingLockerGifts(player.accountId), []);
  game.profiles.forget(player.accountId);
  const reset = game.profiles.get(player).data;
  for (const item of EXTRA) assert.equal(reset.athena.items[item], undefined);
  for (const item of BASE_ITEMS) assert.ok(reset.athena.items[item]);
  assert.equal(Object.values(reset.common_core.items).some(item => item.templateId.startsWith('GiftBox:')), false);
  assert.deepEqual(store.locker(player.accountId), { fullLocker: false, items: [] });
});

test('full locker: live gifts also reach accounts beyond the first hundred connections', async t => {
  const { store, social, game } = await start(t);
  const connections = [], events = [];
  let recipient;
  for (let i = 0; i < 101; i++) {
    const account = store.register({ username: `Player${i}`, invite: store.createInvite(), passwordHash: 'test' });
    recipient = account;
    connections.push(social.connect(account.accountId, event => { if (i === 100) events.push(event); }));
  }
  t.after(() => connections.forEach(close => close()));
  store.setFullLocker(recipient.username, true);
  game.profiles.refreshOnline(social);
  assert.equal(events.filter(event => event.body?.includes('com.epicgames.gift.received')).length, 1);
  assert.equal(Object.values(store.gameProfile(recipient.accountId).common_core.items).filter(item => item.templateId === 'GiftBox:gb_giftwrap1').length, 1);
});

test('lobby content, hotfixes, keychain and the game’s own files come from the server', async t => {
  const { call, register, gameLogin } = await start(t);
  const player = await register('Player'), other = await register('Other');
  const token = (await gameLogin(player)).access_token, otherToken = (await gameLogin(other)).access_token;
  const list = await call('/fortnite/api/cloudstorage/system');
  assert.ok(list.json.some(file => file.filename === 'DefaultEngine.ini'));
  const engine = (await call('/fortnite/api/cloudstorage/system/DefaultEngine.ini')).buffer.toString();
  assert.match(engine, /ServerAddr="saturnfn\.test"/);
  assert.match(engine, /ServerPort=5222/);
  assert.match(engine, /bUseSSL=true/);
  assert.match(engine, /Domain=saturnfn\.test/);
  assert.match(engine, /Servers\[0\]=\(Address="203\.0\.113\.7",Port=3552\)/);
  // The region the game shows: no more "LOCAL".
  assert.match(engine, /DisplayName="Europe"/);
  assert.doesNotMatch(engine, /LOCAL|"Local"|127\.0\.0\.1|localhost/);
  const runtimeOptions = await call('/fortnite/api/cloudstorage/system/DefaultRuntimeOptions.ini');
  assert.equal(runtimeOptions.status, 200);
  const optionsText = runtimeOptions.buffer.toString();
  assert.match(optionsText, /^\[\/Script\/FortniteGame\.FortRuntimeOptions\]\s*(?:;[^\n]*\s*)*bUseTournamentAnonymousOverrideEnabled=false$/m);
  assert.doesNotMatch(optionsText, /^(?:bUseTournamentAnonymousOverrideEnabled=true|bAnonymousMode=|bHideOtherPlayerNames=)/mi);
  const frontend = await call('/fortnite/api/cloudstorage/system/DefaultGame.ini');
  assert.equal(frontend.status, 200);
  const frontendFile = list.json.find(file => file.filename === 'DefaultGame.ini');
  assert.equal(frontendFile.hash256, crypto.createHash('sha256').update(frontend.buffer).digest('hex'));
  const frontendSection = frontend.buffer.toString().split(/^\[/m).find(block => block.startsWith('/Script/FortniteGame.FortGameInstance]')) || '';
  assert.match(frontendSection, /^!FrontEndPlaylistData=ClearArray$/m);
  assert.deepEqual([...frontendSection.matchAll(/^\+FrontEndPlaylistData=\(PlaylistName=(\w+), PlaylistAccess=\(bEnabled=true,/gm)].map(entry => entry[1]),
    ['Playlist_Showdown_Solo', 'Playlist_Showdown_Duos', 'Playlist_DefaultSolo', 'Playlist_DefaultDuo']);
  const keychain = (await call('/fortnite/api/storefront/v2/keychain', { token })).json;
  assert.deepEqual(keychain, [`0123456789ABCDEF0123456789ABCDEF:${Buffer.alloc(32, 0x11).toString('base64')}`]);
  for (const denied of [undefined, player.token, 'ff'.repeat(32)]) {
    const response = await call('/fortnite/api/storefront/v2/keychain', { token: denied });
    assert.equal(response.status, 401, 'pak keys require a valid game session');
    assert.doesNotMatch(response.buffer.toString(), /0123456789ABCDEF|ERERERER/);
  }
  const pages = await call('/content/api/pages/fortnite-game/', { headers: { 'Accept-Language': 'fr' } });
  assert.equal(pages.status, 200);
  assert.deepEqual(pages.json.playlistinformation.playlist_info.playlists.map(playlist => playlist.playlist_name),
    ['Playlist_Showdown_Solo', 'Playlist_Showdown_Duos', 'Playlist_DefaultSolo', 'Playlist_DefaultDuo']);
  assert.ok((await call('/fortnite/api/storefront/v2/catalog', { token })).json.storefronts.length > 0);
  const image = await call('/images/welcome.png');
  assert.deepEqual([image.status, image.headers.get('content-type')], [200, 'image/png']);
  assert.equal((await call(`/fortnite/api/game/v2/tryPlayOnPlatform/account/${player.accountId}?platform=PC`, { method: 'POST', token })).buffer.toString(), 'true');
  assert.equal((await call('/datarouter/api/v1/public/data?SessionID=x', { method: 'POST', raw: 'x'.repeat(5000), headers: { 'Content-Type': 'application/octet-stream' } })).status, 204);
  // The game's settings file, per account.
  const settings = crypto.randomBytes(300 * 1024);
  const route = `/fortnite/api/cloudstorage/user/${player.accountId}/ClientSettings.Sav`;
  assert.equal((await call(route, { method: 'PUT', token, raw: settings, headers: { 'Content-Type': 'application/octet-stream' } })).status, 204);
  assert.deepEqual((await call(route, { token })).buffer, settings);
  // Without both hashes the game ignores the saved file ("Invalid file entry hash=") and uploads default settings over it.
  assert.deepEqual((await call(`/fortnite/api/cloudstorage/user/${player.accountId}`, { token })).json.map(file => [file.filename, file.length, file.hash, file.hash256]),
    [['ClientSettings.Sav', settings.length, crypto.createHash('sha1').update(settings).digest('hex'), crypto.createHash('sha256').update(settings).digest('hex')]]);
  const changed = crypto.randomBytes(5000);
  await call(route, { method: 'PUT', token, raw: changed, headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal((await call(`/fortnite/api/cloudstorage/user/${player.accountId}`, { token })).json[0].hash, crypto.createHash('sha1').update(changed).digest('hex'));
  assert.deepEqual((await call(route, { token })).buffer, changed);
  assert.equal((await call(route, { token: otherToken })).status, 403);
  // Without a game session a large body is refused before the server keeps it, on any route.
  for (const anonymous of [{}, { token: 'f'.repeat(64) }])
    assert.equal((await call(route, { method: 'PUT', raw: crypto.randomBytes(100 * 1024), headers: { 'Content-Type': 'application/octet-stream' }, ...anonymous })).status, 413);
  assert.deepEqual((await call(route, { token })).buffer, changed);
  assert.equal((await call(`/fortnite/api/cloudstorage/user/${player.accountId}/a%20b`, { token, method: 'PUT', raw: 'x' })).status, 400);
  const privacy = `/fortnite/api/game/v2/privacy/account/${player.accountId}`;
  assert.equal((await call(privacy, { method: 'POST', token, body: { optOutOfPublicLeaderboards: false } })).json.optOutOfPublicLeaderboards, false);
  assert.equal((await call(privacy, { token })).json.optOutOfPublicLeaderboards, false);
  // Friends, parties and other accounts go through the social service, for the token's account.
  assert.equal((await call(`/friends/api/v1/${player.accountId}/summary`, { token })).status, 200);
  assert.equal((await call(`/friends/api/v1/${player.accountId}/summary`, { token: otherToken })).status, 403);
  const lookup = await call('/account/api/public/account/displayName/Other', { token });
  assert.deepEqual([lookup.status, lookup.json.id], [200, other.accountId]);
  assert.equal((await call(`/account/api/public/account/${player.accountId}`, { token })).json.displayName, 'Player');
  assert.equal((await call('/fortnite/api/game/v2/unknown', { token })).status, 404);
});

test('Fortnite text heartbeats keep matchmaking open until a successful session handoff', { timeout: 5000 }, async t => {
  const { call, register, gameLogin, root, game } = await start(t, { matchOptions: { queueWaitMs: 100 } });
  const player = await register('Player'), token = (await gameLogin(player)).access_token;
  const agent = await agentStream(t, root, player.token, { 'X-SaturnFN-Match-Config': '1', 'X-SaturnFN-Multiplayer': '1' });
  const ticket = (await call(`/fortnite/api/game/v2/matchmakingservice/ticket/player/${player.accountId}?bucketId=${BUCKET}&player.platform=Mac`, { token })).json;
  const socket = new WebSocket(ticket.serviceUrl);
  const closed = new Promise(resolve => socket.addEventListener('close', resolve));
  t.after(() => socket.close());
  let pongs = 0, pong;
  const heartbeats = new Promise(resolve => { pong = resolve; });
  socket.addEventListener('message', event => {
    if (event.data === 'pong' && ++pongs === 1) socket.send('ping');
    if (pongs === 2) pong();
  });
  await new Promise(resolve => socket.addEventListener('open', resolve));
  socket.send('ping'); await heartbeats;
  const assignment = await agent.next('match.start');
  assert.equal(socket.readyState, WebSocket.OPEN);
  assert.equal(game.matchmaking.status(player.accountId).state, 'starting');
  await call('/v1/launcher/match', { method: 'POST', token: player.token, body: { job: assignment.job, state: 'ready' } });
  const close = await closed;
  assert.deepEqual([close.code, close.reason], [1000, 'service.success.0']);
  assert.equal(game.matchmaking.status(player.accountId).state, 'assigned');
});

test('a match: ticket, the launcher starts the host, the game is sent to it, XP and history follow', async t => {
  let now = Date.now();
  const { call, register, gameLogin, root, store, game } = await start(t, { matchOptions: { clock: () => now } });
  const player = await register('Player'), token = (await gameLogin(player)).access_token;
  const ticketRoute = `/fortnite/api/game/v2/matchmakingservice/ticket/player/${player.accountId}?partyPlayerIds=${player.accountId}&bucketId=${BUCKET}&player.platform=Mac`;
  // No launcher listening: nothing can start the match on the Mac.
  const closed = await call(ticketRoute, { token });
  assert.equal(closed.status, 503);
  assert.match(closed.json.errorMessage, /launcher SaturnFN ouvert/);
  const agent = await agentStream(t, root, player.token);
  assert.deepEqual(await agent.next('hello'), { type: 'hello', job: null });
  const nativeAgent = await agentStream(t, root, player.token, { 'X-SaturnFN-Match-Config': '1' });
  assert.deepEqual(await nativeAgent.next('hello'), { type: 'hello', job: null });
  const ticket = (await call(ticketRoute, { token, headers: { 'X-Forwarded-Proto': 'https' } })).json;
  assert.match(ticket.serviceUrl, /^wss:\/\/127\.0\.0\.1:\d+\/v1\/matchmaking\?ticket=[a-f0-9]{48}$/);
  // Querying the profile before the search creates it, as the game does at login.
  await call(`/fortnite/api/game/v2/profile/${player.accountId}/client/QueryProfile?profileId=athena`, { method: 'POST', token, body: {} });
  const xpBefore = store.gameProfile(player.accountId).athena.stats.attributes.xp;
  const totalBefore = store.gameProfile(player.accountId).progression.totalXp;
  const balanceBefore = store.gameProfile(player.accountId).common_core.items.Currency.quantity;
  const messages = [], socket = new WebSocket(ticket.serviceUrl.replace(/^wss:\/\/[^/]+/, root.replace('http', 'ws')));
  const closedSocket = new Promise(resolve => socket.addEventListener('close', resolve));
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)));
  const startEvent = await agent.next('match.start');
  assert.equal(startEvent.mode, 'solo');
  assert.match(startEvent.loadout.stats.attributes.favorite_character, /^AthenaCharacter:CID_\d+_Athena_Commando_[FM]_RebirthDefault/);
  assert.ok(startEvent.loadout.items[startEvent.loadout.stats.attributes.favorite_character]);
  const nativeEvent = await nativeAgent.next('match.start');
  assert.deepEqual(startEvent.loadout.nativeConfig, nativeEvent.nativeConfig, 'older launchers retain the new settings inside the loadout they relay');
  assert.equal(startEvent.nativeConfig, undefined, 'legacy launchers receive one copy through their preserved loadout');
  assert.equal(nativeEvent.loadout, undefined, 'capable launchers receive no legacy profile or duplicate bot list');
  assert.equal(nativeEvent.nativeConfig.schema, 1);
  assert.equal(nativeEvent.nativeConfig.mode, 'solo');
  const equippedCharacter = nativeEvent.nativeConfig.cosmetics.find(item => item.slot === 'character');
  assert.equal(equippedCharacter.id, startEvent.loadout.stats.attributes.favorite_character.split(':')[1]);
  assert.equal(equippedCharacter.path, `/Game/Cosmetics/${equippedCharacter.id}.${equippedCharacter.id}`);
  assert.ok(nativeEvent.nativeConfig.botCosmetics.length > 0);
  assert.ok(nativeEvent.nativeConfig.botCosmetics.every(item => ['Character', 'Backpack', 'Pickaxe', 'Glider', 'SkyDiveContrail'].includes(item.member)));
  assert.doesNotMatch(JSON.stringify(nativeEvent.nativeConfig), /keys|owned|favorite|AthenaCharacter:/);
  const step = (state, extra = {}) => call('/v1/launcher/match', { method: 'POST', token: player.token, body: { job: startEvent.job, state, ...extra } });
  assert.equal((await step('rewards', { kills: 1, victory: false })).json.current, false, 'the host must first reach running');
  assert.equal(store.gameProfile(player.accountId).common_core.items.Currency.quantity, balanceBefore);
  assert.equal((await step('ready')).json.current, true);
  for (let i = 0; i < 50 && !messages.some(message => message.name === 'Play'); i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(messages.map(message => message.payload.state ?? message.name), ['Connecting', 'Waiting', 'Queued', 'SessionAssignment', 'Play']);
  const matchmakingClose = await closedSocket;
  assert.deepEqual([matchmakingClose.code, matchmakingClose.reason], [1000, 'service.success.0']);
  assert.equal(game.matchmaking.status(player.accountId).state, 'assigned', 'successful matchmaking ends before native travel, without cancelling its reservation');
  const { sessionId } = messages.at(-1).payload;
  const keyRoute = `/fortnite/api/game/v2/matchmaking/account/${player.accountId}/session/${sessionId}`;
  const sessionKey = await call(keyRoute, { token });
  assert.equal(sessionKey.status, 200);
  assert.deepEqual([sessionKey.json.accountId, sessionKey.json.sessionId], [player.accountId, sessionId]);
  assert.equal(Buffer.from(sessionKey.json.key, 'base64').length, 32, 'the game requires a 256-bit encryption key');
  assert.deepEqual((await call(keyRoute, { token })).json, sessionKey.json, 'repeated key lookup must preserve the handshake key');
  const details = (await call(`/fortnite/api/matchmaking/session/${sessionId}`, { token })).json;
  assert.deepEqual([details.serverAddress, details.serverPort, details.attributes.PLAYLISTNAME_s, details.attributes.SUBREGION_s], ['127.0.0.1', 7777, 'Playlist_DefaultSolo', 'EU']);
  assert.equal((await call(`/fortnite/api/matchmaking/session/${sessionId}/join`, { method: 'POST', token })).status, 204);
  // Another search while this one runs is refused.
  assert.equal((await call(ticketRoute, { token })).status, 409);
  await step('travelling'); await step('running');
  await closedSocket;
  const xpAfter = store.gameProfile(player.accountId).athena.stats.attributes.xp;
  assert.ok(xpAfter - xpBefore >= 25 && xpAfter - xpBefore < 250);
  assert.equal((await step('rewards', { kills: 1, victory: true })).json.current, true);
  assert.equal(store.gameProfile(player.accountId).common_core.items.Currency.quantity, balanceBefore, 'still in the bus: nothing is paid yet');
  now += 20 * 60000; // Past the landing and the storm's shortest match (fair-play.js): the reports below are paid in full.
  for (const rewards of [{ kills: -1, victory: false }, { kills: 1001, victory: false }, { kills: 1.1, victory: false },
    { kills: '1', victory: false }, { kills: 1, victory: 'true' }, { kills: 1 }])
    assert.equal((await step('rewards', rewards)).status, 400);
  const other = await register('Other');
  assert.equal((await call('/v1/launcher/match', { method: 'POST', token: other.token,
    body: { job: startEvent.job, state: 'rewards', kills: 1, victory: false } })).json.current, false);
  assert.equal((await step('rewards', { kills: 1, victory: false, amount: 99999999 })).json.current, true);
  assert.equal(store.gameProfile(player.accountId).common_core.items.Currency.quantity, balanceBefore + 50);
  await step('rewards', { kills: 3, victory: true });
  game.profiles.forget(player.accountId); // Rebuild from the database before replaying the same counters.
  await step('rewards', { kills: 3, victory: true });
  await step('rewards', { kills: 1, victory: false });
  assert.equal(store.gameProfile(player.accountId).common_core.items.Currency.quantity, balanceBefore + 250);
  assert.equal(store.gameProfile(player.accountId).athena.stats.attributes.lifetime_wins, 1);
  await step('ended');
  assert.equal((await step('rewards', { kills: 4, victory: true })).json.current, false);
  // At quarter rate this match no longer earns tier 4 or its V-Bucks.
  const progressed = store.gameProfile(player.accountId);
  assert.equal(progressed.progression.totalXp, xpAfter + (20 * 3000 + 3 * 7500 + 40000) / 4);
  assert.equal(progressed.athena.stats.attributes.level, 1);
  assert.equal(progressed.athena.stats.attributes.book_level, 1);
  assert.equal(progressed.common_core.items.Currency.quantity, balanceBefore + 250);
  const summary = (await call('/v1/me/summary', { token: player.token })).json;
  assert.equal(summary.matchesPlayed, 1);
  const totalAfter = store.gameProfile(player.accountId).progression.totalXp;
  assert.ok(xpAfter > 0);
  assert.deepEqual([summary.lastMatch.mode, summary.lastMatch.result, summary.lastMatch.xpGained], ['solo', 'completed', totalAfter - totalBefore],
    'the history counts all the XP the match earned');
  assert.equal(summary.xp, totalAfter);
  assert.equal(summary.cosmetics.find(entry => entry.type === 'AthenaCharacter').owned, 8);
  // A finished job's events are ignored, and a new search works again.
  assert.equal((await step('running')).json.current, false);
  assert.equal((await call(ticketRoute, { token })).status, 200);
});

test('a match the game cancels, or whose host fails, stops on the Mac and frees the next search', async t => {
  const { call, register, gameLogin, root } = await start(t);
  const player = await register('Player'), token = (await gameLogin(player)).access_token;
  const ticketRoute = `/fortnite/api/game/v2/matchmakingservice/ticket/player/${player.accountId}?bucketId=${BUCKET}&player.platform=Mac`;
  const agent = await agentStream(t, root, player.token);
  const open = async () => {
    const ticket = (await call(ticketRoute, { token })).json, messages = [];
    const socket = new WebSocket(ticket.serviceUrl);
    socket.addEventListener('message', event => messages.push(JSON.parse(event.data)));
    const closed = new Promise(resolve => socket.addEventListener('close', resolve));
    return { socket, messages, closed, start: await agent.next('match.start') };
  };
  const first = await open();
  first.socket.close();
  assert.equal((await agent.next('match.cancel')).job, first.start.job);
  await call('/v1/launcher/match', { method: 'POST', token: player.token, body: { job: first.start.job, state: 'ended' } });
  const second = await open();
  await call('/v1/launcher/match', { method: 'POST', token: player.token, body: { job: second.start.job, state: 'failed', error: 'Fortnite est fermé ou inaccessible.' } });
  await second.closed;
  assert.equal(second.messages.at(-1).name, 'Error');
  assert.equal(second.messages.at(-1).payload.errorMessage, 'Fortnite est fermé ou inaccessible.');
  await call('/v1/launcher/match', { method: 'POST', token: player.token, body: { job: second.start.job, state: 'ended' } });
  assert.equal((await call(ticketRoute, { token })).status, 200);
  assert.equal((await call('/v1/launcher/match', { method: 'POST', token: player.token, body: { job: 'x', state: 'dancing' } })).status, 400);
});

test('a ban reaches the game: its own ban screen data, no matchmaking, and a permanent ban refuses the login', async t => {
  const { call, register, gameLogin, store } = await start(t);
  const player = await register('Player'), token = (await gameLogin(player)).access_token;
  const core = async () => (await call(`/fortnite/api/game/v2/profile/${player.accountId}/client/QueryProfile?profileId=common_core`,
    { method: 'POST', token, body: {} })).json.profileChanges[0].profile;
  const lightswitch = async () => (await call('/lightswitch/api/service/bulk/status?serviceId=Fortnite', { token })).json[0];
  const ticket = () => call(`/fortnite/api/game/v2/matchmakingservice/ticket/player/${player.accountId}?bucketId=${BUCKET}&player.platform=Mac`, { token });
  const free = await core();
  assert.deepEqual(free.stats.attributes.ban_status, {});
  const ban = store.ban(player.accountId, { days: 30, reason: 'speed', source: 'anticheat' });
  const banned = await core();
  assert.ok(banned.rvn > free.rvn, 'the client sees a new revision');
  assert.deepEqual(banned.stats.attributes.ban_status, { bRequiresUserAck: true, banReasons: ['Exploiting'], bBanHasStarted: true,
    banStartTimeUtc: new Date(ban.createdAt).toISOString(), banDurationDays: 30,
    additionalInfo: 'Triche détectée par SaturnFN Anti-Cheat : Vitesse impossible (speedhack).', exploitProgramName: 'SaturnFN Anti-Cheat',
    competitiveBanReason: 'None' });
  assert.deepEqual([(await lightswitch()).banned, (await lightswitch()).allowedActions], [false, ['PLAY', 'DOWNLOAD']], 'a temporary ban still logs in to show its screen');
  const refused = await ticket();
  assert.equal(refused.status, 403);
  assert.match(refused.json.errorMessage, /^Ton compte SaturnFN est banni jusqu’au \d{2}\/\d{2}\/\d{4}\. Triche détectée/);
  store.ban(player.accountId, { days: null, reason: 'récidive', source: 'admin' });
  assert.deepEqual([(await lightswitch()).banned, (await lightswitch()).allowedActions], [true, []]);
  assert.equal((await core()).stats.attributes.ban_status.banDurationDays, 36500);
  store.unban(player.accountId);
  assert.deepEqual((await core()).stats.attributes.ban_status, {});
  assert.equal((await lightswitch()).banned, false);
  assert.notEqual((await ticket()).status, 403);
});

test('match rewards cannot credit a cancelling host or a two-Mac guest', t => {
  const rewards = [], account = { accountId: 'ab'.repeat(16), displayName: 'Player' };
  const coordinator = new MatchCoordinator({ profiles: { get: () => ({ recordMatchTime: () => 0, recordLateGameResult: () => 0, recordMatchPlayed: () => 100,
    recordMatchRewards: (...args) => rewards.push(args) }) }, store: { startMatch() {}, finishMatch() {}, activeBan: () => null } });
  t.after(() => coordinator.close());
  coordinator.connectAgent(account, () => {});
  const open = address => {
    coordinator.ticket(account, new URL(`http://localhost/ticket?bucketId=${BUCKET}&player.platform=Mac`), 'http://localhost');
    const job = coordinator.active.get(account.accountId);
    job.state = 'starting';
    for (const state of ['ready', 'travelling', 'running']) coordinator.hostEvent(account, { job: job.id, state, address });
    return job;
  };
  const host = open();
  coordinator.cancel(host);
  assert.equal(coordinator.hostEvent(account, { job: host.id, state: 'rewards', kills: 1, victory: true }), false);
  coordinator.hostEvent(account, { job: host.id, state: 'ended' });
  const guest = open('192.168.1.20');
  assert.equal(coordinator.hostEvent(account, { job: guest.id, state: 'rewards', kills: 1, victory: true }), false);
  assert.deepEqual(rewards, []);
});

test('a launcher that closes during a match ends it after a grace period', async t => {
  const { call, register, gameLogin, root, game } = await start(t, { matchOptions: { agentGraceMs: 50 } });
  const player = await register('Player'), token = (await gameLogin(player)).access_token;
  const agent = await agentStream(t, root, player.token);
  const ticket = (await call(`/fortnite/api/game/v2/matchmakingservice/ticket/player/${player.accountId}?bucketId=${BUCKET}&player.platform=Mac`, { token })).json;
  const socket = new WebSocket(ticket.serviceUrl);
  const begun = await agent.next('match.start');
  await call('/v1/launcher/match', { method: 'POST', token: player.token, body: { job: begun.job, state: 'ready' } });
  agent.close();
  for (let i = 0; i < 100 && game.matchmaking.status(player.accountId).state !== 'idle'; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(game.matchmaking.status(player.accountId).state, 'idle');
  socket.close();
});

test('the host gets the equipped items, random choices resolved among owned ones', () => {
  const item = (templateId, favorite = false) => ({ templateId, attributes: { favorite, variants: [{ channel: 'Material', active: 'Mat1', owned: ['Mat1'] }] } });
  const items = Object.fromEntries([item('AthenaCharacter:CID_A'), item('AthenaCharacter:CID_B', true), item('AthenaCharacter:CID_NPC_Guard', true),
    item('AthenaPickaxe:DefaultPickaxe'), item('AthenaDance:EID_Floss')].map(entry => [entry.templateId, entry]));
  const result = loadout({ items, stats: { attributes: { favorite_character: 'AthenaCharacter:CID_Random', favorite_pickaxe: 'AthenaPickaxe:DefaultPickaxe',
    favorite_glider: 'AthenaGlider:NotOwned', favorite_dance: ['AthenaDance:EID_Floss', '', 'AthenaDance:EID_NotOwned'] } } }, () => 0);
  assert.deepEqual(result.stats.attributes, { favorite_character: 'AthenaCharacter:CID_B', favorite_backpack: '', favorite_pickaxe: 'AthenaPickaxe:DefaultPickaxe',
    favorite_glider: '', favorite_skydivecontrail: '', favorite_dance: ['AthenaDance:EID_Floss', '', ''] });
  assert.deepEqual(Object.keys(result.items).sort(), ['AthenaCharacter:CID_B', 'AthenaDance:EID_Floss', 'AthenaPickaxe:DefaultPickaxe']);
});

test('native match settings contain only equipped cosmetics, active owned styles and safe bot assets', () => {
  const item = (templateId, variants = []) => ({ templateId, attributes: { variants } });
  const items = Object.fromEntries([
    item('AthenaCharacter:CID_A', [{ channel: 'Material', active: 'Mat1', owned: ['Mat1', 'Mat2'] }]),
    item('AthenaPickaxe:Pickaxe_A'), item('AthenaPetCarrier:Pet_A'), item('AthenaDance:EID_A'), item('AthenaCharacter:CID_Unequipped'),
  ].map(entry => [entry.templateId, entry]));
  const profile = { items, stats: { attributes: { favorite_character: 'AthenaCharacter:CID_A', favorite_pickaxe: 'AthenaPickaxe:Pickaxe_A',
    favorite_backpack: 'AthenaPetCarrier:Pet_A', favorite_dance: ['', 'AthenaDance:EID_A'] } } };
  const metadata = {
    'AthenaCharacter:CID_A': { path: '/Game/Cosmetics/CID_A.CID_A', variants: [{ internal: 'not sent' }] },
    'AthenaDance:EID_A': { path: '/Game/Cosmetics/EID_A.EID_A' },
    'AthenaCharacter:CID_NPC_Guard': { path: '/Game/Cosmetics/NPC.NPC' },
    'AthenaCharacter:CID_Random': { path: '/Game/Cosmetics/Random.Random' },
    'AthenaGlider:Glider_A': { path: '/Game/Cosmetics/Glider_A.Glider_A' },
    'AthenaBackpack:Bad_Path': { path: '/Game/../private' },
  };
  const config = buildMatchConfig('duo', loadout(profile), metadata);
  assert.deepEqual(config, { schema: 1, mode: 'duo', cosmetics: [
    { slot: 'character', id: 'CID_A', path: '/Game/Cosmetics/CID_A.CID_A', variants: [{ channel: 'Material', active: 'Mat1' }] },
    { slot: 'backpack', id: 'Pet_A', variants: [] }, { slot: 'pickaxe', id: 'Pickaxe_A', variants: [] },
    { slot: 'glider', id: '', variants: [] }, { slot: 'contrail', id: '', variants: [] },
    { slot: 'dance1', id: 'EID_A', path: '/Game/Cosmetics/EID_A.EID_A', variants: [] },
  ], botCosmetics: [{ member: 'Character', path: '/Game/Cosmetics/CID_A.CID_A' }, { member: 'Glider', path: '/Game/Cosmetics/Glider_A.Glider_A' }] });
  assert.equal(profile.items['AthenaCharacter:CID_A'].attributes.variants[0].owned.length, 2, 'the persistent profile is not changed');
  assert.doesNotMatch(JSON.stringify(config), /CID_Unequipped|NPC|Random|internal|private|Mat2/);
  for (const bad of [
    () => buildMatchConfig('creative', loadout(profile), metadata),
    () => buildMatchConfig('solo', { ...profile, items: {} }, metadata),
    () => buildMatchConfig('solo', loadout(profile), { ...metadata, 'AthenaCharacter:CID_A': { path: '/Game/../../private' } }),
    () => buildMatchConfig('solo', { ...profile, items: { ...items, 'AthenaCharacter:CID_A': item('AthenaCharacter:CID_A',
      [{ channel: 'Material', active: 'Mat9', owned: ['Mat1'] }]) } }, metadata),
    () => buildMatchConfig('solo', { ...profile, items: { ...items, 'AthenaCharacter:CID_A': item('AthenaCharacter:CID_A',
      [{ channel: 'Material', active: 1, owned: [1] }]) } }, metadata),
    () => buildMatchConfig('solo', { ...profile, items: { ...items, 'AthenaCharacter:CID_A': item('AthenaCharacter:CID_A',
      [{ channel: 'Material', active: 'Mat1', owned: ['Mat1'] }, { channel: 'Material', active: 'Mat1', owned: ['Mat1'] }]) } }, metadata),
  ]) assert.throws(bad);
});

test('the launcher’s account page and news come from the server', async t => {
  const { call, register } = await start(t);
  const player = await register('Player');
  const summary = await call('/v1/me/summary', { token: player.token });
  assert.equal(summary.status, 200);
  assert.deepEqual([summary.json.displayName, summary.json.matchesPlayed, summary.json.lastMatch], ['Player', 0, null]);
  assert.equal(summary.json.cosmetics.find(entry => entry.type === 'AthenaCharacter').available, 9);
  assert.equal((await call('/v1/me/summary')).status, 401);
  const news = (await call('/v1/news?lang=fr')).json;
  assert.ok(news.length > 0);
  assert.ok(news.every(entry => typeof entry.title === 'string' && (entry.image === null || /^[a-z0-9_-]+\.png$/i.test(entry.image))));
  assert.ok(news.some(entry => entry.image));
  assert.deepEqual((await call('/v1/health')).json, { service: 'saturnfn', protocolVersion: 2, game: true });
});

/** A minimal libstrophe: stream, optional STARTTLS, SASL PLAIN, bind, session. */
async function xmppClient(port, token, { ca = null, session = true } = {}) {
  let socket = net.connect(port, '127.0.0.1'), received = '';
  const waiters = [];
  const listen = stream => stream.on('data', data => { received += data.toString(); waiters.splice(0).forEach(resolve => resolve()); });
  listen(socket);
  const until = async pattern => {
    for (let i = 0; i < 200; i++) {
      const match = received.match(pattern);
      if (match) { received = received.slice(match.index + match[0].length); return match; }
      await new Promise(resolve => { waiters.push(resolve); setTimeout(resolve, 25); });
    }
    throw new Error(`no ${pattern} in ${received}`);
  };
  await new Promise(resolve => socket.once('connect', resolve));
  const open = () => socket.write('<?xml version="1.0"?><stream:stream to="saturnfn.test" xmlns="jabber:client" xmlns:stream="http://etherx.jabber.org/streams" version="1.0">');
  open();
  if (ca) {
    await until(/<starttls xmlns="urn:ietf:params:xml:ns:xmpp-tls"><required\/><\/starttls>/);
    socket.write('<starttls xmlns="urn:ietf:params:xml:ns:xmpp-tls"/>');
    await until(/<proceed[^>]*\/>/);
    socket.removeAllListeners('data');
    socket = tls.connect({ socket, ca, servername: 'saturnfn.test' });
    await new Promise(resolve => socket.once('secureConnect', resolve));
    listen(socket); open();
  }
  await until(/<mechanism>PLAIN<\/mechanism>/);
  socket.write(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${Buffer.from(`\0player\0${token}`).toString('base64')}</auth>`);
  const result = await until(/<(success|failure)\b/);
  if (result[1] === 'failure') return { failed: true, socket };
  open(); await until(/<bind /);
  socket.write('<iq type="set" id="bind1"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>V2:Fortnite:MAC::ABC</resource></bind></iq>');
  await until(/<jid>/);
  if (session) {
    socket.write('<iq id="_xmpp_session1" type="set"><session xmlns="urn:ietf:params:xml:ns:xmpp-session"/></iq>');
    await until(/<iq xmlns="jabber:client" type="result" id="_xmpp_session1"[^>]*\/>/);
  }
  return { socket, until, send: text => socket.write(text), unread: () => received };
}
/** Hangs up every game and waits until the server has handled it: a game that leaves goes offline for its friends,
 *  which reads the store, closed by start()'s hook that runs first. The sockets' close events come after server.close's. */
async function stopXmpp(server, social) {
  server.closeClients();
  await new Promise(resolve => server.close(resolve));
  while (social.connectedAccountIds().length) await new Promise(resolve => setTimeout(resolve, 5));
}

test('full locker: the real admin process notifies an already connected game over XMPP without another request', async t => {
  const { store, social, register, gameLogin, game, dir } = await start(t);
  const account = await register('Player'), other = await register('Other');
  const token = (await gameLogin(account)).access_token;
  game.profiles.get(account);
  const xmpp = createXmppServer({ store, social, log: () => {} });
  await new Promise(resolve => xmpp.listen(0, '127.0.0.1', resolve));
  t.after(() => { xmpp.closeClients(); xmpp.close(); });
  const client = await xmppClient(xmpp.address().port, token);
  const events = [];
  const disconnect = social.connect(other.accountId, event => events.push(event));
  t.after(disconnect);
  game.profiles.refreshOnline(social); // Baseline before the grant; there is no gift notification.
  const grant = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '../Server/Multiplayer/admin.js'), 'locker', 'Player', 'full'],
    { env: { ...process.env, SATURNFN_DATA: dir }, encoding: 'utf8' });
  assert.equal(grant.status, 0, grant.stderr);
  assert.match(grant.stdout, /offert par SaturnFN/);
  const message = await client.until(/<message xmlns="jabber:client" from="xmpp-admin@saturnfn\.test"[^>]*><body>([^<]*com\.epicgames\.gift\.received[^<]*)<\/body><\/message>/);
  const notice = JSON.parse(message[1].replace(/&quot;/g, '"'));
  assert.deepEqual(notice.payload, {});
  assert.equal(notice.type, 'com.epicgames.gift.received');
  const gifts = Object.values(store.gameProfile(account.accountId).common_core.items).filter(item => item.templateId.startsWith('GiftBox:'));
  assert.equal(gifts.length, 1);
  assert.equal(gifts[0].attributes.fromAccountId, GIFT_SENDER.accountId);
  assert.equal(events.some(event => event.body?.includes('com.epicgames.gift.received')), false);
  const notices = [];
  const detach = social.connect(account.accountId, event => notices.push(event));
  t.after(detach);
  game.profiles.refreshOnline(social);
  assert.equal(store.setFullLocker('Player', true), false);
  game.profiles.refreshOnline(social);
  store.grantItems('Player', [EXTRA[0]]);
  game.profiles.refreshOnline(social);
  assert.equal(notices.some(event => event.body?.includes('com.epicgames.gift.received')), false, 'polling and repeated grants do not spam gifts');
  // Admin V-Bucks reach a connected game at once: it rereads common_core and shows the new balance.
  store.grantVbucks('Player', 23000);
  game.profiles.refreshOnline(social);
  assert.equal(notices.filter(event => event.body?.includes('com.epicgames.gift.received')).length, 1);
  assert.equal(store.pendingVbucksGrants(account.accountId).length, 0);
  game.profiles.refreshOnline(social);
  assert.equal(notices.filter(event => event.body?.includes('com.epicgames.gift.received')).length, 1);
  client.socket.destroy();
});

test('XMPP: the game logs in with its token, sees its friends’ presence, messages and party invites', async t => {
  const { store, social, register, gameLogin, call } = await start(t);
  const player = await register('Player'), other = await register('Other');
  store.requestFriend(player.accountId, other.accountId); store.requestFriend(other.accountId, player.accountId);
  const atomicToken = (await gameLogin(player)).access_token, otherToken = (await gameLogin(other)).access_token;
  const server = createXmppServer({ store, social, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeClients(); server.close(); });
  assert.equal((await xmppClient(server.address().port, player.token)).failed, true, 'a launcher session is not a game token');
  const a = await xmppClient(server.address().port, atomicToken), b = await xmppClient(server.address().port, otherToken);
  a.send('<iq type="get" id="r1"><query xmlns="jabber:iq:roster"/></iq>');
  await a.until(new RegExp(`<item jid="${other.accountId}@saturnfn\\.test"`));
  b.send('<presence><status>{"Status":"Dans le lobby"}</status></presence>');
  await a.until(new RegExp(`<presence xmlns="jabber:client" from="${other.accountId}@saturnfn\\.test/V2:Fortnite:MAC::ABC"[^>]*><status>`));
  b.send(`<message to="${player.accountId}@saturnfn.test/V2:Fortnite:MAC::ABC" type="chat"><body>salut</body></message>`);
  await a.until(/<message xmlns="jabber:client" type="chat"[^>]*><body>salut<\/body>/);
  // The missed invitations the game counts at login: both fields, or GetNumMissedPings fails.
  const count = route => call(`/party/api/v1/Fortnite/user/${route}/notifications/undelivered/count`, { token: atomicToken });
  assert.deepEqual((await count(player.accountId)).json, { pings: 0, invites: 0 });
  assert.equal((await count(other.accountId)).status, 403);
  // A party invitation made over HTTP arrives as a message from xmpp-admin.
  const party = (await call('/party/api/v1/Fortnite/parties', { method: 'POST', token: otherToken,
    body: { config: {}, join_info: { connection: { id: `${other.accountId}@saturnfn.test/V2:Fortnite:MAC::ABC` } }, meta: {} } })).json;
  assert.equal((await call(`/party/api/v1/Fortnite/parties/${party.id}/invites/${player.accountId}`, { method: 'POST', token: otherToken, body: {} })).status, 204);
  await a.until(/from="xmpp-admin@saturnfn\.test"[^>]*><body>[^<]*INITIAL_INVITE/);
  assert.deepEqual((await count(player.accountId)).json, { pings: 0, invites: 1 });
  await stopXmpp(server, social);
});

test('XMPP: a game that logs in after its friend sees that friend online, as libstrophe reads it', async t => {
  const { store, social, register, gameLogin } = await start(t);
  const player = await register('Player'), other = await register('Other');
  store.requestFriend(player.accountId, other.accountId); store.requestFriend(other.accountId, player.accountId);
  const atomicToken = (await gameLogin(player)).access_token, otherToken = (await gameLogin(other)).access_token;
  const server = createXmppServer({ store, social, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeClients(); server.close(); });
  const b = await xmppClient(server.address().port, otherToken);
  b.send('<presence><status>{"Status":"Dans le lobby"}</status></presence>');
  for (let i = 0; i < 100 && !social.online(other.accountId); i++) await new Promise(resolve => setTimeout(resolve, 10));
  // The real client's order: bind, session, its own presence. libstrophe drops every stanza that arrives before
  // the session result, so the friend's presence must come only after it.
  const a = await xmppClient(server.address().port, atomicToken, { session: false });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.doesNotMatch(a.unread(), /<presence/);
  a.send('<iq id="_xmpp_session1" type="set"><session xmlns="urn:ietf:params:xml:ns:xmpp-session"/></iq>');
  await a.until(/<iq xmlns="jabber:client" type="result" id="_xmpp_session1"[^>]*\/>/);
  assert.doesNotMatch(a.unread(), /<presence/);
  a.send('<presence><status>{"Status":""}</status></presence>');
  await a.until(new RegExp(`<presence xmlns="jabber:client" from="${other.accountId}@saturnfn\\.test/V2:Fortnite:MAC::ABC"[^>]*><status>\\{&quot;Status&quot;:&quot;Dans le lobby&quot;\\}</status>`));
  await b.until(new RegExp(`<presence xmlns="jabber:client" from="${player.accountId}@saturnfn\\.test/`));
  // A game that quits ends its stream without an unavailable presence: its friend sees it leave at once.
  a.send('</stream:stream>');
  await b.until(new RegExp(`<presence xmlns="jabber:client" from="${player.accountId}@saturnfn\\.test/[^"]*" to="[^"]*" type="unavailable"`));
  await stopXmpp(server, social);
});

test('XMPP with a certificate: STARTTLS is required before the token is sent', async t => {
  const { store, social, register, gameLogin } = await start(t);
  const player = await register('Player'), token = (await gameLogin(player)).access_token;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-tls-')), cert = path.join(dir, 'cert.pem'), key = path.join(dir, 'key.pem');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', '/CN=saturnfn.test', '-addext', 'subjectAltName=DNS:saturnfn.test', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  if (made.status !== 0) return t.skip('openssl absent');
  const server = createXmppServer({ store, social, secureContext: certificateLoader(cert, key), log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeClients(); server.close(); });
  // In clear, the server offers STARTTLS only and refuses a token.
  const socket = net.connect(server.address().port, '127.0.0.1'); let text = '';
  socket.on('data', data => { text += data; });
  await new Promise(resolve => socket.once('connect', resolve));
  socket.write('<?xml version="1.0"?><stream:stream to="saturnfn.test" xmlns="jabber:client" xmlns:stream="http://etherx.jabber.org/streams" version="1.0">');
  socket.write(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${Buffer.from(`\0p\0${token}`).toString('base64')}</auth>`);
  await new Promise(resolve => setTimeout(resolve, 200));
  socket.destroy();
  assert.doesNotMatch(text, /<mechanism>/);
  assert.match(text, /<starttls[^>]*><required\/>/);
  assert.match(text, /<failure/);
  const client = await xmppClient(server.address().port, token, { ca: fs.readFileSync(cert) });
  assert.ok(client.socket.encrypted);
  client.send('<iq type="get" id="r2"><query xmlns="jabber:iq:roster"/></iq>');
  await client.until(/<query xmlns="jabber:iq:roster">/);
  client.socket.destroy();
});

test('the launcher’s friends page: request by pseudo, acceptance, presence pushed on the launcher stream, removal', async t => {
  const { call, register, root, gameLogin } = await start(t);
  const nova = await register('Nova'), orion = await register('Orion');
  assert.equal((await call('/v1/friends')).status, 401);
  assert.deepEqual((await call('/v1/friends', { token: nova.token })).json, { friends: [], incoming: [], outgoing: [] });
  const orionStream = await agentStream(t, root, orion.token);
  await orionStream.next('hello');

  const unknown = await call('/v1/friends', { method: 'POST', token: nova.token, body: { displayName: 'Ghost' } });
  assert.deepEqual([unknown.status, unknown.json.error, unknown.json.message], [404, 'unknown_player', 'Aucun joueur SaturnFN avec ce pseudo.']);
  assert.equal((await call('/v1/friends', { method: 'POST', token: nova.token, body: { displayName: 'nova' } })).status, 400);
  const sent = await call('/v1/friends', { method: 'POST', token: nova.token, body: { displayName: 'orion' } });
  assert.equal(sent.json.result, 'requested');
  assert.deepEqual(sent.json.outgoing.map(entry => entry.displayName), ['Orion']);
  assert.deepEqual(await orionStream.next('friends'), { type: 'friends' });
  const again = await call('/v1/friends', { method: 'POST', token: nova.token, body: { displayName: 'Orion' } });
  assert.deepEqual([again.status, again.json.error], [409, 'friend_request_already_sent']);

  const incoming = (await call('/v1/friends', { token: orion.token })).json.incoming;
  assert.deepEqual(incoming.map(entry => [entry.accountId, entry.displayName]), [[nova.accountId, 'Nova']]);
  const accepted = await call('/v1/friends', { method: 'POST', token: orion.token, body: { accountId: nova.accountId } });
  assert.equal(accepted.json.result, 'accepted');
  assert.deepEqual(accepted.json.friends.map(entry => [entry.displayName, entry.state, entry.character]), [['Nova', 'offline', null]]);
  assert.deepEqual(Object.keys(incoming[0]), ['accountId', 'displayName', 'since'], 'a request shows no locker');
  await orionStream.next('friends');

  // Nova opens the launcher, then Fortnite: Orion's launcher hears each change and reads it.
  const novaStream = await agentStream(t, root, nova.token);
  await orionStream.next('friends');
  assert.deepEqual((await call('/v1/friends', { token: orion.token })).json.friends.map(entry => entry.state), ['launcher']);
  const novaGame = await gameLogin(nova), gameEvents = new AbortController();
  t.after(() => gameEvents.abort());
  const gameStream = await fetch(`${root}/v1/events`, { headers: { Authorization: `Bearer ${novaGame.access_token}` }, signal: gameEvents.signal });
  assert.equal(gameStream.status, 200);
  assert.equal((await call('/v1/presence', { method: 'POST', token: novaGame.access_token, body: { status: '{"Status":"Salon - 1 / 4","bIsPlaying":false}' } })).status, 204);
  await orionStream.next('friends');
  assert.deepEqual((await call('/v1/friends', { token: orion.token })).json.friends.map(entry => [entry.state, entry.activity]), [['game', 'Salon - 1 / 4']]);
  // Nova's icon in Orion's launcher is the outfit Nova's game equips; another outfit reaches Orion's launcher at once.
  const outfits = async () => (await call('/v1/friends', { token: orion.token })).json.friends.map(entry => entry.character);
  const novaProfile = (command, body) => call(`/fortnite/api/game/v2/profile/${nova.accountId}/client/${command}?profileId=athena&rvn=-1`,
    { method: 'POST', token: novaGame.access_token, body });
  const first = (await novaProfile('QueryProfile', {})).json.profileChanges[0].profile.stats.attributes.favorite_character;
  assert.deepEqual(await outfits(), [first]);
  const next = BASE_ITEMS.find(item => item.startsWith('AthenaCharacter:') && item !== first);
  assert.equal((await novaProfile('SetCosmeticLockerSlot', { category: 'Character', itemToSlot: next, slotIndex: 0, lockerItem: 'sandbox_loadout' })).status, 200);
  await orionStream.next('friends');
  assert.deepEqual(await outfits(), [next]);
  gameEvents.abort();
  await orionStream.next('friends');
  assert.deepEqual((await call('/v1/friends', { token: orion.token })).json.friends.map(entry => entry.state), ['launcher']);
  novaStream.close();
  await orionStream.next('friends');
  assert.deepEqual((await call('/v1/friends', { token: orion.token })).json.friends.map(entry => entry.state), ['offline']);

  assert.equal((await call('/v1/friends/remove', { method: 'POST', token: orion.token, body: { accountId: 'nope' } })).status, 400);
  const removed = await call('/v1/friends/remove', { method: 'POST', token: orion.token, body: { accountId: nova.accountId } });
  assert.deepEqual(removed.json, { friends: [], incoming: [], outgoing: [] });
  const missing = await call('/v1/friends/remove', { method: 'POST', token: orion.token, body: { accountId: nova.accountId } });
  assert.deepEqual([missing.status, missing.json.error], [404, 'friendship_not_found']);
  assert.equal((await call('/v1/friends', { token: novaGame.access_token })).status, 401, 'a game token never reaches the launcher routes');
});

test('the launcher’s Discord presence: the game, its party and playlist, then the match the game writes in its member meta', async t => {
  const { call, register, root, gameLogin, social } = await start(t);
  const nova = await register('Nova');
  assert.equal((await call('/v1/me/presence')).status, 401);
  assert.deepEqual((await call('/v1/me/presence', { token: nova.token })).json,
    { game: 'offline', party: null, match: null, matchmaking: { state: 'idle', mode: null } });

  const novaGame = (await gameLogin(nova)).access_token, gameEvents = new AbortController();
  assert.equal((await fetch(`${root}/v1/events`, { headers: { Authorization: `Bearer ${novaGame}` }, signal: gameEvents.signal })).status, 200);
  const status = playing => call('/v1/presence', { method: 'POST', token: novaGame, body: { status: JSON.stringify({ Status: 'Salon - 1 / 4', bIsPlaying: playing }) } });
  assert.equal((await status(false)).status, 204);
  // The captain's playlist, as the 13.40 client writes it in the party meta.
  const party = (await call('/party/api/v1/Fortnite/parties', { method: 'POST', token: novaGame, body: { config: { max_size: 4 },
    join_info: { connection: { id: `${nova.accountId}@saturnfn.test/V2:Fortnite:MAC::ABC` } },
    meta: { 'Default:PlaylistData_j': '{"PlaylistData":{"playlistName":"Playlist_DefaultDuo","tournamentId":"","eventWindowId":"","regionId":"EU"}}' } } })).json;
  const lobby = (await call('/v1/me/presence', { token: nova.token })).json;
  assert.match(lobby.party.key, /^[a-f0-9]{32}$/);
  assert.notEqual(lobby.party.key, party.id, 'Discord never gets the id that joins the party');
  assert.deepEqual([lobby.game, lobby.party.size, lobby.party.playlist, lobby.match], ['lobby', 1, 'Playlist_DefaultDuo', null]);

  // In a match the game writes where it is, when the match started and how many players are left (seen in 13.40 logs).
  assert.equal((await call(`/party/api/v1/Fortnite/parties/${party.id}/members/${nova.accountId}/meta`, { method: 'PATCH', token: novaGame,
    body: { update: { 'Default:Location_s': 'InGame', 'Default:NumAthenaPlayersLeft_U': '15', 'Default:UtcTimeStartedMatchAthena_s': '2026-10-27T17:20:20.256Z' },
      delete: [], revision: 0 } })).status, 204);
  assert.equal((await status(true)).status, 204);
  const match = (await call('/v1/me/presence', { token: nova.token })).json;
  assert.deepEqual([match.game, match.party.key, match.match], ['playing', lobby.party.key, { playersLeft: 15, startedAt: '2026-10-27T17:20:20.256Z' }]);
  assert.equal((await call('/v1/me/presence', { token: novaGame })).status, 401, 'a game token never reads it');
  // The game's stream reads the friends list as it closes: let it close before the database does.
  gameEvents.abort();
  for (let i = 0; i < 400 && social.connectedAccountIds().length; i++) await new Promise(resolve => setTimeout(resolve, 5));
});

test('network telemetry requires a launcher session, validates bounds and cannot update another account', async t => {
  const { call, register, gameLogin, game } = await start(t);
  const account = await register('Measured'), other = await register('Unchanged');
  const gameToken = (await gameLogin(account)).access_token;
  const metrics = { latencyMs: 18, jitterMs: 2, cores: 8, memoryMb: 16384 };
  const report = (body, token = account.token) => call('/v1/launcher/network', { method: 'POST', token, body });
  assert.equal((await report(metrics, '')).status, 401);
  assert.equal((await report(metrics, gameToken)).status, 401);
  assert.deepEqual((await report({ ...metrics, accountId: other.accountId, address: 'attacker.example' })).json, { accepted: true });
  assert.equal(game.matchmaking.network.has(other.accountId), false);
  const saved = game.matchmaking.network.get(account.accountId);
  assert.deepEqual(Object.fromEntries(Object.keys(metrics).map(key => [key, saved[key]])), metrics);
  assert.equal(saved.address, '127.0.0.1');
  for (const invalid of [
    { ...metrics, latencyMs: -1 }, { ...metrics, latencyMs: 10001 }, { ...metrics, latencyMs: '18' },
    { ...metrics, jitterMs: null }, { ...metrics, jitterMs: 10001 }, { ...metrics, cores: 0 },
    { ...metrics, cores: 1025 }, { ...metrics, memoryMb: 127 }, { ...metrics, memoryMb: 4194305 }, {},
  ]) assert.equal((await report(invalid)).status, 400);
  assert.deepEqual(game.matchmaking.network.get(account.accountId), saved, 'invalid reports cannot replace the last valid measurements');
});

test('two authenticated games queue through the VPS, share one session and receive their own join destination', async t => {
  // Separate relay tests cover transport; this integration verifies HTTP auth, SSE jobs, matchmaking WebSockets and game routes.
  const relay = {
    create: (_matchId, hostId, ids) => new Map(ids.map((id, peerId) => [id, { token: `relay-${peerId}`, peerId, role: id === hostId ? 'host' : 'guest' }])),
    ready: () => true, remove() {}, removePeer() {}, close() {}, upgrade: () => false,
  };
  const { call, register, gameLogin, root, game, store } = await start(t, { matchOptions: { queueWaitMs: 100, relay } });
  const host = await register('HostPlayer'), guest = await register('GuestPlayer'), outsider = await register('OutsidePlayer');
  const [hostLogin, guestLogin, outsiderLogin] = await Promise.all([host, guest, outsider].map(gameLogin));
  const capable = { 'X-SaturnFN-Match-Config': '1', 'X-SaturnFN-Multiplayer': '1', 'X-SaturnFN-Replay': '1' };
  const hostAgent = await agentStream(t, root, host.token, capable), guestAgent = await agentStream(t, root, guest.token, capable);
  for (const [account, latencyMs] of [[host, 5], [guest, 150]]) {
    assert.equal((await call('/v1/launcher/network', { method: 'POST', token: account.token,
      body: { latencyMs, jitterMs: 1, cores: 8, memoryMb: 16384 } })).status, 200);
  }
  const ticketRoute = account => `/fortnite/api/game/v2/matchmakingservice/ticket/player/${account.accountId}?bucketId=${BUCKET}&player.platform=Mac`;
  const tickets = await Promise.all([[host, hostLogin], [guest, guestLogin]].map(async ([account, login]) => {
    const response = await call(ticketRoute(account), { token: login.access_token });
    assert.equal(response.status, 200); return response.json;
  }));
  const connect = ticket => {
    const messages = [], socket = new WebSocket(ticket.serviceUrl);
    socket.addEventListener('message', event => messages.push(JSON.parse(event.data)));
    t.after(() => socket.close());
    return { messages, socket };
  };
  const hostGame = connect(tickets[0]), guestGame = connect(tickets[1]);
  const [hostStart, guestStart] = await Promise.all([hostAgent.next('match.start'), guestAgent.next('match.start')]);
  assert.equal(hostStart.multiplayer.role, 'host');
  assert.equal(guestStart.multiplayer.role, 'guest');
  assert.equal(hostStart.multiplayer.maxPlayers, 2);
  assert.equal(guestStart.multiplayer.maxPlayers, 2);
  assert.deepEqual(hostStart.nativeConfig.reservedPlayers, [host.accountId, guest.accountId]);
  assert.deepEqual(guestStart.nativeConfig.reservedPlayers, [host.accountId, guest.accountId]);
  const step = (account, startEvent, state, extra = {}) => call('/v1/launcher/match', {
    method: 'POST', token: account.token, body: { job: startEvent.job, state, ...extra },
  });
  assert.equal((await step(guest, hostStart, 'failed', { error: 'Forged host event' })).json.current, false);
  assert.equal((await step(host, hostStart, 'ready')).json.current, true);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(!hostGame.messages.some(message => message.name === 'Play'));
  assert.ok(!guestGame.messages.some(message => message.name === 'Play'));
  assert.equal((await step(guest, guestStart, 'ready', { address: '203.0.113.99', port: 22001 })).status, 400);
  assert.equal((await step(guest, guestStart, 'ready', { address: '127.0.0.1', port: 22001 })).json.current, true);
  for (let i = 0; i < 100 && !hostGame.messages.some(message => message.name === 'Play'); i++)
    await new Promise(resolve => setTimeout(resolve, 10));
  const hostPlay = hostGame.messages.find(message => message.name === 'Play')?.payload;
  assert.ok(hostPlay);
  const lifecycleRoute = `/fortnite/api/matchmaking/session/${hostPlay.sessionId}`;
  const lifecycle = (suffix, token = hostLogin.access_token, body) => call(`${lifecycleRoute}/${suffix}`, { method: 'POST', token, body });
  const updateSession = (token = hostLogin.access_token, body = {}, method = 'PUT') => call(lifecycleRoute, { method, token, body });
  for (const method of ['PUT', 'POST']) {
    assert.equal((await updateSession(null, {}, method)).status, 401);
    assert.equal((await updateSession(host.token, {}, method)).status, 401, 'session updates require a game token');
    assert.equal((await updateSession(outsiderLogin.access_token, {}, method)).status, 404);
    for (const invalid of [null, [], 'invalid']) assert.equal((await updateSession(hostLogin.access_token, invalid, method)).status, 400);
  }
  const beforeUpdate = (await call(lifecycleRoute, { token: hostLogin.access_token })).json;
  for (const method of ['PUT', 'POST']) {
    const updated = await updateSession(hostLogin.access_token, { serverAddress: '203.0.113.99', serverPort: 1234,
      publicPlayers: [outsider.accountId], started: true, attributes: { PLAYLISTNAME_s: 'Playlist_DefaultSquad' } }, method);
    assert.equal(updated.status, 200);
    for (const key of ['id', 'ownerId', 'openPublicPlayers', 'openPrivatePlayers', 'publicPlayers', 'privatePlayers'])
      assert.deepEqual(updated.json[key], beforeUpdate[key], 'MCP update tasks need canonical JSON in their success response');
  }
  const afterUpdate = (await call(lifecycleRoute, { token: hostLogin.access_token })).json;
  for (const key of ['serverAddress', 'serverPort', 'publicPlayers', 'started', 'attributes'])
    assert.deepEqual(afterUpdate[key], beforeUpdate[key], `MCP updates cannot change ${key}`);
  assert.equal(game.matchmaking.status(host.accountId).state, 'assigned', 'MCP update cannot advance native readiness');
  for (const suffix of ['players', 'start', 'heartbeat', 'stop']) {
    assert.equal((await lifecycle(suffix, null)).status, 401, `${suffix} requires a game login`);
    assert.equal((await lifecycle(suffix, host.token)).status, 401, `${suffix} rejects launcher tokens`);
    assert.equal((await lifecycle(suffix, outsiderLogin.access_token)).status, 404, `${suffix} rejects an unrelated game account`);
    assert.equal((await call(`${lifecycleRoute}/${suffix}`, { token: hostLogin.access_token })).status, 405);
  }
  const initialRegistration = await lifecycle('players', hostLogin.access_token, { publicPlayers: [host.accountId], privatePlayers: [] });
  assert.equal(initialRegistration.status, 200);
  assert.deepEqual(initialRegistration.json, { publicPlayers: [host.accountId], privatePlayers: [] },
    'the native MCP registration task requires player arrays in the success response');
  assert.equal((await lifecycle('players', hostLogin.access_token, { publicPlayers: [guest.accountId] })).status, 403,
    'the host cannot register a guest before the guest is handed off');
  assert.deepEqual((await call(lifecycleRoute, { token: hostLogin.access_token })).json.publicPlayers, [host.accountId]);
  assert.equal((await lifecycle('start')).status, 204);
  assert.equal((await lifecycle('heartbeat')).status, 204);
  assert.equal(game.matchmaking.active.get(host.accountId).nativeSessionState, 'started');
  assert.ok(game.matchmaking.active.get(host.accountId).sessionHeartbeatAt > 0);
  assert.equal(game.matchmaking.active.get(host.accountId).group.running, false,
    'HTTP session start must not release guests or replace the native readiness signal');
  assert.equal(game.matchmaking.status(host.accountId).state, 'assigned');
  const keyRoute = (account, sessionId = hostPlay.sessionId) =>
    `/fortnite/api/game/v2/matchmaking/account/${account.accountId}/session/${sessionId}`;
  assert.ok(!guestGame.messages.some(message => message.name === 'Play'), 'the guest must wait for the host world and UDP listener');
  assert.equal(game.matchmaking.status(guest.accountId).state, 'starting');
  assert.equal((await call(keyRoute(guest), { token: hostLogin.access_token })).status, 403,
    'the host cannot obtain the key of a guest who has not been handed off to the game');
  assert.equal((await call(keyRoute(guest), { token: guestLogin.access_token })).status, 404);
  await step(host, hostStart, 'travelling');
  assert.ok(!guestGame.messages.some(message => message.name === 'Play'));
  await step(host, hostStart, 'running');
  for (let i = 0; i < 100 && !guestGame.messages.some(message => message.name === 'Play'); i++)
    await new Promise(resolve => setTimeout(resolve, 10));
  const guestPlay = guestGame.messages.find(message => message.name === 'Play')?.payload;
  assert.deepEqual(guestPlay, hostPlay);
  for (const method of ['PUT', 'POST']) assert.equal((await updateSession(guestLogin.access_token, {}, method)).status, 403,
    'only the elected host can update session settings');
  for (const suffix of ['players', 'start', 'heartbeat', 'stop'])
    assert.equal((await lifecycle(suffix, guestLogin.access_token, { publicPlayers: [guest.accountId] })).status, 403,
      `${suffix} remains restricted to the elected host`);
  for (const invalid of [{}, { publicPlayers: null }, { publicPlayers: host.accountId }, { publicPlayers: [] },
    { publicPlayers: [42] }, { publicPlayers: ['invalid'] }, { publicPlayers: [host.accountId], privatePlayers: [host.accountId] }])
    assert.equal((await lifecycle('players', hostLogin.access_token, invalid)).status, 400);
  assert.equal((await lifecycle('players', hostLogin.access_token, { publicPlayers: [guest.accountId, outsider.accountId] })).status, 403);
  assert.equal(game.matchmaking.active.get(guest.accountId).registered, undefined,
    'a mixed invalid registration cannot partially mutate the roster');
  const sharedRegistration = await lifecycle('players', hostLogin.access_token, { publicPlayers: [host.accountId, guest.accountId], privatePlayers: [] });
  assert.equal(sharedRegistration.status, 200);
  assert.deepEqual(sharedRegistration.json, { publicPlayers: [host.accountId, guest.accountId], privatePlayers: [] });
  assert.deepEqual(new Set((await call(lifecycleRoute, { token: hostLogin.access_token })).json.publicPlayers), new Set([host.accountId, guest.accountId]));
  const hostKey = await call(keyRoute(host), { token: hostLogin.access_token });
  const guestKey = await call(keyRoute(guest), { token: guestLogin.access_token });
  assert.equal(hostKey.status, 200); assert.equal(guestKey.status, 200);
  assert.deepEqual([guestKey.json.accountId, guestKey.json.sessionId], [guest.accountId, hostPlay.sessionId]);
  const acceptedGuestKey = await call(keyRoute(guest), { token: hostLogin.access_token });
  assert.equal(acceptedGuestKey.status, 200, 'the listen host authenticates the incoming guest using its own game token');
  assert.deepEqual(acceptedGuestKey.json, guestKey.json, 'the host must receive the exact key sent to the guest');
  assert.equal(Buffer.from(hostKey.json.key, 'base64').length, 32);
  assert.equal(Buffer.from(guestKey.json.key, 'base64').length, 32);
  assert.notEqual(guestKey.json.key, hostKey.json.key, 'each participant has its own encryption handshake key');
  assert.equal((await call(keyRoute(guest))).status, 401);
  assert.equal((await call(keyRoute(guest), { token: host.token })).status, 401, 'a launcher session cannot read game keys');
  assert.equal((await call(keyRoute(guest), { token: outsiderLogin.access_token })).status, 403);
  assert.equal((await call(keyRoute(guest, '0'.repeat(32)), { token: hostLogin.access_token })).status, 403);
  assert.equal((await call(keyRoute(host, '0'.repeat(32)), { token: hostLogin.access_token })).status, 404,
    'the own-account route still requires an existing session');
  const route = `/fortnite/api/matchmaking/session/${hostPlay.sessionId}`;
  const hostDetails = await call(route, { token: hostLogin.access_token }), guestDetails = await call(route, { token: guestLogin.access_token });
  assert.deepEqual([hostDetails.status, hostDetails.json.serverAddress, hostDetails.json.serverPort], [200, '127.0.0.1', 7777]);
  assert.deepEqual([guestDetails.status, guestDetails.json.serverAddress, guestDetails.json.serverPort], [200, '127.0.0.1', 22001]);
  assert.equal((await call(route, { token: outsiderLogin.access_token })).status, 404);
  assert.equal((await call(route + '/join', { method: 'POST', token: outsiderLogin.access_token })).status, 404);
  assert.equal((await call(`/fortnite/api/game/v2/matchmaking/account/${host.accountId}/session/${hostPlay.sessionId}`,
    { token: guestLogin.access_token })).status, 403);
  assert.equal((await call(route + '/join', { method: 'POST', token: guestLogin.access_token })).status, 204);
  assert.deepEqual((await call(keyRoute(guest), { token: hostLogin.access_token })).json, guestKey.json,
    'the native encryption lookup follows the HTTP join and must remain valid during guest travel');
  assert.equal(game.matchmaking.status(host.accountId).state, 'running');
  assert.equal(game.matchmaking.status(guest.accountId).state, 'running');
  assert.equal(game.summary(host).matchesPlayed, 1);
  assert.equal(game.summary(guest).matchesPlayed, 1);
  assert.notEqual(game.summary(host).lastMatch.id, game.summary(guest).lastMatch.id, 'each participant has a separate persisted history row');
  assert.equal((await hostAgent.next('match.record')).job, hostStart.job);
  assert.equal((await guestAgent.next('match.record')).job, guestStart.job);
  // Native 13.40 ReportPlayerToxicityUrl, from the guest's elimination screen.
  const row = [host.accountId, 140, -220, 30, 1200, 0, 74, 25, 1, 3, 3];
  const frame = { at: 0, rows: [row] };
  assert.equal((await step(guest, guestStart, 'replay', frame)).json.current, false);
  assert.equal((await step(host, hostStart, 'replay', frame)).json.current, true);
  assert.equal((await step(host, hostStart, 'replay', frame)).json.current, false);
  const feedback = { reason: 'ExploitingOrHacking', details: 'En fin de partie', token: 'private', reporterId: outsider.accountId };
  const report = (target, token = guestLogin.access_token, body = feedback) => call(
    '/fortnite/api/game/v2/toxicity/account/' + guest.accountId + '/report/' + target.accountId, { method: 'POST', token, body });
  assert.equal((await report(host, guest.token)).status, 401);
  assert.equal((await report(host, hostLogin.access_token)).status, 403);
  assert.equal((await report(guest)).status, 403);
  assert.equal((await report(outsider)).status, 403);
  assert.equal((await report(host, guestLogin.access_token, { reason: ' ' })).status, 400);
  assert.equal(store.nextPlayerReport(), null);
  assert.equal((await report(host)).status, 204);
  const saved = store.nextPlayerReport();
  assert.deepEqual(await hostAgent.next('match.video'), { type: 'match.video', job: hostStart.job, reportId: saved.id });
  assert.equal(saved.reason, feedback.reason);
  assert.equal(saved.details, feedback.details);
  assert.equal(saved.reporterId, guest.accountId);
  assert.equal(saved.accusedId, host.accountId);
  assert.equal(saved.token, undefined);
  assert.equal(Buffer.from(saved.replay, 'base64')[20], 74);
  assert.equal(store.activeBan(host.accountId), null);
  assert.equal((await step(host, hostStart, 'replay', { at: 250, rows: [row] })).json.current, true);
  assert.equal((await report(host)).status, 204);
  assert.deepEqual(store.nextPlayerReport(), saved);
  assert.equal((await lifecycle('stop')).status, 204);
  assert.equal(game.matchmaking.active.get(host.accountId).nativeSessionState, 'stopped');
  assert.equal(game.matchmaking.status(host.accountId).state, 'running', 'MCP stop does not replace the native match end report');
  await step(host, hostStart, 'ended');
  assert.equal(game.matchmaking.status(guest.accountId).state, 'idle');
  assert.equal(game.summary(host).lastMatch.result, 'completed');
  assert.equal(game.summary(guest).lastMatch.result, 'completed');
  assert.equal((await call(route, { token: guestLogin.access_token })).status, 404);
  assert.equal((await call(keyRoute(guest), { token: hostLogin.access_token })).status, 403,
    'ending the shared match revokes the host permission to authenticate its former guest');
  assert.equal((await call(keyRoute(guest), { token: guestLogin.access_token })).status, 404);
  assert.equal((await lifecycle('heartbeat')).status, 404, 'ended sessions cannot be kept alive by stale heartbeats');
  for (const method of ['PUT', 'POST']) {
    const finalUpdate = await updateSession(hostLogin.access_token, { publicPlayers: [outsider.accountId], serverAddress: '203.0.113.99' }, method);
    assert.equal(finalUpdate.status, 200, 'acknowledge the old host’s terminal bookkeeping to stop full-update retries');
    assert.equal(finalUpdate.json.id, hostPlay.sessionId);
    assert.equal(finalUpdate.json.ownerId, host.accountId);
    assert.ok(Array.isArray(finalUpdate.json.publicPlayers));
    assert.ok(Array.isArray(finalUpdate.json.privatePlayers));
    assert.equal(typeof finalUpdate.json.openPublicPlayers, 'number');
    assert.equal(typeof finalUpdate.json.openPrivatePlayers, 'number');
    assert.equal(Object.hasOwn(finalUpdate.json, 'serverAddress'), false);
    assert.equal(Object.hasOwn(finalUpdate.json, 'key'), false);
    assert.equal((await updateSession(guestLogin.access_token, {}, method)).status, 404);
    assert.equal((await updateSession(outsiderLogin.access_token, {}, method)).status, 404);
  }
  assert.equal(game.matchmaking.sessions.has(hostPlay.sessionId), false, 'terminal update ACKs cannot recreate a session');
  assert.equal(game.matchmaking.active.has(host.accountId), false);
  assert.equal(game.matchmaking.active.has(guest.accountId), false);
  assert.equal((await call(route, { token: hostLogin.access_token })).status, 404);
  assert.equal((await call(route + '/join', { method: 'POST', token: hostLogin.access_token })).status, 404);
  assert.equal((await lifecycle('heartbeat')).status, 404);
  assert.equal((await lifecycle('players', hostLogin.access_token, { publicPlayers: [guest.accountId] })).status, 404);
});

test('game encryption keys stay limited to the current host and its current handed-off participants', async t => {
  const relay = {
    create: (_matchId, hostId, ids) => new Map(ids.map((id, peerId) => [id, { token: `isolated-${peerId}`, peerId, role: id === hostId ? 'host' : 'guest' }])),
    ready: () => true, remove() {}, removePeer() {}, close() {}, upgrade: () => false,
  };
  const { call, register, gameLogin, root, game, store } = await start(t, { matchOptions: { queueWaitMs: 100, relay } });
  const accounts = await Promise.all(['KeyHost', 'KeyGuestA', 'KeyGuestB', 'OtherMatch'].map(register));
  const [host, guest, otherGuest, outsider] = accounts;
  const logins = await Promise.all(accounts.map(gameLogin));
  const capable = { 'X-SaturnFN-Match-Config': '1', 'X-SaturnFN-Multiplayer': '1' };
  const agents = await Promise.all(accounts.map((account, index) => agentStream(t, root, account.token, index < 3 ? capable : {})));
  for (const [index, account] of accounts.slice(0, 3).entries()) {
    await call('/v1/launcher/network', { method: 'POST', token: account.token,
      body: { latencyMs: 5 + index * 100, jitterMs: 1, cores: 8, memoryMb: 16384 } });
  }
  const games = await Promise.all(accounts.map(async (account, index) => {
    const ticket = await call(`/fortnite/api/game/v2/matchmakingservice/ticket/player/${account.accountId}?bucketId=${BUCKET}&player.platform=Mac`,
      { token: logins[index].access_token });
    assert.equal(ticket.status, 200);
    const messages = [], socket = new WebSocket(ticket.json.serviceUrl);
    socket.addEventListener('message', event => messages.push(JSON.parse(event.data)));
    t.after(() => socket.close());
    return { messages, socket };
  }));
  const starts = await Promise.all(agents.map(agent => agent.next('match.start')));
  assert.equal(starts[0].multiplayer.role, 'host');
  assert.equal(starts[3].multiplayer, undefined, 'the legacy launcher starts an independent match');
  const step = (index, state, extra = {}) => call('/v1/launcher/match', { method: 'POST', token: accounts[index].token,
    body: { job: starts[index].job, state, ...extra } });
  await step(0, 'ready');
  await step(1, 'ready', { address: '127.0.0.1', port: 22001 });
  await step(2, 'ready', { address: '127.0.0.1', port: 22002 });
  await step(3, 'ready');
  await step(0, 'travelling'); await step(0, 'running');
  for (let i = 0; i < 100 && games.some(entry => !entry.messages.some(message => message.name === 'Play')); i++)
    await new Promise(resolve => setTimeout(resolve, 10));
  const sessionIds = games.map(entry => entry.messages.find(message => message.name === 'Play')?.payload.sessionId);
  assert.ok(sessionIds.every(Boolean));
  assert.equal(sessionIds[0], sessionIds[1]); assert.equal(sessionIds[0], sessionIds[2]);
  assert.notEqual(sessionIds[0], sessionIds[3]);
  const keyRoute = (account, sessionId = sessionIds[0]) =>
    `/fortnite/api/game/v2/matchmaking/account/${account.accountId}/session/${sessionId}`;
  const guestKey = await call(keyRoute(guest), { token: logins[1].access_token });
  const independentKey = await call(keyRoute(outsider, sessionIds[3]), { token: logins[3].access_token });
  assert.equal(guestKey.status, 200); assert.equal(independentKey.status, 200);
  assert.notEqual(guestKey.json.key, independentKey.json.key, 'unrelated matches must not reuse encryption keys');
  assert.equal((await call(keyRoute(otherGuest), { token: logins[1].access_token })).status, 403,
    'a guest cannot read another guest key even in the same match');
  assert.equal((await call(keyRoute(outsider, sessionIds[3]), { token: logins[0].access_token })).status, 403,
    'hosting a match grants no permission to inspect another active match');
  assert.equal((await call(keyRoute(guest), { token: logins[3].access_token })).status, 403);
  assert.equal((await call(`/fortnite/api/matchmaking/session/${sessionIds[0]}/join`,
    { method: 'POST', token: logins[1].access_token })).status, 204);
  assert.deepEqual((await call(keyRoute(guest), { token: logins[0].access_token })).json, guestKey.json);
  assert.equal((await call(`/fortnite/api/matchmaking/session/${sessionIds[0]}`,
    { method: 'DELETE', token: logins[1].access_token })).status, 204);
  assert.equal(game.matchmaking.status(host.accountId).state, 'running');
  assert.equal((await call(keyRoute(guest), { token: logins[0].access_token })).status, 403,
    'a departed guest loses host lookup permission while the match keeps running');
  assert.equal((await call(keyRoute(guest), { token: logins[1].access_token })).status, 404);
  assert.equal((await call(keyRoute(otherGuest), { token: logins[0].access_token })).status, 200,
    'the remaining guest can still complete its native handshake');
  const registerPlayers = publicPlayers => call(`/fortnite/api/matchmaking/session/${sessionIds[0]}/players`,
    { method: 'POST', token: logins[0].access_token, body: { publicPlayers } });
  assert.equal((await registerPlayers([guest.accountId])).status, 403,
    'the host cannot restore a departed guest through native player registration');
  assert.equal((await registerPlayers([host.accountId, otherGuest.accountId])).status, 200,
    'remaining reservations still register while the shared host survives');
  store.revokeSession(logins[0].access_token);
  assert.equal((await call(keyRoute(otherGuest), { token: logins[0].access_token })).status, 401,
    'a revoked host game token cannot read any participant key');
  assert.equal((await registerPlayers([otherGuest.accountId])).status, 401,
    'revoking the host game token also revokes session mutations');
});

test('a legacy manual guest still joins its configured Mac instead of its own loopback host', async t => {
  const { call, register, gameLogin, root, game } = await start(t, { matchOptions: { queueWaitMs: 20 } });
  const account = await register('ManualGuest'), token = (await gameLogin(account)).access_token;
  const agent = await agentStream(t, root, account.token);
  const ticket = (await call(`/fortnite/api/game/v2/matchmakingservice/ticket/player/${account.accountId}?bucketId=${BUCKET}&player.platform=Mac`, { token })).json;
  const messages = [], socket = new WebSocket(ticket.serviceUrl);
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)));
  t.after(() => socket.close());
  const startEvent = await agent.next('match.start');
  assert.equal(startEvent.multiplayer, undefined);
  assert.equal((await call('/v1/launcher/match', { method: 'POST', token: account.token,
    body: { job: startEvent.job, state: 'ready', address: '192.168.1.20' } })).json.current, true);
  for (let i = 0; i < 100 && !messages.some(message => message.name === 'Play'); i++) await new Promise(resolve => setTimeout(resolve, 10));
  const play = messages.find(message => message.name === 'Play')?.payload;
  assert.ok(play);
  const route = `/fortnite/api/matchmaking/session/${play.sessionId}`;
  assert.equal((await call(route, { token })).json.serverAddress, '192.168.1.20');
  assert.equal((await call(route + '/join', { method: 'POST', token })).status, 204);
  assert.equal(game.matchmaking.status(account.accountId).state, 'idle');
});

test('authenticated arena HTTP/SSE/WebSocket flow waits for two accounts and persists no launcher-supplied Hype', async t => {
  const relay = {
    create: (_matchId, hostId, ids) => new Map(ids.map((id, peerId) => [id, { token: `arena-relay-${peerId}`, peerId, role: id === hostId ? 'host' : 'guest' }])),
    ready: () => true, remove() {}, removePeer() {}, close() {}, upgrade: () => false,
  };
  const { call, register, gameLogin, root, game, store } = await start(t, { matchOptions: { queueWaitMs: 30, relay } });
  const accounts = await Promise.all(['ArenaFirst', 'ArenaSecond'].map(register));
  const logins = await Promise.all(accounts.map(gameLogin));
  const headers = { 'X-SaturnFN-Match-Config': '1', 'X-SaturnFN-Multiplayer': '1', 'X-SaturnFN-Arena': '1' };
  const streams = await Promise.all(accounts.map(account => agentStream(t, root, account.token, headers)));
  const route = (accountId, build = '3707073513') => `/fortnite/api/game/v2/matchmakingservice/ticket/player/${accountId}?bucketId=${build}:0:EU:Playlist_ShowdownAlt_Solo&player.platform=Mac`;
  const clientHeaders = { 'User-Agent': 'Fortnite/++Fortnite+Release-13.40-CL-14190742 Mac/14.0.0' };
  assert.equal((await call(route(accounts[0].accountId))).status, 401);
  assert.equal((await call(route(accounts[1].accountId), { token: logins[0].access_token })).status, 403);
  assert.equal((await call(route(accounts[0].accountId), { token: logins[0].access_token,
    headers: { 'User-Agent': 'Fortnite/++Fortnite+Release-13.30-CL-14113327 Mac/14.0.0' } })).status, 400);
  const sockets = [], messages = accounts.map(() => []);
  for (const index of [0, 1]) {
    const ticket = await call(route(accounts[index].accountId), { token: logins[index].access_token, headers: clientHeaders });
    assert.equal(ticket.status, 200);
    const socket = new WebSocket(ticket.json.serviceUrl); sockets.push(socket);
    socket.addEventListener('message', event => messages[index].push(JSON.parse(event.data)));
    t.after(() => socket.close());
    if (index === 0) {
      await new Promise(resolve => setTimeout(resolve, 70));
      assert.equal(game.matchmaking.status(accounts[0].accountId).state, 'queued');
      assert.equal(streams[0].events.some(event => event.type === 'match.start'), false);
      assert.equal(messages[0].at(-1).payload.estimatedWaitSec, -1);
    }
  }
  const starts = await Promise.all(streams.map(stream => stream.next('match.start')));
  const hostIndex = starts.findIndex(event => event.multiplayer.role === 'host'), guestIndex = 1 - hostIndex;
  const host = accounts[hostIndex], guest = accounts[guestIndex];
  const step = (index, state, extra = {}) => call('/v1/launcher/match', { method: 'POST', token: accounts[index].token,
    body: { job: starts[index].job, state, ...extra } });
  assert.deepEqual(starts[hostIndex].nativeConfig.arena, { season: 13, minHumans: 2, bots: 0 });
  assert.deepEqual(starts[hostIndex].nativeConfig.botCosmetics, []);
  await step(hostIndex, 'ready'); await step(guestIndex, 'ready', { address: '127.0.0.1', port: 22102 });
  await step(hostIndex, 'travelling');
  assert.equal((await step(hostIndex, 'running')).json.current, false);
  await step(hostIndex, 'listening');
  for (let attempt = 0; attempt < 100 && !messages[guestIndex].some(message => message.name === 'Play'); attempt++)
    await new Promise(resolve => setTimeout(resolve, 10));
  const play = messages[hostIndex].find(message => message.name === 'Play').payload;
  assert.equal(game.matchmaking.sessionDetails(play.sessionId, host).buildUniqueId, '3707073513');
  assert.deepEqual(messages[guestIndex].find(message => message.name === 'Play').payload, play);
  const join = `/fortnite/api/matchmaking/session/${play.sessionId}/join`;
  assert.equal((await call(join, { method: 'POST', token: logins[hostIndex].access_token })).status, 204);
  assert.equal((await step(hostIndex, 'running')).json.current, true);
  assert.equal(game.matchmaking.status(host.accountId).state, 'travelling');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM arena_matches').get().count, 0);
  assert.equal((await call(join, { method: 'POST', token: logins[guestIndex].access_token })).status, 204);
  assert.equal(game.matchmaking.status(host.accountId).state, 'running');
  const persisted = store.db.prepare('SELECT roster FROM arena_matches WHERE match_id = ?').get(play.matchId);
  assert.deepEqual(JSON.parse(persisted.roster).map(player => player.accountId), accounts.map(account => account.accountId).sort());
  assert.equal((await step(hostIndex, 'rewards', { kills: 999, victory: true })).json.current, false);
  assert.equal((await call('/internal/arena/results', { method: 'POST', token: host.token,
    body: { matchId: play.matchId, results: [] } })).status, 404);
  for (const account of [host, guest]) assert.equal((await call('/v1/me/arena', { token: account.token })).json.hype, 0);
  await step(hostIndex, 'ended');
  assert.equal(game.matchmaking.status(guest.accountId).state, 'idle');
});

test('creator codes validate display names and credit only successful purchases, reversing the original creator on refund', async t => {
  const { call, register, gameLogin, store, game } = await start(t);
  const buyer = await register('CodeBuyer'), creator = await register('Example'), other = await register('Other');
  const token = (await gameLogin(buyer)).access_token;
  const command = (cmd, body) => call(`/fortnite/api/game/v2/profile/${buyer.accountId}/client/${cmd}?profileId=common_core`,
    { method: 'POST', token, body });
  const set = affiliateName => command('SetAffiliateName', { affiliateName });
  const balance = account => game.profiles.get(account).wallet().quantity;
  assert.equal((await call('/affiliate/api/public/affiliates/slug/Unknown')).status, 404);
  assert.equal((await call('/affiliate/api/public/affiliates/slug/eXample')).json.slug, 'Example');
  assert.equal((await set('codebuyer')).status, 400);
  assert.equal((await set('Unknown')).status, 400);
  assert.equal((await set('EXAMPLE')).status, 200);
  game.profiles.forget(buyer.accountId);
  assert.equal(game.profiles.get(buyer).data.common_core.stats.attributes.mtx_affiliate, 'Example');
  const offer = game.profiles.get(buyer).shop().offers.find(o => !o.owned && o.offerId.startsWith('AthenaCharacter:') && o.price > 0 && o.price <= 3000);
  const buy = () => call('/v1/shop/purchase', { method:'POST', token:buyer.token, body:{ offerId:offer.offerId, expectedPrice:offer.price } });
  const startBalance = balance(creator);
  const save = store.saveGameProfile.bind(store);
  store.saveGameProfile = (id,...args) => { if (id === buyer.accountId) throw new Error('write failure'); return save(id,...args); };
  try { assert.notEqual((await buy()).status, 200); } finally { store.saveGameProfile = save; }
  assert.equal(balance(creator), startBalance);
  assert.equal(balance(buyer), 3000);
  assert.equal((await buy()).status, 200);
  assert.equal((await buy()).status, 409);
  assert.equal(balance(creator), startBalance + Math.floor(offer.price / 5));
  assert.equal(balance(buyer), 3000 - offer.price);
  const { purchaseId } = store.gameProfile(buyer.accountId).common_core.stats.attributes.mtx_purchase_history.purchases[0];
  assert.equal((await set('Other')).status, 200);
  assert.equal((await command('RefundMtxPurchase', { purchaseId })).status, 200);
  assert.equal((await command('RefundMtxPurchase', { purchaseId })).status, 400);
  assert.equal(balance(creator), startBalance);
  assert.equal(balance(other), 3000);
  assert.equal((await set('')).status, 200);
  assert.equal((await buy()).status, 200);
  assert.equal(balance(other), 3000);
});

test('native shop publishes the purchase, refund ticket and wallet at the client revision', async t => {
  const { call, register, gameLogin, game } = await start(t);
  const account = await register('RefundScreen');
  const token = (await gameLogin(account)).access_token;
  const route = `/fortnite/api/game/v2/profile/${account.accountId}/client/`;
  const request = (name, rvn, body = {}) => call(`${route}${name}?profileId=common_core&rvn=${rvn}`, { method: 'POST', token, body });
  const core = (await request('QueryProfile', -1)).json.profileChanges[0].profile;
  const offer = game.profiles.get(account).shop().offers.find(o => !o.owned && o.offerId.startsWith('AthenaCharacter:') && o.price > 0 && o.price <= 3000);
  const purchase = await request('PurchaseCatalogEntry', core.rvn, {
    offerId: offer.offerId, purchaseQuantity: 1, currency: 'MtxCurrency', expectedTotalPrice: offer.price
  });
  const history = response => response.json.profileChanges.find(change => change.name === 'mtx_purchase_history').value;
  const [receipt] = history(purchase).purchases;
  assert.equal(receipt.gameContext, 'Athena');
  assert.equal(receipt.refundable, true);
  assert.equal(receipt.bHasBeenRefunded, false);
  const refund = await request('RefundMtxPurchase', purchase.json.profileRevision, { purchaseId: receipt.purchaseId, quickReturn: false });
  assert.equal(refund.status, 200);
  assert.equal(history(refund).refundCredits, 2);
  assert.equal(history(refund).purchases[0].bHasBeenRefunded, true);
  assert.equal(refund.json.profileChanges.find(change => change.changeType === 'itemQuantityChanged').quantity, core.items.Currency.quantity);
  game.profiles.forget(account.accountId);
  assert.equal((await request('RefundMtxPurchase', -1, { purchaseId: receipt.purchaseId })).status, 400);
  assert.equal((await request('QueryProfile', -1)).json.profileChanges[0].profile.stats.attributes.mtx_purchase_history.refundCredits, 2);
});

test('a paid shop accessory stays owned and never consumes a refund ticket', async t => {
  const { register, game, store } = await start(t);
  const account = await register('Accessory');
  const profile = game.profiles.get(account);
  const offer = profile.shop().offers.find(o => !o.owned && !o.offerId.startsWith('AthenaCharacter:') && o.price > 0);
  const response = profile.clientCommand('common_core', 'PurchaseCatalogEntry', {
    offerId: offer.offerId, expectedTotalPrice: offer.price, purchaseQuantity: 1, currency: 'MtxCurrency'
  });
  assert.deepEqual(response.profileChanges[0].profile.stats.attributes.mtx_purchase_history.purchases, []);
  const before = store.gameProfile(account.accountId);
  const [receipt] = before.common_core.stats.attributes.mtx_purchase_history.purchases;
  assert.throws(() => profile.command('common_core', 'RefundMtxPurchase', { purchaseId: receipt.purchaseId }), /pas remboursables/);
  assert.deepEqual(store.gameProfile(account.accountId), before);
  assert.ok(store.locker(account.accountId).items.includes(offer.offerId));
});

test('SaturnFN Skeleton: the port’s white style (Material Mat2) is free for every owner, persists and reaches the match', async t => {
  const skeleton = 'AthenaCharacter:CID_SaturnFN_Skeleton', material = { channel: 'Material', active: 'Mat1', owned: ['Mat1', 'Mat2'] };
  // As Tools/Cosmetics/Port will declare it in cosmetic-ports.json: Mat1 the original (default), Mat2 white.
  const port = { templateId: skeleton, path: '/Game/Athena/Items/Cosmetics/Characters/CID_SaturnFN_Skeleton.CID_SaturnFN_Skeleton',
    name: { en: 'Skeleton', fr: 'Skeleton' }, description: { en: 'Even death let him go.', fr: 'Même la mort l’a lâché.' }, rarity: 'Epic',
    variants: [material] };
  const { call, register, gameLogin, store, game } = await start(t, { ports: [port] });
  assert.deepEqual(game.profiles.game.metadata[skeleton].variants, [material]);
  const owners = [await register('Player'), await register('Other')];
  store.grantItems('Player', [skeleton]); store.grantItems('Other', [skeleton]);
  const session = async account => {
    const token = (await gameLogin(account)).access_token;
    return (command, body = {}) => call(`/fortnite/api/game/v2/profile/${account.accountId}/client/${command}?profileId=athena&rvn=-1`,
      { method: 'POST', token, body });
  };
  const [player, other] = await Promise.all(owners.map(session));
  const query = async profile => (await profile('QueryProfile')).json.profileChanges[0].profile;
  for (const profile of [player, other]) assert.deepEqual((await query(profile)).items[skeleton].attributes.variants, [material], 'original by default');
  // An owner whose profile was saved before the port declared styles gets the channel, the original style and both owned.
  const saved = store.gameProfile(owners[1].accountId);
  saved.athena.items[skeleton].attributes.variants = [];
  store.saveGameProfile(owners[1].accountId, saved);
  game.profiles.forget(owners[1].accountId);
  assert.deepEqual((await query(other)).items[skeleton].attributes.variants, [material]);

  const wallet = JSON.stringify(store.gameProfile(owners[0].accountId).common_core.items);
  const slot = (active, profile = player) => profile('SetCosmeticLockerSlot', { category: 'Character', itemToSlot: skeleton, slotIndex: 0,
    lockerItem: 'sandbox_loadout', variantUpdates: [{ channel: 'Material', active, owned: [] }] });
  const refused = await slot('Mat3');
  assert.equal(refused.status, 400);
  assert.match(refused.json.errorMessage, /Variante absente/);
  const white = await slot('Mat2');
  assert.equal(white.status, 200);
  const athena = white.json.profileChanges[0].profile;
  assert.equal(athena.stats.attributes.favorite_character, skeleton);
  assert.deepEqual(athena.items.sandbox_loadout.attributes.locker_slots_data.slots.Character.activeVariants, [{ channel: 'Material', active: 'Mat2' }]);
  assert.equal(JSON.stringify(store.gameProfile(owners[0].accountId).common_core.items), wallet, 'no purchase nor wallet change');
  // Kept in the base: a restarted service reads it back, and the other owner keeps their own choice.
  game.profiles.forget(owners[0].accountId);
  const again = await query(player);
  assert.equal(again.items[skeleton].attributes.variants[0].active, 'Mat2');
  assert.deepEqual(again.items.sandbox_loadout.attributes.locker_slots_data.slots.Character.activeVariants, [{ channel: 'Material', active: 'Mat2' }]);
  assert.equal(store.gameProfile(owners[0].accountId).athena.items[skeleton].attributes.variants[0].active, 'Mat2');
  assert.equal((await query(other)).items[skeleton].attributes.variants[0].active, 'Mat1');
  assert.deepEqual(buildMatchConfig('solo', store.gameProfile(owners[0].accountId).athena, game.profiles.game.metadata).cosmetics[0],
    { slot: 'character', id: 'CID_SaturnFN_Skeleton', path: port.path, variants: [{ channel: 'Material', active: 'Mat2' }] });
  // Back to the original.
  assert.equal((await slot('Mat1')).status, 200);
  game.profiles.forget(owners[0].accountId);
  assert.equal((await query(player)).items[skeleton].attributes.variants[0].active, 'Mat1');
});
