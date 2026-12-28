import { useEffect, useState } from 'react';
import { BUILD_VERSION } from '@shared/constants';
import { formatBytes, formatDuration, formatSpeed } from '@shared/format';
import { LOCALES } from '@shared/i18n';
import type { Actions } from '@/lib/actions';
import { saturn, useLauncher } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import { CpuIcon, DownloadIcon, ErrorIcon, FolderIcon, InfoIcon, PauseIcon, PlayIcon, StopIcon, StorageIcon, SuccessIcon, VerifyIcon } from '../icons';
import { useGameState } from '../status';
import { Button, Notice, Row, Spinner, cx } from '../ui';

/** The game itself, as an album: its cover and facts on top, then what is installed where, then the build's details. */
export function LibraryPage({ actions }: { actions: Actions }) {
  const { state } = useLauncher();
  const { t, preferences: { language } } = usePreferences();
  const status = useGameState(actions.pending);
  const { task, installing, installed, percent } = status;
  const buildRoot = state?.settings.buildRoot ?? null;
  const published = state?.manifest.status === 'ok' ? state.manifest.manifest.build : undefined;
  const catalogue = state?.fortForge.status === 'ok' ? state.fortForge.build : null;
  const archiveSize = published?.size ?? catalogue?.size ?? null;
  const installDir = state?.settings.installDir ?? state?.defaultInstallDir ?? null;
  const locale = LOCALES[language];
  const released = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${catalogue?.releaseDate ?? '2020-08-05'}T12:00:00Z`));

  // Free space where the game would go, so "is there room?" is answered before the download starts.
  const [space, setSpace] = useState<{ free: number; needed: number } | null>(null);
  useEffect(() => {
    if (installed || !installDir || !saturn) { setSpace(null); return; }
    let live = true;
    saturn.diskSpace(installDir).then(result => { if (live) setSpace(result); }, () => { if (live) setSpace(null); });
    return () => { live = false; };
  }, [installed, installDir, archiveSize]);
  const roomy = !space || space.free >= space.needed;
  const runningTask = task?.state === 'running';

  return <div className="page library">
    <header className="hero">
      <div className="cover hero-cover cover-chapter"><img src="./assets/chapter-2-icon.webp" alt="" draggable={false} /></div>
      <div className="hero-body">
        <h1 className="title title-hero">{t('Fortnite 13.40', 'Fortnite 13.40')}</h1>
        <p className="hero-sub">{t('Le build Mac du chapitre 2, saison 3', 'The Mac build of Chapter 2, Season 3')}</p>
        <div className="meta">
          {archiveSize !== null && <span className="meta-chip">{formatBytes(archiveSize, language)}</span>}
          <span className="meta-chip">{t(`Sorti le ${released}`, `Released ${released}`)}</span>
          <span className={cx('meta-chip', `tone-${status.tone}`)}><span className="dot" aria-hidden />{status.label}</span>
        </div>
        <div className="hero-actions">
          {installed ? <>
            <Button variant="light" className="btn-play" disabled={status.launching || status.running} onClick={() => void actions.play()}>
              {status.launching ? <Spinner /> : <PlayIcon />}{status.playLabel}
            </Button>
            <Button onClick={() => void actions.importBuild()} disabled={actions.pending === 'import' || status.running}><FolderIcon />{t('Changer de dossier', 'Change folder')}</Button>
          </> : !installing && <>
            <Button variant="light" className="btn-play" onClick={() => void actions.download()} disabled={actions.pending === 'download' || !roomy}><DownloadIcon />{t('Télécharger', 'Download')}</Button>
            <Button onClick={() => void actions.importBuild()} disabled={actions.pending === 'import'}><FolderIcon />{t('J’ai déjà le jeu', 'I already have it')}</Button>
          </>}
        </div>
      </div>
    </header>

    {installing && task && <section className="panel progress-panel" aria-labelledby="progress-title">
      <div className="progress-top">
        <h2 id="progress-title">{task.task === 'extract' ? t('Installation du jeu', 'Installing the game') : task.state === 'paused' ? t('Téléchargement en pause', 'Download paused') : task.state === 'error' ? t('Téléchargement interrompu', 'Download interrupted') : t('Téléchargement du jeu', 'Downloading the game')}</h2>
        <strong>{Math.round(percent)} %</strong>
      </div>
      <div className="meter meter-large" role="progressbar" aria-labelledby="progress-title" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${percent}%` }} /></div>
      <div className="progress-facts">
        <span>{formatBytes(task.done, language)} / {formatBytes(task.total, language)}</span>
        {runningTask && task.bytesPerSecond ? <span>{formatSpeed(task.bytesPerSecond, language)}</span> : null}
        {runningTask && task.etaSeconds ? <span>{t(`Encore ${formatDuration(task.etaSeconds)} environ`, `About ${formatDuration(task.etaSeconds)} left`)}</span> : null}
      </div>
      {task.state === 'error' && task.message && <Notice tone="error" icon={ErrorIcon}>{task.message}</Notice>}
      <p className="progress-note">{task.state === 'paused' ? t('Le téléchargement reprendra là où il s’est arrêté.', 'The download will resume where it stopped.') : t('Tu peux continuer à utiliser le launcher pendant ce temps.', 'You can keep using the launcher meanwhile.')}</p>
      <div className="progress-actions">
        {runningTask ? <>
          {task.task === 'download' && <Button onClick={() => void actions.pause()}><PauseIcon />{t('Pause', 'Pause')}</Button>}
          <Button variant="ghost" onClick={() => void actions.pause(true)}><StopIcon />{t('Arrêter', 'Stop')}</Button>
        </> : <Button variant="light" onClick={() => void actions.download()} disabled={actions.pending === 'download'}><PlayIcon />{t('Reprendre', 'Resume')}</Button>}
      </div>
    </section>}

    <section className="shelf" aria-labelledby="install-title">
      <h2 className="shelf-title" id="install-title">{t('Installation', 'Installation')}</h2>
      <div className="panel list">
        {installed ? <>
          <Row icon={FolderIcon} title={t('Emplacement', 'Location')} detail={<bdi className="path" title={buildRoot!}>{buildRoot}</bdi>} />
          <Row icon={VerifyIcon} title={t('Vérification', 'Check')} detail={t('Build 13.40 Mac reconnu (CL 14190742)', 'Build 13.40 Mac recognised (CL 14190742)')}><SuccessIcon className="ok" /></Row>
        </> : <>
          <Row icon={FolderIcon} title={t('Dossier de téléchargement', 'Download folder')} detail={<bdi className="path" title={installDir ?? undefined}>{installDir ?? t('À choisir au moment du téléchargement', 'Chosen when the download starts')}</bdi>}>
            <Button variant="ghost" onClick={() => void actions.chooseDestination()} disabled={!!actions.pending || installing}>{t('Changer', 'Change')}</Button>
          </Row>
          {space && <Row icon={StorageIcon} title={t('Espace disque', 'Disk space')} detail={roomy
            ? t(`${formatBytes(space.free, language)} libres, il en faut ${formatBytes(space.needed, language)}`, `${formatBytes(space.free, language)} free, ${formatBytes(space.needed, language)} needed`)
            : t(`Pas assez de place : il faut ${formatBytes(space.needed, language)}, ${formatBytes(space.free, language)} libres`, `Not enough room: ${formatBytes(space.needed, language)} needed, ${formatBytes(space.free, language)} free`)}>
            {roomy ? <SuccessIcon className="ok" /> : <ErrorIcon className="bad" />}
          </Row>}
        </>}
        {status.rosettaMissing && <Row icon={CpuIcon} title="Rosetta" detail={t('Rosetta n’est pas installé : installe-le depuis Paramètres, Installation.', 'Rosetta is not installed: install it from Settings, Installation.')}><ErrorIcon className="warn" /></Row>}
      </div>
    </section>

    <section className="shelf" aria-labelledby="about-title">
      <h2 className="shelf-title" id="about-title">{t('À propos de ce build', 'About this build')}</h2>
      <div className="panel list">
        <Row icon={InfoIcon} title="Version"><span>{BUILD_VERSION}</span></Row>
        <Row icon={CpuIcon} title={t('Plateforme', 'Platform')}><span>{t('macOS, Apple Silicon et Intel', 'macOS, Apple Silicon and Intel')}</span></Row>
        <Row icon={DownloadIcon} title={t('Source', 'Source')}><span>{published ? t('Archive publiée par SaturnFN', 'Archive published by SaturnFN')
          : catalogue?.downloads ? t(`FortForge, téléchargée ${catalogue.downloads.toLocaleString(locale)} fois`, `FortForge, downloaded ${catalogue.downloads.toLocaleString(locale)} times`) : 'FortForge'}</span></Row>
      </div>
    </section>
  </div>;
}
