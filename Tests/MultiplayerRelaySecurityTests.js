'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { RelayHub, MAX_DATAGRAM } = require('../Server/Multiplayer/relay');
const { createServer } = require('../Server/Multiplayer/server');

class Socket extends EventEmitter {
  constructor() { super(); this.writes = []; this.destroyed = false; this.writableEnded = false; this.writableLength = 0; }
  setNoDelay() {}
  write(data) { this.writes.push(data); return true; }
  end(data) { if (data) this.write(data); this.writableEnded = true; this.destroy(); }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close'); } }
}

function clientFrame(opcode, payload = Buffer.alloc(0)) {
  const offset = payload.length < 126 ? 2 : 4, result = Buffer.alloc(offset + 4 + payload.length), mask = Buffer.from([1, 2, 3, 4]);
  result[0] = 0x80 | opcode; result[1] = 0x80 | (offset === 2 ? payload.length : 126);
  if (offset === 4) result.writeUInt16BE(payload.length, 2);
  mask.copy(result, offset);
  for (let i = 0; i < payload.length; i++) result[offset + 4 + i] = payload[i] ^ mask[i % 4];
  return result;
}

function setup(t, options = {}) {
  const disconnected = [], hub = new RelayHub({ onDisconnect: id => disconnected.push(id), ...options });
  t.after(() => hub.close());
  const credentials = hub.create('match', 'host', ['host', 'guest', 'other']);
  const request = id => ({ method: 'GET', url: `/v1/matchmaking/relay?ticket=${credentials.get(id).token}`, headers: {
    upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'),
  } });
  const open = id => { const socket = new Socket(); assert.equal(hub.upgrade(request(id), socket), true); return socket; };
  return { hub, request, open, disconnected };
}

test('empty ping and pong floods are disconnected before they can bypass the relay limits', t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const opcode of [9, 10]) {
    const { open, disconnected } = setup(t), host = open('host'), guest = open('guest');
    guest.emit('data', Buffer.concat(Array.from({ length: 1000 }, () => clientFrame(opcode))));
    assert.equal(guest.destroyed, true);
    assert.deepEqual(disconnected, ['guest']);
    assert.ok(guest.writes.length <= 65, 'at most the handshake and 64 pongs are written');
    assert.equal(host.destroyed, false);
  }
});

test('ordinary control frames and fragmented TCP reads keep working across rate windows', t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { open } = setup(t), host = open('host'), guest = open('guest');
  for (let round = 0; round < 3; round++) {
    guest.emit('data', Buffer.concat(Array.from({ length: 64 }, () => clientFrame(9))));
    assert.equal(guest.destroyed, false);
    t.mock.timers.tick(1000);
  }
  const packet = Buffer.concat([Buffer.from([0, 1]), Buffer.alloc(MAX_DATAGRAM, 42)]), encoded = clientFrame(2, packet);
  for (let offset = 0; offset < encoded.length; offset += 137) guest.emit('data', encoded.subarray(offset, offset + 137));
  assert.equal(guest.destroyed, false);
  assert.deepEqual(host.writes.at(-1).subarray(4), packet);
});

test('several guests cannot multiply the host inbound packet budget, which recovers next second', t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { open } = setup(t), host = open('host'), guest = open('guest'), other = open('other');
  const a = clientFrame(2, Buffer.from([0, 1, 42])), b = clientFrame(2, Buffer.from([0, 2, 42]));
  guest.emit('data', Buffer.concat(Array(4500).fill(a)));
  other.emit('data', Buffer.concat(Array(4500).fill(b)));
  assert.equal(host.writes.length, 8001, 'one handshake and at most 8000 game packets');
  assert.equal(guest.destroyed, false); assert.equal(other.destroyed, false);
  t.mock.timers.tick(1000);
  other.emit('data', b);
  assert.equal(host.writes.length, 8002);
});

test('relay backpressure drops game packets without growing the host write buffer', t => {
  const { open } = setup(t), host = open('host'), guest = open('guest');
  host.writableLength = 2 * 1024 * 1024;
  guest.emit('data', clientFrame(2, Buffer.from([0, 1, 42])));
  assert.equal(host.writes.length, 1);
  host.writableLength = 0;
  guest.emit('data', clientFrame(2, Buffer.from([0, 1, 42])));
  assert.equal(host.writes.length, 2);
});

test('revoked and consumed relay credentials cannot reconnect or forward queued bytes', t => {
  const { hub, open, request } = setup(t), host = open('host'), guest = open('guest');
  const count = host.writes.length, duplicate = new Socket();
  hub.upgrade(request('guest'), duplicate);
  assert.match(duplicate.writes[0], /^HTTP\/1\.1 403/);
  hub.removePeer('guest');
  guest.emit('data', clientFrame(2, Buffer.from([0, 1, 42])));
  assert.equal(host.writes.length, count);
  const revoked = new Socket(); hub.upgrade(request('guest'), revoked);
  assert.match(revoked.writes[0], /^HTTP\/1\.1 403/);
});

test('malformed frames are refused without forwarding a game datagram', t => {
  for (const invalid of [
    Buffer.from([0x82, 0x03, 0, 1, 42]), // unmasked
    Buffer.from([0xc2, 0x83, 1, 2, 3, 4, 1, 3, 41]), // unnegotiated RSV1
    Buffer.from([0x02, 0x83, 1, 2, 3, 4, 1, 3, 41]), // fragmented message
    clientFrame(9, Buffer.alloc(126)),
    clientFrame(8, Buffer.alloc(1)),
    Buffer.from([0x82, 0xfe, 0, 3, 1, 2, 3, 4, 1, 3, 41]), // nonminimal length
    clientFrame(2, Buffer.from([0, 2, 42])), // another guest
  ]) {
    const { open } = setup(t), host = open('host'), guest = open('guest'), count = host.writes.length;
    guest.emit('data', invalid);
    assert.equal(guest.destroyed, true);
    assert.equal(host.writes.length, count);
  }
});

test('malformed upgrade targets cannot throw out of the public request handler', t => {
  const { hub } = setup(t), socket = new Socket();
  assert.doesNotThrow(() => hub.upgrade({ url: 'http://[', headers: {} }, socket));
  assert.match(socket.writes[0], /^HTTP\/1\.1 403/);
});

test('an unused capability cannot open a relay after its launcher session is revoked', t => {
  const { hub, request } = setup(t, { isAuthorized: () => false }), socket = new Socket();
  hub.upgrade(request('guest'), socket);
  assert.match(socket.writes[0], /^HTTP\/1\.1 403/);
  assert.equal(hub.ready('guest'), false);
});

for (const revoked of ['host', 'guest']) test(`a revoked ${revoked} session stops established traffic in both directions`, t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const active = new Set(['host', 'guest']);
  const { open } = setup(t, { isAuthorized: id => active.has(id) }), host = open('host'), guest = open('guest');
  const packet = clientFrame(2, Buffer.from([0, 1, 42]));
  guest.emit('data', packet);
  const count = host.writes.length;
  active.delete(revoked); t.mock.timers.tick(1000);
  guest.emit('data', packet);
  assert.equal(host.writes.length, count);
  assert.equal((revoked === 'host' ? host : guest).destroyed, true);
});

test('a malformed HTTP request target returns 400 and the service still answers health checks', async t => {
  const server = createServer({ store: {}, social: {}, log() {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const call = path => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path, agent: false }, res => {
      res.resume(); res.once('end', () => resolve(res.statusCode));
    });
    req.once('error', reject); req.end();
  });
  assert.equal(await call('http://['), 400);
  assert.equal(await call('/v1/health'), 200);
});
