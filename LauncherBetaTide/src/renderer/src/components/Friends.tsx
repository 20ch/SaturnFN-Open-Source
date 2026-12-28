import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { translate } from '@shared/i18n';
import type { Friend, FriendRequest } from '@shared/types';
import { errorText } from '@/lib/actions';
import { isOnline, sortFriends, useFriends } from '@/lib/friends';
import { usePreferences } from '@/lib/preferences';
import { AddFriendIcon, CheckIcon, CloseIcon, RefreshIcon, RemoveFriendIcon } from '../icons';
import { Button, IconButton, Portrait, cx } from '../ui';

type T = (fr: string, en: string) => string;

export function friendStatus(friend: Friend, t: T) {
  if (friend.state === 'playing') return friend.activity || t('En partie', 'In a match');
  if (friend.state === 'game') return friend.activity || t('Dans Fortnite', 'In Fortnite');
  if (friend.state === 'launcher') return t('Sur le launcher', 'In the launcher');
  return t('Hors ligne', 'Offline');
}

/** Liner's queue panel, holding your friends: who is in a match, in Fortnite, in the launcher, then everyone away. */
export function FriendsSheet({ open, onClose }: { open: boolean; onClose(): void }) {
  const { t, preferences } = usePreferences();
  const { list, error, refresh, add, accept, remove } = useFriends();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const friends = list ? sortFriends(list.friends) : [];
  const online = friends.filter(isOnline), away = friends.filter(friend => !isOnline(friend));
  const incoming = list?.incoming ?? [], outgoing = list?.outgoing ?? [];

  useEffect(() => {
    if (!open) { setFeedback(null); setConfirming(null); return; }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  async function run(key: string, task: () => Promise<string | void>) {
    setBusy(key); setFeedback(null);
    try { const text = await task(); if (text) setFeedback({ tone: 'success', text }); }
    catch (failure) { setFeedback({ tone: 'error', text: translate(preferences.language, errorText(failure)) }); }
    finally {
      setBusy(null);
      // The row that held the focused button may be gone: keep the keyboard in the panel.
      requestAnimationFrame(() => { if (panel.current && !panel.current.contains(document.activeElement)) field.current?.focus(); });
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const typed = name.trim();
    if (!typed || busy) return;
    void run('add', async () => {
      const { result, displayName } = await add(typed);
      setName('');
      return result === 'accepted' ? t(`${displayName} est maintenant ton ami.`, `${displayName} is now your friend.`) : t(`Demande envoyée à ${displayName}.`, `Request sent to ${displayName}.`);
    });
  }

  const friendRow = (friend: Friend) => <li key={friend.accountId} className="friend" data-state={friend.state}>
    <Portrait template={friend.character} name={friend.displayName} className="friend-face" />
    <div className="friend-copy"><strong>{friend.displayName}</strong>
      <span>{confirming === friend.accountId ? t('Retirer de tes amis ?', 'Remove from your friends?') : friendStatus(friend, t)}</span></div>
    {confirming === friend.accountId
      ? <div className="friend-actions is-open">
          <Button variant="danger" disabled={busy !== null} onClick={() => void run(friend.accountId, async () => { await remove(friend.accountId); setConfirming(null); })}>{t('Retirer', 'Remove')}</Button>
          <Button variant="ghost" onClick={() => setConfirming(null)}>{t('Garder', 'Keep')}</Button>
        </div>
      : <div className="friend-actions"><IconButton tip={t(`Retirer ${friend.displayName}`, `Remove ${friend.displayName}`)} tipSide="left" variant="ghost" onClick={() => setConfirming(friend.accountId)}><RemoveFriendIcon /></IconButton></div>}
  </li>;
  const requestRow = (request: FriendRequest, received: boolean) => <li key={request.accountId} className="friend" data-state="request">
    <Portrait name={request.displayName} src={null} className="friend-face" />
    <div className="friend-copy"><strong>{request.displayName}</strong><span>{received ? t('Veut être ton ami', 'Wants to be your friend') : t('Pas encore répondu', 'No answer yet')}</span></div>
    <div className="friend-actions is-open">{received ? <>
      <IconButton tip={t(`Accepter ${request.displayName}`, `Accept ${request.displayName}`)} tipSide="left" className="accept" disabled={busy !== null}
        onClick={() => void run(request.accountId, async () => { await accept(request.accountId); return t(`${request.displayName} est maintenant ton ami.`, `${request.displayName} is now your friend.`); })}><CheckIcon /></IconButton>
      <IconButton tip={t(`Refuser ${request.displayName}`, `Decline ${request.displayName}`)} tipSide="left" variant="ghost" disabled={busy !== null} onClick={() => void run(request.accountId, () => remove(request.accountId))}><CloseIcon /></IconButton>
    </> : <Button variant="ghost" disabled={busy !== null} onClick={() => void run(request.accountId, () => remove(request.accountId))}>{t('Annuler', 'Cancel')}</Button>}</div>
  </li>;
  const group = (title: string, rows: ReactNode[]) => rows.length > 0 && <section className="sheet-group"><h3>{title}</h3><ul>{rows}</ul></section>;

  return <aside ref={panel} className="sheet" aria-label={t('Amis', 'Friends')} inert={!open} aria-hidden={!open}>
    <header className="sheet-head">
      <div><h2>{t('Amis', 'Friends')}</h2><p>{list ? t(`${online.length} en ligne sur ${friends.length}`, `${online.length} of ${friends.length} online`) : t('Chargement…', 'Loading…')}</p></div>
      <IconButton tip={t('Fermer', 'Close')} tipSide="left" variant="ghost" onClick={onClose}><CloseIcon /></IconButton>
    </header>
    <form className="sheet-add" onSubmit={submit}>
      <label className="search"><AddFriendIcon />
        <input ref={field} value={name} onChange={event => setName(event.target.value)} maxLength={16} spellCheck={false} autoComplete="off"
          placeholder={t('Pseudo d’un joueur', 'A player’s name')} aria-label={t('Pseudo du joueur à ajouter', 'Name of the player to add')} /></label>
      <Button type="submit" disabled={!name.trim() || busy !== null}>{t('Ajouter', 'Add')}</Button>
    </form>
    {feedback && <p className={cx('sheet-feedback', `is-${feedback.tone}`)} role={feedback.tone === 'error' ? 'alert' : 'status'}>{feedback.text}</p>}
    <div className="sheet-scroll">
      {!list ? <div className="sheet-empty">{error
        ? <><p>{translate(preferences.language, error)}</p><Button variant="ghost" onClick={() => void refresh()}><RefreshIcon />{t('Réessayer', 'Retry')}</Button></>
        : <p>{t('Chargement de tes amis…', 'Loading your friends…')}</p>}</div>
      : friends.length === 0 && incoming.length === 0 ? <div className="sheet-empty"><p>{t('Ajoute un ami avec son pseudo SaturnFN. Il verra ta demande ici et dans Fortnite.', 'Add a friend with their SaturnFN name. They will see your request here and in Fortnite.')}</p></div>
      : <>
          {group(t('Demandes reçues', 'Requests received'), incoming.map(request => requestRow(request, true)))}
          {friends.length > 0 && online.length === 0 && <p className="sheet-calm">{t('Personne n’est en ligne pour l’instant.', 'Nobody is online right now.')}</p>}
          {group(t('En ligne', 'Online'), online.map(friendRow))}
          {group(t('Hors ligne', 'Offline'), away.map(friendRow))}
        </>}
      {list && group(t('Demandes envoyées', 'Requests sent'), outgoing.map(request => requestRow(request, false)))}
    </div>
  </aside>;
}
