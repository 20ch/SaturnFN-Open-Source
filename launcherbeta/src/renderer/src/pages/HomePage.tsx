import { ArrowDownIcon, ArrowRightIcon, FolderOpenIcon, PlayIcon, SlidersHorizontalIcon } from '@phosphor-icons/react';
import { Button, IconButton } from '../components/ui';
import { useLauncher } from '../lib/launcher';
import { usePreferences } from '../lib/preferences';
import type { Actions } from '../lib/actions';

export function HomePage({ actions, onDownloads, onOptions }: { actions: Actions; onDownloads(): void; onOptions(): void }) {
  const { state, game } = useLauncher();
  const { t } = usePreferences();
  const installed = !!state?.settings.buildRoot;
  const running = game?.client === 'running';
  const launching = game?.launching || actions.pending === 'play';
  return <section className="home-page page-enter">
    <div className="hero-copy">
      <h1>{t('SAISON 13', 'SEASON 13')}<span>{t('À LA FLOTTE.', 'SPLASH DOWN.')}</span></h1>
      <p className="hero-description">{t('L’île a changé. L’aventure recommence.', 'The island has changed. The adventure begins again.')}<br />{t('Retrouve les eaux de la saison 3 du chapitre 2, les lieux mythiques et le Fortnite que tu connais.', 'Rediscover the waters of Chapter 2 Season 3, iconic locations, and the Fortnite you remember.')}</p>
      <div className="hero-actions">
        <Button variant="primary" className="launch-button" disabled={running || launching} onClick={() => installed ? void actions.play() : onDownloads()}>
          {installed ? <PlayIcon weight="fill" data-icon="inline-start" /> : <ArrowDownIcon data-icon="inline-start" />}
          {t(launching ? 'LANCEMENT…' : running ? 'EN JEU' : installed ? 'JOUER' : 'INSTALLER', launching ? 'LAUNCHING…' : running ? 'IN GAME' : installed ? 'PLAY' : 'INSTALL')}
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
        <IconButton label={t('Options du jeu', 'Game options')} className="hero-icon" onClick={onOptions}><SlidersHorizontalIcon /></IconButton>
        <IconButton label={t('Importer un build', 'Import a build')} className="hero-icon" onClick={() => void actions.importBuild()} disabled={actions.pending === 'import'}><FolderOpenIcon /></IconButton>
      </div>
    </div>
  </section>;
}
