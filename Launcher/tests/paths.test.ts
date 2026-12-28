import { join } from 'node:path';
import { expect, test } from 'vitest';
import { resolvePaths } from '../src/main/paths';

test('the repo engine is the folder above the launcher', () => {
  const paths = resolvePaths({ userData: '/u', appPath: '/r/Launcher', resourcesPath: '/res', engineMode: 'repo', home: '/h' });
  expect(paths).toMatchObject({ engineRoot: '/r', engineIsRepo: true, saved: '/r/Saved/Lobby',
    settingsFile: '/u/settings.json', sessionFile: '/u/session.bin', launcherLog: '/u/launcher.log', downloads: '/u/downloads',
    bundledEngineZip: '/res/engine.zip', bundledBubbleWrapDir: '/r/Launcher/resources/bubble-wrap',
    defaultInstallDir: '/h/SaturnFN' });
});

test('an installed launcher keeps its engine in userData', () => {
  const paths = resolvePaths({ userData: '/u', appPath: '/Applications/SaturnFN.app/Contents/Resources/app.asar', resourcesPath: '/res', isPackaged: true });
  expect(paths.engineRoot).toBe(join('/u', 'engine'));
  expect(paths.engineIsRepo).toBe(false);
  expect(paths.saved).toBe('/u/engine/Saved/Lobby');
  expect(paths.bundledBubbleWrapDir).toBe('/res/bubble-wrap');
});
