'use strict';
// Participants independently observe their shared match; the VPS requires two recent eligible observers before a ban.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AccountStore } = require('../Server/Multiplayer/store');
const { MatchCoordinator, MatchError } = require('../Server/Multiplayer/matchmaking');
const { readConfig } = require('../Server/Multiplayer/server');
const { run } = require('../Server/Multiplayer/admin');
const { parseReport, decide, banStatus, embed, createDiscordNotifier } = require('../Server/Multiplayer/anti-cheat');

const BUCKET = '14190742:0:EU:playlist_defaultsolo';
const SKIN = 'AthenaCharacter:CID_Test';
const athena = { stats: { attributes: { favorite_character: SKIN } }, items: { [SKIN]: { templateId: SKIN, attributes: {} } } };
const DAY = 86400000;
const WEBHOOK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ';

/** The game's matchmaking WebSocket, server end: only what the coordinator writes to it. */
class GameSocket extends EventEmitter {
  constructor() { super(); this.messages = []; this.destroyed = false; this.writableEnded = false; }
  setNoDelay() {}
  write(data) {
    if (typeof data === 'string') return true;
    const length = data[1] & 127, offset = length < 126 ? 2 : length === 126 ? 4 : 10;
    if ((data[0] & 15) === 1 && !['pong', 'PONG'].includes(data.subarray(offset).toString())) this.messages.push(JSON.parse(data.subarray(offset).toString()));
    return true;
  }
  end() { if (!this.writableEnded) { this.writableEnded = true; setImmediate(() => this.emit('close')); } }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close'); } }
}

function tempStore(t, clock) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-anti-cheat-'));
  const store = new AccountStore(path.join(dir, 'saturnfn.db'), { clock });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return store;
}

/** Real accounts and base on a mocked clock; `match(n)` runs an n-player match hosted by its first player. */
function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-10-22T10:00:00.000Z') });
  const store = tempStore(t, () => Date.now()), logs = [], removedPeers = [], rewards = [];
  const relay = { create: (matchId, hostId, ids) => new Map(ids.map((id, index) => [id, { token: `t${index}`, peerId: index, role: id === hostId ? 'host' : 'guest' }])),
    ready: () => true, remove() {}, removePeer: id => removedPeers.push(id), close() {}, upgrade: () => false };
  const coordinator = new MatchCoordinator({ store, relay, log: line => logs.push(line), queueWaitMs: 40,
    profiles: { get: account => ({ data: { athena }, recordMatchTime: () => 0, recordLateGameResult: () => 0, recordMatchPlayed: () => 100, recordMatchRewards: (...args) => { rewards.push([account.accountId, ...args]); return 0; } }),
      forget() {} }, ...options });
  t.after(() => coordinator.close());
  let count = 0;
  const player = (latencyMs = 40) => {
    const account = store.register({ username: `Player${++count}`, invite: store.createInvite(), passwordHash: 'h' }), events = [];
    coordinator.connectAgent(account, event => events.push(event), { nativeConfig: true, multiplayer: true, reassignment: true });
    coordinator.registerNetwork(account, { latencyMs, jitterMs: 0, cores: 8, memoryMb: 16384 }, `203.0.113.${count}`);
    return { account, events };
  };
  const queue = entry => {
    const response = coordinator.ticket(entry.account, new URL(`http://saturnfn.test/ticket?bucketId=${BUCKET}&player.platform=Mac`), 'https://saturnfn.test');
    entry.job = coordinator.active.get(entry.account.accountId);
    const url = new URL(response.serviceUrl);
    coordinator.upgrade({ url: url.pathname + url.search, headers: { 'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'), 'sec-websocket-version': '13' } },
      new GameSocket(), Buffer.alloc(0));
    return entry;
  };
  const step = (entry, state, extra = {}) => coordinator.hostEvent(entry.account, { job: entry.job.id, state, ...extra });
  /** A running match: the first player hosts (best latency), the others join through the relay. */
  const match = players => {
    const [host, ...guests] = [player(1), ...Array.from({ length: players - 1 }, () => player())].map(queue);
    t.mock.timers.tick(40);
    step(host, 'ready');
    guests.forEach((guest, index) => step(guest, 'ready', { address: '127.0.0.1', port: 22001 + index }));
    step(host, 'travelling'); step(host, 'running');
    for (const member of [host, ...guests]) coordinator.joined(member.account, member.job.sessionId);
    assert.equal(host.job.state, 'running');
    return { host, guests };
  };
  const report = (host, accused, check, verdict = 'cheat', extra = {}) =>
    step(host, 'anticheat', { account: accused.account.accountId, check, verdict, detail: 'test', evidence: { heightCm: 812.345 }, ...extra });
  return { store, coordinator, logs, removedPeers, rewards, player, queue, step, match, report };
}

const cancelled = entry => entry.events.some(event => event.type === 'match.cancel' && event.job === entry.job.id);

test('reports are checked field by field, and automatic bans require independent corroboration', () => {
  const account = 'a'.repeat(32);
  assert.deepEqual(parseReport({ account, check: 'fly', verdict: 'cheat', detail: ' en\u2028l’air\n 6 s ', evidence: { heightCm: 812.345, bad: 'x', NaNValue: NaN } }),
    { account, check: 'fly', verdict: 'cheat', detail: 'en l’air 6 s', evidence: { heightCm: 812.35 } });
  for (const bad of [{ account: 'A'.repeat(32), check: 'fly', verdict: 'cheat' }, { account, check: 'wallhack', verdict: 'cheat' },
    { account, check: 'fly', verdict: 'ban' }, { account, check: 'fly', verdict: 'cheat', evidence: [1] }])
    assert.throws(() => parseReport(bad));
  const quiet = { selfReport: false, reporterBlocked: false, reporterBansToday: 0, alreadyBanned: false };
  for (const check of ['fly', 'speed', 'teleport']) {
    assert.deepEqual(decide({ check, verdict: 'cheat' }, quiet), { action: 'review', why: 'awaiting_confirmation' });
    assert.deepEqual(decide({ check, verdict: 'cheat' }, { ...quiet, confirmations: 2 }), { action: 'ban', why: 'confirmed' });
  }
  assert.deepEqual(decide({ check: 'fly', verdict: 'suspect' }, quiet), { action: 'review', why: 'suspicion' });
  assert.deepEqual(decide({ check: 'aim_lock', verdict: 'cheat' }, quiet), { action: 'review', why: 'needs_human' });
  assert.deepEqual(decide({ check: 'aim_lock', verdict: 'cheat' }, { ...quiet, autoBanAim: true }), { action: 'review', why: 'awaiting_confirmation' });
  assert.deepEqual(decide({ check: 'aim_lock', verdict: 'cheat' }, { ...quiet, autoBanAim: true, confirmations: 2 }), { action: 'ban', why: 'confirmed' });
  assert.deepEqual(decide({ check: 'fly', verdict: 'cheat' }, { ...quiet, reporterBansToday: 3 }), { action: 'review', why: 'host_quota' });
  assert.deepEqual(decide({ check: 'fly', verdict: 'cheat' }, { ...quiet, reporterBansToday: 3, selfReport: true, confirmations: 2 }), { action: 'review', why: 'self' });
  assert.deepEqual(decide({ check: 'fly', verdict: 'cheat' }, { ...quiet, reporterBlocked: true }), { action: 'review', why: 'host_blocked' });
  assert.deepEqual(decide({ check: 'fly', verdict: 'cheat' }, { ...quiet, alreadyBanned: true }), { action: 'ignore', why: 'already_banned' });
});

test('the ban status is the McpBanInfo the 13.40 ban screen reads', () => {
  const createdAt = Date.parse('2026-10-22T10:00:00.000Z');
  assert.deepEqual(banStatus(null), {});
  assert.deepEqual(banStatus({ reason: 'fly', source: 'anticheat', createdAt, expiresAt: createdAt + 30 * DAY }), {
    bRequiresUserAck: true, banReasons: ['Exploiting'], bBanHasStarted: true, banStartTimeUtc: '2026-10-22T10:00:00.000Z', banDurationDays: 30,
    additionalInfo: 'Triche détectée par SaturnFN Anti-Cheat : Vol (fly).', exploitProgramName: 'SaturnFN Anti-Cheat', competitiveBanReason: 'None' });
  assert.equal(banStatus({ reason: 'insultes', source: 'admin', createdAt, expiresAt: null }).banDurationDays, 36500);
});

test('two observers confirming a guest bans it for 30 days and removes it from the match', t => {
  const { store, coordinator, removedPeers, match, report, logs } = setup(t);
  const { host, guests: [cheater, honest] } = match(3);
  assert.equal(report(host, cheater, 'fly'), true);
  assert.equal(store.activeBan(cheater.account.accountId), null, 'the host alone cannot ban');
  assert.equal(report(host, cheater, 'fly'), true, 'a retry does not confirm itself');
  assert.equal(store.cheatReports(7).length, 1);
  assert.equal(report(honest, cheater, 'fly'), true);
  const ban = store.activeBan(cheater.account.accountId);
  assert.equal(ban.source, 'anticheat'); assert.equal(ban.reason, 'fly'); assert.equal(ban.reporterId, honest.account.accountId);
  assert.equal(ban.expiresAt - ban.createdAt, 30 * DAY);
  assert.ok(cancelled(cheater), 'the cheater’s launcher stops its game'); assert.ok(removedPeers.includes(cheater.job.id), 'and its relay is cut');
  assert.ok(!cancelled(host) && !cancelled(honest), 'the others keep playing');
  assert.equal(coordinator.active.get(host.account.accountId), host.job);
  const [pending, event, ...more] = store.pendingModeration();
  assert.deepEqual(more, []); assert.equal(pending.payload.why, 'awaiting_confirmation');
  assert.equal(event.kind, 'anticheat');
  assert.deepEqual({ ...event.payload, time: undefined, matchId: undefined }, { accountId: cheater.account.accountId, displayName: 'Player2', check: 'fly',
    verdict: 'cheat', detail: 'test', evidence: { heightCm: 812.35 }, mode: 'solo', hostName: 'Player3', self: false, confirmations: 2, banned: true,
    expiresAt: ban.expiresAt, days: 30, time: undefined, matchId: undefined });
  assert.ok(logs.some(line => /event=anticheat check=fly verdict=cheat action=ban why=confirmed/.test(line)));
  assert.deepEqual(new Set(ban.details.reporterIds), new Set([host.account.accountId, honest.account.accountId]));
  // The banned guest has left the match: the same report again changes nothing.
  assert.equal(report(host, cheater, 'fly'), false);
  assert.equal(store.pendingModeration().length, 2);
  // A banned account cannot search again: the game shows why.
  assert.throws(() => coordinator.ticket(cheater.account, new URL(`http://x/t?bucketId=${BUCKET}&player.platform=Mac`), 'https://saturnfn.test'),
    error => error instanceof MatchError && error.status === 403 &&
      /banni jusqu’au 21\/11\/2026\. Triche détectée par SaturnFN Anti-Cheat : Vol \(fly\)\./.test(error.message));
});

test('only joined participants report about their running match; aim statistics wait for the admin', t => {
  const { store, coordinator, match, report, step, player } = setup(t);
  const { host, guests: [guest, other] } = match(3);
  const outsider = player();
  guest.job.joined = false;
  assert.equal(report(guest, host, 'fly'), false, 'a reserved guest that has not joined cannot report');
  assert.equal(report(host, guest, 'fly'), false, 'nor can a reserved guest be accused before joining');
  guest.job.joined = true;
  assert.equal(coordinator.hostEvent(guest.account, { job: 'old-job', state: 'anticheat', account: host.account.accountId, check: 'fly', verdict: 'cheat' }), false);
  assert.equal(step(host, 'anticheat', { account: outsider.account.accountId, check: 'fly', verdict: 'cheat' }), false, 'nor a host about another match');
  assert.throws(() => step(host, 'anticheat', { account: guest.account.accountId, check: 'god', verdict: 'cheat' }), /Détection inconnue/);
  assert.equal(report(host, guest, 'aim_lock'), true);
  assert.equal(report(host, other, 'speed', 'suspect'), true);
  assert.equal(report(host, other, 'speed', 'suspect'), true, 'acknowledged, but sent only once');
  assert.equal(store.activeBan(guest.account.accountId), null); assert.equal(store.activeBan(other.account.accountId), null);
  assert.ok(!cancelled(guest) && !cancelled(other));
  assert.deepEqual(store.pendingModeration().map(event => [event.payload.check, event.payload.banned, event.payload.why]),
    [['aim_lock', false, 'needs_human'], ['speed', false, 'suspicion']]);
  assert.deepEqual(store.cheatReports(7).map(entry => [entry.accused, entry.check, entry.action]).sort(),
    [['Player2', 'aim_lock', 'review'], ['Player3', 'speed', 'review']]);
});

test('an exempt account is never reported, banned or sent to Discord, even when confirmed', t => {
  const { store, coordinator, match, report, logs } = setup(t);
  const { host, guests: [admin, honest] } = match(3);
  coordinator.anticheatExempt.add(admin.account.accountId);
  assert.equal(report(host, admin, 'fly'), true, 'acknowledged so the host stops resending it');
  assert.equal(report(honest, admin, 'fly'), true);
  assert.equal(report(admin, admin, 'speed'), true);
  assert.equal(store.activeBan(admin.account.accountId), null);
  assert.ok(!cancelled(admin));
  assert.deepEqual(store.cheatReports(7), []); assert.deepEqual(store.pendingModeration(), []);
  assert.ok(logs.some(line => /event=anticheat check=fly verdict=cheat action=ignore why=exempt/.test(line)));
  // The exemption is the accused's only: the admin's own observations of others still count.
  assert.equal(report(admin, honest, 'fly'), true);
  assert.equal(store.cheatReports(7).length, 1);
});

test('two guests can independently confirm the host; the host cannot confirm its own report', t => {
  const { store, coordinator, match, report } = setup(t);
  const { host, guests: [first, second] } = match(3);
  report(host, host, 'fly');
  assert.equal(store.activeBan(host.account.accountId), null);
  assert.equal(store.pendingModeration().at(-1).payload.why, 'self');
  report(first, host, 'fly');
  assert.equal(store.activeBan(host.account.accountId), null, 'the self-report does not provide another vote');
  report(second, host, 'fly');
  const ban = store.activeBan(host.account.accountId);
  assert.ok(ban);
  assert.deepEqual(new Set(ban.details.reporterIds), new Set([first.account.accountId, second.account.accountId]));
  assert.ok([host, first, second].every(cancelled));
  assert.equal(coordinator.active.size, 0);
});

test('a two-player match has no independent quorum and leaves accusations for review', t => {
  const { store, match, report } = setup(t);
  const { host, guests: [guest] } = match(2);
  for (let retry = 0; retry < 4; retry++) report(host, guest, 'speed');
  report(guest, guest, 'speed');
  report(guest, host, 'speed');
  assert.equal(store.activeBan(host.account.accountId), null);
  assert.equal(store.activeBan(guest.account.accountId), null);
  assert.equal(store.cheatReports(7).length, 3, 'retries from one account are not new votes');
  assert.ok(store.pendingModeration().every(event => !event.payload.banned));
});

test('confirmations expire after 30 seconds and only a fresh observation can restore quorum', t => {
  const { store, match, report } = setup(t);
  const { host, guests: [accused, observer] } = match(3);
  report(host, accused, 'speed');
  t.mock.timers.tick(30001);
  report(observer, accused, 'speed');
  assert.equal(store.activeBan(accused.account.accountId), null, 'the old host observation has expired');
  assert.equal(store.pendingModeration().at(-1).payload.confirmations, 1);
  report(host, accused, 'speed');
  assert.ok(store.activeBan(accused.account.accountId));
  assert.equal(store.cheatReports(7).length, 3);
});

test('a different check or a suspicion cannot corroborate a movement cheat', t => {
  const { store, match, report } = setup(t);
  const { host, guests: [accused, first, second] } = match(4);
  report(host, accused, 'speed');
  report(first, accused, 'teleport');
  report(second, accused, 'speed', 'suspect');
  assert.equal(store.activeBan(accused.account.accountId), null);
  report(second, accused, 'speed');
  assert.ok(store.activeBan(accused.account.accountId));
});

test('blocked and departed observers do not contribute confirmations', t => {
  const { store, coordinator, match, report } = setup(t);
  const { host, guests: [accused, blocked, departed] } = match(4);
  store.setHosting(blocked.account.username, false);
  report(blocked, accused, 'speed');
  assert.equal(store.pendingModeration().at(-1).payload.why, 'host_blocked');
  report(departed, accused, 'speed');
  coordinator.finish(departed.job);
  assert.equal(report(departed, accused, 'speed'), false);
  report(host, accused, 'speed');
  assert.equal(store.activeBan(accused.account.accountId), null);
  assert.equal(store.pendingModeration().at(-1).payload.confirmations, 1);
});

test('both confirming observers contribute to the daily ban quota', t => {
  const { store, match, report } = setup(t);
  const { host, guests } = match(6);
  for (const guest of guests.slice(0, 4)) { report(host, guest, 'teleport'); report(guests[4], guest, 'teleport'); }
  assert.deepEqual(guests.map(guest => Boolean(store.activeBan(guest.account.accountId))), [true, true, true, false, false]);
  assert.equal(store.pendingModeration(10).at(-1).payload.why, 'host_quota');
  assert.equal(store.reporterBansToday(host.account.accountId), 3);
  assert.equal(store.reporterBansToday(guests[4].account.accountId), 3);
  assert.ok(!cancelled(host) && !cancelled(guests[4]));
});

test('a banned host earns nothing for its match, and an admin ban removes players within the service’s next pass', t => {
  const { store, coordinator, match, step, rewards } = setup(t);
  const { host, guests: [guest] } = match(2);
  store.ban(host.account.accountId, { days: 30, reason: 'test', source: 'admin' });
  t.mock.timers.tick(10 * 60000);
  coordinator.payRewards(host.job, { kills: 3, victory: false });
  assert.deepEqual(rewards.at(-1).slice(2), [{ kills: 0, victory: false, xp: 0, xpKills: 0, xpVictory: false }]);
  assert.deepEqual(JSON.parse(store.db.prepare('SELECT flags FROM match_rewards').get().flags), ['banned']);
  coordinator.enforceBans();
  assert.ok(cancelled(host) && cancelled(guest));
  assert.equal(coordinator.active.size, 0, 'the whole match ended with its host');
  assert.equal(step(host, 'ended'), false);
});

test('a ban ends on time or on unban, and changes the game profile stamp each time', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-22T10:00:00.000Z') });
  const store = tempStore(t, () => Date.now());
  const account = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' }), id = account.accountId;
  const free = store.ownershipStamp(id);
  const ban = store.ban(id, { days: 2, reason: 'fly', source: 'anticheat' });
  assert.equal(store.activeBan(id).banId, ban.banId);
  assert.notEqual(store.ownershipStamp(id), free);
  // A permanent ban outranks a temporary one; unban lifts both.
  const perm = store.ban(id, { days: null, reason: 'récidive', source: 'admin' });
  assert.equal(store.activeBan(id).banId, perm.banId);
  assert.equal(store.unban(id), 2);
  assert.equal(store.activeBan(id), null); assert.equal(store.ownershipStamp(id), free);
  store.ban(id, { days: 1, reason: 'fly', source: 'anticheat' });
  t.mock.timers.tick(DAY + 1);
  assert.equal(store.activeBan(id), null, 'a ban ends by itself');
  assert.equal(store.unban(id), 0);
  assert.deepEqual([...store.bannedAmong([id])], []);
  assert.throws(() => store.ban(id, { days: 0, reason: 'x', source: 'admin' }), /Durée/);
});

test('saturnfn-admin bans, unbans and lists bans and anti-cheat reports', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-22T10:00:00.000Z') });
  const store = tempStore(t, () => Date.now()), lines = [];
  const print = line => lines.push(line), admin = args => run(args, { store, print, catalog: null });
  const account = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  store.rename(account.accountId, 'Pseudo_1');
  await admin(['ban', 'Pseudo_1']);
  assert.match(lines[0], /^Player \(pseudo Pseudo_1\) : banni jusqu’au 21\/11\/2026 11:00\.$/);
  assert.equal(store.activeBan(account.accountId).reason, 'triche');
  await admin(['ban', 'player', 'perm', 'aimbot', 'avoué']);
  assert.equal(store.activeBan(account.accountId).expiresAt, null);
  lines.length = 0; await admin(['bans']);
  assert.equal(lines.length, 3); assert.match(lines[1], /définitif, admin : aimbot avoué/);
  lines.length = 0; await admin(['unban', account.accountId]);
  assert.deepEqual(lines, ['Player (pseudo Pseudo_1) : débanni, peut rejouer tout de suite.']);
  lines.length = 0; await admin(['bans', 'all']);
  assert.ok(lines.slice(1).every(line => /levé le/.test(line)));
  assert.deepEqual(store.pendingModeration().map(event => [event.kind, event.payload.reason, event.payload.days]),
    [['ban', 'triche', 30], ['ban', 'aimbot avoué', null], ['unban', 'levé par l’admin', undefined]]);
  lines.length = 0; await admin(['unban', 'Player']);
  assert.deepEqual(lines, ['Player n’avait pas de ban en cours.']);
  for (const bad of [['ban'], ['ban', 'Player', '0'], ['ban', 'Player', 'forever'], ['ban', 'Personne'], ['cheats', '91'], ['bans', 'old']])
    await assert.rejects(admin(bad));
  store.recordCheatReport({ matchId: 'f'.repeat(32), reporterId: account.accountId, accusedId: account.accountId, check: 'fly', verdict: 'cheat',
    action: 'ban', details: { detail: 'en l’air 6 s', evidence: { heightCm: 812 } } });
  lines.length = 0; await admin(['cheats']);
  assert.match(lines[1], /Player : Vol \(fly\), triche signalée par son propre Mac → banni \(partie ffffffff\)/);
  assert.equal(lines[2], '    en l’air 6 s · heightCm=812');
});

test('moderation events reach the Discord webhook once, as embeds that mention nobody, after Discord’s rate limit', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-22T10:00:00.000Z') });
  const store = tempStore(t, () => Date.now()), sent = [];
  const account = store.register({ username: 'Some_one', invite: store.createInvite(), passwordHash: 'h' });
  let status = 429;
  const fetchImpl = async (url, options) => {
    sent.push({ url, body: JSON.parse(options.body) });
    const reply = status; status = 204;
    return { status: reply, json: async () => ({ retry_after: 2 }), arrayBuffer: async () => new ArrayBuffer(0) };
  };
  assert.throws(() => createDiscordNotifier({ url: 'https://example.com/api/webhooks/1/x', store }), /SATURNFN_DISCORD_WEBHOOK invalide/);
  const off = createDiscordNotifier({ url: null, store, fetchImpl });
  store.queueModeration('anticheat', { accountId: account.accountId, displayName: 'Some_one', check: 'speed', verdict: 'cheat', evidence: { speed: 2400 },
    matchId: 'a'.repeat(32), mode: 'duo', hostName: 'Host', self: false, banned: true, expiresAt: Date.now() + 30 * DAY, days: 30 });
  await off.flush();
  assert.equal(sent.length, 0, 'without a webhook nothing leaves the VPS');
  const discord = createDiscordNotifier({ url: WEBHOOK, store, fetchImpl, log: () => {} });
  await discord.flush();
  assert.equal(sent.length, 1); assert.equal(store.pendingModeration().length, 1, 'rate limited: kept');
  await discord.flush();
  assert.equal(sent.length, 1, 'waits retry_after');
  t.mock.timers.tick(2000);
  await discord.flush(); await discord.flush();
  assert.equal(sent.length, 2); assert.equal(store.pendingModeration().length, 0);
  const { url, body } = sent[1];
  assert.equal(url, `${WEBHOOK}?wait=true`);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  const [card] = body.embeds;
  assert.equal(card.title, '🚫 Tricheur banni');
  assert.deepEqual(card.fields.map(field => field.name), ['Joueur', 'Détection', 'Verdict de l’observateur', 'Partie', 'Signalé par', 'Mesures', 'Sanction']);
  assert.equal(card.fields[0].value, `Some\\_one (\`${account.accountId}\`)`);
  assert.match(card.fields.at(-1).value, /^Ban de 30 jours, jusqu’au <t:\d+:F>$/);
  assert.equal(embed('unban', { accountId: account.accountId, displayName: 'x', reason: 'levé', time: Date.now() }).title, '✅ Joueur débanni');
  assert.equal(embed('anticheat', { accountId: account.accountId, displayName: 'x', check: 'aim_snap', verdict: 'cheat', why: 'needs_human', time: Date.now() })
    .fields.at(-1).value, 'détection de visée : à vérifier par un humain');
});

test('the webhook and sanctions come from the service environment', () => {
  assert.equal(readConfig({}).discordWebhook, null);
  assert.deepEqual(readConfig({}).anticheat, { banDays: 30, hostBansPerDay: 3, autoBanAim: false, anticheatExempt: [] });
  assert.equal(readConfig({ SATURNFN_DISCORD_WEBHOOK: WEBHOOK }).discordWebhook, WEBHOOK);
  assert.deepEqual(readConfig({ SATURNFN_ANTICHEAT_BAN_DAYS: '7', SATURNFN_ANTICHEAT_HOST_BANS: '0', SATURNFN_ANTICHEAT_AIM_BANS: '1',
    SATURNFN_ANTICHEAT_EXEMPT: ` ${'a'.repeat(32)},${'b'.repeat(32)} ` }).anticheat,
    { banDays: 7, hostBansPerDay: 0, autoBanAim: true, anticheatExempt: ['a'.repeat(32), 'b'.repeat(32)] });
  for (const env of [{ SATURNFN_DISCORD_WEBHOOK: 'http://discord.com/api/webhooks/1/x' }, { SATURNFN_ANTICHEAT_BAN_DAYS: '0' },
    { SATURNFN_ANTICHEAT_BAN_DAYS: '30j' }, { SATURNFN_ANTICHEAT_HOST_BANS: '101' }, { SATURNFN_ANTICHEAT_EXEMPT: 'player' }])
    assert.throws(() => readConfig(env));
});
