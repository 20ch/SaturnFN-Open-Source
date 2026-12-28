import { ArrowDownIcon, ArrowRightIcon, FolderOpenIcon, PauseIcon, PlayIcon, StopIcon, ShieldCheckIcon, PackageIcon } from '@phosphor-icons/react';
import { Button, GlassPanel } from '../components/ui';
import { useLauncher } from '../lib/launcher';
import { usePreferences } from '../lib/preferences';
import { formatBytes } from '@shared/format';
import { BUILD_VERSION } from '@shared/constants';
import type { Actions } from '../lib/actions';
import { installationProgress } from '../lib/progress';

export function DownloadsPage({ actions }: { actions: Actions }) {
  const { state, progress, native } = useLauncher();
  const { t } = usePreferences();
  const manifest = state?.manifest.status === 'ok' ? state.manifest.manifest : null;
  const build = manifest?.build;
  const download = progress.download;
  const active = installationProgress(progress);
  const installed = !!state?.settings.buildRoot;
  const running = active?.state === 'running';
  const percent = active?.total ? Math.max(0, Math.min(100, active.done / active.total * 100)) : 0;
  return <section className="downloads-page page-enter">
    <div className="download-art"><img src="./assets/chapter-2-icon.webp" alt="" /><span className="art-orbit orbit-one" /><span className="art-orbit orbit-two" /><span className="art-glow" /></div>
    <div className="eyebrow">FORTNITE · {t('CHAPITRE 2', 'CHAPTER 2')}</div>
    <h1>{t('SAISON 13', 'SEASON 13')}</h1><p className="download-slogan">{t('L’ÎLE VOUS ATTEND.', 'THE ISLAND AWAITS.')}</p>
    {build && <div className="download-meta"><span>{formatBytes(build.size)}</span></div>}
    <p className="release-id"><PackageIcon />{build?.version ?? BUILD_VERSION}</p>
    {active && active.state !== 'done' ? <GlassPanel className="download-progress-panel">
      <div className="progress-top"><span>{t(active.task === 'extract' ? 'Extraction et installation' : active.state === 'paused' ? 'Téléchargement en pause' : active.state === 'error' ? 'Téléchargement interrompu' : 'Téléchargement du build', active.task === 'extract' ? 'Extracting and installing' : active.state === 'paused' ? 'Download paused' : active.state === 'error' ? 'Download interrupted' : 'Downloading build')}</span><strong>{Math.round(percent)}%</strong></div>
      <div className="progress-track" role="progressbar" aria-label={t('Progression du téléchargement', 'Download progress')} aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${percent}%` }} /></div>
      <div className="progress-details"><span>{formatBytes(active.done)} / {formatBytes(active.total)}</span>{active.bytesPerSecond !== undefined && <span>{formatBytes(active.bytesPerSecond)}/s</span>}</div>
      {active.message && <p className="progress-message">{active.message}</p>}
      <div className="progress-actions">{running ? <>{active.task === 'download' && <Button onClick={() => void actions.pause()}><PauseIcon />Pause</Button>}<Button variant="quiet" onClick={() => void actions.pause(true)}><StopIcon />{t('Arrêter', 'Stop')}</Button></> : <Button onClick={() => void actions.download()} disabled={actions.pending === 'download'}><PlayIcon />{t('Reprendre', 'Resume')}</Button>}</div>
    </GlassPanel> : <div className="download-actions">
      {installed ? <Button className="download-button" onClick={() => void actions.play()} disabled={actions.pending === 'play'}><PlayIcon />{t('JOUER', 'PLAY')}<ArrowRightIcon /></Button> : build ? <Button className="download-button" onClick={() => void actions.download()} disabled={actions.pending === 'download'}><ArrowDownIcon />{t('TÉLÉCHARGER', 'DOWNLOAD')}</Button> : <Button className="download-button" onClick={() => void actions.importBuild()} disabled={actions.pending === 'import'}><FolderOpenIcon />{t('IMPORTER LE BUILD', 'IMPORT BUILD')}</Button>}
      {build && !installed && <Button variant="quiet" onClick={() => void actions.importBuild()}>{t('J’ai déjà le jeu', 'I already have the game')}</Button>}
    </div>}
    {!build && !installed && <p className="download-explanation">{t('Ajoute ton dossier Fortnite 13.40 pour commencer.', 'Add your Fortnite 13.40 folder to get started.')}<br />{t(native && state?.manifest.status === 'ok' ? 'Aucune archive du jeu n’est publiée dans le manifeste.' : native ? 'Le manifeste du jeu n’est pas disponible.' : 'L’application Electron vérifie les builds et le manifeste.', native && state?.manifest.status === 'ok' ? 'No game archive is published in the manifest.' : native ? 'The game manifest is unavailable.' : 'The Electron app checks builds and the manifest.')}</p>}
    {build && !installed && <Button variant="quiet" className="download-destination" onClick={() => void actions.chooseDestination()} disabled={running || !!actions.pending}><FolderOpenIcon />{state?.settings.installDir ?? t('Choisir le dossier de téléchargement', 'Choose download folder')}</Button>}
    <p className="download-integrity"><ShieldCheckIcon />{t('Vérification des fichiers · Reprise prise en charge', 'File verification · Resumable downloads')}</p>
  </section>;
}
