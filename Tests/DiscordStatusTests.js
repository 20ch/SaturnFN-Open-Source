'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStatusMonitor, guildEmojis, duration, probeHealth, readService } = require('../Server/Multiplayer/discord-status');

const healthy = () => ({ ok: true, detail: 'API and game service available', latency: 12 });
const unavailable = () => ({ ok: false, detail: 'HTTP 503', latency: 15 });
const service = (extra = {}) => ({ active: 'active', sub: 'running', invocation: 'first', restarts: 0,
  result: 'success', exitCode: 0, exitStatus: 0, startedAt: Date.UTC(2026, 9, 31, 10), exitedAt: null, ...extra });
const embed = call => call.body.embeds[0];
const field = (call, name) => embed(call).fields.find(item => item.name === name)?.value;

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-discord-status-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let now = Date.UTC(2026, 9, 31, 12), current = { health: healthy(), service: service() }, permitted = true, fail = null;
  const calls = [], logs = [], stats = { online: 8, inLobby: 5, inMatch: 3, matches: 1 };
  const options = { guild: '9000000000030621040', channel: '9000000000049326150',
    healthUrl: 'https://example.test/v1/health', stateFile: path.join(directory, 'status.json'),
    clock: () => now, sample: async () => current, canSend: () => permitted, getStats: () => stats,
    log: line => logs.push(line), api: async (method, route, body) => {
      const call = { method, route, body }; calls.push(call);
      if (fail) { const error = fail; fail = null; throw error; }
      return { id: String(calls.length) };
    } };
  let monitor = createStatusMonitor(options);
  return { calls, logs, options,
    tick: async (advance = 10000) => { now += advance; await monitor.tick(); },
    setSample: (health, process = service()) => { current = { health, service: process }; },
    allow: value => { permitted = value; },
    failNext: error => { fail = error; },
    reload: () => { monitor = createStatusMonitor(options); },
    saved: () => JSON.parse(fs.readFileSync(options.stateFile, 'utf8')),
    posts: () => calls.filter(call => call.method === 'POST'),
    patches: () => calls.filter(call => call.method === 'PATCH'),
  };
}

test('announces availability once, uses the chosen channel and never pings members', async t => {
  const f = fixture(t);
  await f.tick(); await f.tick(); await f.tick(60000);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].route, '/channels/9000000000049326150/messages');
  assert.match(embed(f.calls[0]).title, /Servers operational/);
  assert.deepEqual(f.calls[0].body.allowed_mentions, { parse: [] });
  assert.equal(f.calls[0].body.enforce_nonce, true);
  assert.match(f.calls[0].body.nonce, /^[a-f0-9]{24}$/);
  assert.match(field(f.calls[0], 'Last known counters'), /^8 players online · 5 in lobby · 3 in a match · 1 match$/);
});

test('ignores a transient HTTP failure and confirms an outage on the second failure', async t => {
  const f = fixture(t); await f.tick();
  f.setSample(unavailable()); await f.tick();
  assert.equal(f.posts().length, 1);
  f.setSample(healthy()); await f.tick();
  assert.equal(f.posts().length, 1);
  f.setSample(unavailable()); await f.tick(); await f.tick();
  assert.equal(f.posts().length, 2);
  assert.match(embed(f.posts()[1]).title, /unreachable.*automatic investigation/);
  assert.match(field(f.posts()[1], 'Cause and expected return'), /No confirmed timeline/);
  assert.match(field(f.posts()[1], 'Cause and expected return'), /no human intervention/);
  assert.equal(field(f.posts()[1], 'Elapsed at check'), '10 s');
});

test('systemd-confirmed clean stops and crashes are announced immediately with distinct details', async t => {
  for (const [process, title] of [
    [service({ active: 'inactive', sub: 'dead' }), /Servers stopped/],
    [service({ active: 'failed', sub: 'failed', result: 'oom-kill', exitCode: 2, exitStatus: 9 }), /Crash detected/],
  ]) {
    const f = fixture(t); await f.tick();
    f.setSample(unavailable(), process); await f.tick();
    assert.equal(f.posts().length, 2);
    assert.match(embed(f.posts()[1]).title, title);
    if (process.active === 'failed') assert.match(field(f.posts()[1], 'Core service'), /memory limit reached.*exit 9/);
  }
});

test('edits an ongoing incident once per minute and requires two healthy checks before recovery', async t => {
  const f = fixture(t); await f.tick();
  f.setSample(unavailable()); await f.tick(); await f.tick();
  const outage = f.posts()[1];
  await f.tick(50000); assert.equal(f.patches().length, 0);
  await f.tick(); assert.equal(f.patches().length, 1);
  assert.equal(f.patches()[0].route, `/channels/9000000000049326150/messages/${f.saved().message.id}`);
  assert.equal(field(f.patches()[0], 'Elapsed at check'), '1 min 10 s');
  f.setSample(healthy()); await f.tick(); assert.equal(f.posts().length, 2);
  await f.tick();
  assert.equal(f.posts().length, 3);
  assert.match(embed(f.posts()[2]).title, /Incident resolved/);
  assert.equal(field(f.posts()[2], 'Incident first observed'), field(outage, 'Incident first observed'));
  assert.match(field(f.posts()[2], 'Recovery check'), /Two consecutive/);
  assert.equal(field(f.posts()[2], 'Observed downtime'), '1 min 30 s');
  await f.tick(60000); assert.equal(f.calls.length, 4);
});

test('detects a restart between healthy polls without inventing downtime or a crash cause', async t => {
  const f = fixture(t); await f.tick();
  f.setSample(healthy(), service({ invocation: 'second' })); await f.tick();
  assert.equal(f.posts().length, 2);
  assert.match(embed(f.posts()[1]).title, /Server restart detected/);
  assert.doesNotMatch(embed(f.posts()[1]).title, /Crash/);
  assert.match(field(f.posts()[1], 'Interruption'), /not measured/);
  await f.tick(); assert.equal(f.posts().length, 2);
});

test('automatic restart counters identify a recovered crash and remain available across failed systemctl reads', async t => {
  const f = fixture(t); await f.tick();
  f.setSample(healthy(), null); await f.tick();
  f.setSample(healthy(), service({ invocation: 'after-crash', restarts: 1 })); await f.tick();
  assert.equal(f.posts().length, 2);
  assert.match(embed(f.posts()[1]).title, /Crash and automatic restart/);
  assert.match(field(f.posts()[1], 'Automatic recovery'), /root cause is still to be confirmed/);
});

test('keeps restart evidence when the first poll of the new process has a transient HTTP failure', async t => {
  const f = fixture(t); await f.tick();
  const restarted = service({ invocation: 'after-crash', restarts: 1 });
  f.setSample(unavailable(), restarted); await f.tick();
  assert.equal(f.posts().length, 1, 'one failed HTTP check does not confirm an outage');
  f.reload(); // The evidence must also survive the Discord bot restarting here.
  f.setSample(healthy(), restarted); await f.tick();
  assert.equal(f.posts().length, 2, 'the recovered crash must still be announced');
  assert.match(embed(f.posts()[1]).title, /Crash and automatic restart/);
  await f.tick(); assert.equal(f.posts().length, 2, 'the recovered crash is announced once');
});

test('reloading the bot keeps incident duration and does not repeat its initial announcement', async t => {
  const f = fixture(t); await f.tick(); f.reload(); await f.tick();
  assert.equal(f.posts().length, 1);
  f.setSample(unavailable()); await f.tick(); await f.tick();
  const began = field(f.posts()[1], 'Incident first observed');
  f.reload(); await f.tick(60000);
  assert.equal(f.posts().length, 2);
  assert.equal(field(f.patches()[0], 'Incident first observed'), began);
  f.setSample(healthy()); await f.tick(); await f.tick();
  assert.match(embed(f.posts()[2]).title, /Incident resolved/);
  assert.equal(field(f.posts()[2], 'Incident first observed'), began);
});

test('detects a service restart that happened while the bot itself was stopped', async t => {
  const f = fixture(t); await f.tick(); f.reload();
  f.setSample(healthy(), service({ invocation: 'deployment' })); await f.tick();
  assert.equal(f.posts().length, 2);
  assert.match(embed(f.posts()[1]).title, /Server restart detected/);
});

test('does not send before guild access is ready, but preserves and later delivers events', async t => {
  const f = fixture(t); f.allow(false); await f.tick();
  assert.equal(f.calls.length, 0); assert.equal(f.saved().outbox.length, 1);
  f.allow(true); await f.tick();
  assert.equal(f.calls.length, 1); assert.equal(f.saved().outbox.length, 0);
});

test('a permission failure preserves its queued message and nonce until the ten-minute retry', async t => {
  const f = fixture(t);
  f.failNext(Object.assign(new Error('forbidden'), { status: 403 })); await f.tick();
  const nonce = f.calls[0].body.nonce;
  assert.equal(f.saved().outbox.length, 1);
  assert.match(f.logs[0], /Voir le salon.*Envoyer des messages.*Intégrer des liens/);
  await f.tick(599000); assert.equal(f.calls.length, 1);
  await f.tick(1000); assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].body.nonce, nonce);
  assert.equal(f.saved().outbox.length, 0);
});

test('Discord rate limits delay retries using retry_after without losing an event', async t => {
  const f = fixture(t);
  f.failNext(Object.assign(new Error('rate limited'), { status: 429, retryAfter: 25 })); await f.tick();
  await f.tick(24000); assert.equal(f.calls.length, 1);
  await f.tick(1000); assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].body.nonce, f.calls[1].body.nonce);
  assert.equal(f.saved().outbox.length, 0);
});

test('delayed outage and recovery announcements preserve observed durations instead of adding Discord retry time', async t => {
  const f = fixture(t); await f.tick();
  f.setSample(unavailable()); await f.tick();
  f.failNext(Object.assign(new Error('forbidden'), { status: 403 })); await f.tick();
  const originalOutage = f.posts()[1];
  assert.equal(field(originalOutage, 'Elapsed at check'), '10 s');
  f.setSample(healthy()); await f.tick(); await f.tick();
  assert.equal(f.saved().outbox.length, 2, 'the outage and later recovery remain queued during backoff');
  await f.tick(580000); // Ten minutes since the failed send, long after the actual recovery.
  assert.equal(f.posts().length, 4);
  const delayedOutage = f.posts()[2], delayedRecovery = f.posts()[3];
  assert.equal(delayedOutage.body.nonce, originalOutage.body.nonce);
  assert.equal(field(delayedOutage, 'Elapsed at check'), '10 s');
  assert.equal(field(delayedOutage, 'State checked at'), field(originalOutage, 'State checked at'));
  assert.equal(field(delayedRecovery, 'Observed downtime'), '30 s');
  for (const call of [delayedOutage, delayedRecovery]) assert.match(field(call, 'Delayed post'), /as of the check time/);
  assert.match(embed(delayedRecovery).title, /Incident resolved/);
  assert.equal(f.saved().outbox.length, 0);
});

test('a deleted ongoing incident message is recreated on the next poll', async t => {
  const f = fixture(t); await f.tick();
  f.setSample(unavailable()); await f.tick(); await f.tick();
  f.failNext(Object.assign(new Error('unknown message'), { status: 404 })); await f.tick(60000);
  assert.equal(f.patches().length, 1); assert.equal(f.saved().outbox.length, 1);
  await f.tick();
  assert.equal(f.posts().length, 3);
  assert.match(embed(f.posts()[2]).title, /unreachable/);
  assert.equal(f.saved().outbox.length, 0);
});

test('guild emoji names resolve to actual Discord syntax, including animated and unavailable emoji', () => {
  const emojis = guildEmojis([{ name: '11781warning', id: '101' }, { name: '1231233yes', id: '102', animated: true },
    { name: '184723locked', id: '103', available: false }, { name: 'other', id: '104' }]);
  assert.equal(emojis.warning, '<:11781warning:101>');
  assert.equal(emojis.yes, '<a:1231233yes:102>');
  assert.equal(emojis.locked, '🔒'); assert.equal(emojis.search, '🔎');
  assert.equal(duration(90061000), '1 d 1 h 1 min 1 s'); assert.equal(duration(-100), '0 s');
});

test('health probe validates the service and game availability instead of accepting any HTTP 200', async () => {
  let options;
  const good = await probeHealth('https://example.test/v1/health', async (url, init) => {
    assert.equal(url, 'https://example.test/v1/health'); options = init;
    return { ok: true, json: async () => ({ service: 'saturnfn', game: true }) };
  });
  assert.equal(good.ok, true); assert.ok(options.signal); assert.equal(options.headers['User-Agent'], 'saturnfn-discord-status');
  const missingGame = await probeHealth('https://example.test', async () => ({ ok: true, json: async () => ({ service: 'saturnfn', game: false }) }));
  assert.equal(missingGame.ok, false); assert.match(missingGame.detail, /game service unavailable/);
  const malformed = await probeHealth('https://example.test', async () => ({ ok: true, json: async () => ({ service: 'other', game: true }) }));
  assert.equal(malformed.ok, false); assert.match(malformed.detail, /Invalid/);
  const badHttp = await probeHealth('https://example.test', async () => ({ ok: false, status: 502 }));
  assert.equal(badHttp.ok, false); assert.equal(badHttp.detail, 'HTTP 502');
  const timeout = await probeHealth('https://example.test', async () => { throw Object.assign(new Error('secret host detail'), { name: 'TimeoutError' }); });
  assert.equal(timeout.ok, false); assert.equal(timeout.detail, 'Response timed out');
  const badJson = await probeHealth('https://example.test', async () => ({ ok: true, json: async () => { throw new Error('private data'); } }));
  assert.equal(badJson.ok, false); assert.doesNotMatch(badJson.detail, /private data/);
});

test('systemd probe reads a fixed unit without a shell and parses process exit details and UTC times', async () => {
  const result = await readService(async (command, args, options) => {
    assert.equal(command, 'systemctl'); assert.equal(args[0], 'show'); assert.equal(args[1], 'saturnfn.service');
    assert.equal(args.length, 3); assert.equal(options.shell, undefined); assert.equal(options.timeout, 3000);
    assert.equal(options.env.LC_ALL, 'C'); assert.equal(options.env.TZ, 'UTC');
    assert.doesNotMatch(args[2], /Environment|Logs|Journal/);
    return { stdout: ['LoadState=loaded', 'ActiveState=failed', 'SubState=failed', 'InvocationID=abc', 'NRestarts=4',
      'Result=exit-code', 'ExecMainCode=1', 'ExecMainStatus=7', 'ExecMainStartTimestamp=Sat 2026-10-31 13:23:01 UTC',
      'ExecMainExitTimestamp=Sat 2026-10-31 13:24:01 UTC'].join('\n') };
  });
  assert.equal(result.active, 'failed'); assert.equal(result.invocation, 'abc'); assert.equal(result.restarts, 4);
  assert.equal(result.exitCode, 1); assert.equal(result.exitStatus, 7);
  assert.equal(result.startedAt, Date.UTC(2026, 9, 31, 13, 23, 1));
  assert.equal(result.exitedAt - result.startedAt, 60000);
  assert.equal(await readService(async () => { throw new Error('D-Bus unavailable'); }), null);
  assert.equal(await readService(async () => ({ stdout: 'LoadState=not-found\nActiveState=inactive' })), null);
});
