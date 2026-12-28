import { useState } from 'react';
import {
  ArrowClockwiseIcon, ChartLineUpIcon, CheckIcon, CircleNotchIcon, EyedropperIcon,
  FolderIcon, GlobeIcon, LeafIcon, RocketLaunchIcon, ShieldCheckIcon, SquareIcon,
  UserIcon, WrenchIcon,
} from '@phosphor-icons/react';
import type { SaturnApi } from '@shared/types';
import { Alert, Avatar, Button, GlassPanel, Select, SettingRow, Slider, Toggle } from '../components/ui';
import { saturn, useLauncher } from '../lib/launcher';
import { usePreferences } from '../lib/preferences';
import { activeProgress } from '../lib/progress';

type Props = { onLogin(): void; notify(message: string, tone?: 'info' | 'error' | 'success'): void };
type Note = { message: string; tone: 'info' | 'error' | 'success' } | null;

function failureDetail(failure: unknown): string {
  const message = failure instanceof Error ? failure.message : String(failure);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export function SettingsPage({ onLogin, notify }: Props) {
  const { state, game, progress, refresh, native, sessionVerified } = useLauncher();
  const { preferences, updatePreferences, t, error: preferenceError } = usePreferences();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  const online = state?.online.mode === 'online' ? state.online : null;
  const account = online?.account ?? null;
  const backendConnected = game?.backend === 'running';
  const playing = Boolean(game && (game.launching || game.client === 'running' || game.match !== 'idle'));
  const activeTask = activeProgress(progress);
  const working = Boolean(busy || activeTask);
  const buildRoot = state?.settings.buildRoot ?? null;

  const task = async (name: string, action: (api: SaturnApi) => Promise<void>) => {
    if (!saturn) return;
    setBusy(name);
    setNote(null);
    try { await action(saturn); }
    catch (failure) {
      const message = `${t('L’opération n’a pas abouti.', 'The operation could not be completed.')} ${failureDetail(failure)}`;
      setNote({ message, tone: 'error' });
      notify(message, 'error');
    } finally { setBusy(null); }
  };
  const report = (message: string, tone: 'info' | 'success' = 'success') => {
    setNote({ message, tone });
    notify(message, tone);
  };
  const importBuild = () => void task('folder', async api => {
    const folder = await api.pickBuildFolder();
    if (!folder) return;
    const check = await api.useBuildFolder(folder);
    if (!check.ok) throw new Error(check.reason);
    await api.prepare();
    await refresh();
    report(t('Le dossier de jeu est prêt.', 'The game folder is ready.'));
  });
  const repair = () => void task('prepare', async api => {
    if (!buildRoot) return;
    const check = await api.validateBuild(buildRoot);
    if (!check.ok) throw new Error(check.reason);
    await api.prepare();
    await refresh();
    report(t('Les fichiers du jeu sont prêts.', 'The game files are ready.'));
  });
  const checkUpdates = () => void task('updates', async api => {
    const results = await Promise.allSettled([api.checkEngineUpdate(), api.checkLauncherUpdate()]);
    await refresh();
    const engine = results[0];
    const launcher = results[1];
    if (engine.status === 'rejected' && launcher.status === 'rejected') throw engine.reason;
    const parts: string[] = [];
    if (engine.status === 'fulfilled') {
      const latest = await api.getState();
      parts.push(latest.manifest.status !== 'ok'
        ? t('La recherche du moteur est indisponible.', 'Engine update checking is unavailable.')
        : engine.value
          ? t(`Moteur ${engine.value} disponible.`, `Engine ${engine.value} is available.`)
          : t('Le moteur est à jour.', 'The engine is up to date.'));
    } else parts.push(t('La recherche du moteur a échoué.', 'Engine update checking failed.'));
    if (launcher.status === 'fulfilled') {
      parts.push(launcher.value.available
        ? t(`Launcher de production ${launcher.value.available.version} disponible. La beta s’installe séparément.`, `Production launcher ${launcher.value.available.version} is available. Beta updates are installed separately.`)
        : launcher.value.status === 'error' || launcher.value.status === 'unsupported'
          ? t('La recherche du launcher est indisponible.', 'Launcher update checking is unavailable.')
          : t('Aucune nouvelle version du launcher n’est annoncée.', 'No newer launcher release was found.'));
    } else parts.push(t('La recherche du launcher a échoué.', 'Launcher update checking failed.'));
    report(parts.join(' '), 'info');
  });

  return <div className="settings-page">
    <section className="settings-section" aria-labelledby="settings-profile-heading">
      <h2 id="settings-profile-heading">{t('Profil', 'Profile')}</h2>
      <GlassPanel className="profile-card">
        <Avatar name={account?.displayName ?? 'SaturnFN'} large />
        <div className="profile-info">
          <h3>{account?.displayName ?? t('Bienvenue sur SaturnFN', 'Welcome to SaturnFN')}</h3>
          <strong>{account ? t('Compte SaturnFN', 'SaturnFN account') : state?.online.mode === 'local' ? t('Session locale', 'Local session') : t('Tu n’es pas connecté', 'You are not signed in')}</strong>
          <span className="account-id" title={account?.accountId}>{account?.accountId ?? t('Connecte-toi pour retrouver ton compte et tes amis.', 'Sign in to access your account and friends.')}</span>
        </div>
        <div className="profile-actions">{account
          ? <Button variant="danger" disabled={busy === 'logout'} onClick={() => void task('logout', async api => {
            const result = await api.logout();
            if (!result.ok) throw new Error(result.reason);
            await refresh();
            report(t('Tu es déconnecté.', 'You are signed out.'));
          })}>{busy === 'logout' ? t('Déconnexion…', 'Signing out…') : t('Se déconnecter', 'Sign out')}</Button>
          : <Button onClick={onLogin}>{t('Se connecter', 'Sign in')}</Button>}
          {online?.offline && <span className="profile-offline">{t('Session enregistrée · serveur injoignable', 'Saved session · server unreachable')}</span>}
        </div>
      </GlassPanel>
      <GlassPanel className="account-status">
        <UserIcon className="setting-icon" aria-hidden />
        <div className="setting-copy"><h3>{t('État du compte', 'Account status')}</h3><p className={sessionVerified ? 'status-good' : ''}>{sessionVerified
          ? t('Ta session SaturnFN est vérifiée.', 'Your SaturnFN session is verified.')
          : online?.offline ? t('Impossible de vérifier la session actuellement.', 'The session cannot currently be verified.')
            : state?.online.mode === 'local' ? t('Le launcher fonctionne en mode local.', 'The launcher is running in local mode.')
              : t('Connecte-toi à ton compte pour jouer en ligne.', 'Sign in to your account to play online.')}</p></div>
        <div className="service-status-list">
          <div className={`service-status ${sessionVerified ? 'service-healthy' : 'service-unknown'}`}><ShieldCheckIcon weight={sessionVerified ? 'fill' : 'regular'} aria-hidden /><span>{t('Compte SaturnFN', 'SaturnFN account')}</span><small>{sessionVerified ? t('Vérifié', 'Verified') : t('Non vérifié', 'Unverified')}</small></div>
          <div className={`service-status ${backendConnected ? 'service-healthy' : 'service-unknown'}`}>{backendConnected ? <CheckIcon weight="bold" aria-hidden /> : <CircleNotchIcon aria-hidden />}<span>{t('Service de jeu', 'Game service')}</span><small>{backendConnected ? t('Connecté', 'Connected') : game ? t('Déconnecté', 'Disconnected') : t('Non vérifié', 'Unverified')}</small></div>
        </div>
      </GlassPanel>
    </section>

    <section className="settings-section" aria-labelledby="settings-advanced-heading">
      <h2 id="settings-advanced-heading">{t('Avancé', 'Advanced')}</h2>
      <SettingRow icon={GlobeIcon} title={t('Langue', 'Language')} description={t('La langue du launcher. Les actualités et le contenu du serveur conservent leur langue d’origine.', 'The language of the launcher. News and server content stay in their original language.')}>
        <Select label={t('Langue du launcher', 'Launcher language')} value={preferences.language} onValueChange={value => updatePreferences({ language: value as 'fr' | 'en' })} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
      </SettingRow>
      <SettingRow icon={ChartLineUpIcon} title={t('Performance', 'Performance')} description={t('Limite la fréquence des animations d’ambiance. L’interface reste au repos sans boucle de rendu permanente.', 'Limit ambient animation updates. The interface stays idle without a continuous rendering loop.')}>
        <Select label={t('Fréquence des animations', 'Animation frame rate')} value={String(preferences.fps)} onValueChange={value => updatePreferences({ fps: Number(value) as 30 | 60 })} options={[30, 60].map(value => ({ value: String(value), label: `${value} FPS` }))} />
      </SettingRow>
      <SettingRow icon={RocketLaunchIcon} title={t('Après le lancement', 'After launch')} description={t('Choisis le comportement du launcher une fois le jeu lancé. Fermer masque la fenêtre et garde le service de partie actif.', 'Choose what happens once the game starts. Close hides the window while keeping the match service running.')}>
        <Select label={t('Après le lancement du jeu', 'After launching the game')} value={preferences.afterLaunch} onValueChange={value => updatePreferences({ afterLaunch: value as 'close' | 'minimize' | 'keep' })} options={[{ value: 'close', label: t('Fermer', 'Close') }, { value: 'minimize', label: t('Réduire', 'Minimize') }, { value: 'keep', label: t('Garder ouvert', 'Keep open') }]} />
      </SettingRow>
      <SettingRow icon={LeafIcon} title={t('Mode léger', 'Launcher Lite Mode')} description={t('Désactive le flou et les mouvements d’ambiance pour réduire l’utilisation du GPU sur les Mac moins puissants.', 'Turn off background blur and ambient motion for smoother performance and lower GPU usage.')}>
        <Toggle label={t('Activer le mode léger', 'Enable Lite Mode')} checked={preferences.lite} onCheckedChange={value => updatePreferences({ lite: value })} />
      </SettingRow>
      <SettingRow icon={ArrowClockwiseIcon} title={t('Mises à jour du launcher', 'Launcher updates')} description={state ? t(`Version ${state.launcherUpdate.currentVersion}. Recherche les mises à jour du moteur et du launcher de production. La beta s’installe séparément.`, `Version ${state.launcherUpdate.currentVersion}. Check for engine and production launcher updates. Beta releases are installed separately.`) : t('Recherche les mises à jour du moteur et du launcher. Les versions beta s’installent séparément.', 'Check for engine and launcher updates. Beta releases are installed separately.')}>
        <Button disabled={!native || busy === 'updates' || state?.launcherUpdate.status === 'checking'} onClick={checkUpdates}>{busy === 'updates' ? <CircleNotchIcon className="spin" /> : null}{t(busy === 'updates' ? 'Recherche…' : 'Rechercher une mise à jour', busy === 'updates' ? 'Checking…' : 'Check for updates')}</Button>
      </SettingRow>
    </section>

    <section className="settings-section" aria-labelledby="settings-appearance-heading">
      <h2 id="settings-appearance-heading">{t('Apparence', 'Appearance')}</h2>
      <SettingRow icon={EyedropperIcon} title={t('Intensité du verre givré', 'Glass frost intensity')} description={t('Règle le flou des panneaux. À zéro, le givre disparaît et le verre reste translucide.', 'How frosted the glass panels look. At zero the frost is off and panels stay translucent.')}>
        <Slider label={t('Intensité du verre givré', 'Glass frost intensity')} value={preferences.frost} onValueChange={value => updatePreferences({ frost: value })} />
      </SettingRow>
      <SettingRow icon={SquareIcon} title={t('Contour au survol', 'Hover outline')} description={t('Grow fait apparaître le contour depuis le centre des côtés. Fade révèle doucement le contour entier.', 'Grow draws the outline from the middle of each side. Fade softly reveals the whole outline.')}>
        <Select label={t('Animation du contour', 'Outline animation')} value={preferences.outline} onValueChange={value => updatePreferences({ outline: value as 'fade' | 'grow' })} options={[{ value: 'fade', label: 'Fade' }, { value: 'grow', label: 'Grow' }]} />
      </SettingRow>
    </section>

    <section className="settings-section settings-installation" aria-labelledby="settings-installation-heading">
      <h2 id="settings-installation-heading">{t('Installation du jeu', 'Game installation')}</h2>
      <SettingRow icon={FolderIcon} title={t('Dossier de Fortnite', 'Fortnite folder')} description={buildRoot ?? t('Importe ta copie Mac de Fortnite, Chapitre 2 · Saison 3.', 'Import your Mac copy of Fortnite, Chapter 2 · Season 3.')}>
        <Button onClick={importBuild} disabled={!native || working || playing}>{busy === 'folder' ? t('Préparation…', 'Preparing…') : t('Choisir le dossier', 'Choose folder')}</Button>
      </SettingRow>
      <SettingRow icon={WrenchIcon} title={t('Vérifier et préparer', 'Verify and prepare')} description={playing ? t('Ferme le jeu pour modifier son installation.', 'Close the game before changing its installation.') : t('Vérifie le build et prépare les fichiers SaturnFN nécessaires au lancement.', 'Validate the build and prepare the SaturnFN files required to launch.')}>
        <Button onClick={repair} disabled={!native || !buildRoot || working || playing}>{busy === 'prepare' ? <CircleNotchIcon className="spin" /> : null}{t('Préparer le jeu', 'Prepare game')}</Button>
      </SettingRow>
      {state?.system.rosettaNeeded && !state.system.rosettaInstalled && <SettingRow icon={RocketLaunchIcon} title="Rosetta 2" description={t('Rosetta est nécessaire pour lancer cette version de Fortnite sur Apple Silicon. macOS demandera ton autorisation.', 'Rosetta is required to run this Fortnite build on Apple Silicon. macOS will ask for your permission.')}>
        <Button disabled={!native || working || playing} onClick={() => void task('rosetta', async api => {
          const result = await api.installRosetta();
          if (!result.ok) throw new Error(result.reason);
          await refresh();
          report(t('Rosetta 2 est installé.', 'Rosetta 2 is installed.'));
        })}>{t('Installer Rosetta', 'Install Rosetta')}</Button>
      </SettingRow>}
      {state?.engine.updateAvailable && !state.engine.isRepo && <SettingRow icon={ArrowClockwiseIcon} title={t('Mise à jour du moteur', 'Engine update')} description={t(`La version ${state.engine.updateAvailable} est disponible.`, `Version ${state.engine.updateAvailable} is available.`)}>
        <Button disabled={!native || working || playing} onClick={() => void task('engine', async api => {
          await api.updateEngine();
          await refresh();
          report(t('Le moteur est à jour.', 'The engine is up to date.'));
        })}>{t('Mettre à jour', 'Update engine')}</Button>
      </SettingRow>}
      {activeTask && <div className="settings-task" role="status"><CircleNotchIcon className="spin" /><span>{activeTask.message ?? t('Opération en cours…', 'Operation in progress…')}</span>{activeTask.total > 0 && <progress value={activeTask.done} max={activeTask.total} />}</div>}
      {!native && <p className="settings-help">{t('L’aperçu navigateur permet de tester l’apparence. Ouvre l’application Mac pour gérer le jeu et vérifier les mises à jour.', 'The browser preview lets you try appearance settings. Open the Mac application to manage the game and check for updates.')}</p>}
    </section>
    {note && <Alert tone={note.tone}>{note.message}</Alert>}
    {preferenceError && <Alert tone="error">{t('Impossible d’enregistrer ou d’appliquer un paramètre.', 'A setting could not be saved or applied.')} {preferenceError}</Alert>}
  </div>;
}
