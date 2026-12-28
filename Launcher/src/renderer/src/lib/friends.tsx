import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Friend, FriendState, FriendsList } from '@shared/types';
import { saturn, sessionIdentity, useLauncher } from './launcher';

const RANK: Record<FriendState, number> = { playing: 0, game: 1, launcher: 2, offline: 3 };
/** In a match first, then in Fortnite, in the launcher, away; by name within each. */
export function sortFriends(friends: Friend[]): Friend[] {
  return [...friends].sort((a, b) => RANK[a.state] - RANK[b.state] || a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));
}
export const isOnline = (friend: Friend) => friend.state !== 'offline';
// The server pushes changes on the launcher's event stream; this only repairs a stream that was down.
const FALLBACK_REFRESH_MS = 60000;

export type FriendsContextValue = {
  /** null until the first answer for the signed-in account. */
  list: FriendsList | null;
  error: string | null;
  refresh(): Promise<void>;
  /** The player's pseudo as the server writes it, whatever case was typed. */
  add(displayName: string): Promise<{ result: 'requested' | 'accepted'; displayName: string }>;
  accept(accountId: string): Promise<void>;
  remove(accountId: string): Promise<void>;
};

const FriendsContext = createContext<FriendsContextValue | null>(null);
const message = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

/** The signed-in account's friends, read from the SaturnFN server and kept current by its "friends" signals. */
export function FriendsProvider({ children }: { children: ReactNode }) {
  const { state, sessionVerified } = useLauncher();
  const online = state?.online.mode === 'online' && !state.online.offline ? state.online : null;
  const identity = online && sessionVerified ? sessionIdentity(online) : null;
  const [entry, setEntry] = useState<{ identity: string; list: FriendsList } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(identity);
  current.current = identity;

  const refresh = useCallback(async () => {
    const asked = current.current;
    if (!saturn || !asked) return;
    try {
      const list = await saturn.friends();
      if (current.current !== asked) return;
      setEntry({ identity: asked, list }); setError(null);
    } catch (failure) {
      if (current.current === asked) setError(message(failure));
    }
  }, []);
  /** A change's answer is the new list: no second request. */
  const apply = useCallback(async <T extends FriendsList>(run: () => Promise<T>): Promise<T> => {
    const asked = current.current;
    if (!saturn || !asked) throw new Error('Connecte-toi à ton compte SaturnFN pour retrouver tes amis.');
    const list = await run();
    if (current.current === asked) { setEntry({ identity: asked, list }); setError(null); }
    return list;
  }, []);

  useEffect(() => {
    setError(null);
    if (!saturn || !identity) return;
    void refresh();
    const unsubscribe = saturn.onEvent(event => { if (event.type === 'friends') void refresh(); });
    const visible = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    const timer = setInterval(visible, FALLBACK_REFRESH_MS);
    window.addEventListener('focus', visible);
    return () => { unsubscribe(); clearInterval(timer); window.removeEventListener('focus', visible); };
  }, [identity, refresh]);

  const list = entry && entry.identity === identity ? entry.list : null;
  const value = useMemo<FriendsContextValue>(() => ({
    list, error: identity ? error : null, refresh,
    add: async typed => {
      const list = await apply(() => saturn!.addFriend(typed)), key = typed.trim().toLowerCase();
      const entry = [...list.friends, ...list.outgoing].find(other => other.displayName.toLowerCase() === key);
      return { result: list.result, displayName: entry?.displayName ?? typed.trim() };
    },
    accept: async accountId => { await apply(() => saturn!.acceptFriend(accountId)); },
    remove: async accountId => { await apply(() => saturn!.removeFriend(accountId)); },
  }), [list, error, identity, refresh, apply]);
  return <FriendsContext.Provider value={value}>{children}</FriendsContext.Provider>;
}

export function useFriends(): FriendsContextValue {
  const context = useContext(FriendsContext);
  if (!context) throw new Error('useFriends must be used inside FriendsProvider');
  return context;
}
