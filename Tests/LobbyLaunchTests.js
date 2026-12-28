'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { superviseBackend } = require('../Tools/Lobby/backend');
const { withLaunchLock, processAlive } = require('../Tools/Lobby/launch-lock');
const { ensureBackend, checkLocalLogin, resolveRedirect, clientArguments, authArguments, disablePreEdit, canReusePreEditClient, dualKeybinds, canReuseDualKeybindsClient, canReuseNetworkClient } = require('../Tools/Lobby/launch');
const { backendRevision } = require('../Tools/Lobby/service-version');
const { prepareClientRuntime } = require('../Tools/Lobby/runtime');

// Drive retries explicitly so startup regressions do not depend on machine speed.
function clock(t) {
  const original = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout, now: Date.now };
  let now = Date.now(), nextId = 0;
  const pending = new Map();
  global.setTimeout = (callback, delay = 0) => {
    const id = ++nextId; pending.set(id, { callback, at: now + delay }); return id;
  };
  global.clearTimeout = id => pending.delete(id);
  Date.now = () => now;
  t.after(() => {
    global.setTimeout = original.setTimeout;
    global.clearTimeout = original.clearTimeout;
    Date.now = original.now;
  });
  return {
    get pending() { return pending.size; },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...pending].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        pending.delete(next[0]); now = next[1].at; next[1].callback();
      }
      now = until;
    },
  };
}
function fakeChild() {
  const child = new EventEmitter();
  child.signals = [];
  child.kill = signal => { child.signals.push(signal); return true; };
  return child;
}
function backend(t, options = {}) {
  const children = [], messages = [];
  const supervisor = superviseBackend({ delayMs: 10, start: () => {
    const child = fakeChild(); children.push(child); return child;
  }, log: { error: message => messages.push(message) }, ...options });
  t.after(() => {
    supervisor.stop();
    for (const child of children) child.emit('exit', 0, 'SIGTERM');
  });
  return { supervisor, children, messages };
}
function directory(t) {
  const value = fs.mkdtempSync(path.join(os.tmpdir(), 'fort-launch-test-'));
  t.after(() => fs.rmSync(value, { recursive: true, force: true }));
  return value;
}

test('backend restarts after a crash and waits for its child to stop', async t => {
  const timer = clock(t), { supervisor, children, messages } = backend(t);
  assert.equal(children.length, 1);
  children[0].emit('exit', 1, null);
  assert.equal(timer.pending, 1);
  timer.advance(9); assert.equal(children.length, 1);
  timer.advance(1); assert.equal(children.length, 2);
  assert.match(messages[0], /code 1/);
  let completed = false; supervisor.done.then(() => { completed = true; });
  supervisor.stop();
  assert.deepEqual(children[1].signals, ['SIGTERM']);
  await Promise.resolve(); assert.equal(completed, false);
  children[1].emit('exit', 0, 'SIGTERM');
  assert.equal(await supervisor.done, 0);
  timer.advance(1000); assert.equal(children.length, 2); assert.equal(timer.pending, 0);
});

test('stopping during retry delay cancels the next backend process', async t => {
  const timer = clock(t), { supervisor, children } = backend(t);
  children[0].emit('exit', null, 'SIGKILL');
  supervisor.stop();
  assert.equal(await supervisor.done, 0);
  timer.advance(1000);
  assert.equal(children.length, 1); assert.equal(timer.pending, 0);
});

test('backend stops after its restart budget is exhausted', async t => {
  const timer = clock(t), { supervisor, children, messages } = backend(t, { maxRestarts: 2 });
  children[0].emit('exit', 1); timer.advance(10);
  children[1].emit('exit', 1); timer.advance(19);
  assert.equal(children.length, 2);
  timer.advance(1); assert.equal(children.length, 3);
  children[2].emit('exit', 1);
  assert.equal(await supervisor.done, 1);
  assert.equal(timer.pending, 0);
  assert.match(messages.at(-1), /de façon répétée/);
});

test('old backend crashes leave the restart budget after its time window', async t => {
  const timer = clock(t), { supervisor, children } = backend(t, { maxRestarts: 1, windowMs: 100 });
  children[0].emit('exit', 1); timer.advance(10);
  timer.advance(101);
  children[1].emit('exit', 1); timer.advance(10);
  assert.equal(children.length, 3);
  supervisor.stop(); children[2].emit('exit', 0, 'SIGTERM');
  assert.equal(await supervisor.done, 0);
});

test('spawn throws and child error events both retry, without counting a duplicate exit', async t => {
  const timer = clock(t), children = [], messages = [];
  let starts = 0;
  const supervisor = superviseBackend({ delayMs: 10, maxRestarts: 2, log: { error: message => messages.push(message) }, start: () => {
    if (++starts === 1) throw new Error('spawn denied');
    const child = fakeChild(); children.push(child); return child;
  } });
  t.after(() => supervisor.stop());
  assert.match(messages[0], /spawn denied/);
  timer.advance(10);
  children[0].emit('error', new Error('spawn failed'));
  children[0].emit('exit', 1);
  assert.equal(timer.pending, 1);
  timer.advance(20); assert.equal(starts, 3);
  children[1].emit('exit', 1);
  assert.equal(await supervisor.done, 1);
  assert.equal(timer.pending, 0);
});

test('launch lock serializes simultaneous requests and returns each result', async t => {
  const timer = clock(t), saved = directory(t), order = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = withLaunchLock(saved, async () => { order.push('first'); await gate; order.push('released'); return 1; });
  const second = withLaunchLock(saved, () => { order.push('second'); return 2; });
  assert.deepEqual(order, ['first']); assert.equal(timer.pending, 1);
  release(); assert.equal(await first, 1);
  timer.advance(100); assert.equal(await second, 2);
  assert.deepEqual(order, ['first', 'released', 'second']);
  assert.equal(fs.existsSync(path.join(saved, 'launch.lock')), false);
});

test('launch lock releases after failure and preserves the original error', async t => {
  const saved = directory(t), failure = new Error('runtime preparation failed');
  await assert.rejects(withLaunchLock(saved, () => { throw failure; }), error => error === failure);
  assert.equal(fs.existsSync(path.join(saved, 'launch.lock')), false);
  assert.equal(await withLaunchLock(saved, () => 'recovered'), 'recovered');
});

test('launch lock recovers a dead process and an old incomplete lock', async t => {
  const saved = directory(t), file = path.join(saved, 'launch.lock');
  const deadPid = 2147483647;
  assert.equal(processAlive(deadPid), false);
  fs.writeFileSync(file, `${deadPid}\n`);
  assert.equal(await withLaunchLock(saved, () => 'dead owner recovered'), 'dead owner recovered');
  fs.writeFileSync(file, '');
  const old = new Date(Date.now() - 31000); fs.utimesSync(file, old, old);
  assert.equal(await withLaunchLock(saved, () => 'incomplete owner recovered'), 'incomplete owner recovered');
});

test('launch lock respects a live owner and a newly created incomplete lock', async t => {
  const saved = directory(t), file = path.join(saved, 'launch.lock');
  let calls = 0;
  for (const contents of [`${process.pid}\n`, '']) {
    fs.writeFileSync(file, contents);
    await assert.rejects(withLaunchLock(saved, () => { ++calls; }, 0), /Un autre lancement/);
    assert.equal(fs.readFileSync(file, 'utf8'), contents);
  }
  assert.equal(calls, 0);
});

test('launch lock release does not delete a replacement owner', async t => {
  const saved = directory(t), file = path.join(saved, 'launch.lock');
  const replacement = `${process.ppid}\n`;
  await withLaunchLock(saved, () => fs.writeFileSync(file, replacement));
  assert.equal(fs.readFileSync(file, 'utf8'), replacement);
});

test('process liveness rejects malformed identifiers and accepts this launcher', () => {
  for (const pid of [undefined, null, '', '1', -1, 0, 1.5, NaN]) assert.equal(processAlive(pid), false);
  assert.equal(processAlive(process.pid), true);
});

function service(overrides = {}) {
  return { service: 'FortExternalServer-lobby', backendRevision, pid: 202, supervisorPid: 101,
    ready: true, match: { state: 'idle' }, ...overrides };
}
function readiness(options = {}) {
  const responses = options.responses || [service()];
  const live = new Set(options.live || [101]);
  const state = { probes: 0, starts: 0, stopped: [], pauses: 0 };
  const dependencies = {
    probe: async () => responses[Math.min(state.probes++, responses.length - 1)],
    start: async () => { ++state.starts; live.add(303); return { pid: 303 }; },
    alive: pid => live.has(pid), rememberedPid: () => 101,
    stop: pid => { state.stopped.push(pid); live.delete(pid); },
    pause: async () => { ++state.pauses; }, ...options.dependencies,
  };
  return { state, dependencies };
}

test('backend readiness refuses an unrelated service without stopping or spawning anything', async () => {
  const { state, dependencies } = readiness({ responses: [{ service: 'another-server' }] });
  await assert.rejects(ensureBackend(dependencies), /3551.*autre service/);
  assert.equal(state.starts, 0); assert.deepEqual(state.stopped, []); assert.equal(state.pauses, 0);
});

test('backend readiness waits for all listeners before accepting a running service', async () => {
  const ready = service();
  const { state, dependencies } = readiness({ responses: [service({ ready: false }), ready] });
  assert.equal(await ensureBackend(dependencies), ready);
  assert.equal(state.pauses, 1); assert.equal(state.starts, 0); assert.deepEqual(state.stopped, []);
});

test('backend readiness gives an existing supervisor time to recover without a duplicate spawn', async () => {
  const ready = service();
  const { state, dependencies } = readiness({ responses: [null, null, ready] });
  assert.equal(await ensureBackend(dependencies), ready);
  assert.equal(state.pauses, 2); assert.equal(state.starts, 0); assert.deepEqual(state.stopped, []);
});

test('backend replacement stops the supervisor, then waits for a new ready backend', async () => {
  const ready = service({ pid: 404, supervisorPid: 303 });
  const { state, dependencies } = readiness({ responses: [service({ backendRevision: 'outdated' }), null,
    service({ pid: 404, supervisorPid: 303, ready: false }), ready] });
  assert.equal(await ensureBackend(dependencies), ready);
  assert.deepEqual(state.stopped, [101]); assert.equal(state.starts, 1);
  assert.equal(state.probes, 4);
});

test('backend replacement stops an orphan backend when its supervisor is dead', async () => {
  const ready = service({ pid: 404, supervisorPid: 303 });
  const { state, dependencies } = readiness({ live: [], responses: [service(), null, ready] });
  assert.equal(await ensureBackend(dependencies), ready);
  assert.deepEqual(state.stopped, [202]); assert.equal(state.starts, 1);
});

test('backend readiness refuses replacement while Fortnite or a match is running', async () => {
  for (const options of [
    { responses: [service({ backendRevision: 'outdated' })], dependencies: { clientRunning: true } },
    { live: [], responses: [service()], dependencies: { clientRunning: true } },
    { responses: [service({ backendRevision: 'outdated', match: { state: 'running' } })] },
  ]) {
    const { state, dependencies } = readiness(options);
    await assert.rejects(ensureBackend(dependencies), /Quitte/);
    assert.deepEqual(state.stopped, []); assert.equal(state.starts, 0);
  }
});

test('backend startup propagates spawn failure and fails promptly if its supervisor dies', async () => {
  const failure = new Error('backend spawn denied');
  const throwing = readiness({ responses: [null], live: [], dependencies: { start: async () => { throw failure; } } });
  await assert.rejects(ensureBackend(throwing.dependencies), error => error === failure);
  const dead = readiness({ responses: [null], live: [], dependencies: { start: async () => ({ pid: 303 }) } });
  await assert.rejects(ensureBackend(dead.dependencies), /n’est pas prêt/);
  assert.equal(dead.state.pauses, 0);
});

test('backend readiness rejects a listener that never becomes ready', async () => {
  const { state, dependencies } = readiness({ responses: [service({ ready: false })] });
  await assert.rejects(ensureBackend(dependencies), /n’est pas prêt/);
  assert.equal(state.pauses, 100); assert.equal(state.starts, 0); assert.deepEqual(state.stopped, []);
});

test('local login preflight uses client credentials, verifies and revokes only its own token', async () => {
  const requests = [], token = 'local token/secret';
  await checkLocalLogin(async (route, options) => {
    requests.push({ route, options });
    return route.endsWith('/token') ? { status: 200, json: { access_token: token } } :
      { status: route.includes('/sessions/kill/') ? 204 : 200 };
  });
  assert.deepEqual(requests, [
    { route: '/account/api/oauth/token', options: { method: 'POST', body: { grant_type: 'client_credentials' } } },
    { route: '/account/api/oauth/verify', options: { token } },
    { route: `/account/api/oauth/sessions/kill/${encodeURIComponent(token)}`, options: { method: 'DELETE' } },
  ]);
});

test('local login preflight revokes its temporary token when verification fails', async () => {
  for (const failure of [null, { status: 401 }, new Error('connection lost')]) {
    const requests = [];
    await assert.rejects(checkLocalLogin(async route => {
      requests.push(route);
      if (route.endsWith('/token')) return { status: 200, json: { access_token: 'temporary' } };
      if (route.endsWith('/verify')) { if (failure instanceof Error) throw failure; return failure; }
      return { status: 204 };
    }));
    assert.equal(requests.at(-1), '/account/api/oauth/sessions/kill/temporary');
    assert.equal(requests.length, 3);
  }
});

test('local login preflight rejects absent or unsuccessful token responses', async () => {
  for (const response of [null, { status: 401, json: { access_token: 'rejected' } },
    { status: 200, json: {} }, { status: 200, json: { access_token: '' } }, { status: 200, json: { access_token: 123 } }]) {
    let requests = 0;
    await assert.rejects(checkLocalLogin(async () => { ++requests; return response; }), /ne répond pas à la connexion/);
    assert.equal(requests, 1);
  }
});

test('local login preflight fails if the backend disappears during final token cleanup', async () => {
  for (const cleanup of [null, { status: 500 }]) {
    await assert.rejects(checkLocalLogin(async route => {
      if (route.endsWith('/token')) return { status: 200, json: { access_token: 'temporary' } };
      if (route.endsWith('/verify')) return { status: 200 };
      return cleanup;
    }), /s’est arrêté pendant la vérification/);
  }
});

test('Fortnite keeps macOS compiled Metal shaders between launches, online and offline', () => {
  const server = { url: 'https://saturn.example', code: 'a'.repeat(32) };
  for (const target of [server, null]) {
    const args = clientArguments(target);
    assert.deepEqual(args.slice(0, 3), authArguments(target));
    assert.ok(args.includes('-skippsoclear'));
    assert.equal(new Set(args).size, args.length);
  }
});

test('online hosts bind to loopback and cannot reuse an older or offline game process', () => {
  const server = { url: 'https://saturn.example', code: 'a'.repeat(32) };
  assert.deepEqual(clientArguments(server).filter(arg => /^-multihome=/i.test(arg)), ['-MULTIHOME=127.0.0.1']);
  assert.equal(clientArguments(null).some(arg => /^-multihome=/i.test(arg)), false);
  assert.equal(canReuseNetworkClient({}, server), false);
  assert.equal(canReuseNetworkClient({ loopbackOnly: false }, server), false);
  assert.equal(canReuseNetworkClient({ loopbackOnly: true }, server), true);
  assert.equal(canReuseNetworkClient({ loopbackOnly: true }, null), false);
  assert.equal(canReuseNetworkClient({ loopbackOnly: false }, null), true);
});

const nativeLibrary = path.resolve(__dirname, '../Binaries/Mac/LocalServiceRedirect.dylib');
const unsupportedClient = path.resolve(__dirname, '../Binaries/Mac/LocalServiceRedirectTests');
test('an unsupported online executable exits before joining an unprotected game', {
  skip: process.platform !== 'darwin' || !fs.existsSync(nativeLibrary) || !fs.existsSync(unsupportedClient),
}, () => {
  const child = spawnSync(unsupportedClient, [], { encoding: 'utf8', timeout: 10000, env: { ...process.env,
    DYLD_INSERT_LIBRARIES: nativeLibrary, FORT_MAC_MATCH_EXPERIMENTAL: '1', SATURNFN_SERVICE_URL: 'https://saturnfn.example.org',
  } });
  assert.equal(child.error, undefined);
  assert.equal(child.signal, null);
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Unsupported executable UUID/);
});

test('pre-edit is disabled only by the launcher value 1, and an open Fortnite is reused only with the same choice', () => {
  assert.equal(disablePreEdit({ SATURN_DISABLE_PRE_EDIT: '1' }), true);
  for (const value of [undefined, '', '0', 'true', 'yes', ' 1']) assert.equal(disablePreEdit({ SATURN_DISABLE_PRE_EDIT: value }), false);
  assert.equal(canReusePreEditClient({ disablePreEdit: true }, true), true);
  assert.equal(canReusePreEditClient({ disablePreEdit: false }, false), true);
  // Clients started before this setting existed kept Fortnite's pre-edit.
  assert.equal(canReusePreEditClient({}, false), true);
  assert.equal(canReusePreEditClient({}, true), false);
  assert.equal(canReusePreEditClient({ disablePreEdit: true }, false), false);
});

test('prebuilt engines use the shipped binaries and report a missing one', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-engine-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'Binaries/Mac'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Binaries/Mac/LocalServiceRedirect.dylib'), '');
  assert.throws(() => resolveRedirect({ prebuilt: true, root }), /moteur SaturnFN est incomplet/);
  fs.writeFileSync(path.join(root, 'Binaries/Mac/FortExternalServer'), '');
  assert.equal(resolveRedirect({ prebuilt: true, root }), path.join(root, 'Binaries/Mac/LocalServiceRedirect.dylib'));
});

test('client build preparation needs no pak keys and removes obsolete generated data and the offline lobby files', t => {
  const root = directory(t), build = path.join(root, 'build'), saved = path.join(root, 'Saved');
  const contents = path.join(build, 'FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents');
  fs.mkdirSync(path.join(build, 'FortniteGame/Content/Paks'), { recursive: true });
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  for (const file of ['Info.plist', 'PkgInfo', 'MacOS/FortniteClient-Mac-Shipping']) fs.writeFileSync(path.join(contents, file), 'fixture');
  fs.mkdirSync(saved);
  const old = ['keys.json', 'cosmetics.json', 'cosmetic-metadata.json', 'build-report.json', 'bot-cosmetics.txt'];
  for (const file of old) fs.writeFileSync(path.join(saved, file), 'old generated data');
  // The SaturnFN server keeps lockers and stats; the offline lobby that used these files is not in a player's engine.
  const offline = ['profiles.json', 'stats.json', 'sessions.json', 'match-state.json', 'backend-output.log', 'backend-pid.json'];
  for (const file of [...offline, 'account.json', 'match-host.log']) fs.writeFileSync(path.join(saved, file), `player ${file}`);
  for (const folder of ['accounts/c4c1705e187a0dd9bf6196b39189d5a9', 'cloudstorage/x']) {
    fs.mkdirSync(path.join(saved, folder), { recursive: true });
    fs.writeFileSync(path.join(saved, folder, 'profiles.json'), 'old');
  }
  const result = prepareClientRuntime(build, { folder: saved, prebuilt: true });
  assert.ok(fs.existsSync(result.executable));
  for (const file of [...old, ...offline, 'accounts', 'cloudstorage']) assert.equal(fs.existsSync(path.join(saved, file)), false, file);
  for (const file of ['account.json', 'match-host.log']) assert.equal(fs.readFileSync(path.join(saved, file), 'utf8'), `player ${file}`);
  fs.writeFileSync(path.join(saved, 'keys.json'), 'private development data');
  prepareClientRuntime(build, { folder: saved, prebuilt: false });
  assert.equal(fs.readFileSync(path.join(saved, 'keys.json'), 'utf8'), 'private development data');
});

test('the runtime mirror links extra Metal library slots to the build global library, never over a real file', t => {
  const { prepareRuntime } = require('../Tools/Lobby/runtime');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-runtime-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const build = path.join(root, 'build'), saved = path.join(root, 'saved'), content = path.join(build, 'FortniteGame/Content');
  fs.mkdirSync(path.join(content, 'Paks'), { recursive: true });
  for (const name of ['Global_SF_METAL_SM5.0.metallib', 'FortniteGame_SF_METAL_SM5.32.metallib', 'FortniteGame_SF_METAL_SM5.34.metallib']) fs.writeFileSync(path.join(content, name), name);
  const app = path.join(build, 'FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents');
  fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
  for (const [name, data] of [['MacOS/FortniteClient-Mac-Shipping', 'bin'], ['Info.plist', 'plist'], ['PkgInfo', 'APPL']]) fs.writeFileSync(path.join(app, name), data);
  prepareRuntime(build, saved); prepareRuntime(build, saved);
  const runtime = path.join(saved, 'Runtime/FortniteGame/Content'), target = name => fs.readlinkSync(path.join(runtime, name));
  assert.equal(target('FortniteGame_SF_METAL_SM5.33.metallib'), path.join(content, 'Global_SF_METAL_SM5.0.metallib'));
  assert.equal(target('FortniteGame_SF_METAL_SM5.34.metallib'), path.join(content, 'FortniteGame_SF_METAL_SM5.34.metallib'), 'a library the build has keeps its own file');
  assert.equal(target('FortniteGame_SF_METAL_SM5.36.metallib'), path.join(content, 'Global_SF_METAL_SM5.0.metallib'));
  assert.equal(fs.existsSync(path.join(runtime, 'FortniteGame_SF_METAL_SM5.37.metallib')), false);
});

/** A minimal x86_64 Mach-O header with the two load commands that carry a declared SDK. */
function machO({ minSdk = 0x0a0f00, buildSdk = 0x0a0f00 } = {}) {
  const binary = Buffer.alloc(32 + 16 + 24 + 8);
  binary.writeUInt32LE(0xfeedfacf, 0); binary.writeUInt32LE(2, 16);
  binary.writeUInt32LE(0x24, 32); binary.writeUInt32LE(16, 36); binary.writeUInt32LE(0x0a0d00, 40); binary.writeUInt32LE(minSdk, 44);
  binary.writeUInt32LE(0x32, 48); binary.writeUInt32LE(24, 52); binary.writeUInt32LE(1, 56); binary.writeUInt32LE(0x0a0e00, 60); binary.writeUInt32LE(buildSdk, 64);
  return binary;
}
function fakeBuild(root, binary) {
  const build = path.join(root, 'build'), content = path.join(build, 'FortniteGame/Content');
  fs.mkdirSync(path.join(content, 'Paks'), { recursive: true });
  for (const name of ['Global_SF_METAL_SM5.0.metallib', 'FortniteGame_SF_METAL_SM5.0.metallib']) fs.writeFileSync(path.join(content, name), name);
  const app = path.join(build, 'FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents');
  fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(app, '_CodeSignature'));
  fs.writeFileSync(path.join(app, 'MacOS/FortniteClient-Mac-Shipping'), binary);
  for (const [name, data] of [['Info.plist', 'plist'], ['PkgInfo', 'APPL']]) fs.writeFileSync(path.join(app, name), data);
  return { build, content };
}

test('the runtime accepts a Lite library link resolved by an older update, but rejects other destinations and real files', t => {
  const { prepareRuntime } = require('../Tools/Lobby/runtime');
  const root = directory(t), { build } = fakeBuild(root, 'bin'), saved = path.join(root, 'saved');
  const library = 'FortniteGame/Binaries/Mac/libEOSSDK-Mac-Shipping.dylib';
  const source = path.join(build, library), target = path.join(saved, 'Runtime', library);
  const payload = path.join(root, 'payload');
  fs.writeFileSync(payload, 'library');
  fs.symlinkSync(payload, source);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(fs.realpathSync(source), target);
  prepareRuntime(build, saved, { metalCache: null });
  assert.equal(fs.realpathSync(target), fs.realpathSync(source));
  fs.unlinkSync(target);
  const other = path.join(root, 'other');
  fs.writeFileSync(other, 'other');
  fs.symlinkSync(other, target);
  assert.throws(() => prepareRuntime(build, saved, { metalCache: null }), /already belongs to something else/);
  assert.equal(fs.readlinkSync(target), other);
  fs.unlinkSync(target);
  fs.writeFileSync(target, 'keep');
  assert.throws(() => prepareRuntime(build, saved, { metalCache: null }), /already belongs to something else/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
});

test('the client executable declares SDK 13 so Metal reads its libraries lazily; other files are left alone', () => {
  const { declareSdk13 } = require('../Tools/Lobby/runtime');
  const patched = declareSdk13(machO());
  assert.equal(patched.readUInt32LE(44), 0x0d0000);
  assert.equal(patched.readUInt32LE(64), 0x0d0000);
  assert.equal(patched.readUInt32LE(40), 0x0a0d00, 'the minimum macOS version is unchanged');
  assert.equal(patched.length, machO().length);
  assert.equal(declareSdk13(machO({ minSdk: 0x0e0000, buildSdk: 0x0d0000 })), null);
  assert.equal(declareSdk13(Buffer.from('not a mach-o binary, just text')), null);
  const truncated = machO(); truncated.writeUInt32LE(4096, 36);
  assert.equal(declareSdk13(truncated), null);
});

test('the runtime signs the SDK 13 executable outside the app bundle, once per build executable', t => {
  const { prepareRuntime } = require('../Tools/Lobby/runtime');
  const root = directory(t), { build } = fakeBuild(root, machO()), saved = path.join(root, 'saved');
  const signed = [];
  const sign = file => { signed.push(file); assert.ok(!file.includes('.app/'), 'signing inside the bundle would rewrite the build _CodeSignature'); return true; };
  const executable = prepareRuntime(build, saved, { metalCache: null, sign });
  assert.equal(fs.readFileSync(executable).readUInt32LE(44), 0x0d0000);
  assert.equal(fs.lstatSync(executable).isSymbolicLink(), false);
  prepareRuntime(build, saved, { metalCache: null, sign });
  assert.equal(signed.length, 1);
  assert.equal(fs.existsSync(path.join(saved, 'Runtime/.executable-staging')), false);
  const stamp = JSON.parse(fs.readFileSync(path.join(saved, 'Runtime/.executable.json'), 'utf8'));
  assert.equal(stamp.result, 'sdk13-v1');
});

test('a client that cannot be signed falls back to the build executable, without retrying at every launch', t => {
  const { prepareRuntime } = require('../Tools/Lobby/runtime');
  const root = directory(t), binary = machO(), { build } = fakeBuild(root, binary), saved = path.join(root, 'saved');
  let attempts = 0;
  const sign = () => { attempts++; return false; };
  const executable = prepareRuntime(build, saved, { metalCache: null, sign });
  assert.deepEqual(fs.readFileSync(executable), binary);
  prepareRuntime(build, saved, { metalCache: null, sign });
  assert.equal(attempts, 1);
  const original = process.env.SATURNFN_ORIGINAL_EXECUTABLE;
  process.env.SATURNFN_ORIGINAL_EXECUTABLE = '1';
  t.after(() => { if (original === undefined) delete process.env.SATURNFN_ORIGINAL_EXECUTABLE; else process.env.SATURNFN_ORIGINAL_EXECUTABLE = original; });
  prepareRuntime(build, saved, { metalCache: null, sign: () => assert.fail('the original executable is never signed') });
  assert.deepEqual(fs.readFileSync(executable), binary);
});

test('Metal libraries from another volume are read from a local copy, and the links can move back to the build', t => {
  const { prepareRuntime } = require('../Tools/Lobby/runtime');
  const root = directory(t), { build, content } = fakeBuild(root, 'bin'), saved = path.join(root, 'saved'), cache = path.join(root, 'cache');
  const runtime = path.join(saved, 'Runtime/FortniteGame/Content'), target = name => fs.readlinkSync(path.join(runtime, name));
  prepareRuntime(build, saved, { metalCache: cache });
  assert.equal(target('FortniteGame_SF_METAL_SM5.0.metallib'), path.join(cache, 'FortniteGame_SF_METAL_SM5.0.metallib'));
  assert.equal(fs.readFileSync(path.join(cache, 'FortniteGame_SF_METAL_SM5.0.metallib'), 'utf8'), 'FortniteGame_SF_METAL_SM5.0.metallib');
  assert.equal(target('FortniteGame_SF_METAL_SM5.33.metallib'), path.join(cache, 'Global_SF_METAL_SM5.0.metallib'));
  prepareRuntime(build, saved, { metalCache: null });
  assert.equal(target('FortniteGame_SF_METAL_SM5.0.metallib'), path.join(content, 'FortniteGame_SF_METAL_SM5.0.metallib'));
  assert.equal(target('FortniteGame_SF_METAL_SM5.33.metallib'), path.join(content, 'Global_SF_METAL_SM5.0.metallib'));
  fs.unlinkSync(path.join(runtime, 'FortniteGame_SF_METAL_SM5.0.metallib'));
  fs.writeFileSync(path.join(runtime, 'FortniteGame_SF_METAL_SM5.0.metallib'), 'someone else');
  assert.throws(() => prepareRuntime(build, saved, { metalCache: null }), /already belongs to something else/);
});

test('logs past 20 MB move to .old and only the 10 latest Fortnite log backups stay', t => {
  const { capLog, pruneFortniteLogBackups } = require('../Tools/Lobby/runtime');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-logs-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const log = path.join(root, 'client-output.log');
  capLog(log, 10);
  fs.writeFileSync(log, '12345');
  capLog(log, 10);
  assert.equal(fs.readFileSync(log, 'utf8'), '12345');
  fs.writeFileSync(`${log}.old`, 'older');
  fs.writeFileSync(log, '0123456789AB');
  capLog(log, 10);
  assert.equal(fs.existsSync(log), false);
  assert.equal(fs.readFileSync(`${log}.old`, 'utf8'), '0123456789AB');

  const logs = path.join(root, 'FortniteGame');
  fs.mkdirSync(logs);
  const backups = [];
  for (let day = 1; day <= 13; day++) backups.push(`FortniteGame-backup-2026.11.${String(day).padStart(2, '0')}-20.10.35.log`);
  backups.push('FortniteGame-backup-2026.12.09-21.00.25.log');
  for (const name of [...backups, 'FortniteGame.log', 'notes.log']) fs.writeFileSync(path.join(logs, name), 'x');
  assert.equal(pruneFortniteLogBackups(logs), 4);
  assert.deepEqual(fs.readdirSync(logs).sort(), [...backups.slice(4), 'FortniteGame.log', 'notes.log'].sort());
  assert.equal(pruneFortniteLogBackups(path.join(root, 'missing')), 0);
});

test('custom fullscreen replaces the default window without conflicting dimensions', () => {
  const display = value => clientArguments(null, value).filter(arg => /^-(windowed|fullscreen|ForceRes|Res[XY])/.test(arg));
  assert.deepEqual(display(''), ['-windowed', '-ResX=1600', '-ResY=900']);
  assert.deepEqual(display('1440x1080'), ['-windowed', '-ForceRes', '-ResX=1440', '-ResY=1080']);
  for (const invalid of ['0x1080', '1440x1080 -log', '8000x900', '640x479'])
    assert.throws(() => display(invalid), /Résolution/);
});

test('dual keybinds follow the launcher switch exactly', () => {
  assert.equal(dualKeybinds({ SATURN_DUAL_KEYBINDS: '1' }), true);
  for (const value of [undefined, '', '0', 'true', 'yes', ' 1']) assert.equal(dualKeybinds({ SATURN_DUAL_KEYBINDS: value }), false);
  assert.equal(canReuseDualKeybindsClient({ dualKeybinds: true }, true), true);
  assert.equal(canReuseDualKeybindsClient({ dualKeybinds: false }, false), true);
  assert.equal(canReuseDualKeybindsClient({}, false), true);
  assert.equal(canReuseDualKeybindsClient({}, true), false);
  assert.equal(canReuseDualKeybindsClient({ dualKeybinds: true }, false), false);
});
