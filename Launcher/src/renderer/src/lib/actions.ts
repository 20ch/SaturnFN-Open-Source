import { useRef, useState } from 'react';
import { saturn, useLauncher } from './launcher';
import { usePreferences } from './preferences';
import { activeProgress } from './progress';

export type Notify = (message: string, tone?: 'info' | 'error' | 'success') => void;
export function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export function useActions(notify: Notify, onLogin: () => void) {
  const { state, game, progress, refresh } = useLauncher();
  const { t } = usePreferences();
  const [pending, setPending] = useState<string | null>(null);
  const operation = useRef<string | null>(null);
  async function run(name: string, task: () => Promise<void>) {
    if (!saturn) { notify(t('Ouvre l’application Electron pour utiliser cette fonction.', 'Open the Electron app to use this feature.'), 'info'); return; }
    if (operation.current) { notify(t('Une opération est déjà en cours.', 'An operation is already in progress.')); return; }
    operation.current = name;
    setPending(name);
    try { await task(); await refresh(); }
    catch (error) { notify(errorText(error), 'error'); }
    finally { operation.current = null; setPending(null); }
  }
  const importBuild = () => run('import', async () => {
    const live = await saturn!.gameStatus();
    if (live.client === 'running' || live.launching || live.match !== 'idle' || activeProgress(progress)) throw new Error(t('Termine le jeu et les opérations en cours avant de changer le build.', 'Finish the game and current operations before changing the build.'));
    const dir = await saturn!.pickBuildFolder();
    if (!dir) return;
    const result = await saturn!.useBuildFolder(dir);
    if (!result.ok) throw new Error(result.reason);
    notify(t('Build 13.40 vérifié et ajouté à ta bibliothèque.', 'Build 13.40 verified and added to your library.'), 'success');
  });
  const lite = (mode: 'import' | 'download', previous?: string) => run('lite', async () => {
    const dir = previous ?? await (mode === 'import' ? saturn!.pickBuildFolder() : saturn!.pickInstallDir());
    if (dir) await saturn!.installLite(dir, mode);
  });
  const standard = (dir: string) => run('import', async () => {
    const result = await saturn!.useBuildFolder(dir);
    if (!result.ok) throw new Error(result.reason);
    notify(t('Version standard sélectionnée.', 'Standard edition selected.'), 'success');
  });
  const ejectLite = () => run('eject', async () => {
    await saturn!.unmountLite();
    notify(t('Images éjectées. Lite sera remontée au prochain lancement.', 'Images ejected. Lite will mount again when you play.'), 'success');
  });
  const download = (chooseFolder = false) => run('download', async () => {
    if (game?.client === 'running' || game?.launching || (game && game.match !== 'idle')) throw new Error(t('Ferme le jeu avant d’installer un build.', 'Close the game before installing a build.'));
    // Without an archive in the manifest, the main process downloads FortForge's 13.40 Mac build.
    if (!state) throw new Error(t('Le launcher n’est pas encore prêt.', 'The launcher is not ready yet.'));
    const dir = (chooseFolder ? null : state.settings.installDir) ?? await saturn!.pickInstallDir();
    if (!dir) return;
    const space = await saturn!.diskSpace(dir);
    if (space.free < space.needed) throw new Error(t('Espace disque insuffisant pour télécharger et extraire le jeu.', 'Not enough disk space to download and extract the game.'));
    await saturn!.startDownload(dir);
  });
  const chooseDestination = () => run('destination', async () => {
    if (activeProgress(progress)) throw new Error(t('Arrête le téléchargement avant de changer de dossier.', 'Stop the download before changing the folder.'));
    const dir = await saturn!.pickInstallDir();
    if (dir) { await saturn!.updateSettings({ installDir: dir }); notify(t('Dossier de téléchargement modifié.', 'Download folder changed.'), 'success'); }
  });
  const pause = async (cancel = false) => {
    if (!saturn) return;
    try {
      await saturn.pauseDownload();
      if (cancel) notify(t('Téléchargement arrêté. Les fichiers partiels sont conservés pour une reprise.', 'Download stopped. Partial files are retained so you can resume.'));
    } catch (error) { notify(errorText(error), 'error'); }
  };
  const play = () => {
    if (state?.online.mode === 'online' && !state.online.account) { onLogin(); return Promise.resolve(); }
    return run('play', async () => {
      if (state?.system.rosettaNeeded && !state.system.rosettaInstalled) throw new Error(t('Installe Rosetta depuis les paramètres avant de lancer Fortnite.', 'Install Rosetta from Settings before launching Fortnite.'));
      await saturn!.launch();
    });
  };
  return { pending, importBuild, lite, standard, ejectLite, download, chooseDestination, pause, play, run };
}
export type Actions = ReturnType<typeof useActions>;
