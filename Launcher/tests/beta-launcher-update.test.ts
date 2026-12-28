import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LauncherState, LauncherUpdateState, SaturnApi } from '../src/shared/types';
import type { LauncherContextValue } from '../src/renderer/src/lib/launcher';

const launcher = vi.hoisted(() => ({ current: null as unknown as LauncherContextValue }));
vi.mock('../src/renderer/src/lib/launcher', async importOriginal => ({
  ...await importOriginal<typeof import('../src/renderer/src/lib/launcher')>(),
  useLauncher: () => launcher.current,
}));
vi.mock('../src/renderer/src/lib/preferences', () => ({
  usePreferences: () => ({ t: (fr: string) => fr, preferences: { language: 'fr' } }),
}));

import { UpdateNotice, requestLauncherUpdate } from '../src/renderer/src/components/UpdateNotice';

const release = { version: '1.1.2', url: 'https://saturn.example/launcher.zip', sha256: 'a'.repeat(64), size: 1000 };
const updateState = (patch: Partial<LauncherUpdateState> = {}): LauncherUpdateState => ({
  currentVersion: '1.1.1', status: 'available', available: release, error: null, ...patch,
});
const setUpdate = (patch: Partial<LauncherUpdateState>) => { launcher.current.state!.launcherUpdate = updateState(patch); };
const render = () => renderToStaticMarkup(createElement(UpdateNotice));
const apiWith = (update: LauncherUpdateState) => ({
  getState: vi.fn(async () => ({ launcherUpdate: update })),
  checkLauncherUpdate: vi.fn(async () => update),
  downloadLauncherUpdate: vi.fn(async () => {}),
  installLauncherUpdate: vi.fn(async () => {}),
});

beforeEach(() => {
  launcher.current = {
    native: true, sessionVerified: false, loading: false, error: null, account: null, news: [], progress: {},
    state: { launcherUpdate: updateState() } as LauncherState,
    game: { backend: 'stopped', client: 'stopped', match: 'idle', launching: false, error: null, lastLine: null },
    refresh: vi.fn(async () => {}),
  };
});

describe('official launcher update controls', () => {
  it('offers the official update before authentication', () => {
    expect(launcher.current.sessionVerified).toBe(false);
    const html = render();
    expect(html).toContain('SaturnFN 1.1.2');
    expect(html).toContain('Une nouvelle version est disponible.');
    expect(html).toContain('Télécharger');
    expect(html).not.toContain('BETA');
  });

  it('shows download progress and prevents a duplicate action', () => {
    setUpdate({ status: 'downloading' });
    launcher.current.progress.launcher = { task: 'launcher', state: 'running', done: 250, total: 1000 };
    const html = render();
    expect(html).toContain('aria-valuenow="25"');
    expect(html).toContain('250 o / 1 Ko');
    expect(html).toContain('Téléchargement…');
    expect(html).toContain('disabled=""');
  });

  it('keeps the progress indeterminate until its size is known', () => {
    setUpdate({ status: 'downloading' });
    const html = render();
    expect(html).toContain('class="meter is-indeterminate"');
    expect(html).not.toContain('aria-valuenow');
  });

  it('offers restart once downloaded and blocks it while the game runs', () => {
    setUpdate({ status: 'ready' });
    expect(render()).toContain('Redémarrer');
    expect(render()).not.toContain('disabled=""');
    launcher.current.game!.client = 'running';
    expect(render()).toContain('disabled=""');
    expect(render()).toContain('Ferme le jeu');
  });

  it('waits for game status and active installation tasks before restarting', () => {
    setUpdate({ status: 'ready' });
    launcher.current.game = null;
    expect(render()).toContain('disabled=""');
    launcher.current.game = { backend: 'stopped', client: 'stopped', match: 'idle', launching: false, error: null, lastLine: null };
    launcher.current.progress.prepare = { task: 'prepare', state: 'running', done: 0, total: 0 };
    expect(render()).toContain('disabled=""');
  });

  it('shows a retry even if manifest checking failed before finding a release', () => {
    setUpdate({ available: null, status: 'error', error: 'Serveur indisponible' });
    expect(render()).toContain('Serveur indisponible');
    expect(render()).toContain('Réessayer');
  });

  it('stays hidden with nothing to install and in the browser preview', () => {
    setUpdate({ available: null, status: 'idle' });
    expect(render()).toBe('');
    setUpdate({});
    launcher.current.native = false;
    expect(render()).toBe('');
  });
});

describe('update action uses current native state', () => {
  it('installs a release that finished downloading before the click', async () => {
    const api = apiWith(updateState({ status: 'ready' }));
    await requestLauncherUpdate(api as unknown as SaturnApi);
    expect(api.getState).toHaveBeenCalledOnce();
    expect(api.installLauncherUpdate).toHaveBeenCalledOnce();
    expect(api.downloadLauncherUpdate).not.toHaveBeenCalled();
  });

  it('retries a failed transfer for an announced release', async () => {
    const api = apiWith(updateState({ status: 'error', error: 'Connexion interrompue' }));
    await requestLauncherUpdate(api as unknown as SaturnApi);
    expect(api.downloadLauncherUpdate).toHaveBeenCalledOnce();
    expect(api.installLauncherUpdate).not.toHaveBeenCalled();
  });

  it('rechecks the server when no release has been announced', async () => {
    const api = apiWith(updateState({ available: null, status: 'error' }));
    await requestLauncherUpdate(api as unknown as SaturnApi);
    expect(api.checkLauncherUpdate).toHaveBeenCalledOnce();
  });

  it.each(['checking', 'downloading', 'installing', 'unsupported'] as const)('does not duplicate a %s operation', async status => {
    const api = apiWith(updateState({ status }));
    await requestLauncherUpdate(api as unknown as SaturnApi);
    expect(api.checkLauncherUpdate).not.toHaveBeenCalled();
    expect(api.downloadLauncherUpdate).not.toHaveBeenCalled();
    expect(api.installLauncherUpdate).not.toHaveBeenCalled();
  });
});
