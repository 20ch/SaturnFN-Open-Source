import { LOCALES, translate, type Params } from '@shared/i18n';
import type { GameStatus, Language, LauncherState, SaturnEvent, TaskProgress } from '@shared/types';
import type { DiscordActivity } from './discord-presence';
import type { PresenceSources } from './controller';
import type { ArenaStanding, LateGameStandings, ServerPresence } from './online';
import { OnlineError } from './online';

// The Discord presence follows what the launcher actually sees: its own window and tasks, Fortnite's process, the match its
// agent runs (match-agent.ts) and, while Fortnite is open, the game as the SaturnFN server sees it (GET /v1/me/presence:
// party, playlist, queue, players left) with the competitive standings (GET /v1/me/arena and /v1/me/lategame).

export type LauncherPage = 'home' | 'library' | 'store' | 'settings';
const PAGES: LauncherPage[] = ['home', 'library', 'store', 'settings'];
type Mode = 'solo' | 'duo' | 'squad' | 'arena' | 'lategame_solo' | 'lategame_duo';
const MODE_NAMES: Record<Mode, string> = { solo: 'Solo', duo: 'Duo', squad: 'Squads', arena: 'Arène Solo', lategame_solo: 'LateGame Arène Solo', lategame_duo: 'LateGame Arène Duo' };
const TEAM_SIZES: Record<Mode, number> = { solo: 1, duo: 2, squad: 4, arena: 1, lategame_solo: 1, lategame_duo: 2 };
// The playlists the server queues (Server/Multiplayer/matchmaking.js PLAYLISTS).
const PLAYLIST_MODES: Record<string, Mode> = { playlist_defaultsolo: 'solo', playlist_defaultduo: 'duo', playlist_defaultsquad: 'squad',
  playlist_showdownalt_solo: 'arena', playlist_showdown_solo: 'lategame_solo', playlist_showdown_duos: 'lategame_duo' };
const LEAGUES: Record<ArenaStanding['league'], string> = { open: 'Ligue ouverte', contender: 'Ligue des prétendants', champion: 'Ligue des champions' };
const MATCH_STEPS: Record<string, string> = { starting: 'Prépare la partie', assigned: 'Partie trouvée', travelling: 'Rejoint l’île',
  listening: 'Attend les autres joueurs' };

/** Everything the presence is made of; `since` holds the starts Discord counts up from (milliseconds since 1970). */
export type ActivitySnapshot = {
  language: Language;
  /** The window's setup screen, or the page of the signed-in launcher. */
  view: 'loading' | 'intro' | 'login' | 'setup' | LauncherPage;
  account: string | null;
  task: { kind: 'download' | 'extract' | 'engine' | 'prepare'; percent: number } | null;
  game: Pick<GameStatus, 'launching' | 'client' | 'match'>;
  match: ReturnType<PresenceSources['matchActivity']>;
  server: ServerPresence | null;
  arena: ArenaStanding | null;
  lateGame: LateGameStandings | null;
  since: { launcher: number; game: number | null; queue: number | null; match: number | null };
};
const VIEWS: Record<ActivitySnapshot['view'], string> = {
  loading: 'Ouvre SaturnFN', intro: 'Découvre SaturnFN', login: 'Se connecte à son compte', setup: 'Installe SaturnFN',
  home: 'Sur l’accueil', library: 'Dans la bibliothèque', store: 'Regarde la boutique', settings: 'Dans les paramètres',
};
const TASKS: Record<NonNullable<ActivitySnapshot['task']>['kind'], string> = { download: 'Télécharge Fortnite 13.40 ({percent} %)',
  extract: 'Installe Fortnite 13.40 ({percent} %)', engine: 'Met à jour SaturnFN', prepare: 'Prépare les fichiers du jeu' };

const isMode = (value: unknown): value is Mode => typeof value === 'string' && Object.hasOwn(MODE_NAMES, value);
const playlistMode = (playlist: string | null | undefined): Mode | null => playlist ? PLAYLIST_MODES[playlist.toLowerCase()] ?? null : null;
const isLateGame = (mode: unknown) => mode === 'lategame_solo' || mode === 'lategame_duo';
const searching = (server: ServerPresence | null) => ['ticket', 'queued'].includes(server?.matchmaking.state ?? '');

/** The window's screen, decided as the window does (renderer lib/screens.ts), then its page. */
function launcherView(state: LauncherState, page: LauncherPage): ActivitySnapshot['view'] {
  if (state.online.mode !== 'online') return page;
  if (!state.settings.introSeen) return 'intro';
  if (!state.online.account && state.settings.setupStep !== 'pseudo') return 'login';
  return state.settings.setupStep !== 'done' ? 'setup' : page;
}

/** The Discord activity of a moment of the launcher, in its language. `website` (https) carries the two buttons. */
export function discordActivity(snapshot: ActivitySnapshot, website: string | null): DiscordActivity {
  const { language, server, match, arena, lateGame, since } = snapshot;
  const t = (text: string, params?: Params) => translate(language, text, params);
  const number = (value: number) => new Intl.NumberFormat(LOCALES[language]).format(value);
  const inMatch = snapshot.game.match !== 'idle', inGame = inMatch || snapshot.game.client === 'running';
  const queued = !inMatch && inGame && searching(server);
  const searchMode = server?.matchmaking.mode;
  const mode = (inMatch ? match?.mode : null) ?? (queued && isMode(searchMode) ? searchMode : null)
    ?? (inGame ? playlistMode(server?.party?.playlist) : null);
  const modeName = mode ? t(MODE_NAMES[mode]) : null;
  // The ranking this mode plays for: the Arena's, or LateGame's own for its format.
  const ranked = mode === 'arena' ? arena : mode === 'lategame_solo' ? lateGame?.solo ?? null : mode === 'lategame_duo' ? lateGame?.duo ?? null : null;
  const standing = ranked ? t('{league} · {hype} points de hype', { league: t(LEAGUES[ranked.league]), hype: number(ranked.hype) }) : null;
  const playersLeft = inMatch ? server?.match?.playersLeft ?? null : null;
  let details: string, state: string, start: number | null;

  if (inMatch) {
    const running = snapshot.game.match === 'running';
    details = ranked && modeName ? t('{mode} · Division {division}', { mode: modeName, division: ranked.division })
      : modeName ? t(running ? 'En partie · {mode}' : 'Partie {mode}', { mode: modeName }) : t('En partie');
    state = !running ? t(MATCH_STEPS[snapshot.game.match] ?? 'Prépare la partie')
      : playersLeft ? t('Plus que {count} en vie', { count: playersLeft })
      : standing ?? (match?.players && match.players > 1 ? t('{count} joueurs réels', { count: match.players })
        : mode === 'arena' || isLateGame(mode) ? t('Prépare la partie') : t('Contre des bots'));
    start = running ? server?.match?.startedAt ?? since.match : since.game;
  } else if (snapshot.game.launching) {
    details = t('Lance Fortnite');
    state = t('Chargement du jeu');
    start = since.launcher;
  } else if (inGame) {
    const grouped = (server?.party?.size ?? 1) > 1;
    details = queued ? (modeName ? t('Recherche une partie · {mode}', { mode: modeName }) : t('Recherche une partie'))
      : modeName ? t('Dans le lobby · {mode}', { mode: modeName }) : t('Dans le lobby');
    state = grouped ? t('En groupe') : standing ?? (queued ? t('Dans la file d’attente') : t('Prêt à jouer'));
    start = queued ? since.queue ?? since.game : since.game;
  } else {
    details = t('Dans le launcher');
    state = snapshot.task ? t(TASKS[snapshot.task.kind], { percent: snapshot.task.percent }) : t(VIEWS[snapshot.view]);
    start = since.launcher;
  }

  // Share the website artwork rather than a separately uploaded Discord asset.
  const logoSite = website?.startsWith('https://') ? website : 'https://saturnfn.invalid';
  const activity: DiscordActivity = { type: 0, details, state,
    assets: { large_image: `${logoSite}/assets/saturn-logo.png`, large_text: snapshot.account ? t('Pseudo SaturnFN : {name}', { name: snapshot.account }) : 'SaturnFN' } };
  if (start !== null) activity.timestamps = { start };
  // Discord shows "(2 of 4)" next to the state; a lone player in Solo or Arena has no party to show.
  const party = inGame ? server?.party : null;
  if (party) {
    const max = Math.max(party.size, mode ? TEAM_SIZES[mode] : party.size);
    if (max > 1) activity.party = { id: party.key, size: [party.size, max] };
  }
  if (website?.startsWith('https://'))
    activity.buttons = [{ label: t('Lancer SaturnFN'), url: `${website}/?lancer` }, { label: t('Télécharger SaturnFN'), url: `${website}/` }];
  return activity;
}

export type LauncherActivityDeps = PresenceSources & {
  publish(activity: DiscordActivity): void;
  language: Language;
  /** The SaturnFN website (its "Lancer SaturnFN" page opens saturnfn://launch); null shows no buttons. */
  website: string | null;
  now?: () => number;
  /** How often the server's view of the game is read while Fortnite is open, and how long an Arena standing is kept. */
  pollMs?: number;
  arenaMs?: number;
  /** The next try after a server without GET /v1/me/presence (an older VPS). */
  unsupportedMs?: number;
};

export type LauncherActivity = { observe(event: SaturnEvent): void; navigated(url: string): void; stop(): void };

/** Follows the launcher's events (SaturnEvent) and window page, and publishes the matching activity, starting now. */
export function createLauncherActivity(deps: LauncherActivityDeps): LauncherActivity {
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? 10000, arenaMs = deps.arenaMs ?? 60000, unsupportedMs = deps.unsupportedMs ?? 300000;
  let page: LauncherPage = 'home', launcherState: LauncherState | null = null, stopped = false;
  const snapshot: ActivitySnapshot = { language: deps.language, view: 'loading', account: null, task: null,
    game: { launching: false, client: 'stopped', match: 'idle' }, match: null, server: null, arena: null, lateGame: null,
    since: { launcher: now(), game: null, queue: null, match: null } };
  let pollTimer: ReturnType<typeof setTimeout> | null = null, polling = false, arenaAt = -Infinity, arenaReading = false, lateGameAt = -Infinity, lateGameReading = false;
  const gameOpen = () => snapshot.game.client === 'running' || snapshot.game.match !== 'idle';

  function render() {
    if (stopped) return;
    snapshot.match = deps.matchActivity();
    snapshot.since.queue = searching(snapshot.server) ? snapshot.since.queue ?? now() : null;
    const arenaMode = snapshot.match?.mode === 'arena' || snapshot.server?.matchmaking.mode === 'arena'
      || playlistMode(snapshot.server?.party?.playlist) === 'arena';
    if (arenaMode && gameOpen() && now() - arenaAt > arenaMs) void readArena();
    const lateGameMode = isLateGame(snapshot.match?.mode) || isLateGame(snapshot.server?.matchmaking.mode)
      || isLateGame(playlistMode(snapshot.server?.party?.playlist));
    if (lateGameMode && gameOpen() && now() - lateGameAt > arenaMs) void readLateGame();
    deps.publish(discordActivity(snapshot, deps.website));
  }

  async function readArena() {
    if (arenaReading) return;
    arenaReading = true; arenaAt = now();
    try { snapshot.arena = await deps.arenaStanding(); } catch { /* the presence stays without the standing */ }
    finally { arenaReading = false; }
    render();
  }

  async function readLateGame() {
    if (lateGameReading) return;
    lateGameReading = true; lateGameAt = now();
    try { snapshot.lateGame = await deps.lateGameStanding(); } catch { /* the presence stays without the standing */ }
    finally { lateGameReading = false; }
    render();
  }

  function schedule(delay: number) {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    if (stopped || !gameOpen()) return;
    pollTimer = setTimeout(() => { pollTimer = null; void poll(); }, delay);
    pollTimer.unref?.();
  }
  async function poll() {
    if (polling || stopped || !gameOpen()) return;
    polling = true;
    let next = pollMs;
    try { snapshot.server = await deps.serverPresence(); }
    catch (error) {
      snapshot.server = null;
      if (error instanceof OnlineError && error.kind === 'rejected') next = unsupportedMs;
    } finally { polling = false; }
    // Fortnite may have closed while the server answered.
    if (!gameOpen()) snapshot.server = null;
    render();
    schedule(next);
  }

  function observeTask({ task, state, done, total }: TaskProgress) {
    if (task !== 'download' && task !== 'extract' && task !== 'engine' && task !== 'prepare') return;
    if (state !== 'running') { if (snapshot.task?.kind === task) snapshot.task = null; return; }
    snapshot.task = { kind: task, percent: total > 0 ? Math.min(100, Math.floor(done / total * 100)) : 0 };
  }

  function observe(event: SaturnEvent) {
    if (event.type === 'state') {
      launcherState = event.state;
      snapshot.language = event.state.language;
      snapshot.account = event.state.online.mode === 'online' ? event.state.online.account?.displayName ?? null : null;
      snapshot.view = launcherView(event.state, page);
    } else if (event.type === 'progress') observeTask(event.progress);
    else if (event.type === 'game') {
      const { launching, client, match } = event.status, before = snapshot.game;
      if (client === 'running' && before.client !== 'running') snapshot.since.game = now();
      if (match === 'running' && before.match !== 'running') snapshot.since.match = now();
      if (match === 'idle') snapshot.since.match = null;
      // A ranked match moves the hype: the standing is read again once it ends.
      if (match === 'idle' && before.match !== 'idle') arenaAt = lateGameAt = -Infinity;
      snapshot.game = { launching, client, match };
      if (!gameOpen()) { snapshot.server = null; snapshot.since.game = null; schedule(0); }
      // A step of Fortnite or of the match: the server's view is read again at once.
      else if (client !== before.client || match !== before.match) schedule(0);
    } else return;
    render();
  }

  render();
  return {
    observe,
    /** The window's location (its #page). */
    navigated(url: string) {
      let hash = '';
      try { hash = new URL(url).hash.slice(1); } catch { /* not a URL */ }
      page = PAGES.includes(hash as LauncherPage) ? hash as LauncherPage : 'home';
      if (launcherState) snapshot.view = launcherView(launcherState, page);
      render();
    },
    stop() { stopped = true; schedule(0); },
  };
}
