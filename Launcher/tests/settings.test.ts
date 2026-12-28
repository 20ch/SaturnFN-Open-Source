import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../src/main/settings';

const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'saturn-settings-')); dirs.push(dir); return join(dir, 'settings.json'); };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('missing or corrupt settings give the defaults', () => {
  const file = temp();
  expect(loadSettings(file)).toEqual(DEFAULT_SETTINGS);
  writeFileSync(file, '{bad');
  expect(loadSettings(file)).toEqual(DEFAULT_SETTINGS);
});

test('saving merges a patch, persists it and drops unknown or invalid values', () => {
  const file = temp();
  expect(saveSettings(file, { introSeen: true })).toEqual({ ...DEFAULT_SETTINGS, introSeen: true });
  expect(loadSettings(file)).toEqual({ ...DEFAULT_SETTINGS, introSeen: true });
  writeFileSync(file, JSON.stringify({ setupStep: 'nimporte', buildRoot: '/b', extra: 1 }));
  expect(loadSettings(file)).toEqual({ ...DEFAULT_SETTINGS, buildRoot: '/b' });
  saveSettings(file, { setupStep: 'done' });
  expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('extra');
});

test('language is saved, can follow macOS again and migrates old settings', () => {
  const file = temp();
  writeFileSync(file, JSON.stringify({ introSeen: true, setupStep: 'done', buildRoot: '/build' }));
  expect(loadSettings(file)).toMatchObject({ language: null, introSeen: true, setupStep: 'done', buildRoot: '/build' });
  saveSettings(file, { language: 'en' });
  expect(loadSettings(file).language).toBe('en');
  saveSettings(file, { introSeen: false });
  expect(loadSettings(file).language).toBe('en');
  saveSettings(file, { language: 'fr' });
  expect(loadSettings(file).language).toBe('fr');
  saveSettings(file, { language: null });
  expect(loadSettings(file).language).toBeNull();
  writeFileSync(file, JSON.stringify({ language: 'de' }));
  expect(loadSettings(file).language).toBeNull();
});

test('bubble wrap builds are opt-in, persist and reject non-boolean saved values', () => {
  const file = temp();
  writeFileSync(file, JSON.stringify({ buildRoot: '/build' }));
  expect(loadSettings(file).bubbleWrapBuilds).toBe(false);
  saveSettings(file, { bubbleWrapBuilds: true });
  saveSettings(file, { language: 'en' });
  expect(loadSettings(file).bubbleWrapBuilds).toBe(true);
  saveSettings(file, { bubbleWrapBuilds: false });
  expect(loadSettings(file).bubbleWrapBuilds).toBe(false);
  writeFileSync(file, JSON.stringify({ bubbleWrapBuilds: 'true' }));
  expect(loadSettings(file).bubbleWrapBuilds).toBe(false);
});

test('performance mode migrates old settings and persists both choices', () => {
  const file = temp();
  writeFileSync(file, JSON.stringify({ buildRoot: '/build' }));
  expect(loadSettings(file).performanceMode).toBe(false);
  saveSettings(file, { performanceMode: true });
  saveSettings(file, { language: 'en' });
  expect(loadSettings(file).performanceMode).toBe(true);
  expect(JSON.parse(readFileSync(file, 'utf8')).performanceMode).toBe(true);
  saveSettings(file, { performanceMode: false });
  expect(loadSettings(file).performanceMode).toBe(false);
});

test.each(['true', '1', 1, [], {}, null])('performance mode accepts only a boolean in saved settings: %j', value => {
  const file = temp();
  writeFileSync(file, JSON.stringify({ performanceMode: value }));
  expect(loadSettings(file).performanceMode).toBe(false);
});

test('pre-edit stays available for old settings and the choice to disable it persists', () => {
  const file = temp();
  writeFileSync(file, JSON.stringify({ buildRoot: '/build', resetOnRelease: true }));
  expect(loadSettings(file).disablePreEdit).toBe(false);
  saveSettings(file, { disablePreEdit: true });
  saveSettings(file, { language: 'en' });
  expect(loadSettings(file)).toMatchObject({ disablePreEdit: true, resetOnRelease: true });
  expect(JSON.parse(readFileSync(file, 'utf8')).disablePreEdit).toBe(true);
  saveSettings(file, { disablePreEdit: false });
  expect(loadSettings(file).disablePreEdit).toBe(false);
});

test.each(['true', '1', 1, [], {}, null])('disabling pre-edit accepts only a boolean in saved settings: %j', value => {
  const file = temp();
  writeFileSync(file, JSON.stringify({ disablePreEdit: value }));
  expect(loadSettings(file).disablePreEdit).toBe(false);
});

test('dual keybinds stay off for old settings and the choice persists', () => {
  const file = temp();
  writeFileSync(file, JSON.stringify({ buildRoot: '/build', disablePreEdit: true }));
  expect(loadSettings(file).dualKeybinds).toBe(false);
  saveSettings(file, { dualKeybinds: true });
  saveSettings(file, { language: 'en' });
  expect(loadSettings(file)).toMatchObject({ dualKeybinds: true, disablePreEdit: true });
  saveSettings(file, { dualKeybinds: false });
  expect(loadSettings(file).dualKeybinds).toBe(false);
});

test.each(['true', '1', 1, [], {}, null])('dual keybinds accept only a boolean in saved settings: %j', value => {
  const file = temp();
  writeFileSync(file, JSON.stringify({ dualKeybinds: value }));
  expect(loadSettings(file).dualKeybinds).toBe(false);
});

test('custom resolution persists and invalid or cleared values restore windowed mode', () => {
  const file = temp();
  saveSettings(file, { stretchedResolution: '1350x900' });
  expect(loadSettings(file).stretchedResolution).toBe('1350x900');
  for (const value of ['', '1920x0', '8000x1080', '1440x1080 -log'])
    expect(saveSettings(file, { stretchedResolution: value }).stretchedResolution).toBe('');
});
