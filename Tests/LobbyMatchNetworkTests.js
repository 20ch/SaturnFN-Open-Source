'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const net = require('node:net');
const crypto = require('node:crypto');
const { createServer } = require('../Tools/Lobby/server');
const { LobbyMatchmaking } = require('../Tools/Lobby/matchmaking');
const { ACCOUNT_ID } = require('../Tools/Lobby/profiles');

function websocket(address) {
  const url = new URL(address), socket = net.connect(Number(url.port), url.hostname);
  let buffer = Buffer.alloc(0), upgraded = false;
  socket.on('connect', () => socket.write(`GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\n\r\n`));
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!upgraded) {
      const end = buffer.indexOf('\r\n\r\n'); if (end < 0) return;
      assert.match(buffer.subarray(0, end).toString(), /101 Switching Protocols/);
      buffer = buffer.subarray(end + 4); upgraded = true;
    }
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 15; let length = buffer[1] & 127, offset = 2;
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
      if (buffer.length < offset + length) return;
      const payload = buffer.subarray(offset, offset + length); buffer = buffer.subarray(offset + length);
      if (opcode === 1) socket.emit('json', JSON.parse(payload));
      if (opcode === 8) socket.emit('matchmaking-close', { code: payload.readUInt16BE(0), reason: payload.subarray(2).toString() });
    }
  });
  socket.close = () => socket.write(Buffer.from([0x88, 0x80, 1, 2, 3, 4]));
  return socket;
}

test('HTTP and WebSocket exchange a lobby session over loopback and handoff keeps the host alive', { timeout: 10000 }, async t => {
  const saved = fs.mkdtempSync(path.join(os.tmpdir(), 'fort-br-network-'));
  fs.writeFileSync(path.join(saved, 'cosmetics.json'), JSON.stringify(['AthenaCharacter:CID_028_Athena_Commando_F']));
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  const signals = []; child.kill = signal => { signals.push(signal); return true; };
  const manager = new LobbyMatchmaking(saved, { checkClient: () => ({ pid: 123 }), spawnHost: () => child });
  const server = createServer(saved, { matchmaking: manager });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const root = `http://127.0.0.1:${server.address().port}`;
  let ws;
  t.after(async () => {
    ws?.destroy(); manager.close(); child.emit('exit', 0); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(saved, { recursive: true, force: true });
  });
  const login = await (await fetch(root + '/account/api/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grant_type: 'password' }) })).json();
  const headers = { authorization: `bearer ${login.access_token}` };
  const ticket = await (await fetch(root + `/fortnite/api/game/v2/matchmakingservice/ticket/player/${ACCOUNT_ID}?bucketId=13920814:0:EU:playlist_defaultsolo&player.platform=Mac`, { headers })).json();
  ws = websocket(ticket.serviceUrl);
  const closed = once(ws, 'close'), completed = once(ws, 'matchmaking-close');
  const messages = [];
  const queued = new Promise(resolve => ws.on('json', message => {
    messages.push(message);
    if (message.payload.state === 'Queued') resolve();
  }));
  const play = new Promise(resolve => ws.on('json', message => {
    if (message.name === 'Play') resolve(message.payload);
  }));
  await queued;
  assert.equal(messages.some(message => message.name === 'Play'), false);
  child.stdout.write('FORT_LOBBY_EVENT {"state":"ready"}\n');
  const assigned = await play;
  assert.deepEqual((await completed)[0], { code: 1000, reason: 'service.success.0' });
  await closed;
  assert.deepEqual(signals, []); assert.equal(manager.status().state, 'assigned');
  const details = await (await fetch(root + '/fortnite/api/matchmaking/session/' + assigned.sessionId, { headers })).json();
  assert.equal(details.attributes.PLAYLISTNAME_s, 'Playlist_DefaultSolo');
  const sessionRoute = root + '/fortnite/api/matchmaking/session/' + assigned.sessionId;
  const update = (body, authorization = headers.authorization, method = 'PUT') => fetch(sessionRoute, { method,
    headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }, body: JSON.stringify(body) });
  assert.equal((await update({}, null)).status, 401);
  assert.equal((await update([])).status, 400);
  for (const method of ['PUT', 'POST']) {
    const updated = await update({ serverAddress: '203.0.113.99', started: true }, headers.authorization, method);
    assert.equal(updated.status, 200);
    const json = await updated.json();
    for (const key of ['id', 'ownerId', 'openPublicPlayers', 'openPrivatePlayers', 'publicPlayers', 'privatePlayers'])
      assert.deepEqual(json[key], details[key], 'native MCP update tasks deserialize a JSON response');
  }
  assert.equal(manager.status().state, 'assigned');
  const unchanged = await (await fetch(sessionRoute, { headers })).json();
  assert.equal(unchanged.serverAddress, details.serverAddress);
  assert.equal(unchanged.started, false);
  const joined = await fetch(root + '/fortnite/api/matchmaking/session/' + assigned.sessionId + '/join', { method: 'POST', headers });
  assert.equal(joined.status, 204);
  assert.deepEqual(signals, []); assert.equal(manager.status().state, 'assigned');
  child.stdout.write('FORT_LOBBY_EVENT {"state":"travelling"}\nFORT_LOBBY_EVENT {"state":"running"}\n');
  assert.equal(manager.status().state, 'running');
  child.emit('exit', 0);
  assert.equal(manager.status().state, 'idle');
  assert.equal((await update({})).status, 404, 'MCP updates cannot revive a finished local session');
});
