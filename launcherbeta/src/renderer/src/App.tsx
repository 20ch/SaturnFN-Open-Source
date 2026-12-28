import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { BellIcon, CheckCircleIcon, DownloadSimpleIcon, FolderSimpleIcon, GearSixIcon, HouseIcon, ShoppingCartIcon, UsersIcon, ArrowRightIcon, XIcon, SignOutIcon, WarningCircleIcon, MinusIcon } from '@phosphor-icons/react';
import { Brand } from './components/Brand';
import { Alert, Avatar, Badge, Button, Divider, IconButton, PopoverControl } from './components/ui';
import { AuthModal, AuthScreen } from './components/AuthModal';
import { GameOptions } from './components/GameOptions';
import { HomePage } from './pages/HomePage';
import { DownloadsPage } from './pages/DownloadsPage';
import { LibraryPage } from './pages/LibraryPage';
import { StorePage } from './pages/StorePage';
import { SettingsPage } from './pages/SettingsPage';
import { saturn, useLauncher } from './lib/launcher';
import { usePreferences } from './lib/preferences';
import { errorText, useActions } from './lib/actions';

type Page = 'home' | 'library' | 'downloads' | 'store' | 'settings';
const pages: Page[] = ['home', 'library', 'downloads', 'store', 'settings'];
const currentPage = (): Page => pages.includes(location.hash.slice(1) as Page) ? location.hash.slice(1) as Page : 'home';

export default function App() {
  const { t, preferences, error: preferenceError } = usePreferences();
  const { state, game, progress, native, sessionVerified, loading, error, refresh } = useLauncher();
  const [page, setPage] = useState<Page>(currentPage); const [authOpen, setAuthOpen] = useState(false); const [optionsOpen, setOptionsOpen] = useState(false);
  const [notice, setNotice] = useState<{ message: string; tone: 'info' | 'error' | 'success' } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notify = (message: string, tone: 'info' | 'error' | 'success' = 'info') => { if (noticeTimer.current) clearTimeout(noticeTimer.current); setNotice({message,tone}); noticeTimer.current = setTimeout(() => setNotice(null), tone === 'error' ? 12000 : 7000); };
  const actions = useActions(notify, () => setAuthOpen(true));
  useEffect(() => {
    document.documentElement.dataset.lite = String(preferences.lite);
    document.documentElement.style.setProperty('--frost', `${preferences.lite ? 0 : preferences.frost * .24}px`);
  }, [preferences.lite, preferences.frost]);
  const navigate = (next: Page) => { location.hash = next; setPage(next); };
  useEffect(() => { const listener = () => setPage(currentPage()); window.addEventListener('hashchange', listener); return () => { window.removeEventListener('hashchange', listener); if (noticeTimer.current) clearTimeout(noticeTimer.current); }; }, []);
  useEffect(() => {
    const update = () => document.documentElement.classList.toggle('window-inactive', document.hidden || !document.hasFocus());
    update(); window.addEventListener('focus', update); window.addEventListener('blur', update); document.addEventListener('visibilitychange', update);
    return () => { window.removeEventListener('focus', update); window.removeEventListener('blur', update); document.removeEventListener('visibilitychange', update); };
  }, []);
  const online = state?.online.mode === 'online' ? state.online : null;
  const account = online?.account;
  const name = account?.displayName ?? t('Mon compte', 'My account');
  const signedIn = !!account;
  const unlocked = native && sessionVerified && signedIn && !online?.offline;
  useEffect(() => { if (!unlocked) { setAuthOpen(false); setOptionsOpen(false); } }, [unlocked]);
  const updateAvailable = !!state?.launcherUpdate.available;
  const downloading = progress.download?.state === 'running';
  const title = page === 'home' ? t('CHAPITRE 2 · SAISON 3', 'CHAPTER 2 · SEASON 3') : page === 'settings' ? t('Paramètres', 'Settings') : page === 'downloads' ? t('Téléchargements', 'Downloads') : page === 'library' ? t('Bibliothèque', 'Library') : t('Boutique', 'Item shop');
  const navItems = [{page:'home' as const,label:t('Accueil','Home'),icon:HouseIcon},{page:'library' as const,label:t('Bibliothèque','Library'),icon:FolderSimpleIcon},{page:'downloads' as const,label:t('Téléchargements','Downloads'),icon:DownloadSimpleIcon},{page:'store' as const,label:t('Boutique','Item shop'),icon:ShoppingCartIcon},{page:'settings' as const,label:t('Paramètres','Settings'),icon:GearSixIcon}];
  async function logout() { if (!saturn) return; try { const result = await saturn.logout(); if (!result.ok) throw new Error(result.reason); await refresh(); notify(t('Tu es déconnecté.', 'You are signed out.')); } catch (failure) { notify(errorText(failure), 'error'); } }
  return <div className={`launcher-window page-${unlocked ? page : 'auth'} ${preferences.lite ? 'lite-mode' : ''} outline-${preferences.outline} ${native ? 'native-app' : 'web-preview'}`} style={{'--frost': `${preferences.frost * .24}px`, '--motion-steps': preferences.fps * 24} as CSSProperties}>
    <div className="world-background" aria-hidden /><div className="world-shade" aria-hidden /><div className="window-sheen" aria-hidden />
    <header className="titlebar"><div className="titlebar-brand"><Brand /><span className="version">v1.1.1 <span>BETA</span></span></div><div className={`titlebar-title ${unlocked && page === 'home' ? 'home-title' : ''}`}>{!unlocked ? t('Connexion','Sign in') : loading ? t('Connexion au launcher…','Connecting to launcher…') : title}</div>
      <div className="window-controls"><button className="window-minimize" aria-label={t('Réduire la fenêtre','Minimize window')} disabled={!native} onClick={() => void window.beta?.minimize()}><MinusIcon /></button><button className="window-close" aria-label={t('Fermer la fenêtre','Close window')} disabled={!native} onClick={() => void window.beta?.close()}><XIcon /></button></div>
    </header>
    {unlocked ? <>
    <div className="account-toolbar"><PopoverControl label={t('Mon compte','My account')} trigger={<Button className="profile-trigger"><Avatar name={name} /><span><strong>{name}</strong><small>{t(signedIn ? 'Compte SaturnFN' : 'Se connecter', signedIn ? 'SaturnFN account' : 'Sign in')}</small></span></Button>}>
      <div className="profile-popover-heading"><Avatar name={name} large /><div><h3>{name}</h3><p>{signedIn ? account.username : t('Bienvenue sur SaturnFN','Welcome to SaturnFN')}</p></div></div>{account && <p className="popover-account-id">{account.accountId}</p>}<Button onClick={() => { signedIn ? navigate('settings') : setAuthOpen(true); }}>{t(signedIn ? 'Gérer mon compte' : 'Se connecter', signedIn ? 'Manage account' : 'Sign in')}<ArrowRightIcon /></Button>{signedIn && <Button variant="quiet" onClick={() => void logout()}><SignOutIcon />{t('Se déconnecter','Sign out')}</Button>}
    </PopoverControl>
    <PopoverControl label={t('Amis','Friends')} trigger={<IconButton label={t('Amis','Friends')}><UsersIcon /></IconButton>}><h3>{t('Tes amis, en jeu.','Your friends, in game.')}</h3><p>{t('Retrouve ta liste d’amis dans le lobby Fortnite. Elle n’est pas disponible dans le launcher.','Find your friends list in the Fortnite lobby. It is not available in the launcher.')}</p></PopoverControl>
    <PopoverControl label={t('Notifications','Notifications')} trigger={<IconButton label={t('Notifications','Notifications')}><BellIcon />{updateAvailable && <span className="notification-badge">1</span>}</IconButton>}><h3>{t('Notifications','Notifications')}</h3>{updateAvailable ? <><p>{t('Une nouvelle version du launcher est publiée.','A new launcher version is published.')} <strong>{state!.launcherUpdate.available!.version}</strong></p><Button onClick={() => navigate('settings')}>{t('Voir les détails','View details')}<ArrowRightIcon /></Button></> : <p>{t('Aucune nouvelle notification.','No new notifications.')}</p>}{downloading && <p className="notification-download">{t('Ton build se télécharge.','Your build is downloading.')}</p>}</PopoverControl></div>
    <main className="page-main" key={page}>{page === 'home' ? <HomePage actions={actions} onDownloads={() => navigate('downloads')} onOptions={() => setOptionsOpen(true)} /> : page === 'downloads' ? <DownloadsPage actions={actions} /> : page === 'library' ? <LibraryPage actions={actions} onDownloads={() => navigate('downloads')} /> : page === 'store' ? <StorePage onHome={() => navigate('home')} /> : <SettingsPage onLogin={() => setAuthOpen(true)} notify={notify} />}</main>
    <footer className="launcher-footer">
      <nav className="bottom-nav" aria-label={t('Navigation principale','Main navigation')}>{navItems.map((item,index) => <span className="nav-item-wrap" key={item.page}>{index === 4 && <Divider />}<button aria-label={item.label} title={item.label} aria-current={page === item.page ? 'page' : undefined} className={`nav-button ${page === item.page ? 'nav-active' : ''}`} onClick={() => navigate(item.page)}><item.icon weight={page === item.page ? 'fill' : 'regular'} />{item.page === 'downloads' && downloading && <span className="nav-download-dot" />}<span className="nav-tooltip">{item.label}</span></button></span>)}</nav>
    </footer>
    {(error || preferenceError || (game?.error && page !== 'settings')) && !notice && <div className="persistent-error"><WarningCircleIcon /><span>{error || preferenceError || game?.error}</span><Button variant="quiet" onClick={() => void refresh()}>{t('Réessayer','Retry')}</Button></div>}
    <AuthModal open={authOpen} onOpenChange={setAuthOpen} /><GameOptions open={optionsOpen} onOpenChange={setOptionsOpen} actions={actions} notify={notify} />
    </> : <AuthScreen />}
    {notice && <div className="notice-toast"><Alert tone={notice.tone}>{notice.tone === 'success' ? <CheckCircleIcon /> : <WarningCircleIcon />}<span>{notice.message}</span><button aria-label={t('Fermer','Close')} onClick={() => setNotice(null)}><XIcon /></button></Alert></div>}
  </div>;
}
