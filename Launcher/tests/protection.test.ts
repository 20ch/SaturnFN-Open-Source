import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, test } from 'vitest';
import { ENGINE_FILES, stageEngineFiles, verifyEnginePayload } from '../scripts/engine-files.mjs';
import { OWNERSHIP_NOTICE, PROTECTED_HEADER, protectDirectory, protectSource, verifyProtectedJavaScript } from '../scripts/protect-code.mjs';
import { verifyRelease } from '../scripts/verify-release.mjs';

const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'saturn-protection-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const put = (root: string, file: string, contents: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), contents); };

test('obfuscation keeps CommonJS exports, paths and behaviour while removing source names and private strings', () => {
  const source = `// PRIVATE_COMMENT
    const path = require('node:path');
    function calculatePrivateValue(value) { return value * 7; }
    const details = { internalFieldName: 'PRIVATE_CODE_MARKER' };
    module.exports = { calculate: calculatePrivateValue, location: path.join(__dirname, 'Season13'), details };`;
  const code = protectSource(source, 'node', 'fixture.js');
  expect(code.startsWith(PROTECTED_HEADER)).toBe(true);
  for (const text of ['PRIVATE_COMMENT', 'calculatePrivateValue', 'internalFieldName', 'PRIVATE_CODE_MARKER']) expect(code).not.toContain(text);
  const module = { exports: {} as any };
  runInNewContext(code, { module, exports: module.exports, require: createRequire(import.meta.url), __dirname: '/engine/Tools/Lobby' });
  expect(module.exports.calculate(6)).toBe(42);
  expect(module.exports.location).toBe('/engine/Tools/Lobby/Season13');
  expect(module.exports.details.internalFieldName).toBe('PRIVATE_CODE_MARKER');
});

test('browser and sandboxed preload protection works without dynamic code evaluation', () => {
  const module = { exports: {} as any };
  const greeting = 'Bienvenue à SaturnFN 🌙';
  const code = protectSource(`module.exports = { greeting: ${JSON.stringify(greeting)} };`, 'browser');
  expect(code).not.toContain(greeting);
  expect(code).not.toContain(Buffer.from(greeting).toString('base64'));
  runInNewContext(code, { module }, { contextCodeGeneration: { strings: false, wasm: false } });
  expect(module.exports.greeting).toBe(greeting);
});

test('licence notices are kept without retaining adjacent implementation comments or code', () => {
  const code = protectSource('/* private implementation */ function privateName() { return 17; }\n/*! Copyright Example */\n/* @preserve licence */\nmodule.exports = privateName();');
  expect(code).toContain('/*! Copyright Example */');
  expect(code).toContain('/* @preserve licence */');
  expect(code).not.toContain('private implementation');
  expect(code).not.toContain('privateName');
});

test('release verification rejects source maps, unprotected JavaScript and old protection', () => {
  const root = temp();
  const old = '/* SaturnFN protected JavaScript v1 */\nmodule.exports = 1;';
  put(root, 'entry.js', old);
  expect(() => verifyProtectedJavaScript(root)).toThrow('Unprotected JavaScript');
  expect(() => protectDirectory(root)).toThrow('rebuild from source');
  put(root, 'entry.js', 'module.exports = 1;');
  expect(() => verifyProtectedJavaScript(root)).toThrow('Unprotected JavaScript');
  protectDirectory(root);
  expect(verifyProtectedJavaScript(root)).toBe(1);
  put(root, 'entry.js.map', '{}');
  expect(() => verifyProtectedJavaScript(root)).toThrow('Source map');
  expect(() => protectSource('module.exports = 1;\n//# sourceMappingURL=entry.js.map')).toThrow('Source map');
});

test('the engine package includes only runtime files and never changes the working sources', () => {
  const repo = temp(), staging = join(temp(), 'engine');
  for (const file of ENGINE_FILES) put(repo, file, file.endsWith('.js') ? 'module.exports = { value: 7 };' : 'fixture');
  put(repo, 'Tools/Lobby/client-prepare.js', 'module.exports = { clientOnly: true };');
  put(repo, 'Tools/Lobby/prepare.js', 'throw new Error("PRIVATE_PAK_EXTRACTOR");');
  // The lobby runs on the SaturnFN server: its code and content stay in the repo, out of the engine.
  for (const file of ['Tools/Lobby/server.js', 'Tools/Lobby/profiles.js', 'Tools/Lobby/season.js', 'Tools/Lobby/xmpp.js', 'Tools/Lobby/Season13/contentpages.json',
    'Tools/Lobby/CloudStorage/DefaultEngine.ini', 'Server/Multiplayer/game.js']) put(repo, file, 'module.exports = { lobby: true };');
  put(repo, 'Tools/Lobby/LocalServiceRedirect.mm', '// private native source');
  put(repo, 'Tools/Lobby/run.command', '# development');
  put(repo, 'Tools/Lobby/private.js.map', '{ "sourcesContent": ["private"] }');
  // Players get the host without LateGame Arena or dedicated hosting (Makefile.mac player), under the usual name; the full host
  // and LateGame's plan code stay with the Linux match servers.
  put(repo, 'Binaries/Mac/FortExternalServer', 'FULL_SERVER_HOST');
  put(repo, 'Binaries/MacPlayer/FortExternalServer', 'player host');
  put(repo, 'Tools/Match/lategame-config.js', 'module.exports = { lateGame: true };');
  stageEngineFiles(repo, staging);
  protectDirectory(staging);
  expect(verifyEnginePayload(staging)).toBe(8);
  expect(readFileSync(join(staging, 'Binaries/Mac/FortExternalServer'), 'utf8')).toBe('player host');
  expect(existsSync(join(staging, 'Binaries/MacPlayer'))).toBe(false);
  expect(existsSync(join(staging, 'Tools/Match/lategame-config.js'))).toBe(false);
  expect(readFileSync(join(repo, 'Tools/Lobby/prepare.js'), 'utf8')).toContain('PRIVATE_PAK_EXTRACTOR');
  expect(createRequire(join(staging, 'package.json'))('./Tools/Lobby/prepare.js')).toEqual({ clientOnly: true });
  expect(readFileSync(join(repo, 'Tools/Lobby/launch.js'), 'utf8')).toBe('module.exports = { value: 7 };');
  for (const file of ['Tools/Lobby/server.js', 'Tools/Lobby/Season13/contentpages.json', 'Tools/Lobby/CloudStorage/DefaultEngine.ini'])
    expect(existsSync(join(staging, file))).toBe(false);
  put(staging, 'Tools/Lobby/LocalServiceRedirect.mm', '// source');
  expect(() => verifyEnginePayload(staging)).toThrow('Unexpected engine payload');
});

test('lobby code or content cannot come back into a release, nor a linked engine file', () => {
  const repo = temp(), staging = join(temp(), 'engine');
  for (const file of ENGINE_FILES) put(repo, file, file.endsWith('.js') ? 'module.exports = 1;' : 'fixture');
  put(repo, 'Tools/Lobby/client-prepare.js', 'module.exports = 1;');
  put(repo, 'Binaries/MacPlayer/FortExternalServer', 'fixture');
  stageEngineFiles(repo, staging);
  protectDirectory(staging);
  for (const file of ['Tools/Lobby/server.js', 'Tools/Lobby/Season13/catalog.json', 'Tools/Lobby/CloudStorage/DefaultEngine.ini',
    'Tools/Lobby/pak.js', 'Tools/Lobby/cosmetic-variants.js', 'Tools/Match/arguments.js', 'Tools/Match/lategame-config.js', 'Saved/Lobby/keys.json',
    'Server/Multiplayer/match-config.js']) {
    put(staging, file, file.endsWith('.js') ? protectSource('module.exports = 1;') : '{}');
    expect(() => verifyEnginePayload(staging)).toThrow('Unexpected engine payload');
    rmSync(join(staging, file));
  }
  rmSync(join(repo, 'Tools/Match/host.js'));
  symlinkSync(join(repo, 'Tools/Lobby/launch.js'), join(repo, 'Tools/Match/host.js'));
  expect(() => stageEngineFiles(repo, join(temp(), 'engine'))).toThrow('Missing or linked engine file');
});

test('real protected engine scripts keep their exports: Fortnite’s launch for the server and the match host', async () => {
  const root = temp();
  const repo = resolve(import.meta.dirname, '../..');
  stageEngineFiles(repo, root);
  protectDirectory(root);
  verifyEnginePayload(root);
  const load = createRequire(join(root, 'package.json'));
  const launch = load('./Tools/Lobby/launch.js');
  expect(launch.resolveRedirect({ prebuilt: true, root })).toBe(join(root, 'Binaries/Mac/LocalServiceRedirect.dylib'));
  const server = launch.serverLaunch({ SATURNFN_SERVICE_URL: 'https://saturnfn.example.org', SATURNFN_EXCHANGE_CODE: 'a'.repeat(32) });
  expect(server).toEqual({ url: 'https://saturnfn.example.org', code: 'a'.repeat(32) });
  expect(launch.authArguments(server)).toEqual(['-AUTH_LOGIN=unused', `-AUTH_PASSWORD=${'a'.repeat(32)}`, '-AUTH_TYPE=exchangecode']);
  expect(() => launch.serverLaunch({ SATURNFN_SERVICE_URL: 'http://saturnfn.example.org', SATURNFN_EXCHANGE_CODE: 'a'.repeat(32) })).toThrow('invalide');
  const host = load('./Tools/Match/host.js');
  const events: unknown[] = [];
  expect(await host.runHost({ mode: 'solo', loadout: {} }, { emit: (event: unknown) => events.push(event), folder: temp(), root,
    client: () => { throw new Error('Fortnite est fermé ou inaccessible.'); } })).toBe(1);
  expect(events).toEqual([{ state: 'failed', error: 'Fortnite est fermé ou inaccessible.' }, { state: 'ended' }]);
  expect(typeof load('./Tools/Match/native-config.js').nativeArguments).toBe('function');
  expect(typeof load('./Tools/Lobby/prepare.js').prepare).toBe('function');
  const performance = load('./Tools/Lobby/performance.js');
  expect(performance.performanceHostArguments({ performanceMode: false })).toEqual([]);
  // Graphics are a client startup preset since 6458515; the host only passes the match GC interval.
  expect(performance.performanceHostArguments({ performanceMode: true })).toEqual(['--client-cvar', 'gc.TimeBetweenPurgingPendingKillObjects=180']);
  for (const file of ['Tools/Lobby/server.js', 'Tools/Lobby/profiles.js', 'Tools/Lobby/season.js', 'Tools/Lobby/backend.js', 'Tools/Lobby/Season13',
    'Tools/Lobby/pak.js', 'Tools/Lobby/cosmetic-variants.js', 'Tools/Match/arguments.js', 'Saved/Lobby/keys.json'])
    expect(existsSync(join(root, file))).toBe(false);
}, 30000);

test('the DMG build gate rejects an engine zip containing clear source or development files', () => {
  const launcher = temp(), engine = temp();
  put(launcher, 'saturnfn.config.json', '{"serverUrl":"https://saturnfn.example.com"}');
  for (const part of ['main', 'preload', 'renderer']) put(launcher, `out/${part}/index.js`, protectSource('module.exports = 1;'));
  for (const file of ENGINE_FILES) put(engine, file, file.endsWith('.js') ? protectSource('module.exports = 1;') : 'fixture');
  put(engine, 'engine.json', '{"version":"test"}');
  mkdirSync(join(launcher, 'resources'));
  const zip = join(launcher, 'resources/engine.zip');
  const pack = () => { rmSync(zip, { force: true }); execFileSync('/usr/bin/zip', ['-qr', zip, '.'], { cwd: engine }); };
  pack();
  expect(() => verifyRelease(launcher)).not.toThrow();
  put(engine, 'Tools/Match/host.js', 'module.exports = { privateSource: true };');
  pack();
  expect(() => verifyRelease(launcher)).toThrow('Unprotected packaged engine script');
  put(engine, 'Tools/Match/host.js', protectSource('module.exports = 1;'));
  put(engine, 'Tools/Lobby/server.js', protectSource('module.exports = 1;'));
  pack();
  expect(() => verifyRelease(launcher)).toThrow('Unexpected packaged engine file');
});

test('a player DMG cannot be built without its SaturnFN server', () => {
  const launcher = temp();
  put(launcher, 'saturnfn.config.json', '{"serverUrl":""}');
  expect(() => verifyRelease(launcher)).toThrow('configured HTTPS SaturnFN server');
});

test('every protected file carries the SaturnFN ownership notice, once, and verification requires it', () => {
  const code = protectSource(OWNERSHIP_NOTICE + '\nmodule.exports = 1;');
  expect(code.startsWith(PROTECTED_HEADER + '\n' + OWNERSHIP_NOTICE)).toBe(true);
  expect(code.split('independent student project').length - 1).toBe(1);
  const dir = mkdtempSync(join(tmpdir(), 'notice-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'a.js'), code.replace(OWNERSHIP_NOTICE, ''));
  expect(() => verifyProtectedJavaScript(dir)).toThrow(/Unprotected/);
  writeFileSync(join(dir, 'a.js'), code);
  expect(verifyProtectedJavaScript(dir)).toBe(1);
});
