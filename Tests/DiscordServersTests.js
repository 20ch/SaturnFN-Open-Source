'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { createServerMonitor, serverMessage, probeMatchmaking, probeGameHost, SERVER_CHANNEL, POLL_MS } = require('../Server/Multiplayer/discord-servers');

const BOT = '9000000000050247766', OTHER = '1666666666666666666', MESSAGE = '1777777777777777777';
const goodSample = () => ({ matchmaking: { ok: true, latency: 12, slots: null }, game: { ok: true, latency: 30 } });
const embed = body => body.embeds[0];
const field = (body, name) => embed(body).fields.find(item => item.name === name)?.value;
const discordError = (status, retryAfter) => Object.assign(new Error(`Discord ${status}`), { status, retryAfter });

function fixture(t, overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-discord-servers-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let now = Date.UTC(2026, 10, 20), permitted = true, identity = BOT;
  const calls = [], logs = [], messages = new Map();
  let fail = null, count = 0;
  const options = { guild: '9000000000030621040', stateFile: path.join(directory, 'servers.json'),
    healthUrl: 'https://example.test/v1/health', botId: () => identity, canSend: () => permitted,
    clock: () => now, sample: async () => goodSample(), log: line => logs.push(line),
    api: async (method, route, body) => {
      const call = { method, route, body }; calls.push(call);
      if (fail) { const error = fail; fail = null; throw error; }
      if (method === 'GET') return [...messages.values()];
      if (method === 'PATCH') {
        const id = route.split('/').at(-1);
        if (!messages.has(id)) throw discordError(404);
        messages.set(id, { ...messages.get(id), ...body });
        return messages.get(id);
      }
      assert.equal(method, 'POST');
      const message = { id: String(BigInt(MESSAGE) + BigInt(count++)), author: { id: BOT }, ...body };
      messages.set(message.id, message);
      return message;
    }, ...overrides };
  let monitor = createServerMonitor(options);
  return { calls, logs, messages, options,
    tick: async (advance = POLL_MS) => { now += advance; await monitor.tick(); },
    advance: value => { now += value; },
    allow: value => { permitted = value; },
    identify: value => { identity = value; },
    failNext: error => { fail = error; },
    reload: extra => { Object.assign(options, extra); monitor = createServerMonitor(options); },
    saved: () => JSON.parse(fs.readFileSync(options.stateFile, 'utf8')),
    posts: () => calls.filter(call => call.method === 'POST'),
    patches: () => calls.filter(call => call.method === 'PATCH'),
  };
}

test('matchmaking probe supports the deployed health response and validates optional slot counts', async () => {
  let requested, init;
  const probe = body => probeMatchmaking('https://example.test/v1/health?existing=yes', async (url, options) => {
    requested = url; init = options;
    return { ok: true, json: async () => body };
  });
  const old = await probe({ service: 'saturnfn', game: true });
  assert.equal(old.ok, true); assert.equal(old.slots, null);
  assert.equal(new URL(requested).searchParams.get('existing'), 'yes');
  assert.equal(new URL(requested).searchParams.get('servers'), '1');
  assert.ok(init.signal); assert.equal(init.headers['User-Agent'], 'saturnfn-discord-servers');
  const slots = { configured: 4, connected: 3, ready: 1, busy: 2 };
  assert.deepEqual((await probe({ service: 'saturnfn', game: true, servers: { game: slots } })).slots, slots);
  for (const invalid of [
    { ...slots, busy: -1 }, { ...slots, connected: 5 }, { ...slots, ready: 2 },
    { ...slots, ready: 0.5 }, { configured: 4, connected: 3, busy: 2 },
  ]) {
    const result = await probe({ service: 'saturnfn', game: true, servers: { game: invalid } });
    assert.equal(result.ok, true); assert.equal(result.slots, null);
  }
  for (const invalid of [{}, { service: 'other', game: true }, { service: 'saturnfn', game: 'true' }])
    assert.equal((await probe(invalid)).ok, false);
  assert.equal((await probe({ service: 'saturnfn', game: false })).ok, false);
  assert.deepEqual(await probeMatchmaking('https://example.test', async () => ({ ok: false })), { ok: false });
  assert.deepEqual(await probeMatchmaking('https://example.test', async () => { throw new Error('offline'); }), { ok: false });
  assert.deepEqual(await probeMatchmaking('not a URL'), { ok: false });
});

test('the simple embed distinguishes host connectivity from actual ready or occupied game slots', () => {
  const now = Date.UTC(2026, 10, 20), snapshot = goodSample();
  let body = serverMessage(snapshot, now);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(body.embeds.length, 1); assert.equal(embed(body).fields.length, 2);
  assert.equal(embed(body).timestamp, new Date(now).toISOString());
  assert.match(field(body, 'Game'), /Host reachable.*30 ms/);
  assert.match(embed(body).footer.text, /host connectivity/);
  assert.equal(embed(body).color, 0x57f287);
  snapshot.game = { ok: false };
  body = serverMessage(snapshot, now);
  assert.match(field(body, 'Game'), /Host unreachable/); assert.equal(embed(body).color, 0xed4245);
  snapshot.matchmaking.slots = { configured: 2, connected: 2, ready: 0, busy: 2 };
  body = serverMessage(snapshot, now);
  assert.match(field(body, 'Game'), /Online\n0 ready · 2 in use/);
  assert.equal(embed(body).color, 0x57f287, 'busy game slots remain online even if the host SSH port is unavailable');
  snapshot.matchmaking.slots = { configured: 2, connected: 1, ready: 0, busy: 0 };
  assert.equal(embed(serverMessage(snapshot, now)).color, 0xfee75c);
  assert.match(field(serverMessage(snapshot, now), 'Game'), /Starting/);
  snapshot.matchmaking.slots.connected = 0;
  assert.match(field(serverMessage(snapshot, now), 'Game'), /Offline/);
  snapshot.game.ok = true;
  body = serverMessage(snapshot, now);
  assert.match(field(body, 'Game'), /No game slot connected/); assert.equal(embed(body).color, 0xfee75c);
  snapshot.matchmaking.ok = false;
  body = serverMessage(snapshot, now);
  assert.match(field(body, 'Matchmaking'), /Offline/); assert.equal(embed(body).color, 0xed4245);
  assert.ok(!JSON.stringify(body).includes('192.0.2.73'), 'public status never discloses the game host address');
});

test('the TCP game-host probe reports reachable and refused local connections', async t => {
  const server = net.createServer(socket => socket.end());
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { if (server.listening) server.close(); });
  const port = server.address().port;
  const reachable = await probeGameHost('127.0.0.1', port);
  assert.equal(reachable.ok, true); assert.ok(Number.isFinite(reachable.latency));
  await new Promise(resolve => server.close(resolve));
  assert.deepEqual(await probeGameHost('127.0.0.1', port), { ok: false });
  assert.deepEqual(await probeGameHost('127.0.0.1', -1), { ok: false });
});

test('publishes once in the requested channel and edits the same message after a bot restart', async t => {
  const f = fixture(t);
  await f.tick(); await f.tick(); f.reload(); await f.tick();
  assert.equal(f.posts().length, 1); assert.equal(f.patches().length, 2);
  assert.equal(f.posts()[0].route, `/channels/${SERVER_CHANNEL}/messages`);
  assert.equal(f.posts()[0].body.enforce_nonce, true);
  assert.match(f.posts()[0].body.nonce, /^[a-f0-9]{24}$/);
  const id = f.saved().messageId;
  assert.ok(f.patches().every(call => call.route === `/channels/${SERVER_CHANNEL}/messages/${id}`));
  assert.equal(fs.statSync(f.options.stateFile).mode & 0o777, 0o600);
});

test('recovers only its own status message from channel history and replaces a deleted panel', async t => {
  const f = fixture(t), template = serverMessage(goodSample());
  f.messages.set('1888888888888888888', { id: '1888888888888888888', author: { id: OTHER }, ...template });
  f.messages.set(MESSAGE, { id: MESSAGE, author: { id: BOT }, ...template });
  await f.tick();
  assert.equal(f.posts().length, 0); assert.equal(f.saved().messageId, MESSAGE);
  f.messages.delete(MESSAGE);
  await f.tick();
  assert.equal(f.posts().length, 1); assert.equal(f.patches().length, 2);
  assert.ok(f.messages.has(f.saved().messageId));
});

test('a corrupt state file recovers the existing panel from history', async t => {
  const f = fixture(t); await f.tick();
  fs.writeFileSync(f.options.stateFile, '{broken');
  f.reload(); await f.tick();
  assert.equal(f.posts().length, 1); assert.equal(f.patches().length, 1);
  assert.equal(f.saved().messageId, MESSAGE);
});

test('403 and 429 responses delay retries while preserving the single panel', async t => {
  for (const [error, delay] of [[discordError(403), 600000], [discordError(429, 90), 90000]]) {
    const f = fixture(t); await f.tick();
    f.failNext(error); await f.tick();
    const failedCount = f.calls.length;
    await f.tick(delay - 1); assert.equal(f.calls.length, failedCount);
    await f.tick(1); assert.equal(f.calls.length, failedCount + 1);
    assert.equal(f.posts().length, 1); assert.equal(f.saved().messageId, MESSAGE);
    if (error.status === 403) assert.match(f.logs.at(-1), /Voir l’historique.*Intégrer des liens/);
  }
});

test('a lost POST response retains its nonce across restart until Discord confirms the message', async t => {
  const f = fixture(t), ordinaryApi = f.options.api;
  let loseResponse = true;
  f.reload({ api: async (method, route, body) => {
    if (method === 'POST' && loseResponse) {
      f.calls.push({ method, route, body }); loseResponse = false;
      throw new Error('response lost');
    }
    return ordinaryApi(method, route, body);
  } });
  await f.tick();
  const pending = f.saved(); assert.ok(pending.nonce); assert.equal(pending.messageId, undefined);
  f.reload(); await f.tick();
  assert.equal(f.posts().length, 2); assert.equal(f.posts()[0].body.nonce, f.posts()[1].body.nonce);
  assert.equal(f.saved().messageId, MESSAGE);
});

test('a lost POST response recovers the accepted message from history before sending again', async t => {
  const f = fixture(t), ordinaryApi = f.options.api;
  let loseResponse = true;
  f.reload({ api: async (method, route, body) => {
    const result = await ordinaryApi(method, route, body);
    if (method === 'POST' && loseResponse) { loseResponse = false; throw new Error('response lost'); }
    return result;
  } });
  await f.tick(); f.reload(); await f.tick();
  assert.equal(f.posts().length, 1); assert.equal(f.patches().length, 1);
  assert.equal(f.saved().messageId, MESSAGE);
});

test('a channel change ignores the former channel message ID and permission gates avoid all work', async t => {
  const f = fixture(t); f.allow(false); await f.tick(); assert.equal(f.calls.length, 0);
  f.allow(true); f.identify(null); await f.tick(); assert.equal(f.calls.length, 0);
  f.identify(BOT); await f.tick();
  f.messages.clear();
  const channel = '1999999999999999999';
  f.reload({ channel }); await f.tick();
  assert.equal(f.posts().length, 2);
  assert.equal(f.posts()[1].route, `/channels/${channel}/messages`);
  assert.ok(!f.patches().length, 'the old channel ID is never patched in the new channel');
});

test('overlapping ticks share one in-flight sample and one publication', async t => {
  let finish, samples = 0;
  const f = fixture(t, { sample: () => { samples++; return new Promise(resolve => { finish = resolve; }); } });
  const first = f.tick(); await f.tick();
  assert.equal(samples, 1); assert.equal(f.calls.length, 0);
  finish(goodSample()); await first;
  assert.equal(f.posts().length, 1);
});
