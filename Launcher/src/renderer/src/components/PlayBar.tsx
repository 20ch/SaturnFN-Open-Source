import { useState } from 'react';
import type { LauncherSettings } from '@shared/types';
import { errorText, type Actions, type Notify } from '@/lib/actions';
import { isOnline, useFriends } from '@/lib/friends';
import { saturn, useLauncher } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import { activeProgress } from '@/lib/progress';
import type { Navigate } from '../App';
import { BubbleIcon, FriendsIcon, OptionsIcon, PerformanceIcon, PreEditIcon, ResetIcon, type Icon } from '../icons';
import { useGameState } from '../status';
import { Portrait, Spinner, cx } from '../ui';

type GameSwitch = 'performanceMode' | 'bubbleWrapBuilds' | 'disablePreEdit' | 'resetOnRelease';

/* Liner's mini player, turned into the game's: your outfit and what Fortnite is doing on the left, and on the right the
 * Fortnite options with the four switches the launcher applies at the next launch. Play lives on the home page. */
export function PlayBar({ actions, notify, onNavigate, friendsOpen, onFriends }: {
  actions: Actions; notify: Notify; onNavigate: Navigate; friendsOpen: boolean; onFriends(): void;
}) {
  const { state, game, progress, account, refresh, native } = useLauncher();
  const { t } = usePreferences();
  const { list } = useFriends();
  const status = useGameState(actions.pending);
  const [saving, setSaving] = useState<GameSwitch | null>(null);
  const settings = state?.settings ?? null;
  const name = account?.displayName ?? (state?.online.mode === 'online' ? state.online.account?.displayName : undefined) ?? 'SaturnFN';
  const playing = Boolean(game && (game.launching || game.client === 'running' || game.match !== 'idle'));
  const locked = !native || !settings || playing || !!activeProgress(progress) || saving !== null;
  const online = list ? list.friends.filter(isOnline).length : 0;
  const requests = list?.incoming.length ?? 0;

  const switches: Array<{ key: GameSwitch; icon: Icon; label: string }> = [
    { key: 'performanceMode', icon: PerformanceIcon, label: t('Mode Potato', 'Potato mode') },
    { key: 'bubbleWrapBuilds', icon: BubbleIcon, label: 'Bubble wrap builds' },
    { key: 'disablePreEdit', icon: PreEditIcon, label: t('Sans pré-édition', 'No pre-edits') },
    { key: 'resetOnRelease', icon: ResetIcon, label: 'Reset on Release' },
  ];
  async function flip(key: GameSwitch, label: string) {
    if (!saturn || !settings || locked) return;
    const value = !settings[key];
    setSaving(key);
    try {
      await saturn.updateSettings({ [key]: value } as Partial<LauncherSettings>);
      await refresh();
      notify(value ? t(`${label} : activé au prochain lancement de Fortnite.`, `${label}: on from the next Fortnite launch.`)
        : t(`${label} : désactivé au prochain lancement de Fortnite.`, `${label}: off from the next Fortnite launch.`), 'success');
    } catch (failure) { notify(errorText(failure), 'error'); }
    finally { setSaving(null); }
  }
  const switchTip = (label: string, on: boolean) => playing ? t(`${label} : ferme le jeu pour changer`, `${label}: close the game to change it`)
    : `${label} : ${on ? t('activé', 'on') : t('désactivé', 'off')}`;
  const friendsLabel = requests ? t(`Amis, ${requests} demande${requests > 1 ? 's' : ''}`, `Friends, ${requests} request${requests > 1 ? 's' : ''}`)
    : t(`Amis, ${online} en ligne`, `Friends, ${online} online`);

  return <footer className="playbar" aria-label={t('Barre de jeu', 'Game bar')}>
    {(status.installing || status.launching) && <div className={cx('playbar-progress', status.launching && 'is-indeterminate')} role="progressbar" aria-label={status.label}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={status.launching ? undefined : Math.round(status.percent)}>
      <span style={status.launching ? undefined : { width: `${status.percent}%` }} />
    </div>}

    <div className="now">
      <Portrait template={account?.equipped.character ?? null} name={name} className="now-art" />
      <span className="now-copy">
        <strong>{name}</strong>
        <span className={cx('now-status', `tone-${status.tone}`)}>
          {status.running && <span className="eq now-eq" aria-hidden><i /><i /><i /></span>}{status.label}
        </span>
      </span>
    </div>

    <div className="bar-tools">
      <button type="button" className="switch-btn" aria-label={t('Options de Fortnite', 'Fortnite options')} data-tip={t('Options de Fortnite', 'Fortnite options')}
        data-tip-side="top" onClick={() => onNavigate('settings', 'fortnite')}><OptionsIcon /></button>
      <div className="switches" role="group" aria-label={t('Options de Fortnite au prochain lancement', 'Fortnite options for the next launch')}>
        {switches.map(item => {
          const on = settings?.[item.key] ?? false;
          return <button key={item.key} type="button" className="switch-btn" aria-pressed={on} aria-label={item.label} data-tip={switchTip(item.label, on)} data-tip-side="top"
            disabled={locked && saving !== item.key} onClick={() => void flip(item.key, item.label)}>
            {saving === item.key ? <Spinner /> : <item.icon />}
          </button>;
        })}
      </div>
      <span className="bar-divider" aria-hidden />
      <button type="button" className="switch-btn friends-btn" aria-pressed={friendsOpen} aria-label={friendsLabel} data-tip={friendsLabel} data-tip-side="top-end" onClick={onFriends}>
        <FriendsIcon />
        {requests > 0 ? <span className="badge badge-alert" aria-hidden>{requests}</span> : online > 0 ? <span className="badge" aria-hidden>{online}</span> : null}
      </button>
    </div>
  </footer>;
}
