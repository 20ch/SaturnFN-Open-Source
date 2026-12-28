'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const tls = require('node:tls');
const { EventEmitter, once } = require('node:events');
const { createXmppServer, createQosServer } = require('../Server/Multiplayer/xmpp');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  const deadline = Date.now() + 1500;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Expected XMPP state was not observed.');
    await pause(5);
  }
}
async function fixture(t, options = {}) {
  const sockets = new Set();
  let deliver = null, detached = 0, tokenChecks = 0;
  const store = { sessionAccount: token => { tokenChecks++; return token === 'good' ? { accountId: 'ab'.repeat(16) } : null; },
    friendships: () => ({ friends: [] }) };
  const social = { connect: (_, send) => { deliver = send; return () => { detached++; }; }, onlineFriends: () => [], setPresence() {}, relay() {} };
  const server = createXmppServer({ store, social, log: () => {}, ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    server.closeClients();
    await new Promise(resolve => server.close(resolve));
  });
  const connect = async () => {
    const socket = net.createConnection({ host: '127.0.0.1', port: server.address().port });
    sockets.add(socket); socket.on('error', () => {});
    let text = '';
    socket.on('data', data => { text += data; });
    const closed = new Promise(resolve => socket.once('close', resolve));
    await once(socket, 'connect');
    return { socket, closed, text: () => text };
  };
  const authenticate = async client => {
    client.socket.write(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl">${Buffer.from('\0\0good').toString('base64')}</auth>`);
    await until(() => client.text().includes('<success'));
  };
  return { connect, authenticate, deliver: event => deliver(event), detached: () => detached, tokenChecks: () => tokenChecks };
}

for (const [name, options] of [
  ['global connection limit', { maxConnections: 1, maxConnectionsPerAddress: 8 }],
  ['per-address connection limit', { maxConnections: 8, maxConnectionsPerAddress: 1 }],
]) test(`XMPP ${name} rejects overflow and releases disconnected slots`, { timeout: 3000 }, async t => {
  const { connect } = await fixture(t, options);
  const first = await connect();
  const overflow = await connect();
  await overflow.closed;
  assert.equal(first.socket.destroyed, false);
  first.socket.destroy(); await first.closed;
  // Give the server's close event one turn to release its capacity.
  await pause(10);
  const next = await connect();
  next.socket.write('<stream:stream to="saturnfn">');
  await until(() => next.text().includes('<stream:features>'));
  assert.equal(next.socket.destroyed, false);
});

test('XMPP anonymous quotas never take a signed-in player’s slot', { timeout: 3000 }, async t => {
  const { connect, authenticate } = await fixture(t, { maxAnonymous: 8, maxAnonymousPerAddress: 1 });
  const player = await connect();
  const flood = await connect();
  await flood.closed;
  await authenticate(player);
  // Signed in, the player no longer counts against the anonymous quota.
  const next = await connect();
  next.socket.write('<stream:stream to="saturnfn">');
  await until(() => next.text().includes('<stream:features>'));
  assert.equal(player.socket.destroyed, false);
});

test('XMPP keeps at most a few kilobytes for a connection before its login', { timeout: 3000 }, async t => {
  const { connect, authenticate } = await fixture(t, { anonymousBufferLimit: 1024 });
  const anonymous = await connect();
  anonymous.socket.write(`<message>${'x'.repeat(2048)}`);
  await anonymous.closed;
  const player = await connect();
  await authenticate(player);
  player.socket.write(`<message>${'x'.repeat(4096)}`);
  await pause(50);
  assert.equal(player.socket.destroyed, false);
});

test('XMPP parses stanzas sent a byte at a time and closes a malformed tag', { timeout: 3000 }, async t => {
  const { connect } = await fixture(t);
  const client = await connect();
  for (const byte of '<?xml version="1.0"?><stream:stream to="saturnfn">') { client.socket.write(byte); await pause(1); }
  await until(() => client.text().includes('<stream:features>'));
  const broken = await connect();
  broken.socket.write('< stream>');
  await broken.closed;
});

test('XMPP unauthenticated deadline cannot be extended with keepalives', { timeout: 3000 }, async t => {
  const { connect } = await fixture(t, { authTimeoutMs: 100 });
  const client = await connect();
  const keepalive = setInterval(() => client.socket.write(' '), 10);
  try { await client.closed; } finally { clearInterval(keepalive); }
  assert.equal(client.socket.destroyed, true);
});

test('XMPP successful authentication cancels the anonymous deadline', { timeout: 3000 }, async t => {
  const { connect, authenticate } = await fixture(t, { authTimeoutMs: 100 });
  const client = await connect();
  await authenticate(client);
  await pause(200);
  client.socket.write('<stream:stream to="saturnfn">');
  await until(() => client.text().includes('xmpp-bind'));
  assert.equal(client.socket.destroyed, false);
});

test('XMPP closes oversized outgoing streams and detaches their social subscription', { timeout: 3000 }, async t => {
  const { connect, authenticate, deliver, detached } = await fixture(t, { writeLimit: 512 });
  const client = await connect();
  await authenticate(client);
  client.socket.write('<iq id="bind"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>test</resource></bind></iq>' +
    '<iq id="session" type="set"><session xmlns="urn:ietf:params:xml:ns:xmpp-session"/></iq>');
  await until(() => client.text().includes('id="session"'));
  deliver({ type: 'message', body: 'x'.repeat(1024) });
  await client.closed;
  await until(() => detached() === 1);
  assert.ok(!client.text().includes('x'.repeat(1024)));
});

test('XMPP subscribes a game to its notifications only once its session is open, when libstrophe can read them', { timeout: 3000 }, async t => {
  const { connect, authenticate, detached } = await fixture(t);
  const client = await connect();
  await authenticate(client);
  client.socket.write('<iq id="bind"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>test</resource></bind></iq>');
  await until(() => client.text().includes('<jid>'));
  client.socket.destroy(); await client.closed;
  await pause(20);
  assert.equal(detached(), 0, 'bound but no session yet: never subscribed');
});

test('XMPP closes a signed-in game that went silent (the real one pings every minute)', { timeout: 3000 }, async t => {
  const { connect, authenticate } = await fixture(t, { idleTimeoutMs: 150 });
  const client = await connect();
  await authenticate(client);
  const keepalive = setInterval(() => client.socket.write(' '), 30);
  await pause(400);
  clearInterval(keepalive);
  assert.equal(client.socket.destroyed, false, 'pings keep it open');
  await client.closed;
});

test('XMPP does not authenticate plaintext pipelined after a STARTTLS request', { timeout: 3000 }, async t => {
  const { connect, tokenChecks } = await fixture(t, { secureContext: () => tls.createSecureContext(), authTimeoutMs: 100 });
  const client = await connect();
  client.socket.write('<starttls xmlns="urn:ietf:params:xml:ns:xmpp-tls"/>' +
    `<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl">${Buffer.from('\0\0good').toString('base64')}</auth>`);
  await until(() => client.text().includes('<proceed'));
  assert.equal(tokenChecks(), 0);
  await client.closed;
  assert.equal(tokenChecks(), 0);
});

test('QoS bounds tracked source addresses without evicting active rate counters', () => {
  const socket = new EventEmitter(), sent = [];
  socket.send = (data, port, address) => sent.push({ data, port, address });
  let time = 0;
  createQosServer({ dgram: { createSocket: () => socket }, clock: () => time, maxAddresses: 2 });
  const ping = address => socket.emit('message', Buffer.from('ping'), { address, port: 3552 });
  for (let i = 0; i < 40; i++) ping('192.0.2.1');
  ping('192.0.2.2');
  assert.equal(sent.length, 41);
  for (let i = 0; i < 1000; i++) ping(`new-source-${i}`);
  ping('192.0.2.1');
  assert.equal(sent.length, 41);
  time = 10001;
  ping('192.0.2.3');
  assert.equal(sent.length, 42);
  assert.equal(sent.at(-1).address, '192.0.2.3');
  socket.emit('message', Buffer.alloc(1025), { address: '192.0.2.3', port: 3552 });
  assert.equal(sent.length, 42);
});

test('QoS ignores well-known source ports and caps its echoes across all addresses', () => {
  const socket = new EventEmitter(), sent = [];
  socket.send = (data, port, address) => sent.push({ data, port, address });
  let time = 0;
  createQosServer({ dgram: { createSocket: () => socket }, clock: () => time, maxPerSecond: 3 });
  for (const port of [7, 19, 53, 123]) socket.emit('message', Buffer.from('ping'), { address: '192.0.2.1', port });
  assert.equal(sent.length, 0);
  for (let i = 0; i < 5; i++) socket.emit('message', Buffer.from('ping'), { address: `192.0.2.${10 + i}`, port: 50000 });
  assert.equal(sent.length, 3);
  time = 1000;
  socket.emit('message', Buffer.from('ping'), { address: '192.0.2.20', port: 50000 });
  assert.equal(sent.length, 4);
});
