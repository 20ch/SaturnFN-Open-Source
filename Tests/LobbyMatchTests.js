'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough, Readable } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { LobbyMatchmaking, parseBucket, readTestMode, lobbyHostArguments } = require('../Tools/Lobby/matchmaking');
const { createServer } = require('../Tools/Lobby/server');
const { ACCOUNT_ID } = require('../Tools/Lobby/profiles');

class Socket extends EventEmitter {
  constructor() { super(); this.output = []; this.destroyed = false; this.writableEnded = false; }
  write(data) { this.output.push(Buffer.from(data)); return true; }
  end(data) { if (data) this.write(data); this.writableEnded = true; }
  destroy() { this.destroyed = true; this.emit('close'); }
  messages() {
    return this.output.filter(data => data[0] === 0x81).map(data => JSON.parse(data.subarray((data[1] & 127) === 126 ? 4 : 2)));
  }
}
function fixture(t, options = {}) {
  const children = [];
  const manager = new LobbyMatchmaking('/tmp', { ...options, persist: false, checkClient: () => ({ pid: 123 }), spawnHost: () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.signals = []; child.kill = signal => { child.signals.push(signal); return true; };
    children.push(child); return child;
  } });
  t.after(() => manager.close());
  return { manager, children };
}
function ticket(manager, playlist = 'playlist_defaultsolo') {
  return manager.ticket(new URL(`http://localhost/ticket?bucketId=13920814:0:EU:${playlist}&player.platform=Mac`), ACCOUNT_ID, 3551);
}
function connect(manager, response, socket = new Socket(), id) {
  const url = new URL(response.serviceUrl);
  if (id) url.searchParams.set('ticket', id);
  manager.upgrade({ url: url.pathname + url.search, headers: {
    'sec-websocket-key': crypto.randomBytes(16).toString('base64'), 'sec-websocket-version': '13',
  } }, socket, Buffer.alloc(0));
  return socket;
}
function masked(text, opcode = 1) {
  const data = Buffer.from(text), mask = Buffer.from([1, 2, 3, 4]);
  for (let i = 0; i < data.length; ++i) data[i] ^= mask[i % 4];
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | data.length]), mask, data]);
}

test('lobby parses actual Mac BR buckets and refuses creative, playground and malformed inputs', () => {
  for (const [playlist, mode] of [['playlist_defaultsolo', 'solo'], ['Playlist_DefaultDuo', 'duo'], ['playlist_defaultsquad', 'squad']])
    assert.deepEqual(parseBucket(`13920814:0:EU:${playlist}`), { mode, region: 'EU', buildUniqueId: '13920814' });
  for (const value of [undefined, '', '13920814:0:EU:playlist_playgroundv2', '13920814:0:EU:playlist_creative', 'x:0:EU:playlist_defaultsolo'])
    assert.throws(() => parseBucket(value));
});

test('the offline lobby cannot start an arena game or bypass the VPS minimum-player check', t => {
  const { manager, children } = fixture(t);
  assert.throws(() => ticket(manager, 'Playlist_ShowdownAlt_Solo'), error => error.status === 503 && /deux joueurs/.test(error.message));
  assert.equal(manager.active, null);
  assert.equal(children.length, 0);
});

test('Play is withheld until native readiness; session and mode come from this job', t => {
  const { manager, children } = fixture(t), response = ticket(manager, 'playlist_defaultduo');
  assert.deepEqual(ticket(manager, 'playlist_defaultduo'), response);
  assert.throws(() => ticket(manager, 'playlist_defaultsolo'), error => error.status === 409);
  const unauthorized = connect(manager, response, new Socket(), 'unknown');
  assert.match(unauthorized.output[0].toString(), /403/); assert.equal(children.length, 0);
  const socket = connect(manager, response);
  assert.equal(children.length, 1);
  assert.deepEqual(socket.messages().map(message => message.payload.state), ['Connecting', 'Waiting', 'Queued']);
  assert.throws(() => manager.session(manager.active.sessionId));
  children[0].stdout.write('FORT_LOBBY_EVENT {"sta');
  assert.equal(socket.messages().some(message => message.name === 'Play'), false);
  children[0].stdout.write('te":"ready"}\n');
  const play = socket.messages().find(message => message.name === 'Play');
  assert.ok(play);
  const close = socket.output.find(data => data[0] === 0x88);
  assert.equal(close.readUInt16BE(2), 1000);
  assert.equal(close.subarray(4).toString(), 'service.success.0');
  assert.equal(socket.writableEnded, true, 'Fortnite needs successful matchmaking closure before it looks up the session');
  const session = manager.sessionDetails(play.payload.sessionId);
  assert.equal(session.attributes.PLAYLISTNAME_s, 'Playlist_DefaultDuo');
  assert.notEqual(session.ownerId, ACCOUNT_ID);
  assert.deepEqual(session.publicPlayers, []); assert.equal(session.totalPlayers, 0);
  assert.equal(session.serverAddress, '127.0.0.1'); assert.equal(session.serverPort, 7777); assert.equal(session.started, false);
  assert.throws(() => manager.sessionDetails('0'.repeat(32)), error => error.status === 404);
  // Matchmaking closes its socket on handoff; the host must survive this.
  socket.destroy(); assert.deepEqual(children[0].signals, []);
  children[0].stdout.write('FORT_LOBBY_EVENT {"state":"travelling"}\nFORT_LOBBY_EVENT {"state":"running"}\n');
  assert.equal(manager.status().state, 'running');
  children[0].emit('exit', 0);
  assert.equal(manager.status().state, 'idle');
  assert.ok(ticket(manager));
});

test('only a match that reaches running is reported as played, once', t => {
  let played = 0;
  const { manager, children } = fixture(t, { onMatchStarted: () => ++played });
  connect(manager, ticket(manager));
  children[0].stdout.write('FORT_LOBBY_EVENT {"state":"ready"}\nFORT_LOBBY_EVENT {"state":"travelling"}\n');
  assert.equal(played, 0);
  children[0].stdout.write('FORT_LOBBY_EVENT {"state":"running"}\nFORT_LOBBY_EVENT {"state":"running"}\n');
  assert.equal(played, 1);
  children[0].emit('exit', 0);
  connect(manager, ticket(manager)); children[1].emit('exit', 1);
  assert.equal(played, 1);
});

test('local rewards pass only cumulative counters from the current running host', t => {
  const rewards = [], { manager, children } = fixture(t, { onMatchRewards: (job, event) => rewards.push([job.matchId, event]) });
  connect(manager, ticket(manager));
  const job = manager.active;
  const report = event => children[0].stdout.write(`FORT_LOBBY_EVENT ${JSON.stringify(event)}\n`);
  report({ state: 'rewards', kills: 1, victory: false });
  assert.deepEqual(rewards, []);
  for (const state of ['ready', 'travelling', 'running']) report({ state });
  report({ state: 'rewards', kills: 2, victory: false, amount: 99999999 });
  report({ state: 'rewards', kills: 3, victory: true });
  assert.deepEqual(rewards, [[job.matchId, { kills: 2, victory: false, xp: 0 }], [job.matchId, { kills: 3, victory: true, xp: 0 }]]);
  assert.throws(() => manager.hostEvent(job, { state: 'rewards', kills: 2.5, victory: false }), /invalides/);
  assert.throws(() => manager.hostEvent(job, { state: 'rewards', kills: 1, victory: 'true' }), /invalides/);
  manager.cancel();
  report({ state: 'rewards', kills: 4, victory: true });
  children[0].emit('exit', 0);
  connect(manager, ticket(manager));
  manager.hostEvent(job, { state: 'rewards', kills: 5, victory: true });
  assert.equal(rewards.length, 2, 'cancelled and replaced jobs cannot credit another match');
  const { manager: guest } = fixture(t, { testMode: () => ({ role: 'guest', host: '192.168.1.20' }),
    onMatchRewards: () => rewards.push('guest') });
  connect(guest, ticket(guest));
  guest.hostEvent(guest.active, { state: 'rewards', kills: 1, victory: true });
  assert.equal(rewards.length, 2);
});

test('the local server persists kill and victory credits for its host account', t => {
  const saved = fs.mkdtempSync(path.join(os.tmpdir(), 'fort-lobby-rewards-'));
  t.after(() => fs.rmSync(saved, { recursive: true, force: true }));
  fs.writeFileSync(path.join(saved, 'cosmetics.json'), '[]');
  const server = createServer(saved), manager = server.matchmaking;
  t.after(() => manager.close());
  manager.checkClient = () => ({ pid: 123 });
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => true;
  manager.spawnHost = () => child;
  const read = () => JSON.parse(fs.readFileSync(path.join(saved, 'profiles.json')));
  const balance = read().common_core.items.Currency.quantity;
  connect(manager, ticket(manager));
  for (const event of [{ state: 'ready' }, { state: 'travelling' }, { state: 'running' },
    { state: 'rewards', kills: 2, victory: false }, { state: 'rewards', kills: 4, victory: true },
    { state: 'rewards', kills: 4, victory: true }, { state: 'rewards', kills: 1, victory: false }])
    child.stdout.write(`FORT_LOBBY_EVENT ${JSON.stringify(event)}\n`);
  assert.equal(read().common_core.items.Currency.quantity, balance + 4 * 50 + 100);
  assert.equal(read().athena.stats.attributes.lifetime_wins, 1);
  child.emit('exit', 0);
});

test('queue cancellation restores native hooks before permitting another host', t => {
  const { manager, children } = fixture(t), socket = connect(manager, ticket(manager));
  const cancel = masked('{"name":"Cancel"}');
  socket.emit('data', cancel.subarray(0, 3)); socket.emit('data', cancel.subarray(3));
  assert.deepEqual(children[0].signals, ['SIGTERM']);
  assert.equal(manager.status().state, 'cancelling');
  assert.throws(() => ticket(manager), error => error.status === 409);
  children[0].stdout.write('FORT_LOBBY_EVENT {"state":"ready"}\n');
  assert.equal(socket.messages().some(message => message.name === 'Play'), false);
  children[0].emit('exit', 1);
  assert.equal(manager.status().state, 'idle');
});

test('Fortnite text ping receives pong while native preparation stays active', t => {
  const { manager, children } = fixture(t), socket = connect(manager, ticket(manager));
  const ping = masked('ping');
  socket.emit('data', ping.subarray(0, 3)); socket.emit('data', ping.subarray(3));
  assert.ok(socket.output.some(data => data[0] === 0x81 && data.subarray(2).toString() === 'pong'));
  assert.equal(socket.destroyed, false);
  assert.equal(manager.status().state, 'starting');
  assert.deepEqual(children[0].signals, []);
});

test('native attach failure reports a matchmaking error without announcing Play', t => {
  const { manager, children } = fixture(t), socket = connect(manager, ticket(manager));
  const ping = masked('hello', 9); socket.emit('data', ping);
  assert.ok(socket.output.some(data => data[0] === 0x8a));
  children[0].emit('exit', 1);
  assert.ok(socket.messages().some(message => message.name === 'Error'));
  assert.equal(socket.messages().some(message => message.name === 'Play'), false);
  assert.equal(manager.status().state, 'idle');
});

test('queue disconnect cancels a host and ticket expiry does not leave it reusable', async t => {
  const { manager, children } = fixture(t), socket = connect(manager, ticket(manager));
  socket.destroy(); assert.deepEqual(children[0].signals, ['SIGTERM']);
  children[0].emit('exit', 0);
  manager.timeoutMs = 15;
  const expired = ticket(manager);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(manager.status().state, 'idle');
  assert.match(connect(manager, expired).output[0].toString(), /403/);
});

function request(server, route, { method = 'GET', body, token } = {}) {
  return new Promise(resolve => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(req, { method, url: route, headers: { 'content-type': 'application/json', ...(token ? { authorization: `bearer ${token}` } : {}) } });
    const res = Object.assign(new EventEmitter(), { headersSent: false, writeHead(status, headers) { this.status = this.statusCode = status; this.headers = headers || {}; this.headersSent = true; },
      end(data) { this.emit('finish'); resolve({ status: this.status, json: data && this.headers['Content-Type'] === 'application/json' ? JSON.parse(data) : null }); } });
    server.emit('request', req, res);
  });
}

test('real HTTP route handler authenticates lobby tickets, routes sessions and leaves XMPP separate', async t => {
  const saved = fs.mkdtempSync(path.join(os.tmpdir(), 'fort-lobby-br-test-'));
  t.after(() => fs.rmSync(saved, { recursive: true, force: true }));
  fs.writeFileSync(path.join(saved, 'cosmetics.json'), JSON.stringify(['AthenaCharacter:CID_028_Athena_Commando_F']));
  const { manager, children } = fixture(t), server = createServer(saved, { matchmaking: manager });
  const login = await request(server, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'password' } });
  const token = login.json.access_token;
  const route = `/fortnite/api/game/v2/matchmakingservice/ticket/player/${ACCOUNT_ID}?bucketId=13920814:0:EU:playlist_defaultsquad&player.platform=Mac`;
  assert.equal((await request(server, route)).status, 401);
  assert.equal((await request(server, route.replace('defaultsquad', 'creative'), { token })).status, 400);
  const response = await request(server, route, { token }); assert.equal(response.status, 200);
  const url = new URL(response.json.serviceUrl), socket = new Socket();
  server.emit('upgrade', { url: url.pathname + url.search, headers: {
    'sec-websocket-key': crypto.randomBytes(16).toString('base64'), 'sec-websocket-version': '13',
  } }, socket, Buffer.alloc(0));
  assert.equal(socket.output.filter(data => data.toString().startsWith('HTTP/1.1')).length, 1);
  assert.equal(socket.output.some(data => data.toString().includes('xmpp')), false);
  children[0].stdout.write('FORT_LOBBY_EVENT {"state":"ready"}\n');
  const id = manager.active.sessionId;
  assert.equal((await request(server, `/fortnite/api/game/v2/matchmaking/account/${ACCOUNT_ID}/session/${id}`, { token })).status, 200);
  assert.equal((await request(server, `/fortnite/api/matchmaking/session/${id}`, { token })).json.attributes.PLAYLISTNAME_s, 'Playlist_DefaultSquad');
  assert.equal((await request(server, `/fortnite/api/matchmaking/session/${id}/join`, { method: 'POST', token })).status, 204);
  assert.equal((await request(server, '/fortnite/api/matchmaking/session/' + '0'.repeat(32), { token })).status, 404);
});

test('a match that reached running reports its end once, with its result', t => {
  const results = [];
  const { manager, children } = fixture(t, { onMatchFinished: (job, result) => results.push(result) });
  const run = index => {
    connect(manager, ticket(manager));
    children[index].stdout.write('FORT_LOBBY_EVENT {"state":"ready"}\nFORT_LOBBY_EVENT {"state":"travelling"}\nFORT_LOBBY_EVENT {"state":"running"}\n');
  };
  run(0); children[0].emit('exit', 0);
  assert.deepEqual(results, ['completed']);
  connect(manager, ticket(manager)); children[1].emit('exit', 1);
  assert.deepEqual(results, ['completed']);
  run(2); manager.cancel(manager.active, 'boom'); children[2].emit('exit', null, 'SIGTERM');
  run(3); manager.cancel(); children[3].emit('exit', null, 'SIGTERM');
  assert.deepEqual(results, ['completed', 'failed', 'cancelled']);
});

test('two-Mac test mode: the file picks host or guest, anything else stays solo', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fort-two-mac-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'multiplayer-test.json'), write = value => fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  assert.equal(readTestMode(dir), null);
  write({ role: 'host' }); assert.deepEqual(readTestMode(dir), { role: 'host', guests: 1 });
  write({ role: 'host', guests: 3 }); assert.deepEqual(readTestMode(dir), { role: 'host', guests: 3 });
  write({ role: 'guest', host: ' 192.168.1.20 ' }); assert.deepEqual(readTestMode(dir), { role: 'guest', host: '192.168.1.20' });
  write({ role: 'guest', host: 'mac-de-nova.local' }); assert.deepEqual(readTestMode(dir), { role: 'guest', host: 'mac-de-nova.local' });
  for (const value of [{ role: 'guest', host: '127.0.0.1' }, { role: 'guest', host: 'localhost' }, { role: 'guest', host: '1.2.3.4:7777' },
    { role: 'guest', host: 'a b' }, { role: 'guest', host: '300.1.1.1' }, { role: 'guest' }, { role: 'other' }, '{broken'])
  { write(value); assert.equal(readTestMode(dir), null, JSON.stringify(value)); }
  assert.deepEqual(lobbyHostArguments(null), ['--lobby-managed']);
  assert.deepEqual(lobbyHostArguments({ role: 'host', guests: 1 }), ['--lobby-managed', '--expect-humans', '2']);
});

test('a guest joins the host Mac: no host here, the session points at it, and the join frees the lobby', t => {
  const { manager, children } = fixture(t, { testMode: () => ({ role: 'guest', host: '192.168.1.20' }) });
  const socket = connect(manager, ticket(manager));
  assert.equal(children.length, 0, 'no host is started on a guest Mac');
  const play = socket.messages().find(message => message.name === 'Play');
  assert.ok(play);
  const session = manager.sessionDetails(play.payload.sessionId);
  assert.deepEqual([session.serverAddress, session.serverPort, session.ownerName], ['192.168.1.20', 7777, 'Hôte SaturnFN']);
  assert.equal(manager.status().state, 'assigned');
  manager.joined(play.payload.sessionId);
  assert.equal(manager.active, null);
  assert.deepEqual(manager.status(), { state: 'idle' });
  // The next search starts a new job, even when a guest never sent its join.
  const again = connect(manager, ticket(manager));
  assert.ok(again.messages().some(message => message.name === 'Play'));
  assert.doesNotThrow(() => ticket(manager));
});
