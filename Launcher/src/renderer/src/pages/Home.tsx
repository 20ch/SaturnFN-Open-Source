import { useState } from 'react';
import type { NewsItem } from '@shared/types';
import { formatDuration } from '@shared/format';
import { LOCALES } from '@shared/i18n';
import type { Actions } from '@/lib/actions';
import { MODE_LABELS } from '@/lib/cosmetics';
import { isOnline, sortFriends, useFriends } from '@/lib/friends';
import { useLauncher } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import type { Navigate } from '../App';
import { friendStatus } from '../components/Friends';
import { AddFriendIcon, ChevronIcon, ClockIcon, DownloadIcon, FolderIcon, GameIcon, HistoryIcon, OptionsIcon, PlayIcon, StarIcon } from '../icons';
import { useGameState } from '../status';
import { Button, IconButton, Modal, Portrait, Row, Spinner, Vbucks } from '../ui';

const VbucksGlyph = () => <img className="row-vbucks" src="./assets/vbucks.png" alt="" draggable={false} />;

function ago(iso: string, language: 'fr' | 'en') {
  const minutes = Math.round((Date.parse(iso) - Date.now()) / 60_000);
  const format = new Intl.RelativeTimeFormat(LOCALES[language], { numeric: 'auto' });
  if (!Number.isFinite(minutes)) return '';
  if (Math.abs(minutes) < 60) return format.format(minutes, 'minute');
  if (Math.abs(minutes) < 60 * 36) return format.format(Math.round(minutes / 60), 'hour');
  return format.format(Math.round(minutes / 1440), 'day');
}

/** Liner's album page, for the season: the cover, its name, Play; then the news and what you have been up to. */
export function HomePage({ actions, onNavigate, onFriends }: { actions: Actions; onNavigate: Navigate; onFriends(): void }) {
  const { account, news } = useLauncher();
  const [article, setArticle] = useState<NewsItem | null>(null);
  const { t, preferences } = usePreferences();
  const { list } = useFriends();
  const status = useGameState(actions.pending);
  const language = preferences.language;
  const number = new Intl.NumberFormat(LOCALES[language]);
  const friends = list ? sortFriends(list.friends) : [];
  const online = friends.filter(isOnline).length;
  const last = account?.lastMatch ?? null;

  return <div className="page home">
    <header className="hero">
      <div className="hero-cover"><img src="./assets/ocean.png" alt="" draggable={false} /></div>
      <div className="hero-body">
        <h1 className="title title-hero">Fortnite</h1>
        <p className="hero-sub">{t('Chapitre 2, saison 3', 'Chapter 2, Season 3')}</p>
        <div className="hero-actions">
          <Button variant="light" className="btn-play" disabled={status.launching || status.running} onClick={() => status.installed ? void actions.play() : onNavigate('library')}>
            {status.launching ? <Spinner /> : status.installed ? <PlayIcon /> : <DownloadIcon />}{status.playLabel}
          </Button>
          <IconButton tip={t('Options de Fortnite', 'Fortnite options')} onClick={() => onNavigate('settings', 'fortnite')}><OptionsIcon /></IconButton>
          <Button onClick={() => void actions.importBuild()} disabled={actions.pending === 'import'}><FolderIcon />{t('Importer un build', 'Import a build')}</Button>
        </div>
      </div>
    </header>

    <section className="shelf" aria-labelledby="news-title">
      <h2 className="shelf-title" id="news-title">{t('À la une', 'Featured')}</h2>
      <div className="news">
        {news.map(item => <button type="button" className="news-card" key={item.id} onClick={() => setArticle(item)}>
          <span className="news-art"><img src={item.image ?? './assets/ocean.png'} alt="" draggable={false} /></span>
          <strong>{item.title}<ChevronIcon /></strong>
        </button>)}
        {news.length < 2 && <button type="button" className="news-card" onClick={() => onNavigate('shop')}>
          <span className="news-art"><img src="./assets/shop-cart.png" alt="" draggable={false} /></span>
          <strong>{t('Boutique', 'Item shop')}<ChevronIcon /></strong>
        </button>}
        <button type="button" className="news-card" onClick={() => onNavigate('leaderboard')}>
          <span className="news-art"><img src="./assets/podium-gold.webp" alt="" draggable={false} /></span>
          <strong>Leaderboard <span>LateGame Arena</span><ChevronIcon /></strong>
        </button>
      </div>
    </section>

    <Modal open={!!article} onOpenChange={open => { if (!open) setArticle(null); }} title={article?.title ?? ''}
      className="news-modal" closeLabel={t('Fermer', 'Close')}>
      {article && <>
        <img src={article.image ?? './assets/ocean.png'} alt="" draggable={false} />
        <p>{article.body}</p>
      </>}
    </Modal>

    <div className="split">
      <section className="shelf" aria-labelledby="season-title">
        <h2 className="shelf-title" id="season-title">{t('Ta saison', 'Your season')}</h2>
        <div className="panel list">
          {!account ? <p className="list-empty">{t('Chargement de ton compte…', 'Loading your account…')}</p> : <>
            {account.level !== null && <Row icon={StarIcon} title={t(`Niveau ${number.format(account.level)}`, `Level ${number.format(account.level)}`)}>
              {account.xp !== null && <span>{number.format(account.xp)} XP</span>}
            </Row>}
            {account.vbucks !== null && <Row icon={VbucksGlyph} title="V-Bucks"><Vbucks amount={account.vbucks} language={LOCALES[language]} /></Row>}
            <Row icon={HistoryIcon} title={t('Parties jouées', 'Matches played')}><span>{number.format(account.matchesPlayed)}</span></Row>
            <Row icon={ClockIcon} title={t('Temps de jeu', 'Time played')}><span>{formatDuration(account.playtimeSeconds)}</span></Row>
            {last && <Row icon={GameIcon} title={t('Dernière partie', 'Last match')} detail={`${MODE_LABELS[last.mode] ?? last.mode}, ${ago(last.endedAt ?? last.startedAt, language)}`}>
              {last.xpGained > 0 && <span className="row-gain">+{number.format(last.xpGained)} XP</span>}
            </Row>}
          </>}
        </div>
      </section>

      <section className="shelf" aria-labelledby="friends-title">
        <div className="shelf-head">
          <h2 className="shelf-title" id="friends-title">{t('Tes amis', 'Friends')}{list && <span className="online-count">{t(`${online} en ligne`, `${online} online`)}</span>}</h2>
          <button type="button" className="link" onClick={onFriends}>{t('Tous tes amis', 'All friends')}</button>
        </div>
        <div className="panel list">
          {!list ? <p className="list-empty">{t('Chargement de tes amis…', 'Loading your friends…')}</p>
            : friends.length === 0 ? <div className="list-empty">
                <p>{t('Ajoute tes amis pour jouer ensemble.', 'Add your friends to play together.')}</p>
                <Button onClick={onFriends}><AddFriendIcon />{t('Ajouter un ami', 'Add a friend')}</Button>
              </div>
            : friends.slice(0, 5).map(friend => <div key={friend.accountId} className="row friend-row" data-state={friend.state}>
                <Portrait template={friend.character} name={friend.displayName} className="friend-face" />
                <div className="row-copy"><span className="row-title">{friend.displayName}</span><span className="row-detail">{friendStatus(friend, t)}</span></div>
                <span className="row-end"><span className="dot" aria-hidden /></span>
              </div>)}
        </div>
      </section>
    </div>
  </div>;
}
