import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { makeZip } from './helpers/zip';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { BUILD_VERSION } from '@shared/constants';
import type { BuildCheck, SaturnEvent } from '@shared/types';
import { createController, type ControllerDeps } from '../src/main/controller';
import { readEngineVersion } from '../src/main/engine';
import { resolvePaths } from '../src/main/paths';
import { saveSettings } from '../src/main/settings';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const manifest = {
  schema: 1,
  build: { version: BUILD_VERSION, url: 'https://cdn.example.com/build.zip', size: 51971424291, sha256: 'a'.repeat(64) },
  engine: { version: '2026.10.16-a', url: 'https://cdn.example.com/engine.zip', sha256: 'b'.repeat(64) },
};

function setup(options: { free?: number; manifestUrl?: string; client?: 'running' | 'stopped'; check?: (root: string) => BuildCheck; installed?: boolean; slowDownload?: boolean; locale?: string; deps?: Partial<ControllerDeps> } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'saturn-controller-')); dirs.push(base);
  const paths = resolvePaths({ userData: join(base, 'userData'), appPath: join(base, 'repo/Launcher'), resourcesPath: join(base, 'res'), engineMode: options.installed ? undefined : 'repo', home: base });
  mkdirSync(paths.saved, { recursive: true });
  const installDir = join(base, 'install'), calls: string[] = [], events: SaturnEvent[] = [];
  let zipPath = '';
  const deps: ControllerDeps = {
    paths, manifestUrl: options.manifestUrl ?? 'https://cdn.example.com/manifest.json', execPath: process.execPath, locale: options.locale,
    emit: event => events.push(event),
    fetchImpl: (async () => new Response(JSON.stringify(manifest))) as unknown as typeof fetch,
    system: {
      detect: async () => ({ arch: 'arm64', rosettaNeeded: true, rosettaInstalled: true, macosVersion: '26.1' }),
      installRosetta: async () => ({ ok: true }),
      freeSpace: async () => options.free ?? 500e9,
    },
    download: async ({ dest, url, onProgress }) => {
      // As downloadFile: a cached copy already in place is reused.
      if (url === manifest.engine.url && existsSync(dest)) return;
      calls.push('download'); zipPath = dest;
      if (options.slowDownload) await new Promise(resolve => setTimeout(resolve, 150));
      mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, url === manifest.engine.url ? makeZip([
        { name: 'engine.json', data: Buffer.from(JSON.stringify({ version: manifest.engine.version })) },
        { name: 'Tools/Lobby/server.js', data: Buffer.from('engine') },
      ]) : 'zip');
      onProgress?.({ done: 1, total: 1, bytesPerSecond: 1, etaSeconds: 0 });
    },
    extract: async ({ destDir, layout, onProgress }) => {
      calls.push(`extract:${layout}:${destDir === installDir}`);
      mkdirSync(join(destDir, BUILD_VERSION), { recursive: true });
      onProgress?.({ done: 1, total: 1 });
      return { root: join(destDir, BUILD_VERSION) };
    },
    validate: async dir => { calls.push('validate'); return options.check ? options.check(dir) : { ok: true, root: dir }; },
    launcher: { launch: async () => { calls.push('launch'); }, prepare: async () => { calls.push('prepare'); } },
    readStatus: async () => ({ backend: 'stopped', client: options.client ?? 'stopped', match: 'idle' }),
    ...options.deps,
  };
  const controller = createController(deps);
  const settings = () => JSON.parse(readFileSync(paths.settingsFile, 'utf8'));
  return { controller, calls, events, installDir, paths, settings, deps, zip: () => zipPath };
}

test('registration requires both explicit agreements before sending the unchanged HTTP payload', async () => {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response('{}', { status: 403 }));
  const { controller } = setup({ deps: { serverUrl: 'https://example.test', fetchImpl } });
  const args = ['Nova', 'password123', 'invite'] as const;
  // IPC callers can omit or mistype arguments despite the preload signature.
  // @ts-expect-error Registration requires a fourth argument.
  expect(await controller.register(...args)).toMatchObject({ ok: false });
  const accepted = { privacy: true, terms: true };
  for (const value of [
    null, false, true, {}, { privacy: true }, { terms: true },
    { privacy: false, terms: true }, { privacy: true, terms: false },
    { privacy: 'true', terms: true }, { privacy: true, terms: 1 },
    Object.assign([], accepted), Object.create(accepted),
  ]) {
    expect(await controller.register(...args, value)).toMatchObject({ ok: false });
  }
  expect(fetchImpl).not.toHaveBeenCalled();
  await controller.register(...args, accepted);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  const [url, init] = fetchImpl.mock.calls[0];
  expect(url).toBe('https://example.test/v1/auth/register');
  expect(JSON.parse(String(init?.body))).toEqual({ username: args[0], password: args[1], invite: args[2] });
});

test('language changes emit immediately, persist across restarts and can follow macOS again', async () => {
  const { controller, paths, events } = setup({ locale: 'fr-CH' });
  expect((await controller.getState()).language).toBe('fr');
  await controller.updateSettings({ language: 'en' });
  expect(controller.language()).toBe('en');
  expect(events.at(-1)).toMatchObject({ type: 'state', state: { language: 'en', settings: { language: 'en' } } });
  const restarted = createController({ paths, locale: 'fr-CH', execPath: process.execPath, manifestUrl: '', emit: () => {} });
  expect(restarted.language()).toBe('en');
  await controller.updateSettings({ language: null });
  expect(controller.language()).toBe('fr');
  expect((await setup({ locale: 'de-CH' }).controller.getState()).language).toBe('en');
});

test('news follow the current launcher language', async () => {
  const { controller, paths } = setup({ locale: 'fr-CH' });
  mkdirSync(join(paths.engineRoot, 'Tools/Lobby'), { recursive: true });
  writeFileSync(join(paths.engineRoot, 'Tools/Lobby/season.js'), `exports.contentPages = language => ({ battleroyalenewsv2: { news: { motds: [
    { id: 'season', title: language, body: '', image: '' } ] } } });`);
  expect((await controller.news())[0].title).toBe('fr');
  await controller.updateSettings({ language: 'en' });
  expect((await controller.news())[0].title).toBe('en');
  await controller.updateSettings({ language: null });
  expect((await controller.news())[0].title).toBe('fr');
});

test('installed launchers retire old two-Mac settings without deleting player data', async () => {
  const { controller, paths } = setup({ installed: true });
  writeFileSync(join(paths.saved, 'multiplayer-test.json'), '{"role":"guest","host":"192.168.1.20"}');
  writeFileSync(join(paths.saved, 'account.json'), '{"displayName":"Nova"}');
  await controller.init();
  expect(existsSync(join(paths.saved, 'multiplayer-test.json'))).toBe(false);
  expect(JSON.parse(readFileSync(join(paths.saved, 'account.json'), 'utf8')).displayName).toBe('Nova');
});

test('developer checkouts keep their independent two-Mac experiments', async () => {
  const { controller, paths } = setup();
  writeFileSync(join(paths.saved, 'multiplayer-test.json'), '{"role":"host"}');
  await controller.init();
  expect(existsSync(join(paths.saved, 'multiplayer-test.json'))).toBe(true);
});

test('a download goes through download, extraction and validation, then removes the zip', async () => {
  const { controller, calls, events, installDir, settings, zip } = setup();
  await controller.init();
  await controller.startDownload(installDir);
  expect(calls).toEqual(['download', 'extract:build:true', 'validate']);
  expect(existsSync(zip())).toBe(false);
  expect(settings()).toMatchObject({ buildRoot: join(installDir, BUILD_VERSION), setupStep: 'prepare', installDir });
  const tasks = events.flatMap(event => event.type === 'progress' ? [event.progress.task] : []);
  expect(tasks.indexOf('download')).toBeLessThan(tasks.indexOf('extract'));
});

test('a build that fails validation keeps the zip and reports why', async () => {
  const { controller, installDir, zip } = setup({ check: () => ({ ok: false, reason: 'Il manque 3 paks sur 44 dans FortniteGame/Content/Paks.' }) });
  await controller.init();
  await expect(controller.startDownload(installDir)).rejects.toThrow('Il manque 3 paks sur 44');
  expect(existsSync(zip())).toBe(true);
});

test('not enough space stops before downloading', async () => {
  const { controller, calls, installDir } = setup({ free: 10e9 });
  await controller.init();
  await expect(controller.startDownload(installDir)).rejects.toThrow('Il faut 161 Go libres sur ce disque, il reste 10 Go.');
  expect(calls).toEqual([]);
});

test('an unconfigured manifest refuses to download', async () => {
  const { controller, installDir } = setup({ manifestUrl: '' });
  await controller.init();
  expect((await controller.getState()).manifest.status).toBe('unconfigured');
  await expect(controller.startDownload(installDir)).rejects.toThrow('Le lien du build n’est pas encore configuré.');
});

test('without a build in the manifest, the game comes from FortForge with no published hash', async () => {
  const seen: Array<{ url: string; sha256?: string; size?: number }> = [];
  const forge = 'https://dl.fortforge.co.uk/download/mac/build';
  const { calls, installDir, settings, deps } = setup({ deps: {
    fetchImpl: (async () => new Response(JSON.stringify({ ...manifest, build: undefined }))) as unknown as typeof fetch,
    fortForge: { build: async () => ({ size: 51969104282, releaseDate: '2020-08-05', downloads: 249, available: true }), downloadUrl: async () => forge },
  } });
  const download = deps.download!;
  // The setup's controller keeps the plain download: this one records what it is asked for.
  const controller = createController({ ...deps, download: async options => { seen.push({ url: options.url, sha256: options.sha256, size: options.size }); return download(options); } });
  await controller.init();
  expect((await controller.getState()).fortForge).toEqual({ status: 'ok', build: { size: 51969104282, releaseDate: '2020-08-05', downloads: 249, available: true } });
  await controller.startDownload(installDir);
  expect(seen.filter(entry => entry.url === forge)).toEqual([{ url: forge, sha256: undefined, size: undefined }]);
  expect(calls.slice(-3)).toEqual(['download', 'extract:build:true', 'validate']);
  expect(settings()).toMatchObject({ buildRoot: join(installDir, BUILD_VERSION) });
});

test('a FortForge link marked offline stops before downloading', async () => {
  const { controller, calls, installDir } = setup({ deps: {
    fetchImpl: (async () => new Response(JSON.stringify({ ...manifest, build: undefined }))) as unknown as typeof fetch,
    fortForge: { build: async () => ({ size: null, releaseDate: null, downloads: null, available: false }), downloadUrl: async () => 'https://dl.fortforge.co.uk/x' },
  } });
  await controller.init();
  await expect(controller.startDownload(installDir)).rejects.toThrow('momentanément indisponible');
  expect(calls.filter(call => call === 'download')).toEqual([]);
});

test('an already extracted build skips the download', async () => {
  const { controller, calls, installDir, settings } = setup();
  mkdirSync(join(installDir, BUILD_VERSION), { recursive: true });
  await controller.init();
  await controller.startDownload(installDir);
  expect(calls).toEqual(['validate']);
  expect(settings().buildRoot).toBe(join(installDir, BUILD_VERSION));
});

test('renaming and engine updates wait for Fortnite to close', async () => {
  const { controller } = setup({ client: 'running' });
  await controller.init();
  expect(await controller.setDisplayName('Nova')).toEqual({ ok: false, reason: 'Quitte Fortnite pour changer de pseudo.' });
  await expect(controller.updateEngine()).rejects.toThrow('Quitte Fortnite pour mettre à jour le moteur.');
});

test('bubble wrap builds persist across restarts and cannot change while Fortnite is open', async () => {
  const { controller, settings, deps, events } = setup();
  await controller.updateSettings({ bubbleWrapBuilds: true });
  expect(settings().bubbleWrapBuilds).toBe(true);
  expect(events.at(-1)).toMatchObject({ type: 'state', state: { settings: { bubbleWrapBuilds: true } } });
  const restarted = createController(deps);
  expect((await restarted.getState()).settings.bubbleWrapBuilds).toBe(true);
  const open = createController({ ...deps, readStatus: async () => ({ backend: 'running', client: 'running', match: 'idle' }) });
  await expect(open.updateSettings({ bubbleWrapBuilds: false })).rejects.toThrow('Quitte Fortnite pour modifier le style des constructions.');
  expect(settings().bubbleWrapBuilds).toBe(true);
  await controller.updateSettings({ bubbleWrapBuilds: false });
  expect(settings().bubbleWrapBuilds).toBe(false);
});

test('performance mode persists across restarts and rejects invalid updates without changing it', async () => {
  const { controller, settings, deps, events } = setup();
  await controller.updateSettings({ performanceMode: true });
  expect(settings().performanceMode).toBe(true);
  expect(events.at(-1)).toMatchObject({ type: 'state', state: { settings: { performanceMode: true } } });
  expect((await createController(deps).getState()).settings.performanceMode).toBe(true);
  for (const invalid of ['true', 1, null, undefined]) {
    await expect(controller.updateSettings({ performanceMode: invalid as unknown as boolean })).rejects.toThrow('Mode Potato invalide.');
    expect(settings().performanceMode).toBe(true);
  }
  await controller.updateSettings({ performanceMode: false });
  expect(settings().performanceMode).toBe(false);
});

test.each([
  { client: 'running' as const, match: 'idle' },
  { client: 'stopped' as const, match: 'running' },
])('performance mode cannot change with a running client or match: %j', async status => {
  const { controller, settings } = setup({ deps: { readStatus: async () => ({ backend: 'running', ...status }) } });
  await controller.updateSettings({ language: 'fr' });
  await expect(controller.updateSettings({ performanceMode: true, language: 'en' })).rejects.toThrow('Quitte Fortnite pour modifier le mode Potato.');
  expect(settings()).toMatchObject({ performanceMode: false, language: 'fr' });
});

test('disabling pre-edit persists across restarts and rejects invalid updates without changing it', async () => {
  const { controller, settings, deps, events } = setup();
  expect((await controller.getState()).settings.disablePreEdit).toBe(false);
  await controller.updateSettings({ disablePreEdit: true });
  expect(settings().disablePreEdit).toBe(true);
  expect(events.at(-1)).toMatchObject({ type: 'state', state: { settings: { disablePreEdit: true } } });
  expect((await createController(deps).getState()).settings.disablePreEdit).toBe(true);
  for (const invalid of ['true', 1, null, undefined]) {
    await expect(controller.updateSettings({ disablePreEdit: invalid as unknown as boolean })).rejects.toThrow('Réglage de pré-édition invalide.');
    expect(settings().disablePreEdit).toBe(true);
  }
  await controller.updateSettings({ disablePreEdit: false });
  expect(settings().disablePreEdit).toBe(false);
});

test.each([
  { client: 'running' as const, match: 'idle' },
  { client: 'stopped' as const, match: 'running' },
])('pre-edit cannot change with a running client or match: %j', async status => {
  const { controller, settings } = setup({ deps: { readStatus: async () => ({ backend: 'running', ...status }) } });
  await controller.updateSettings({ language: 'fr' });
  await expect(controller.updateSettings({ disablePreEdit: true, language: 'en' })).rejects.toThrow('Quitte Fortnite pour modifier la pré-édition.');
  expect(settings()).toMatchObject({ disablePreEdit: false, language: 'fr' });
});

test('performance mode is blocked from the start of a pending launch', async () => {
  let started!: () => void, finish!: () => void;
  const launching = new Promise<void>(resolve => { started = resolve; });
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const { controller, settings } = setup({ deps: { launcher: {
    prepare: async () => {}, launch: async () => { started(); await finished; },
  } } });
  await controller.updateSettings({ buildRoot: '/build', performanceMode: false });
  const launch = controller.launch();
  await expect(controller.updateSettings({ performanceMode: true })).rejects.toThrow('Quitte Fortnite pour modifier le mode Potato.');
  await launching;
  await expect(controller.updateSettings({ performanceMode: true })).rejects.toThrow('Quitte Fortnite pour modifier le mode Potato.');
  expect(settings().performanceMode).toBe(false);
  finish();
  await launch;
});

test('the native launch reads performance mode from the latest saved settings on each launch', async () => {
  const { controller, paths, events } = setup({ deps: { launcher: undefined } });
  mkdirSync(join(paths.engineRoot, 'Tools/Lobby'), { recursive: true });
  writeFileSync(join(paths.engineRoot, 'Tools/Lobby/launch.js'), 'console.log("PERFORMANCE=" + process.env.SATURN_PERFORMANCE_MODE);');
  await controller.updateSettings({ buildRoot: '/build' });
  saveSettings(paths.settingsFile, { performanceMode: true });
  await controller.launch();
  saveSettings(paths.settingsFile, { performanceMode: false });
  await controller.launch();
  expect(events.flatMap(event => event.type === 'log' && event.line.startsWith('PERFORMANCE=') ? [event.line] : []))
    .toEqual(['PERFORMANCE=1', 'PERFORMANCE=0']);
});

test('a launch fetches the server\'s axe pak for the session and the next start removes it', async () => {
  const pak = Buffer.from('server axe pak');
  const cosmetics = [{ name: 'z_SaturnPickaxes_P.pak', url: 'https://cdn.example.com/z_SaturnPickaxes_P-0.pak', size: pak.length, sha256: createHash('sha256').update(pak).digest('hex') }];
  const downloaded: string[] = [];
  const { controller, paths } = setup({ deps: { launcher: undefined,
    fetchImpl: (async () => new Response(JSON.stringify({ ...manifest, cosmetics }))) as unknown as typeof fetch,
    download: async ({ dest, url }) => { downloaded.push(url); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, pak); } } });
  mkdirSync(join(paths.engineRoot, 'Tools/Lobby'), { recursive: true });
  writeFileSync(join(paths.engineRoot, 'Tools/Lobby/launch.js'), '');
  await controller.updateSettings({ buildRoot: '/build' });
  await controller.launch();
  const installed = join(paths.saved, 'Runtime/FortniteGame/Content/Paks/z_SaturnPickaxes_P.pak');
  expect(downloaded).toEqual([cosmetics[0].url]);
  expect(readFileSync(installed).equals(pak)).toBe(true);
  expect(existsSync(join(paths.downloads, 'cosmetics'))).toBe(false);
  // Fortnite is not running when the launcher starts again: no copy of the pak stays on the Mac.
  await createController({ paths, manifestUrl: '', execPath: process.execPath, emit: () => {} }).init();
  expect(existsSync(installed)).toBe(false);
});

/** A file of `size` bytes that takes no disk space, standing in for a partly downloaded 52 GB zip. */
function sparse(file: string, size: number) {
  mkdirSync(dirname(file), { recursive: true });
  closeSync(openSync(file, 'w'));
  truncateSync(file, size);
}

test('resuming counts the bytes already downloaded and the extraction left behind', async () => {
  const { controller, calls, installDir } = setup({ free: 60e9 });
  sparse(join(installDir, '.saturnfn', `${BUILD_VERSION}.zip.part`), 51_971_424_291);
  sparse(join(installDir, '.saturnfn', 'extracting', 'FortniteGame', 'pakchunk0-Mac.pak'), 50e9);
  await controller.init();
  const space = await controller.diskSpace(installDir);
  expect(space.downloaded).toBe(51_971_424_291);
  expect(space.free).toBeGreaterThanOrEqual(space.needed);
  await controller.startDownload(installDir);
  expect(calls[0]).toBe('download');
});

test('two resumes at once run a single download', async () => {
  const { controller, calls, installDir } = setup({ slowDownload: true });
  await controller.init();
  await Promise.all([controller.startDownload(installDir), controller.startDownload(installDir)]);
  expect(calls.filter(call => call === 'download')).toHaveLength(1);
});

test('an invalid build folder already in place stops before downloading', async () => {
  const { controller, calls, installDir } = setup({ check: () => ({ ok: false, reason: 'Il manque 3 paks sur 44 dans FortniteGame/Content/Paks.' }) });
  mkdirSync(join(installDir, BUILD_VERSION), { recursive: true });
  await controller.init();
  await expect(controller.startDownload(installDir)).rejects.toThrow(`Le dossier ${join(installDir, BUILD_VERSION)} existe déjà`);
  expect(calls).toEqual(['validate']);
});

test('the bundled engine waits while Fortnite is open', async () => {
  const { controller, events, paths } = setup({ installed: true, client: 'running' });
  mkdirSync(dirname(paths.bundledEngineZip), { recursive: true });
  writeFileSync(paths.bundledEngineZip, makeZip([{ name: 'engine.json', data: Buffer.from('{"version":"2026.10.16.120000-a"}') }, { name: 'Tools/Lobby/server.js', data: Buffer.from('x') }]));
  await controller.init();
  expect(existsSync(join(paths.engineRoot, 'engine.json'))).toBe(false);
  const engine = events.flatMap(event => event.type === 'progress' && event.progress.task === 'engine' ? [event.progress] : []);
  expect(engine.at(-1)).toMatchObject({ state: 'error', message: 'Quitte Fortnite pour mettre à jour le moteur.' });
});

/** Each published engine has its own archive, so its own checksum. */
const engineSha = (version: string) => createHash('sha256').update(version).digest('hex');

function updatable() {
  const network = { version: manifest.engine.version, offline: false, failure: false, archiveVersion: null as string | null,
    client: 'stopped' as 'stopped' | 'running', match: 'idle', fetches: 0, hashes: [] as string[], trace: [] as string[],
    duringDownload: async () => {} };
  const fixture = setup({ installed: true, deps: {
    fetchImpl: (async () => {
      network.fetches++;
      if (network.offline) throw new Error('offline');
      return new Response(JSON.stringify({ ...manifest, engine: { ...manifest.engine, version: network.version, sha256: engineSha(network.version) } }));
    }) as typeof fetch,
    download: async ({ dest, sha256 }) => {
      if (existsSync(dest)) return;
      network.trace.push(`download:${network.version}`); network.hashes.push(sha256!);
      await network.duringDownload();
      if (network.failure) throw new Error('Le téléchargement a échoué.');
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, makeZip([
        { name: 'engine.json', data: Buffer.from(JSON.stringify({ version: network.archiveVersion ?? network.version })) },
        { name: 'Tools/Lobby/server.js', data: Buffer.from(network.version) },
      ]));
    },
    readStatus: async () => ({ backend: 'stopped', client: network.client, match: network.match }),
    launcher: { prepare: async () => { network.trace.push('prepare'); }, launch: async () => { network.trace.push('launch'); } },
  } });
  return { ...fixture, network };
}

test('startup automatically downloads the checked manifest engine and preserves player data', async () => {
  const { controller, paths, network } = updatable();
  writeFileSync(join(paths.saved, 'account.json'), '{"displayName":"Nova"}');
  await controller.init();
  expect(readEngineVersion(paths.engineRoot)).toBe(manifest.engine.version);
  expect(network.hashes).toEqual([engineSha(manifest.engine.version)]);
  expect(network.trace).toEqual([`download:${manifest.engine.version}`]);
  expect(readFileSync(join(paths.saved, 'account.json'), 'utf8')).toContain('Nova');
  expect((await controller.getState()).engine.updateAvailable).toBeNull();
});

test('an engine-only manifest can update the engine and explains how to select an existing game', async () => {
  const { controller, paths, installDir } = setup({ installed: true, deps: {
    fetchImpl: (async () => new Response(JSON.stringify({ schema: 1, engine: manifest.engine }))) as typeof fetch,
  } });
  await controller.init();
  expect(readEngineVersion(paths.engineRoot)).toBe(manifest.engine.version);
  await expect(controller.startDownload(installDir)).rejects.toThrow('Sélectionne un dossier Fortnite existant.');
});

test('automatic updates keep a developer checkout untouched at startup and before Play', async () => {
  const { controller, paths, calls } = setup();
  await controller.init();
  await controller.updateSettings({ buildRoot: '/build' });
  await controller.launch();
  expect(calls).toEqual(['validate', 'launch']);
  expect(existsSync(join(paths.engineRoot, 'engine.json'))).toBe(false);
  expect(existsSync(paths.downloads)).toBe(false);
});

test('Play refreshes the manifest and installs a newly published engine before launching once', async () => {
  const { controller, paths, network } = updatable();
  await controller.init();
  await controller.updateSettings({ buildRoot: '/build' });
  network.version = '2026.10.18.120000-b'; network.trace.length = 0;
  await Promise.all([controller.launch(), controller.launch()]);
  expect(network.fetches).toBe(2);
  expect(network.trace).toEqual([`download:${network.version}`, 'launch']);
  expect(readEngineVersion(paths.engineRoot)).toBe(network.version);
});

test('an offline startup retries engine installation before Play after the network returns', async () => {
  const { controller, paths, network } = updatable();
  network.offline = true;
  await controller.init();
  expect((await controller.getState()).manifest.status).toBe('unreachable');
  expect(readEngineVersion(paths.engineRoot)).toBeNull();
  network.offline = false;
  await controller.updateSettings({ buildRoot: '/build' });
  await controller.launch();
  expect(network.trace).toEqual([`download:${network.version}`, 'launch']);
  expect(readEngineVersion(paths.engineRoot)).toBe(network.version);
});

test('preparation refreshes an offline startup manifest after the network returns', async () => {
  const { controller, paths, network } = updatable();
  network.offline = true;
  await controller.init();
  network.offline = false;
  await controller.updateSettings({ buildRoot: '/build' });
  await controller.prepare();
  expect(network.trace).toEqual([`download:${network.version}`, 'prepare']);
  expect(readEngineVersion(paths.engineRoot)).toBe(network.version);
});

test('a known failed update keeps Play blocked even if the next manifest request is offline', async () => {
  const { controller, paths, network } = updatable();
  writeFileSync(join(paths.engineRoot, 'engine.json'), '{"version":"2026.10.15-a"}');
  network.failure = true;
  await controller.init();
  expect((await controller.getState()).engine.updateAvailable).toBe(network.version);
  network.offline = true;
  await controller.updateSettings({ buildRoot: '/build' });
  await expect(controller.launch()).rejects.toThrow('La mise à jour du moteur est nécessaire avant de jouer.');
  expect(network.trace).not.toContain('launch');
  expect(readEngineVersion(paths.engineRoot)).toBe('2026.10.15-a');
  expect((await controller.gameStatus()).error).toContain('téléchargement a échoué');
  network.offline = false; network.failure = false;
  await controller.launch();
  expect(network.trace.at(-1)).toBe('launch');
});

test.each(['client', 'match'] as const)('an engine download cannot replace files if %s starts during it', async kind => {
  const { controller, paths, network } = updatable();
  await controller.init();
  const original = readEngineVersion(paths.engineRoot);
  network.version = '2026.10.18.120000-b';
  network.duringDownload = async () => { if (kind === 'client') network.client = 'running'; else network.match = 'starting'; };
  await expect(controller.updateEngine()).rejects.toThrow('Quitte Fortnite pour mettre à jour le moteur.');
  expect(readEngineVersion(paths.engineRoot)).toBe(original);
  expect(existsSync(paths.engineRoot + '.new')).toBe(false);
});

test('preparation, update and launch are serialized and block launcher replacement while queued', async () => {
  const { controller, deps, network } = updatable();
  await controller.init();
  await controller.updateSettings({ buildRoot: '/build' });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const replacement = createController({ ...deps, launcher: {
    prepare: async () => { network.trace.push('prepare:start'); await held; network.trace.push('prepare:end'); },
    launch: async () => { network.trace.push('launch'); },
  } });
  // Use the same installed paths and manifest transport, without starting another engine update at init.
  await replacement.init();
  network.trace.length = 0;
  const preparation = replacement.prepare();
  await expect.poll(() => network.trace).toContain('prepare:start');
  network.version = '2026.10.18.120000-b';
  const update = replacement.updateEngine(), play = replacement.launch();
  expect(replacement.canInstallLauncherUpdate()).toBe(false);
  expect(network.trace).toEqual(['prepare:start']);
  release();
  await Promise.all([preparation, update, play]);
  expect(network.trace).toEqual(['prepare:start', 'prepare:end', `download:${network.version}`, 'launch']);
  expect(replacement.canInstallLauncherUpdate()).toBe(true);
});

test('an armed launcher update refuses prepare, Play, engine update and game download', async () => {
  let installing = false;
  const { controller, calls, installDir } = setup({ deps: { launcherUpdate: () => ({ currentVersion: '1.0.0', available: null,
    status: installing ? 'installing' : 'idle', error: null }) } });
  await controller.init();
  await controller.updateSettings({ buildRoot: '/build' });
  installing = true;
  await expect(controller.prepare()).rejects.toThrow('La mise à jour du launcher est en cours');
  await expect(controller.launch()).rejects.toThrow('La mise à jour du launcher est en cours');
  await expect(controller.updateEngine()).rejects.toThrow('La mise à jour du launcher est en cours');
  await expect(controller.startDownload(installDir)).rejects.toThrow('La mise à jour du launcher est en cours');
  expect(calls).toEqual([]);
});

test('Play downloads SaturnFN again when one of its files was modified, deleted or added, keeping the player data', async () => {
  const { controller, paths, network } = updatable();
  await controller.init();
  await controller.updateSettings({ buildRoot: '/build' });
  writeFileSync(join(paths.saved, 'account.json'), '{"displayName":"Nova"}');
  writeFileSync(join(paths.engineRoot, 'Tools/Lobby/server.js'), 'cheat');
  writeFileSync(join(paths.engineRoot, 'Tools/Lobby/aimbot.js'), 'cheat');
  network.trace.length = 0;
  await controller.launch();
  expect(network.trace).toEqual([`download:${network.version}`, 'launch']);
  expect(readFileSync(join(paths.engineRoot, 'Tools/Lobby/server.js'), 'utf8')).toBe(network.version);
  expect(existsSync(join(paths.engineRoot, 'Tools/Lobby/aimbot.js'))).toBe(false);
  expect(readFileSync(join(paths.saved, 'account.json'), 'utf8')).toContain('Nova');
  expect(readFileSync(paths.launcherLog, 'utf8')).toContain('Tools/Lobby/server.js (modifié)');
  // An intact engine launches without downloading anything.
  network.trace.length = 0;
  await controller.launch();
  expect(network.trace).toEqual(['launch']);
  rmSync(join(paths.engineRoot, 'engine.json'));
  network.trace.length = 0;
  await controller.launch();
  expect(network.trace).toEqual([`download:${network.version}`, 'launch']);
});

test('modified SaturnFN files block Play while Fortnite is open, without touching them', async () => {
  const { controller, paths, network } = updatable();
  await controller.init();
  await controller.updateSettings({ buildRoot: '/build' });
  writeFileSync(join(paths.engineRoot, 'Tools/Lobby/server.js'), 'cheat');
  network.client = 'running'; network.trace.length = 0;
  await expect(controller.launch()).rejects.toThrow('Des fichiers de SaturnFN ont été modifiés ou supprimés');
  expect(network.trace).toEqual([]);
  expect(readFileSync(join(paths.engineRoot, 'Tools/Lobby/server.js'), 'utf8')).toBe('cheat');
  network.client = 'stopped';
  await controller.launch();
  expect(readFileSync(join(paths.engineRoot, 'Tools/Lobby/server.js'), 'utf8')).toBe(network.version);
});

test('Play checks the game folder again before starting Fortnite', async () => {
  let valid = true;
  const { controller, calls } = setup({ check: () => valid ? { ok: true, root: '/build' } : { ok: false, reason: 'Ce dossier contient 45 paks au lieu de 44 : ce n’est pas le build 13.40 Mac.' } });
  await controller.init();
  await controller.updateSettings({ buildRoot: '/build' });
  valid = false;
  await expect(controller.launch()).rejects.toThrow('Le dossier du jeu n’est plus valide : Ce dossier contient 45 paks');
  expect(calls).not.toContain('launch');
});

test('Lite requires a SaturnFN session for downloads, without replacing a working standard build', async () => {
  const { controller, installDir, settings, calls } = setup();
  await controller.useBuildFolder('/existing');
  await expect(controller.installLite(installDir, 'download')).rejects.toThrow('Connecte-toi');
  await expect(controller.installLite(installDir, 'import')).rejects.toThrow(/disque|absent/);
  expect(settings().buildRoot).toBe('/existing');
  expect(calls).toEqual(['validate']);
});
test('neither Lite nor standard import can switch the game folder during play', async () => {
  const { controller, installDir } = setup({ client: 'running' });
  await expect(controller.installLite(installDir, 'import')).rejects.toThrow('Quitte Fortnite');
  await expect(controller.useBuildFolder(installDir)).rejects.toThrow('Quitte Fortnite');
  await expect(controller.unmountLite()).rejects.toThrow('Quitte Fortnite');
});

test('the native launch sends the selected resolution and clears it for the default window', async () => {
  const { controller, paths, events } = setup({ deps: { launcher: undefined } });
  mkdirSync(join(paths.engineRoot, 'Tools/Lobby'), { recursive: true });
  writeFileSync(join(paths.engineRoot, 'Tools/Lobby/launch.js'), 'console.log("DISPLAY=" + process.env.SATURN_STRETCHED_RESOLUTION);');
  await controller.updateSettings({ buildRoot: '/build', stretchedResolution: '1350x900' });
  await expect(controller.updateSettings({ stretchedResolution: '640x0' })).rejects.toThrow('Résolution invalide');
  await controller.launch();
  saveSettings(paths.settingsFile, { stretchedResolution: '' });
  await controller.launch();
  expect(events.flatMap(event => event.type === 'log' && event.line.startsWith('DISPLAY=') ? [event.line] : []))
    .toEqual(['DISPLAY=1350x900', 'DISPLAY=']);
});
