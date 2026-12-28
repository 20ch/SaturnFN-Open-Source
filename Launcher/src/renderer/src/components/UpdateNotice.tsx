import { useRef, useState } from 'react';
import type { SaturnApi } from '@shared/types';
import { formatBytes } from '@shared/format';
import { translate } from '@shared/i18n';
import { errorText } from '@/lib/actions';
import { saturn, useLauncher } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import { CloseIcon, DownloadIcon, RestartIcon } from '../icons';
import { Button, IconButton, Spinner, cx } from '../ui';

/** The native state can move on while the card is read: ask it again before acting. */
export async function requestLauncherUpdate(api: SaturnApi): Promise<void> {
  const { launcherUpdate: update } = await api.getState();
  if (['unsupported', 'checking', 'downloading', 'installing'].includes(update.status)) return;
  if (update.status === 'ready') await api.installLauncherUpdate();
  else if (update.available) await api.downloadLauncherUpdate();
  else await api.checkLauncherUpdate();
}

/** A new launcher version, in a small card under the window buttons. It also shows before sign-in. */
export function UpdateNotice() {
  const { state, game, progress, native } = useLauncher();
  const { t, preferences } = usePreferences();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const pending = useRef(false);
  const update = state?.launcherUpdate;
  if (!native || !update || update.status === 'unsupported' || (!update.available && update.status !== 'error')) return null;
  const key = update.available?.version ?? 'error';
  if (dismissed === key) return null;

  const ready = update.status === 'ready';
  const downloading = update.status === 'downloading';
  const installing = update.status === 'installing';
  const playing = !game || game.launching || game.client === 'running' || game.match !== 'idle';
  const engineBusy = (['engine', 'prepare', 'download', 'extract', 'launch'] as const)
    .some(task => progress[task]?.state === 'running' && (task !== 'extract' || progress.download?.state === 'done'));
  const blocked = ready && (playing || engineBusy);
  const working = busy || downloading || installing || update.status === 'checking';
  const task = progress.launcher;
  const percent = task?.total ? Math.max(0, Math.min(100, task.done / task.total * 100)) : 0;
  const failure = error ?? update.error;

  const run = async () => {
    if (!saturn || pending.current || working || blocked) return;
    pending.current = true; setBusy(true); setError(null);
    try { await requestLauncherUpdate(saturn); }
    catch (reason) { setError(errorText(reason)); }
    finally { pending.current = false; setBusy(false); }
  };

  return <aside className="update-card" role="status" aria-labelledby="update-title">
    <span className="update-mark"><DownloadIcon /></span>
    <div className="update-copy">
      <strong id="update-title">{update.available ? t(`SaturnFN ${update.available.version}`, `SaturnFN ${update.available.version}`) : t('Mise à jour du launcher', 'Launcher update')}</strong>
      <p>{blocked ? t('Ferme le jeu pour redémarrer SaturnFN.', 'Close the game to restart SaturnFN.')
        : t(ready ? 'Prête : redémarre pour l’installer.' : installing ? 'Redémarrage…' : downloading ? 'Téléchargement en arrière-plan.' : 'Une nouvelle version est disponible.',
          ready ? 'Ready: restart to install it.' : installing ? 'Restarting…' : downloading ? 'Downloading in the background.' : 'A new version is available.')}</p>
      {downloading && <div className={cx('meter', !task?.total && 'is-indeterminate')} role="progressbar" aria-valuenow={task?.total ? Math.round(percent) : undefined} aria-valuemin={0} aria-valuemax={100}>
        <span style={task?.total ? { width: `${percent}%` } : undefined} /></div>}
      {downloading && task?.total ? <p className="update-bytes">{formatBytes(task.done, preferences.language)} / {formatBytes(task.total, preferences.language)}</p> : null}
      {failure && <p className="update-error" role="alert">{translate(preferences.language, failure)}</p>}
      <div className="update-actions">
        <Button variant="light" onClick={() => void run()} disabled={working || blocked}>
          {working ? <Spinner /> : ready ? <RestartIcon /> : <DownloadIcon />}
          {t(ready ? 'Redémarrer' : failure ? 'Réessayer' : downloading ? 'Téléchargement…' : 'Télécharger', ready ? 'Restart' : failure ? 'Retry' : downloading ? 'Downloading…' : 'Download')}
        </Button>
      </div>
    </div>
    <IconButton tip={t('Plus tard', 'Later')} tipSide="left" variant="ghost" className="update-dismiss" onClick={() => setDismissed(key)}><CloseIcon /></IconButton>
  </aside>;
}
