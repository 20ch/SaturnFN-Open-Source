import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AccountSummary, GameStatus, LauncherState, NewsItem, OnlineState, SaturnApi, SaturnEvent, TaskKind, TaskProgress } from '@shared/types';
import { missingBuild } from './missing-build';
import type { BetaApi } from '../../../shared/beta';

declare global {
  interface Window {
    saturn?: SaturnApi;
    beta?: BetaApi;
  }
}

/** Browser preview deliberately has no mock connection to the native launcher. */
export const saturn: SaturnApi | null = typeof window === 'undefined' ? null : window.saturn ?? null;

export type LauncherContextValue = {
  state: LauncherState | null;
  game: GameStatus | null;
  progress: Partial<Record<TaskKind, TaskProgress>>;
  account: AccountSummary | null;
  news: NewsItem[];
  /** True only after this window has checked the current saved session. */
  sessionVerified: boolean;
  buildMissing?: boolean;
  native: boolean;
  loading: boolean;
  error: string | null;
  refresh(): Promise<void>;
};

const LauncherContext = createContext<LauncherContextValue | null>(null);

function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

function profileKey(state: LauncherState): string | null {
  if (state.online.mode === 'local') return `local:${state.language}`;
  return state.online.account ? `${state.online.server}:${state.online.account.accountId}:${state.language}` : null;
}

export function sessionIdentity(online: OnlineState): string | null {
  return online.mode === 'online' && online.account ? JSON.stringify([online.server, online.account.accountId]) : null;
}

export function verifiedSessionMatches(identity: string | null, checked: OnlineState): boolean {
  return identity !== null && checked.mode === 'online' && !checked.offline && sessionIdentity(checked) === identity;
}

export function LauncherProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LauncherState | null>(null);
  const [game, setGame] = useState<GameStatus | null>(null);
  const [progress, setProgress] = useState<Partial<Record<TaskKind, TaskProgress>>>({});
  const [accountProfile, setAccountProfile] = useState<{ key: string; account: AccountSummary } | null>(null);
  const [news, setNews] = useState<NewsItem[]>([]);
  const [sessionVerified, setSessionVerified] = useState(false);
  const [loading, setLoading] = useState(Boolean(saturn));
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const mounted = useRef(false);
  const latestState = useRef<LauncherState | null>(null);
  const latestGame = useRef<GameStatus | null>(null);
  const stateEventRevision = useRef(0);
  const gameEventRevision = useRef(0);
  const refreshRevision = useRef(0);
  const profileRevision = useRef(0);
  const activeProfileKey = useRef<string | null>(null);
  const pendingProfile = useRef<Promise<void> | null>(null);
  const currentSessionKey = useRef<string | null>(null);
  const checkedSessionKey = useRef<string | null>(null);
  const sessionRevision = useRef(0);
  const pendingSession = useRef<{ key: string; promise: Promise<void> } | null>(null);

  const verifySession = useCallback((nextState: LauncherState, force = false): Promise<void> => {
    const key = sessionIdentity(nextState.online);
    if (key !== currentSessionKey.current) {
      currentSessionKey.current = key;
      sessionRevision.current += 1;
      checkedSessionKey.current = null;
      pendingSession.current = null;
      setSessionVerified(false);
      setVerificationError(null);
    }
    if (!saturn || key === null) {
      setSessionVerified(false);
      return Promise.resolve();
    }
    if (nextState.online.mode === 'online' && nextState.online.offline) setSessionVerified(false);
    if (pendingSession.current?.key === key) return pendingSession.current.promise;
    if (!force && checkedSessionKey.current === key) return Promise.resolve();
    // Set this before calling checkConnection: it emits state itself, which must
    // never recursively start another check for the same session.
    checkedSessionKey.current = key;
    const revision = ++sessionRevision.current;
    setVerificationError(null);
    const request = Promise.resolve().then(() => saturn.checkConnection()).then(checked => {
      if (!mounted.current || revision !== sessionRevision.current || key !== currentSessionKey.current) return;
      // A later state event can already have marked this account offline.
      setSessionVerified(verifiedSessionMatches(key, checked)
        && latestState.current !== null && verifiedSessionMatches(key, latestState.current.online));
    }).catch(failure => {
      if (!mounted.current || revision !== sessionRevision.current) return;
      setSessionVerified(false);
      setVerificationError(message(failure));
    }).finally(() => {
      if (revision === sessionRevision.current) pendingSession.current = null;
    });
    pendingSession.current = { key, promise: request };
    return request;
  }, []);

  const loadProfile = useCallback((nextState: LauncherState, force = false): Promise<void> => {
    const key = profileKey(nextState);
    if (!saturn || key === null) {
      profileRevision.current += 1;
      activeProfileKey.current = null;
      pendingProfile.current = null;
      setAccountProfile(null);
      setNews([]);
      setProfileError(null);
      return Promise.resolve();
    }
    if (!force && activeProfileKey.current === key) return pendingProfile.current ?? Promise.resolve();

    const changedAccount = activeProfileKey.current?.split(':').slice(0, -1).join(':') !== key.split(':').slice(0, -1).join(':');
    activeProfileKey.current = key;
    const revision = ++profileRevision.current;
    if (changedAccount) {
      setAccountProfile(null);
      setNews([]);
    }
    const request = Promise.allSettled([
      Promise.resolve().then(() => saturn.accountSummary()),
      Promise.resolve().then(() => saturn.news()),
    ]).then(([accountResult, newsResult]) => {
      if (!mounted.current || revision !== profileRevision.current) return;
      setAccountProfile(accountResult.status === 'fulfilled' ? { key, account: accountResult.value } : null);
      setNews(newsResult.status === 'fulfilled' ? newsResult.value : []);
      const failures = [accountResult, newsResult].flatMap(result => result.status === 'rejected' ? [message(result.reason)] : []);
      setProfileError(failures.length ? failures.join(' · ') : null);
    }).finally(() => {
      if (revision === profileRevision.current) pendingProfile.current = null;
    });
    pendingProfile.current = request;
    return request;
  }, []);

  const refresh = useCallback(async () => {
    if (!saturn) return;
    const revision = ++refreshRevision.current;
    const stateRevision = stateEventRevision.current;
    const gameRevision = gameEventRevision.current;
    setLoading(true);
    setConnectionError(null);
    const [stateResult, gameResult] = await Promise.allSettled([
      Promise.resolve().then(() => saturn.getState()),
      Promise.resolve().then(() => saturn.gameStatus()),
    ]);
    if (!mounted.current || revision !== refreshRevision.current) return;
    if (stateResult.status === 'fulfilled' && stateRevision === stateEventRevision.current) {
      latestState.current = stateResult.value;
      setState(stateResult.value);
    }
    if (gameResult.status === 'fulfilled' && gameRevision === gameEventRevision.current) {
      latestGame.current = gameResult.value;
      setGame(gameResult.value);
    }
    const failures = [stateResult, gameResult].flatMap(result => result.status === 'rejected' ? [message(result.reason)] : []);
    setConnectionError(failures.length ? failures.join(' · ') : null);
    // A newer state event may have arrived while getState was pending.
    if (latestState.current) await Promise.all([loadProfile(latestState.current, true), verifySession(latestState.current, true)]);
    if (mounted.current && revision === refreshRevision.current) setLoading(false);
  }, [loadProfile, verifySession]);

  useEffect(() => {
    mounted.current = true;
    if (!saturn) return () => { mounted.current = false; };
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = saturn.onEvent((event: SaturnEvent) => {
        if (!mounted.current) return;
        if (event.type === 'state') {
          stateEventRevision.current += 1;
          latestState.current = event.state;
          setState(event.state);
          void loadProfile(event.state);
          void verifySession(event.state);
        } else if (event.type === 'game') {
          gameEventRevision.current += 1;
          const clientChanged = latestGame.current !== null && latestGame.current.client !== event.status.client;
          latestGame.current = event.status;
          setGame(event.status);
          // Polling emits this event every two seconds. Refresh the profile only
          // when a client starts/stops, so finished matches can update it.
          if (clientChanged && latestState.current) void loadProfile(latestState.current, true);
        } else if (event.type === 'progress') {
          setProgress(current => ({ ...current, [event.progress.task]: event.progress }));
        }
      });
      setSubscriptionError(null);
    } catch (failure) {
      setSubscriptionError(message(failure));
    }
    const refreshProfile = () => {
      if (document.visibilityState === 'hidden' || !latestState.current || pendingProfile.current) return;
      void loadProfile(latestState.current, true);
    };
    window.addEventListener('focus', refreshProfile);
    document.addEventListener('visibilitychange', refreshProfile);
    void refresh();
    return () => {
      mounted.current = false;
      refreshRevision.current += 1;
      profileRevision.current += 1;
      sessionRevision.current += 1;
      pendingSession.current = null;
      checkedSessionKey.current = null;
      window.removeEventListener('focus', refreshProfile);
      document.removeEventListener('visibilitychange', refreshProfile);
      unsubscribe?.();
    };
  }, [loadProfile, refresh, verifySession]);

  // Keep the saved path: an external drive can come back on the next focus.
  const root = state?.settings.buildRoot;
  const [missingRoot, setMissingRoot] = useState<string | null>(null);
  useEffect(() => {
    if (!saturn || !root) { setMissingRoot(null); return; }
    let revision = 0;
    const check = async () => {
      const request = ++revision;
      const missing = await missingBuild(root, saturn.validateBuild);
      if (request === revision) setMissingRoot(missing ? root : null);
    };
    void check();
    window.addEventListener('focus', check);
    return () => { ++revision; window.removeEventListener('focus', check); };
  }, [root, progress.download?.state, progress.extract?.state, game?.client]);
  const buildMissing = !!root && missingRoot === root;

  // A render may already have the new session while a previous request finishes.
  // Never expose one account's outfit or verified status under another identity.
  const account = state && accountProfile?.key === profileKey(state) ? accountProfile.account : null;
  const verified = sessionVerified && state !== null && verifiedSessionMatches(checkedSessionKey.current, state.online);
  const error = [connectionError, subscriptionError, profileError, verificationError].filter(Boolean).join(' · ') || null;
  const value = useMemo<LauncherContextValue>(() => ({ state, game, progress, account, news, buildMissing, sessionVerified: verified, native: Boolean(saturn), loading, error, refresh }),
    [state, game, progress, account, news, buildMissing, verified, loading, error, refresh]);

  return <LauncherContext.Provider value={value}>{children}</LauncherContext.Provider>;
}

export function useLauncher(): LauncherContextValue {
  const context = useContext(LauncherContext);
  if (!context) throw new Error('useLauncher must be used inside LauncherProvider');
  return context;
}
