import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { GameLauncher, readGameStatus, runEngineScript } from '../src/main/game';

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const script = `const fs = require('fs'), path = require('path');
fs.appendFileSync(path.join(__dirname, '../../count.txt'), 'run\\n');
console.log('RUN_AS_NODE=' + process.env.ELECTRON_RUN_AS_NODE);
console.log('PREBUILT=' + (process.env.FORT_PREBUILT || ''));
process.stderr.write('ARGS=' + process.argv.slice(2).join('|') + '\\n');
setTimeout(() => {
  const failing = process.argv.includes('/fail');
  process.stdout.write(failing ? 'Le build est cassé.\\n\\n' : 'Client démarré.\\n');
  process.exit(failing ? 3 : 0);
}, 80);`;
function fakeEngine() {
  const root = mkdtempSync(join(tmpdir(), 'saturn-game-')); dirs.push(root);
  mkdirSync(join(root, 'Tools/Lobby'), { recursive: true });
  writeFileSync(join(root, 'Tools/Lobby/launch.js'), script);
  writeFileSync(join(root, 'Tools/Lobby/prepare.js'), script);
  writeFileSync(join(root, 'Tools/Lobby/runtime.js'), script);
  const saved = join(root, 'Saved/Lobby');
  mkdirSync(join(saved, 'Runtime'), { recursive: true });
  return { root, saved, count: () => existsSync(join(root, 'count.txt')) ? readFileSync(join(root, 'count.txt'), 'utf8').trim().split('\n').length : 0 };
}

test('engine scripts stream their lines and run in Node mode', async () => {
  const engine = fakeEngine(), lines: string[] = [];
  const result = await runEngineScript({ execPath: process.execPath, engineRoot: engine.root, script: 'Tools/Lobby/launch.js',
    args: ['/build root'], prebuilt: false, onLine: line => lines.push(line) });
  expect(result).toEqual({ code: 0, lastLine: 'Client démarré.' });
  expect(lines).toContain('RUN_AS_NODE=1');
  expect(lines).toContain('PREBUILT=');
  expect(lines).toContain('ARGS=/build root');
});

test('FORT_PREBUILT is set only for a prebuilt engine', async () => {
  const engine = fakeEngine(), lines: string[] = [];
  await runEngineScript({ execPath: process.execPath, engineRoot: engine.root, script: 'Tools/Lobby/launch.js', args: [], prebuilt: true, onLine: line => lines.push(line) });
  expect(lines).toContain('PREBUILT=1');
});

test('launch reads the current performance choice each time and keeps server credentials', async () => {
  const engine = fakeEngine(), lines: string[] = [];
  writeFileSync(join(engine.root, 'Tools/Lobby/launch.js'), `console.log(JSON.stringify({ mode: process.env.SATURN_PERFORMANCE_MODE,
    server: process.env.SATURNFN_SERVICE_URL, code: process.env.SATURNFN_EXCHANGE_CODE }));`);
  vi.stubEnv('SATURN_PERFORMANCE_MODE', 'inherited-value');
  let enabled = true;
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved, prebuilt: false,
    isClientRunning: () => false, getPerformanceMode: () => enabled, onLine: line => lines.push(line) });
  const server = { url: 'https://saturnfn.example.com', code: 'one-time-code' };
  await launcher.launch('/b', '/b', server);
  enabled = false;
  await launcher.launch('/b', '/b', server);
  expect(lines.map(line => JSON.parse(line))).toEqual([
    { mode: '1', server: server.url, code: server.code },
    { mode: '0', server: server.url, code: server.code },
  ]);
});

test('launch defaults performance mode to off even if the parent process enabled it', async () => {
  const engine = fakeEngine(), lines: string[] = [];
  writeFileSync(join(engine.root, 'Tools/Lobby/launch.js'), 'console.log(process.env.SATURN_PERFORMANCE_MODE);');
  vi.stubEnv('SATURN_PERFORMANCE_MODE', '1');
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved, prebuilt: false,
    onLine: line => lines.push(line) });
  await launcher.launch('/b', '/b');
  expect(lines).toEqual(['0']);
});

test('launch passes the current pre-edit choice each time and ignores the parent process value', async () => {
  const engine = fakeEngine(), lines: string[] = [];
  writeFileSync(join(engine.root, 'Tools/Lobby/launch.js'), 'console.log(process.env.SATURN_DISABLE_PRE_EDIT);');
  vi.stubEnv('SATURN_DISABLE_PRE_EDIT', '1');
  let disabled = true;
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved, prebuilt: false,
    isClientRunning: () => false, getDisablePreEdit: () => disabled, onLine: line => lines.push(line) });
  await launcher.launch('/b', '/b');
  disabled = false;
  await launcher.launch('/b', '/b');
  const defaults = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved, prebuilt: false,
    isClientRunning: () => false, onLine: line => lines.push(line) });
  await defaults.launch('/b', '/b');
  expect(lines).toEqual(['1', '0', '0']);
});

test('a failing launch rejects with its last line', async () => {
  const engine = fakeEngine();
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved, prebuilt: false, isClientRunning: () => false });
  await expect(launcher.launch('/fail', '/fail')).rejects.toThrow('Le build est cassé.');
  await expect(launcher.prepare('/fail')).rejects.toThrow('Le build est cassé.');
});

test('two launches at once start the engine only once', async () => {
  const engine = fakeEngine();
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved, prebuilt: false, isClientRunning: () => false });
  await Promise.all([launcher.launch('/b', '/b'), launcher.launch('/b', '/b')]);
  expect(engine.count()).toBe(1);
  await launcher.launch('/b', '/b');
  expect(engine.count()).toBe(2);
});

test('changing the build folder clears the runtime, unless Fortnite is open', async () => {
  const open = fakeEngine();
  const busy = new GameLauncher({ execPath: process.execPath, engineRoot: open.root, saved: open.saved, prebuilt: false, isClientRunning: () => true });
  await expect(busy.launch('/new', '/old')).rejects.toThrow('Quitte Fortnite avant de changer de dossier de build.');
  expect(existsSync(join(open.saved, 'Runtime'))).toBe(true);
  const closed = fakeEngine();
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: closed.root, saved: closed.saved, prebuilt: false, isClientRunning: () => false });
  await launcher.launch('/new', '/old');
  expect(existsSync(join(closed.saved, 'Runtime'))).toBe(false);
});

test('game status reads the backend health and the client pid', async () => {
  const engine = fakeEngine();
  writeFileSync(join(engine.saved, 'client-pid.json'), JSON.stringify({ pid: process.pid, executable: process.execPath }));
  expect(await readGameStatus(engine.saved, async () => ({ service: 'FortExternalServer-lobby', match: { state: 'running' } }),
    pid => pid === process.pid ? process.execPath : null))
    .toEqual({ backend: 'running', client: 'running', match: 'running' });
  const empty = mkdtempSync(join(tmpdir(), 'saturn-status-')); dirs.push(empty);
  expect(await readGameStatus(empty, async () => null)).toEqual({ backend: 'stopped', client: 'stopped', match: 'idle' });
});

test('two preparations at once run the engine only once', async () => {
  const engine = fakeEngine();
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved, prebuilt: false, isClientRunning: () => false });
  await Promise.all([launcher.prepare('/b'), launcher.prepare('/b')]);
  expect(engine.count()).toBe(1);
});

test('a player engine prepares its runtime without the private build extractor or AES keys', async () => {
  const engine = fakeEngine(), lines: string[] = [];
  rmSync(join(engine.root, 'Tools/Lobby/prepare.js'));
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved,
    prebuilt: true, onLine: line => lines.push(line) });
  await launcher.prepare('/b');
  expect(engine.count()).toBe(1);
  expect(lines).toContain('PREBUILT=1');
});

test('a pid reused by another program is not Fortnite', async () => {
  const engine = fakeEngine();
  writeFileSync(join(engine.saved, 'client-pid.json'), JSON.stringify({ pid: process.pid, executable: '/x/FortniteClient-Mac-Shipping' }));
  expect((await readGameStatus(engine.saved, async () => null, () => '/usr/local/bin/node')).client).toBe('stopped');
  expect((await readGameStatus(engine.saved, async () => null, () => '/x/FortniteClient-Mac-Shipping')).client).toBe('running');
});

test('build style is applied after clearing an old runtime and before the launch script runs', async () => {
  const engine = fakeEngine();
  writeFileSync(join(engine.saved, 'Runtime', 'old-build'), 'old');
  const marker = join(engine.saved, 'Runtime', 'style-ready');
  writeFileSync(join(engine.root, 'Tools/Lobby/launch.js'), `if (!require('fs').existsSync(${JSON.stringify(marker)})) process.exit(2);`);
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved,
    prebuilt: true, isClientRunning: () => false, syncRuntimePaks: () => {
      expect(existsSync(join(engine.saved, 'Runtime', 'old-build'))).toBe(false);
      mkdirSync(join(engine.saved, 'Runtime'), { recursive: true });
      writeFileSync(marker, 'ready');
    } });
  await launcher.launch('/new', '/old');
  expect(readFileSync(marker, 'utf8')).toBe('ready');
});

test('style failures stop preparation and launch before starting an engine script', async () => {
  const engine = fakeEngine();
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved,
    prebuilt: true, isClientRunning: () => false, syncRuntimePaks: () => { throw new Error('Pack absent.'); } });
  await expect(launcher.prepare('/b')).rejects.toThrow('Pack absent.');
  await expect(launcher.launch('/b', '/b')).rejects.toThrow('Pack absent.');
  expect(engine.count()).toBe(0);
});

test('an open client keeps its mounted build style during launch reuse and blocks preparation', async () => {
  const engine = fakeEngine();
  const launcher = new GameLauncher({ execPath: process.execPath, engineRoot: engine.root, saved: engine.saved,
    prebuilt: true, isClientRunning: () => true, syncRuntimePaks: () => { throw new Error('Must not touch open game files'); } });
  await launcher.launch('/b', '/b');
  await expect(launcher.prepare('/b')).rejects.toThrow('Quitte Fortnite pour modifier le style des constructions.');
  expect(engine.count()).toBe(1);
});
