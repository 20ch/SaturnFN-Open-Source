import { expect, test, vi } from 'vitest';
import type { GameStatus, LauncherState, SaturnEvent } from '@shared/types';
import { normalizePreferredItemSlots } from '@shared/preferred-item-slots';
import type { DiscordActivity } from '../src/main/discord-presence';
import { createLauncherActivity, discordActivity, type ActivitySnapshot } from '../src/main/launcher-activity';
import type { MatchActivity } from '../src/main/match-agent';
import { OnlineError, type ArenaStanding, type ServerPresence } from '../src/main/online';

const SITE = 'https://saturnfn.example.com';
const PARTY = 'b'.repeat(32);
const snapshot = (patch: Partial<ActivitySnapshot> = {}): ActivitySnapshot => ({
  language: 'fr', view: 'home', account: 'Nova', task: null, game: { launching: false, client: 'stopped', match: 'idle' },
  match: null, server: null, arena: null, lateGame: null, since: { launcher: 1000, game: null, queue: null, match: null }, ...patch });
const server = (patch: Partial<ServerPresence> = {}): ServerPresence => ({
  game: 'lobby', party: { key: PARTY, size: 1, playlist: 'Playlist_DefaultSquad' }, match: null, matchmaking: { state: 'idle', mode: null }, ...patch });
const inGame = { launching: false, client: 'running' as const, match: 'idle' };
const lines = (activity: DiscordActivity) => [activity.details, activity.state];

test('the launcher: its page or setup screen, and what it is installing', () => {
  expect(discordActivity(snapshot(), SITE)).toEqual({ type: 0, details: 'Dans le launcher', state: 'Sur l’accueil', timestamps: { start: 1000 },
    assets: { large_image: `${SITE}/assets/saturn-logo.png`, large_text: 'Pseudo SaturnFN : Nova' },
    buttons: [{ label: 'Lancer SaturnFN', url: `${SITE}/?lancer` }, { label: 'Télécharger SaturnFN', url: `${SITE}/` }] });
  expect(discordActivity(snapshot({ view: 'store' }), SITE).state).toBe('Regarde la boutique');
  expect(discordActivity(snapshot({ view: 'login', account: null }), SITE).assets?.large_text).toBe('SaturnFN');
  expect(discordActivity(snapshot({ view: 'library', task: { kind: 'download', percent: 42 } }), SITE).state).toBe('Télécharge Fortnite 13.40 (42 %)');
  expect(lines(discordActivity(snapshot({ game: { launching: true, client: 'stopped', match: 'idle' } }), SITE))).toEqual(['Lance Fortnite', 'Chargement du jeu']);
  // Discord refuses buttons without https: a development server gets none.
  expect(discordActivity(snapshot(), 'http://127.0.0.1:3560').buttons).toBeUndefined();
  expect(discordActivity(snapshot(), 'http://127.0.0.1:3560').assets?.large_image).toBe('https://saturnfn.invalid/assets/saturn-logo.png');
  expect(discordActivity(snapshot(), null).buttons).toBeUndefined();
});

test('the lobby: the playlist, the party size Discord shows, then the search', () => {
  expect(discordActivity(snapshot({ game: inGame, since: { launcher: 1000, game: 5000, queue: null, match: null } }), SITE))
    .toMatchObject({ details: 'Dans le lobby', state: 'Prêt à jouer', timestamps: { start: 5000 } });
  const alone = discordActivity(snapshot({ game: inGame, server: server() }), SITE);
  expect([...lines(alone), alone.party]).toEqual(['Dans le lobby · Squads', 'Prêt à jouer', { id: PARTY, size: [1, 4] }]);
  const party = discordActivity(snapshot({ game: inGame, server: server({ party: { key: PARTY, size: 2, playlist: 'Playlist_DefaultDuo' } }) }), SITE);
  expect([...lines(party), party.party]).toEqual(['Dans le lobby · Duo', 'En groupe', { id: PARTY, size: [2, 2] }]);
  // Solo has no party to show.
  expect(discordActivity(snapshot({ game: inGame, server: server({ party: { key: PARTY, size: 1, playlist: 'Playlist_DefaultSolo' } }) }), SITE).party)
    .toBeUndefined();
  const queued = discordActivity(snapshot({ game: inGame, server: server({ matchmaking: { state: 'queued', mode: 'squad' } }),
    since: { launcher: 1000, game: 5000, queue: 9000, match: null } }), SITE);
  expect([...lines(queued), queued.timestamps]).toEqual(['Recherche une partie · Squads', 'Dans la file d’attente', { start: 9000 }]);
  // The server's view only counts while Fortnite is open.
  expect(discordActivity(snapshot({ server: server() }), SITE).details).toBe('Dans le launcher');
});

test('a match: its steps, then the players left the game reports, or the real players the server grouped', () => {
  const match: MatchActivity = { mode: 'duo', players: 3 };
  const at = (step: string, patch: Partial<ActivitySnapshot> = {}) => discordActivity(snapshot({ game: { ...inGame, match: step }, match,
    since: { launcher: 1000, game: 5000, queue: null, match: step === 'running' ? 20000 : null }, ...patch }), SITE);
  expect(lines(at('starting'))).toEqual(['Partie Duo', 'Prépare la partie']);
  expect(lines(at('travelling'))).toEqual(['Partie Duo', 'Rejoint l’île']);
  expect([...lines(at('running')), at('running').timestamps]).toEqual(['En partie · Duo', '3 joueurs réels', { start: 20000 }]);
  const reported = at('running', { server: server({ game: 'playing', party: { key: PARTY, size: 2, playlist: 'Playlist_DefaultDuo' },
    match: { playersLeft: 12, startedAt: 18000 } }) });
  expect([...lines(reported), reported.timestamps, reported.party]).toEqual(['En partie · Duo', 'Plus que 12 en vie', { start: 18000 }, { id: PARTY, size: [2, 2] }]);
  expect(at('running', { match: { mode: 'solo', players: 1 } }).state).toBe('Contre des bots');
  expect(lines(discordActivity(snapshot({ game: { ...inGame, match: 'running' } }), SITE))).toEqual(['En partie', 'Contre des bots']);
});

// French groups thousands with a narrow no-break space (Intl, fr-FR).
test('the Arena: division, league and hype in the lobby and in a match', () => {
  const arena: ArenaStanding = { division: 5, hype: 1250, league: 'contender' };
  const lobby = discordActivity(snapshot({ game: inGame, arena,
    server: server({ party: { key: PARTY, size: 1, playlist: 'Playlist_ShowdownAlt_Solo' } }) }), SITE);
  expect([...lines(lobby), lobby.party]).toEqual(['Dans le lobby · Arène Solo', 'Ligue des prétendants · 1\u202f250 points de hype', undefined]);
  const match = discordActivity(snapshot({ game: { ...inGame, match: 'running' }, arena, match: { mode: 'arena', players: 4 } }), SITE);
  expect(lines(match)).toEqual(['Arène Solo · Division 5', 'Ligue des prétendants · 1\u202f250 points de hype']);
  // Without the standing (an older server), the mode alone.
  expect(lines(discordActivity(snapshot({ game: { ...inGame, match: 'running' }, match: { mode: 'arena', players: 4 } }), SITE)))
    .toEqual(['En partie · Arène Solo', '4 joueurs réels']);
});

test('English launchers get English presences', () => {
  const en = (patch: Partial<ActivitySnapshot>) => discordActivity(snapshot({ language: 'en', ...patch }), SITE);
  expect(en({}).buttons).toEqual([{ label: 'Launch SaturnFN', url: `${SITE}/?lancer` }, { label: 'Download SaturnFN', url: `${SITE}/` }]);
  expect([...lines(en({})), en({}).assets?.large_text]).toEqual(['In the launcher', 'On the home page', 'SaturnFN name: Nova']);
  expect(lines(en({ game: inGame, server: server({ party: { key: PARTY, size: 3, playlist: 'Playlist_DefaultSquad' } }) })))
    .toEqual(['In the lobby · Squads', 'In a party']);
  expect(lines(en({ game: { ...inGame, match: 'running' }, match: { mode: 'arena', players: 2 },
    arena: { division: 8, hype: 12000, league: 'champion' }, server: server({ match: { playersLeft: 2, startedAt: null } }) })))
    .toEqual(['Arena Solo · Division 8', '2 still alive']);
});

const launcherState = (patch: Partial<LauncherState['settings']> = {}): LauncherState => ({
  fortForge: { status: 'loading' },
  settings: { introSeen: true, setupStep: 'done', buildRoot: '/build', installDir: null, lastLaunchedBuildRoot: null, language: 'fr',
    bubbleWrapBuilds: true, performanceMode: false, stretchedResolution: '', resetOnRelease: false, disablePreEdit: false, dualKeybinds: false, preferredItemSlots: normalizePreferredItemSlots(null), ...patch },
  manifest: { status: 'unconfigured', error: '' }, system: { arch: 'arm64', rosettaNeeded: false, rosettaInstalled: false, macosVersion: '' },
  launcherUpdate: { currentVersion: 'dev', available: null, status: 'unsupported', error: null },
  engine: { root: '/engine', version: null, isRepo: true, updateAvailable: null },
  online: { mode: 'online', server: SITE, account: { accountId: 'a'.repeat(32), username: 'nova', displayName: 'Nova' }, offline: false },
  defaultInstallDir: '/SaturnFN', language: 'fr' });
const gameEvent = (status: Partial<GameStatus>): SaturnEvent =>
  ({ type: 'game', status: { backend: 'running', client: 'stopped', match: 'idle', launching: false, lastLine: null, error: null, ...status } });

function tracker(presence: () => Promise<ServerPresence>, arena: () => Promise<ArenaStanding> = async () => ({ division: 1, hype: 0, league: 'open' })) {
  const published: DiscordActivity[] = [];
  let clock = 1000, match: MatchActivity | null = null;
  const serverPresence = vi.fn(presence), arenaStanding = vi.fn(arena);
  const lateGameStanding = vi.fn(async () => ({ solo: { division: 3, hype: 600, league: 'open' as const }, duo: { division: 5, hype: 1500, league: 'contender' as const } }));
  const activity = createLauncherActivity({ publish: value => published.push(value), language: 'fr', website: SITE, now: () => clock,
    matchActivity: () => match, serverPresence, arenaStanding, lateGameStanding, pollMs: 40, arenaMs: 1000, unsupportedMs: 10000 });
  return { activity, serverPresence, arenaStanding, lateGameStanding, last: () => published.at(-1)!,
    tick: (ms: number) => { clock += ms; }, setMatch: (value: MatchActivity) => { match = value; } };
}

test('follows the window, Fortnite and the server, and stops reading the server once Fortnite closes', async () => {
  const t = tracker(async () => server({ party: { key: PARTY, size: 2, playlist: 'Playlist_DefaultDuo' } }));
  expect(t.last().state).toBe('Ouvre SaturnFN');
  t.activity.observe({ type: 'state', state: launcherState({ introSeen: false }) });
  expect(t.last().state).toBe('Découvre SaturnFN');
  t.activity.observe({ type: 'state', state: launcherState() });
  t.activity.navigated('http://localhost:5173/#store');
  expect(lines(t.last())).toEqual(['Dans le launcher', 'Regarde la boutique']);
  expect(t.serverPresence).not.toHaveBeenCalled();

  t.tick(4000);
  t.activity.observe(gameEvent({ client: 'running' }));
  await vi.waitFor(() => expect(t.last().details).toBe('Dans le lobby · Duo'));
  expect([t.last().state, t.last().timestamps, t.last().party]).toEqual(['En groupe', { start: 5000 }, { id: PARTY, size: [2, 2] }]);
  await vi.waitFor(() => expect(t.serverPresence.mock.calls.length).toBeGreaterThan(1));

  t.activity.observe(gameEvent({ client: 'stopped' }));
  const calls = t.serverPresence.mock.calls.length;
  expect(lines(t.last())).toEqual(['Dans le launcher', 'Regarde la boutique']);
  await new Promise(resolve => setTimeout(resolve, 120));
  expect(t.serverPresence).toHaveBeenCalledTimes(calls);
  t.activity.stop();
});

test('an Arena lobby reads the standing; an older server without the presence route is asked again much later', async () => {
  const t = tracker(async () => server({ party: { key: PARTY, size: 1, playlist: 'Playlist_ShowdownAlt_Solo' } }),
    async () => ({ division: 3, hype: 640, league: 'open' }));
  t.activity.observe({ type: 'state', state: launcherState() });
  t.activity.observe(gameEvent({ client: 'running' }));
  await vi.waitFor(() => expect(t.last().state).toBe('Ligue ouverte · 640 points de hype'));
  expect(t.arenaStanding).toHaveBeenCalledTimes(1);
  t.activity.stop();

  const old = tracker(async () => { throw new OnlineError('Route inconnue.', 'rejected'); });
  old.activity.observe(gameEvent({ client: 'running' }));
  await vi.waitFor(() => expect(old.serverPresence).toHaveBeenCalledTimes(1));
  await new Promise(resolve => setTimeout(resolve, 150));
  expect(old.serverPresence).toHaveBeenCalledTimes(1);
  expect(lines(old.last())).toEqual(['Dans le lobby', 'Prêt à jouer']);
  old.activity.stop();
});

test('a match counts from its start and reads the server again at each step', async () => {
  const t = tracker(async () => server({ game: 'playing', match: { playersLeft: 7, startedAt: null } }));
  t.activity.observe(gameEvent({ client: 'running' }));
  await vi.waitFor(() => expect(t.serverPresence).toHaveBeenCalled());
  t.setMatch({ mode: 'squad', players: 6 });
  t.tick(30000);
  t.activity.observe(gameEvent({ client: 'running', match: 'running' }));
  await vi.waitFor(() => expect(t.last().state).toBe('Plus que 7 en vie'));
  expect([t.last().details, t.last().timestamps]).toEqual(['En partie · Squads', { start: 31000 }]);
  t.activity.stop();
});

test('LateGame Arena shows its own division and hype, per format, and a duo as a party of two', () => {
  const lateGame = { solo: { division: 3, hype: 600, league: 'open' as const }, duo: { division: 5, hype: 1250, league: 'contender' as const } };
  const inGameNow = { launching: false, client: 'running' as const, match: 'idle' as const };
  const lobby = discordActivity(snapshot({ game: inGameNow, lateGame, arena: { division: 9, hype: 12000, league: 'champion' },
    server: server({ game: 'lobby', party: { key: 'k', size: 2, playlist: 'Playlist_Showdown_Duos' } }) }), SITE);
  expect([lobby.details, lobby.party]).toEqual(['Dans le lobby · LateGame Arène Duo', { id: 'k', size: [2, 2] }]);
  const match = discordActivity(snapshot({ game: { ...inGameNow, match: 'running' }, lateGame, match: { mode: 'lategame_solo', players: 8 } }), SITE);
  expect(lines(match)).toEqual(['LateGame Arène Solo · Division 3', 'Ligue ouverte · 600 points de hype']);
  const unread = discordActivity(snapshot({ game: { ...inGameNow, match: 'running' }, match: { mode: 'lategame_duo', players: 6 } }), SITE);
  expect(lines(unread)).toEqual(['En partie · LateGame Arène Duo', '6 joueurs réels']);
  const noPlayers = discordActivity(snapshot({ game: { ...inGameNow, match: 'running' }, match: { mode: 'lategame_duo' } as never }), SITE);
  expect(noPlayers.state).not.toBe('Contre des bots');
});

test('the LateGame standing is read only for a LateGame mode', async () => {
  const t = tracker(async () => server({ game: 'playing' }));
  t.activity.observe({ type: 'game', status: { launching: false, client: 'running', match: 'running' } } as never);
  expect(t.lateGameStanding).not.toHaveBeenCalled();
  t.setMatch({ mode: 'lategame_duo', players: 6 });
  t.activity.observe({ type: 'game', status: { launching: false, client: 'running', match: 'running' } } as never);
  expect(t.lateGameStanding).toHaveBeenCalledTimes(1);
  expect(t.arenaStanding).not.toHaveBeenCalled();
  t.activity.stop();
});
