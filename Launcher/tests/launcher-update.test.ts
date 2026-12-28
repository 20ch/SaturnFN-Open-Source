import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, test, vi } from 'vitest';
import { confirmLauncherUpdate, createLauncherUpdater, LAUNCHER_INSTALL_HELPER, launcherInstallationInProgress, newerLauncherVersion, pruneLauncherUpdates, validateLauncherZip, type LauncherUpdaterOptions } from '../src/main/launcher-update';
import { makeZip } from './helpers/zip';

const run = promisify(execFile), dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const workspace = () => { const dir = mkdtempSync(join(tmpdir(), 'saturn-launcher-update-')); dirs.push(dir); return dir; };
const contents = [{ name: 'SaturnFN.app/Contents/Info.plist', data: Buffer.from('plist') }, { name: 'SaturnFN.app/Contents/MacOS/SaturnFN', data: Buffer.from('new'), mode: 0o100755 }];
function setup(patch: Partial<LauncherUpdaterOptions> = {}, data = makeZip(contents)) {
  const dir = workspace(), target = join(dir, 'Applications space $()/SaturnFN.app'), execPath = join(target, 'Contents/MacOS/SaturnFN');
  mkdirSync(join(target, 'Contents/MacOS'), { recursive: true }); writeFileSync(execPath, 'old');
  const sha256 = createHash('sha256').update(data).digest('hex');
  const release = { version: '1.1.0', url: 'https://release.test/launcher.zip', sha256, size: data.length };
  const manifest = { schema: 1, engine: { version: '1', url: 'https://release.test/engine.zip', sha256 }, launcher: release };
  const fetchImpl = vi.fn(async (url: any) => url === 'https://release.test/manifest.json' ? Response.json(manifest) : new Response(new Uint8Array(data)));
  const quit = vi.fn(), installer = vi.fn(async () => {}), validate = vi.fn(async () => {}), changes: string[] = [];
  const updater = createLauncherUpdater({ currentVersion: '1.0.0', manifestUrl: 'https://release.test/manifest.json', userData: dir, execPath,
    packaged: true, platform: 'darwin', fetchImpl: fetchImpl as typeof fetch, quit, canInstall: () => true,
    validateBundle: validate, startInstaller: installer, onChange: () => changes.push(updater.getState().status), ...patch });
  return { updater, dir, target, execPath, release, manifest, fetchImpl, quit, installer, validate, changes };
}

test('compares SemVer numerically and handles prereleases without offering a downgrade', () => {
  expect(newerLauncherVersion('1.10.0', '1.9.9')).toBe(true);
  expect(newerLauncherVersion('2.0.0', '10.0.0')).toBe(false);
  expect(newerLauncherVersion('1.0.0', '1.0.0-beta.12')).toBe(true);
  expect(newerLauncherVersion('1.0.0-beta.12', '1.0.0-beta.2')).toBe(true);
  expect(newerLauncherVersion('1.0.0-beta.12', '1.0.0')).toBe(false);
  expect(newerLauncherVersion('1.0.0+build.2', '1.0.0+build.1')).toBe(false);
  expect(newerLauncherVersion('../../escape', '1.0.0')).toBe(false);
});

test('allows normal Electron framework symlinks', async () => {
  const dir = workspace(), zip = join(dir, 'update.zip');
  writeFileSync(zip, makeZip([...contents,
    { name: 'SaturnFN.app/Contents/Frameworks/Electron.framework/Versions/A/lib', data: Buffer.from('native') },
    { name: 'SaturnFN.app/Contents/Frameworks/Electron.framework/Versions/Current', data: Buffer.from('A'), mode: 0o120777 },
    { name: 'SaturnFN.app/Contents/Frameworks/Electron.framework/lib', data: Buffer.from('Versions/Current/lib'), mode: 0o120777 },
  ]));
  expect(await validateLauncherZip(zip)).toBe('SaturnFN.app');
});

test.each([
  [{ name: 'SaturnFN.app/Contents/alias', data: Buffer.from('../Contents'), mode: 0o120777 }, { name: 'SaturnFN.app/Contents/alias/injected', data: Buffer.from('bad') }],
  [{ name: 'SaturnFN.app/Contents/alias', data: Buffer.from('../../../escape'), mode: 0o120777 }],
  [{ name: 'SaturnFN.app/Contents/info.plist', data: Buffer.from('duplicate') }],
  [{ name: 'Other.app/Contents/file', data: Buffer.from('unexpected') }],
].map(entries => ({ entries })))('rejects unsafe ZIP aliases and extra application roots %#', async ({ entries: extra }) => {
  const dir = workspace(), zip = join(dir, 'update.zip'); writeFileSync(zip, makeZip([...contents, ...extra]));
  await expect(validateLauncherZip(zip)).rejects.toThrow('invalide');
});

test('automatically verifies and stages a new release without closing the launcher', async () => {
  const { updater, validate, quit, installer, changes, release } = setup();
  await updater.checkLauncherUpdate(); await updater.downloadLauncherUpdate();
  expect(updater.getState()).toMatchObject({ status: 'ready', available: release, error: null });
  expect(changes).toContain('downloading'); expect(validate).toHaveBeenCalledOnce();
  expect(quit).not.toHaveBeenCalled(); expect(installer).not.toHaveBeenCalled();
  await updater.installLauncherUpdate();
  expect(installer).toHaveBeenCalledOnce(); expect(quit).toHaveBeenCalledOnce();
  expect(updater.getState().status).toBe('installing');
});

test('updates itself even when the rest of the manifest uses rules this version does not know', async () => {
  const { updater, fetchImpl, manifest, release } = setup();
  const later = { ...manifest, cosmetics: [{ name: 'z_SaturnModernEmotesData_1_P.pak' }, ...Array(80).fill({ name: 'pak' })] };
  const archive = fetchImpl.getMockImplementation()!;
  fetchImpl.mockImplementation(async (url: any) => url === 'https://release.test/manifest.json' ? Response.json(later) : archive(url));
  await updater.checkLauncherUpdate(); await updater.downloadLauncherUpdate();
  expect(updater.getState()).toMatchObject({ status: 'ready', available: release, error: null });
});

test('refuses corrupt bytes before extraction or native validation', async () => {
  const { updater, fetchImpl, validate } = setup();
  fetchImpl.mockImplementation(async (url: any) => url.endsWith('manifest.json') ? Response.json({ schema: 1,
    engine: { version: '1', url: 'https://release.test/e.zip', sha256: '0'.repeat(64) },
    launcher: { version: '1.1.0', url: 'https://release.test/launcher.zip', sha256: '0'.repeat(64), size: 3 } }) : new Response('bad'));
  await updater.checkLauncherUpdate(); await expect(updater.downloadLauncherUpdate()).rejects.toThrow('corrompu');
  expect(validate).not.toHaveBeenCalled(); expect(updater.getState().status).toBe('error');
});

test('refuses HTTPS redirects to HTTP without making an insecure request', async () => {
  const { updater, fetchImpl } = setup();
  fetchImpl.mockImplementation(async () => new Response(null, { status: 302, headers: { location: 'http://insecure.test/update' } }));
  await updater.checkLauncherUpdate();
  expect(fetchImpl).toHaveBeenCalledOnce(); expect(updater.getState().status).toBe('error');
});

test('an active game or engine operation blocks restart while preserving the staged update', async () => {
  const { updater, installer, quit } = setup({ canInstall: () => false });
  await updater.checkLauncherUpdate(); await updater.downloadLauncherUpdate();
  await expect(updater.installLauncherUpdate()).rejects.toThrow('Ferme Fortnite');
  expect(updater.getState().status).toBe('ready'); expect(installer).not.toHaveBeenCalled(); expect(quit).not.toHaveBeenCalled();
});

test('rechecks the operation guard after native verification', async () => {
  let checks = 0;
  const { updater, installer } = setup({ canInstall: () => {
    if (++checks === 1) return true;
    expect(updater.getState().status).toBe('installing');
    return false;
  } });
  await updater.checkLauncherUpdate(); await updater.downloadLauncherUpdate();
  await expect(updater.installLauncherUpdate()).rejects.toThrow('opération');
  expect(installer).not.toHaveBeenCalled(); expect(updater.getState().status).toBe('ready');
});

test('installer spawn failure leaves the current launcher open and the update retryable', async () => {
  const { updater, quit } = setup({ startInstaller: async () => { throw new Error('spawn failed'); } });
  await updater.checkLauncherUpdate(); await updater.downloadLauncherUpdate();
  await expect(updater.installLauncherUpdate()).rejects.toThrow('spawn failed');
  expect(quit).not.toHaveBeenCalled(); expect(updater.getState()).toMatchObject({ status: 'ready', error: 'spawn failed' });
});

test('development launchers can show a release but never download or replace themselves', async () => {
  const download = vi.fn(); const { updater, quit } = setup({ packaged: false, download });
  await updater.checkLauncherUpdate(); await updater.downloadLauncherUpdate();
  expect(updater.getState()).toMatchObject({ status: 'unsupported', available: { version: '1.1.0' } });
  expect(download).not.toHaveBeenCalled(); await expect(updater.installLauncherUpdate()).rejects.toThrow(); expect(quit).not.toHaveBeenCalled();
});

test('startup confirms only the expected token, version and installed bundle', async () => {
  const { updater, installer, dir, execPath } = setup();
  await updater.checkLauncherUpdate(); await updater.downloadLauncherUpdate(); await updater.installLauncherUpdate();
  const token = readdirSync(join(dir, 'launcher-updates')).find(name => name.endsWith('.json'))!.slice(0, -5);
  const marker = join(dir, 'launcher-updates', `${token}.confirm`);
  confirmLauncherUpdate(dir, '1.0.0', [`--saturn-update-token=${token}`], execPath); expect(existsSync(marker)).toBe(false);
  confirmLauncherUpdate(dir, '1.1.0', [`--saturn-update-token=${token}`], execPath); expect(readFileSync(marker, 'utf8')).toBe('1.1.0');
  expect(installer).toHaveBeenCalledOnce();
});

test('an active helper blocks concurrent old launchers, permits its replacement and clears stale locks', () => {
  const dir = workspace(), work = join(dir, 'launcher-updates'); mkdirSync(work);
  const marker = join(work, 'install-active.json');
  writeFileSync(marker, JSON.stringify({ pid: process.pid, token: 'expected', version: '1.1.0' }));
  expect(launcherInstallationInProgress(dir, '1.0.0', [])).toBe(true);
  expect(launcherInstallationInProgress(dir, '1.0.0', ['--saturn-update-token=expected'])).toBe(true);
  expect(launcherInstallationInProgress(dir, '1.1.0', [])).toBe(true);
  expect(launcherInstallationInProgress(dir, '1.1.0', ['--saturn-update-token=expected'])).toBe(false);
  writeFileSync(marker, JSON.stringify({ pid: 99999999, token: 'stale', version: '1.1.0' }));
  expect(launcherInstallationInProgress(dir, '1.0.0', [])).toBe(false); expect(existsSync(marker)).toBe(false);
});

async function helperFixture(kind: 'success' | 'codesign-failure' | 'launch-failure', parentPid = 99999999) {
  const dir = workspace(), source = join(dir, 'source app'), target = join(dir, 'Applications space $()/SaturnFN.app'), work = join(dir, 'work');
  mkdirSync(source); mkdirSync(target, { recursive: true }); mkdirSync(work);
  writeFileSync(join(source, 'version'), 'new'); writeFileSync(join(target, 'version'), 'old');
  const tool = (name: string, script: string) => { const path = join(dir, name); writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 }); return `'${path}'`; };
  const ditto = tool('ditto', '/bin/cp -R "$1" "$2"');
  const codesign = tool('codesign', kind === 'codesign-failure' ? 'exit 1' : 'exit 0');
  const xattr = tool('xattr', 'case "$1" in -px) printf "deadbeef";; -wx) printf "%s" "$3" > "$TEST_UPDATE_WORK/quarantine-copied";; *) exit 1;; esac');
  const open = tool('open', kind === 'success' ? 'if [ "$1" = "-n" ]; then printf "%s" "$TEST_UPDATE_VERSION" > "$TEST_UPDATE_WORK/$TEST_UPDATE_TOKEN.confirm"; fi' : 'if [ "$1" = "-n" ]; then exit 1; fi');
  const script = join(work, 'helper.sh');
  writeFileSync(script, LAUNCHER_INSTALL_HELPER.replaceAll('/usr/bin/ditto', ditto).replaceAll('/usr/bin/codesign', codesign)
    .replaceAll('/usr/bin/open', open).replaceAll('/usr/bin/xattr', xattr).replaceAll('/bin/sleep 1', '/bin/sleep 0.02'));
  const token = 'test-token';
  const task = run('/bin/sh', [script, String(parentPid), source, target, work, token, '1.1.0'],
    { env: { ...process.env, TEST_UPDATE_WORK: work, TEST_UPDATE_VERSION: '1.1.0', TEST_UPDATE_TOKEN: token }, timeout: 5000 }).then(() => 0, () => 1);
  return { target, source, work, task, dir, token };
}

test('helper copies to the target volume and keeps the new bundle only after launch confirmation', async () => {
  const { target, source, work, task } = await helperFixture('success');
  expect(await task).toBe(0); expect(readFileSync(join(target, 'version'), 'utf8')).toBe('new');
  expect(existsSync(source)).toBe(false); expect(existsSync(join(work, 'install-result.txt'))).toBe(false);
  expect(readFileSync(join(work, 'quarantine-copied'), 'utf8')).toBe('deadbeef');
});

test.each(['codesign-failure', 'launch-failure'] as const)('helper preserves or restores the previous bundle after %s', async kind => {
  const { target, source, work, task } = await helperFixture(kind);
  expect(await task).toBe(1); expect(readFileSync(join(target, 'version'), 'utf8')).toBe('old');
  expect(existsSync(source)).toBe(true);
  expect(readFileSync(join(work, 'install-result.txt'), 'utf8')).toMatch(/échoué|restaurée/);
});

test('helper waits for the original process to exit before replacing its bundle', async () => {
  const parent = spawn('/bin/sleep', ['5']);
  try {
    const { target, task } = await helperFixture('success', parent.pid!);
    await new Promise(resolve => setTimeout(resolve, 75));
    expect(readFileSync(join(target, 'version'), 'utf8')).toBe('old');
    parent.kill(); expect(await task).toBe(0); expect(readFileSync(join(target, 'version'), 'utf8')).toBe('new');
  } finally { parent.kill(); }
});

test('removes the zips, extracted launchers and plans earlier updates left, but keeps an installation in progress', () => {
  const dir = workspace(), work = join(dir, 'launcher-updates'), token = '12d5848a-b455-45d4-81aa-33c038480159';
  mkdirSync(join(work, 'staged-1.2.4/SaturnFN.app/Contents'), { recursive: true });
  mkdirSync(join(work, 'staged-1.3.0-arena.39'));
  mkdirSync(join(work, 'staged-1.2.0.extracting'));
  for (const name of ['launcher-1.2.0.zip', `${token}.json`, `${token}.confirm`, 'install.log', 'install-result.txt', 'install-launcher.sh', 'notes.txt'])
    writeFileSync(join(work, name), 'x');
  // The helper of a running installation is alive (this test's own process): nothing moves.
  writeFileSync(join(work, 'install-active.json'), JSON.stringify({ token, version: '1.3.0', pid: process.pid }));
  expect(pruneLauncherUpdates(dir)).toEqual([]);
  expect(existsSync(join(work, 'launcher-1.2.0.zip'))).toBe(true);
  // Its helper has exited.
  writeFileSync(join(work, 'install-active.json'), JSON.stringify({ token, version: '1.3.0', pid: 2 ** 22 + 12345 }));
  expect(pruneLauncherUpdates(dir).sort()).toEqual(['install.log', 'launcher-1.2.0.zip', 'staged-1.2.0.extracting', 'staged-1.2.4',
    'staged-1.3.0-arena.39', `${token}.confirm`, `${token}.json`].sort());
  expect(readdirSync(work).sort()).toEqual(['install-active.json', 'install-launcher.sh', 'install-result.txt', 'notes.txt']);
  expect(pruneLauncherUpdates(join(dir, 'missing'))).toEqual([]);
});

test('a packaged updater clears earlier leftovers when it starts', () => {
  const dir = workspace();
  mkdirSync(join(dir, 'launcher-updates/staged-1.2.4'), { recursive: true });
  writeFileSync(join(dir, 'launcher-updates/launcher-1.2.0.zip'), 'x');
  setup({ userData: dir });
  expect(readdirSync(join(dir, 'launcher-updates'))).toEqual([]);
});
