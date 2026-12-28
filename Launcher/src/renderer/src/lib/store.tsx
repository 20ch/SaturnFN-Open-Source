import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { systemLanguage } from '@shared/i18n';
import type { GameStatus, Language, LauncherState, TaskKind, TaskProgress } from '@shared/types';
import { errorMessage, saturn } from './api';

type Store = { state: LauncherState | null; language: Language; loadError: string | null; game: GameStatus; progress: Partial<Record<TaskKind, TaskProgress>>; refresh(): Promise<void> };
const LauncherContext = createContext<Store | null>(null);
const INITIAL_GAME: GameStatus = { backend: 'stopped', client: 'stopped', match: 'idle', launching: false, lastLine: null, error: null };

export function LauncherProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LauncherState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [game, setGame] = useState<GameStatus>(INITIAL_GAME);
  const [progress, setProgress] = useState<Partial<Record<TaskKind, TaskProgress>>>({});
  useEffect(() => {
    const off = saturn.onEvent(event => {
      if (event.type === 'state') { setState(event.state); setLoadError(null); }
      else if (event.type === 'game') setGame(event.status);
      else if (event.type === 'progress') setProgress(current => ({ ...current, [event.progress.task]: event.progress }));
    });
    void saturn.getState().then(setState).catch(failure => setLoadError(errorMessage(failure)));
    void saturn.gameStatus().then(setGame).catch(() => {});
    return off;
  }, []);
  const refresh = useCallback(async () => {
    setLoadError(null);
    try { setState(await saturn.getState()); }
    catch (failure) { setLoadError(errorMessage(failure)); }
  }, []);
  // The preload already knows the saved language, before getState finishes initializing the engine.
  const language = state?.language ?? saturn.initialLanguage ?? systemLanguage(navigator.language);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  const value = useMemo(() => ({ state, language, loadError, game, progress, refresh }), [state, language, loadError, game, progress, refresh]);
  return <LauncherContext.Provider value={value}>{children}</LauncherContext.Provider>;
}

export function useLauncher(): Store {
  const store = useContext(LauncherContext);
  if (!store) throw new Error('useLauncher must be used inside LauncherProvider');
  return store;
}
