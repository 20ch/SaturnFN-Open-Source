import { ArrowDownIcon, ArrowRightIcon, FolderPlusIcon, PlayIcon } from '@phosphor-icons/react';
import { Button, GlassPanel } from '../components/ui';
import { useLauncher } from '../lib/launcher';
import { usePreferences } from '../lib/preferences';
import { BUILD_VERSION } from '@shared/constants';
import type { Actions } from '../lib/actions';

export function LibraryPage({ actions, onDownloads }: { actions: Actions; onDownloads(): void }) {
  const { state } = useLauncher(); const { t } = usePreferences(); const installed = !!state?.settings.buildRoot;
  return <section className="library-page content-page page-enter"><header className="page-heading"><div><p className="eyebrow">{t('TA COLLECTION', 'YOUR COLLECTION')}</p><h1>{t('Bibliothèque', 'Library')}</h1><p>{t('Une île. Tous tes souvenirs.', 'One island. All your memories.')}</p></div><Button onClick={() => void actions.importBuild()} disabled={actions.pending === 'import'}><FolderPlusIcon />{t('Ajouter un build', 'Add a build')}</Button></header>
    <GlassPanel className="library-game"><div className="library-cover"><img src="./assets/season-keyart.jpg" alt="Fortnite Chapitre 2 Saison 3" /><span className="library-cover-shade" /><span>FORTNITE<small>{t('CHAPITRE 2 · SAISON 3', 'CHAPTER 2 · SEASON 3')}</small></span></div>
      <div className="library-game-content"><div className="library-identity"><img src="./assets/chapter-2-icon.webp" alt="" /><div><h2>Fortnite</h2><p>{BUILD_VERSION}</p></div></div>
        <p className="library-path">{state?.settings.buildRoot ?? t('Aucun dossier de jeu sélectionné.', 'No game folder selected.')}</p><div className="library-actions"><Button variant="primary" onClick={() => installed ? void actions.play() : onDownloads()} disabled={actions.pending === 'play'}>{installed ? <PlayIcon weight="fill" /> : <ArrowDownIcon />}{t(installed ? 'Jouer' : 'Installer', installed ? 'Play' : 'Install')}<ArrowRightIcon /></Button><Button onClick={() => void actions.importBuild()}>{t('Changer de dossier', 'Change folder')}</Button></div>
      </div></GlassPanel><p className="library-note">{t('SaturnFN prend actuellement en charge le build macOS 13.40.', 'SaturnFN currently supports the macOS 13.40 build.')}</p>
  </section>;
}
