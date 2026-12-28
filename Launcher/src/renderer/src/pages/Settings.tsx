import { LegalLinks } from '../components/Legal';
import { validResolution } from '@shared/resolution';
import { useState, type ReactNode } from 'react';
import { BUILD_VERSION } from '@shared/constants';
import { PREFERRED_ITEM_CATEGORIES, isPreferredItemCategory, normalizePreferredItemSlots, type PreferredItemCategory, type PreferredItemSlots } from '@shared/preferred-item-slots';
import type { LauncherSettings, SaturnApi } from '@shared/types';
import { errorText, type Notify } from '@/lib/actions';
import { saturn, useLauncher } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import { activeProgress } from '@/lib/progress';
import {
  AppearanceIcon, BubbleIcon, ChristmasIcon, CpuIcon, EngineIcon, ErrorIcon, FolderIcon, InfoIcon, KeybindsIcon, LanguageIcon, LaunchIcon, PerformanceIcon, PreEditIcon,
  RefreshIcon, ResetIcon, ShowIcon, SignOutIcon, SlotsIcon, SmoothnessIcon, SuccessIcon, VerifyIcon,
} from '../icons';
import { isChristmasSeason } from '../components/Christmas';
import { Button, Chips, Notice, Portrait, Row, Select, Slider, Spinner, Switch, cx } from '../ui';

export type SettingsTab = 'fortnite' | 'launcher' | 'appearance' | 'installation' | 'account';
type GameSwitch = 'resetOnRelease' | 'disablePreEdit' | 'dualKeybinds' | 'bubbleWrapBuilds' | 'performanceMode';

function Group({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) {
  return <section className="shelf" aria-label={title}>
    <h2 className="shelf-title">{title}</h2>
    {note}
    <div className="panel list settings-list">{children}</div>
  </section>;
}

export function SettingsPage({ tab, onTab, notify }: { tab: SettingsTab; onTab(tab: SettingsTab): void; notify: Notify }) {
  const { state, game, progress, refresh, native, sessionVerified, account: profile } = useLauncher();
  const { preferences, updatePreferences, t, error: preferenceError } = usePreferences();
  const [busy, setBusy] = useState<string | null>(null);
  const online = state?.online.mode === 'online' ? state.online : null;
  const account = online?.account ?? null;
  const settings = state?.settings ?? null;
  const buildRoot = settings?.buildRoot ?? null;
  const playing = Boolean(game && (game.launching || game.client === 'running' || game.match !== 'idle'));
  const activeTask = activeProgress(progress);
  const working = Boolean(busy || activeTask);
  const gameLocked = !native || !settings || working || playing;
  const engineUpdate = state?.engine.updateAvailable && !state.engine.isRepo ? state.engine.updateAvailable : null;

  const task = async (name: string, action: (api: SaturnApi) => Promise<void>) => {
    if (!saturn) return;
    setBusy(name);
    try { await action(saturn); }
    catch (failure) { notify(`${t('L’opération n’a pas abouti.', 'The operation did not complete.')} ${errorText(failure)}`, 'error'); }
    finally { setBusy(null); }
  };
  const toggleGame = (key: GameSwitch, value: boolean, label: string) => void task(key, async api => {
    await api.updateSettings({ [key]: value } as Partial<LauncherSettings>);
    await refresh();
    notify(value ? t(`${label} : activé au prochain lancement de Fortnite.`, `${label}: on from the next Fortnite launch.`)
      : t(`${label} : désactivé au prochain lancement de Fortnite.`, `${label}: off from the next Fortnite launch.`), 'success');
  });
  const saveSlots = (preferredItemSlots: PreferredItemSlots) => void task('slots', async api => {
    await api.updateSettings({ preferredItemSlots });
    await refresh();
    notify(t('Emplacements enregistrés.', 'Item slots saved.'), 'success');
  });
  const importBuild = () => void task('folder', async api => {
    const folder = await api.pickBuildFolder();
    if (!folder) return;
    const check = await api.useBuildFolder(folder);
    if (!check.ok) throw new Error(check.reason);
    await api.prepare();
    await refresh();
    notify(t('Le dossier de jeu est prêt.', 'The game folder is ready.'), 'success');
  });
  const repair = () => void task('prepare', async api => {
    if (!buildRoot) return;
    const check = await api.validateBuild(buildRoot);
    if (!check.ok) throw new Error(check.reason);
    await api.prepare();
    await refresh();
    notify(t('Les fichiers du jeu sont prêts.', 'The game files are ready.'), 'success');
  });
  const checkUpdates = () => void task('updates', async api => {
    const [engine, launcher] = await Promise.allSettled([api.checkEngineUpdate(), api.checkLauncherUpdate()]);
    await refresh();
    if (engine.status === 'rejected' && launcher.status === 'rejected') throw engine.reason;
    const parts: string[] = [];
    if (engine.status === 'fulfilled') {
      const latest = await api.getState();
      parts.push(latest.manifest.status !== 'ok' ? t('La recherche du moteur est indisponible.', 'Engine update checking is unavailable.')
        : engine.value ? t(`Moteur ${engine.value} disponible.`, `Engine ${engine.value} is available.`) : t('Le moteur est à jour.', 'The engine is up to date.'));
    } else parts.push(t('La recherche du moteur a échoué.', 'Engine update checking failed.'));
    if (launcher.status === 'fulfilled') {
      parts.push(launcher.value.available ? t(`Launcher ${launcher.value.available.version} disponible.`, `Launcher ${launcher.value.available.version} is available.`)
        : launcher.value.status === 'error' || launcher.value.status === 'unsupported' ? t('La recherche du launcher est indisponible.', 'Launcher update checking is unavailable.')
        : t('Le launcher est à jour.', 'The launcher is up to date.'));
    } else parts.push(t('La recherche du launcher a échoué.', 'Launcher update checking failed.'));
    notify(parts.join(' '), 'info');
  });

  const slots = settings?.preferredItemSlots ?? normalizePreferredItemSlots(null);
  const slotLabels: Record<PreferredItemCategory, string> = {
    any: t('Libre', 'Unassigned'), assault: t('Fusil d’assaut', 'Assault rifle'), shotgun: t('Fusil à pompe', 'Shotgun'), smg: t('Pistolet-mitrailleur', 'SMG'),
    sniper: t('Fusil de précision', 'Sniper rifle'), pistol: t('Pistolet', 'Pistol'), explosive: t('Explosifs', 'Explosives'),
    healing: t('Soins et boucliers', 'Healing & shields'), utility: t('Utilitaires', 'Utility'),
  };
  const chooseSlot = (index: number, next: string) => {
    if (!isPreferredItemCategory(next) || next === slots.slots[index]) return;
    const nextSlots = [...slots.slots] as PreferredItemSlots['slots'];
    nextSlots[index] = next;
    saveSlots({ enabled: slots.enabled, slots: nextSlots });
  };
  const resolution = settings?.stretchedResolution || '';
  const [custom, setCustom] = useState<string[] | null>(null);
  const presets = ['1280x960', '1440x1080', '1600x1080', '1720x1080', '1750x1080'];
  const saveResolution = (value: string) => void task('resolution', async api => {
    await api.updateSettings({ stretchedResolution: value });
    await refresh();
    setCustom(null);
    notify(t('Résolution enregistrée pour le prochain lancement.', 'Resolution saved for the next launch.'), 'success');
  });
  const gameOn = settings ? [resolution, settings.resetOnRelease, settings.disablePreEdit, settings.dualKeybinds, settings.bubbleWrapBuilds, settings.performanceMode, settings.preferredItemSlots.enabled].filter(Boolean).length : 0;
  const installAttention = Boolean(activeTask || (state?.system.rosettaNeeded && !state.system.rosettaInstalled) || engineUpdate);

  const gameSwitch = (key: GameSwitch, label: string) =>
    <Switch label={label} checked={settings?.[key] ?? false} disabled={gameLocked} onCheckedChange={value => toggleGame(key, value, label)} />;

  return <div className="page settings">
    <header className="page-head"><h1 className="title">{t('Paramètres', 'Settings')}</h1></header>
    <div className="toolbar">
      <Chips<SettingsTab> label={t('Catégories de paramètres', 'Settings categories')} value={tab} onChange={onTab} options={[
        { value: 'fortnite', label: 'Fortnite', badge: gameOn > 0 ? <span className="chip-count">{gameOn}</span> : undefined },
        { value: 'launcher', label: 'Launcher', badge: state?.launcherUpdate.available ? <span className="chip-dot" aria-label={t('Mise à jour disponible', 'Update available')} /> : undefined },
        { value: 'appearance', label: t('Apparence', 'Appearance') },
        { value: 'installation', label: 'Installation', badge: installAttention ? <span className="chip-dot" aria-label={t('Action disponible', 'Action available')} /> : undefined },
        { value: 'account', label: t('Compte', 'Account') },
      ]} />
    </div>

    {preferenceError && <Notice tone="error" icon={ErrorIcon}>{t('Un réglage n’a pas pu être enregistré ou appliqué.', 'A setting could not be saved or applied.')} {preferenceError}</Notice>}

    <div key={tab} className="settings-content">
    {tab === 'fortnite' && <>
      <Notice icon={playing ? ErrorIcon : InfoIcon}>{playing ? t('Fortnite est ouvert : ferme le jeu pour changer ces réglages.', 'Fortnite is open: close the game to change these settings.')
        : t('Ces réglages s’appliquent au prochain lancement de Fortnite.', 'These settings apply the next time Fortnite launches.')}</Notice>
      <Group title={t('Construction', 'Building')}>
        <Row icon={ResetIcon} title="Reset on Release" detail={t('Confirme la réinitialisation d’une construction dès que tu relâches la touche.', 'Confirms a building reset as soon as you release the key.')}>
          {gameSwitch('resetOnRelease', 'Reset on Release')}
        </Row>
        <Row icon={PreEditIcon} title={t('Désactiver la pré-édition', 'Disable pre-edits')} detail={t('En mode construction, Éditer ne modifie plus l’aperçu avant de le poser. Les pièces posées s’éditent normalement.', 'In build mode, Edit no longer edits the preview before you place it. Placed pieces edit as usual.')}>
          {gameSwitch('disablePreEdit', t('Désactiver la pré-édition', 'Disable pre-edits'))}
        </Row>
        <Row icon={KeybindsIcon} title={t('Touches multiples', 'Dual keybinds')} detail={t('Une même touche peut servir à plusieurs actions. Fortnite ne retire plus l’ancienne action quand tu réutilises une touche dans les paramètres du jeu.', 'One key can drive several actions. Fortnite no longer unbinds the old action when you reuse a key in the game settings.')}>
          {gameSwitch('dualKeybinds', t('Touches multiples', 'Dual keybinds'))}
        </Row>
        <Row icon={BubbleIcon} title="Bubble wrap builds" detail={t('Donne aux constructions le style bubble wrap.', 'Gives buildings the bubble wrap look.')}>
          {gameSwitch('bubbleWrapBuilds', 'Bubble wrap builds')}
        </Row>
      </Group>
      <Group title={t('Graphismes', 'Graphics')}>
        <Row icon={ShowIcon} title="Stretched Res" detail={t(
          'Étire l’image pour remplir tout l’écran du Mac. Choisis une résolution plus étroite que ton écran pour élargir les personnages.',
          'Stretch the image to fill your Mac display. Choose a narrower aspect ratio to make characters look wider.')}>
          <Select label={t('Résolution', 'Resolution')} disabled={gameLocked}
            value={custom ? 'custom' : resolution || 'default'}
            onValueChange={value => {
              if (value === 'custom') setCustom((resolution || '1440x1080').split('x'));
              else saveResolution(value === 'default' ? '' : value);
            }}
            options={[
              { value: 'default', label: t('Par défaut (fenêtré)', 'Default (windowed)') },
              ...[...presets, ...(resolution && !presets.includes(resolution) ? [resolution] : [])]
                .map(value => ({ value, label: value.replace('x', ' × ') })),
              { value: 'custom', label: t('Personnalisée…', 'Custom…') },
            ]} />
        </Row>
        {custom && <form className="resolution-form" onSubmit={event => {
          event.preventDefault();
          const value = custom.map(Number).join('x');          if (!gameLocked && validResolution(value)) saveResolution(value);
        }}>
          {[t('Largeur', 'Width'), t('Hauteur', 'Height')].map((label, index) =>
            <label key={index}>{label}
              <input className="select" type="number" required min={index ? 480 : 640} max={index ? 4320 : 7680}
                disabled={gameLocked} value={custom[index]} onChange={event =>
                  setCustom(custom.map((value, i) => i === index ? event.target.value : value))} />
            </label>)}
          <Button type="submit" variant="light" disabled={gameLocked}>{t('Enregistrer', 'Save')}</Button>
          <Button disabled={gameLocked} onClick={() => setCustom(null)}>{t('Annuler', 'Cancel')}</Button>
        </form>}
        <Row icon={PerformanceIcon} title={t('Mode Potato', 'Potato mode')} detail={<>
          {t('Les décors et les personnages sont moins détaillés, les textures très floues. Pour retrouver plus de détails, augmente la distance d’affichage ou la qualité des textures en jeu.', 'Uses simpler scenery and character models with very blurry textures. Raise View Distance or Textures in the game to bring back detail.')}
          <span className="tags">{[t('FPS calés sur l’écran', 'FPS capped to the screen'), t('Résolution 3D du jeu', 'In-game 3D resolution'), t('Sans ombres', 'No shadows'), t('Modèles low poly', 'Low-poly models'), t('Sans replays', 'No replays')]
            .map(tag => <span key={tag} className="tag">{tag}</span>)}</span>
        </>}>{gameSwitch('performanceMode', t('Mode Potato', 'Potato mode'))}</Row>
      </Group>
      <Group title={t('Inventaire', 'Inventory')}>
        <Row icon={SlotsIcon} title={t('Emplacements préférés', 'Preferred item slots')} detail={t('Range tout seul les objets ramassés dans les emplacements choisis.', 'Sorts picked-up items into your chosen slots by itself.')}>
          <Switch label={t('Activer les emplacements préférés', 'Enable preferred item slots')} checked={slots.enabled} disabled={gameLocked}
            onCheckedChange={enabled => saveSlots({ enabled, slots: [...slots.slots] as PreferredItemSlots['slots'] })} />
        </Row>
        <fieldset className={cx('slots', !slots.enabled && 'is-off')} disabled={gameLocked}>
          <legend className="sr-only">{t('Emplacements préférés', 'Preferred item slots')}</legend>
          {slots.slots.map((category, index) => <label key={index} className="slot">
            <span>{index + 1}</span>
            <Select label={t(`Emplacement ${index + 1}`, `Slot ${index + 1}`)} value={category} disabled={gameLocked} onValueChange={next => chooseSlot(index, next)}
              options={PREFERRED_ITEM_CATEGORIES.map(value => ({ value, label: slotLabels[value] }))} />
          </label>)}
        </fieldset>
      </Group>
    </>}

    {tab === 'launcher' && <>
      <Group title={t('Général', 'General')}>
        <Row icon={LanguageIcon} title={t('Langue', 'Language')} detail={t('La langue du launcher. Les actualités gardent leur langue d’origine.', 'The launcher’s language. News keep their original language.')}>
          <Select label={t('Langue du launcher', 'Launcher language')} value={preferences.language} onValueChange={value => updatePreferences({ language: value as 'fr' | 'en' })}
            options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
        </Row>
        <Row icon={LaunchIcon} title={t('Après le lancement', 'After launch')} detail={t('Ce que fait la fenêtre quand le jeu démarre. Fermer la masque et garde le service de partie actif.', 'What the window does when the game starts. Close hides it and keeps the match service running.')}>
          <Select label={t('Après le lancement du jeu', 'After launching the game')} value={preferences.afterLaunch} onValueChange={value => updatePreferences({ afterLaunch: value as 'close' | 'minimize' | 'keep' })}
            options={[{ value: 'close', label: t('Fermer', 'Close') }, { value: 'minimize', label: t('Réduire', 'Minimize') }, { value: 'keep', label: t('Garder ouvert', 'Keep open') }]} />
        </Row>
      </Group>
      <Group title={t('Mises à jour', 'Updates')}>
        <Row icon={RefreshIcon} title={state ? t(`Launcher ${state.launcherUpdate.currentVersion}`, `Launcher ${state.launcherUpdate.currentVersion}`) : 'Launcher'}
          detail={state?.launcherUpdate.available ? t(`La version ${state.launcherUpdate.available.version} est disponible.`, `Version ${state.launcherUpdate.available.version} is available.`)
            : t('Le moteur et le launcher se mettent à jour seuls. Tu peux aussi vérifier tout de suite.', 'The engine and launcher update themselves. You can also check right now.')}>
          <Button disabled={!native || busy === 'updates' || state?.launcherUpdate.status === 'checking'} onClick={checkUpdates}>
            {busy === 'updates' && <Spinner />}{t(busy === 'updates' ? 'Recherche…' : 'Rechercher', busy === 'updates' ? 'Checking…' : 'Check')}
          </Button>
        </Row>
      </Group>
    </>}

    {tab === 'appearance' && <Group title={t('Fenêtre', 'Window')}>
      <Row icon={ShowIcon} title={t('Mode léger', 'Lite mode')} detail={t('Coupe le flou et les fonds teintés pour soulager le GPU des Mac moins puissants.', 'Turns off blur and tinted backgrounds to spare the GPU on less powerful Macs.')}>
        <Switch label={t('Activer le mode léger', 'Enable lite mode')} checked={preferences.lite} onCheckedChange={value => updatePreferences({ lite: value })} />
      </Row>
      <Row icon={AppearanceIcon} title={t('Flou des panneaux', 'Panel blur')} detail={t('Le verre dépoli derrière le rail, la barre de jeu et les panneaux. À zéro, ils sont seulement teintés.', 'The frosted glass behind the rail, the game bar and panels. At zero they are only tinted.')}>
        <Slider label={t('Flou des panneaux', 'Panel blur')} value={preferences.frost} onValueChange={value => updatePreferences({ frost: value })} />
      </Row>
      {isChristmasSeason() && <Row icon={ChristmasIcon} title={t('Décor de Noël', 'Christmas decoration')} detail={t('La guirlande, la neige et le bonnet du logo, jusqu’au 6 janvier.', 'The string of lights, the snow and the hat on the logo, until 6 January.')}>
        <Switch label={t('Afficher le décor de Noël', 'Show the Christmas decoration')} checked={preferences.christmas} onCheckedChange={value => updatePreferences({ christmas: value })} />
      </Row>}
      <Row icon={SmoothnessIcon} title={t('Fluidité des animations', 'Animation smoothness')} detail={t('La fréquence des petites animations, comme l’égaliseur en jeu.', 'How often small animations update, like the in-game equalizer.')}>
        <Select label={t('Fréquence des animations', 'Animation frame rate')} value={String(preferences.fps)} onValueChange={value => updatePreferences({ fps: Number(value) as 30 | 60 })}
          options={[30, 60].map(value => ({ value: String(value), label: `${value} FPS` }))} />
      </Row>
    </Group>}

    {tab === 'installation' && <>
      <Group title={t('Jeu', 'Game')}>
        <Row icon={FolderIcon} title={t('Dossier de Fortnite', 'Fortnite folder')} detail={buildRoot ? <bdi className="path" title={buildRoot}>{buildRoot}</bdi> : t('Importe ta copie Mac de Fortnite 13.40.', 'Import your Mac copy of Fortnite 13.40.')}>
          <Button onClick={importBuild} disabled={!native || working || playing}>{busy === 'folder' && <Spinner />}{t('Choisir le dossier', 'Choose folder')}</Button>
        </Row>
        <Row icon={VerifyIcon} title={t('Vérifier et préparer', 'Verify and prepare')} detail={playing ? t('Ferme le jeu pour modifier son installation.', 'Close the game to change its installation.') : t('Vérifie le build et prépare les fichiers SaturnFN du lancement.', 'Checks the build and prepares the SaturnFN files for launching.')}>
          <Button onClick={repair} disabled={!native || !buildRoot || working || playing}>{busy === 'prepare' && <Spinner />}{t('Préparer', 'Prepare')}</Button>
        </Row>
        {state?.system.rosettaNeeded && !state.system.rosettaInstalled && <Row icon={CpuIcon} title="Rosetta 2" detail={t('Il faut Rosetta pour lancer cette version de Fortnite sur Apple Silicon. macOS demandera ton accord.', 'Rosetta is needed to run this Fortnite build on Apple Silicon. macOS will ask for your permission.')}>
          <Button variant="light" disabled={!native || working || playing} onClick={() => void task('rosetta', async api => {
            const result = await api.installRosetta();
            if (!result.ok) throw new Error(result.reason);
            await refresh();
            notify(t('Rosetta 2 est installé.', 'Rosetta 2 is installed.'), 'success');
          })}>{busy === 'rosetta' && <Spinner />}{t('Installer Rosetta', 'Install Rosetta')}</Button>
        </Row>}
      </Group>
      <Group title={t('Moteur SaturnFN', 'SaturnFN engine')}>
        <Row icon={EngineIcon} title={engineUpdate ? t('Mise à jour du moteur', 'Engine update') : t('Version du moteur', 'Engine version')}
          detail={engineUpdate ? t(`La version ${engineUpdate} est disponible.`, `Version ${engineUpdate} is available.`) : `${state?.engine.version ?? '—'}, Fortnite ${BUILD_VERSION}`}>
          {engineUpdate ? <Button variant="light" disabled={!native || working || playing} onClick={() => void task('engine', async api => {
            await api.updateEngine();
            await refresh();
            notify(t('Le moteur est à jour.', 'The engine is up to date.'), 'success');
          })}>{busy === 'engine' && <Spinner />}{t('Mettre à jour', 'Update')}</Button> : <SuccessIcon className="ok" />}
        </Row>
        {activeTask && <Row icon={RefreshIcon} title={activeTask.message ?? t('Opération en cours…', 'Operation in progress…')}>
          {activeTask.total > 0 && <span className="meter meter-inline"><span style={{ width: `${Math.min(100, activeTask.done / activeTask.total * 100)}%` }} /></span>}
        </Row>}
      </Group>
    </>}

    {tab === 'account' && <>
      <section className="account-card panel">
        <Portrait template={profile?.equipped.character ?? null} name={account?.displayName ?? 'SaturnFN'} className="account-face" />
        <div className="account-copy">
          <h2>{account?.displayName ?? t('Non connecté', 'Not signed in')}</h2>
          <p>{account ? t(`Identifiant ${account.username}`, `Username ${account.username}`) : t('Session locale', 'Local session')}</p>
        </div>
        {account && <Button variant="ghost" disabled={busy === 'logout'} onClick={() => void task('logout', async api => {
          const result = await api.logout();
          if (!result.ok) throw new Error(result.reason);
          await refresh();
          notify(t('Tu es déconnecté.', 'You are signed out.'));
        })}><SignOutIcon />{busy === 'logout' ? t('Déconnexion…', 'Signing out…') : t('Se déconnecter', 'Sign out')}</Button>}
      </section>
      <LegalLinks />
      <Group title={t('Connexion', 'Connection')}>
        <Row icon={VerifyIcon} title={sessionVerified ? t('Session vérifiée', 'Session verified') : online?.offline ? t('Serveur injoignable', 'Server unreachable') : t('Session non vérifiée', 'Session not verified')}
          detail={t('Le serveur SaturnFN confirme ton compte à chaque ouverture.', 'The SaturnFN server confirms your account each time the launcher opens.')}>
          {sessionVerified ? <SuccessIcon className="ok" /> : <ErrorIcon className="bad" />}
        </Row>
        <Row icon={EngineIcon} title={game?.backend === 'running' ? t('Service de jeu connecté', 'Game service connected') : t('Service de jeu arrêté', 'Game service stopped')}
          detail={t('Le service local qui relie Fortnite aux serveurs SaturnFN.', 'The local service that connects Fortnite to the SaturnFN servers.')}>
          {game?.backend === 'running' ? <SuccessIcon className="ok" /> : <ErrorIcon className="warn" />}
        </Row>
        {account && <Row icon={InfoIcon} title={t('Identifiant du compte', 'Account ID')} detail={<code className="account-id">{account.accountId}</code>} />}
      </Group>
    </>}

    </div>
    {!native && <p className="empty">{t('L’aperçu navigateur sert à essayer l’apparence. Ouvre l’application Mac pour gérer le jeu.', 'The browser preview is for trying the look. Open the Mac app to manage the game.')}</p>}
  </div>;
}
