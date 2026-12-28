import { beforeEach, expect, test, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { SATURN_METHODS } from '@shared/ipc';
import { normalizePreferredItemSlots } from '@shared/preferred-item-slots';
import type { Language, LauncherState, LauncherUpdateState } from '@shared/types';
import type { ControllerApi } from '../src/main/controller';
import { registerIpc } from '../src/main/ipc';

const electron = vi.hoisted(() => ({
  ipcMain: { handle: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock('electron', () => electron);
beforeEach(() => { vi.clearAllMocks(); });

function setup(language: Language = 'fr', owner: BrowserWindow | null = null) {
  const launcherUpdate: LauncherUpdateState = { currentVersion: '1.1.0', available: null, status: 'idle', error: null };
  const state: LauncherState = {
    settings: { introSeen: true, setupStep: 'done', buildRoot: '/game', installDir: '/game', lastLaunchedBuildRoot: null, language, bubbleWrapBuilds: false, performanceMode: false, stretchedResolution: '', resetOnRelease: false, disablePreEdit: false, dualKeybinds: false, preferredItemSlots: normalizePreferredItemSlots(null) },
    manifest: { status: 'unconfigured', error: '' }, fortForge: { status: 'loading' },
    system: { arch: 'arm64', rosettaNeeded: false, rosettaInstalled: true, macosVersion: '26' },
    launcherUpdate,
    engine: { root: '/engine', version: '1', isRepo: false, updateAvailable: null },
    online: { mode: 'online', server: 'https://saturnfn.example.com', account: null, offline: false },
    defaultInstallDir: '/game', language,
  };
  const controller = {
    ...Object.fromEntries(SATURN_METHODS.map(method => [method, vi.fn()])),
    getState: vi.fn(async () => state),
    language: vi.fn(() => language),
  } as unknown as ControllerApi & { language(): Language };
  // Production passes the complete updater, whose extra getState returns a different shape.
  const updater = {
    getState: vi.fn(() => launcherUpdate),
    startPolling: vi.fn(() => vi.fn()),
    checkLauncherUpdate: vi.fn(async () => launcherUpdate),
    downloadLauncherUpdate: vi.fn(async () => {}),
    installLauncherUpdate: vi.fn(async () => {}),
  };
  registerIpc(controller, () => owner, updater);
  const invoke = (method: string, ...args: unknown[]) => {
    const call = electron.ipcMain.handle.mock.calls.find(([channel]) => channel === `saturn:${method}`);
    if (!call) throw new Error(`Missing IPC handler: ${method}`);
    return call[1]({}, ...args);
  };
  return { controller, updater, state, launcherUpdate, invoke };
}

test('getState always returns the controller state when the complete updater also has getState', async () => {
  const { controller, updater, state, invoke } = setup();
  expect(await invoke('getState')).toBe(state);
  expect(controller.getState).toHaveBeenCalledExactlyOnceWith();
  expect(updater.getState).not.toHaveBeenCalled();
  expect(updater.startPolling).not.toHaveBeenCalled();
  expect(electron.ipcMain.handle.mock.calls.map(([channel]) => channel)).toEqual(SATURN_METHODS.map(method => `saturn:${method}`));
});

test('performance updates reach the controller and its failures stay visible to the caller', async () => {
  const { controller, invoke } = setup();
  const failure = new Error('Quitte Fortnite pour modifier le mode Potato.');
  vi.mocked(controller.updateSettings).mockRejectedValueOnce(failure);
  await expect(invoke('updateSettings', { performanceMode: true })).rejects.toBe(failure);
  expect(controller.updateSettings).toHaveBeenCalledExactlyOnceWith({ performanceMode: true });
});

test.each(['checkLauncherUpdate', 'downloadLauncherUpdate', 'installLauncherUpdate'] as const)(
  '%s delegates to its explicit updater method', async method => {
    const { updater, launcherUpdate, invoke } = setup();
    expect(await invoke(method)).toBe(method === 'checkLauncherUpdate' ? launcherUpdate : undefined);
    expect(updater[method]).toHaveBeenCalledExactlyOnceWith();
    expect(updater.getState).not.toHaveBeenCalled();
    expect(updater.startPolling).not.toHaveBeenCalled();
  },
);

test('folder pickers keep the owner and translate their titles using the controller language', async () => {
  const owner = {} as BrowserWindow;
  const { invoke } = setup('en', owner);
  electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/chosen-build'] });
  expect(await invoke('pickBuildFolder')).toBe('/chosen-build');
  expect(electron.dialog.showOpenDialog).toHaveBeenLastCalledWith(owner, {
    title: 'Choose the 13.40 build folder', properties: ['openDirectory', 'createDirectory'],
  });
  electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
  expect(await invoke('pickInstallDir')).toBeNull();
  expect(electron.dialog.showOpenDialog).toHaveBeenLastCalledWith(owner, {
    title: 'Choose where to install the game', properties: ['openDirectory', 'createDirectory'],
  });
});

test('a folder picker can run without a window and returns null for an empty selection', async () => {
  const { invoke } = setup();
  electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [] });
  expect(await invoke('pickBuildFolder')).toBeNull();
  expect(electron.dialog.showOpenDialog).toHaveBeenLastCalledWith({
    title: 'Choisis le dossier du build 13.40', properties: ['openDirectory', 'createDirectory'],
  });
});
