import { expect, test } from 'vitest';
import type { LauncherState, SetupStep } from '@shared/types';
import { launcherScreen } from '@/lib/screens';
import { DEFAULT_SETTINGS } from '../src/main/settings';

const state = (step: SetupStep = 'done', signedIn = true): LauncherState => ({
  settings: { ...DEFAULT_SETTINGS, introSeen: true, setupStep: step }, language: 'en', fortForge: { status: 'loading' },
  online: { mode: 'online', server: 'https://saturnfn.example.com', offline: false,
    account: signedIn ? { accountId: 'a'.repeat(32), username: 'Nova', displayName: 'Nova' } : null },
  manifest: { status: 'unconfigured', error: '' }, defaultInstallDir: '/game',
  launcherUpdate: { currentVersion: '1.1.0', available: null, status: 'idle', error: null },
  system: { arch: 'arm64', rosettaNeeded: true, rosettaInstalled: true, macosVersion: '26' },
  engine: { root: '/engine', version: '1', isRepo: false, updateAvailable: null },
});

test('a player signs in before opening an installed game', () => {
  expect(launcherScreen(state('done', false))).toBe('login');
  expect(launcherScreen(state('done', true))).toBe('launcher');
});

test('expired sessions cannot bypass sign-in through saved setup progress', () => {
  for (const step of ['checks', 'build', 'prepare'] as const) {
    expect(launcherScreen(state(step, false))).toBe('login');
    expect(launcherScreen(state(step, true))).toBe('setup');
  }
  expect(launcherScreen(state('pseudo', false))).toBe('setup');
});

test('missing server configuration never falls back to creating a local player', () => {
  const value = state('pseudo', false);
  value.online = { mode: 'local' };
  expect(launcherScreen(value)).toBe('unconfigured');
});

test('loading and first-run introduction still precede account setup', () => {
  expect(launcherScreen(null)).toBe('loading');
  const value = state('pseudo', false);
  value.settings.introSeen = false;
  expect(launcherScreen(value)).toBe('intro');
});
