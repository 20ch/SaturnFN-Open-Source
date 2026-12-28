'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AccountStore, AccountError } = require('../Server/Multiplayer/store');
const { hashPassword, verifyPassword } = require('../Server/Multiplayer/passwords');
const { createServer, readConfig, FailureLimiter, onceAMinute } = require('../Server/Multiplayer/server');
const { run } = require('../Server/Multiplayer/admin');
const { createSocial } = require('../Server/Multiplayer/social');

function tempStore(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-server-test-'));
  const store = new AccountStore(path.join(dir, 'saturnfn.db'), options);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { store, dir };
}
async function startServer(t, options = {}) {
  const { store, dir } = tempStore(t, options.storeOptions);
  const logs = [];
  const server = createServer({ store, log: line => logs.push(line), ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const call = async (route, { method = 'GET', body, token, headers = {} } = {}) => {
    const response = await fetch(root + route, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : null, headers: response.headers };
  };
  return { store, dir, call, logs };
}

test('passwords are salted scrypt hashes', async () => {
  const hash = await hashPassword('secret123');
  assert.match(hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.ok(!hash.includes('secret123'));
  assert.notEqual(hash, await hashPassword('secret123'));
  assert.equal(await verifyPassword('secret123', hash), true);
  assert.equal(await verifyPassword('secret124', hash), false);
  // é typed as one code point or as e + combining accent is the same password.
  assert.equal(await verifyPassword('café-pass', await hashPassword('café-pass')), true);
  assert.equal(await verifyPassword('x', 'scrypt$1048576$8$1$AAAA$AAAA'), false);
  assert.equal(await verifyPassword('x', 'plain'), false);
});

test('login rate limiting bounds memory without evicting active blocks and recovers after expiry', () => {
  let time = 1000;
  const limiter = new FailureLimiter({ maxEntries: 3, limit: 2, clock: () => time });
  limiter.fail('first'); limiter.fail('first'); limiter.fail('second'); limiter.fail('third');
  assert.equal(limiter.entries.size, 3);
  assert.equal(limiter.blocked('first'), true);
  assert.equal(limiter.blocked('new-address'), true);
  for (let index = 0; index < 1000; index++) limiter.fail(`flood-${index}`);
  assert.equal(limiter.entries.size, 3);
  time += 60001;
  assert.equal(limiter.blocked('new-address'), false);
  assert.equal(limiter.entries.size, 0);
});

test('registration consumes a single-use invite and keeps usernames unique', async t => {
  const { store } = tempStore(t);
  const code = store.createInvite();
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
  const account = store.register({ username: 'Player', invite: code.toLowerCase(), passwordHash: 'h' });
  assert.match(account.accountId, /^[a-f0-9]{32}$/);
  assert.deepEqual({ username: account.username, displayName: account.displayName }, { username: 'Player', displayName: 'Player' });
  assert.throws(() => store.register({ username: 'Other', invite: code, passwordHash: 'h' }), error => error instanceof AccountError && error.code === 'invalid_invite' && error.status === 403);
  assert.throws(() => store.register({ username: 'player', invite: store.createInvite(), passwordHash: 'h' }), error => error.code === 'username_taken' && error.status === 409);
  for (const username of ['ab', 'a'.repeat(17), 'Jean Luc', 'élodie', '😀😀😀', 42])
    assert.throws(() => store.register({ username, invite: store.createInvite(), passwordHash: 'h' }), error => error.code === 'invalid_username');
  assert.equal(store.listAccounts().length, 1);
  assert.equal(store.listInvites().find(invite => invite.code === code).usedBy, 'Player');
});

test('a second store on the same file sees the other one’s invites and keeps them', async t => {
  const { store, dir } = tempStore(t);
  const other = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => other.close());
  const code = other.createInvite();
  store.register({ username: 'Player', invite: code, passwordHash: 'h' });
  const later = other.createInvite();
  store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'h' });
  assert.equal(other.listInvites().find(invite => invite.code === later).usedBy, null);
  assert.equal(fs.statSync(path.join(dir, 'saturnfn.db')).mode & 0o777, 0o600);
});

test('sessions expire, can be revoked, and die with a disabled account', async t => {
  let time = Date.parse('2026-10-16T12:00:00Z');
  const { store } = tempStore(t, { clock: () => time });
  const account = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const first = store.createSession(account.accountId);
  assert.equal(first.expiresAt, '2026-11-15T12:00:00.000Z');
  assert.equal(store.sessionAccount(first.token).displayName, 'Player');
  time += 31 * 24 * 3600 * 1000;
  assert.equal(store.sessionAccount(first.token), null);
  const second = store.createSession(account.accountId);
  assert.equal(store.revokeSession(second.token), true);
  assert.equal(store.sessionAccount(second.token), null);
  const third = store.createSession(account.accountId);
  store.setStatus('PLAYER', 'disabled');
  assert.equal(store.sessionAccount(third.token), null);
  assert.equal(store.sessionAccount('not-a-token'), null);
});

test('display names are unique against pseudos and usernames', async t => {
  const { store } = tempStore(t);
  const player = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const nova = store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'h' });
  assert.equal(store.rename(player.accountId, 'Saturne_42').displayName, 'Saturne_42');
  assert.throws(() => store.rename(nova.accountId, 'saturne_42'), error => error.code === 'display_name_taken');
  assert.throws(() => store.rename(nova.accountId, 'player'), error => error.code === 'display_name_taken');
  assert.throws(() => store.rename(nova.accountId, 'bad name'), error => error.code === 'invalid_display_name');
  assert.equal(store.rename(nova.accountId, 'NOVA').displayName, 'NOVA');
  // The old pseudo is free again; the username stays the login.
  assert.throws(() => store.register({ username: 'saturne_42', invite: store.createInvite(), passwordHash: 'h' }), error => error.code === 'username_taken');
  assert.equal(store.loginRecord('player').displayName, 'Saturne_42');
});

test('HTTP: register, login, me, rename and logout', async t => {
  const { store, call, logs } = await startServer(t);
  assert.deepEqual((await call('/v1/health')).json, { service: 'saturnfn', protocolVersion: 2, game: false });
  const invite = store.createInvite();
  const registered = await call('/v1/auth/register', { method: 'POST', body: { username: 'Player', password: 'secret123', invite } });
  assert.equal(registered.status, 201);
  assert.match(registered.json.token, /^[a-f0-9]{64}$/);
  assert.equal(registered.headers.get('cache-control'), 'no-store');
  const again = await call('/v1/auth/register', { method: 'POST', body: { username: 'Other', password: 'secret123', invite } });
  assert.deepEqual([again.status, again.json.error], [403, 'invalid_invite']);
  const login = await call('/v1/auth/login', { method: 'POST', body: { username: 'PLAYER', password: 'secret123' } });
  assert.equal(login.status, 200);
  assert.equal(login.json.accountId, registered.json.accountId);
  assert.notEqual(login.json.token, registered.json.token);
  const me = await call('/v1/me', { token: login.json.token });
  assert.deepEqual(me.json, { accountId: registered.json.accountId, username: 'Player', displayName: 'Player' });
  const renamed = await call('/v1/me', { method: 'PATCH', token: login.json.token, body: { displayName: 'Nova' } });
  assert.deepEqual([renamed.status, renamed.json.displayName], [200, 'Nova']);
  assert.equal((await call('/v1/auth/logout', { method: 'POST', token: login.json.token })).status, 204);
  assert.deepEqual([(await call('/v1/me', { token: login.json.token })).status, (await call('/v1/me', { token: login.json.token })).json.error], [401, 'invalid_token']);
  assert.equal((await call('/v1/me', { token: registered.json.token })).json.displayName, 'Nova');
  const log = logs.join('\n');
  for (const secret of ['secret123', invite, login.json.token, registered.json.token]) assert.ok(!log.includes(secret));
});

test('HTTP: the public counters split players between match, lobby and launcher', async t => {
  const { store } = tempStore(t);
  const social = createSocial({ store });
  const server = createServer({ store, social, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const stats = async () => (await fetch(`http://127.0.0.1:${server.address().port}/v1/stats`)).json();
  const [nova, orion, vega, lyra] = ['Nova', 'Orion', 'Vega', 'Lyra'].map(username => store.register({ username, invite: store.createInvite(), passwordHash: 'h' }));
  social.connect(nova.accountId, () => {}); social.setPresence(nova.accountId, { status: '{"Status":"En partie","bIsPlaying":true}' });
  social.connect(orion.accountId, () => {}); social.setPresence(orion.accountId, { status: '{"Status":"Lobby"}' });
  social.connectLauncher(vega.accountId, () => {});
  assert.deepEqual(await stats(), { online: 3, inGame: 2, inLobby: 1, inMatch: 1, matches: 0, queued: 0, accounts: 4 });
  // Anonymous: counted at most every 10 seconds, whoever asks.
  social.connectLauncher(lyra.accountId, () => {});
  assert.equal((await stats()).online, 3);
});

test('HTTP: bad requests get a clean French error', async t => {
  const { call } = await startServer(t);
  const wrong = await call('/v1/auth/register', { method: 'POST', body: { username: 'Jean Luc', password: 'secret123', invite: 'x' } });
  assert.deepEqual([wrong.status, wrong.json.error], [400, 'invalid_username']);
  assert.match(wrong.json.message, /3 à 16 caractères/);
  assert.equal((await call('/v1/auth/register', { method: 'POST', body: { username: 'Player', password: 'short', invite: 'x' } })).json.error, 'invalid_password');
  assert.equal((await call('/v1/auth/login', { method: 'POST', body: '{oops' })).json.error, 'invalid_json');
  assert.equal((await call('/v1/auth/login', { method: 'POST', body: '[]' })).json.error, 'invalid_json');
  assert.equal((await call('/v1/auth/login', { method: 'POST', body: 'a', headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await call('/v1/auth/login', { method: 'POST', body: { username: 'x'.repeat(20000) } })).status, 413);
  assert.equal((await call('/v1/me', { method: 'DELETE' })).status, 405);
  assert.equal((await call('/nope')).status, 404);
  const unknown = await call('/v1/auth/login', { method: 'POST', body: { username: 'Ghost', password: 'secret123' } });
  assert.deepEqual([unknown.status, unknown.json.message], [401, 'Identifiant ou mot de passe incorrect.']);
  assert.equal((await call('/v1/me', { token: 'f'.repeat(64) })).status, 401);
});

test('HTTP logs: routine polling and scanner bursts stay out of the journal, failures stay in', async t => {
  const { call, logs } = await startServer(t);
  assert.equal((await call('/v1/health')).status, 200);
  assert.deepEqual(logs, []);
  // A routine route that fails is still a line.
  assert.equal((await call('/v1/news')).status, 503);
  assert.match(logs.at(-1), /GET \/v1\/news 503 /);
  const before = logs.length;
  for (const probe of ['/private-name-42?secret=sensitive', '/wp-login.php', '/phpinfo.php']) assert.equal((await call(probe)).status, 404);
  assert.equal(logs.length, before + 1);
  assert.match(logs.at(-1), /GET \/:unknown 404 /);
  assert.doesNotMatch(logs.join(' '), /private-name-42|sensitive/);
  assert.equal((await call('/v1/me', { method: 'DELETE' })).status, 405);
  assert.match(logs.at(-1), /DELETE \/v1\/me 405 /);
});

test('unknown routes log at most one line a minute with the count skipped', () => {
  let time = 0;
  const lines = [], write = onceAMinute(line => lines.push(line), () => time);
  write('a'); time = 1000; write('b'); time = 59999; write('c');
  assert.deepEqual(lines, ['a']);
  time = 60000; write('d');
  assert.deepEqual(lines, ['a', 'd (+2 routes inconnues ignorées depuis la ligne précédente)']);
  time = 120000; write('e');
  assert.equal(lines.at(-1), 'e');
});

test('HTTP: five failures block the username and the address for a minute', async t => {
  let time = 0;
  const limiter = new FailureLimiter({ clock: () => time });
  const { store, call } = await startServer(t, { limiter });
  await call('/v1/auth/register', { method: 'POST', body: { username: 'Player', password: 'secret123', invite: store.createInvite() } });
  const attempt = (password, address = '203.0.113.7') => call('/v1/auth/login', { method: 'POST', headers: { 'X-Forwarded-For': address }, body: { username: 'Player', password } });
  for (let i = 0; i < 5; i++) assert.equal((await attempt('wrong-pass')).status, 401);
  assert.equal((await attempt('secret123')).status, 429);
  assert.equal((await attempt('secret123', '198.51.100.9')).status, 429, 'the username itself is blocked');
  time += 61000;
  assert.equal((await attempt('secret123')).status, 200);
  for (let i = 0; i < 5; i++) await call('/v1/auth/register', { method: 'POST', headers: { 'X-Forwarded-For': '192.0.2.1' }, body: { username: `Bot${i}xx`, password: 'secret123', invite: 'AAAA-AAAA-AAAA-AAAA' } });
  assert.equal((await call('/v1/auth/register', { method: 'POST', headers: { 'X-Forwarded-For': '192.0.2.1' }, body: { username: 'Real', password: 'secret123', invite: store.createInvite() } })).status, 429);
});

test('a disabled account cannot log in', async t => {
  const { store, call } = await startServer(t);
  await call('/v1/auth/register', { method: 'POST', body: { username: 'Player', password: 'secret123', invite: store.createInvite() } });
  store.setStatus('Player', 'disabled');
  const login = await call('/v1/auth/login', { method: 'POST', body: { username: 'Player', password: 'secret123' } });
  assert.deepEqual([login.status, login.json.error], [403, 'account_disabled']);
});

test('one address gets its share of requests, refills over time, and a full table never refuses newcomers', () => {
  const { RequestBudget } = require('../Server/Multiplayer/server');
  let now = 0;
  const budget = new RequestBudget({ rate: 10, burst: 20, maxEntries: 2, clock: () => now });
  for (let index = 0; index < 20; index++) assert.equal(budget.take('203.0.113.1'), true);
  assert.equal(budget.take('203.0.113.1'), false);
  assert.equal(budget.take('203.0.113.2'), true);
  now += 1000;
  for (let index = 0; index < 10; index++) assert.equal(budget.take('203.0.113.1'), true);
  assert.equal(budget.take('203.0.113.1'), false);
  // Two addresses fill the table; a third, while both are still drawing, is let through untracked.
  while (budget.take('203.0.113.2'));
  assert.equal(budget.take('203.0.113.3'), true);
  assert.equal(budget.entries.has('203.0.113.3'), false);
});

test('the service only listens on loopback', () => {
  assert.throws(() => readConfig({ SATURNFN_HOST: '0.0.0.0' }), /127\.0\.0\.1/);
  assert.throws(() => readConfig({ SATURNFN_PORT: 'abc' }), /invalide/);
  // Without a public address and a certificate, the game's XMPP and QoS stay on this machine too (development).
  assert.deepEqual(readConfig({ SATURNFN_DATA: '/srv/data' }), { host: '127.0.0.1', port: 3560, database: '/srv/data/saturnfn.db', trustProxy: true, publicUrl: null, arenaResultKey: null,
    discordInviteKey: null, discordInvitesPerHour: 20,
    discordWebhook: null, anticheat: { banDays: 30, hostBansPerDay: 3, autoBanAim: false, anticheatExempt: [] }, dedicatedHosts: [], testLateGameAccounts: [], releaseManifest: '/srv/saturnfn/releases/manifest.json',
    xmpp: { port: 5222, bind: '127.0.0.1', host: '127.0.0.1', domain: '127.0.0.1', tls: null }, qos: { port: 3552, bind: '127.0.0.1', address: null } });
  // Linux match servers are named by account: distinct IDs only.
  assert.deepEqual(readConfig({ SATURNFN_DEDICATED_HOSTS: `${'a'.repeat(32)}, ${'b'.repeat(32)}` }).dedicatedHosts,
    [{ accountId: 'a'.repeat(32), format: null }, { accountId: 'b'.repeat(32), format: null }]);
  // One server per LateGame format.
  assert.deepEqual(readConfig({ SATURNFN_DEDICATED_HOSTS: `${'a'.repeat(32)}:solo,${'b'.repeat(32)}:duo` }).dedicatedHosts,
    [{ accountId: 'a'.repeat(32), format: 'solo' }, { accountId: 'b'.repeat(32), format: 'duo' }]);
  assert.throws(() => readConfig({ SATURNFN_DEDICATED_HOSTS: `${'a'.repeat(32)}:trio` }), /SATURNFN_DEDICATED_HOSTS/);
  assert.throws(() => readConfig({ SATURNFN_DEDICATED_HOSTS: `${'a'.repeat(32)}:solo,${'a'.repeat(32)}:duo` }), /SATURNFN_DEDICATED_HOSTS/);
  assert.throws(() => readConfig({ SATURNFN_DEDICATED_HOSTS: 'server-1' }), /SATURNFN_DEDICATED_HOSTS/);
  assert.throws(() => readConfig({ SATURNFN_DEDICATED_HOSTS: `${'a'.repeat(32)},${'a'.repeat(32)}` }), /SATURNFN_DEDICATED_HOSTS/);
  // The trial switch exists only on a local server.
  assert.deepEqual(readConfig({ SATURNFN_TEST_LATEGAME_ACCOUNTS: 'c'.repeat(32) }).testLateGameAccounts, ['c'.repeat(32)]);
  assert.throws(() => readConfig({ SATURNFN_TEST_LATEGAME_ACCOUNTS: 'c'.repeat(32), SATURNFN_PUBLIC_URL: 'https://saturnfn.example.org/' }), /essais locaux/);
  const vps = readConfig({ SATURNFN_PUBLIC_URL: 'https://saturnfn.example.org/', SATURNFN_TLS_CERT: '/c.pem', SATURNFN_TLS_KEY: '/k.pem', SATURNFN_QOS_ADDRESS: '203.0.113.7' });
  assert.deepEqual([vps.publicUrl, vps.xmpp, vps.qos], ['https://saturnfn.example.org',
    { port: 5222, bind: '0.0.0.0', host: 'saturnfn.example.org', domain: 'saturnfn.example.org', tls: { cert: '/c.pem', key: '/k.pem' } },
    { port: 3552, bind: '0.0.0.0', address: '203.0.113.7' }]);
  assert.throws(() => readConfig({ SATURNFN_XMPP_PORT: '70000' }), /invalide/);
});

// What a launcher sends: the locker part of profiles.json (Launcher/src/main/profile-sync.ts).
function lockerDocument({ xp = 0, favorites = ['AthenaDance:EID_Cyclone'], ...extra } = {}) {
  return {
    locker: {
      slots: { Character: ['AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor'], Backpack: [''], Pickaxe: ['AthenaPickaxe:DefaultPickaxe'],
        Glider: ['AthenaGlider:DefaultGlider'], Dance: ['AthenaDance:EID_Cyclone', '', '', '', 'AthenaSpray:SPID_000', ''], SkyDiveContrail: [''],
        ItemWrap: Array(7).fill('AthenaItemWrap:Wrap_258_Celestial'), LoadingScreen: [''], MusicPack: [''] },
      bannerIconTemplate: 'BRSeason01', bannerColorTemplate: 'DefaultColor15', lockerName: 'Casier',
    },
    banner: { icon: 'BRSeason01', color: 'DefaultColor15' },
    favorites,
    variants: { 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor': [{ channel: 'Material', active: 'Mat2' }] },
    progression: { xp },
    ...extra,
  };
}

test('profiles: only the locker is kept, checked and revisioned', async t => {
  const { store } = tempStore(t);
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  assert.deepEqual(store.profile(accountId), { revision: 0, updatedAt: null, importedAt: null, profile: null });
  // Items, wins and match history are never the client's to set (architecture §11).
  const saved = store.saveProfile(accountId, { revision: 0, profile: lockerDocument({ items: { 'AthenaCharacter:CID_X': {} }, lifetime_wins: 99, matches: [{}] }) });
  assert.equal(saved.revision, 1);
  assert.deepEqual(Object.keys(saved.profile), ['locker', 'banner', 'favorites', 'variants', 'progression']);
  assert.deepEqual(store.profile(accountId).profile, saved.profile);
  assert.throws(() => store.saveProfile(accountId, { revision: 0, profile: lockerDocument() }),
    error => error.code === 'revision_conflict' && error.status === 409 && error.extra.revision === 1);
  const invalid = mutate => { const profile = lockerDocument(); mutate(profile); return () => store.saveProfile(accountId, { revision: 1, profile }); };
  for (const [mutate, detail] of [
    [p => { p.locker.slots.Character = ['AthenaPickaxe:DefaultPickaxe']; }, /Character/],
    [p => { p.locker.slots.Dance = ['']; }, /Dance attend 6 objets/],
    [p => { p.locker.slots.Hat = ['']; }, /emplacement inconnu/],
    [p => { p.favorites = ['../../etc/passwd']; }, /favori/],
    [p => { p.variants = { 'AthenaCharacter:CID_X': [{ channel: 'Material', active: 'A' }, { channel: 'material', active: 'B' }] }; }, /double/],
    [p => { p.progression.xp = -5; }, /XP/],
    [p => { p.locker.lockerName = 'x'.repeat(41); }, /nom du casier/],
  ]) assert.throws(invalid(mutate), error => error.code === 'invalid_profile' && error.status === 400 && detail.test(error.message));
  assert.equal(store.profile(accountId).revision, 1);
});

test('profiles: XP never goes down and grows at most 1000 per minute since the last write', async t => {
  let time = Date.now();
  const { store } = tempStore(t, { clock: () => time });
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  let revision = 0;
  const write = xp => { const saved = store.saveProfile(accountId, { revision, profile: lockerDocument({ xp }) }); revision = saved.revision; return saved.profile.progression.xp; };
  assert.equal(write(5000), 1000, 'a brand new account cannot claim more than one match');
  time += 10 * 60000;
  assert.equal(write(9000), 9000);
  assert.equal(write(100), 9000, 'an older cache does not lower it');
  time += 30000;
  assert.equal(write(20000), 10000);
});

test('owned items: base items by default, then the full locker or what the admin gives and takes', async t => {
  const { store } = tempStore(t);
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  assert.deepEqual(store.locker(accountId), { fullLocker: false, items: [] });
  const skin = 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', pickaxe = 'AthenaPickaxe:Pickaxe_ID_138_Gnome';
  assert.deepEqual(store.grantItems('PLAYER', [skin, pickaxe, skin]), [skin, pickaxe]);
  assert.deepEqual(store.grantItems('Player', [skin]), []);
  assert.deepEqual(store.locker(accountId), { fullLocker: false, items: [skin, pickaxe] });
  store.setFullLocker('player', true);
  assert.deepEqual(store.locker(accountId), { fullLocker: true, items: [skin, pickaxe] });
  store.setFullLocker('player', false);
  assert.deepEqual(store.revokeItems('Player', [pickaxe, 'AthenaGlider:DefaultGlider']), [pickaxe]);
  assert.deepEqual(store.locker(accountId), { fullLocker: false, items: [skin] });
  for (const bad of [[], ['CID_434'], ['NotAthena:CID_1'], ['AthenaCharacter:../x']])
    assert.throws(() => store.grantItems('Player', bad), error => error.code === 'invalid_item');
  assert.throws(() => store.grantItems('Ghost', [skin]), error => error.code === 'unknown_account');
  assert.throws(() => store.setFullLocker('Ghost', true), error => error.code === 'unknown_account');
});

test('full locker gifts: an online server sees the admin grant once, with a persistent ownership snapshot', t => {
  const time = Date.parse('2026-10-18T12:00:00Z');
  const { store: server, dir } = tempStore(t, { clock: () => time });
  const admin = new AccountStore(path.join(dir, 'saturnfn.db'), { clock: () => time });
  t.after(() => admin.close());
  const { accountId } = server.register({ username: 'Player', invite: server.createInvite(), passwordHash: 'h' });
  const skin = 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor';
  admin.grantItems('Player', [skin]);
  const originalStamp = server.ownershipStamp(accountId);
  assert.equal(admin.setFullLocker('Player', true), true);
  const giftedStamp = server.ownershipStamp(accountId);
  assert.notEqual(giftedStamp, originalStamp);
  const gifts = server.pendingLockerGifts(accountId);
  assert.equal(gifts.length, 1);
  assert.match(gifts[0].giftId, /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  assert.deepEqual(gifts[0].excludedItems, [skin]);
  assert.equal(gifts[0].createdAt, '2026-10-18T12:00:00.000Z');
  assert.equal(admin.setFullLocker('Player', true), false);
  assert.equal(server.ownershipStamp(accountId), giftedStamp);
  assert.deepEqual(server.pendingLockerGifts(accountId), gifts);
  admin.grantItems('Player', ['AthenaPickaxe:Pickaxe_ID_138_Gnome']);
  assert.deepEqual(server.pendingLockerGifts(accountId), gifts, 'later grants do not alter what the full-locker gift includes');
  const restarted = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => restarted.close());
  assert.deepEqual(restarted.pendingLockerGifts(accountId), gifts);
  assert.equal(admin.setFullLocker('Player', false), true);
  assert.deepEqual(server.pendingLockerGifts(accountId), []);
  const revokedStamp = server.ownershipStamp(accountId);
  assert.equal(admin.setFullLocker('Player', false), false);
  assert.equal(server.ownershipStamp(accountId), revokedStamp);
  assert.equal(admin.setFullLocker('Player', true), true);
  assert.notEqual(server.ownershipStamp(accountId), giftedStamp, 'same-millisecond off/on cycles still invalidate the game profile');
  assert.notEqual(server.pendingLockerGifts(accountId)[0].giftId, gifts[0].giftId);
});

test('locker reset: restores base ownership, cancels queued gifts and persists across admin and server connections', t => {
  const { store, dir } = tempStore(t);
  const cli = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => cli.close());
  const player = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const nova = store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'h' });
  const skin = 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor';
  const initialStamp = store.ownershipStamp(player.accountId);
  assert.equal(cli.resetLocker('PLAYER'), false);
  assert.equal(store.ownershipStamp(player.accountId), initialStamp);
  cli.grantItems('Player', [skin]);
  cli.grantItems('Nova', [skin]);
  cli.setFullLocker('Nova', true);
  const otherLocker = store.locker(nova.accountId), otherGifts = store.pendingLockerGifts(nova.accountId);
  const grantedStamp = store.ownershipStamp(player.accountId);
  assert.equal(cli.resetLocker('player'), true, 'individual grants are removed even without a full locker');
  assert.deepEqual(store.locker(player.accountId), { fullLocker: false, items: [] });
  assert.notEqual(store.ownershipStamp(player.accountId), grantedStamp);
  cli.grantItems('Player', [skin]);
  cli.setFullLocker('Player', true);
  assert.equal(store.pendingLockerGifts(player.accountId).length, 1);
  const fullStamp = store.ownershipStamp(player.accountId);
  assert.equal(cli.resetLocker('Player'), true);
  assert.deepEqual(store.locker(player.accountId), { fullLocker: false, items: [] });
  assert.deepEqual(store.pendingLockerGifts(player.accountId), []);
  assert.notEqual(store.ownershipStamp(player.accountId), fullStamp);
  const resetStamp = store.ownershipStamp(player.accountId);
  assert.equal(cli.resetLocker('Player'), false);
  assert.equal(store.ownershipStamp(player.accountId), resetStamp);
  assert.deepEqual(store.locker(nova.accountId), otherLocker);
  assert.deepEqual(store.pendingLockerGifts(nova.accountId), otherGifts);
  assert.throws(() => cli.resetLocker('Ghost'), error => error.code === 'unknown_account');
  const restarted = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => restarted.close());
  assert.deepEqual(restarted.locker(player.accountId), { fullLocker: false, items: [] });
  assert.deepEqual(restarted.pendingLockerGifts(player.accountId), []);
  cli.setFullLocker('Player', true);
  assert.deepEqual(store.pendingLockerGifts(player.accountId)[0].excludedItems, [], 'a later gift no longer excludes the removed grants');
});

test('locker reset: a failed gift removal rolls back all ownership changes', t => {
  const { store } = tempStore(t);
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  store.grantItems('Player', ['AthenaDance:EID_Floss']);
  store.setFullLocker('Player', true);
  const locker = store.locker(accountId), gifts = store.pendingLockerGifts(accountId), stamp = store.ownershipStamp(accountId);
  store.db.exec(`CREATE TRIGGER fail_locker_reset BEFORE DELETE ON pending_locker_gifts BEGIN SELECT RAISE(ABORT, 'reset failed'); END`);
  assert.throws(() => store.resetLocker('Player'), /reset failed/);
  assert.deepEqual(store.locker(accountId), locker);
  assert.deepEqual(store.pendingLockerGifts(accountId), gifts);
  assert.equal(store.ownershipStamp(accountId), stamp);
  store.db.exec('DROP TRIGGER fail_locker_reset');
  assert.equal(store.resetLocker('Player'), true);
  assert.deepEqual(store.locker(accountId), { fullLocker: false, items: [] });
});

test('owned items: revisions detect same-time replacements but ignore repeated grants and missing revocations', t => {
  const { store } = tempStore(t);
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const skin = 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', pickaxe = 'AthenaPickaxe:Pickaxe_ID_138_Gnome';
  store.grantItems('Player', [skin]);
  const firstStamp = store.ownershipStamp(accountId);
  const grantedAt = store.db.prepare('SELECT granted_at FROM granted_items WHERE account_id = ?').get(accountId).granted_at;
  store.grantItems('Player', [skin]);
  store.revokeItems('Player', [pickaxe]);
  assert.equal(store.ownershipStamp(accountId), firstStamp);
  store.revokeItems('Player', [skin]);
  store.grantItems('Player', [pickaxe]);
  store.db.prepare('UPDATE granted_items SET granted_at = ? WHERE account_id = ?').run(grantedAt, accountId);
  assert.notEqual(store.ownershipStamp(accountId), firstStamp, 'equal counts and timestamps cannot hide a different owned item');
  assert.equal(store.db.prepare('SELECT locker_revision FROM accounts WHERE account_id = ?').get(accountId).locker_revision, 3);
});

test('full locker gifts: profile saving acknowledges only the delivered gifts of the correct account, atomically', t => {
  const { store, dir } = tempStore(t);
  const admin = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => admin.close());
  const player = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const nova = store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'h' });
  admin.setFullLocker('Player', true);
  admin.setFullLocker('Nova', true);
  const [atomicGift] = store.pendingLockerGifts(player.accountId), [novaGift] = store.pendingLockerGifts(nova.accountId);
  store.saveGameProfile(player.accountId, { before: true });
  assert.deepEqual(store.pendingLockerGifts(player.accountId), [atomicGift], 'a regular save must not consume a queued grant');
  store.db.exec(`CREATE TRIGGER fail_gift_ack BEFORE DELETE ON pending_locker_gifts BEGIN SELECT RAISE(ABORT, 'gift acknowledgement failed'); END`);
  assert.throws(() => store.saveGameProfile(player.accountId, { gifted: true }, { deliveredGiftIds: [atomicGift.giftId] }), /gift acknowledgement failed/);
  assert.deepEqual(store.gameProfile(player.accountId), { before: true }, 'a failed acknowledgement rolls back the profile write');
  assert.deepEqual(store.pendingLockerGifts(player.accountId), [atomicGift]);
  store.db.exec('DROP TRIGGER fail_gift_ack');
  store.saveGameProfile(player.accountId, { gifted: true }, { deliveredGiftIds: [novaGift.giftId] });
  assert.deepEqual(store.pendingLockerGifts(player.accountId), [atomicGift], 'an unrelated id cannot acknowledge this account’s grant');
  assert.deepEqual(store.pendingLockerGifts(nova.accountId), [novaGift], 'an account cannot acknowledge another account’s gift');
  store.saveGameProfile(player.accountId, { gifted: true }, { deliveredGiftIds: [atomicGift.giftId, atomicGift.giftId, novaGift.giftId] });
  assert.deepEqual(admin.gameProfile(player.accountId), { gifted: true });
  assert.deepEqual(admin.pendingLockerGifts(player.accountId), []);
  assert.deepEqual(admin.pendingLockerGifts(nova.accountId), [novaGift]);
  store.transaction(() => store.saveGameProfile(player.accountId, { opened: true }));
  assert.deepEqual(store.gameProfile(player.accountId), { opened: true }, 'ordinary saves still work inside existing transactions');
  assert.equal(admin.setFullLocker('Player', true), false);
  assert.deepEqual(store.pendingLockerGifts(player.accountId), [], 'opening and saving a gift does not queue it again');
  admin.setFullLocker('Player', false);
  admin.setFullLocker('Player', true);
  const [laterGift] = store.pendingLockerGifts(player.accountId);
  store.saveGameProfile(player.accountId, { opened: true }, { deliveredGiftIds: [atomicGift.giftId] });
  assert.deepEqual(store.pendingLockerGifts(player.accountId), [laterGift], 'acknowledging an older snapshot preserves a later grant for the same account');
  store.transaction(() => store.saveGameProfile(player.accountId, { opened: true }, { deliveredGiftIds: [laterGift.giftId] }));
  assert.deepEqual(store.pendingLockerGifts(player.accountId), [], 'delivery joins an existing profile rebuild transaction');
  const restarted = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => restarted.close());
  assert.deepEqual(restarted.gameProfile(player.accountId), { opened: true });
  assert.deepEqual(restarted.pendingLockerGifts(player.accountId), []);
  store.db.prepare('DELETE FROM accounts WHERE account_id = ?').run(nova.accountId);
  assert.deepEqual(store.pendingLockerGifts(nova.accountId), [], 'pending gifts are removed with their account');
});

test('V-Bucks grants: the admin can use a username, account id or display name, and offline grants survive a restart', t => {
  const time = Date.parse('2026-10-18T12:00:00Z');
  const { store, dir } = tempStore(t, { clock: () => time });
  const admin = new AccountStore(path.join(dir, 'saturnfn.db'), { clock: () => time });
  t.after(() => admin.close());
  const player = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const nova = store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'h' });
  store.rename(player.accountId, 'Saturne_42');
  store.grantItems('Player', ['AthenaDance:EID_Floss']);
  const locker = store.locker(player.accountId), otherStamp = store.ownershipStamp(nova.accountId);
  const beforeRevision = store.db.prepare('SELECT locker_revision FROM accounts WHERE account_id = ?').get(player.accountId).locker_revision;
  let stamp = store.ownershipStamp(player.accountId);
  const grants = [];
  for (const [name, amount] of [['PLAYER', 100], [player.accountId, 250], ['saturne_42', 100]]) {
    const grant = admin.grantVbucks(name, amount);
    assert.match(grant.grantId, /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    assert.deepEqual(grant, { grantId: grant.grantId, accountId: player.accountId, amount, createdAt: '2026-10-18T12:00:00.000Z' });
    grants.push(grant);
    const nextStamp = store.ownershipStamp(player.accountId);
    assert.notEqual(nextStamp, stamp, 'each grant invalidates an online game profile, even at the same timestamp');
    stamp = nextStamp;
  }
  assert.equal(new Set(grants.map(grant => grant.grantId)).size, 3, 'repeating an amount creates a separate credit');
  assert.equal(store.db.prepare('SELECT locker_revision FROM accounts WHERE account_id = ?').get(player.accountId).locker_revision, beforeRevision + 3);
  assert.deepEqual(store.pendingVbucksGrants(player.accountId).sort((a, b) => a.grantId.localeCompare(b.grantId)), [...grants].sort((a, b) => a.grantId.localeCompare(b.grantId)));
  assert.equal(store.gameProfile(player.accountId), null, 'an offline account does not need a game profile yet');
  assert.deepEqual(store.locker(player.accountId), locker);
  assert.equal(store.ownershipStamp(nova.accountId), otherStamp);
  assert.deepEqual(store.pendingVbucksGrants(nova.accountId), []);
  const restarted = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => restarted.close());
  assert.deepEqual(restarted.pendingVbucksGrants(player.accountId), store.pendingVbucksGrants(player.accountId));
});

test('V-Bucks grants: invalid amounts and unknown accounts change nothing, and failed inserts roll back the ownership stamp', t => {
  const { store } = tempStore(t);
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const stamp = store.ownershipStamp(accountId);
  for (const amount of [0, -1, 0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '100', true, null, undefined, 100n, {}])
    assert.throws(() => store.grantVbucks('Player', amount), error => error instanceof AccountError && error.code === 'invalid_vbucks_amount' && error.status === 400);
  assert.throws(() => store.grantVbucks('Ghost', 100), error => error.code === 'unknown_account');
  assert.deepEqual(store.pendingVbucksGrants(accountId), []);
  assert.equal(store.ownershipStamp(accountId), stamp);
  store.db.exec(`CREATE TRIGGER fail_vbucks_grant BEFORE INSERT ON pending_vbucks_grants BEGIN SELECT RAISE(ABORT, 'grant failed'); END`);
  assert.throws(() => store.grantVbucks('Player', 100), /grant failed/);
  assert.equal(store.ownershipStamp(accountId), stamp);
  assert.deepEqual(store.pendingVbucksGrants(accountId), []);
  store.db.exec('DROP TRIGGER fail_vbucks_grant');
  assert.throws(() => store.grantVbucks('Player', Number.MAX_SAFE_INTEGER), error => error.code === 'invalid_vbucks_amount');
  assert.equal(store.ownershipStamp(accountId), stamp, 'a safe amount that would overflow the default wallet is still rejected without changes');
  assert.deepEqual(store.pendingVbucksGrants(accountId), []);
});

test('V-Bucks grants: wallet balance plus all pending credits must remain a safe integer', t => {
  const { store } = tempStore(t);
  const offline = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const limit = Number.MAX_SAFE_INTEGER - 3000;
  const first = store.grantVbucks('Player', limit - 1), second = store.grantVbucks('Player', 1);
  const pending = store.pendingVbucksGrants(offline.accountId), stamp = store.ownershipStamp(offline.accountId);
  assert.equal(first.amount + second.amount, limit, 'the boundary allows the default 3000 V-Bucks and the complete pending queue');
  assert.throws(() => store.grantVbucks('Player', 1), error => error.code === 'invalid_vbucks_amount');
  assert.deepEqual(store.pendingVbucksGrants(offline.accountId), pending);
  assert.equal(store.ownershipStamp(offline.accountId), stamp);
  const fresh = store.register({ username: 'Fresh', invite: store.createInvite(), passwordHash: 'h' });
  assert.equal(store.grantVbucks('Fresh', limit).amount, limit, 'a first grant may exactly fill an offline account’s wallet');
  assert.equal(store.gameProfile(fresh.accountId), null);

  const existing = store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'h' });
  const profile = { common_core: { stats: { attributes: { current_mtx_platform: 'EpicPC' } }, items: {
    Currency: { templateId: 'Currency:MtxPurchased', quantity: Number.MAX_SAFE_INTEGER - 100, attributes: { platform: 'EpicPC' } },
  } } };
  store.saveGameProfile(existing.accountId, profile);
  assert.equal(store.grantVbucks('Nova', 50).amount, 50);
  assert.equal(store.grantVbucks('Nova', 50).amount, 50);
  const existingStamp = store.ownershipStamp(existing.accountId), existingPending = store.pendingVbucksGrants(existing.accountId);
  assert.throws(() => store.grantVbucks('Nova', 1), error => error.code === 'invalid_vbucks_amount');
  assert.equal(store.ownershipStamp(existing.accountId), existingStamp);
  assert.deepEqual(store.pendingVbucksGrants(existing.accountId), existingPending);
  assert.deepEqual(store.gameProfile(existing.accountId), profile, 'queue validation does not replace the stored wallet');
});

test('V-Bucks grants: only delivered ids for the account are acknowledged, together with the saved game profile', t => {
  const { store, dir } = tempStore(t);
  const admin = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => admin.close());
  const player = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const nova = store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'h' });
  const first = admin.grantVbucks('Player', 100), other = admin.grantVbucks('Nova', 250);
  admin.setFullLocker('Player', true);
  const gifts = store.pendingLockerGifts(player.accountId);
  store.saveGameProfile(player.accountId, { before: true });
  assert.deepEqual(store.pendingVbucksGrants(player.accountId), [first], 'ordinary saves do not consume pending credit');
  store.db.exec(`CREATE TRIGGER fail_vbucks_ack BEFORE DELETE ON pending_vbucks_grants BEGIN SELECT RAISE(ABORT, 'V-Bucks acknowledgement failed'); END`);
  assert.throws(() => store.saveGameProfile(player.accountId, { credited: true }, { deliveredGiftIds: gifts.map(gift => gift.giftId), deliveredVbucksGrantIds: [first.grantId] }), /V-Bucks acknowledgement failed/);
  assert.deepEqual(store.gameProfile(player.accountId), { before: true });
  assert.deepEqual(store.pendingVbucksGrants(player.accountId), [first]);
  assert.deepEqual(store.pendingLockerGifts(player.accountId), gifts, 'an acknowledgement failure also restores cosmetic gifts consumed by the same save');
  store.db.exec('DROP TRIGGER fail_vbucks_ack');
  store.saveGameProfile(player.accountId, { unrelated: true }, { deliveredVbucksGrantIds: [other.grantId] });
  assert.deepEqual(store.pendingVbucksGrants(player.accountId), [first]);
  assert.deepEqual(store.pendingVbucksGrants(nova.accountId), [other], 'one account cannot acknowledge another account’s credit');
  const later = admin.grantVbucks('Player', 250);
  store.saveGameProfile(player.accountId, { credited: true }, { deliveredVbucksGrantIds: [first.grantId, first.grantId, other.grantId] });
  assert.deepEqual(admin.gameProfile(player.accountId), { credited: true });
  assert.deepEqual(admin.pendingVbucksGrants(player.accountId), [later], 'a grant queued after the delivery snapshot remains pending');
  store.saveGameProfile(player.accountId, { credited: true }, { deliveredVbucksGrantIds: [first.grantId] });
  assert.deepEqual(store.pendingVbucksGrants(player.accountId), [later], 'replaying an old acknowledgement cannot consume a later grant');
  store.transaction(() => store.saveGameProfile(player.accountId, { allCredited: true }, { deliveredVbucksGrantIds: [later.grantId] }));
  assert.deepEqual(admin.pendingVbucksGrants(player.accountId), [], 'delivery also works inside the profile rebuild transaction');
  const restarted = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => restarted.close());
  assert.deepEqual(restarted.gameProfile(player.accountId), { allCredited: true });
  assert.deepEqual(restarted.pendingVbucksGrants(player.accountId), []);
  assert.deepEqual(restarted.pendingVbucksGrants(nova.accountId), [other]);
  store.db.prepare('DELETE FROM accounts WHERE account_id = ?').run(nova.accountId);
  assert.deepEqual(store.pendingVbucksGrants(nova.accountId), [], 'deleting an account also removes its queued credits');
});

test('a version 1 base gains the profiles and owned-items tables and keeps its accounts', async t => {
  const { store, dir } = tempStore(t);
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  store.db.exec(`DROP TABLE moderation_outbox; DROP TABLE cheat_reports; DROP TABLE bans;
    DROP TABLE match_rewards; ALTER TABLE accounts DROP COLUMN hosting_blocked; DROP TABLE arena_standings; DROP TABLE arena_matches;
    DROP TABLE pending_vbucks_grants; DROP TABLE pending_locker_gifts; ALTER TABLE accounts DROP COLUMN locker_revision;
    DROP TABLE profiles; DROP TABLE granted_items; ALTER TABLE accounts DROP COLUMN full_locker; DROP TABLE friendships; ALTER TABLE sessions DROP COLUMN scope;
    DROP TABLE game_profiles; DROP TABLE cloud_files; DROP TABLE account_settings; DROP TABLE matches; PRAGMA user_version = 1`);
  const upgraded = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => upgraded.close());
  assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, 20);
  assert.equal(upgraded.gameProfile(accountId), null);
  assert.deepEqual(upgraded.locker(accountId), { fullLocker: false, items: [] });
  assert.deepEqual(upgraded.pendingLockerGifts(accountId), []);
  assert.deepEqual(upgraded.pendingVbucksGrants(accountId), []);
  assert.equal(upgraded.db.prepare('SELECT locker_revision FROM accounts WHERE account_id = ?').get(accountId).locker_revision, 0);
  assert.equal(upgraded.loginRecord('player').accountId, accountId);
  assert.equal(upgraded.saveProfile(accountId, { revision: 0, profile: lockerDocument() }).revision, 1);
});

test('a version 6 base gains queued V-Bucks grants without changing existing accounts, gifts or game profiles', t => {
  const { store, dir } = tempStore(t);
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  store.setFullLocker('Player', true);
  store.saveGameProfile(accountId, { common_core: { vbucks: 700 } });
  const gifts = store.pendingLockerGifts(accountId), stamp = store.ownershipStamp(accountId);
  store.db.exec('DROP TABLE moderation_outbox; DROP TABLE cheat_reports; DROP TABLE bans; DROP TABLE match_rewards; ALTER TABLE accounts DROP COLUMN hosting_blocked; DROP TABLE arena_standings; DROP TABLE arena_matches; DROP TABLE pending_vbucks_grants; ALTER TABLE cloud_files DROP COLUMN sha1; ALTER TABLE cloud_files DROP COLUMN sha256; PRAGMA user_version = 6');
  const upgraded = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => upgraded.close());
  assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, 20);
  assert.equal(upgraded.loginRecord('player').accountId, accountId);
  assert.equal(upgraded.ownershipStamp(accountId), stamp);
  assert.deepEqual(upgraded.pendingLockerGifts(accountId), gifts);
  assert.deepEqual(upgraded.gameProfile(accountId), { common_core: { vbucks: 700 } });
  assert.deepEqual(upgraded.pendingVbucksGrants(accountId), []);
  const grant = upgraded.grantVbucks('Player', 100);
  assert.deepEqual(store.pendingVbucksGrants(accountId), [grant]);
});

test('a version 7 base gives its saved game settings their hashes, so the game reads them again', t => {
  const { store, dir } = tempStore(t);
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const settings = crypto.randomBytes(5392);
  store.db.exec('DROP TABLE moderation_outbox; DROP TABLE cheat_reports; DROP TABLE bans; DROP TABLE match_rewards; ALTER TABLE accounts DROP COLUMN hosting_blocked; DROP TABLE arena_standings; DROP TABLE arena_matches; ALTER TABLE cloud_files DROP COLUMN sha1; ALTER TABLE cloud_files DROP COLUMN sha256; PRAGMA user_version = 7');
  store.db.prepare('INSERT INTO cloud_files (account_id, name, data, updated_at) VALUES (?, ?, ?, ?)').run(accountId, 'ClientSettings.Sav', settings, '2026-10-18T00:50:22.862Z');
  const upgraded = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => upgraded.close());
  assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, 20);
  assert.deepEqual(upgraded.cloudFiles(accountId), [{ name: 'ClientSettings.Sav', size: settings.length, sha1: crypto.createHash('sha1').update(settings).digest('hex'),
    sha256: crypto.createHash('sha256').update(settings).digest('hex'), updatedAt: '2026-10-18T00:50:22.862Z' }]);
  assert.deepEqual(upgraded.cloudFile(accountId, 'ClientSettings.Sav').data, settings);
});

test('HTTP: the profile is read and written with its revision', async t => {
  const { store, call, logs } = await startServer(t);
  const { token } = (await call('/v1/auth/register', { method: 'POST', body: { username: 'Player', password: 'secret123', invite: store.createInvite() } })).json;
  assert.equal((await call('/v1/me/profile')).status, 401);
  const empty = await call('/v1/me/profile', { token });
  assert.deepEqual([empty.status, empty.json, empty.headers.get('etag')], [200, { revision: 0, updatedAt: null, importedAt: null, profile: null }, '"0"']);
  // A real locker is far above the 16 KB of the other routes.
  const favorites = Array.from({ length: 4000 }, (_, i) => `AthenaDance:EID_Favorite_${i}`);
  const missing = await call('/v1/me/profile', { method: 'PUT', token, body: { profile: lockerDocument({ favorites }) } });
  assert.deepEqual([missing.status, missing.json.error], [428, 'revision_required']);
  const put = await call('/v1/me/profile', { method: 'PUT', token, headers: { 'If-Match': '"0"' }, body: { profile: lockerDocument({ favorites }) } });
  assert.deepEqual([put.status, put.json.revision, put.headers.get('etag'), put.json.profile.favorites.length], [200, 1, '"1"', 4000]);
  const stale = await call('/v1/me/profile', { method: 'PUT', token, headers: { 'If-Match': '0' }, body: { profile: lockerDocument() } });
  assert.deepEqual([stale.status, stale.json.error, stale.json.revision], [409, 'revision_conflict', 1]);
  assert.match(stale.json.message, /a changé ailleurs/);
  const invalid = await call('/v1/me/profile', { method: 'PUT', token, headers: { 'If-Match': '1' }, body: { profile: { locker: {} } } });
  assert.deepEqual([invalid.status, invalid.json.error], [400, 'invalid_profile']);
  const huge = await call('/v1/me/profile', { method: 'PUT', token, headers: { 'If-Match': '1' }, body: { profile: lockerDocument({ favorites: [...favorites, ...favorites, ...favorites, ...favorites, ...favorites] }) } });
  assert.equal(huge.status, 413);
  // The import of a local profile is gone: what an account owns is the admin's decision.
  assert.equal((await call('/v1/me/profile/import', { method: 'POST', token, headers: { 'If-Match': '"1"' }, body: { profile: lockerDocument() } })).status, 404);
  assert.equal((await call('/v1/me/profile', { method: 'DELETE', token })).status, 405);
  assert.deepEqual((await call('/v1/me/locker', { token })).json, { fullLocker: false, items: [] });
  store.grantItems('Player', ['AthenaPickaxe:Pickaxe_ID_138_Gnome']);
  store.setFullLocker('Player', true);
  assert.deepEqual((await call('/v1/me/locker', { token })).json, { fullLocker: true, items: ['AthenaPickaxe:Pickaxe_ID_138_Gnome'] });
  assert.equal((await call('/v1/me/locker')).status, 401);
  assert.ok(!logs.join('\n').includes('EID_Favorite'));
});

test('admin commands', async t => {
  const { store, dir } = tempStore(t);
  const lines = [];
  const admin = args => run(args, { store, print: line => lines.push(line), backupDir: path.join(dir, 'backups') });
  await admin(['invite', '3']);
  assert.equal(lines.length, 3);
  store.register({ username: 'Player', invite: lines[0], passwordHash: await hashPassword('secret123') });
  lines.length = 0;
  await admin(['reset-password', 'player']);
  const temporary = lines[0].split(' : ')[1];
  assert.match(temporary, /^[A-Za-z2-9]{16}$/);
  assert.equal(await verifyPassword(temporary, store.loginRecord('Player').passwordHash), true);
  await admin(['disable', 'Player']);
  assert.equal(store.loginRecord('Player').status, 'disabled');
  await admin(['enable', 'Player']);
  assert.equal(store.loginRecord('Player').status, 'active');
  await admin(['backup']);
  const backups = fs.readdirSync(path.join(dir, 'backups'));
  assert.equal(backups.length, 1);
  const copy = new AccountStore(path.join(dir, 'backups', backups[0]));
  assert.equal(copy.listAccounts()[0].username, 'Player');
  copy.close();
  const snapshot = path.join(dir, 'backups', backups[0]);
  assert.equal(fs.statSync(snapshot).mode & 0o777, 0o600);
  assert.throws(() => store.backup(snapshot), /existe déjà/);
  await assert.rejects(admin(['invite', '99']), /1 à 50/);
  await assert.rejects(admin(['disable', 'Ghost']), /introuvable/);
  await assert.rejects(admin(['explode']), /inconnue/);
});

test('admin V-Bucks: exact arguments and positive safe decimal amounts, with no changes on invalid commands', async t => {
  const { store } = tempStore(t);
  const player = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const nova = store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'h' });
  store.rename(player.accountId, 'Saturne_42');
  const lines = [], admin = args => run(args, { store, print: line => lines.push(line), catalog: null });
  for (const args of [[], ['Player'], ['Player', '100', 'extra']])
    await assert.rejects(admin(['vbucks', ...args]), /vbucks <compte> <montant>/);
  for (const amount of ['', '0', '00', '-1', '+100', '1.5', '100.0', '1e3', '0x100', '1_000', ' 100', '100 ', '100\n', 'NaN', 'Infinity', '9007199254740992'])
    await assert.rejects(admin(['vbucks', 'Player', amount]), /entier|montant/i);
  await assert.rejects(admin(['vbucks', 'Ghost', '100']), error => error.code === 'unknown_account');
  assert.deepEqual(store.pendingVbucksGrants(player.accountId), []);
  assert.deepEqual(store.pendingVbucksGrants(nova.accountId), []);
  assert.equal(lines.length, 0, 'rejected commands do not report a successful grant');
  for (const [name, amount] of [['PLAYER', '100'], [player.accountId, '000250'], ['saturne_42', String(Number.MAX_SAFE_INTEGER - 3350)]])
    await admin(['vbucks', name, amount]);
  assert.deepEqual(store.pendingVbucksGrants(player.accountId).map(grant => grant.amount).sort((a, b) => a - b), [100, 250, Number.MAX_SAFE_INTEGER - 3350]);
  assert.equal(lines.length, 3);
  for (const line of lines) assert.match(line, /V-Bucks/i);
  assert.deepEqual(store.pendingVbucksGrants(nova.accountId), [], 'the other account receives no credit');
  lines.length = 0;
  await admin(['help']);
  assert.match(lines[0], /vbucks <compte> <montant>/);
});

test('admin locker commands: full locker, give, take, search and reset', async t => {
  const { store } = tempStore(t);
  const { accountId } = store.register({ username: 'Nova', invite: store.createInvite(), passwordHash: 'h' });
  const catalog = ['AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', 'AthenaCharacter:CID_028_Athena_Commando_F', 'AthenaPickaxe:Pickaxe_ID_138_Gnome', 'AthenaGlider:DefaultGlider'];
  const lines = [];
  const admin = (args, options = { catalog }) => run(args, { store, print: line => lines.push(line), ...options });
  await admin(['give', 'nova', 'cid_434_athena_commando_f_stealthhonor', 'Pickaxe_ID_138_Gnome']);
  assert.deepEqual(store.locker(accountId).items, ['AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', 'AthenaPickaxe:Pickaxe_ID_138_Gnome']);
  await assert.rejects(admin(['give', 'Nova', 'StealthHonr']), /absent du build/);
  await assert.rejects(admin(['give', 'Nova', 'Stealth']), /Tu voulais peut-être : AthenaCharacter:CID_434/);
  await assert.rejects(admin(['give', 'Nova']), /au moins un objet/);
  // Without the catalog on the VPS, the type comes from the id's prefix.
  await admin(['give', 'Nova', 'EID_TakeTheL'], { catalog: null });
  await assert.rejects(admin(['give', 'Nova', 'Unknown_Thing'], { catalog: null }), /Objet inconnu/);
  assert.ok(store.locker(accountId).items.includes('AthenaDance:EID_TakeTheL'));
  await admin(['take', 'Nova', 'Pickaxe_ID_138_Gnome']);
  assert.ok(!store.locker(accountId).items.includes('AthenaPickaxe:Pickaxe_ID_138_Gnome'));
  lines.length = 0;
  await admin(['locker', 'Nova', 'full']);
  await admin(['locker', 'Nova']);
  assert.match(lines.join('\n'), /casier complet/);
  await admin(['locker', 'Nova', 'base']);
  lines.length = 0;
  await admin(['locker', 'Nova']);
  assert.match(lines[0], /objets de base \+ 2 objets donnés/);
  await assert.rejects(admin(['locker', 'Nova', 'tout']), /full ou base/);
  lines.length = 0;
  await admin(['search', 'commando', 'f']);
  assert.deepEqual(lines, ['AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', 'AthenaCharacter:CID_028_Athena_Commando_F']);
  await assert.rejects(admin(['search', 'x'], { catalog: null }), /relance deploy\.sh/);
  await admin(['locker', 'Nova', 'full']);
  lines.length = 0;
  await admin(['locker', 'nova', 'reset'], { catalog: null });
  assert.match(lines[0], /objets de base uniquement/);
  assert.deepEqual(store.locker(accountId), { fullLocker: false, items: [] });
  assert.deepEqual(store.pendingLockerGifts(accountId), []);
  await admin(['locker', 'Nova', 'reset']);
  await assert.rejects(admin(['locker', 'Ghost', 'reset']), /introuvable/);
  await assert.rejects(admin(['locker']), /full\|base\|reset/);
  lines.length = 0;
  await admin(['help']);
  assert.match(lines[0], /locker <compte> reset/);
});

test('launcher versions follow SemVer like the launcher’s updater', () => {
  const { compareLauncherVersions } = require('../Server/Multiplayer/client-version');
  assert.equal(compareLauncherVersions('1.3.0-arena.45', '1.3.0-arena.44'), 1);
  assert.equal(compareLauncherVersions('1.3.0-arena.9', '1.3.0-arena.44'), -1);
  assert.equal(compareLauncherVersions('1.3.0-arena.44', '1.3.0-arena.44'), 0);
  assert.equal(compareLauncherVersions('1.3.0', '1.3.0-arena.44'), 1);
  assert.equal(compareLauncherVersions('1.10.0-arena.1', '1.9.0-arena.99'), 1);
});

test('HTTP: signing in and starting Fortnite need the launcher and files of the live release', async t => {
  const { createVersionGate } = require('../Server/Multiplayer/client-version');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-versions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manifestPath = path.join(dir, 'manifest.json'), lines = [];
  let now = 0;
  const publish = (launcher, engine) => {
    fs.writeFileSync(manifestPath, JSON.stringify({ schema: 1, launcher: { version: launcher }, engine: { version: engine } }));
    now += 10000;
  };
  publish('1.3.0-arena.45', '2026.12.13.140322-2aae28b');
  const versionGate = createVersionGate({ manifestPath, clock: () => now, log: line => lines.push(line) });
  const { store, call } = await startServer(t, { versionGate });
  const login = (version, extra = {}) => call('/v1/auth/login', { method: 'POST', body: { username: 'Player', password: 'secret123' },
    headers: version ? { 'X-SaturnFN-Launcher': version, ...extra } : extra });
  const invite = store.createInvite();
  assert.equal((await call('/v1/auth/register', { method: 'POST', body: { username: 'Player', password: 'secret123', invite } })).status, 201);
  // A launcher without the header is arena.45, the last one that never sent it.
  assert.equal((await login(null)).status, 200);
  assert.equal((await login('1.3.0-arena.45')).status, 200);
  assert.deepEqual(lines, ['Versions exigées : launcher 1.3.0-arena.45, fichiers 2026.12.13.140322-2aae28b.']);

  publish('1.3.0-arena.46', '2026.12.14.120000-abcdef0');
  for (const outdated of [null, '1.3.0-arena.45', 'not-a-version']) {
    const refused = await login(outdated);
    assert.deepEqual([refused.status, refused.json.error], [426, 'outdated_launcher']);
    assert.match(refused.json.message, /mise à jour de SaturnFN est obligatoire \(1\.3\.0-arena\.46\)/);
    // Launchers before arena.47 cannot translate it: they get the English sentence too.
    assert.match(refused.json.message, / \/ A SaturnFN update is required \(1\.3\.0-arena\.46\)\. Click “Restart and install”/);
  }
  const signedIn = await login('1.3.0-arena.46');
  assert.equal(signedIn.status, 200);
  const register = await call('/v1/auth/register', { method: 'POST', body: { username: 'Late', password: 'secret123', invite: store.createInvite() } });
  assert.deepEqual([register.status, register.json.error], [426, 'outdated_launcher']);

  // Fortnite's login code: the launcher's files too, when it names them (a repository checkout names none).
  const exchange = headers => call('/v1/auth/exchange', { method: 'POST', token: signedIn.json.token, headers });
  assert.equal((await exchange({ 'X-SaturnFN-Launcher': '1.3.0-arena.45' })).json.error, 'outdated_launcher');
  const staleFiles = await exchange({ 'X-SaturnFN-Launcher': '1.3.0-arena.46', 'X-SaturnFN-Engine': '2026.12.13.140322-2aae28b' });
  assert.deepEqual([staleFiles.status, staleFiles.json.error], [426, 'outdated_engine']);
  assert.match(staleFiles.json.message, / \/ Your SaturnFN game files are out of date\./);
  // From arena.47 the launcher translates the French sentence itself.
  publish('1.3.0-arena.47', '2026.12.14.120000-abcdef0');
  const translating = await exchange({ 'X-SaturnFN-Launcher': '1.3.0-arena.47', 'X-SaturnFN-Engine': '2026.12.13.140322-2aae28b' });
  assert.equal(translating.json.message, 'Les fichiers du jeu SaturnFN ne sont pas à jour. Relance le launcher pour installer la mise à jour, puis réessaie.');
  publish('1.3.0-arena.46', '2026.12.14.120000-abcdef0');
  // Past the check, this test server has no game service.
  assert.equal((await exchange({ 'X-SaturnFN-Launcher': '1.3.0-arena.46', 'X-SaturnFN-Engine': '2026.12.14.120000-abcdef0' })).status, 503);
  assert.equal((await exchange({ 'X-SaturnFN-Launcher': '1.3.0-arena.47' })).status, 503);

  // Without a manifest nobody is refused.
  fs.rmSync(manifestPath); now += 10000;
  assert.equal((await login(null)).status, 200);
});

test('HTTP: the Linux match servers’ accounts are never refused for their version', async t => {
  const { createVersionGate } = require('../Server/Multiplayer/client-version');
  const { store, dir } = tempStore(t);
  const manifestPath = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ schema: 1, launcher: { version: '1.3.0-arena.46' }, engine: { version: '2026.12.14.120000-abcdef0' } }));
  const passwordHash = await hashPassword('secret123');
  const matchServer = store.register({ username: 'ExampleHost1', invite: store.createInvite(), passwordHash });
  store.register({ username: 'Player', invite: store.createInvite(), passwordHash });
  const server = createServer({ store, log: () => {}, versionGate: createVersionGate({ manifestPath, log: () => {} }), versionExempt: [matchServer.accountId] });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const login = username => fetch(`http://127.0.0.1:${server.address().port}/v1/auth/login`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'secret123' }) }).then(response => response.status);
  assert.equal(await login('ExampleHost1'), 200);
  assert.equal(await login('Player'), 426);
});

test('session rotation rolls back on failure and keeps independent hosts and legacy refresh working', t => {
  let time = Date.parse('2026-12-01T00:00:00Z');
  const { store } = tempStore(t, { clock: () => time });
  const { accountId } = store.register({ username: 'RotateTest', invite: store.createInvite(), passwordHash: 'h' });
  const host = store.createSession(accountId, 'host');
  const user = store.createSession(accountId, 'launcher', { renewable: true });
  const old = store.createSession(accountId, 'legacy', { scope: 'game' });
  store.db.prepare("UPDATE sessions SET device = 'Fortnite refresh' WHERE scope = 'game'").run();
  assert.equal(store.sessionAccount(old.token, ['game']), null);
  assert.equal(store.rotateSession(old.token, 'refresh', a => a.accountId), accountId);
  assert.equal(store.rotateSession(old.token, 'refresh', () => true), null);
  assert.throws(() => store.rotateSession(user.token, 'launcher', () => {
    store.createSession(accountId);
    throw new Error('simulated failure');
  }), /simulated failure/);
  assert.equal(store.sessionAccount(user.token).accountId, accountId);
  time += 7 * 86400000;
  assert.equal(store.rotateSession(user.token, 'launcher', () => true), null);
  assert.equal(store.sessionAccount(host.token).accountId, accountId);
});
