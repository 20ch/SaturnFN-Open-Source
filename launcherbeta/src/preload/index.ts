import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { EVENT_CHANNEL, SATURN_METHODS } from '@shared/ipc';
import type { SaturnApi, SaturnEvent } from '@shared/types';
import { BETA_METHODS, type BetaApi } from '../shared/beta';

const api = {
  ...Object.fromEntries(SATURN_METHODS.map(method =>
    [method, (...args: unknown[]) => ipcRenderer.invoke(`saturn:${method}`, ...args)])),
  initialLanguage: process.argv.includes('--saturn-language=fr') ? 'fr' : 'en',
} as unknown as SaturnApi;

api.onEvent = listener => {
  const handler = (_event: IpcRendererEvent, event: SaturnEvent) => listener(event);
  ipcRenderer.on(EVENT_CHANNEL, handler);
  return () => ipcRenderer.removeListener(EVENT_CHANNEL, handler);
};

const beta = {
  native: true,
  ...Object.fromEntries(BETA_METHODS.map(method =>
    [method, (...args: unknown[]) => ipcRenderer.invoke(`beta:${method}`, ...args)])),
} as unknown as BetaApi;

contextBridge.exposeInMainWorld('saturn', api);
contextBridge.exposeInMainWorld('beta', beta);
