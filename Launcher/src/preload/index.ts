import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { EVENT_CHANNEL, SATURN_METHODS } from '@shared/ipc';
import { BETA_METHODS, type BetaApi } from '@shared/beta';
import type { SaturnApi, SaturnEvent } from '@shared/types';

const initialLanguage = process.argv.includes('--saturn-language=fr') ? 'fr' : process.argv.includes('--saturn-language=en') ? 'en' : undefined;

const api = {
  ...Object.fromEntries(SATURN_METHODS.map(method =>
    [method, (...args: unknown[]) => ipcRenderer.invoke(`saturn:${method}`, ...args)])),
  initialLanguage,
} as unknown as SaturnApi;
api.onEvent = listener => {
  const handler = (_event: IpcRendererEvent, event: SaturnEvent) => listener(event);
  ipcRenderer.on(EVENT_CHANNEL, handler);
  return () => { ipcRenderer.removeListener(EVENT_CHANNEL, handler); };
};

contextBridge.exposeInMainWorld('saturn', api);

const desktop = {
  native: true,
  ...Object.fromEntries(BETA_METHODS.map(method =>
    [method, (...args: unknown[]) => ipcRenderer.invoke(`beta:${method}`, ...args)])),
} as unknown as BetaApi;

contextBridge.exposeInMainWorld('beta', desktop);
