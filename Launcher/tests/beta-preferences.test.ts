import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sanitizePreferences } from '../src/renderer/src/lib/preferences';
import { LauncherProvider, sessionIdentity, useLauncher, verifiedSessionMatches, type LauncherContextValue } from '../src/renderer/src/lib/launcher';

describe('browser preview', () => {
  it('has no fabricated connection, profile, game status, news, or progress', () => {
    let observed: LauncherContextValue | undefined;
    function Inspect() {
      observed = useLauncher();
      return null;
    }
    renderToStaticMarkup(createElement(LauncherProvider, { children: createElement(Inspect) }));
    expect(observed).toMatchObject({
      state: null, game: null, account: null, news: [], progress: {}, sessionVerified: false, native: false, loading: false, error: null,
    });
    expect(observed?.refresh).toBeTypeOf('function');
  });
});

describe('session verification results', () => {
  const saved = { mode: 'online' as const, server: 'https://saturn.example', account: { accountId: 'account-a', username: 'annie', displayName: 'Annie' }, offline: false };

  it('accepts a completed check only for the expected online account and server', () => {
    expect(verifiedSessionMatches(sessionIdentity(saved), saved)).toBe(true);
    expect(verifiedSessionMatches(sessionIdentity(saved), { ...saved, server: 'https://another.example' })).toBe(false);
    expect(verifiedSessionMatches(sessionIdentity(saved), { ...saved, account: { ...saved.account, accountId: 'account-b' } })).toBe(false);
  });

  it('rejects offline, signed-out, and local connection results', () => {
    expect(verifiedSessionMatches(sessionIdentity(saved), { ...saved, offline: true })).toBe(false);
    expect(verifiedSessionMatches(sessionIdentity(saved), { ...saved, account: null })).toBe(false);
    expect(verifiedSessionMatches(sessionIdentity(saved), { mode: 'local' })).toBe(false);
    expect(verifiedSessionMatches(null, saved)).toBe(false);
  });
});

describe('launcher preference persistence', () => {
  it('recovers defaults from invalid or missing saved data', () => {
    for (const input of [undefined, null, false, 42, 'bad json', []]) {
      expect(sanitizePreferences(input, 'fr')).toEqual({
        language: 'fr', fps: 60, afterLaunch: 'keep', lite: false, frost: 75, christmas: true,
      });
    }
  });

  it('retains every supported setting from storage', () => {
    const saved = { language: 'en', fps: 30, afterLaunch: 'minimize', lite: true, frost: 42, christmas: false };
    expect(sanitizePreferences(saved, 'fr')).toEqual(saved);
    expect(sanitizePreferences({ afterLaunch: 'close' }, 'en').afterLaunch).toBe('close');
  });

  it('rejects unsupported enum values and string coercion', () => {
    expect(sanitizePreferences({ language: 'de', fps: '30', afterLaunch: 'quit', lite: 'true', outline: 'flash', frost: '50', christmas: 'no' }, 'en')).toEqual({
      language: 'en', fps: 60, afterLaunch: 'keep', lite: false, frost: 75, christmas: true,
    });
  });

  it('clamps frost to the valid percentage range and keeps zero', () => {
    expect(sanitizePreferences({ frost: -20 }).frost).toBe(0);
    expect(sanitizePreferences({ frost: 200 }).frost).toBe(100);
    expect(sanitizePreferences({ frost: 0 }).frost).toBe(0);
    expect(sanitizePreferences({ frost: 37.8 }).frost).toBe(38);
  });

  it('recovers the intended frost default from non-finite numbers', () => {
    for (const frost of [NaN, Infinity, -Infinity]) expect(sanitizePreferences({ frost }).frost).toBe(75);
  });

  it('discards unrelated saved properties', () => {
    expect(sanitizePreferences({ native: true, token: 'ignored', language: 'fr' })).not.toHaveProperty('native');
    expect(sanitizePreferences({ token: 'ignored' })).not.toHaveProperty('token');
  });
});
