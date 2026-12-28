import type { SaturnApi } from '@shared/types';
import { createMockApi } from './mock';

const params = new URLSearchParams(window.location.search);
/** In Electron the preload provides window.saturn; in a browser (npm run dev:web) a mock SaturnFN server stands in, ?mock=new|ready,
 *  &lang=fr|en for a chosen language. */
export const isMock = !window.saturn;
export const saturn: SaturnApi = window.saturn ?? createMockApi(params.get('mock') === 'new' ? 'new' : 'ready', { partial: params.has('partial'),
  updates: params.has('updates'), offline: params.has('offline'),
  language: params.get('lang') === 'en' ? 'en' : params.get('lang') === 'fr' ? 'fr' : null });

/** Errors from ipcRenderer.invoke carry an Electron prefix; keep the main process's own sentence. */
export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}
