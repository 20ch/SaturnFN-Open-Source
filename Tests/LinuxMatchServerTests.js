'use strict';
// Tools/Darling/match-server.js: the local relay that lets the game under Darling (no TLS the VPS accepts) reach the VPS.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { Slot, darwinPath, startServiceProxy } = require('../Tools/Darling/match-server');

function certificate(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-proxy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
  if (made.status !== 0) return null;
  return { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) };
}

async function upstream(t, pair) {
  const seen = [];
  const sockets = new Map();
  const server = https.createServer(pair, (request, response) => {
    sockets.set(request.url, request.socket);
    if (request.url === '/v1/health') { response.writeHead(200); response.end(); return; }
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, host: request.headers.host, auth: request.headers.authorization, body });
      response.writeHead(201, { 'content-type': 'application/json', 'x-saturn': 'ok' });
      response.end(JSON.stringify({ echoed: body }));
    });
  });
  server.on('upgrade', (request, socket) => {
    const accept = crypto.createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    seen.push({ upgrade: request.url, host: request.headers.host });
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', data => socket.write(data));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { origin: `https://localhost:${server.address().port}`, seen, sockets };
}

test('the relay forwards the game\'s plain HTTP to the https origin, path, headers and body intact', async t => {
  const pair = certificate(t);
  if (!pair) return t.skip('openssl absent');
  const { origin, seen } = await upstream(t, pair);
  const proxy = await startServiceProxy(origin, 0, { ca: pair.cert });
  t.after(() => proxy.close());
  assert.match(proxy.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(`${proxy.url}/account/api/oauth/token?x=1`, { method: 'POST', headers: { authorization: 'basic abc' }, body: 'grant=1' });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('x-saturn'), 'ok');
  assert.deepEqual(await response.json(), { echoed: 'grant=1' });
  assert.deepEqual(seen[0], { method: 'POST', url: '/account/api/oauth/token?x=1', host: new URL(origin).host, auth: 'basic abc', body: 'grant=1' });
});

test('the relay carries WebSocket upgrades both ways', async t => {
  const pair = certificate(t);
  if (!pair) return t.skip('openssl absent');
  const { origin, seen } = await upstream(t, pair);
  const proxy = await startServiceProxy(origin, 0, { ca: pair.cert });
  t.after(() => proxy.close());
  const { port } = new URL(proxy.url);
  const socket = net.connect(Number(port), '127.0.0.1');
  t.after(() => socket.destroy());
  let received = '';
  const echoed = new Promise(resolve => socket.on('data', data => { received += data; if (received.includes('ping-frame')) resolve(); }));
  socket.write('GET /matchmaking/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  await new Promise(resolve => socket.once('data', resolve));
  socket.write('ping-frame');
  await echoed;
  assert.match(received, /^HTTP\/1\.1 101 Switching Protocols/);
  assert.deepEqual(seen[0], { upgrade: '/matchmaking/ws', host: new URL(origin).host });
});

test('the relay refuses a plain http target and answers 502 when the VPS is unreachable', async t => {
  assert.throws(() => startServiceProxy('http://127.0.0.1:1', 0), /https/);
  const proxy = await startServiceProxy('https://127.0.0.1:1', 0);
  t.after(() => proxy.close());
  assert.equal((await fetch(`${proxy.url}/lightswitch/api/service/bulk/status`)).status, 502);
});

test('the relay reserves its preconnected TLS socket for login requests', async t => {
  const pair = certificate(t);
  if (!pair) return t.skip('openssl absent');
  const { origin, sockets } = await upstream(t, pair);
  const proxy = await startServiceProxy(origin, 0, { ca: pair.cert });
  t.after(() => proxy.close());
  const stopWarming = await proxy.warmLogin();
  t.after(stopWarming);

  const login = '/account/api/oauth/token';
  const version = '/fortnite/api/v2/versioncheck/Mac?build=13.40';
  const telemetry = '/datarouter/api/v1/public/data';
  for (const route of [telemetry, login, version]) {
    const response = await fetch(proxy.url + route);
    assert.equal(response.status, 201);
    await response.arrayBuffer();
  }
  assert.equal(sockets.get(login), sockets.get('/v1/health'));
  assert.equal(sockets.get(version), sockets.get('/v1/health'));
  assert.notEqual(sockets.get(telemetry), sockets.get('/v1/health'));
});

test('each game starts without the direct calls flag and enables it only after Play is invoked', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-slot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const work = path.join(dir, 'slot1');
  const slot = new Slot({ work, hostDir: dir, logs: path.join(dir, 'logs'), prefix: path.join(dir, 'prefix') });
  const flag = path.join(work, 'direct-calls');
  fs.writeFileSync(flag, '');
  fs.writeFileSync(path.join(dir, 'run-headless-client.sh'), `#!/bin/sh
printf '%s' "$SATURN_DIRECT_CALLS_FLAG" > "$SATURN_LOG_DIR/flag-path"
test ! -e "\${SATURN_DIRECT_CALLS_FLAG#/Volumes/SystemRoot}"
`, { mode: 0o755 });
  slot.api.exchangeCode = async () => 'test-code';
  slot.api.matchmakingState = async () => 'idle';
  slot.waitFor = async (check, _seconds, what) => {
    if (what === 'menu principal') {
      const code = await new Promise(resolve => slot.game.child.once('exit', resolve));
      assert.equal(code, 0);
      assert.equal(fs.readFileSync(path.join(slot.game.logDir, 'flag-path'), 'utf8'), darwinPath(flag));
      // The start script is only a fixture. Simulate the game remaining open for matchmaking.
      slot.game.exited = false;
      return true;
    }
    return what === 'processus du jeu' ? { linux: 123, darwin: 45 } : check();
  };
  slot.uiState = () => 'UI.State.Athena.Frontend';
  let clicks = 0;
  const consoles = [];
  slot.probe = command => {
    // After Play, the waiting menu drops its frame rate after the flag is written.
    if (command.startsWith('console:')) { consoles.push(command); return 'executed=1'; }
    assert.equal(fs.existsSync(flag), false);
    if (command.startsWith('instances:')) return 'Button /Engine/Transient.Test.Button_Play';
    if (++clicks === 1) return 'called=0';
    slot.match = { job: 'job-1' };
    return 'called=1';
  };
  const startup = slot.startGame();
  const atLobby = new Promise(resolve => {
    const uiState = slot.uiState;
    slot.uiState = () => { resolve(); return uiState(); };
  });
  await Promise.race([startup, atLobby]);
  await Promise.resolve();
  assert.equal(fs.existsSync(flag), false);
  t.mock.timers.tick(10000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(clicks, 1);
  assert.equal(fs.existsSync(flag), false);
  t.mock.timers.tick(15000);
  await startup;
  assert.equal(clicks, 2);
  assert.equal(fs.existsSync(flag), true);
  assert.deepEqual(consoles, ['console:t.MaxFPS 10']);
});

test('the game waits out a stale reservation and retries Play until matchmaking sends a preload', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-search-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const slot = new Slot({ work: dir, logs: path.join(dir, 'logs') });
  slot.game = { exited: false };
  slot.uiState = () => 'UI.State.Athena.Frontend';
  let state = 'assigned', clicks = 0, accepted = false;
  slot.api.matchmakingState = async () => state;
  slot.probe = command => {
    if (command.startsWith('instances:')) return 'Button /Engine/Transient.Test.Button_Play';
    if (command.startsWith('console:')) return 'executed=1';
    clicks++;
    return 'called=1';
  };
  slot.startPreload = ({ job }) => { slot.match = { job }; };
  const search = slot.search().then(() => { accepted = true; });
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };

  await tick(0);
  await tick(10000);
  await tick(9 * 60000);
  assert.equal(clicks, 0, 'no Play while the old session is still assigned');
  state = 'cancelling';
  await tick(5000);
  assert.equal(clicks, 0, 'cancelling is not yet free');
  state = 'idle';
  await tick(5000);
  assert.equal(clicks, 1);
  assert.equal(accepted, false, 'Fortnite calling the handler is not a matchmaking confirmation');

  await tick(60000);
  assert.equal(clicks, 2, 'a click without a preload is retried');
  slot.handle({ type: 'match.preload', job: 'new-job' });
  await tick(2000);
  await search;
  assert.equal(accepted, true);
  assert.equal(clicks, 2);
});

test('a transport failure during server login or exchange-code retrieval retries before the game starts', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-slot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = 'https://example.com';
  const slot = new Slot({ work: path.join(dir, 'slot1'), logs: path.join(dir, 'logs'), server });
  const login = { token: 'test-token', accountId: '01'.repeat(16) };
  const code = '02'.repeat(16);
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const [route, request, body, result] of [
    ['login', () => slot.api.login(), login, login],
    ['exchange', () => slot.api.exchangeCode(), { code }, code],
  ]) {
    fetch.mock.resetCalls();
    fetch.mock.mockImplementation(async () => Response.json(body));
    fetch.mock.mockImplementationOnce(async () => {
      throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
    });
    const response = request();
    await Promise.resolve();
    assert.equal(fetch.mock.callCount(), 1);
    t.mock.timers.tick(1000);
    assert.deepEqual(await response, result);
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), Array(2).fill(`${server}/v1/auth/${route}`));
  }
});

test('a preloading server loads the map with its own reservation, then hands its host the match by a whole file', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-preload-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, 'slot1');
  const slot = new Slot({ work, hostDir: dir, gameRoot: path.join(dir, 'fortnite'), port: 7777, logs: path.join(dir, 'logs'), prefix: path.join(dir, 'prefix') });
  slot.game = { pid: { linux: 123, darwin: 45 }, exited: false, logDir: dir };
  slot.scheduleRestart = () => {};
  const next = [];
  slot.scheduleNextSearch = (reason, reusable) => next.push([reason, reusable]);
  const reports = [];
  slot.api.report = async (job, value) => { reports.push([job, value]); };
  let args = null, exit;
  slot.spawnHost = (job, hostArgs) => { args = hostArgs; return new Promise(resolve => { exit = resolve; }); };
  const server = 'a'.repeat(32), guest = 'b'.repeat(32);
  const running = slot.startPreload({ type: 'match.preload', job: 'job-1', reservedPlayers: [server] });
  await Promise.resolve();
  assert.ok(slot.match?.preload, 'the preload is the current match');
  assert.deepEqual(args.slice(0, 5), ['--attach', '--playlist', 'solo', '--bots', '0']);
  assert.equal(args[args.indexOf('--reserved-player') + 1], server);
  assert.equal(args[args.indexOf('--preload') + 1], darwinPath(path.join(work, 'match-arguments.txt')));
  assert.ok(args.includes('--dedicated') && args.includes('--lobby-managed'));
  const relay = { closed: new Promise(() => {}), close() { this.closedByAgent = true; } };
  slot.openRelay = async () => relay;
  const cosmetics = [{ slot: 'character', id: 'CID_001_Athena_Commando_F_Default', variants: [] },
    ...['backpack', 'pickaxe', 'glider', 'contrail'].map(slot => ({ slot, id: '', variants: [] }))];
  const nativeConfig = { schema: 1, mode: 'solo', cosmetics, botCosmetics: [], reservedPlayers: [server, guest] };
  await slot.deliverPreloadedMatch({ type: 'match.start', job: 'job-1', mode: 'solo', nativeConfig,
    multiplayer: { role: 'host', relay: { url: 'wss://x/relay', peerId: 0, role: 'host' } } });
  const file = fs.readFileSync(path.join(work, 'match-arguments.txt'), 'utf8').split('\n');
  assert.equal(file.pop(), '', 'the file ends with a newline');
  assert.ok(file.includes('--reserved-player') && file.includes(guest), 'the match names every participant');
  for (const option of ['--backpack', '--pickaxe', '--glider', '--contrail']) {
    const index = file.indexOf(option);
    assert.ok(index >= 0, `${option} is present`);
    assert.equal(file[index + 1], '', `${option} keeps its own empty argument`);
  }
  assert.equal(fs.existsSync(path.join(work, 'match-arguments.txt.tmp')), false);
  assert.deepEqual(reports.at(-1), ['job-1', { state: 'ready' }]);
  exit(0);
  await running;
  assert.equal(slot.match, null);
  assert.equal(relay.closedByAgent, true);
  assert.equal(fs.existsSync(path.join(work, 'match-arguments.txt')), false, 'the next game never reads a stale match');
  assert.deepEqual(next, [['fin de partie', true]], 'a host that exited cleanly leaves a game that can go back to its menu');
});

test('players who join before the bus reach the waiting host as numbered whole files; other matches get none', async t => {
  const { createLateGame, planHash } = require('../Server/Multiplayer/lategame-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-roster-')), work = path.join(dir, 'slot1');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(work, 'roster', '7'), { recursive: true });
  fs.writeFileSync(path.join(work, 'match-roster.txt'), '7 closed\n');
  const slot = new Slot({ work, hostDir: dir, logs: dir, prefix: dir, gameRoot: path.join(dir, 'fortnite') });
  slot.game = { pid: { linux: 1, darwin: 22 }, exited: false };
  slot.match = { job: 'job-1', abort: new AbortController() };
  const file = path.join(work, 'match-roster.txt'), read = () => fs.readFileSync(file, 'utf8').split('\n');
  assert.deepEqual(slot.rosterArguments({ lateJoins: true }), ['--roster-updates', darwinPath(file)]);
  assert.equal(fs.existsSync(file), false, 'the previous match’s players are gone');
  const lateGame = createLateGame({ log() {} }), ids = ['a', 'b', 'c'].map(letter => letter.repeat(32)), server = 'd'.repeat(32);
  const cosmetics = [{ slot: 'character', id: 'CID_001_Athena_Commando_F_Default', variants: [] },
    ...['backpack', 'pickaxe', 'glider', 'contrail'].map(slot => ({ slot, id: '', variants: [] }))];
  let plan = lateGame.plan('lategame_solo', 'match', ids.slice(0, 2).map(accountId => ({ accountId, partyKey: null })), 'seed');
  const send = (closed, job = 'job-1') => slot.handle({ type: 'match.roster', job, mode: 'lategame_solo', closed, nativeConfig: { schema: 1, mode: 'lategame_solo', cosmetics,
    botCosmetics: [], lategame: plan, planHash: planHash(plan), reservedPlayers: [server, ...plan.players.map(player => player.accountId)],
    players: plan.players.map(({ accountId }) => ({ accountId, cosmetics })) } });
  plan = lateGame.join(plan, { accountId: ids[2] });
  send(false);
  let lines = read();
  assert.equal(lines[0], '1 open');
  assert.equal(lines.filter(line => line === '--reserved-player').length, 4);
  const planFile = path.join(work, 'roster', '1', 'lategame-plan.txt');
  assert.equal(lines[lines.indexOf('--lategame-plan') + 1], darwinPath(planFile));
  assert.match(fs.readFileSync(planFile, 'utf8'), new RegExp(`^player ${ids[2]} 2 `, 'm'));
  send(true);
  assert.equal(read()[0], '2 closed');
  assert.ok(fs.existsSync(planFile), 'a host still reading the first update keeps its files');
  send(false, 'another-job');
  assert.equal(read()[0], '2 closed');
  plan = { ...plan, players: [] };
  send(false);
  assert.equal(read()[0], '2 closed', 'an invalid roster changes nothing');
  assert.deepEqual(slot.rosterArguments({}), []);
  send(true);
  assert.equal(fs.existsSync(file), false);
});

// ---- The same game for the next match (Slot.scheduleNextSearch)
function reusedSlot(t, { memory = 3 * 1024 ** 3, matches = 0, frontend = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-reuse-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const slot = new Slot({ work: path.join(dir, 'slot1'), hostDir: dir, logs: path.join(dir, 'logs'), prefix: path.join(dir, 'prefix') });
  const gameLog = path.join(dir, 'FortniteGame.log');
  // The previous menu is in the log already: only what the game writes after the match counts.
  fs.writeFileSync(gameLog, 'LoadMap(/Game/Maps/Frontend)\nUI State changing from [UI.State.Startup.SubgameSelect] to [UI.State.Athena.Frontend]\nLoadMap(/Game/Athena/Apollo/Maps/Apollo_Terrain)\n');
  slot.gameLog = () => gameLog;
  slot.game = { pid: { linux: 123, darwin: 45 }, exited: false, matches };
  slot.gameMemory = () => memory;
  const calls = [];
  slot.probe = command => {
    calls.push(command);
    if (command !== 'return-to-menu') return 'executed=0';
    if (frontend) fs.appendFileSync(gameLog, 'LoadMap(/Game/Maps/Frontend?closed)\nUI State changing from [UI.State.Athena.Loading] to [UI.State.Athena.Frontend]\n');
    return frontend ? '  requested=1' : '  requested=0';
  };
  slot.search = async () => { calls.push('search'); };
  slot.freshGame = async reason => { calls.push(`fresh:${reason}`); };
  return { slot, calls };
}

test('reconnecting keeps a parked preload and starts a new search when the VPS has lost it', async t => {
  const { slot, calls } = reusedSlot(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  slot.config.server = 'https://saturnfn.test';
  slot.config.gameRoot = slot.config.hostDir;
  slot.api.token = 'test-token';
  slot.api.report = async () => {};
  slot.returnToMenu = async () => { calls.push('return-to-menu'); };
  slot.spawnHost = (_job, _args, abort) => new Promise(resolve => abort.signal.addEventListener('abort', () => resolve(0), { once: true }));
  let state = 'parked';
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ matchmaking: { state } }));
  fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  const preload = slot.startPreload({ job: 'job-1', reservedPlayers: ['a'.repeat(32)] });
  const hello = { type: 'hello', job: null };
  const reconnect = slot.handle(hello);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetch.mock.callCount(), 1);
  t.mock.timers.tick(1000);
  await reconnect;
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(fetch.mock.calls[1].arguments[0], 'https://saturnfn.test/v1/me/presence');
  assert.equal(fetch.mock.calls[1].arguments[1].headers.Authorization, 'Bearer test-token');
  assert.equal(slot.match.job, 'job-1');
  assert.deepEqual(calls, []);

  state = 'idle';
  await slot.handle(hello);
  await preload;
  await slot.restart;
  assert.equal(slot.match, null);
  // The VPS lost the game's session with its own: the same game would refuse every player, so a fresh one signs in.
  assert.deepEqual(calls, ['fresh:le VPS a redémarré depuis la connexion du jeu']);
});

test('after the VPS stream dropped, the next search starts a fresh game even after a clean match', async t => {
  const { slot, calls } = reusedSlot(t);
  slot.game.vpsLost = true;
  slot.scheduleNextSearch('fin de partie', true);
  await slot.restart;
  assert.deepEqual(calls, ['fresh:le VPS a redémarré depuis la connexion du jeu']);
});

test('a delayed reconnect check cannot stop a preload that has since been assigned', async t => {
  const { slot } = reusedSlot(t);
  const match = { job: 'job-1', abort: new AbortController(), preload: { delivered: false } };
  slot.match = match;
  let reply;
  const state = t.mock.method(slot.api, 'matchmakingState', () => new Promise(resolve => { reply = resolve; }));
  const hello = { type: 'hello', job: null };
  const reconnect = slot.handle(hello);
  await slot.handle(hello);
  assert.equal(state.mock.callCount(), 1);
  match.preload.delivered = true;
  reply('idle');
  await reconnect;
  assert.equal(match.abort.signal.aborted, false);
});

test('after a clean match the same game goes back to its menu and searches again, without a new Fortnite', async t => {
  const { slot, calls } = reusedSlot(t);
  slot.scheduleNextSearch('fin de partie', true);
  await slot.restart;
  assert.deepEqual(calls, ['return-to-menu', 'search']);
  assert.equal(slot.game.matches, 1);
});

test('a game that refuses to leave, has hosted enough, holds too much memory or lost its host uncleanly is replaced', async t => {
  for (const [options, reusable, expected] of [
    [{ frontend: false }, true, [...Array(3).fill(['return-to-menu', 'console:disconnect']).flat(), 'fresh:fin de partie']],
    [{ matches: 3 }, true, ['fresh:fin de partie']],
    [{ memory: 8 * 1024 ** 3 }, true, ['fresh:fin de partie']],
    [{}, false, ['fresh:fin de partie']]
  ]) {
    const { slot, calls } = reusedSlot(t, options);
    slot.scheduleNextSearch('fin de partie', reusable);
    await slot.restart;
    assert.deepEqual(calls, expected, JSON.stringify(options));
  }
});

test('a match whose host crashed starts a fresh game; one it ended or we stopped reuses the game', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-host-exit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = 'a'.repeat(32), guest = 'b'.repeat(32);
  const cosmetics = [{ slot: 'character', id: 'CID_001_Athena_Commando_F_Default', variants: [] },
    ...['backpack', 'pickaxe', 'glider', 'contrail'].map(slot => ({ slot, id: '', variants: [] }))];
  const event = { type: 'match.start', job: 'job-2', mode: 'solo',
    nativeConfig: { schema: 1, mode: 'solo', cosmetics, botCosmetics: [], reservedPlayers: [server, guest] },
    multiplayer: { role: 'host', relay: { url: 'wss://x/v1/matchmaking/relay', peerId: 0, role: 'host' } } };
  for (const [code, reusable] of [[0, true], [1, false]]) {
    const slot = new Slot({ work: path.join(dir, `slot-${code}`), hostDir: dir, gameRoot: path.join(dir, 'fortnite'), port: 7777,
      logs: path.join(dir, 'logs'), prefix: path.join(dir, 'prefix') });
    slot.game = { pid: { linux: 123, darwin: 45 }, exited: false, logDir: dir, matches: 0 };
    slot.api.report = async () => {};
    slot.openRelay = async () => ({ closed: new Promise(() => {}), close() {} });
    slot.spawnHost = async () => code;
    const next = [];
    slot.scheduleNextSearch = (reason, value) => next.push(value);
    await slot.runMatch(event);
    assert.deepEqual(next, [reusable], `host exit ${code}`);
  }
});

// ---- Direct UDP between a guest's launcher and the server (openHostRelay; the launcher's side is Launcher/src/main/match-relay.ts)
const dgram = require('node:dgram');
const http = require('node:http');
const { RelayHub } = require('../Server/Multiplayer/relay');
const { openHostRelay, readConfig, isPublicIPv4 } = require('../Tools/Darling/match-server');
const DIRECT_MAGIC = Buffer.from('SaturnFN-direct\0', 'latin1');

async function relayWorld(t) {
  const hub = new RelayHub(), server = http.createServer();
  server.on('upgrade', (request, socket, head) => { if (!hub.upgrade(request, socket, head)) socket.destroy(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { hub.close(); server.closeAllConnections(); server.close(); });
  return { hub, url: token => `ws://127.0.0.1:${server.address().port}/v1/matchmaking/relay?ticket=${token}` };
}
async function udpSocket(t) {
  const socket = dgram.createSocket('udp4');
  await new Promise(resolve => socket.bind(0, '127.0.0.1', resolve));
  t.after(() => { try { socket.close(); } catch { /* closed */ } });
  return socket;
}
async function freeUdpPort() {
  const socket = dgram.createSocket('udp4');
  await new Promise(resolve => socket.bind(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}
const nextDatagram = (socket, timeout = 1500) => new Promise(resolve => {
  const timer = setTimeout(() => { socket.removeListener('message', receive); resolve(null); }, timeout);
  const receive = (data, remote) => { clearTimeout(timer); resolve({ data, remote }); };
  socket.once('message', receive);
});
const relayFrame = (peerId, data) => { const frame = Buffer.alloc(data.length + 2); frame.writeUInt16BE(peerId); data.copy(frame, 2); return frame; };
const nextRelayFrame = (ws, timeout = 1500) => new Promise(resolve => {
  const timer = setTimeout(() => resolve(null), timeout);
  ws.addEventListener('message', event => { clearTimeout(timer); resolve(Buffer.from(event.data)); }, { once: true });
});
async function directMatch(t, direct) {
  const { hub, url } = await relayWorld(t), game = await udpSocket(t), logs = [];
  const reservations = hub.create('direct', 'host', ['host', 'guest']), peerId = reservations.get('guest').peerId;
  const relay = await openHostRelay({ url: url(reservations.get('host').token), role: 'host', peerId: 0 }, game.address().port,
    new AbortController().signal, { direct, log: line => logs.push(line) });
  t.after(() => relay.close());
  const ws = new WebSocket(url(reservations.get('guest').token));
  ws.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  t.after(() => ws.close());
  const ping = () => ws.send(relayFrame(peerId, Buffer.concat([DIRECT_MAGIC, Buffer.from([1])])));
  return { hub, game, logs, ws, peerId, ping };
}
const hello = (peerId, token) => { const packet = Buffer.alloc(35); packet[0] = 1; packet.writeUInt16BE(peerId, 1); token.copy(packet, 3); return packet; };

test('a guest that asks through the VPS gets its own direct UDP route; a wrong token or a stranger gets nothing', async t => {
  const port = await freeUdpPort();
  const { game, logs, ws, peerId, ping } = await directMatch(t, { address: '127.0.0.1', port });
  const offered = nextRelayFrame(ws); ping();
  const offer = (await offered).subarray(2);
  assert.ok(offer.subarray(0, 16).equals(DIRECT_MAGIC)); assert.equal(offer[16], 2);
  assert.equal(offer.readUInt16BE(17), port);
  const token = Buffer.from(offer.subarray(19, 51));
  assert.equal(offer[51], 9); assert.equal(offer.subarray(52).toString('latin1'), '127.0.0.1');
  const launcher = await udpSocket(t), stranger = await udpSocket(t);
  launcher.send(hello(peerId, crypto.randomBytes(32)), port, '127.0.0.1');
  assert.equal(await nextDatagram(launcher, 300), null, 'a wrong token gets no acknowledgement');
  const acknowledged = nextDatagram(launcher); launcher.send(hello(peerId, token), port, '127.0.0.1');
  assert.deepEqual([...(await acknowledged).data], [2, 0, peerId]);
  // The guest's packet reaches the game from a local source; the game's reply goes back over UDP, not through the VPS.
  const atGame = nextDatagram(game); launcher.send(Buffer.from('\0move', 'latin1'), port, '127.0.0.1');
  const received = await atGame;
  assert.equal(received.data.toString(), 'move'); assert.equal(received.remote.address, '127.0.0.1');
  const reply = nextDatagram(launcher), viaRelay = nextRelayFrame(ws, 300);
  game.send('state', received.remote.port, '127.0.0.1');
  assert.equal((await reply).data.toString('latin1'), '\0state');
  assert.equal(await viaRelay, null, 'a guest with a direct route gets no copy through the VPS');
  // A source without a valid HELLO is never forwarded, even with the right data byte.
  const quiet = nextDatagram(game, 300); stranger.send(Buffer.from('\0spoof', 'latin1'), port, '127.0.0.1');
  assert.equal(await quiet, null);
  assert.deepEqual(logs, ['UDP direct : joueur 1 (1 en direct).']);
});

test('a direct route lasts only while the guest still pings through the VPS; replies fall back to the relay', async t => {
  const port = await freeUdpPort();
  const { game, ws, peerId, ping } = await directMatch(t, { address: '127.0.0.1', port });
  const offered = nextRelayFrame(ws); ping();
  const token = Buffer.from((await offered).subarray(2).subarray(19, 51));
  const launcher = await udpSocket(t);
  const acknowledged = nextDatagram(launcher); launcher.send(hello(peerId, token), port, '127.0.0.1');
  assert.ok(await acknowledged);
  const atGame = nextDatagram(game); launcher.send(Buffer.from('\0move', 'latin1'), port, '127.0.0.1');
  const source = (await atGame).remote.port;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(7000);
  // The VPS no longer vouches for this guest: no new route, and the game's packets take the relay again.
  launcher.send(hello(peerId, token), port, '127.0.0.1');
  assert.equal(await nextDatagram(launcher, 300), null);
  const viaRelay = nextRelayFrame(ws); game.send('late', source, '127.0.0.1');
  const frame = await viaRelay;
  assert.equal(frame.readUInt16BE(0), peerId); assert.equal(frame.subarray(2).toString(), 'late');
});

test('a server without direct UDP neither answers a direct request nor hands it to its game', async t => {
  const { game, ws, ping } = await directMatch(t, null);
  const offered = nextRelayFrame(ws, 300), atGame = nextDatagram(game, 300);
  ping();
  assert.equal(await offered, null); assert.equal(await atGame, null);
});

test('the direct address is a public IPv4, taken from the environment or disabled by SATURN_DIRECT=0', () => {
  const base = { SATURN_SERVER_URL: 'https://saturn.example/', SATURN_SERVER_USERNAME: 'Server1', SATURN_SERVER_PASSWORD: 'secret', SATURN_SLOT: '1' };
  assert.deepEqual(readConfig({ ...base, SATURN_DIRECT_ADDRESS: '192.0.2.72' }).direct, { address: '192.0.2.72', port: 7790 });
  assert.deepEqual(readConfig({ ...base, SATURN_SLOT: '2', SATURN_DIRECT_ADDRESS: '192.0.2.72' }).direct.port, 7791);
  assert.equal(readConfig({ ...base, SATURN_DIRECT: '0', SATURN_DIRECT_ADDRESS: '192.0.2.72' }).direct, null);
  assert.throws(() => readConfig({ ...base, SATURN_DIRECT_ADDRESS: '192.168.1.20' }), /IPv4 publique/);
  assert.throws(() => readConfig({ ...base, SATURN_DIRECT_ADDRESS: '192.0.2.72', SATURN_DIRECT_PORT: '80' }), /SATURN_DIRECT_PORT/);
  for (const address of ['10.0.0.1', '127.0.0.1', '172.20.1.1', '100.64.0.1', '169.254.1.1', '224.0.0.1', '0.1.2.3', 'example.com'])
    assert.equal(isPublicIPv4(address), false, address);
  assert.equal(isPublicIPv4('192.0.2.71'), true);
});
