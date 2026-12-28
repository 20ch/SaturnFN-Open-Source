import { join } from 'node:path';
import type { GameStatus } from '@shared/types';
import type { AfterLaunch } from '../shared/beta';

export function betaStorage(appData: string, home: string) {
  return { userData: join(appData, 'SaturnFNBeta'), defaultInstallDir: join(home, 'SaturnFNBeta') };
}

export function parseAfterLaunch(value: unknown): AfterLaunch {
  if (value !== 'keep' && value !== 'minimize' && value !== 'close') throw new Error('Action après lancement invalide.');
  return value;
}

type GameActivity = Pick<GameStatus, 'client' | 'launching' | 'match'>;
type WindowPort = { hide(): void; minimize(): void; show(): void; isMinimized(): boolean; restore(): void; focus(): void };
const active = (game: GameActivity) => game.client === 'running' || game.launching || game.match !== 'idle';

/** The process must keep its matchmaking agent alive while a game or host runs. */
export function createBetaLifecycle(deps: {
  window(): WindowPort | null;
  afterLaunch(): AfterLaunch;
  gameStatus(): Promise<GameActivity>;
  closeIdle(): void;
}) {
  let awaitingLaunch = false;
  let restoreWhenIdle = false;
  let closing: Promise<void> | null = null;

  return {
    observe(game: GameActivity) {
      const window = deps.window();
      if (game.launching) awaitingLaunch = true;
      if (awaitingLaunch && !game.launching) {
        awaitingLaunch = false;
        if (game.client === 'running' && deps.afterLaunch() !== 'keep') {
          restoreWhenIdle = true;
          if (deps.afterLaunch() === 'close') window?.hide();
          else window?.minimize();
        }
      }
      if (!active(game) && restoreWhenIdle) {
        restoreWhenIdle = false;
        window?.show();
        if (window?.isMinimized()) window.restore();
        window?.focus();
      }
    },
    close() {
      // Multiple native/renderer close requests share the same preflight.
      closing ??= (async () => {
        if (active(await deps.gameStatus())) {
          restoreWhenIdle = true;
          deps.window()?.hide();
        } else deps.closeIdle();
      })().finally(() => { closing = null; });
      return closing;
    },
  };
}
