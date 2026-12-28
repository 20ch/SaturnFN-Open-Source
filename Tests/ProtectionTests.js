'use strict';
// Non-regression for the server-side protections of the classic Arena (server-only results) and the shop (player purchases).
// Isolated: temporary SQLite files, invented accounts and a key generated per test; nothing reaches a real service.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { AccountStore } = require('../Server/Multiplayer/store');
const { createServer, createGameService, readConfig } = require('../Server/Multiplayer/server');
const { createSocial } = require('../Server/Multiplayer/social');
const { loadGameData, GameProfiles } = require('../Server/Multiplayer/game-profiles');
const { BASE_ITEMS } = require('../Tools/Lobby/profiles');

const ROOT = path.join(__dirname, '..');
const EXTRA = ['AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', 'AthenaPickaxe:Pickaxe_ID_138_Gnome',
  'AthenaBackpack:BID_004_BlackKnight', 'AthenaDance:EID_Floss'];

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}

async function request(root, route, { method = 'GET', token, body, headers = {} } = {}) {
  const response = await fetch(root + route, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, json, text };
}

// ---- classic Arena

function arena(t) {
  const dir = tempDir(t, 'saturn-protect-arena-');
  const store = new AccountStore(path.join(dir, 'test.db'));
  t.after(() => store.close());
  const register = username => store.register({ username, invite: store.createInvite(), passwordHash: 'test' });
  const a = register('ArenaAlpha'), b = register('ArenaBravo'), outsider = register('ArenaCharlie');
  const matchId = 'ef'.repeat(16), ids = [a.accountId, b.accountId];
  const report = { matchId, results: [{ accountId: a.accountId, placement: 1, eliminations: 1 },
    { accountId: b.accountId, placement: 2, eliminations: 0 }] };
  store.startArenaMatch(matchId, ids);
  const hype = () => [store.arenaStanding(a.accountId).hype, store.arenaStanding(b.accountId).hype];
  const matches = () => store.arenaStanding(a.accountId).matches;
  return { store, a, b, outsider, matchId, report, hype, matches };
}

/** Every bearer a player can hold: launcher sessions (classic and renewable) and game tokens (lobby, OAuth access and refresh). */
function playerTokens(store, accountId) {
  const tokens = [store.createSession(accountId).token, store.createSession(accountId, '', { renewable: true }).token,
    store.createSession(accountId, '', { scope: 'game' }).token];
  try {
    const access = store.createSession(accountId, '', { scope: 'game', oauth: 'access' }).token;
    tokens.push(access, store.createSession(accountId, '', { scope: 'game', oauth: 'refresh', pairedAccess: access }).token);
  } catch { /* stores without OAuth pairs only issue the tokens above */ }
  return tokens;
}

test('protection: without a configured key the arena result route does not exist, whatever the bearer', async t => {
  const { store, a, report, hype, matches } = arena(t);
  assert.equal(readConfig({}).arenaResultKey, null, 'no arbiter is enabled by default');
  const root = await listen(t, createServer({ store, arenaResultKey: null, log: () => {} }));
  for (const token of [undefined, ...playerTokens(store, a.accountId), crypto.randomBytes(32).toString('hex'), '0'.repeat(64)]) {
    const result = await request(root, '/internal/arena/results', { method: 'POST', token, body: report });
    assert.equal(result.status, 404);
  }
  assert.deepEqual(hype(), [0, 0]);
  assert.equal(matches(), 0);
  for (const weak of ['', 'weak', 'AB'.repeat(32), 'ab'.repeat(31), 'ab'.repeat(33)])
    assert.throws(() => createServer({ store, arenaResultKey: weak, log: () => {} }), /invalide/);
});

test('protection: player tokens, a forged key and forwarded requests never rank a match', async t => {
  const { store, a, b, report, hype, matches } = arena(t);
  const key = crypto.randomBytes(32).toString('hex');
  const root = await listen(t, createServer({ store, arenaResultKey: key, log: () => {} }));
  const submit = (token, headers) => request(root, '/internal/arena/results', { method: 'POST', token, body: report, headers });
  const forged = (key[0] === 'a' ? 'b' : 'a') + key.slice(1);
  for (const token of [...playerTokens(store, a.accountId), ...playerTokens(store, b.accountId), forged, key.toUpperCase().replace(/./, 'G')]) {
    const result = await submit(token);
    assert.equal(result.status, 404);
    assert.ok(!result.text.includes(key));
  }
  for (const headers of [{ 'X-Forwarded-For': '127.0.0.1' }, { 'X-Forwarded-For': '203.0.113.9' }, { Forwarded: 'for=127.0.0.1' }])
    assert.equal((await submit(key, headers)).status, 404);
  // A player cannot reach the authority through the launcher or game services either.
  for (const route of ['/v1/arena/results', '/v1/me/arena/results', '/internal/arena/result'])
    assert.ok([404, 405].includes((await request(root, route, { method: 'POST', token: playerTokens(store, a.accountId)[0], body: report })).status));
  assert.deepEqual(hype(), [0, 0]);
  assert.equal(matches(), 0);
});

test('protection: incoherent, foreign and conflicting results change no points; a replay is idempotent', async t => {
  const { store, a, outsider, matchId, report, hype, matches } = arena(t);
  const key = crypto.randomBytes(32).toString('hex');
  const root = await listen(t, createServer({ store, arenaResultKey: key, log: () => {} }));
  const submit = body => request(root, '/internal/arena/results', { method: 'POST', token: key, body });
  const variants = [
    r => { r.hype = 9999; }, r => { r.results[0].points = 9999; }, r => { r.results[0].earned = 500; },
    r => { r.results[0].eliminations = 50; }, r => { r.results[0].eliminations = -1; }, r => { r.results[0].eliminations = 1.5; },
    r => { r.results[1].placement = 1; }, r => { r.results[1].placement = 0; }, r => { r.results[1].accountId = r.results[0].accountId; },
    r => { r.results.pop(); }, r => { r.results[1].accountId = outsider.accountId; }, r => { r.matchId = 'cd'.repeat(16); },
    r => { r.matchId = 'not-a-match'; }, r => { r.results = 'all'; }, r => { r.results.push({ accountId: outsider.accountId, placement: 3, eliminations: 0 }); },
  ];
  for (const mutate of variants) {
    const body = structuredClone(report); mutate(body);
    const result = await submit(body);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.ok(!result.text.includes(key));
  }
  const empty = (await request(root, '/internal/arena/results', { method: 'POST', token: key, body: undefined })).status;
  assert.ok(empty >= 400 && empty < 500, String(empty));
  assert.deepEqual(hype(), [0, 0]);
  assert.equal(matches(), 0);
  // The genuine result still applies once after every rejection.
  const first = await submit(report);
  assert.deepEqual([first.status, first.json], [200, { applied: true, matchId }]);
  assert.deepEqual(hype(), [80, 0]);
  const replay = await submit({ ...report, results: [...report.results].reverse() });
  assert.deepEqual([replay.status, replay.json.applied], [200, false]);
  const concurrent = await Promise.all(Array.from({ length: 6 }, () => submit(report)));
  assert.ok(concurrent.every(result => result.status === 200 && result.json.applied === false));
  for (const mutate of [r => { r.results[0].eliminations = 0; }, r => { r.results[0].placement = 2; r.results[1].placement = 1; }]) {
    const conflict = structuredClone(report); mutate(conflict);
    assert.equal((await submit(conflict)).status, 400);
  }
  assert.deepEqual(hype(), [80, 0]);
  assert.equal(matches(), 1);
  assert.equal(store.arenaHistory(a.accountId).length, 1);
});

test('protection: the arena key stays server-side; no launcher, lobby or match code carries it', () => {
  const roots = ['Launcher/src', 'launcherbeta/src', 'Tools/Lobby', 'Tools/Match'].map(dir => path.join(ROOT, dir)).filter(dir => fs.existsSync(dir));
  assert.ok(roots.length >= 2);
  const offenders = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', 'out', 'build', '.git'].includes(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.(js|mjs|cjs|ts|tsx|json|cpp|h|mm|m|c|sh|ini)$/.test(entry.name) && fs.statSync(file).size < 4e6) {
        const text = fs.readFileSync(file, 'utf8');
        if (text.includes('SATURNFN_ARENA_RESULT_KEY') || text.includes('/internal/arena')) offenders.push(path.relative(ROOT, file));
      }
    }
  };
  roots.forEach(walk);
  assert.deepEqual(offenders, []);
  // On the VPS the key lives in a root-only file read by systemd, never in a release.
  const security = fs.readFileSync(path.join(ROOT, 'Server/Multiplayer/deploy/configure-security.sh'), 'utf8');
  assert.match(security, /install -o root -g root -m 600 "\$STAGE\/arena\.env" \/etc\/saturnfn\/arena\.env/);
  assert.match(security, /EnvironmentFile=-\/etc\/saturnfn\/arena\.env/);
});

// ---- shop

function gameData(dir) {
  const data = path.join(dir, 'game');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'cosmetics.json'), JSON.stringify([...BASE_ITEMS, ...EXTRA].sort()));
  fs.writeFileSync(path.join(data, 'cosmetic-metadata.json'), JSON.stringify(Object.fromEntries([...BASE_ITEMS, ...EXTRA].map(template => {
    const id = template.split(':')[1];
    return [template, { path: `/Game/Cosmetics/${id}.${id}` }];
  }))));
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify({ dynamic: { '0123456789ABCDEF0123456789ABCDEF': '0x' + '11'.repeat(32) } }));
  return data;
}

async function shop(t) {
  const dir = tempDir(t, 'saturn-protect-shop-'), file = path.join(dir, 'saturnfn.db'), data = gameData(dir);
  const store = new AccountStore(file), social = createSocial({ store });
  const game = createGameService({ store, social, game: loadGameData({ lobby: path.join(ROOT, 'Tools/Lobby'), data }),
    network: { xmpp: { host: 'saturnfn.test', port: 5222, domain: 'saturnfn.test', tls: true }, qos: { address: '203.0.113.7', port: 3552 } },
    log: () => {}, matchOptions: { queueWaitMs: 0 } });
  const root = await listen(t, createServer({ store, social, game, log: () => {} }));
  t.after(async () => {
    for (let i = 0; i < 400 && social.launcherAccountIds().length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    game.close?.(); store.close();
  });
  const register = async username => (await request(root, '/v1/auth/register', { method: 'POST',
    body: { username, password: 'secret123', invite: store.createInvite() } })).json;
  const account = await register('ShopTester');
  const call = (route, options = {}) => request(root, route, { token: account.token, ...options });
  const buy = body => call('/v1/shop/purchase', { method: 'POST', body });
  const purchases = () => game.profiles.get(account).data.common_core.stats.attributes.mtx_purchase_history.purchases.length;
  // Read back from SQLite, not from the cached object.
  const state = () => { game.profiles.forget(account.accountId);
    return { vbucks: game.profiles.get(account).wallet().quantity, items: [...store.locker(account.accountId).items].sort(), purchases: purchases() }; };
  return { dir, file, data, store, game, root, account, call, buy, state };
}

test('protection: the server recomputes the price; a client price, quantity or currency never changes the debit', async t => {
  const { call, buy, state, game, account } = await shop(t);
  const snapshot = (await call('/v1/shop')).json, offer = snapshot.offers.find(entry => !entry.owned && entry.price > 0);
  const before = state();
  for (const expectedPrice of [0, offer.price - 1, offer.price + 1, 1]) {
    const result = await buy({ offerId: offer.offerId, expectedPrice });
    assert.deepEqual([result.status, result.json.error], [409, 'price_changed']);
  }
  for (const body of [{ offerId: offer.offerId, expectedPrice: offer.price, price: 0 }, { offerId: offer.offerId, expectedPrice: offer.price, purchaseQuantity: 2 },
    { offerId: offer.offerId, expectedPrice: offer.price, currency: 'GameItem' }, { offerId: offer.offerId, expectedPrice: offer.price, vbucks: 99999 }])
  { const result = await buy(body); assert.deepEqual([result.status, result.json.error], [400, 'invalid_shop_purchase']); }
  const profiles = game.profiles.get(account);
  for (const body of [{ offerId: offer.offerId, expectedTotalPrice: 0, purchaseQuantity: 1 },
    { offerId: offer.offerId, expectedTotalPrice: offer.price, purchaseQuantity: 1, currency: 'RealMoney' }])
    assert.throws(() => profiles.command('common_core', 'PurchaseCatalogEntry', body));
  assert.deepEqual(state(), before);
  const bought = await buy({ offerId: offer.offerId, expectedPrice: offer.price });
  assert.equal(bought.status, 200);
  assert.equal(bought.json.vbucks, snapshot.vbucks - offer.price);
});

test('protection: simultaneous confirmations debit once and never overspend across offers', async t => {
  const { call, buy, state, game, account } = await shop(t);
  const offers = (await call('/v1/shop')).json.offers.filter(entry => !entry.owned && entry.price > 0);
  assert.ok(offers.length >= 2);
  const [first, second] = offers, budget = Math.max(first.price, second.price);
  const profiles = game.profiles.get(account); profiles.wallet().quantity = budget; profiles.save();
  const bodies = Array.from({ length: 12 }, (_, index) => index % 2 ? first : second).map(offer => ({ offerId: offer.offerId, expectedPrice: offer.price }));
  const results = await Promise.all(bodies.map(buy));
  const ok = results.filter(result => result.status === 200);
  assert.equal(ok.length, 1);
  assert.ok(results.filter(result => result.status !== 200).every(result => result.status === 409 &&
    ['already_owned', 'insufficient_vbucks'].includes(result.json.error)));
  const winner = ok[0].json.offers.find(entry => entry.offerId === first.offerId).owned ? first : second;
  const after = state();
  assert.equal(after.vbucks, budget - winner.price);
  assert.equal(after.purchases, 1);
  assert.deepEqual(after.items, [...winner.items.map(item => item.templateId)].sort());
  assert.ok(after.vbucks >= 0);
});

test('protection: a failed write rolls back debit and grant together; the retry is charged exactly once', async t => {
  const { call, buy, state, store, game, account } = await shop(t);
  const snapshot = (await call('/v1/shop')).json, offer = snapshot.offers.find(entry => !entry.owned && entry.price > 0);
  const before = state();
  for (const [table, when] of [['granted_items', 'INSERT'], ['game_profiles', 'UPDATE'], ['accounts', 'UPDATE']]) {
    store.db.exec(`CREATE TRIGGER protect_fail BEFORE ${when} ON ${table} BEGIN SELECT RAISE(ABORT, 'simulated outage'); END;`);
    const failed = await buy({ offerId: offer.offerId, expectedPrice: offer.price });
    store.db.exec('DROP TRIGGER protect_fail');
    assert.notEqual(failed.status, 200, table);
    assert.deepEqual(state(), before, table);
    assert.equal(game.profiles.get(account).wallet().quantity, snapshot.vbucks);
  }
  const retry = await buy({ offerId: offer.offerId, expectedPrice: offer.price });
  assert.equal(retry.status, 200);
  const again = await buy({ offerId: offer.offerId, expectedPrice: offer.price });
  assert.deepEqual([again.status, again.json.error], [409, 'already_owned']);
  const after = state();
  assert.equal(after.vbucks, snapshot.vbucks - offer.price);
  assert.equal(after.purchases, 1);
  // Restarting the cache (another process or a restart) reads the same single purchase.
  game.profiles.forget(account.accountId);
  assert.equal((await call('/v1/shop')).json.vbucks, snapshot.vbucks - offer.price);
});

test('protection: a process killed in the middle of a purchase commits nothing, and the purchase resumes once', async t => {
  const { file, data, buy, call, state, store, game, account } = await shop(t);
  const snapshot = (await call('/v1/shop')).json, offer = snapshot.offers.find(entry => !entry.owned && entry.price > 0);
  const before = state();
  // A second process (same SQLite file) buys, writes debit and grant inside its transaction, then dies before COMMIT.
  const child = `
    const { AccountStore } = require(${JSON.stringify(path.join(ROOT, 'Server/Multiplayer/store'))});
    const { loadGameData, GameProfiles } = require(${JSON.stringify(path.join(ROOT, 'Server/Multiplayer/game-profiles'))});
    const store = new AccountStore(process.argv[1]);
    const game = loadGameData({ lobby: ${JSON.stringify(path.join(ROOT, 'Tools/Lobby'))}, data: process.argv[2] });
    const profiles = new GameProfiles({ store, game });
    const save = store.saveGameProfile.bind(store);
    store.saveGameProfile = (...args) => {
      const result = save(...args);
      if (store.db.isTransaction && store.locker(args[0]).items.length) { process.stdout.write('written-uncommitted'); process.exit(137); }
      return result;
    };
    profiles.get({ accountId: process.argv[3], displayName: 'ShopTester' })
      .command('common_core', 'PurchaseCatalogEntry', { offerId: process.argv[4], expectedTotalPrice: Number(process.argv[5]), purchaseQuantity: 1, currency: 'MtxCurrency' });
    process.stdout.write('committed');`;
  const killed = spawnSync(process.execPath, ['-e', child, file, data, account.accountId, offer.offerId, String(offer.price)], { encoding: 'utf8', timeout: 60000 });
  assert.equal(killed.stdout, 'written-uncommitted', killed.stderr);
  assert.equal(killed.status, 137);
  game.profiles.forget(account.accountId);
  assert.deepEqual(state(), before);
  const reopened = new AccountStore(file);
  try { assert.deepEqual(reopened.locker(account.accountId).items, []); } finally { reopened.close(); }
  const resumed = await buy({ offerId: offer.offerId, expectedPrice: offer.price });
  assert.equal(resumed.status, 200);
  assert.equal((await buy({ offerId: offer.offerId, expectedPrice: offer.price })).status, 409);
  assert.equal(state().vbucks, snapshot.vbucks - offer.price);
  assert.equal(state().purchases, 1);
  assert.equal(store.locker(account.accountId).items.length, offer.items.length);
});
