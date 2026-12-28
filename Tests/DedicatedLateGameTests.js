'use strict';
// Linux match servers (SATURNFN_DEDICATED_HOSTS) hosting LateGame Arena: the whole path through the coordinator, with a real store.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { MatchCoordinator, loadReservation } = require('../Server/Multiplayer/matchmaking');
const { AccountStore } = require('../Server/Multiplayer/store');
const { RelayHub, MAX_PEERS } = require('../Server/Multiplayer/relay');
const { createLateGame } = require('../Server/Multiplayer/lategame-manager');
const SETTINGS = JSON.parse(fs.readFileSync(path.join(__dirname, '../Server/Multiplayer/lategame-settings.json'), 'utf8'));
/** LateGame with the queue's per-join wait replaced (0: the match starts when the 40 ms window closes). */
const lateGameWith = queue => createLateGame({ log() {}, settings: { ...SETTINGS, queue: { ...SETTINGS.queue, ...queue } } });

class GameSocket extends EventEmitter {
  constructor() { super(); this.destroyed = false; this.writableEnded = false; this.frames = []; }
  setNoDelay() {}
  write(data) { this.frames.push(data); return true; }
  end() { if (!this.writableEnded) { this.writableEnded = true; setImmediate(() => this.emit('close')); } }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close'); } }
}
const SKIN = 'AthenaCharacter:CID_Test';
const athena = { stats: { attributes: { favorite_character: SKIN } }, items: { [SKIN]: { templateId: SKIN, attributes: {} } } };
const SOLO = '14190742:0:EU:Playlist_Showdown_Solo', DUO = '14190742:0:EU:Playlist_Showdown_Duos', BR = '14190742:0:EU:Playlist_DefaultSolo';
const AGENT = { nativeConfig: true, multiplayer: true, reassignment: true, arena: true, lateGame: true, lateGameDuo: true };

/** The last queue status a game received (its estimated wait and the players it waits for). */
function lastStatus(socket) {
  for (const data of [...socket.frames].reverse()) {
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const length = buffer[1] & 127, offset = length === 126 ? 4 : 2;
    try {
      const message = JSON.parse(buffer.subarray(offset).toString());
      if (message.name === 'StatusUpdate' && message.payload.state === 'Queued') return message.payload;
    } catch { /* a control frame */ }
  }
  return null;
}

/** Every matchmaking status a game received, in order. */
function statusStates(socket) {
  const states = [];
  for (const data of socket.frames) {
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const length = buffer[1] & 127, offset = length === 126 ? 4 : 2;
    try {
      const message = JSON.parse(buffer.subarray(offset).toString());
      if (message.name === 'StatusUpdate') states.push(message.payload.state);
    } catch { /* a control frame */ }
  }
  return states;
}

function world(t, { servers = 1, options = {}, joinWaitSeconds = 0, formats = null } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-dedicated-')), store = new AccountStore(path.join(dir, 'test.db'));
  const disputes = [], moderation = [], logs = [];
  let next = 0, lastPeer = 50;
  const register = name => store.register({ username: `${name}${++next}`, invite: store.createInvite(), passwordHash: 'test' });
  const serverAccounts = Array.from({ length: servers }, () => register('Server'));
  const relay = { create: (matchId, hostId, ids) => new Map([hostId, ...ids.filter(entry => entry !== hostId)].map((entry, index) =>
    [entry, { token: `t${index}`, peerId: index, role: entry === hostId ? 'host' : 'guest' }])),
    add: () => ({ token: 'late', peerId: ++lastPeer, role: 'guest' }),
    ready: () => true, remove() {}, removePeer() {}, close() {}, upgrade: () => false };
  const coordinator = new MatchCoordinator({ profiles: { get: () => ({ data: { athena }, recordMatchTime: () => 0, recordLateGameResult: () => 0, recordMatchPlayed: () => 0 }), forget() {} },
    store, relay, log: line => logs.push(line), queueWaitMs: 40, lateGame: lateGameWith({ joinWaitSeconds }),
    dedicatedHosts: serverAccounts.map((entry, index) => formats ? { accountId: entry.accountId, format: formats[index] } : entry.accountId),
    onLateGameDisputed: dispute => disputes.push(dispute), onLateGameModeration: event => moderation.push(event), ...options });
  t.after(() => { coordinator.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const connect = (accountId, displayName, agent = AGENT) => {
    const account = { accountId, displayName }, events = [];
    coordinator.connectAgent(account, event => events.push(event), agent);
    coordinator.registerNetwork(account, { latencyMs: 40, jitterMs: 2, cores: 8, memoryMb: 16384 }, '203.0.113.1');
    return { account, events };
  };
  const player = (agent = AGENT) => { const { accountId } = register('Player'); return connect(accountId, `Player${next}`, agent); };
  const server = (index = 0, agent = AGENT) => connect(serverAccounts[index].accountId, `Server${index + 1}`, agent);
  const queue = (entry, bucket = SOLO) => {
    const response = coordinator.ticket(entry.account, new URL(`http://saturnfn.test/ticket?bucketId=${bucket}&player.platform=Mac`), 'https://saturnfn.test');
    entry.job = coordinator.active.get(entry.account.accountId);
    assert.equal(coordinator.upgrade({ url: new URL(response.serviceUrl).pathname + new URL(response.serviceUrl).search,
      headers: { 'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'), 'sec-websocket-version': '13' } }, entry.socket = new GameSocket(), Buffer.alloc(0)), true);
    return entry;
  };
  const step = (entry, state, extra = {}) => coordinator.hostEvent(entry.account, { job: entry.job.id, state, ...extra });
  const startOf = entry => entry.events.findLast(event => event.type === 'match.start');
  /** Everyone prepares, the server travels and listens, the players are told to play. */
  const prepare = (host, players) => {
    step(host, 'ready');
    for (const [index, guest] of players.entries()) step(guest, 'ready', { address: '127.0.0.1', port: 22100 + index });
    step(host, 'travelling'); step(host, 'listening');
  };
  /** The server prepares, travels and runs; every player joins. */
  const run = (host, players) => {
    prepare(host, players);
    for (const entry of [host, ...players]) coordinator.joined(entry.account, host.job.sessionId);
    step(host, 'running');
  };
  return { coordinator, store, player, server, queue, step, startOf, prepare, run, disputes, moderation, logs, advance: ms => t.mock.timers.tick(ms) };
}

test('without a connected server, LateGame refuses its tickets and the other modes are untouched', t => {
  const { player, queue } = world(t);
  assert.throws(() => queue(player()), /hors ligne/);
  assert.ok(queue(player(), BR).job);
});

test('a server parks whatever its game searched, and the next two players play on it', t => {
  const { coordinator, player, server, queue, startOf, run, advance } = world(t);
  const host = queue(server(), BR);
  assert.equal(host.job.state, 'parked');
  assert.equal(coordinator.dedicatedPool.size, 1);
  const players = [queue(player()), queue(player())];
  advance(40);
  const start = startOf(host);
  assert.equal(start.mode, 'lategame_solo');
  assert.deepEqual(start.multiplayer, { role: 'host', maxPlayers: 2, port: 7777, dedicated: true, relay: start.multiplayer.relay });
  assert.equal(start.multiplayer.relay.peerId, 0);
  // The plan and the lockers are the players' only; the server is reserved to watch.
  const ids = players.map(entry => entry.account.accountId);
  assert.deepEqual(start.nativeConfig.lategame.players.map(entry => entry.accountId).sort(), [...ids].sort());
  assert.deepEqual(start.nativeConfig.players.map(entry => entry.accountId).sort(), [...ids].sort());
  assert.deepEqual([...start.nativeConfig.reservedPlayers].sort(), [...ids, host.account.accountId].sort());
  assert.deepEqual(players.map(entry => startOf(entry).multiplayer.relay.peerId).sort(), [1, 2]);
  assert.equal(startOf(players[0]).multiplayer.maxPlayers, 2);
  run(host, players);
  assert.equal(host.job.group.running, true);
  assert.equal(host.job.group.arenaStarted, true);
  assert.deepEqual([...host.job.group.arenaRoster].sort(), [...ids].sort());
  assert.equal(coordinator.liveCounts().matches, 1);
});

test('a dedicated server supplies a fresh replay each match and can never be a reporter or a target', t => {
  const { coordinator, player, server, queue, step, run, advance, store } = world(t);
  const host = server(), a = player(), b = player();
  const begin = () => {
    queue(host, BR); queue(a); queue(b); advance(40);
    run(host, [a, b]);
  };
  begin();
  const first = host.job, reported = b.account.accountId;
  const event = { at: 0, rows: [[reported, 2, 3, 4, 5, 6, 90, 45, 2, 0, 3]] };
  assert.ok(step(host, 'replay', event));
  const report = (from, to) => coordinator.reportPlayer(from.account, to.account.accountId, { Reason: 'OffensiveName', Details: 'Test' });
  assert.throws(() => report(host, b));
  assert.throws(() => report(b, host));
  step(host, 'ended');
  assert.equal(first.group.replay, undefined);
  report(a, b);
  const sent = store.nextPlayerReport();
  assert.equal(sent.dedicated, true);
  assert.ok(sent.replay);
  store.deliveredPlayerReport(sent.id, '123456789012345678');
  begin();
  assert.equal(coordinator.recentReplays.size, 0);
  assert.equal(coordinator.hostEvent(host.account, { job: first.id, state: 'replay', ...event }), false);
  report(a, b);
  const next = store.nextPlayerReport();
  assert.notEqual(next.matchId, sent.matchId);
  assert.equal(next.replay, null);
  step(host, 'ended');
  advance(120001);
  assert.throws(() => report(a, b));
});

test('a preloading server joins its own session first and is free only once its map is loaded', t => {
  const { coordinator, player, server, queue, step, startOf, advance } = world(t);
  const host = queue(server(0, { ...AGENT, preload: true }), BR);
  assert.equal(host.job.state, 'preloading');
  assert.deepEqual(host.events.findLast(event => event.type === 'match.preload'),
    { type: 'match.preload', job: host.job.id, reservedPlayers: [host.account.accountId] });
  assert.equal(coordinator.serverStatus().ready, 0);
  // Players who search now wait: the server is not free until its world is loaded.
  const players = [queue(player()), queue(player())];
  advance(40);
  assert.equal(startOf(host), undefined);
  // Its host hooks the lobby travel: the server's game is told to play its own session and closes its ticket.
  step(host, 'ready');
  assert.equal(host.job.state, 'assigned');
  assert.equal(host.job.handedOff, true);
  // Fortnite only accepts a session assignment once queued: still WaitingForParty, it drops the Play (MMSCommunicationIssue).
  const states = statusStates(host.socket);
  assert.ok(states.includes('Queued') && states.indexOf('Queued') < states.indexOf('SessionAssignment'),
    `the game is queued before its session assignment (${states.join(' → ')})`);
  host.socket.end();
  step(host, 'travelling');
  assert.equal(step(host, 'preloaded'), true);
  assert.equal(host.job.preloaded, true);
  // The waiting players' match starts on it at once, in the session its game already joined.
  const start = startOf(host);
  assert.equal(start.mode, 'lategame_solo');
  assert.equal(start.multiplayer.dedicated, true);
  // The server's guests may send it their packets over plain UDP; the server itself is the relay's host.
  assert.equal(start.multiplayer.relay.direct, undefined);
  for (const entry of players) assert.equal(startOf(entry).multiplayer.relay.direct, true);
  // Its guests attach no observer to their own game (no macOS password prompt): only the server's word counts.
  assert.equal(start.multiplayer.dedicatedHost, undefined);
  for (const entry of players) assert.equal(startOf(entry).multiplayer.dedicatedHost, true);
  for (const entry of players) assert.equal(entry.job.sessionId, host.job.sessionId);
  // The host receives the match's arguments and says it is ready; no second Play: it is already in its world.
  step(host, 'ready');
  for (const [index, guest] of players.entries()) step(guest, 'ready', { address: '127.0.0.1', port: 22100 + index });
  assert.equal(host.job.state, 'travelling');
  step(host, 'listening');
  for (const entry of players) assert.equal(entry.job.state, 'assigned');
});

test('a preloaded host can be listening before the last launcher is ready', t => {
  const { player, server, queue, step, advance } = world(t);
  const host = queue(server(0, { ...AGENT, preload: true }), BR);
  step(host, 'ready');
  step(host, 'travelling');
  step(host, 'preloaded');
  const players = [queue(player()), queue(player())];
  advance(40);
  step(host, 'ready');
  step(players[0], 'ready', { address: '127.0.0.1', port: 22100 });
  assert.equal(step(host, 'listening'), true);
  assert.equal(host.job.group.assigned, false);
  assert.equal(host.job.group.listening, false);
  for (const { job } of players) assert.equal(job.handedOff, false);

  step(players[1], 'ready', { address: '127.0.0.1', port: 22101 });
  assert.equal(host.job.group.listening, true);
  for (const { job, socket } of players) {
    assert.equal(job.state, 'assigned');
    assert.equal(job.handedOff, true);
    assert.equal(statusStates(socket).filter(state => state === 'SessionAssignment').length, 1);
  }
});

test('a preloaded server match is recorded for its results though its game joined its session while parked', t => {
  const { coordinator, store, player, server, queue, step, advance } = world(t);
  const host = queue(server(0, { ...AGENT, preload: true }), BR);
  step(host, 'ready');
  // Its game joins the session it plays while parked: no match yet, nothing to record.
  coordinator.joined(host.account, host.job.sessionId);
  host.socket.end();
  step(host, 'travelling');
  step(host, 'preloaded');
  const players = [queue(player()), queue(player())];
  advance(40);
  step(host, 'ready');
  for (const [index, guest] of players.entries()) step(guest, 'ready', { address: '127.0.0.1', port: 22100 + index });
  step(host, 'listening');
  // Only the players join now: the server is already in its world.
  for (const entry of players) coordinator.joined(entry.account, host.job.sessionId);
  step(host, 'running');
  assert.equal(host.job.group.running, true);
  assert.equal(host.job.group.arenaStarted, true, 'the match counts for LateGame results');
  assert.ok(store.lateGameMatch(host.job.matchId), 'the VPS keeps the match to settle its reports');
});

test('a server whose map never finishes preloading is cancelled and never counted free', t => {
  const { coordinator, server, queue, step, advance } = world(t);
  const host = queue(server(0, { ...AGENT, preload: true }), BR);
  step(host, 'ready');
  assert.equal(step(host, 'listening'), false, 'a preloading host cannot open a match');
  advance(10 * 60 * 1000);
  // The agent is told to stop that host (its game restarts and searches again); the job ends when the host has.
  assert.equal(host.job.state, 'cancelling');
  assert.deepEqual(host.events.findLast(event => event.type === 'match.cancel'), { type: 'match.cancel', job: host.job.id });
  assert.equal(coordinator.dedicatedPool.has(host.job), false);
  step(host, 'ended');
  assert.notEqual(coordinator.active.get(host.account.accountId), host.job);
  assert.equal(coordinator.serverStatus().ready, 0);
});

test('the server joining its own session is not a second player: the match waits for both players', t => {
  const { coordinator, player, server, queue, step, prepare, advance } = world(t);
  const host = queue(server(), BR), players = [queue(player()), queue(player())];
  advance(40);
  prepare(host, players);
  coordinator.joined(host.account, host.job.sessionId);
  coordinator.joined(players[0].account, host.job.sessionId);
  step(host, 'running');
  assert.equal(host.job.group.running, false);
  coordinator.joined(players[1].account, host.job.sessionId);
  assert.equal(host.job.group.running, true);
});

test('a busy server: the next players wait with an estimate, then play once it parks again', t => {
  const { coordinator, player, server, queue, startOf, run, step, advance } = world(t);
  const host = queue(server(), BR);
  const first = [queue(player()), queue(player())];
  advance(40);
  run(host, first);
  const second = [queue(player()), queue(player())];
  advance(40);
  assert.equal(startOf(second[0]), undefined);
  assert.equal(second[0].job.state, 'queued');
  // 480 s expected for the running match, then the 120 s restart and 60 s to travel.
  assert.equal(lastStatus(second[0].socket).estimatedWaitSec, 480 + 120 + 60);
  advance(60000);
  assert.equal(lastStatus(second[0].socket).estimatedWaitSec, 420 + 120 + 60);
  step(host, 'ended');
  assert.equal(coordinator.dedicatedGroups.size, 0);
  // Its game restarted and searched again: the waiting players start at once.
  const again = queue(server(), BR);
  assert.equal(startOf(again)?.multiplayer.role, 'host');
  assert.equal(startOf(second[0])?.multiplayer.role, 'guest');
  // The finished match (about a minute) now sets the estimate.
  assert.equal(Math.round(coordinator.expectedLateGameMs() / 1000), 60);
});

test('LateGame Solo waits 30 s from the first player, then 10 s more for each player who joins', t => {
  const { coordinator, player, server, queue, startOf, advance } = world(t, { options: { queueWaitMs: 30000 }, joinWaitSeconds: 10 });
  const host = queue(server(), BR);
  // 20 signed in no longer raises the minimum: whoever is there when the countdown ends plays.
  for (let index = 0; index < 18; index++) player();
  const players = [queue(player())];
  advance(5000);
  players.push(queue(player()));
  // Opened at 0 s for 30 s, the second player at 5 s: 40 s.
  assert.equal(lastStatus(players[0].socket).estimatedWaitSec, 35 + 60);
  assert.equal(lastStatus(players[0].socket).status.minimumPlayers, 2);
  advance(32000);
  players.push(queue(player()));
  // The third at 37 s: 50 s.
  advance(12999);
  assert.equal(startOf(host), undefined);
  advance(1);
  assert.equal(startOf(host).multiplayer.maxPlayers, 3);
});

test('a lone LateGame Solo player waits for an opponent, who opens a 10 s countdown; the countdown stops at 120 s', t => {
  const { player, server, queue, startOf, advance } = world(t, { options: { queueWaitMs: 30000 }, joinWaitSeconds: 10 });
  const host = queue(server(), BR);
  const players = [queue(player())];
  advance(60000);
  assert.equal(startOf(host), undefined);
  players.push(queue(player()));
  advance(9999);
  assert.equal(startOf(host), undefined);
  // Joins every 9 s keep pushing the start, at most 120 s after the countdown opened.
  for (let index = 0; index < 20; index++) { players.push(queue(player())); advance(9000); }
  assert.equal(startOf(host).multiplayer.maxPlayers, 2 + 13);
});

test('a full LateGame Solo match starts at once', t => {
  const { coordinator, player, server, queue, startOf, advance } = world(t, { options: { queueWaitMs: 30000 }, joinWaitSeconds: 10 });
  const host = queue(server(), BR);
  const settings = coordinator.lateGame.settings;
  coordinator.lateGame.settings = { ...settings, formats: { ...settings.formats, solo: { ...settings.formats.solo, maxPlayers: 4 } } };
  for (let index = 0; index < 4; index++) queue(player());
  advance(0);
  assert.equal(startOf(host).multiplayer.maxPlayers, 4);
});

test('a server kept for one format never hosts the other, even while it is the only one parked', t => {
  const { coordinator, player, server, queue, startOf, advance } = world(t, { servers: 2, formats: ['solo', 'duo'] });
  const soloServer = queue(server(0), BR), duoServer = server(1);
  assert.equal(soloServer.job.mode, 'lategame_solo');
  const duos = [queue(player(), DUO), queue(player(), DUO), queue(player(), DUO), queue(player(), DUO)];
  advance(40);
  assert.equal(startOf(soloServer), undefined);
  assert.ok(duos.every(entry => entry.job.state === 'queued' && startOf(entry) === undefined));
  // Its own server parks: the waiting Duo players play there.
  queue(duoServer, BR);
  assert.equal(duoServer.job.mode, 'lategame_duo');
  advance(40);
  assert.equal(startOf(duoServer).mode, 'lategame_duo');
  assert.equal(startOf(duos[0]).mode, 'lategame_duo');
  assert.equal(startOf(duoServer).nativeConfig.lategame.teamSize, 2);
  const solos = [queue(player()), queue(player())];
  advance(40);
  assert.equal(startOf(soloServer).mode, 'lategame_solo');
  assert.equal(startOf(solos[0]).mode, 'lategame_solo');
  assert.equal(coordinator.dedicatedPool.size, 0);
});

test('LateGame Duo waits for two teams of two, even after the longest wait', t => {
  const { player, server, queue, startOf, advance } = world(t, { servers: 2, formats: ['solo', 'duo'] });
  queue(server(0), BR);
  const duoServer = queue(server(1), BR);
  const first = [queue(player(), DUO), queue(player(), DUO), queue(player(), DUO)];
  advance(170 * 1000);
  assert.equal(startOf(duoServer), undefined);
  assert.ok(first.every(entry => entry.job.state === 'queued'));
  assert.equal(lastStatus(first[0].socket).estimatedWaitSec, -1);
  assert.equal(lastStatus(first[0].socket).status.minimumPlayers, 4);
  queue(player(), DUO);
  advance(40);
  assert.equal(startOf(duoServer).nativeConfig.lategame.players.length, 4);
});

test('a LateGame Duo search with no opposing team ends after the opponent wait instead of holding the lobby', t => {
  const parties = new Map();
  const { coordinator, player, server, queue, startOf, advance } = world(t, { servers: 2, formats: ['solo', 'duo'],
    options: { partyKey: accountId => parties.get(accountId) ?? null } });
  queue(server(0), BR);
  const duoServer = queue(server(1), BR);
  const pair = [player(), player()];
  for (const entry of pair) parties.set(entry.account.accountId, 'party-1');
  for (const entry of pair) queue(entry, DUO);
  advance(179 * 1000);
  assert.ok(pair.every(entry => entry.job.state === 'queued'));
  advance(1000);
  assert.equal(startOf(duoServer), undefined);
  assert.ok(pair.every(entry => coordinator.active.get(entry.account.accountId) === undefined));
  assert.ok(pair.every(entry => entry.socket.writableEnded || entry.socket.destroyed));
  assert.equal(coordinator.queues.size, 0);
  assert.equal(duoServer.job.state, 'parked');
});

test('a second team arriving before the opponent wait still plays LateGame Duo', t => {
  const parties = new Map();
  const { player, server, queue, startOf, advance } = world(t, { servers: 2, formats: ['solo', 'duo'],
    options: { partyKey: accountId => parties.get(accountId) ?? null } });
  queue(server(0), BR);
  const duoServer = queue(server(1), BR);
  const [a, b, c, d] = [player(), player(), player(), player()];
  parties.set(a.account.accountId, 'p1'); parties.set(b.account.accountId, 'p1');
  parties.set(c.account.accountId, 'p2'); parties.set(d.account.accountId, 'p2');
  queue(a, DUO); queue(b, DUO);
  advance(150 * 1000);
  queue(c, DUO); queue(d, DUO);
  advance(40);
  assert.equal(startOf(duoServer).nativeConfig.lategame.players.length, 4);
  advance(60 * 1000);
  assert.ok([a, b, c, d].every(entry => startOf(entry)));
});

test('cancelling a LateGame search ends the rest of that lobby party\'s search, not other players\'', t => {
  const parties = new Map();
  const { coordinator, player, server, queue, advance } = world(t, { servers: 2, formats: ['solo', 'duo'],
    options: { partyKey: accountId => parties.get(accountId) ?? null } });
  queue(server(0), BR); queue(server(1), BR);
  const [leader, member, other] = [player(), player(), player()];
  parties.set(leader.account.accountId, 'p1'); parties.set(member.account.accountId, 'p1');
  queue(leader, DUO); queue(member, DUO); queue(other, DUO);
  advance(40);
  assert.ok([leader, member, other].every(entry => entry.job.state === 'queued'));
  leader.socket.destroy();
  assert.equal(coordinator.active.get(leader.account.accountId), undefined);
  assert.equal(coordinator.active.get(member.account.accountId), undefined);
  assert.equal(coordinator.active.get(other.account.accountId)?.state, 'queued');
});

test('LateGame Duo is offline without its server, and an older launcher is asked to update', t => {
  const { player, server, queue } = world(t, { servers: 2, formats: ['solo', 'duo'] });
  queue(server(0), BR);
  assert.throws(() => queue(player(), DUO), /Duo est hors ligne/);
  assert.ok(queue(player()).job);
  server(1);
  assert.throws(() => queue(player({ ...AGENT, lateGameDuo: false }), DUO), /Mets à jour le launcher/);
  assert.ok(queue(player(), DUO).job);
  assert.throws(() => queue(player(), '14190742:0:EU:Playlist_Showdown_Trios'), /LateGame Duo/);
});

test('two servers host two matches at the same time', t => {
  const { coordinator, player, server, queue, startOf, run, advance } = world(t, { servers: 2 });
  const hosts = [queue(server(0), BR), queue(server(1), BR)];
  const first = [queue(player()), queue(player())];
  advance(40);
  const busy = hosts.find(entry => startOf(entry));
  run(busy, first);
  const second = [queue(player()), queue(player())];
  advance(40);
  assert.ok(startOf(hosts[0]) && startOf(hosts[1]));
  assert.equal(coordinator.dedicatedGroups.size, 2);
  assert.ok(startOf(second[0]) && startOf(second[1]));
});

test('a server failing before the match never hands it to a player’s Mac', t => {
  const { coordinator, player, server, queue, step, advance } = world(t);
  const host = queue(server(), BR), players = [queue(player()), queue(player())];
  advance(40);
  step(host, 'failed', { error: 'Le jeu du serveur s’est arrêté.' });
  for (const entry of players) {
    assert.ok(entry.events.filter(event => event.type === 'match.start').every(event => event.multiplayer.role === 'guest'));
    assert.equal(coordinator.active.get(entry.account.accountId), undefined);
  }
  assert.equal(coordinator.dedicatedGroups.size, 0);
});

test('a guest contradicting the server goes to moderation; the server’s table still pays and the server keeps hosting', t => {
  const { store, player, server, queue, startOf, run, step, disputes, moderation, advance } = world(t);
  const host = queue(server(), BR), players = [queue(player()), queue(player())];
  advance(40);
  run(host, players);
  const hashValue = startOf(host).nativeConfig.planHash, { matchId } = host.job;
  store.db.prepare('UPDATE lategame_matches SET started_at = started_at - 120000 WHERE match_id = ?').run(matchId);
  const rows = (first, second) => ({ state: 'lategame', planHash: hashValue, final: true, inventory: 'ok',
    players: [{ account: players[0].account.accountId, kills: first, place: first ? 1 : 2 }, { account: players[1].account.accountId, kills: second, place: second ? 1 : 2 }] });
  step(host, 'lategame', rows(1, 0));
  step(players[0], 'lategame', rows(0, 1));
  step(players[1], 'lategame', rows(0, 1));
  step(host, 'ended');
  assert.equal(store.lateGameMatch(matchId).status, 'settled');
  assert.equal(store.lateGameStanding(players[0].account.accountId, 'solo').wins, 1);
  assert.equal(disputes.length, 0);
  assert.deepEqual(moderation.map(event => [event.event, event.flags.includes('witness_objection')]), [['flagged', true]]);
  assert.equal(store.hostingBlocked([host.account.accountId]).has(host.account.accountId), false);
});

test('the server’s table alone settles points: its guests no longer report', t => {
  const { store, player, server, queue, startOf, run, step, advance } = world(t);
  const host = queue(server(), BR), players = [queue(player()), queue(player())];
  advance(40);
  run(host, players);
  const hashValue = startOf(host).nativeConfig.planHash, { matchId } = host.job;
  store.db.prepare('UPDATE lategame_matches SET started_at = started_at - 120000 WHERE match_id = ?').run(matchId);
  step(host, 'lategame', { state: 'lategame', planHash: hashValue, final: true, inventory: 'ok',
    players: [{ account: players[0].account.accountId, kills: 1, place: 1 }, { account: players[1].account.accountId, kills: 0, place: 2 }] });
  step(host, 'ended');
  assert.equal(store.lateGameMatch(matchId).status, 'settled');
  assert.equal(store.lateGameStanding(players[0].account.accountId, 'solo').wins, 1);
});

test('agreeing players and server settle points for the players, none for the server', t => {
  const { store, player, server, queue, startOf, run, step, advance } = world(t);
  const host = queue(server(), BR), players = [queue(player()), queue(player())];
  advance(40);
  run(host, players);
  const hashValue = startOf(host).nativeConfig.planHash, { matchId } = host.job;
  store.db.prepare('UPDATE lategame_matches SET started_at = started_at - 120000 WHERE match_id = ?').run(matchId);
  const table = { state: 'lategame', planHash: hashValue, final: true, inventory: 'ok',
    players: [{ account: players[0].account.accountId, kills: 1, place: 1 }, { account: players[1].account.accountId, kills: 0, place: 2 }] };
  for (const entry of [host, ...players]) step(entry, 'lategame', table);
  step(host, 'ended');
  assert.equal(store.lateGameMatch(matchId).status, 'settled');
  assert.equal(store.lateGameStanding(players[0].account.accountId, 'solo').wins, 1);
  assert.equal(store.lateGameStanding(host.account.accountId, 'solo').matches, 0);
});

test('a LateGame search outlasts the 10-minute launch timeout while it waits, then ends after 30 minutes', t => {
  const { coordinator, player, server, queue, advance } = world(t, { options: { timeoutMs: 600000 } });
  queue(server(), BR);
  const lone = queue(player());
  advance(40);
  advance(600000);
  assert.equal(coordinator.active.get(lone.account.accountId)?.state, 'queued');
  advance(30 * 60000);
  assert.equal(coordinator.active.get(lone.account.accountId), undefined);
});

test('a local trial account searches LateGame Solo whatever its game selected', t => {
  const { coordinator, player, server, queue, startOf, advance } = world(t);
  const host = queue(server(), BR), players = [player(), player()];
  coordinator.testLateGameAccounts = new Set(players.map(entry => entry.account.accountId));
  for (const entry of players) queue(entry, BR);
  advance(40);
  assert.equal(startOf(host).mode, 'lategame_solo');
  assert.equal(startOf(players[0]).mode, 'lategame_solo');
});

test('99 players until every launcher accepts relay peer 100, then 100', t => {
  const { coordinator, player } = world(t);
  const legacy = Array.from({ length: 3 }, () => player()), current = Array.from({ length: 3 }, () => player({ ...AGENT, relayPeers: 100 }));
  const jobs = entries => entries.map(entry => ({ account: entry.account, mode: 'lategame_solo' }));
  assert.equal(coordinator.lateGameCapacity('solo', jobs([...legacy, ...current])), 99);
  assert.equal(coordinator.lateGameCapacity('solo', jobs(current)), 100);
  assert.equal(coordinator.lateGameCapacity('duo', jobs(current)), 100);
});

test('the parked server is no current match for its agent, and a vanished game leaves the pool', t => {
  const { coordinator, server, queue } = world(t);
  const host = queue(server(), BR);
  const events = [];
  coordinator.connectAgent(host.account, event => events.push(event), AGENT);
  assert.deepEqual(events[0], { type: 'hello', job: null });
  host.socket.destroy();
  assert.equal(coordinator.dedicatedPool.size, 0);
  assert.equal(coordinator.active.get(host.account.accountId), undefined);
});

test('the relay carries a server and 100 players, and no more', () => {
  const hub = new RelayHub();
  const ids = Array.from({ length: MAX_PEERS }, (_, index) => `job${index}`);
  const credentials = hub.create('m'.repeat(32), ids[0], ids);
  assert.equal(credentials.get(ids[0]).role, 'host');
  assert.equal(credentials.get(ids[100]).peerId, 100);
  assert.throws(() => new RelayHub().create('n'.repeat(32), 'host', ['host', ...Array.from({ length: MAX_PEERS }, (_, index) => `g${index}`)]), /Invalid relay/);
  hub.close();
});

// ---- players who join during the warmup, until the server's bus leaves
const LATE = { ...AGENT, lateJoin: true };
const rosterOf = host => host.events.findLast(event => event.type === 'match.roster');
const accountsOf = roster => roster.nativeConfig.lategame.players.map(player => player.accountId).sort();
function warmup(t, agent = LATE) {
  const game = world(t), host = game.queue(game.server(0, agent), BR), players = [game.queue(game.player()), game.queue(game.player())];
  game.advance(40);
  game.prepare(host, players);
  for (const entry of [host, ...players]) game.coordinator.joined(entry.account, host.job.sessionId);
  return { ...game, host, players };
}
const joinLate = (game, late) => {
  game.step(late, 'ready', { address: '127.0.0.1', port: 22190 });
  game.coordinator.joined(late.account, game.host.job.sessionId);
};

test('a player who searches during the warmup joins that match at once, without moving anyone else', t => {
  const game = warmup(t), { host, players, coordinator } = game;
  assert.equal(game.startOf(host).multiplayer.lateJoins, true);
  const before = host.job.group.lateGamePlan, late = game.queue(game.player());
  assert.equal(late.job.group, host.job.group);
  assert.equal(coordinator.queues.size, 0);
  // Even an immediate admission must move Fortnite from WaitingForParty to InQueue.
  assert.deepEqual(statusStates(late.socket), ['Connecting', 'Waiting', 'Queued']);
  assert.equal(lastStatus(late.socket).ticketId, late.job.id);
  const roster = rosterOf(host), plan = roster.nativeConfig.lategame;
  assert.equal(roster.closed, false);
  assert.deepEqual(plan.players.slice(0, 2), before.players);
  assert.deepEqual(plan.storm, before.storm);
  assert.equal(new Set(plan.players.map(player => player.team)).size, 3);
  assert.deepEqual(accountsOf(roster), [...players, late].map(entry => entry.account.accountId).sort());
  assert.deepEqual(roster.nativeConfig.players.map(player => player.accountId).sort(), accountsOf(roster));
  assert.ok(roster.nativeConfig.players.every(player => Array.isArray(player.cosmetics)));
  assert.equal(roster.nativeConfig.reservedPlayers.length, 4);
  // The real agent accepts exactly this message.
  assert.doesNotThrow(() => require('../Tools/Match/native-config').validateNativeConfig(roster.nativeConfig, 'lategame_solo'));
  const { multiplayer } = game.startOf(late);
  assert.deepEqual([multiplayer.role, multiplayer.dedicatedHost, multiplayer.relay.peerId, multiplayer.relay.direct], ['guest', true, 51, true]);
  assert.equal(late.job.handedOff, false);
  joinLate(game, late);
  assert.equal(late.job.handedOff, true);
  assert.deepEqual(statusStates(late.socket), ['Connecting', 'Waiting', 'Queued', 'SessionAssignment']);
  game.step(host, 'boarding');
  assert.equal(rosterOf(host).closed, true);
  game.step(host, 'running', { planHash: rosterOf(host).nativeConfig.planHash });
  assert.equal(host.job.group.arenaStarted, true);
  assert.equal(host.job.group.arenaRoster.length, 3);
  assert.equal(late.job.state, 'running');
});

test('a player let in at the last second is still in the closed roster; the next one waits for another match', t => {
  const game = warmup(t), { host } = game, late = game.queue(game.player());
  game.step(host, 'boarding');
  assert.ok(accountsOf(rosterOf(host)).includes(late.account.accountId));
  const next = game.queue(game.player());
  assert.equal(next.job.group, undefined);
  assert.equal(next.job.state, 'queued');
  // The bus still waits for the late player to load.
  joinLate(game, late);
  game.step(host, 'running', { planHash: rosterOf(host).nativeConfig.planHash });
  assert.equal(host.job.group.arenaRoster.length, 3);
});

test('whoever searched while the match was being prepared joins it when its server listens', t => {
  const game = world(t), host = game.queue(game.server(0, LATE), BR), players = [game.queue(game.player()), game.queue(game.player())];
  game.advance(40);
  const early = game.queue(game.player());
  assert.equal(early.job.state, 'queued');
  game.prepare(host, players);
  assert.equal(early.job.group, host.job.group);
  assert.equal(game.coordinator.queues.size, 0);
  joinLate({ ...game, host }, early);
  assert.deepEqual(statusStates(early.socket), ['Connecting', 'Waiting', 'Queued', 'SessionAssignment']);
});

test('a late player who never arrives or leaves is taken out, and the server stops waiting for them', t => {
  const game = warmup(t), { host, players } = game, late = game.queue(game.player());
  game.advance(45000);
  assert.equal(game.coordinator.active.has(late.account.accountId), false);
  assert.deepEqual(accountsOf(rosterOf(host)), players.map(entry => entry.account.accountId).sort());
  assert.equal(host.job.group.ending, undefined);
  game.step(host, 'boarding');
  game.step(host, 'running', { planHash: rosterOf(host).nativeConfig.planHash });
  assert.equal(host.job.group.arenaRoster.length, 2);
});

test('the bus leaving without a late player ends only their search, with the plan the server really played', t => {
  const game = warmup(t), { host } = game, first = host.job.group.lateGamePlan, late = game.queue(game.player());
  // The server never read the roster and left with its first plan.
  game.step(host, 'running', { planHash: require('../Server/Multiplayer/lategame-manager').planHash(first) });
  assert.equal(game.coordinator.active.has(late.account.accountId), false);
  assert.equal(host.job.group.running, true);
  assert.equal(host.job.group.arenaStarted, true);
  assert.equal(host.job.group.lateGamePlan, first);
});

test('a server without late joins keeps its players; others wait for the next match', t => {
  const game = warmup(t, AGENT), next = game.queue(game.player());
  assert.equal(game.startOf(game.host).multiplayer.lateJoins, undefined);
  assert.equal(next.job.state, 'queued');
  assert.equal(rosterOf(game.host), undefined);
  assert.equal(game.step(game.host, 'boarding'), false);
});

test('joining a duo match: with one’s party, in the smallest team alone, in a new team when the party is still coming', () => {
  const lateGame = createLateGame({ log() {} }), id = letter => letter.repeat(32);
  const plan = lateGame.plan('lategame_duo', 'match', [['a', 'p'], ['c', 'q'], ['d', 'q']].map(([letter, partyKey]) => ({ accountId: id(letter), partyKey })), 'seed');
  const teamOf = (result, letter) => result.players.find(player => player.accountId === id(letter)).team;
  assert.notEqual(teamOf(plan, 'a'), teamOf(plan, 'c'));
  const mate = lateGame.join(plan, { accountId: id('f'), mates: [id('a')], partySize: 2 });
  assert.equal(teamOf(mate, 'f'), teamOf(plan, 'a'));
  const alone = lateGame.join(plan, { accountId: id('f') });
  assert.equal(teamOf(alone, 'f'), teamOf(plan, 'a'));
  const party = lateGame.join(plan, { accountId: id('f'), partySize: 2 });
  assert.equal(party.players.filter(player => player.team === teamOf(party, 'f')).length, 1);
  assert.throws(() => lateGame.join(mate, { accountId: id('f') }), /complète/);
  // Always inside the first circle.
  const [circle] = plan.storm.circles;
  for (const result of [mate, alone, party]) {
    const { spawn } = result.players.at(-1);
    assert.ok(Math.hypot(spawn.x - circle.x, spawn.y - circle.y) <= circle.radius);
  }
});

test('the relay gives a late guest a new number, never a departed one’s, up to 100', () => {
  const hub = new RelayHub();
  hub.create('match', 'host', ['host', 'a', 'b']);
  hub.removePeer('b');
  assert.equal(hub.add('match', 'c').peerId, 3);
  assert.throws(() => hub.add('match', 'c'));
  assert.throws(() => hub.add('other', 'd'));
  for (let index = 4; index < MAX_PEERS; index++) hub.add('match', `p${index}`);
  assert.throws(() => hub.add('match', 'last'));
  hub.close();
});

for (const [format, bucket, count] of [['solo', SOLO, 3], ['duo', DUO, 4]]) {
  test(`a departed scorer keeps the settled ${format} reward exactly once`, t => {
    const { coordinator, store, player, server, queue, startOf, run, step, advance, logs } = world(t, { formats: [format] });
    const host = queue(server(), BR), players = Array.from({ length: count }, () => queue(player(), bucket));
    advance(40);
    run(host, players);
    const { GameProfiles } = require('../Server/Multiplayer/game-profiles');
    coordinator.profiles = new GameProfiles({ store, game: { lobby: path.resolve(__dirname, '../Tools/Lobby'), templates: [SKIN], metadata: {} } });
    const { group, matchId } = host.job, { account } = players[0], { accountId } = account;
    const balance = () => coordinator.profiles.get(account).wallet().quantity;
    const before = balance();
    const { planHash, lategame } = startOf(host).nativeConfig;
    const teams = [...new Set(lategame.players.map(row => row.team))];
    const ownTeam = lategame.players.find(row => row.accountId === accountId).team;
    const victory = format === 'duo';
    const order = [ownTeam, ...teams.filter(team => team !== ownTeam)];
    if (!victory) [order[0], order[1]] = [order[1], order[0]];
    advance(120000);
    step(players[0], 'ended');
    assert.ok(!group.members.has(players[0].job));
    step(host, 'lategame', { planHash, final: true, inventory: 'ok', players: lategame.players.map(row => ({
      account: row.accountId, kills: row.accountId === accountId ? 1 : 0, place: order.indexOf(row.team) + 1 })) });
    step(host, 'ended');
    const match = store.lateGameMatch(matchId);
    assert.equal(match.status, 'settled', logs.join('\n'));
    assert.ok(store.lateGameStanding(accountId, format).hype > 0);
    const expected = before + 50 + (victory ? 100 : 0);
    coordinator.profiles.forget(accountId);
    assert.equal(balance(), expected, logs.join('\n'));
    assert.deepEqual(store.matchRewardState(accountId, matchId).paid, { kills: 1, victory });
    coordinator.awardLateGameXp(group, matchId, match.results);
    coordinator.profiles.forget(accountId);
    assert.equal(balance(), expected);
  });
}

test('the server closing its relay after its final table ends the match normally, before its ended report', t => {
  const { coordinator, store, player, server, queue, startOf, run, step, logs, advance } = world(t);
  const host = queue(server(), BR), players = [queue(player()), queue(player())];
  advance(40);
  run(host, players);
  const hashValue = startOf(host).nativeConfig.planHash, { matchId } = host.job;
  store.db.prepare('UPDATE lategame_matches SET started_at = started_at - 120000 WHERE match_id = ?').run(matchId);
  step(host, 'lategame', { state: 'lategame', planHash: hashValue, final: true, inventory: 'ok',
    players: [{ account: players[0].account.accountId, kills: 1, place: 1 }, { account: players[1].account.accountId, kills: 0, place: 2 }] });
  coordinator.relayDisconnected(host.job.id);
  assert.equal(coordinator.active.get(players[0].account.accountId), undefined);
  assert.equal(logs.some(line => /event=freed/.test(line) && /error=1/.test(line)), false);
  assert.equal(logs.some(line => /event=cancelled/.test(line)), false);
  assert.equal(store.lateGameMatch(matchId).status, 'settled');
});

test('a relay cut before the server’s final table still ends the match in error', t => {
  const { coordinator, player, server, queue, run, logs, advance } = world(t);
  const host = queue(server(), BR), players = [queue(player()), queue(player())];
  advance(40);
  run(host, players);
  coordinator.relayDisconnected(host.job.id);
  assert.equal(coordinator.active.get(players[0].account.accountId), undefined);
  assert.ok(logs.some(line => /event=freed/.test(line) && /error=1/.test(line)));
});

test('a filming reservation keeps LateGame to its accounts for its next matches, across restarts', t => {
  const { coordinator, player, server, queue, run, advance, logs } = world(t, { servers: 2 });
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-reserved-')), 'lategame-reserved.json');
  t.after(() => fs.rmSync(path.dirname(stateFile), { recursive: true, force: true }));
  const [a, b, c, d] = [player(), player(), player(), player()], outsider = player();
  const reserved = { accounts: [a, b, c, d].map(entry => entry.account.accountId), matches: 2, stateFile };
  coordinator.reservation = loadReservation(reserved);
  const first = queue(server(0), BR), second = queue(server(1), BR);
  assert.throws(() => queue(outsider), /réservé pour un tournage/);
  assert.ok(queue(outsider, BR).job, 'the other modes stay open');
  coordinator.cancel(outsider.job);
  queue(a); queue(b); advance(40);
  run(first, [a, b]);
  assert.equal(coordinator.reservation.played, 1);
  assert.equal(loadReservation(reserved).played, 1, 'a restart keeps the matches already played');
  assert.throws(() => queue(outsider), /réservé/);
  queue(c); queue(d); advance(40);
  run(second, [c, d]);
  assert.equal(coordinator.reservedLateGame(), false);
  assert.ok(logs.some(line => /reserved-match played=2\/2/.test(line)));
  assert.ok(queue(outsider).job, 'everyone plays again after the reserved matches');
  assert.equal(loadReservation({ ...reserved, matches: 3 }).played, 0, 'a new count starts from zero');
});
