import { useEffect, useRef, useState } from 'react';
import { LOCALES } from '@shared/i18n';
import type { Leaderboard, RankedPlayer } from '@shared/types';
import { cosmeticIconUrl } from '@/lib/cosmetics';
import { saturn } from '@/lib/launcher';
import { usePreferences } from '@/lib/preferences';
import { FriendsIcon, LeaderboardIcon, PerformanceIcon, RefreshIcon, SearchIcon, SoloIcon } from '../icons';
import { Button, IconButton, Portrait, Spinner, cx } from '../ui';

function Laurel({ rank }: { rank: number }) {
  return <span className="laurel">
    <svg viewBox="0 0 76 44" fill="currentColor" aria-hidden>
      {['', 'translate(76 0) scale(-1 1)'].map(transform => <g key={transform} transform={transform}>
        <path d="M31 40Q3 34 12 10" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M11 14Q10 6 18 2Q17 10 11 14 M10 20Q3 16 6 7Q11 12 10 20 M10 21Q10 13 17 11Q16 18 10 21
          M12 28Q3 26 2 17Q10 21 12 28 M13 29Q9 23 16 17Q17 23 13 29
          M19 35Q10 37 6 29Q14 29 19 35 M20 35Q13 32 18 24Q22 29 20 35
          M30 40Q22 45 15 39Q22 36 30 40 M29 40Q22 38 22 31Q29 33 29 40" />
      </g>)}
    </svg>
    <b>{rank}</b>
  </span>;
}

function Banner({ player, name, locale }: { player: RankedPlayer; name: string; locale: string }) {
  const [failed, setFailed] = useState(false);
  const url = cosmeticIconUrl(player.character);
  return <li className="leader-banner" data-place={player.rank}>
    {url && !failed && <div className="leader-art" aria-hidden>
      <img src={url} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    </div>}
    <Laurel rank={player.rank} />
    <strong title={name}>{name}</strong>
    <span className="leader-score"><PerformanceIcon />{player.hype.toLocaleString(locale)} Hype</span>
  </li>;
}

function Division({ value }: { value: number }) {
  return <span className="rank-division" data-league={value >= 8 ? 'champion' : value >= 5 ? 'contender' : 'open'}>
    <svg aria-hidden viewBox="0 0 32 28" fill="currentColor">
      <path d="M16 1 26 7 24 19 16 27 8 19 6 7Z" opacity=".26" />
      <path d="m16 2 9 5-2 12-7 7-7-7L7 7Z" stroke="currentColor" strokeWidth="1.7" fill="none" />
      <path d="m16 6 2.3 5 5 .7-3.7 3.6.9 5-4.5-2.5-4.5 2.5.9-5-3.7-3.6 5-.7Z" />
      <path d="M0 5 7 9 8 14 3 11ZM32 5 25 9 24 14 29 11ZM3 14 8 16 10 21 6 19ZM29 14 24 16 22 21 26 19Z" />
    </svg>
    <span>Division {value}</span>
  </span>;
}

export function LeaderboardPage() {
  const { t, preferences } = usePreferences();
  const locale = LOCALES[preferences.language];
  const [mode, setMode] = useState<keyof Leaderboard>('solo');
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const ownRow = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    async function load() {
      try {
        const next = await saturn!.getLeaderboard();
        if (active) { setBoard(next); setStatus('ready'); }
      } catch {
        if (active) setStatus('error');
      }
    }
    void load();
    return () => { active = false; };
  }, [revision]);

  const players = board?.[mode] ?? [];
  const me = players.find(player => player.self);
  const playerName = (player: RankedPlayer) => player.displayName ?? t('Anonyme', 'Anonymous');
  const matches = players.filter(player => playerName(player).toLowerCase().includes(query.trim().toLowerCase()));
  function goToRank() {
    setQuery('');
    requestAnimationFrame(() => {
      ownRow.current?.focus({ preventScroll: true });
      ownRow.current?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    });
  }

  return <div className="page leaderboard">
    <header className="page-head">
      <h1 className="title">Leaderboard</h1>
      <span className="page-note"><LeaderboardIcon />LateGame Arena</span>
      <span className="grow" />
      <div className="mode-switch" role="group" aria-label={t('Mode de jeu', 'Game mode')}>
        <button type="button" aria-pressed={mode === 'solo'} onClick={() => setMode('solo')}><SoloIcon />Solo</button>
        <button type="button" aria-pressed={mode === 'duo'} onClick={() => setMode('duo')}><FriendsIcon />Duo</button>
      </div>
      <IconButton tipSide="left" tip={t('Actualiser le classement', 'Refresh leaderboard')} disabled={status === 'loading'} onClick={() => setRevision(r => r + 1)}>
        <RefreshIcon className={status === 'loading' ? 'spin' : ''} />
      </IconButton>
    </header>
    {status === 'error' && <div className="notice notice-error" role="alert">
      {t('Impossible de charger le classement.', 'Could not load the leaderboard.')}
      <button type="button" className="link" onClick={() => setRevision(r => r + 1)}>{t('Réessayer', 'Retry')}</button>
    </div>}
    {!board && status === 'loading' && <p role="status" className="board-empty"><Spinner />{t('Chargement du classement…', 'Loading leaderboard…')}</p>}
    {board && (players.length === 0
      ? <p className="panel board-empty"><LeaderboardIcon />{t('Aucun joueur classé dans ce mode pour le moment.', 'No ranked players in this mode yet.')}</p>
      : <>
        <ol className="leader-podium" aria-label={t('Podium', 'Top three')}>
          {players.slice(0, 3).map(player => <Banner key={player.rank + ':' + player.character} player={player} name={playerName(player)} locale={locale} />)}
        </ol>
        <section aria-labelledby="ranking-title">
          <div className="rank-tools">
            <h2 id="ranking-title" className="shelf-title">{t('Classement général', 'Overall standings')}</h2>
            <span className="grow" />
            <label className="search"><SearchIcon /><input type="search" aria-label={t('Rechercher un joueur', 'Search players')}
              placeholder={t('Rechercher un joueur', 'Search players')} value={query} onChange={event => setQuery(event.target.value)} /></label>
            {me ? <Button onClick={goToRank}>{t('Mon rang', 'My rank')} <b>#{me.rank.toLocaleString(locale)}</b></Button>
              : <span className="page-note">{t('Non classé', 'Unranked')}</span>}
          </div>
          <div className="panel rank-panel">
            <table aria-labelledby="ranking-title">
              <thead><tr>
                <th scope="col">{t('Rang', 'Rank')}</th><th scope="col">{t('Joueur', 'Player')}</th><th scope="col">Division</th>
                <th scope="col">{t('Parties', 'Matches')}</th><th scope="col">{t('Victoires', 'Wins')}</th>
                <th scope="col">{t('Éliminations', 'Eliminations')}</th><th scope="col">Hype</th>
              </tr></thead>
              <tbody>{matches.map(player => <tr key={player.rank} data-place={player.rank} className={cx(player.self && 'is-me')}
                ref={player.self ? ownRow : undefined} tabIndex={player.self ? -1 : undefined}>
                <td>{player.rank <= 3 ? <Laurel rank={player.rank} /> : player.rank.toLocaleString(locale)}</td>
                <th scope="row"><span className="rank-player"><Portrait template={player.character} name={playerName(player)} />
                  <span title={playerName(player)}>{playerName(player)}</span>{player.self && <small>{t('Toi', 'You')}</small>}
                </span></th>
                <td><Division value={player.division} /></td>
                <td>{player.matches.toLocaleString(locale)}</td><td>{player.wins.toLocaleString(locale)}</td>
                <td>{player.eliminations.toLocaleString(locale)}</td><td><PerformanceIcon />{player.hype.toLocaleString(locale)}</td>
              </tr>)}</tbody>
            </table>
            {!matches.length && <div className="board-empty" role="status">{t('Aucun joueur trouvé.', 'No players found.')}
              <Button onClick={() => setQuery('')}>{t('Effacer la recherche', 'Clear search')}</Button>
            </div>}
          </div>
        </section>
      </>)}
  </div>;
}
