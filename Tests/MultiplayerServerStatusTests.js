'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { AccountStore } = require('../Server/Multiplayer/store');
const { MatchCoordinator } = require('../Server/Multiplayer/matchmaking');
const { createServer } = require('../Server/Multiplayer/server');

const AGENT = { nativeConfig: true, multiplayer: true, lateGame: true, arena: true };
const skin = 'AthenaCharacter:CID_Test';
const athena = { stats: { attributes: { favorite_character: skin } }, items: { [skin]: { templateId: skin, attributes: {} } } };

class GameSocket extends EventEmitter {
  constructor() { super(); this.destroyed = false; this.writableEnded = false; }
  setNoDelay() {}
  write() { return true; }
  end() { this.writableEnded = true; }
  destroy() { this.destroyed = true; this.emit('close'); }
}

function world(t, { servers = 1 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-server-status-'));
  const store = new AccountStore(path.join(dir, 'test.db'));
  let sequence = 0, relayConnected = true;
  const register = () => store.register({ username: `User${++sequence}`, invite: store.createInvite(), passwordHash: 'test' });
  const hosts = Array.from({ length: servers }, register);
  const coordinator = new MatchCoordinator({ store, dedicatedHosts: hosts.map(account => account.accountId),
    profiles: { get: () => ({ data: { athena }, recordMatchPlayed: () => 0, recordMatchTime: () => 0,
      recordLateGameResult: () => 0 }), forget() {} }, log: () => {}, queueWaitMs: 40,
    relay: { ready: () => relayConnected, create: (matchId, hostId, ids) => new Map(ids.map((id, index) =>
      [id, { token: `token${index}`, peerId: index, role: id === hostId ? 'host' : 'guest' }])),
      remove() {}, removePeer() {}, close() {}, upgrade: () => false } });
  t.after(() => { coordinator.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const connect = (account, options = {}) => {
    const disconnect = coordinator.connectAgent(account, () => {}, { ...AGENT, ...options });
    return { account, disconnect };
  };
  const queue = entry => {
    const ticket = coordinator.ticket(entry.account,
      new URL('https://saturnfn.test/ticket?bucketId=14190742:0:EU:Playlist_Showdown_Solo&player.platform=Mac'), 'https://saturnfn.test');
    entry.job = coordinator.active.get(entry.account.accountId);
    entry.socket = new GameSocket();
    assert.equal(coordinator.upgrade({ url: new URL(ticket.serviceUrl).pathname + new URL(ticket.serviceUrl).search,
      headers: { 'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'), 'sec-websocket-version': '13' } },
    entry.socket, Buffer.alloc(0)), true);
    return entry;
  };
  const step = (entry, state, extra = {}) => coordinator.hostEvent(entry.account, { job: entry.job.id, state, ...extra });
  return { store, coordinator, hosts, connect, queue, step, player: () => connect(register()),
    relay: online => { relayConnected = online; } };
}

test('server status counts only configured, compatible, authenticated host agents', t => {
  const { coordinator, hosts, connect, player } = world(t, { servers: 2 });
  const expected = { configured: 2, connected: 0, ready: 0, busy: 0 };
  assert.deepEqual(coordinator.serverStatus(), expected);
  player();
  connect(hosts[0], { nativeConfig: false });
  connect(hosts[1], { lateGame: false });
  assert.deepEqual(coordinator.serverStatus(), expected);
  let authenticated = true;
  const first = connect(hosts[0], { isAuthenticated: () => authenticated });
  assert.deepEqual(coordinator.serverStatus(), { ...expected, connected: 1 });
  authenticated = false;
  assert.deepEqual(coordinator.serverStatus(), expected);
  authenticated = true;
  first.disconnect();
  assert.deepEqual(coordinator.serverStatus(), expected);
});

test('a ready host requires its parked game connection and loses readiness when that game exits', t => {
  const { coordinator, hosts, connect, queue } = world(t);
  let authenticated = true;
  const host = connect(hosts[0], { isAuthenticated: () => authenticated });
  assert.deepEqual(coordinator.serverStatus(), { configured: 1, connected: 1, ready: 0, busy: 0 });
  queue(host);
  assert.deepEqual(coordinator.serverStatus(), { configured: 1, connected: 1, ready: 1, busy: 0 });
  authenticated = false;
  assert.deepEqual(coordinator.serverStatus(), { configured: 1, connected: 0, ready: 0, busy: 0 });
  authenticated = true;
  host.socket.destroy();
  assert.deepEqual(coordinator.serverStatus(), { configured: 1, connected: 1, ready: 0, busy: 0 });
  host.disconnect();
  assert.deepEqual(coordinator.serverStatus(), { configured: 1, connected: 0, ready: 0, busy: 0 });
});

test('a host stays busy after matchmaking handoff only while its relay and agent remain connected', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 });
  const { coordinator, hosts, connect, queue, player, step, relay } = world(t, { servers: 2 });
  const host = queue(connect(hosts[0])), standby = queue(connect(hosts[1]));
  const players = [queue(player()), queue(player())];
  // LateGame Solo waits 10 s more for the second player.
  t.mock.timers.tick(10040);
  assert.deepEqual(coordinator.serverStatus(), { configured: 2, connected: 2, ready: 1, busy: 1 });
  step(host, 'ready');
  for (const [index, guest] of players.entries()) step(guest, 'ready', { address: '127.0.0.1', port: 22100 + index });
  step(host, 'travelling'); step(host, 'listening');
  for (const entry of [host, ...players]) coordinator.joined(entry.account, host.job.sessionId);
  step(host, 'running');
  assert.equal(host.socket.writableEnded, true, 'matchmaking socket closes as part of a successful handoff');
  assert.deepEqual(coordinator.serverStatus(), { configured: 2, connected: 2, ready: 1, busy: 1 });
  relay(false);
  assert.deepEqual(coordinator.serverStatus(), { configured: 2, connected: 2, ready: 1, busy: 0 });
  relay(true);
  host.disconnect();
  assert.deepEqual(coordinator.serverStatus(), { configured: 2, connected: 1, ready: 1, busy: 0 });
  standby.socket.destroy();
  assert.deepEqual(coordinator.serverStatus(), { configured: 2, connected: 1, ready: 0, busy: 0 });
});

async function startHttp(t, { store, game = null }) {
  const logs = [], server = createServer({ store, game, log: line => logs.push(line) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const get = async suffix => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/health${suffix}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  return { get, logs };
}

test('extended public health reports unavailable game services and leaves ordinary health unchanged', async t => {
  const { store } = world(t, { servers: 0 });
  const { get, logs } = await startHttp(t, { store });
  const basic = { service: 'saturnfn', protocolVersion: 2, game: false };
  assert.deepEqual(await get(''), basic);
  assert.deepEqual(await get('?servers=0'), basic);
  assert.deepEqual(await get('?servers=1'), { ...basic, servers: { matchmaking: false,
    game: { configured: 0, connected: 0, ready: 0, busy: 0 } } });
  assert.deepEqual(logs, []);
});

test('extended public health exposes fresh aggregate host readiness without account or connection details', async t => {
  const { store, coordinator, hosts, connect, queue } = world(t);
  const { get } = await startHttp(t, { store, game: { matchmaking: coordinator, close: () => {} } });
  const host = queue(connect(hosts[0]));
  assert.deepEqual(await get(''), { service: 'saturnfn', protocolVersion: 2, game: true });
  const first = await get('?servers=1');
  assert.deepEqual(first, { service: 'saturnfn', protocolVersion: 2, game: true,
    servers: { matchmaking: true, game: { configured: 1, connected: 1, ready: 1, busy: 0 } } });
  assert.ok(!JSON.stringify(first).includes(host.account.accountId));
  host.socket.destroy();
  assert.equal((await get('?servers=1')).servers.game.ready, 0);
});
