import { afterEach, expect, test, vi } from 'vitest';
import type { SaturnApi } from '@shared/types';

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
}));
vi.mock('electron', () => electron);
const argv = process.argv;
afterEach(() => { process.argv = argv; vi.clearAllMocks(); vi.resetModules(); });

test.each(['fr', 'en'] as const)('the preload provides %s synchronously for the loading screen', async language => {
  process.argv = [...argv, `--saturn-language=${language}`];
  await import('../src/preload/index');
  const [name, api] = electron.contextBridge.exposeInMainWorld.mock.calls[0] as [string, SaturnApi];
  expect(name).toBe('saturn');
  expect(api.initialLanguage).toBe(language);
  for (const retired of ['twoMacTest', 'setTwoMacTest', 'readLog', 'openDataFolder']) expect(api).not.toHaveProperty(retired);
  api.getState();
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith('saturn:getState');
});

test('an invalid bootstrap language leaves the renderer free to use its system fallback', async () => {
  process.argv = [...argv, '--saturn-language=de'];
  await import('../src/preload/index');
  const api = electron.contextBridge.exposeInMainWorld.mock.calls[0][1] as SaturnApi;
  expect(api.initialLanguage).toBeUndefined();
});
