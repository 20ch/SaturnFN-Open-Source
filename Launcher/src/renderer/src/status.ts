import { useLauncher } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import { installationProgress } from '@/lib/progress';

export type Tone = 'ready' | 'busy' | 'live' | 'missing' | 'warn';

/** What Fortnite is doing right now, in one word for the bar and the home page. */
export function useGameState(pending: string | null) {
  const { state, game, progress, buildMissing = false } = useLauncher();
  const { t } = usePreferences();
  const installed = !!state?.settings.buildRoot && !buildMissing;
  const task = installationProgress(progress);
  const installing = !!task && task.state !== 'done';
  const percent = task?.total ? Math.max(0, Math.min(100, task.done / task.total * 100)) : 0;
  const launching = !!game?.launching || pending === 'play';
  const running = game?.client === 'running';
  const inMatch = running && !!game && game.match !== 'idle';
  const rosettaMissing = !!state?.system.rosettaNeeded && !state.system.rosettaInstalled;
  const rounded = Math.round(percent);

  let tone: Tone = 'ready';
  let label = t('Prêt à jouer', 'Ready to play');
  if (launching) { tone = 'busy'; label = t('Lancement…', 'Launching…'); }
  else if (inMatch) { tone = 'live'; label = t('En partie', 'In a match'); }
  else if (running) { tone = 'live'; label = t('Dans Fortnite', 'In Fortnite'); }
  else if (installing) {
    tone = 'busy';
    label = task!.task === 'extract' ? t(`Installation ${rounded} %`, `Installing ${rounded}%`)
      : task!.state === 'paused' ? t('Téléchargement en pause', 'Download paused')
      : task!.state === 'error' ? t('Téléchargement interrompu', 'Download interrupted')
      : t(`Téléchargement ${rounded} %`, `Downloading ${rounded}%`);
  }
  else if (buildMissing) { tone = 'warn'; label = t('Jeu introuvable ou incomplet', 'Game missing or incomplete'); }
  else if (!installed) { tone = 'missing'; label = t('Pas encore installé', 'Not installed yet'); }
  else if (rosettaMissing) { tone = 'warn'; label = t('Rosetta à installer', 'Rosetta needed'); }

  const playLabel = launching ? t('Lancement…', 'Launching…') : running ? t('En jeu', 'In game') : installed ? t('Jouer', 'Play') : buildMissing ? t('Réinstaller', 'Reinstall') : t('Installer', 'Install');
  return { installed, buildMissing, task, installing, percent, launching, running, inMatch, rosettaMissing, tone, label, playLabel };
}
