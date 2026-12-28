import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LauncherState, OnlineState } from '../src/shared/types';
import type { LauncherContextValue } from '../src/renderer/src/lib/launcher';

const launcher = vi.hoisted(() => ({ current: null as unknown as LauncherContextValue }));
vi.mock('../src/renderer/src/lib/launcher', async importOriginal => ({
  ...await importOriginal<typeof import('../src/renderer/src/lib/launcher')>(),
  useLauncher: () => launcher.current,
}));
vi.mock('../src/renderer/src/lib/preferences', () => ({
  usePreferences: () => ({
    t: (fr: string) => fr,
    preferences: { language: 'fr', fps: 60, afterLaunch: 'keep', lite: false, frost: 75, christmas: false },
    error: null,
  }),
}));
vi.mock('../src/renderer/src/pages/Home', () => ({ HomePage: () => createElement('div', { 'data-protected-page': 'home' }) }));
vi.mock('../src/renderer/src/pages/Library', () => ({ LibraryPage: () => createElement('div', { 'data-protected-page': 'library' }) }));
vi.mock('../src/renderer/src/pages/Shop', () => ({ ShopPage: () => createElement('div', { 'data-protected-page': 'shop' }) }));
vi.mock('../src/renderer/src/pages/Settings', () => ({ SettingsPage: () => createElement('div', { 'data-protected-page': 'settings' }) }));

import App from '../src/renderer/src/App';

const online: OnlineState = { mode: 'online', server: 'https://saturn.example', account: { accountId: 'account-a', username: 'annie', displayName: 'Annie' }, offline: false };
const stateWith = (connection: OnlineState) => ({ online: connection, settings: { buildRoot: null }, system: { rosettaNeeded: false, rosettaInstalled: true }, launcherUpdate: { available: null } } as unknown as LauncherState);
const render = () => renderToStaticMarkup(createElement(App));
const expectLocked = (html: string) => {
  expect(html).toContain('class="auth"');
  expect(html).not.toContain('data-protected-page');
  for (const selector of ['rail', 'stage', 'playbar']) expect(html).not.toContain(`class="${selector}"`);
  expect(html).not.toContain('role="dialog"');
  expect(html).toContain('class="window-minimize"');
  expect(html).toContain('class="window-close"');
};

beforeEach(() => {
  vi.stubGlobal('location', { hash: '#home' });
  launcher.current = { state: stateWith(online), game: null, progress: {}, account: null, news: [], native: true, sessionVerified: true, loading: false, error: null, refresh: vi.fn(async () => {}) };
});

describe('mandatory launcher connection screen', () => {
  it.each([
    ['initial check', { state: null, sessionVerified: false, loading: true }],
    ['signed out', { state: stateWith({ ...online, account: null }), sessionVerified: false }],
    ['saved but unverified session', { sessionVerified: false }],
    ['offline saved session', { state: stateWith({ ...online, offline: true }) }],
    ['expired session with an old verification flag', { state: stateWith({ ...online, account: null }) }],
    ['local mode', { state: stateWith({ mode: 'local' }) }],
    ['browser preview', { native: false }],
  ] satisfies [string, Partial<LauncherContextValue>][])('hides the launcher for %s', (_name, context) => {
    Object.assign(launcher.current, context);
    expectLocked(render());
  });

  it.each(['home', 'library', 'shop', 'leaderboard', 'settings'])('blocks a direct #%s link before verification', page => {
    location.hash = `#${page}`;
    launcher.current.sessionVerified = false;
    expectLocked(render());
  });

  it('shows checking status before credentials, then the required sign-in form', () => {
    launcher.current.loading = true;
    launcher.current.sessionVerified = false;
    const checking = render();
    expect(checking).toContain('Vérification de ta session');
    expect(checking).toContain('class="auth-checking"');
    expect(checking).not.toContain('type="password"');
    expect(checking).not.toContain('autoComplete="username"');

    launcher.current.loading = false;
    const signIn = render();
    expect(signIn).toContain('autoComplete="username"');
    expect(signIn).toContain('type="password"');
    expect(signIn).toContain('required=""');
    expect(signIn).toContain('J’ai un code d’invitation');
  });

  it('provides a connection retry when a saved session is offline', () => {
    launcher.current.state = stateWith({ ...online, offline: true });
    const html = render();
    expectLocked(html);
    expect(html).toContain('Le serveur SaturnFN ne répond pas.');
    expect(html).toContain('Réessayer la connexion');
  });

  it('keeps the official launcher update visible on the locked connection screen', () => {
    launcher.current.sessionVerified = false;
    launcher.current.state!.launcherUpdate = {
      currentVersion: '1.1.1', status: 'ready', error: null,
      available: { version: '1.1.2', url: 'https://saturn.example/launcher.zip', size: 1000, sha256: 'a'.repeat(64) },
    };
    const html = render();
    expectLocked(html);
    expect(html).toContain('SaturnFN 1.1.2');
    expect(html).toContain('Redémarrer');
  });

  it('mounts the selected launcher page only for a verified native online account', () => {
    location.hash = '#library';
    const html = render();
    expect(html).toContain('data-protected-page="library"');
    expect(html).toContain('class="rail"');
    expect(html).toContain('class="stage"');
    expect(html).toContain('class="playbar"');
    expect(html).not.toContain('class="auth"');
  });

  it('keeps a verified account visible while refreshing unrelated launcher data', () => {
    launcher.current.loading = true;
    expect(render()).toContain('data-protected-page="home"');
  });

  it('locks again once logout or a failed session check removes access', () => {
    expect(render()).toContain('data-protected-page="home"');
    launcher.current.sessionVerified = false;
    expectLocked(render());
    launcher.current.state = stateWith({ ...online, account: null });
    expectLocked(render());
  });
});
