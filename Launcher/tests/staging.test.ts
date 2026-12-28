import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createController } from '../src/main/controller';
import { resolvePaths } from '../src/main/paths';
import { createBlockedDownload, createDisabledGameLauncher, createDisabledUpdater, createStagingFetch,
  isProductionDestination, isStagingBrowserUrlAllowed, normalizeStagingOrigin, resolveStagingMode,
  stagingBrowserOrigins, stagingControllerGuards } from '../src/main/staging';

const stagingEnv = (origin = 'https://preprod.example', userData?: string, extra: NodeJS.ProcessEnv = {}) => ({
  SATURN_STAGING: '1',
  SATURN_STAGING_ORIGIN: origin,
  ...(userData === undefined ? {} : { SATURN_STAGING_USER_DATA: userData }),
  ...extra,
});
const defaultUserData = '/Users/player/Library/Application Support/SaturnFN';

test('without the explicit flag, even staging variables leave the launcher untouched', () => {
  expect(resolveStagingMode({ env: { SATURN_STAGING_ORIGIN: 'https://preprod.example', SATURN_STAGING_USER_DATA: '/tmp/stage' }, defaultUserData }))
    .toEqual({ mode: null, error: null });
});

test('staging resolves the preprod origin and an isolated default userData', () => {
  const result = resolveStagingMode({ env: stagingEnv('https://PREPROD.EXAMPLE:443/'), defaultUserData,
    productionOrigins: ['https://saturnfn.invalid'] });
  expect(result.error).toBeNull();
  expect(result.mode).toMatchObject({ origin: 'https://preprod.example',
    userData: '/Users/player/Library/Application Support/SaturnFN-staging', manifestUrl: '', websiteUrl: 'https://preprod.example',
    allowLocalGame: false });
  expect(result.mode?.browserOrigins('http://localhost:5173')).toEqual(['https://preprod.example', 'http://localhost:5173']);
});

test('a staging origin must be a bare HTTPS origin', () => {
  for (const origin of ['', 'http://preprod.example', 'https://user:pass@preprod.example',
    'https://preprod.example/path', 'https://preprod.example/?x=1', 'https://preprod.example/#x', 'not-a-url']) {
    expect(() => normalizeStagingOrigin(origin)).toThrow();
    expect(resolveStagingMode({ env: stagingEnv(origin), defaultUserData }).error).not.toBeNull();
  }
});

test('production and third-party origins are refused, including subdomains and ports', () => {
  for (const origin of ['https://saturnfn.invalid', 'https://saturnfn.invalid:8443', 'https://preprod.saturnfn.invalid:8443',
    'https://legacy.saturnfn.invalid', 'https://fortforge.co.uk', 'https://fortnite-api.com']) {
    expect(resolveStagingMode({ env: stagingEnv(origin), defaultUserData }).error).toMatch(/production/);
  }
  expect(resolveStagingMode({ env: stagingEnv('https://prod.example'), defaultUserData,
    productionOrigins: ['https://prod.example'] }).error).toMatch(/production/);
});

test('the final DNS destination is refused when it is a production VPS address', () => {
  // Assembled so this test does not carry the production address as one literal.
  const productionVps = ['192', '0', '2', '73'].join('.');
  expect(isProductionDestination(productionVps)).toBe(true);
  expect(isProductionDestination('preprod.example', [productionVps])).toBe(true);
  expect(resolveStagingMode({ env: stagingEnv('https://preprod.example', undefined,
    { SATURN_STAGING_RESOLVED_IPS: `203.0.113.10, ${productionVps}` }), defaultUserData }).error).toMatch(/production/);
  expect(resolveStagingMode({ env: stagingEnv('https://preprod.example', undefined,
    { SATURN_STAGING_RESOLVED_IPS: '203.0.113.10' }), defaultUserData }).error).toBeNull();
});

test('the local game is opt-in; downloads stay blocked in both cases', async () => {
  const blocked = resolveStagingMode({ env: stagingEnv(), defaultUserData }).mode!;
  const allowed = resolveStagingMode({ env: stagingEnv('https://preprod.example', undefined,
    { SATURN_STAGING_ALLOW_LOCAL_GAME: '1' }), defaultUserData }).mode!;
  expect(blocked.allowLocalGame).toBe(false);
  expect(allowed.allowLocalGame).toBe(true);
  expect(stagingControllerGuards(blocked).launcher).toBeDefined();
  expect(stagingControllerGuards(allowed).launcher).toBeUndefined();
  for (const mode of [blocked, allowed]) {
    const guards = stagingControllerGuards(mode);
    expect(guards.fetchImpl).toBe(mode.fetch);
    await expect(guards.download({ url: 'https://preprod.example/build.zip', dest: '/tmp/build.zip' }))
      .rejects.toThrow(/téléchargement/);
  }
  await expect(stagingControllerGuards(blocked).launcher!.launch('/build', null)).rejects.toThrow(/jeu/);
});

test('the staging storage cannot overlap the normal SaturnFN storage', () => {
  expect(resolveStagingMode({ env: stagingEnv('https://preprod.example', defaultUserData), defaultUserData }).error).toMatch(/séparé/);
  expect(resolveStagingMode({ env: stagingEnv('https://preprod.example', join(defaultUserData, 'test')), defaultUserData }).error).toMatch(/séparé/);
  expect(resolveStagingMode({ env: stagingEnv('https://preprod.example', 'relative/path'), defaultUserData }).error).toMatch(/absolu/);
  const explicit = resolveStagingMode({ env: stagingEnv('https://preprod.example', '/tmp/saturnfn-staging'), defaultUserData });
  expect(explicit.error).toBeNull();
  expect(explicit.mode?.userData).toBe('/tmp/saturnfn-staging');
});

test('the main-process fetch only reaches the preprod origin and refuses redirects', async () => {
  const calls: Array<{ url: string; redirect?: RequestRedirect }> = [];
  let next = new Response('ok', { status: 200 });
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, redirect: init?.redirect });
    return next;
  }) as typeof fetch;
  const guarded = createStagingFetch('https://preprod.example', impl);
  await expect(guarded('https://preprod.example/v1/me')).resolves.toBeInstanceOf(Response);
  expect(calls).toEqual([{ url: 'https://preprod.example/v1/me', redirect: 'error' }]);
  await expect(guarded('https://saturnfn.invalid/v1/me')).rejects.toThrow(/pas l’origine/);
  await expect(guarded('https://user@preprod.example/v1/me')).rejects.toThrow(/pas l’origine/);
  next = new Response(null, { status: 302, headers: { location: 'https://saturnfn.invalid' } });
  await expect(guarded('https://preprod.example/v1/me')).rejects.toThrow(/redirection/);
  expect(calls).toHaveLength(2); // blocked attempts never reach the underlying fetch
});

test('the renderer allows the dev page but blocks production and external assets', () => {
  const origins = stagingBrowserOrigins('https://preprod.example', 'http://localhost:5173');
  expect(isStagingBrowserUrlAllowed('https://preprod.example/v1/news', origins)).toBe(true);
  expect(isStagingBrowserUrlAllowed('http://localhost:5173/#home', origins)).toBe(true);
  expect(isStagingBrowserUrlAllowed('https://fortnite-api.com/images/cosmetics/x.png', origins)).toBe(false);
  expect(isStagingBrowserUrlAllowed('https://saturnfn.invalid', origins)).toBe(false);
});

test('staging downloads, game launch and updater are hard-disabled', async () => {
  await expect(createBlockedDownload()({ url: 'https://preprod.example/build.zip', dest: '/tmp/build.zip' }))
    .rejects.toThrow(/téléchargement/);
  const game = createDisabledGameLauncher();
  await expect(game.launch('/build', null)).rejects.toThrow(/jeu/);
  await expect(game.prepare('/build')).rejects.toThrow(/jeu/);
  const updater = createDisabledUpdater('1.2.3');
  expect(updater.getState()).toMatchObject({ currentVersion: '1.2.3', status: 'unsupported', available: null });
  expect(await updater.checkLauncherUpdate()).toMatchObject({ status: 'unsupported' });
  await expect(updater.downloadLauncherUpdate()).rejects.toThrow(/mise à jour/);
  await expect(updater.installLauncherUpdate()).rejects.toThrow(/mise à jour/);
  const check = vi.spyOn(updater, 'checkLauncherUpdate');
  updater.startPolling(1)();
  expect(check).not.toHaveBeenCalled();
});

test('a staging controller reads no manifest, downloads nothing and opens no game', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'saturn-staging-'));
  try {
    const paths = resolvePaths({ userData: dir, appPath: dir, resourcesPath: dir, isPackaged: false, engineMode: 'repo', home: dir });
    const fetchImpl = vi.fn(async () => { throw new Error('network forbidden'); }) as unknown as typeof fetch;
    const controller = createController({
      paths, manifestUrl: '', serverUrl: 'https://preprod.example', previousServerUrls: [], execPath: '/bin/true',
      emit: () => {}, locale: 'fr', secrets: { isEncryptionAvailable: () => false, encryptString: () => { throw new Error('no secrets'); }, decryptString: () => { throw new Error('no secrets'); } },
      fetchImpl, download: createBlockedDownload(), launcher: createDisabledGameLauncher(),
      system: { detect: async () => ({ arch: 'arm64', rosettaNeeded: false, rosettaInstalled: false, macosVersion: '' }),
        installRosetta: async () => ({ ok: true }), freeSpace: async () => 1e12 },
      readStatus: async () => ({ backend: 'stopped', client: 'stopped', match: 'idle' }),
    });
    await controller.init();
    await expect(controller.getState()).resolves.toMatchObject({ online: { mode: 'online', server: 'https://preprod.example', account: null },
      manifest: { status: 'unconfigured' }, fortForge: { status: 'error' } });
    await expect(controller.startDownload(join(dir, 'build'))).rejects.toThrow(/lien du build/);
    await expect(controller.launch()).rejects.toThrow(/dossier du build/);
    expect(fetchImpl).not.toHaveBeenCalled();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
