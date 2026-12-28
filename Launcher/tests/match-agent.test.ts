import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { anticheatEvent, lateGameEvent, questsEvent, engineHostRunner, MatchAgent, measureNetwork, type HostEvent, type MatchJob, type RunHost } from '../src/main/match-agent';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** An engine whose Tools/Match/host.js reads its job and answers as the real one does (Tests/MatchHostTests.js covers that one). */
function engine() {
  const root = mkdtempSync(join(tmpdir(), 'saturn-agent-')); dirs.push(root);
  mkdirSync(join(root, 'Tools/Match'), { recursive: true });
  writeFileSync(join(root, 'Tools/Match/host.js'), `let input = '';
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const job = JSON.parse(input), say = event => console.log('FORT_LOBBY_EVENT ' + JSON.stringify(event));
  if (job.multiplayer) console.log('multiplayer ' + JSON.stringify(job.multiplayer));
  if (job.multiplayer?.role === 'guest') {
    say({ state: 'ready', address: job.multiplayer.host, port: job.multiplayer.port });
    if (job.loadout?.guestExit) setTimeout(() => say({ state: 'ended' }), 10);
    return;
  }
  say({ state: 'ready' });
  console.log('host says ' + job.mode + ' ' + (job.nativeConfig ? 'config-' + job.nativeConfig.schema : job.loadout.skin));
  if (job.mode === 'duo') { process.on('SIGTERM', () => { say({ state: 'ended' }); process.exit(0); }); setInterval(() => {}, 1000); return; }
  if (job.mode === 'squad') process.exit(3);
  if (job.loadout?.replay) {
    say({ state: 'replay', at: 0, rows: [['ab'.repeat(16), 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]] });
    say({ state: 'replay', at: 0, rows: [['invalid']] });
  }
  if (job.loadout?.anticheat) {
    say({ state: 'anticheat', account: 'ab'.repeat(16), check: 'speed', verdict: 'cheat', detail: 'trop vite', evidence: { speedCmS: 2400, bad: 'x' }, extra: 1 });
    say({ state: 'anticheat', account: 'AB'.repeat(16), check: 'speed', verdict: 'cheat' });
    say({ state: 'anticheat', account: 'ab'.repeat(16), check: 'speed', verdict: 'maybe' });
    say({ state: 'ended' });
    return;
  }
  if (job.loadout?.rewards) {
    for (const kills of [-1, 1.5, 1001, '2', null]) say({ state: 'rewards', kills, victory: false });
    for (const victory of [undefined, 1, 'true', null]) say({ state: 'rewards', kills: 2, victory });
    process.stdout.write('FORT_LOBBY_EV');
    setTimeout(() => {
      process.stdout.write('ENT ' + JSON.stringify({ state: 'rewards', kills: 1, victory: false, amount: 999999 }) + '\\n');
      say({ state: 'rewards', kills: 0, victory: false });
      say({ state: 'rewards', kills: 1000, victory: true });
      say({ state: 'rewards', kills: 1000, victory: true });
      say({ state: 'ended' });
    }, 10);
    return;
  }
  say({ state: 'ended' });
});
`);
  return root;
}

test('the engine’s host script gets the job on its input; its steps come back, its other lines go to the log', async () => {
  const lines: string[] = [], events: HostEvent[] = [];
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: engine(), prebuilt: true, onLine: line => lines.push(line) });
  await run({ job: 'a'.repeat(48), mode: 'solo', loadout: { skin: 'CID_434' } }, new AbortController().signal, event => events.push(event));
  expect(events).toEqual([{ state: 'ready' }, { state: 'ended' }]);
  expect(lines).toContain('host says solo CID_434');
});

test('replay frames cross the engine boundary without being echoed to the log', async () => {
  const events: HostEvent[] = [], lines: string[] = [];
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: engine(), prebuilt: true, onLine: line => lines.push(line) });
  await run({ job: 'a'.repeat(48), mode: 'solo', loadout: { replay: true } }, new AbortController().signal, event => events.push(event));
  expect(events).toEqual([{ state: 'ready' }, { state: 'replay', at: 0, rows: [['ab'.repeat(16), 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]] }, { state: 'ended' }]);
  expect(lines.join('')).not.toContain('replay');
});

test('the engine receives the VPS configuration without requiring a local locker document', async () => {
  const lines: string[] = [], events: HostEvent[] = [];
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: engine(), prebuilt: true, onLine: line => lines.push(line) });
  await run({ job: 'f'.repeat(48), mode: 'solo', nativeConfig: { schema: 1 } }, new AbortController().signal, event => events.push(event));
  expect(lines).toContain('host says solo config-1');
  expect(events).toEqual([{ state: 'ready' }, { state: 'ended' }]);
});

test('a clean engine exit before readiness reports an actionable reason instead of silently ending the assignment', async () => {
  const root = engine(), events: HostEvent[] = [];
  writeFileSync(join(root, 'Tools/Match/host.js'), 'process.stdin.resume();');
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: root, prebuilt: true });
  await run({ job: 'not-prepared', mode: 'solo', nativeConfig: { schema: 1 } }, new AbortController().signal, event => events.push(event));
  expect(events).toEqual([{ state: 'ended', error: 'Le moteur de parties s’est arrêté avant de préparer la connexion. Relance Fortnite depuis SaturnFN.' }]);
});

test.each([{ state: 'failed', code: 0 }, { state: 'failed', code: 3 }, { state: 'ended', code: 0 }])(
  'an engine $state report preserves its own error when it exits before readiness with code $code', async ({ state, code }) => {
    const root = engine(), events: HostEvent[] = [], nativeError = 'Quitte Fortnite et relance le jeu pour charger le moteur de parties actuel.';
    const event = { state, error: nativeError };
    writeFileSync(join(root, 'Tools/Match/host.js'), `process.stdin.resume(); console.log('FORT_LOBBY_EVENT ' + ${JSON.stringify(JSON.stringify(event))}); process.exitCode = ${code};`);
    const run = engineHostRunner({ execPath: process.execPath, engineRoot: root, prebuilt: true });
    await run({ job: 'native-failure', mode: 'solo', nativeConfig: { schema: 1 } }, new AbortController().signal, event => events.push(event));
    expect(events).toEqual(state === 'ended' ? [event] : [event, { state: 'ended' }]);
  });

test('cancelling an engine before readiness ends normally without inventing a preparation failure', async () => {
  const root = engine(), abort = new AbortController(), events: HostEvent[] = [];
  writeFileSync(join(root, 'Tools/Match/host.js'), "process.stdin.resume(); setInterval(() => {}, 1000); console.log('preparing');");
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: root, prebuilt: true,
    onLine: line => { if (line === 'preparing') abort.abort(); } });
  await run({ job: 'cancelled-preparation', mode: 'solo', nativeConfig: { schema: 1 } }, abort.signal, event => events.push(event));
  expect(events).toEqual([{ state: 'ended' }]);
});

test('a relayed guest joins its local UDP endpoint and stays active until the server cancels the match', async () => {
  const lines: string[] = [], events: HostEvent[] = [], abort = new AbortController();
  let resolveClosed: () => void = () => {}, closed = false;
  const config = { url: 'wss://saturn.test/v1/relay/one', role: 'guest' as const, peerId: 2 };
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: engine(), prebuilt: true, onLine: line => lines.push(line),
    openRelay: async (received, signal) => {
      expect(received).toEqual(config); expect(signal.aborted).toBe(false);
      return { address: '127.0.0.1', port: 46123, closed: new Promise<void>(resolve => { resolveClosed = resolve; }), close() { closed = true; resolveClosed(); } };
    } });
  let done = false;
  const running = run({ job: 'guest', mode: 'duo', nativeConfig: { schema: 1 },
    multiplayer: { role: 'guest', maxPlayers: 2, port: 7777, relay: config } }, abort.signal, event => events.push(event)).then(() => { done = true; });
  await expect.poll(() => events.length, { timeout: 5000 }).toBe(1);
  expect(events).toEqual([{ state: 'ready', address: '127.0.0.1', port: 46123 }]);
  expect(lines).toContain('multiplayer ' + JSON.stringify({ role: 'guest', maxPlayers: 2, port: 46123, relay: config, host: '127.0.0.1' }));
  expect(done).toBe(false); expect(closed).toBe(false);
  abort.abort(); await running;
  expect(events.at(-1)).toEqual({ state: 'ended' }); expect(closed).toBe(true);
});

test('a relay loss ends the local runner and reports why to the VPS', async () => {
  const events: HostEvent[] = [];
  let disconnect: () => void = () => {}, closed = false;
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: engine(), prebuilt: true,
    openRelay: async () => ({ address: '127.0.0.1', port: 48123,
      closed: new Promise<void>(resolve => { disconnect = resolve; }), close() { closed = true; } }) });
  const running = run({ job: 'guest', mode: 'solo', nativeConfig: { schema: 1 }, multiplayer: { role: 'guest', maxPlayers: 2,
    relay: { url: 'wss://saturn.test/relay', role: 'guest', peerId: 1 } } }, new AbortController().signal, event => events.push(event));
  await expect.poll(() => events[0]?.state, { timeout: 5000 }).toBe('ready');
  disconnect(); await running;
  expect(events.map(event => event.state)).toEqual(['ready', 'failed', 'ended']);
  expect(events[1]).toHaveProperty('error', 'La connexion multijoueur au VPS a été interrompue.');
  expect(closed).toBe(true);
});

test('a guest adapter that detects Fortnite closing ends the reservation and closes its relay', async () => {
  const events: HostEvent[] = [];
  let closed = false;
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: engine(), prebuilt: true,
    openRelay: async () => ({ address: '127.0.0.1', port: 48123, closed: new Promise<void>(() => {}), close() { closed = true; } }) });
  await run({ job: 'guest', mode: 'solo', loadout: { guestExit: true }, multiplayer: { role: 'guest', maxPlayers: 2,
    relay: { url: 'wss://saturn.test/relay', role: 'guest', peerId: 1 } } }, new AbortController().signal, event => events.push(event));
  expect(events).toEqual([{ state: 'ready', address: '127.0.0.1', port: 48123 }, { state: 'ended' }]);
  expect(closed).toBe(true);
});

test('network telemetry measures three health round trips and variation, with actual machine capacity', async () => {
  const calls: string[] = [], times = [0, 80, 80, 100, 100, 140];
  const telemetry = await measureNetwork('https://saturn.test', (async (url, init) => {
    calls.push(String(url)); expect(init?.cache).toBe('no-store');
    return new Response('{}');
  }) as typeof fetch, undefined, () => times.shift()!);
  expect(calls).toEqual(Array(3).fill('https://saturn.test/v1/health'));
  expect(telemetry.latencyMs).toBe(47); expect(telemetry.jitterMs).toBe(40);
  expect(Number.isInteger(telemetry.cores) && telemetry.cores > 0).toBe(true);
  expect(Number.isInteger(telemetry.memoryMb) && telemetry.memoryMb > 0).toBe(true);
});

test('the agent advertises multiplayer and sends authenticated telemetry without changing match reports', async () => {
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const reports: Array<{ url: string; body: unknown }> = [];
  const telemetry = { latencyMs: 30, jitterMs: 4, cores: 8, memoryMb: 16384 };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer session');
    if (url.endsWith('/events')) {
      expect(new Headers(init?.headers).get('X-SaturnFN-Multiplayer')).toBe('1');
      expect(new Headers(init?.headers).get('X-SaturnFN-Host-Reassignment')).toBe('1');
      expect(new Headers(init?.headers).get('X-SaturnFN-Arena')).toBe('1');
      expect(new Headers(init?.headers).get('X-SaturnFN-LateGame')).toBe('1');
      init?.signal?.addEventListener('abort', () => stream.close(), { once: true });
      return new Response(body);
    }
    reports.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response('{}');
  }) as typeof fetch;
  const agent = new MatchAgent({ server: 'https://saturn.test', token: 'session', runHost: async () => {}, fetchImpl,
    measureNetwork: async () => telemetry });
  try {
    agent.start();
    await expect.poll(() => reports.length).toBe(1);
    expect(reports).toEqual([{ url: 'https://saturn.test/v1/launcher/network', body: telemetry }]);
  } finally { agent.stop(); }
});

test('the agent forwards multiplayer assignments, reports guest ports and retains the job until cancellation', async () => {
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const jobs: MatchJob[] = [], posts: unknown[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/events')) {
      init?.signal?.addEventListener('abort', () => stream.close(), { once: true });
      return new Response(body);
    }
    if (url.endsWith('/match')) posts.push(JSON.parse(String(init?.body)));
    return new Response('{}');
  }) as typeof fetch;
  const runHost: RunHost = async (job, signal, emit) => {
    jobs.push(job); emit({ state: 'ready', address: '127.0.0.1', port: 42123 });
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    emit({ state: 'ended' });
  };
  const agent = new MatchAgent({ server: 'https://saturn.test', token: 'session', fetchImpl, runHost,
    measureNetwork: async () => ({ latencyMs: 30, jitterMs: 1, cores: 8, memoryMb: 16384 }) });
  const job = { job: 'server-guest', mode: 'squad' as const, nativeConfig: { schema: 1 }, multiplayer: { role: 'guest' as const,
    maxPlayers: 4, relay: { url: 'wss://saturn.test/v1/matchmaking/relay?token=one', role: 'guest' as const, peerId: 2 } } };
  const event = (value: unknown) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`));
  try {
    agent.start(); event({ type: 'match.start', ...job });
    await expect.poll(() => posts.length).toBe(1);
    expect(jobs).toEqual([{ ...job, loadout: undefined }]);
    expect(posts).toEqual([{ job: 'server-guest', state: 'ready', address: '127.0.0.1', port: 42123 }]);
    expect(agent.state).toBe('assigned');
    event({ type: 'hello', job: job.job });
    event({ type: 'match.cancel', job: job.job });
    await expect.poll(() => agent.state).toBe('idle');
    await expect.poll(() => posts.length).toBe(2);
    expect(posts.at(-1)).toEqual({ job: 'server-guest', state: 'ended' });
  } finally { agent.stop(); }
});

function controlledAgent(runHost: RunHost, log?: (line: string) => void, onFriends?: () => void) {
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const posts: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/events')) {
      init?.signal?.addEventListener('abort', () => stream.close(), { once: true });
      return new Response(body);
    }
    if (url.endsWith('/match')) posts.push(JSON.parse(String(init?.body)));
    return new Response('{}');
  }) as typeof fetch;
  const agent = new MatchAgent({ server: 'https://saturn.test', token: 'session', runHost, fetchImpl, log, onFriends,
    measureNetwork: async () => ({ latencyMs: 30, jitterMs: 1, cores: 8, memoryMb: 16384 }) });
  const event = (value: unknown) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`));
  return { agent, event, posts };
}

test('friends signals reach the launcher at once, even while a match command waits, and every (re)connection reloads the list', async () => {
  let friends = 0, release: () => void = () => {};
  const { agent, event } = controlledAgent(() => new Promise<void>(resolve => { release = resolve; }), undefined, () => { friends++; });
  try {
    agent.start();
    event({ type: 'hello', job: null });
    await expect.poll(() => friends).toBe(1);
    event({ type: 'match.start', job: 'slow', mode: 'solo' });
    event({ type: 'friends' });
    await expect.poll(() => friends).toBe(2);
    expect(agent.state).not.toBe('idle');
  } finally { release(); agent.stop(); }
});

test('server cancellation is logged before stopping the active runner, while stale cancellations leave it alone', async () => {
  const lines: string[] = [];
  let finish: () => void = () => {}, aborted = false;
  const { agent, event, posts } = controlledAgent(async (_job, signal, emit) => {
    emit({ state: 'ready' });
    await new Promise<void>(resolve => {
      finish = resolve;
      signal.addEventListener('abort', () => {
        expect(lines.at(-1)).toBe('Partie annulée par le serveur SaturnFN.');
        aborted = true; resolve();
      }, { once: true });
    });
    emit({ state: 'ended' });
  }, line => lines.push(line));
  try {
    agent.start();
    event({ type: 'match.start', job: 'active', mode: 'solo' });
    await expect.poll(() => agent.state).toBe('assigned');
    event({ type: 'match.cancel', job: 'obsolete' });
    await expect.poll(() => posts.at(-1)).toEqual({ job: 'obsolete', state: 'ended' });
    expect(aborted).toBe(false);
    expect(lines).toHaveLength(1);
    event({ type: 'match.cancel', job: 'active' });
    await expect.poll(() => agent.state).toBe('idle');
    expect(aborted).toBe(true);
    expect(lines).toHaveLength(2);
    await expect.poll(() => posts.at(-1)).toEqual({ job: 'active', state: 'ended' });
  } finally { finish(); agent.stop(); }
});

test('the agent accepts arena assignments and forwards listening before running without scoring rewards', async () => {
  let emitStep: (event: HostEvent) => void = () => {};
  let finish: () => void = () => {};
  const { agent, event, posts } = controlledAgent(async (job, signal, emit) => {
    expect(job.mode).toBe('arena');
    expect(job.nativeConfig).toEqual({ schema: 1, mode: 'arena' });
    emitStep = emit;
    emit({ state: 'ready' }); emit({ state: 'travelling' }); emit({ state: 'listening' });
    await new Promise<void>(resolve => { finish = resolve; signal.addEventListener('abort', () => resolve(), { once: true }); });
    emit({ state: 'ended' });
  });
  try {
    agent.start();
    event({ type: 'match.start', job: 'arena-assignment', mode: 'arena', nativeConfig: { schema: 1, mode: 'arena' } });
    await expect.poll(() => posts.length).toBe(3);
    expect(agent.state).toBe('listening');
    expect(posts.map(post => post.state)).toEqual(['ready', 'travelling', 'listening']);
    emitStep({ state: 'running' });
    await expect.poll(() => posts.length).toBe(4);
    expect(agent.state).toBe('running');
    event({ type: 'match.cancel', job: 'arena-assignment' });
    await expect.poll(() => agent.state).toBe('idle');
    expect(posts.at(-1)).toEqual({ job: 'arena-assignment', state: 'ended' });
  } finally { finish(); agent.stop(); }
});

test('replacement starts are serialized through native shutdown and duplicate active assignments do not restart it', async () => {
  const runners = new Map<string, { signal: AbortSignal; emit: (event: HostEvent) => void; finish(): void }>();
  const jobs: string[] = [];
  let active = 0, maxActive = 0;
  const { agent, event, posts } = controlledAgent((job, signal, emit) => {
    jobs.push(job.job); maxActive = Math.max(maxActive, ++active);
    emit({ state: 'ready' });
    return new Promise<void>(resolve => {
      let ended = false;
      runners.set(job.job, { signal, emit, finish() {
        if (ended) return;
        ended = true; active--; emit({ state: 'ended' }); resolve();
      } });
    });
  });
  const start = (job: string) => event({ type: 'match.start', job, mode: 'duo' });
  try {
    agent.start(); start('original');
    await expect.poll(() => jobs.length).toBe(1);
    start('original'); start('original');
    event({ type: 'hello', job: 'original' });
    await expect.poll(() => posts.length).toBe(1);
    expect(jobs).toEqual(['original']); expect(runners.get('original')!.signal.aborted).toBe(false);

    start('replacement'); start('latest');
    await expect.poll(() => runners.get('original')!.signal.aborted).toBe(true);
    expect(jobs).toEqual(['original']);
    runners.get('original')!.finish();
    await expect.poll(() => runners.get('replacement')?.signal.aborted).toBe(true);
    expect(jobs).toEqual(['original', 'replacement']);
    runners.get('replacement')!.finish();
    await expect.poll(() => jobs.length).toBe(3);
    expect(jobs).toEqual(['original', 'replacement', 'latest']); expect(maxActive).toBe(1);
    expect(agent.state).toBe('assigned');

    const posted = posts.length;
    runners.get('original')!.emit({ state: 'running' });
    runners.get('replacement')!.emit({ state: 'rewards', kills: 5, victory: true });
    runners.get('replacement')!.emit({ state: 'failed', error: 'obsolete failure' });
    await new Promise(resolve => setImmediate(resolve));
    expect(agent.state).toBe('assigned'); expect(posts).toHaveLength(posted);

    event({ type: 'match.cancel', job: 'original' });
    await expect.poll(() => posts.at(-1)?.job).toBe('original');
    expect(runners.get('latest')!.signal.aborted).toBe(false);
    event({ type: 'match.cancel', job: 'latest' });
    await expect.poll(() => runners.get('latest')!.signal.aborted).toBe(true);
    runners.get('latest')!.emit({ state: 'running' });
    runners.get('latest')!.emit({ state: 'rewards', kills: 6, victory: true });
    expect(agent.state).toBe('assigned');
    runners.get('latest')!.finish();
    await expect.poll(() => agent.state).toBe('idle');
    await expect.poll(() => posts.at(-1)).toEqual({ job: 'latest', state: 'ended' });
    expect(posts.some(post => post.state === 'rewards' || post.state === 'failed')).toBe(false);
  } finally { agent.stop(); for (const runner of runners.values()) runner.finish(); }
});

test('a queued cancel stops its replacement before another start, and runner rejection does not block later commands', async () => {
  const jobs: string[] = [], aborted: string[] = [];
  let release: () => void = () => {};
  const { agent, event, posts } = controlledAgent((job, signal, emit) => {
    jobs.push(job.job);
    if (job.job === 'broken') return Promise.reject(new Error('native startup failed'));
    emit({ state: 'running' });
    return new Promise<void>(resolve => {
      release = () => { emit({ state: 'ended' }); resolve(); };
      signal.addEventListener('abort', () => { aborted.push(job.job); release(); }, { once: true });
    });
  });
  try {
    agent.start();
    event({ type: 'match.start', job: 'broken', mode: 'solo' });
    await expect.poll(() => agent.state).toBe('idle');
    await expect.poll(() => posts.at(-1)).toEqual({ job: 'broken', state: 'ended' });
    expect(posts[0]).toMatchObject({ job: 'broken', state: 'failed', error: expect.stringContaining('native startup failed') });

    event({ type: 'match.start', job: 'cancelled', mode: 'solo' });
    event({ type: 'match.cancel', job: 'cancelled' });
    event({ type: 'match.start', job: 'survivor', mode: 'solo' });
    await expect.poll(() => jobs).toEqual(['broken', 'cancelled', 'survivor']);
    expect(aborted).toEqual(['cancelled']); expect(agent.state).toBe('running');
    release();
    await expect.poll(() => agent.state).toBe('idle');
  } finally { agent.stop(); release(); }
});

test('a cancelled match stops the host script; one that dies still ends the match on the server', async () => {
  const root = engine(), abort = new AbortController(), events: HostEvent[] = [];
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: root, prebuilt: false });
  await run({ job: 'b'.repeat(48), mode: 'duo', loadout: { skin: 'x' } }, abort.signal, event => {
    events.push(event);
    if (event.state === 'ready') abort.abort();
  });
  expect(events).toEqual([{ state: 'ready' }, { state: 'ended' }]);

  const crashed: HostEvent[] = [];
  await run({ job: 'c'.repeat(48), mode: 'squad', loadout: { skin: 'x' } }, new AbortController().signal, event => crashed.push(event));
  expect(crashed).toEqual([{ state: 'ready' }, { state: 'ended', error: 'Le moteur de parties s’est arrêté.' }]);
});

test('the engine runner relays validated cumulative rewards across fragments and preserves repeated reports', async () => {
  const events: HostEvent[] = [];
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: engine(), prebuilt: true });
  await run({ job: 'd'.repeat(48), mode: 'solo', loadout: { skin: 'x', rewards: true } }, new AbortController().signal, event => events.push(event));
  expect(events).toEqual([{ state: 'ready' }, { state: 'rewards', kills: 1, victory: false }, { state: 'rewards', kills: 0, victory: false },
    { state: 'rewards', kills: 1000, victory: true }, { state: 'rewards', kills: 1000, victory: true }, { state: 'ended' }]);
});

test('the engine runner relays the host anti-cheat’s detections in their checked shape only', async () => {
  const events: HostEvent[] = [];
  const run = engineHostRunner({ execPath: process.execPath, engineRoot: engine(), prebuilt: true });
  await run({ job: 'f'.repeat(48), mode: 'solo', loadout: { skin: 'x', anticheat: true } }, new AbortController().signal, event => events.push(event));
  expect(events).toEqual([{ state: 'ready' }, { state: 'anticheat', account: 'ab'.repeat(16), check: 'speed', verdict: 'cheat', detail: 'trop vite',
    evidence: { speedCmS: 2400 } }, { state: 'ended' }]);
  expect(anticheatEvent({ account: 'ab'.repeat(16), check: 'fly', verdict: 'suspect', detail: 'a\nb', evidence: [1] }))
    .toEqual({ state: 'anticheat', account: 'ab'.repeat(16), check: 'fly', verdict: 'suspect', detail: 'a b', evidence: {} });
  expect(anticheatEvent({ account: 'ab'.repeat(16), check: 'x', verdict: 'cheat' })).toBeNull();
});

test('reward reports retry unchanged and stay ordered without changing the running match or cancelling it', async () => {
  const encoder = new TextEncoder(), posts: Array<Record<string, unknown>> = [];
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  let report: ((event: HostEvent) => void) | undefined, hostSignal: AbortSignal | undefined, release: () => void = () => {};
  const runHost: RunHost = async (_job, signal, emit) => {
    report = emit; hostSignal = signal;
    emit({ state: 'running' });
    await new Promise<void>(resolve => { release = resolve; });
    emit({ state: 'ended' });
  };
  let retry = true;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/events')) {
      init?.signal?.addEventListener('abort', () => stream.close(), { once: true });
      return new Response(body);
    }
    const event = JSON.parse(String(init?.body)); posts.push(event);
    if (event.state === 'rewards' && retry) { retry = false; return new Response('', { status: 503 }); }
    return new Response('{}');
  }) as typeof fetch;
  const agent = new MatchAgent({ server: 'https://saturn.test', token: 'session', runHost, fetchImpl });
  try {
    agent.start();
    const start = `data: ${JSON.stringify({ type: 'match.start', job: 'e'.repeat(48), mode: 'solo', loadout: {} })}\n\n`;
    stream!.enqueue(encoder.encode(start.slice(0, 19))); stream!.enqueue(encoder.encode(start.slice(19)));
    await expect.poll(() => agent.state).toBe('running');
    report!({ state: 'rewards', kills: 1, victory: false });
    report!({ state: 'rewards', kills: 2, victory: true });
    expect(agent.state).toBe('running');
    expect(hostSignal?.aborted).toBe(false);
    await expect.poll(() => posts.length, { timeout: 3000 }).toBe(4);
    expect(posts).toEqual([{ job: 'e'.repeat(48), state: 'running' },
      { job: 'e'.repeat(48), state: 'rewards', kills: 1, victory: false },
      { job: 'e'.repeat(48), state: 'rewards', kills: 1, victory: false },
      { job: 'e'.repeat(48), state: 'rewards', kills: 2, victory: true }]);
    expect(agent.state).toBe('running');
    expect(hostSignal?.aborted).toBe(false);
    release();
    await expect.poll(() => agent.state).toBe('idle');
    await expect.poll(() => posts.at(-1)?.state).toBe('ended');
  } finally { agent.stop(); release(); }
});

test('only a well-formed LateGame table is sent to the server', () => {
  const players = [{ account: 'a'.repeat(32), kills: 1, place: 1 }];
  expect(lateGameEvent({ planHash: 'f'.repeat(64), final: true, inventory: 'ok', players })).toEqual({ state: 'lategame', planHash: 'f'.repeat(64), final: true, inventory: 'ok', players });
  expect(lateGameEvent({ planHash: 'x', final: true, inventory: 'ok', players })).toBeNull();
  expect(lateGameEvent({ planHash: 'f'.repeat(64), final: true, inventory: 'ok', players: [{ account: 'x', kills: 0, place: 0 }] })).toBeNull();
});

test('quest counts are relayed only as lower-case objective names with whole counts', () => {
  expect(questsEvent({ objectives: { quest_s12_daily_elim: 3, quest_s13_punchcard_search_chests: 12 } }))
    .toEqual({ state: 'quests', objectives: { quest_s12_daily_elim: 3, quest_s13_punchcard_search_chests: 12 } });
  expect(questsEvent({ objectives: { 'Quest Elim': 1 } })).toBeNull();
  expect(questsEvent({ objectives: { quest_elim: 1.5 } })).toBeNull();
  expect(questsEvent({ objectives: {} })).toBeNull();
  expect(questsEvent({ objectives: [1] })).toBeNull();
});
