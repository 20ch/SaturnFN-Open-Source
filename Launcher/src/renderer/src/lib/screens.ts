import type { LauncherState } from '@shared/types';

/** Keep saved setup progress, but always require a SaturnFN account before continuing it. */
export function launcherScreen(state: LauncherState | null) {
  if (!state) return 'loading';
  if (state.online.mode !== 'online') return 'unconfigured';
  if (!state.settings.introSeen) return 'intro';
  if (!state.online.account && state.settings.setupStep !== 'pseudo') return 'login';
  return state.settings.setupStep !== 'done' ? 'setup' : 'launcher';
}
