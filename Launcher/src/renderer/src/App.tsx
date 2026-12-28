import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useActions, type Notify } from '@/lib/actions';
import { FriendsProvider } from '@/lib/friends';
import { useLauncher } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import { activeProgress } from '@/lib/progress';
import { AuthScreen } from './components/Auth';
import { Backdrop, type Scene } from './components/Backdrop';
import { Garland, SantaHat, Snowfall, isChristmasSeason } from './components/Christmas';
import { FriendsSheet } from './components/Friends';
import { PlayBar } from './components/PlayBar';
import { UpdateNotice } from './components/UpdateNotice';
import { CloseIcon, ErrorIcon, GameIcon, HomeIcon, InfoIcon, LeaderboardIcon, MinimizeIcon, SettingsIcon, ShopIcon, SuccessIcon, type Icon } from './icons';
import { HomePage } from './pages/Home';
import { LeaderboardPage } from './pages/Leaderboard';
import { LibraryPage } from './pages/Library';
import { SettingsPage, type SettingsTab } from './pages/Settings';
import { ShopPage } from './pages/Shop';
import { Button, cx } from './ui';
import { translate } from '@shared/i18n';

export type Page = 'home' | 'shop' | 'leaderboard' | 'library' | 'settings';
export type Navigate = (page: Page, tab?: SettingsTab) => void;
type Route = { page: Page; tab: SettingsTab };

const PAGES: Page[] = ['home', 'shop', 'leaderboard', 'library', 'settings'];
const SETTINGS_TABS: SettingsTab[] = ['fortnite', 'launcher', 'appearance', 'installation', 'account'];
// Each page tints the window with its own season picture.
const SCENES: Record<Page, Scene> = { home: 'ocean', shop: 'sunset', leaderboard: 'arena', library: 'chapter', settings: 'saturn' };

function readRoute(): Route {
  const [page, tab] = location.hash.slice(1).split('/');
  return {
    page: PAGES.includes(page as Page) ? page as Page : 'home',
    tab: SETTINGS_TABS.includes(tab as SettingsTab) ? tab as SettingsTab : 'fortnite',
  };
}

export default function App() {
  const { t, preferences, error: preferenceError } = usePreferences();
  const { state, game, progress, native, sessionVerified, error, refresh } = useLauncher();
  const [route, setRoute] = useState<Route>(readRoute);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const [notice, setNotice] = useState<{ message: string; tone: 'info' | 'error' | 'success'; id: number } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify: Notify = useCallback((message, tone = 'info') => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice({ message, tone, id: Date.now() });
    noticeTimer.current = setTimeout(() => setNotice(null), tone === 'error' ? 12000 : 6000);
  }, []);
  const actions = useActions(notify, () => void refresh());
  const navigate: Navigate = (page, tab) => {
    const next = { page, tab: tab ?? (page === 'settings' ? route.tab : 'fortnite') };
    location.hash = page === 'settings' ? `settings/${next.tab}` : page;
    setRoute(next);
  };

  useEffect(() => {
    const listener = () => setRoute(readRoute());
    window.addEventListener('hashchange', listener);
    return () => { window.removeEventListener('hashchange', listener); if (noticeTimer.current) clearTimeout(noticeTimer.current); };
  }, []);
  useEffect(() => {
    const update = () => document.documentElement.classList.toggle('window-inactive', document.hidden || !document.hasFocus());
    update();
    window.addEventListener('focus', update); window.addEventListener('blur', update); document.addEventListener('visibilitychange', update);
    return () => { window.removeEventListener('focus', update); window.removeEventListener('blur', update); document.removeEventListener('visibilitychange', update); };
  }, []);

  const online = state?.online.mode === 'online' ? state.online : null;
  const unlocked = native && sessionVerified && !!online?.account && !online.offline;
  useEffect(() => { if (!unlocked) setFriendsOpen(false); }, [unlocked]);

  const downloading = activeProgress(progress)?.task === 'download';
  const nav: Array<{ page: Page; label: string; icon: Icon; showDot?: boolean }> = [
    { page: 'home', label: t('Accueil', 'Home'), icon: HomeIcon },
    { page: 'shop', label: t('Boutique', 'Item shop'), icon: ShopIcon },
    { page: 'leaderboard', label: 'Leaderboard', icon: LeaderboardIcon },
    { page: 'library', label: t('Bibliothèque', 'Library'), icon: GameIcon, showDot: downloading },
    { page: 'settings', label: t('Paramètres', 'Settings'), icon: SettingsIcon, showDot: Boolean(state?.launcherUpdate.available) },
  ];
  const style = {
    '--glass-blur': `${preferences.lite ? 0 : Math.round(6 + preferences.frost * .22)}px`,
    '--eq-steps': preferences.fps === 30 ? 6 : 12,
  } as CSSProperties;
  const problem = error || preferenceError || (game?.error && route.page !== 'settings' ? game.error : null);
  const christmas = preferences.christmas && isChristmasSeason();

  return <FriendsProvider><div className={cx('app', preferences.lite && 'is-lite', native ? 'is-native' : 'is-web', !unlocked && 'is-locked', unlocked && friendsOpen && 'has-sheet', christmas && 'is-noel')} style={style}>
    <Backdrop scene={unlocked ? SCENES[route.page] : 'saturn'} />
    {christmas && !preferences.lite && <Snowfall fps={preferences.fps} />}
    {christmas && <Garland />}

    <header className="topbar">
      <div className="window-pill">
        <button type="button" className="window-minimize" aria-label={t('Réduire la fenêtre', 'Minimize window')} disabled={!native} onClick={() => void window.beta?.minimize()}><MinimizeIcon /></button>
        <button type="button" className="window-close" aria-label={t('Fermer la fenêtre', 'Close window')} disabled={!native} onClick={() => void window.beta?.close()}><CloseIcon /></button>
      </div>
    </header>

    {unlocked ? <>
      <nav className="rail" aria-label={t('Navigation principale', 'Main navigation')}>
        <span className="rail-brand-wrap">
          <img className="rail-brand" src="./assets/saturn-logo.png" alt="SaturnFN" draggable={false} />
          {christmas && <SantaHat className="santa-hat" />}
        </span>
        <div className="rail-group">
          <span aria-hidden className="rail-highlight" style={{ '--current': nav.findIndex(item => item.page === route.page) } as CSSProperties} />
          {nav.map(item => {
          const current = route.page === item.page;
          return <button key={item.page} type="button" className="rail-item" aria-label={item.label} data-tip={item.label} data-tip-side="right"
            aria-current={current ? 'page' : undefined} onClick={() => navigate(item.page)}>
            <item.icon weight={current ? 'Bold' : 'Linear'} />{item.showDot && <span className="rail-dot" aria-hidden />}
          </button>;
        })}</div>
      </nav>

      <main className="stage" key={route.page}>
        {problem && !notice && <div className="banner" role="alert"><ErrorIcon /><span>{translate(preferences.language, problem)}</span><Button variant="ghost" onClick={() => void refresh()}>{t('Réessayer', 'Retry')}</Button></div>}
        {route.page === 'home' ? <HomePage actions={actions} onNavigate={navigate} onFriends={() => setFriendsOpen(true)} />
          : route.page === 'shop' ? <ShopPage />
          : route.page === 'leaderboard' ? <LeaderboardPage key={online.account?.accountId} />
          : route.page === 'library' ? <LibraryPage actions={actions} />
          : <SettingsPage tab={route.tab} onTab={tab => navigate('settings', tab)} notify={notify} />}
      </main>

      <PlayBar actions={actions} notify={notify} onNavigate={navigate} friendsOpen={friendsOpen} onFriends={() => setFriendsOpen(open => !open)} />
      <FriendsSheet open={friendsOpen} onClose={() => setFriendsOpen(false)} />
    </> : <AuthScreen />}

    <UpdateNotice />
    {notice && <div key={notice.id} className={cx('toast', `toast-${notice.tone}`)} role={notice.tone === 'error' ? 'alert' : 'status'}>
      {notice.tone === 'success' ? <SuccessIcon /> : notice.tone === 'error' ? <ErrorIcon /> : <InfoIcon />}
      <span>{notice.message}</span>
      <button type="button" aria-label={t('Fermer', 'Close')} onClick={() => setNotice(null)}><CloseIcon /></button>
    </div>}
  </div></FriendsProvider>;
}
