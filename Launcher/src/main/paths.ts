import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type LauncherPaths = { userData: string; settingsFile: string; sessionFile: string; launcherLog: string; engineRoot: string;
  engineIsRepo: boolean; saved: string; downloads: string; bundledEngineZip: string; bundledBubbleWrapDir: string;
  defaultInstallDir: string };

/** SATURN_ENGINE=repo runs this repo's own engine (development); otherwise the installed one in userData. */
export function resolvePaths(input: { userData: string; appPath: string; resourcesPath: string; isPackaged?: boolean; engineMode?: string; home?: string }): LauncherPaths {
  const engineIsRepo = input.engineMode === 'repo';
  const engineRoot = engineIsRepo ? resolve(input.appPath, '..') : join(input.userData, 'engine');
  return {
    userData: input.userData,
    settingsFile: join(input.userData, 'settings.json'),
    sessionFile: join(input.userData, 'session.bin'),
    launcherLog: join(input.userData, 'launcher.log'),
    engineRoot,
    engineIsRepo,
    saved: join(engineRoot, 'Saved/Lobby'),
    downloads: join(input.userData, 'downloads'),
    bundledEngineZip: join(input.resourcesPath, 'engine.zip'),
    bundledBubbleWrapDir: join(input.isPackaged ? input.resourcesPath : join(input.appPath, 'resources'), 'bubble-wrap'),    defaultInstallDir: join(input.home ?? homedir(), 'SaturnFN'),
  };
}
