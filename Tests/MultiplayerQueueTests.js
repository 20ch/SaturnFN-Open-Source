'use strict';
// The VPS groups connected games for 30 seconds, elects one Mac, and releases the cohort together.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { MatchCoordinator } = require('../Server/Multiplayer/matchmaking');
const { planProblems, planHash } = require('../Server/Multiplayer/br-plan');

const BUCKET = '14190742:0:EU:playlist_defaultsolo';
const SKIN = 'AthenaCharacter:CID_Test';
const athena = { stats: { attributes: { favorite_character: SKIN } }, items: { [SKIN]: { templateId: SKIN, attributes: {} } } };

/** A game WebSocket's server end, including the actual JSON frames sent to the game. */
class GameSocket extends EventEmitter {
  constructor() { super(); this.messages = []; this.heartbeats = []; this.pings = []; this.closes = []; this.destroyed = false; this.writableEnded = false; }
  setNoDelay() {}
  write(data) {
    if (typeof data === 'string') { assert.match(data, /^HTTP\/1\.1 101 /); return true; }
    const length = data[1] & 127, offset = length < 126 ? 2 : length === 126 ? 4 : 10;
    if ((data[0] & 15) === 9) { this.pings.push(Buffer.from(data.subarray(offset))); return true; }
    if ((data[0] & 15) === 8) {
      this.closes.push({ code: data.length >= offset + 2 ? data.readUInt16BE(offset) : null,
        reason: data.subarray(offset + 2).toString(), afterMessages: this.messages.length });
      return true;
    }
    if ((data[0] & 15) !== 1) return true;
    if (['pong', 'PONG'].includes(data.subarray(offset).toString())) { this.heartbeats.push(data.subarray(offset).toString()); return true; }
    this.messages.push(JSON.parse(data.subarray(offset).toString()));
    return true;
  }
  end(data) {
    if (data) this.write(data);
    if (!this.writableEnded) { this.writableEnded = true; setImmediate(() => this.emit('close')); }
  }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close'); } }
  /** A masked client frame, as the game sends it. */
  receive(opcode, payload) {
    const data = Buffer.from(payload), mask = Buffer.from([1, 2, 3, 4]);
    this.emit('data', Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | data.length]), mask,
      Buffer.from(data.map((value, index) => value ^ mask[index % 4]))]));
  }
}

function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const matches = [], rewards = [], blockedHosts = new Set();
  const relayReady = new Map(), removedRelays = [], removedPeers = [], createdRelays = [];
  const relay = {
    create: (matchId, hostId, ids) => {
      const reservation = createdRelays.push({ matchId, hostId, ids: [...ids] });
      return new Map([hostId, ...ids.filter(id => id !== hostId)].map((id, index) => [id, {
        token: `token-${reservation}-${index}`, peerId: index, role: id === hostId ? 'host' : 'guest',
      }]));
    },
    ready: id => relayReady.get(id) !== false,
    remove: id => removedRelays.push(id), removePeer: id => removedPeers.push(id), close() {}, upgrade: () => false,
  };
  const coordinator = new MatchCoordinator({
    profiles: { get: account => ({ data: { athena }, recordMatchTime: () => 0, recordLateGameResult: () => 0, recordMatchPlayed: () => 100,
      recordMatchRewards: (...args) => rewards.push([account.accountId, ...args]) }) },
    store: { startMatch: (...args) => matches.push(args), finishMatch() {},
      hostingBlocked: ids => new Set(ids.filter(id => blockedHosts.has(id))), activeBan: () => null, bannedAmong: () => new Set() },
    relay, log() {}, ...options,
  });
  t.after(() => coordinator.close());
  let nextAccount = 0;
  const player = (agentOptions = {}, metrics = { latencyMs: 40, jitterMs: 2, cores: 8, memoryMb: 16384 }) => {
    const n = ++nextAccount, account = { accountId: n.toString(16).padStart(32, '0'), displayName: `Player${n}` }, events = [];
    const address = `203.0.113.${n}`;
    const disconnectAgent = coordinator.connectAgent(account, event => events.push(event),
      { nativeConfig: true, multiplayer: true, reassignment: true, address, ...agentOptions });
    if (metrics) coordinator.registerNetwork(account, metrics, address);
    return { account, address, events, disconnectAgent };
  };
  const ticket = (player, bucket = BUCKET, client = {}) => {
    const response = coordinator.ticket(player.account, new URL(`http://saturnfn.test/ticket?bucketId=${bucket}&player.platform=Mac`), 'https://saturnfn.test', client);
    player.job = coordinator.active.get(player.account.accountId);
    player.ticket = response;
    return response;
  };
  const queue = (player, bucket = BUCKET) => {
    const response = ticket(player, bucket), socket = player.socket = new GameSocket();
    assert.equal(coordinator.upgrade({ url: new URL(response.serviceUrl).pathname + new URL(response.serviceUrl).search,
      headers: { 'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'), 'sec-websocket-version': '13' } }, socket, Buffer.alloc(0)), true);
    return player;
  };
  const step = (player, state, extra = {}) => coordinator.hostEvent(player.account, { job: player.job.id, state, ...extra });
  return { coordinator, player, ticket, queue, step, matches, rewards, blockedHosts, relayReady, removedRelays, removedPeers, createdRelays,
    advance: ms => t.mock.timers.tick(ms) };
}

const startOf = player => player.events.find(event => event.type === 'match.start');
const latestStartOf = player => player.events.findLast(event => event.type === 'match.start');
const playOf = player => player.socket.messages.find(message => message.name === 'Play')?.payload;

for (const [name, invalid] of [
  ['reserved opcode', Buffer.from([0x83, 0x80, 1, 2, 3, 4])],
  ['unnegotiated RSV bit', Buffer.from([0xc9, 0x80, 1, 2, 3, 4])],
  ['oversized control frame', Buffer.from([0x89, 0xfe, 0, 126])],
  ['one-byte close code', Buffer.from([0x88, 0x81, 1, 2, 3, 4, 0])],
  ['nonminimal length', Buffer.from([0x81, 0xfe, 0, 4])],
]) test(`matchmaking refuses a ${name} before processing it`, t => {
  const { coordinator, player, queue } = setup(t), entry = queue(player());
  entry.socket.emit('data', invalid);
  assert.equal(entry.socket.destroyed, true);
  assert.equal(coordinator.active.has(entry.account.accountId), false);
});

test('matchmaking bounds replies to empty control-frame floods', t => {
  const { coordinator, player, queue } = setup(t), entry = queue(player());
  for (let i = 0; i < 129; i++) entry.socket.receive(9, Buffer.alloc(0));
  assert.equal(entry.socket.destroyed, true);
  assert.equal(coordinator.active.has(entry.account.accountId), false);
});

test('the real client text heartbeat survives the thirty-second queue and preparation', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 60000 });
  const solo = queue(player());
  const ping = text => {
    const payload = Buffer.from(text), mask = Buffer.from([1, 2, 3, 4]);
    solo.socket.emit('data', Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask,
      Buffer.from(payload.map((value, index) => value ^ mask[index % 4]))]));
  };
  advance(30000); ping('ping');
  assert.deepEqual(solo.socket.heartbeats, ['pong']);
  assert.equal(solo.job.state, 'queued'); assert.equal(solo.socket.destroyed, false);
  advance(30000); ping('PING');
  assert.deepEqual(solo.socket.heartbeats, ['pong', 'PONG']);
  assert.ok(startOf(solo)); assert.equal(solo.job.state, 'starting');
  assert.equal(coordinator.active.get(solo.account.accountId), solo.job);
  assert.ok(!solo.events.some(event => event.type === 'match.cancel'));
  step(solo, 'ready');
  assert.equal(solo.socket.closes[0].code, 1000);
});

for (const multiplayer of [true, false]) {
  test(`a ${multiplayer ? 'modern' : 'legacy'} solo assignment closes matchmaking successfully before native travel`, t => {
    const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
    const solo = queue(player({ multiplayer })); advance(40);
    assert.deepEqual(startOf(solo).nativeConfig.reservedPlayers, [solo.account.accountId]);
    assert.deepEqual(solo.socket.closes, []);
    step(solo, 'ready');
    assert.ok(playOf(solo));
    assert.deepEqual(solo.socket.closes, [{ code: 1000, reason: 'service.success.0', afterMessages: 5 }]);
    assert.equal(solo.job.state, 'assigned');
    // The real client only looks up its session after this successful close.
    solo.socket.emit('close');
    assert.equal(coordinator.active.get(solo.account.accountId), solo.job);
    assert.equal(coordinator.sessionDetails(playOf(solo).sessionId, solo.account).serverPort, 7777);
    assert.ok(!solo.events.some(event => event.type === 'match.cancel'));
    step(solo, 'travelling'); step(solo, 'running');
    assert.equal(solo.socket.closes.length, 1);
    assert.equal(solo.job.state, 'running');
  });
}

test('the VPS waits the full default 30 seconds and matches only games with a connected WebSocket', t => {
  const { coordinator, player, ticket, queue, advance } = setup(t);
  const first = queue(player()), second = player(), notConnected = player();
  ticket(notConnected);
  advance(15000);
  queue(second);
  advance(14999);
  assert.equal(startOf(first), undefined);
  assert.equal(startOf(second), undefined);
  assert.equal(startOf(notConnected), undefined);
  advance(1);
  assert.ok(startOf(first));
  assert.ok(startOf(second));
  assert.equal(startOf(notConnected), undefined);
  assert.equal(coordinator.active.get(notConnected.account.accountId).state, 'ticket');
  assert.equal(first.job.sessionId, second.job.sessionId);
  assert.equal(first.job.matchId, second.job.matchId);
  assert.notEqual(notConnected.job.sessionId, first.job.sessionId);
});

test('solo, duo, squad, build, region and bucket revision have separate queues', t => {
  const { player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const buckets = [BUCKET, BUCKET, '14190742:0:EU:playlist_defaultduo', '14190742:0:EU:playlist_defaultsquad',
    '14190743:0:EU:playlist_defaultsolo', '14190742:0:NAE:playlist_defaultsolo', '14190742:1:EU:playlist_defaultsolo'];
  const players = buckets.map(bucket => queue(player(), bucket));
  advance(40);
  assert.ok(players.every(startOf));
  assert.equal(players[0].job.sessionId, players[1].job.sessionId);
  assert.equal(players[0].job.matchId, players[1].job.matchId);
  assert.equal(new Set(players.map(entry => entry.job.sessionId)).size, buckets.length - 1);
  assert.deepEqual(players.slice(2, 4).map(entry => startOf(entry).mode), ['duo', 'squad']);
});

test('host election prefers latency and jitter, then uses hardware to break an equal connection score', t => {
  const { coordinator, player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const players = [player(), player(), player(), player()];
  const metrics = [
    { latencyMs: 90, jitterMs: 10, cores: 64, memoryMb: 262144 },
    { latencyMs: 10, jitterMs: 60, cores: 32, memoryMb: 131072 },
    { latencyMs: 20, jitterMs: 3, cores: 4, memoryMb: 8192 },
    { latencyMs: 20, jitterMs: 3, cores: 12, memoryMb: 32768 },
  ];
  players.forEach((entry, index) => { coordinator.registerNetwork(entry.account, metrics[index], entry.address); queue(entry); });
  advance(40);
  const settings = players.map(entry => startOf(entry)?.multiplayer);
  assert.ok(settings.every(Boolean));
  assert.deepEqual(settings.map(entry => entry.role), ['guest', 'guest', 'guest', 'host']);
  assert.deepEqual(startOf(players[3]).nativeConfig.reservedPlayers, players.map(entry => entry.account.accountId));
  for (const guest of players.slice(0, 3)) assert.deepEqual(startOf(guest).nativeConfig.reservedPlayers, players.map(entry => entry.account.accountId));
  for (const entry of settings) {
    assert.equal(entry.maxPlayers, 4);
    assert.equal(entry.relay.role, entry.role);
    assert.match(entry.relay.url, /^wss:\/\/saturnfn\.test\//);
  }
});

test('the elected host receives every participant’s own locker, each guest only its own', t => {
  const wardrobe = account => {
    const skin = `AthenaCharacter:CID_${account.displayName}`;
    return { stats: { attributes: { favorite_character: skin } }, items: { [skin]: { templateId: skin, attributes: {} } } };
  };
  const { player, queue, advance } = setup(t, { queueWaitMs: 40, profiles: { get: account => ({ data: { athena: wardrobe(account) },
    recordMatchTime: () => 0, recordLateGameResult: () => 0, recordMatchPlayed: () => 100, recordMatchRewards() {} }) } });
  const host = player({}, { latencyMs: 5, jitterMs: 1, cores: 16, memoryMb: 32768 }), guest = player();
  queue(guest); queue(host); advance(40);
  const character = config => config.cosmetics.find(cosmetic => cosmetic.slot === 'character').id;
  const hostConfig = startOf(host).nativeConfig, guestConfig = startOf(guest).nativeConfig;
  assert.equal(startOf(host).multiplayer.role, 'host');
  assert.equal(character(hostConfig), 'CID_Player1');
  assert.deepEqual(Object.fromEntries(hostConfig.players.map(entry => [entry.accountId, character(entry)])),
    { [host.account.accountId]: 'CID_Player1', [guest.account.accountId]: 'CID_Player2' });
  assert.deepEqual(hostConfig.players.map(entry => entry.accountId).sort(), [...hostConfig.reservedPlayers].sort());
  assert.deepEqual(hostConfig.players.find(entry => entry.accountId === guest.account.accountId).cosmetics, guestConfig.cosmetics);
  // Only lockers travel: no bot catalogue or other setting is repeated per player.
  assert.ok(hostConfig.players.every(entry => Object.keys(entry).sort().join() === 'accountId,cosmetics'));
  assert.equal(guestConfig.players, undefined);
});

test('the VPS draws each Battle Royale match’s chance and only its host receives it', t => {
  const { player, queue, advance } = setup(t, { queueWaitMs: 40 });
  for (const multiplayer of [true, false]) {
    const solo = queue(player({ multiplayer })); advance(40);
    const config = startOf(solo).nativeConfig;
    assert.deepEqual(planProblems(config.br), []);
    assert.equal(config.br.mode, 'solo'); assert.equal(config.br.bots, 50); assert.equal(config.brPlanHash, planHash(config.br));
    assert.equal(solo.job.battleRoyalePlan, config.br, 'the plan stays with the job for the reward caps');
  }
  const host = player({}, { latencyMs: 5, jitterMs: 1, cores: 16, memoryMb: 32768 }), guest = player();
  queue(guest); queue(host); advance(40);
  const hostConfig = startOf(host).nativeConfig, guestConfig = startOf(guest).nativeConfig;
  assert.equal(startOf(host).multiplayer.role, 'host');
  assert.deepEqual(planProblems(hostConfig.br), []);
  assert.equal(hostConfig.br.bots, 50);
  assert.equal(guestConfig.br, undefined); assert.equal(guestConfig.brPlanHash, undefined);
});

test('the VPS times the game’s own pings, so a launcher that understates its connection or hardware does not become host', t => {
  const { player, queue, advance } = setup(t, { queueWaitMs: 10000 });
  const liar = player({}, { latencyMs: 1, jitterMs: 0, cores: 1024, memoryMb: 4194304 });
  const honest = player({}, { latencyMs: 30, jitterMs: 2, cores: 8, memoryMb: 16384 });
  queue(liar); queue(honest);
  // A pong sent before its ping cannot know the random payload; the liar's Mac is really 150 ms away.
  liar.socket.receive(10, Buffer.alloc(8));
  for (let elapsed = 0; elapsed < 10000; elapsed += 2000) {
    advance(25); honest.socket.receive(10, honest.socket.pings.at(-1));
    advance(125); liar.socket.receive(10, liar.socket.pings.at(-1));
    advance(1850);
  }
  assert.ok(liar.socket.pings.length >= 5);
  assert.ok(liar.socket.pings.every(ping => ping.length === 8) && new Set(liar.socket.pings.map(String)).size === liar.socket.pings.length);
  assert.deepEqual([liar, honest].map(entry => startOf(entry).multiplayer.role), ['guest', 'host']);
  const pings = liar.socket.pings.length;
  advance(10000);
  assert.equal(liar.socket.pings.length, pings, 'the VPS stops pinging once the match is prepared');
});

test('without pong replies the launcher’s measurements still choose the host', t => {
  const { player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const slow = player({}, { latencyMs: 90, jitterMs: 2, cores: 8, memoryMb: 16384 });
  const fast = player({}, { latencyMs: 20, jitterMs: 2, cores: 8, memoryMb: 16384 });
  queue(slow); queue(fast); advance(40);
  assert.deepEqual([slow, fast].map(entry => startOf(entry).multiplayer.role), ['guest', 'host']);
});

test('an account the admin removed from hosting plays as a guest, and hosts only a match of its own', t => {
  const { player, queue, advance, blockedHosts } = setup(t, { queueWaitMs: 40 });
  const best = player({}, { latencyMs: 1, jitterMs: 0, cores: 12, memoryMb: 32768 });
  const other = player({}, { latencyMs: 80, jitterMs: 5, cores: 8, memoryMb: 16384 });
  blockedHosts.add(best.account.accountId);
  queue(best); queue(other); advance(40);
  assert.deepEqual([best, other].map(entry => startOf(entry).multiplayer.role), ['guest', 'host']);
  const alone = player();
  blockedHosts.add(alone.account.accountId);
  queue(alone); advance(40);
  assert.equal(startOf(alone).multiplayer.role, 'host', 'alone with bots, it only hosts itself');
});

test('legacy launchers have isolated games while capable launchers share their queue', t => {
  const { player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const modern = [queue(player()), queue(player())], legacy = queue(player({ multiplayer: false }));
  advance(40);
  assert.equal(modern[0].job.sessionId, modern[1].job.sessionId);
  assert.notEqual(legacy.job.sessionId, modern[0].job.sessionId);
  assert.equal(startOf(legacy).multiplayer, undefined);
});

test('fresh network measurements beat stale or missing measurements when choosing a host', t => {
  const { player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const stale = player({}, { latencyMs: 1, jitterMs: 0, cores: 64, memoryMb: 262144 });
  const missing = player({}, null);
  advance(90001);
  const fresh = player({}, { latencyMs: 200, jitterMs: 20, cores: 4, memoryMb: 8192 });
  [stale, missing, fresh].forEach(entry => queue(entry));
  advance(40);
  assert.deepEqual([stale, missing, fresh].map(entry => startOf(entry).multiplayer.role), ['guest', 'guest', 'host']);
});

test('a queue is split into cohorts of at most sixteen games', t => {
  const { player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const players = Array.from({ length: 17 }, () => queue(player()));
  advance(80);
  assert.ok(players.every(startOf));
  const cohorts = Map.groupBy(players, entry => entry.job.sessionId);
  assert.deepEqual([...cohorts.values()].map(members => members.length).sort((a, b) => a - b), [1, 16]);
  for (const members of cohorts.values()) {
    for (const entry of members) assert.equal(startOf(entry).multiplayer?.maxPlayers ?? 1, members.length);
  }
});

test('every game and relay must be ready before host Play, and guests wait until the host world is running', t => {
  const { coordinator, player, queue, step, advance, relayReady } = setup(t, { queueWaitMs: 40 });
  const host = player(), guest = player(), otherGuest = player();
  coordinator.registerNetwork(host.account, { latencyMs: 1, jitterMs: 0, cores: 8, memoryMb: 16384 }, host.address);
  [host, guest, otherGuest].forEach(entry => queue(entry));
  advance(40);
  assert.equal(startOf(host).multiplayer.role, 'host');
  assert.equal(coordinator.hostEvent(guest.account, { job: host.job.id, state: 'ready' }), false, 'a guest cannot prepare the host');
  assert.equal(step(host, 'ready'), true);
  assert.equal(step(guest, 'ready', { address: '127.0.0.1', port: 22001 }), true);
  assert.ok([host, guest, otherGuest].every(entry => !playOf(entry)));
  relayReady.set(otherGuest.job.id, false);
  assert.equal(step(otherGuest, 'ready', { address: '127.0.0.1', port: 22002 }), true);
  assert.ok([host, guest, otherGuest].every(entry => !playOf(entry)), 'opening the game without its relay cannot release the match');
  relayReady.set(otherGuest.job.id, true);
  step(otherGuest, 'ready', { address: '127.0.0.1', port: 22002 });
  assert.ok(playOf(host));
  assert.deepEqual(host.socket.closes.map(({ code, reason }) => ({ code, reason })), [{ code: 1000, reason: 'service.success.0' }]);
  assert.equal(playOf(guest), undefined, 'the guest must not travel while the host is still in the lobby');
  assert.deepEqual(guest.socket.closes, []);
  assert.equal(playOf(otherGuest), undefined);
  step(host, 'travelling');
  assert.equal(playOf(guest), undefined);
  step(host, 'running');
  assert.ok([host, guest, otherGuest].every(playOf));
  assert.ok([guest, otherGuest].every(entry => entry.socket.closes[0]?.code === 1000 && entry.socket.closes[0]?.reason === 'service.success.0'));
  assert.equal(new Set([host, guest, otherGuest].map(entry => playOf(entry).sessionId)).size, 1);
  assert.equal(new Set([host, guest, otherGuest].map(entry => playOf(entry).matchId)).size, 1);
  const sessionId = playOf(host).sessionId;
  const details = entry => coordinator.sessionDetails(sessionId, entry.account);
  assert.deepEqual([details(host).serverAddress, details(host).serverPort], ['127.0.0.1', 7777]);
  assert.deepEqual([details(guest).serverAddress, details(guest).serverPort], ['127.0.0.1', 22001]);
  assert.deepEqual([details(otherGuest).serverAddress, details(otherGuest).serverPort], ['127.0.0.1', 22002]);
  assert.throws(() => coordinator.session(player().account, sessionId), /introuvable/);
  assert.throws(() => coordinator.sessionDetails(sessionId, player().account), /introuvable/);
  coordinator.joined(guest.account, sessionId);
  assert.equal(coordinator.active.get(guest.account.accountId), guest.job, 'joining keeps the guest tracked with the host');
});

test('the elected host never receives a guest network address, and a guest cannot route around the relay', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
  const host = player(), guest = player(), otherGuest = player();
  // The VPS knows every public address (203.0.113.x here); the strongest Mac is elected so the host is known in advance.
  coordinator.registerNetwork(host.account, { latencyMs: 1, jitterMs: 0, cores: 8, memoryMb: 16384 }, host.address);
  [host, guest, otherGuest].forEach(entry => queue(entry));
  advance(40);
  assert.equal(startOf(host).multiplayer.role, 'host');
  // A guest may only hand its local relay endpoint to the VPS: a public or LAN address is a direct path to the host.
  for (const address of [guest.address, '192.168.1.20', 'evil.example', '0.0.0.0'])
    assert.throws(() => step(guest, 'ready', { address, port: 22001 }), /relais local/);
  step(host, 'ready');
  step(guest, 'ready', { address: '127.0.0.1', port: 22001 });
  step(otherGuest, 'ready', { address: '127.0.0.1', port: 22002 });
  step(host, 'travelling'); step(host, 'running');
  const sessionId = playOf(host).sessionId;
  for (const entry of [guest, otherGuest]) coordinator.joined(entry.account, sessionId);
  coordinator.gameSessionEvent(host.account, sessionId, 'players', { publicPlayers: [guest.account.accountId, otherGuest.account.accountId] });

  // Everything the host's launcher, game socket and game API calls received about this match.
  const seenByHost = JSON.stringify([host.events, host.socket.messages, coordinator.sessionDetails(sessionId, host.account),
    coordinator.playerSession(host.account, guest.account.accountId, sessionId),
    coordinator.playerSession(host.account, otherGuest.account.accountId, sessionId)]);
  for (const entry of [guest, otherGuest]) assert.ok(!seenByHost.includes(entry.address), `the host must not see ${entry.account.displayName}'s address`);
  assert.ok(!/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(seenByHost.replaceAll('127.0.0.1', '')), 'no IPv4 address but loopback reaches the host');
  // The host joins its relay through the VPS, which carries only a peer number for each guest.
  assert.match(startOf(host).multiplayer.relay.url, /^wss:\/\/saturnfn\.test\/v1\/matchmaking\/relay\?ticket=token-/);
  // Only a Linux match server takes direct UDP: a player's Mac stays behind the relay.
  for (const entry of [guest, otherGuest]) assert.equal(startOf(entry).multiplayer.relay.direct, undefined);
  // Guests, in turn, never learn the host's address: their game connects to their own local relay port.
  for (const entry of [guest, otherGuest]) {
    assert.equal(coordinator.sessionDetails(sessionId, entry.account).serverAddress, '127.0.0.1');
    assert.ok(!JSON.stringify([entry.events, entry.socket.messages]).includes(host.address));
  }
});

test('a failed running host stops every participant until native state recovery is supported', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
  const players = [queue(player()), queue(player())];
  advance(40);
  const host = players.find(entry => startOf(entry).multiplayer.role === 'host');
  const guest = players.find(entry => entry !== host), sessionId = host.job.sessionId;
  assert.equal(coordinator.hostEvent(guest.account, { job: host.job.id, state: 'failed', error: 'spoof' }), false);
  assert.equal(coordinator.active.get(host.account.accountId), host.job);
  step(host, 'ready'); step(guest, 'ready', { address: '127.0.0.1', port: 22001 });
  step(host, 'travelling'); step(host, 'running');
  coordinator.joined(guest.account, sessionId);
  step(host, 'failed', { error: 'Le host ne répond plus.' });
  for (const entry of players) {
    assert.ok(entry.events.some(event => event.type === 'match.cancel' && event.job === entry.job.id));
    assert.equal(entry.events.filter(event => event.type === 'match.start').length, 1);
    step(entry, 'ended');
  }
  assert.ok(players.every(entry => coordinator.status(entry.account.accountId).state === 'idle'));
  assert.equal(coordinator.sessions.has(sessionId), false);
  assert.equal(coordinator.tickets.size, 0);
  advance(600000);
  assert.equal(coordinator.active.size, 0);
});

test('preparation elects the best remaining Mac, rotates jobs and relay tickets, and waits for fresh readiness', t => {
  const { coordinator, player, queue, step, advance, createdRelays, removedRelays, relayReady, matches } = setup(t, { queueWaitMs: 40 });
  const host = player({}, { latencyMs: 1, jitterMs: 0, cores: 16, memoryMb: 32768 });
  const weaker = player({}, { latencyMs: 25, jitterMs: 2, cores: 4, memoryMb: 8192 });
  const stronger = player({}, { latencyMs: 25, jitterMs: 2, cores: 12, memoryMb: 32768 });
  [host, weaker, stronger].forEach(entry => queue(entry)); advance(40);
  const sessionId = host.job.sessionId, matchId = host.job.matchId;
  const oldIds = new Map([host, weaker, stronger].map(entry => [entry, entry.job.id]));
  const oldTickets = new Map([weaker, stronger].map(entry => [entry, startOf(entry).multiplayer.relay.url]));
  step(weaker, 'ready', { address: '127.0.0.1', port: 22001 });
  step(stronger, 'ready', { address: '127.0.0.1', port: 22002 });
  step(host, 'failed', { error: 'Hôte indisponible.' });

  assert.equal(coordinator.status(host.account.accountId).state, 'idle');
  assert.deepEqual(removedRelays, [matchId]);
  assert.equal(createdRelays.length, 2);
  for (const entry of [weaker, stronger]) {
    entry.job = coordinator.active.get(entry.account.accountId);
    const start = latestStartOf(entry);
    assert.ok(entry.job, 'a surviving game keeps its reservation');
    assert.notEqual(entry.job.id, oldIds.get(entry));
    assert.equal(coordinator.tickets.has(oldIds.get(entry)), false);
    assert.equal(start.job, entry.job.id);
    assert.deepEqual(start.nativeConfig.landingFeats, entry === stronger ? [] : undefined, 'only the elected host receives the landing roster');
    const ownSettings = ({ reservedPlayers, players, landingFeats, br, brPlanHash, ...settings }) => settings;
    assert.deepEqual(ownSettings(start.nativeConfig), ownSettings(startOf(entry).nativeConfig));
    // The new host gets a freshly drawn Battle Royale plan; the other stays a guest without one.
    assert.equal(Boolean(start.nativeConfig.br), entry === stronger);
    assert.deepEqual(start.nativeConfig.reservedPlayers, [weaker.account.accountId, stronger.account.accountId]);
    assert.deepEqual(start.nativeConfig.players?.map(player => player.accountId), entry === stronger
      ? [weaker.account.accountId, stronger.account.accountId] : undefined);
    assert.ok(!start.nativeConfig.reservedPlayers.includes(host.account.accountId), 'the departed host loses its native reservation');
    assert.equal(start.multiplayer.maxPlayers, 2);
    assert.notEqual(start.multiplayer.relay.url, oldTickets.get(entry));
    assert.equal(entry.job.sessionId, sessionId);
    assert.equal(entry.job.matchId, matchId);
    assert.equal(entry.job.ownerId, stronger.account.accountId);
    assert.equal(entry.job.state, 'starting');
    assert.ok(!playOf(entry));
    assert.equal(coordinator.hostEvent(entry.account, { job: oldIds.get(entry), state: 'ended' }), false);
    assert.equal(coordinator.hostEvent(entry.account, { job: oldIds.get(entry), state: 'failed' }), false);
  }
  assert.equal(latestStartOf(stronger).multiplayer.role, 'host');
  assert.equal(latestStartOf(stronger).multiplayer.relay.peerId, 0);
  assert.equal(latestStartOf(weaker).multiplayer.role, 'guest');
  assert.equal(matches.length, 0, 'preparation failover never credits a played match');
  step(stronger, 'ready');
  assert.ok(!playOf(stronger), 'the previous guest readiness cannot release the new host');
  relayReady.set(weaker.job.id, false);
  step(weaker, 'ready', { address: '127.0.0.1', port: 23001 });
  assert.ok(!playOf(stronger), 'the new relay must also be ready');
  relayReady.set(weaker.job.id, true);
  step(weaker, 'ready', { address: '127.0.0.1', port: 23001 });
  assert.ok(playOf(stronger));
  assert.ok(!playOf(weaker));
  step(stronger, 'travelling'); step(stronger, 'running');
  assert.ok(playOf(weaker));
  assert.equal(coordinator.sessionDetails(sessionId, stronger.account).ownerId, stronger.account.accountId);
  assert.equal(coordinator.sessionDetails(sessionId, weaker.account).serverPort, 23001);
  for (const event of ['players', 'start', 'heartbeat', 'stop', 'update'])
    assert.throws(() => coordinator.gameSessionEvent(host.account, sessionId, event, { publicPlayers: [host.account.accountId] }),
      error => error.status === 404, 'the former host cannot update the surviving session');
  assert.doesNotThrow(() => coordinator.gameSessionEvent(stronger.account, sessionId, 'players',
    { publicPlayers: [stronger.account.accountId, weaker.account.accountId] }));
  assert.throws(() => coordinator.updateSession(host.account, sessionId, {}), error => error.status === 404);
  assert.equal(coordinator.updateSession(stronger.account, sessionId, {}).ownerId, stronger.account.accountId);
  step(stronger, 'ended');
  assert.throws(() => coordinator.updateSession(host.account, sessionId, {}), error => error.status === 404,
    'a former host gets no terminal ACK for a session another host finished');
  assert.equal(coordinator.updateSession(stronger.account, sessionId, {}).ownerId, stronger.account.accountId);
});

test('terminal MCP updates acknowledge only the elected host and expire without restoring any session', t => {
  const { coordinator, player, queue, step, advance, removedRelays } = setup(t, { queueWaitMs: 40 });
  const participants = [queue(player()), queue(player())]; advance(40);
  const host = participants.find(entry => startOf(entry).multiplayer.role === 'host'), guest = participants.find(entry => entry !== host);
  step(host, 'ready'); step(guest, 'ready', { address: '127.0.0.1', port: 22001 });
  step(host, 'travelling'); step(host, 'running');
  coordinator.joined(guest.account, host.job.sessionId);
  const id = host.job.sessionId, details = coordinator.sessionDetails(id, host.account);
  step(host, 'ended');
  const removed = [...removedRelays], expiry = coordinator.endedSessionUpdates.get(id).expiresAt;
  for (const invalid of [null, [], 'invalid'])
    assert.throws(() => coordinator.updateSession(host.account, id, invalid), error => error.status === 400);
  assert.throws(() => coordinator.updateSession(guest.account, id, {}), error => error.status === 404);
  assert.throws(() => coordinator.updateSession(player().account, id, {}), error => error.status === 404);
  assert.throws(() => coordinator.updateSession(host.account, '0'.repeat(32), {}), error => error.status === 404);
  for (let index = 0; index < 700; ++index) {
    const ack = coordinator.updateSession(host.account, id, { publicPlayers: ['f'.repeat(32)], started: true });
    assert.deepEqual(ack.publicPlayers, details.publicPlayers);
    assert.deepEqual(ack.privatePlayers, details.privatePlayers);
    assert.equal(ack.openPublicPlayers, details.openPublicPlayers);
    assert.equal(ack.openPrivatePlayers, details.openPrivatePlayers);
    ack.publicPlayers.push('f'.repeat(32)); // callers cannot mutate the cached snapshot
  }
  assert.equal(coordinator.endedSessionUpdates.get(id).expiresAt, expiry, 'retries cannot extend terminal ACK retention');
  assert.deepEqual(Object.keys(coordinator.endedSessionUpdates.get(id).response).sort(),
    ['id', 'openPrivatePlayers', 'openPublicPlayers', 'ownerId', 'privatePlayers', 'publicPlayers'].sort(), 'no addresses, keys or native plans are retained');
  assert.equal(coordinator.sessions.size, 0);
  assert.equal(coordinator.active.size, 0);
  assert.equal(coordinator.tickets.size, 0);
  assert.deepEqual(removedRelays, removed);
  assert.throws(() => coordinator.sessionDetails(id, host.account), error => error.status === 404);
  assert.throws(() => coordinator.joined(host.account, id), error => error.status === 404);
  assert.throws(() => coordinator.gameSessionEvent(host.account, id, 'heartbeat'), error => error.status === 404);
  assert.throws(() => coordinator.playerSession(host.account, host.account.accountId, id), error => error.status === 404);
  advance(119999);
  assert.equal(coordinator.updateSession(host.account, id, {}).id, id);
  advance(1);
  assert.throws(() => coordinator.updateSession(host.account, id, {}), error => error.status === 404);
  assert.equal(coordinator.endedSessionUpdates.size, 0);
});

test('terminal MCP update snapshots stay bounded and exclude sessions never handed off', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 1 });
  let first, last;
  for (let index = 0; index < 257; ++index) {
    const participants = [queue(player()), queue(player())]; advance(1);
    const host = participants.find(entry => startOf(entry).multiplayer.role === 'host'), guest = participants.find(entry => entry !== host);
    step(host, 'ready'); step(guest, 'ready', { address: '127.0.0.1', port: 22001 });
    first ||= { account: host.account, id: host.job.sessionId };
    last = { account: host.account, id: host.job.sessionId };
    coordinator.endGroup(host.job.group, null);
  }
  assert.equal(coordinator.endedSessionUpdates.size, 256);
  assert.throws(() => coordinator.updateSession(first.account, first.id, {}), error => error.status === 404);
  assert.equal(coordinator.updateSession(last.account, last.id, {}).id, last.id);
  const participants = [queue(player()), queue(player())]; advance(1);
  const group = participants[0].job.group;
  coordinator.endGroup(group, null);
  assert.equal(coordinator.endedSessionUpdates.has(group.sessionId), false, 'unassigned sessions get no terminal ACK');
  coordinator.close();
  assert.equal(coordinator.endedSessionUpdates.size, 0);
});

test('preparation re-election rotates player encryption keys and transfers verification only after fresh handoff', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
  const host = queue(player({}, { latencyMs: 1, jitterMs: 0, cores: 16, memoryMb: 32768 }));
  const successor = queue(player({}, { latencyMs: 10, jitterMs: 0, cores: 8, memoryMb: 16384 }));
  const guest = queue(player({}, { latencyMs: 40, jitterMs: 2, cores: 4, memoryMb: 8192 }));
  advance(40);
  const sessionId = host.job.sessionId;
  const previousKeys = new Map([successor, guest].map(entry => [entry, entry.job.encryptionKey]));
  step(host, 'ready');
  step(successor, 'ready', { address: '127.0.0.1', port: 22001 });
  step(guest, 'ready', { address: '127.0.0.1', port: 22002 });
  step(host, 'travelling');
  step(host, 'failed', { error: 'Hôte indisponible.' });

  assert.equal(latestStartOf(successor).multiplayer.role, 'host');
  for (const entry of [successor, guest]) {
    assert.notEqual(entry.job.encryptionKey, previousKeys.get(entry));
    assert.equal(Buffer.from(entry.job.encryptionKey, 'base64').length, 32);
    assert.throws(() => coordinator.playerSession(entry.account, entry.account.accountId, sessionId), { status: 404 });
  }
  const verifyGuest = account => coordinator.playerSession(account, guest.account.accountId, sessionId);
  assert.throws(() => verifyGuest(host.account), { status: 403 });
  assert.throws(() => verifyGuest(successor.account), { status: 403 });
  step(successor, 'ready');
  step(guest, 'ready', { address: '127.0.0.1', port: 23001 });
  step(successor, 'travelling');
  assert.throws(() => verifyGuest(successor.account), { status: 403 }, 'the guest still awaits its new handoff');
  step(successor, 'running');

  const ownSession = coordinator.playerSession(guest.account, guest.account.accountId, sessionId);
  assert.deepEqual(verifyGuest(successor.account), ownSession);
  assert.notEqual(ownSession.key, previousKeys.get(guest));
  assert.throws(() => verifyGuest(host.account), { status: 403 });
  assert.throws(() => coordinator.playerSession(guest.account, successor.account.accountId, sessionId), { status: 403 });
});

for (const departure of ['ended', 'cancel', 'launcher']) {
  test(`a host ${departure} before running gives the remaining lobby game its own host`, t => {
    const { coordinator, player, queue, step, advance, removedRelays } = setup(t, { queueWaitMs: 40, agentGraceMs: 100 });
    const host = queue(player({}, { latencyMs: 1, jitterMs: 0, cores: 8, memoryMb: 16384 })), guest = queue(player()); advance(40);
    const sessionId = host.job.sessionId, matchId = host.job.matchId, previousGuestId = guest.job.id;
    step(host, 'ready'); step(guest, 'ready', { address: '127.0.0.1', port: 22001 });
    step(host, 'travelling');
    assert.ok(!playOf(guest), 'the guest is still in the lobby while its host travels');
    if (departure === 'ended') step(host, 'ended');
    else if (departure === 'cancel') coordinator.cancel(host.job);
    else { host.disconnectAgent(); advance(100); }
    guest.job = coordinator.active.get(guest.account.accountId);
    assert.ok(guest.job);
    assert.notEqual(guest.job.id, previousGuestId);
    assert.equal(coordinator.status(host.account.accountId).state, 'idle');
    assert.equal(latestStartOf(guest).multiplayer.role, 'host');
    assert.equal(latestStartOf(guest).multiplayer.maxPlayers, 1);
    assert.equal(latestStartOf(guest).multiplayer.relay, undefined);
    assert.equal(guest.job.sessionId, sessionId);
    assert.deepEqual(removedRelays, [matchId]);
    step(guest, 'ready');
    assert.ok(playOf(guest));
    step(guest, 'travelling'); step(guest, 'running');
    assert.equal(coordinator.status(guest.account.accountId).state, 'running');
  });
}

test('preparation re-election uses current measurements and excludes disconnected launchers', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
  const host = player({}, { latencyMs: 1, jitterMs: 0, cores: 64, memoryMb: 262144 });
  const stale = player({}, { latencyMs: 2, jitterMs: 0, cores: 64, memoryMb: 262144 });
  const offline = player(), available = player();
  [host, stale, offline, available].forEach(entry => queue(entry)); advance(40);
  advance(90001);
  coordinator.registerNetwork(available.account, { latencyMs: 200, jitterMs: 10, cores: 4, memoryMb: 8192 }, available.address);
  coordinator.registerNetwork(offline.account, { latencyMs: 1, jitterMs: 0, cores: 64, memoryMb: 262144 }, offline.address);
  offline.disconnectAgent();
  step(host, 'failed');
  assert.equal(latestStartOf(available).multiplayer.role, 'host');
  assert.equal(latestStartOf(stale).multiplayer.role, 'guest');
  assert.equal(offline.events.filter(event => event.type === 'match.start').length, 1);
  assert.equal(coordinator.active.has(offline.account.accountId), false);
});

test('a launcher without host reassignment support is never promoted after its host leaves', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
  const host = queue(player({}, { latencyMs: 1, jitterMs: 0, cores: 8, memoryMb: 16384 }));
  const legacy = queue(player({ reassignment: false })); advance(40);
  const sessionId = host.job.sessionId;
  assert.equal(startOf(legacy).multiplayer.role, 'guest');
  step(host, 'failed');
  assert.equal(legacy.events.filter(event => event.type === 'match.start').length, 1);
  assert.ok(legacy.events.some(event => event.type === 'match.cancel' && event.job === legacy.job.id));
  assert.equal(coordinator.active.size, 0);
  assert.equal(coordinator.tickets.size, 0);
  assert.equal(coordinator.sessions.has(sessionId), false);
});

test('a mixed cohort promotes a capable launcher and removes a faster legacy guest', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
  const host = queue(player({}, { latencyMs: 1, jitterMs: 0, cores: 64, memoryMb: 262144 }));
  const legacy = queue(player({ reassignment: false }, { latencyMs: 2, jitterMs: 0, cores: 64, memoryMb: 262144 }));
  const current = queue(player({}, { latencyMs: 200, jitterMs: 10, cores: 4, memoryMb: 8192 })); advance(40);
  step(host, 'failed');
  assert.equal(legacy.events.filter(event => event.type === 'match.start').length, 1);
  assert.ok(legacy.events.some(event => event.type === 'match.cancel' && event.job === legacy.job.id));
  assert.equal(coordinator.active.has(legacy.account.accountId), false);
  assert.equal(latestStartOf(current).multiplayer.role, 'host');
  assert.equal(latestStartOf(current).multiplayer.maxPlayers, 1);
  assert.equal(coordinator.active.size, 1);
});

test('a lost host relay during preparation replaces the reservation and revokes all old capabilities', t => {
  const { coordinator, player, queue, advance } = setup(t, { queueWaitMs: 40, relay: undefined });
  const players = [queue(player()), queue(player()), queue(player())]; advance(40);
  const host = players.find(entry => startOf(entry).multiplayer.role === 'host');
  const oldIds = players.map(entry => entry.job.id), oldUrls = players.map(entry => startOf(entry).multiplayer.relay.url);
  const sockets = players.map(entry => {
    const socket = new GameSocket(), url = new URL(startOf(entry).multiplayer.relay.url);
    coordinator.relay.upgrade({ method: 'GET', url: url.pathname + url.search, headers: {
      'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'), 'sec-websocket-version': '13', upgrade: 'websocket', connection: 'Upgrade',
    } }, socket);
    return socket;
  });
  sockets[players.indexOf(host)].destroy();
  const survivors = players.filter(entry => entry !== host);
  assert.equal(coordinator.active.has(host.account.accountId), false);
  assert.ok(survivors.every(entry => latestStartOf(entry).job !== oldIds[players.indexOf(entry)]));
  assert.equal(survivors.filter(entry => latestStartOf(entry).multiplayer.role === 'host').length, 1);
  assert.equal(coordinator.relay.matches.size, 1);
  assert.equal(coordinator.relay.jobs.size, 2);
  for (const id of oldIds) assert.equal(coordinator.relay.jobs.has(id), false);
  for (const address of oldUrls) assert.equal(coordinator.relay.tokens.has(new URL(address).searchParams.get('ticket')), false);
  assert.ok(sockets.every(socket => socket.destroyed));
});

test('successive preparation host failures use each connected survivor once and clean up when none remain', t => {
  const { coordinator, player, queue, advance, removedRelays } = setup(t, { queueWaitMs: 40 });
  const players = [queue(player()), queue(player()), queue(player())]; advance(40);
  const sessionId = players[0].job.sessionId;
  const failedIds = [];
  for (let remaining = players.length; remaining > 0; remaining--) {
    const job = [...coordinator.active.values()].find(entry => entry.isHost);
    assert.ok(job);
    assert.equal(coordinator.active.size, remaining);
    failedIds.push(job.id);
    coordinator.hostEvent(job.account, { job: job.id, state: 'failed' });
  }
  assert.equal(new Set(failedIds).size, players.length);
  assert.equal(coordinator.active.size, 0);
  assert.equal(coordinator.sessions.has(sessionId), false);
  assert.equal(coordinator.tickets.size, 0);
  assert.ok(removedRelays.length >= 2);
  advance(600000);
  assert.equal(coordinator.active.size, 0);
});

test('a departing guest revokes only its relay peer and releases the remaining ready games', t => {
  const { coordinator, player, queue, step, advance, removedPeers } = setup(t, { queueWaitMs: 40 });
  const players = [queue(player()), queue(player()), queue(player())];
  advance(40);
  const host = players.find(entry => startOf(entry).multiplayer.role === 'host');
  const [remaining, departing] = players.filter(entry => entry !== host);
  step(host, 'ready');
  step(remaining, 'ready', { address: '127.0.0.1', port: 22001 });
  assert.equal(playOf(host), undefined);
  coordinator.cancel(departing.job);
  assert.deepEqual(removedPeers, [departing.job.id]);
  assert.equal(coordinator.status(departing.account.accountId).state, 'idle');
  assert.ok(playOf(host));
  assert.equal(playOf(remaining), undefined);
  step(host, 'travelling'); step(host, 'running');
  assert.ok(playOf(remaining));
  assert.ok(!host.events.some(event => event.type === 'match.cancel'));
  assert.ok(!remaining.events.some(event => event.type === 'match.cancel'));
  assert.throws(() => coordinator.session(departing.account, host.job.sessionId), /introuvable/);
  assert.equal(coordinator.session(remaining.account, host.job.sessionId), remaining.job);
});

test('a guest can queue again after returning to the lobby without stopping the running host', t => {
  const { coordinator, player, queue, ticket, step, advance, removedPeers } = setup(t, { queueWaitMs: 40 });
  const players = [queue(player()), queue(player())];
  advance(40);
  const host = players.find(entry => startOf(entry).multiplayer.role === 'host'), guest = players.find(entry => entry !== host);
  step(host, 'ready'); step(guest, 'ready', { address: '127.0.0.1', port: 22001 });
  step(host, 'travelling'); step(host, 'running');
  const previous = guest.job;
  coordinator.joined(guest.account, previous.sessionId);
  ticket(guest);
  assert.notEqual(guest.job.id, previous.id);
  assert.equal(guest.job.state, 'ticket');
  assert.equal(coordinator.status(host.account.accountId).state, 'running');
  assert.equal(coordinator.tickets.has(previous.id), false);
  assert.deepEqual(removedPeers, [previous.id]);
  assert.throws(() => coordinator.session(guest.account, previous.sessionId), /introuvable/);
  assert.equal(coordinator.session(host.account, previous.sessionId), host.job);
  queue(guest); advance(40);
  assert.equal(guest.events.filter(event => event.type === 'match.start').length, 2);
  assert.equal(guest.events.filter(event => event.type === 'match.start').at(-1).multiplayer.maxPlayers, 1);
  assert.ok(!host.events.some(event => event.type === 'match.cancel'));
});

test('cancelling or disconnecting in the waiting window removes the game before election', t => {
  const { coordinator, player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const cancelled = queue(player()), disconnected = queue(player()), survivor = queue(player());
  coordinator.cancel(cancelled.job);
  disconnected.socket.destroy();
  assert.equal(coordinator.status(cancelled.account.accountId).state, 'idle');
  assert.equal(coordinator.status(disconnected.account.accountId).state, 'idle');
  advance(40);
  assert.equal(startOf(cancelled), undefined);
  assert.equal(startOf(disconnected), undefined);
  assert.ok(startOf(survivor));
  assert.equal(coordinator.tickets.has(cancelled.job.id), false);
  assert.equal(coordinator.tickets.has(disconnected.job.id), false);
});

test('closing the coordinator clears waiting timers and tickets', t => {
  const { coordinator, player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const waiting = queue(player());
  coordinator.close();
  advance(600000);
  assert.equal(startOf(waiting), undefined);
  assert.equal(coordinator.active.size, 0);
  assert.equal(coordinator.tickets.size, 0);
  assert.equal(coordinator.sessions.size, 0);
});

test('closing a preparing cohort cancels it without electing another host', t => {
  const { coordinator, player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const players = [queue(player()), queue(player()), queue(player())]; advance(40);
  coordinator.close(); advance(600000);
  assert.ok(players.every(entry => entry.events.filter(event => event.type === 'match.start').length === 1));
  assert.equal(coordinator.active.size, 0);
  assert.equal(coordinator.tickets.size, 0);
  assert.equal(coordinator.sessions.size, 0);
});

test('shutdown never releases a ready host while removing an earlier unready guest', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
  const guest = queue(player());
  const host = queue(player({}, { latencyMs: 1, jitterMs: 0, cores: 8, memoryMb: 16384 })); advance(40);
  step(host, 'ready');
  assert.ok(!playOf(host));
  coordinator.close();
  assert.ok(!playOf(host), 'removing the guest during shutdown must not open the readiness barrier');
  assert.ok(!playOf(guest));
  assert.equal(coordinator.active.size, 0);
});

const ARENA_BUCKET = '14190742:0:EU:Playlist_ShowdownAlt_Solo';

test('arena rejects older launchers and never treats duplicate tickets as additional players', t => {
  const { coordinator, player, ticket, queue, advance } = setup(t, { queueWaitMs: 40 });
  for (const legacy of [player(), player({ arena: true, multiplayer: false }), player({ arena: true, nativeConfig: false })])
    assert.throws(() => ticket(legacy, ARENA_BUCKET), error => error.status === 503);
  const first = queue(player({ arena: true }), ARENA_BUCKET), original = first.ticket;
  assert.deepEqual(ticket(first, ARENA_BUCKET), original);
  assert.equal(coordinator.active.size, 1);
  assert.throws(() => coordinator.startGroup([first.job, first.job]), /distincts/);
  advance(40);
  assert.equal(startOf(first), undefined);
});

test('arena waits for a real opponent after the collection window and reports no invented ETA', t => {
  const { coordinator, player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const first = queue(player({ arena: true }), ARENA_BUCKET);
  advance(2000);
  assert.equal(startOf(first), undefined);
  assert.equal(first.job.state, 'queued');
  const status = first.socket.messages.at(-1).payload;
  assert.equal(status.estimatedWaitSec, -1);
  assert.deepEqual(status.status, { minimumPlayers: 2, waitingForPlayers: true, bots: 0 });
  const second = queue(player({ arena: true }), ARENA_BUCKET);
  advance(1);
  assert.ok(startOf(first)); assert.ok(startOf(second));
  assert.equal(first.job.sessionId, second.job.sessionId);
  for (const entry of [first, second]) {
    assert.equal(startOf(entry).mode, 'arena');
    assert.deepEqual(startOf(entry).nativeConfig.arena, { season: 13, minHumans: 2, bots: 0 });
    assert.deepEqual(startOf(entry).nativeConfig.botCosmetics, []);
    assert.equal(startOf(entry).multiplayer.maxPlayers, 2);
  }
  assert.equal(coordinator.queues.size, 0);
});

test('a seventeenth arena player stays queued and never receives a one-player match', t => {
  const { player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const players = Array.from({ length: 17 }, () => queue(player({ arena: true }), ARENA_BUCKET));
  advance(40);
  assert.equal(players.filter(startOf).length, 16);
  assert.equal(startOf(players[16]), undefined);
  assert.equal(players[16].job.state, 'queued');
  advance(2000);
  assert.equal(startOf(players[16]), undefined);
  const eighteenth = queue(player({ arena: true }), ARENA_BUCKET); advance(1);
  assert.ok(startOf(eighteenth)); assert.ok(startOf(players[16]));
  assert.equal(eighteenth.job.sessionId, players[16].job.sessionId);
  assert.notEqual(eighteenth.job.sessionId, players[0].job.sessionId);
});

for (const departure of ['guest-cancel', 'guest-launcher', 'host-cancel']) {
  test(`arena cancels both reservations when ${departure} leaves only one player before start`, t => {
    const { coordinator, player, queue, advance } = setup(t, { queueWaitMs: 40 });
    const players = [queue(player({ arena: true }), ARENA_BUCKET), queue(player({ arena: true }), ARENA_BUCKET)]; advance(40);
    const host = players.find(entry => entry.job.isHost), guest = players.find(entry => !entry.job.isHost);
    if (departure === 'guest-launcher') guest.disconnectAgent();
    else coordinator.cancel(departure === 'host-cancel' ? host.job : guest.job);
    assert.equal(coordinator.active.size, 0);
    assert.equal(coordinator.sessions.size, 0);
    assert.equal(coordinator.tickets.size, 0);
    assert.ok(players.every(entry => !playOf(entry)));
    assert.ok(players.every(entry => entry.events.filter(event => event.type === 'match.start').length === 1));
  });
}

test('arena opens guest travel at listening, requires two authenticated joins and rejects launcher rewards', t => {
  const started = [];
  const { coordinator, player, queue, step, advance, matches, rewards } = setup(t, { queueWaitMs: 40,
    onArenaStarted: job => started.push({ matchId: job.matchId, roster: [...job.group.arenaRoster] }) });
  const players = [queue(player({ arena: true }), ARENA_BUCKET), queue(player({ arena: true }), ARENA_BUCKET)]; advance(40);
  const host = players.find(entry => entry.job.isHost), guest = players.find(entry => !entry.job.isHost);
  step(host, 'ready'); step(guest, 'ready', { address: '127.0.0.1', port: 22100 }); step(host, 'travelling');
  assert.equal(playOf(guest), undefined);
  assert.equal(step(host, 'running'), false);
  assert.equal(step(guest, 'listening'), false);
  assert.equal(step(host, 'listening'), true);
  assert.ok(playOf(guest)); assert.equal(matches.length, 0); assert.equal(started.length, 0);
  assert.equal(coordinator.sessionDetails(host.job.sessionId, host.account).attributes.PLAYLISTNAME_s, 'Playlist_ShowdownAlt_Solo');
  assert.equal(coordinator.sessionDetails(host.job.sessionId, host.account).started, false);
  coordinator.joined(host.account, host.job.sessionId);
  assert.equal(step(host, 'running'), true, 'the single native event is retained until the second HTTP join');
  assert.equal(host.job.group.nativeRunning, true);
  assert.equal(host.job.group.running, false);
  assert.equal(matches.length, 0); assert.equal(started.length, 0);
  coordinator.joined(guest.account, host.job.sessionId);
  assert.equal(host.job.state, 'running', 'the join completes startup without another native running event');
  assert.equal(matches.length, 2);
  assert.deepEqual(started, [{ matchId: host.job.matchId, roster: players.map(entry => entry.account.accountId) }]);
  step(host, 'running'); coordinator.joined(guest.account, host.job.sessionId);
  assert.equal(started.length, 1);
  assert.equal(step(host, 'rewards', { kills: 99, victory: true }), false);
  assert.equal(step(guest, 'rewards', { kills: 99, victory: true }), false);
  assert.deepEqual(rewards, []);
});

test('arena queue cancellation and expiration revoke the waiting ticket without spawning a host', t => {
  const { coordinator, player, queue, advance } = setup(t, { queueWaitMs: 40, timeoutMs: 100 });
  const cancelled = queue(player({ arena: true }), ARENA_BUCKET);
  coordinator.cancel(cancelled.job);
  const expired = queue(player({ arena: true }), ARENA_BUCKET);
  advance(100);
  assert.equal(startOf(cancelled), undefined); assert.equal(startOf(expired), undefined);
  assert.equal(coordinator.active.size, 0); assert.equal(coordinator.tickets.size, 0); assert.equal(coordinator.queues.size, 0);
});

test('arena refuses another build even when its playlist and launcher capabilities are valid', t => {
  const { player, ticket } = setup(t);
  for (const build of ['14113327', '14190743', '13920814', '17000000'])
    assert.throws(() => ticket(player({ arena: true }), `${build}:0:EU:Playlist_ShowdownAlt_Solo`), /14190742/);
});

test('arena validates the client release independently of the bucket network compatibility ID', t => {
  const { coordinator, player, ticket } = setup(t);
  const client = { userAgent: 'Fortnite/++Fortnite+Release-13.40-CL-14190742 Mac/14.0.0' };
  const networkBucket = '3707073513:0:EU:Playlist_ShowdownAlt_Solo';
  const first = player({ arena: true });
  assert.ok(ticket(first, networkBucket, client));
  assert.equal(first.job.buildUniqueId, '3707073513');
  assert.deepEqual(ticket(first, networkBucket, client), first.ticket, 'ticket retries retain the network ID');
  assert.equal(coordinator.active.size, 1);
  for (const userAgent of [undefined, '', 'node', 'Fortnite/++Fortnite+Release-13.30-CL-14113327 Mac/14.0.0',
    'Fortnite/++Fortnite+Release-13.40-CL-141907420 Mac/14.0.0',
    'Fortnite/++Fortnite+Release-14.00-CL-14190742 Mac/14.0.0'])
    assert.throws(() => ticket(player({ arena: true }), networkBucket, { userAgent }), /14190742/);
  assert.throws(() => ticket(player({ arena: true }), ARENA_BUCKET,
    { userAgent: 'Fortnite/++Fortnite+Release-13.30-CL-14113327 Mac/14.0.0' }), /14190742/);
});

test('a revoked launcher stream is neither online nor eligible to host, and receives no new credentials', t => {
  let valid = true;
  const { coordinator, player, queue, ticket, advance } = setup(t, { queueWaitMs: 40 });
  const revoked = queue(player({ arena: true, isAuthenticated: () => valid }), ARENA_BUCKET);
  const survivor = queue(player({ arena: true }), ARENA_BUCKET);
  const eventCount = revoked.events.length;
  valid = false;
  assert.equal(coordinator.agentOnline(revoked.account.accountId), false);
  assert.equal(coordinator.arenaAgent(revoked.account.accountId), undefined);
  assert.equal(coordinator.multiplayerAgent(revoked.account.accountId), undefined);
  assert.throws(() => ticket(revoked, ARENA_BUCKET), error => error.status === 503);
  coordinator.notifyAgent(revoked.account.accountId, { type: 'test.secret', relayToken: 'never-send' });
  assert.equal(revoked.events.length, eventCount);
  advance(40);
  assert.equal(coordinator.status(revoked.account.accountId).state, 'idle');
  assert.equal(startOf(revoked), undefined); assert.equal(startOf(survivor), undefined);
  assert.equal(survivor.job.state, 'queued');
});

for (const boundary of ['listening', 'running']) {
  test(`arena aborts at ${boundary} when the opponent session is revoked or its relay is inactive`, t => {
    let valid = true;
    const { coordinator, player, queue, step, advance, relayReady } = setup(t, { queueWaitMs: 40 });
    const host = queue(player({ arena: true }, { latencyMs: 1, jitterMs: 0, cores: 8, memoryMb: 16384 }), ARENA_BUCKET);
    const guest = queue(player({ arena: true, isAuthenticated: () => valid }), ARENA_BUCKET); advance(40);
    assert.equal(host.job.isHost, true);
    step(host, 'ready'); step(guest, 'ready', { address: '127.0.0.1', port: 22100 }); step(host, 'travelling');
    if (boundary === 'running') {
      step(host, 'listening'); coordinator.joined(host.account, host.job.sessionId); coordinator.joined(guest.account, host.job.sessionId);
      relayReady.set(guest.job.id, false);
    } else valid = false;
    assert.equal(step(host, boundary), false);
    assert.equal(coordinator.active.size, 0);
    assert.equal(coordinator.sessions.size, 0);
    assert.equal(host.job.reachedRunning, undefined);
  });
}

for (const ending of ['failed', 'cancel', 'shutdown', 'ended']) {
  test(`a started arena notifies durable cancellation once for ${ending}`, t => {
    const aborted = [];
    const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40,
      onArenaAborted: job => aborted.push(job.matchId) });
    const players = [queue(player({ arena: true }), ARENA_BUCKET), queue(player({ arena: true }), ARENA_BUCKET)]; advance(40);
    const host = players.find(entry => entry.job.isHost), guest = players.find(entry => !entry.job.isHost);
    step(host, 'ready'); step(guest, 'ready', { address: '127.0.0.1', port: 22100 }); step(host, 'travelling'); step(host, 'listening');
    coordinator.joined(host.account, host.job.sessionId); coordinator.joined(guest.account, host.job.sessionId); step(host, 'running');
    if (ending === 'cancel') coordinator.cancel(host.job);
    else if (ending === 'shutdown') coordinator.close();
    else step(host, ending);
    assert.deepEqual(aborted, ending === 'ended' ? [] : [host.job.matchId]);
    step(host, 'failed'); coordinator.cancel(host.job);
    assert.equal(aborted.length, ending === 'ended' ? 0 : 1);
    assert.equal(coordinator.active.size, 0);
  });
}

test('a second launcher stream during arena preparation cancels the stale assignment instead of blocking readiness', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
  const players = [queue(player({ arena: true }), ARENA_BUCKET), queue(player({ arena: true }), ARENA_BUCKET)]; advance(40);
  const host = players.find(entry => entry.job.isHost), guest = players.find(entry => !entry.job.isHost);
  step(host, 'ready');
  const replacementEvents = [];
  coordinator.connectAgent(guest.account, event => replacementEvents.push(event), { arena: true, nativeConfig: true, multiplayer: true });
  assert.equal(coordinator.active.size, 0);
  assert.equal(coordinator.sessions.size, 0);
  assert.ok(players.every(entry => !playOf(entry)));
  assert.deepEqual(replacementEvents.at(-1), { type: 'hello', job: null });
});

test('an older open stream cannot inherit an arena reservation after its selected launcher disconnects', t => {
  const { coordinator, player, queue, advance } = setup(t, { queueWaitMs: 40 });
  const first = player({ arena: true }), second = player({ arena: true });
  const closeSelected = coordinator.connectAgent(second.account, () => {}, { arena: true, nativeConfig: true, multiplayer: true });
  queue(first, ARENA_BUCKET); queue(second, ARENA_BUCKET); advance(40);
  assert.equal(coordinator.agents.get(second.account.accountId).size, 2);
  closeSelected();
  assert.equal(coordinator.agents.get(second.account.accountId).size, 1);
  assert.equal(coordinator.active.size, 0);
  assert.equal(coordinator.sessions.size, 0);
  assert.ok(!playOf(first)); assert.ok(!playOf(second));
});

test('match diagnostics log actual lifecycle transitions without reporting stale or out-of-order success', t => {
  const logs = [];
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40, log: line => logs.push(line) });
  const host = queue(player()); advance(40);
  assert.equal(coordinator.hostEvent(host.account, { job: 'stale-job', state: 'ready' }), false);
  step(host, 'running');
  assert.deepEqual(logs, []);
  step(host, 'ready'); step(host, 'ready'); step(host, 'running');
  step(host, 'travelling'); step(host, 'running'); step(host, 'ended');
  assert.deepEqual(logs, [
    'Match solo: role=host event=ready state=assigned',
    'Match solo: role=host event=travelling state=travelling',
    'Match solo: role=host event=running state=running',
    'Match solo: role=host event=ended state=running',
  ]);
  const before = logs.length;
  assert.equal(step(host, 'failed', { error: 'obsolete' }), false);
  assert.equal(logs.length, before);
});

test('match cancellation diagnostics bound errors and remove newlines, paths and credentials', t => {
  const logs = [];
  const { coordinator, player, queue } = setup(t, { log: line => logs.push(line) });
  const host = queue(player());
  const token = 'ab'.repeat(32), error = `Failed\nAuthorization Bearer ${token} account ${host.account.accountId} ` +
    `job ${host.job.id} at /Users/private/match-host.log and C:\\private\\secret.txt https://saturnfn.test/relay?ticket=${token} ${'x '.repeat(300)}`;
  coordinator.cancel(host.job, error);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^Match solo: role=host event=cancelled state=queued error=Failed Authorization Bearer \[redacted\]/);
  assert.ok(logs[0].length < 280);
  assert.ok(!/[\r\n\u0000]/.test(logs[0]));
  for (const secret of [token, host.account.accountId, host.job.id, '/Users/private', 'C:\\private', 'https://saturnfn.test'])
    assert.ok(!logs[0].includes(secret), secret);
  assert.match(logs[0], /\[path\]/); assert.match(logs[0], /\[url\]/);
});

test('another launcher for the same account cannot learn an active runner through hello and cancel it', t => {
  const { coordinator, player, queue, step, advance } = setup(t, { queueWaitMs: 40 });
  const host = queue(player()); advance(40);
  step(host, 'ready'); step(host, 'travelling'); step(host, 'running');
  const second = [], replacement = [], fourth = [];
  const capabilities = { nativeConfig: true, multiplayer: true, reassignment: true };
  coordinator.connectAgent(host.account, event => second.push(event), capabilities);
  assert.deepEqual(second, [{ type: 'hello', job: null }]);
  assert.equal(host.job.state, 'running');
  host.disconnectAgent();
  const receive = event => replacement.push(event);
  coordinator.connectAgent(host.account, receive, capabilities);
  assert.deepEqual(replacement, [{ type: 'hello', job: host.job.id }], 'a reconnect can reconcile the old runner');
  assert.equal(host.job.agent, receive);
  coordinator.connectAgent(host.account, event => fourth.push(event), capabilities);
  assert.deepEqual(fourth, [{ type: 'hello', job: null }], 'the reconnect now owns the still-active runner');
  assert.equal(coordinator.active.get(host.account.accountId), host.job);
});
