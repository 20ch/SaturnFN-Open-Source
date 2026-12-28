import { BrowserWindow, dialog, ipcMain } from 'electron';
import { translate } from '@shared/i18n';
import { SATURN_METHODS } from '@shared/ipc';
import type { Language, SaturnApi } from '@shared/types';
import type { ControllerApi } from './controller';

/** Maps the player API to the controller; native folder pickers live here (Electron only). */
export function registerIpc(controller: ControllerApi & { language(): Language }, window: () => BrowserWindow | null,
  launcherUpdates: Pick<SaturnApi, 'checkLauncherUpdate' | 'downloadLauncherUpdate' | 'installLauncherUpdate'>): void {
  const pick = async (title: string) => {
    const owner = window();
    const options = { title: translate(controller.language(), title), properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> };
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  };
  const electronOnly = {
    // The updater also has getState/startPolling at runtime. Only expose its three IPC actions;
    // spreading it would replace the launcher's getState with the updater's unrelated state.
    checkLauncherUpdate: () => launcherUpdates.checkLauncherUpdate(),
    downloadLauncherUpdate: () => launcherUpdates.downloadLauncherUpdate(),
    installLauncherUpdate: () => launcherUpdates.installLauncherUpdate(),
    pickBuildFolder: () => pick('Choisis le dossier du build 13.40'),
    pickInstallDir: () => pick('Choisis où installer le jeu'),
  };
  for (const method of SATURN_METHODS) {
    const handler = (method in electronOnly ? electronOnly[method as keyof typeof electronOnly] : controller[method as keyof ControllerApi]) as (...args: unknown[]) => unknown;
    ipcMain.handle(`saturn:${method}`, (_event, ...args) => handler(...args));
  }
}
