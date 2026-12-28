import { ACCOUNT_ID_PATTERN, COSMETIC_TYPES, DISPLAY_NAME_PATTERN } from '@shared/constants';
import type { AccountSummary, CosmeticName, Friend, FriendRequest, FriendRequestResult, FriendsList, Language, MatchRecord, NewsItem, OnlineAccount,
  Leaderboard, RankedPlayer, ShopCatalog, ShopOffer } from '@shared/types';

export type OnlineSession = { account: OnlineAccount; token: string; expiresAt: string };
/** A news entry as the server sends it (GET /v1/news): `image` is a file name under <server>/images/. */
export type RemoteNews = Omit<NewsItem, 'image'> & { image: string | null };
/** What the server sees of this account's game (GET /v1/me/presence), for the Discord presence. `party.key` only groups the
 *  members' presences (it never joins the party); `match` comes from the member meta the game writes during a match. */
export type ServerPresence = { game: 'offline' | 'lobby' | 'playing'; party: { key: string; size: number; playlist: string | null } | null;
  match: { playersLeft: number | null; startedAt: number | null } | null; matchmaking: { state: string; mode: string | null } };
/** The account's Arena standing (GET /v1/me/arena, Tools/Lobby/arena.js standing). */
export type ArenaStanding = { division: number; hype: number; league: 'open' | 'contender' | 'champion' };
/** The account's LateGame Arena standings (GET /v1/me/lategame): the same scale, one ranking per format. */
export type LateGameStandings = { solo: ArenaStanding; duo: ArenaStanding };
/** unreachable: no answer (or the proxy's 5xx), so the saved session may still be used; unauthorized: the session is over. */
export type OnlineErrorKind = 'unreachable' | 'unauthorized' | 'rejected';
export class OnlineError extends Error {
  constructor(message: string, readonly kind: OnlineErrorKind) { super(message); }
}

const UNREACHABLE = 'Le serveur SaturnFN est injoignable. Vérifie ta connexion internet, puis réessaie.';
const UNEXPECTED = 'Le serveur SaturnFN a répondu de façon inattendue. Réessaie plus tard.';
const EXPIRED = 'Ta session SaturnFN a expiré. Reconnecte-toi.';

/** The server's origin, or null when none is configured (local mode). Plain http only for this Mac itself (development). */
export function normalizeServerUrl(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`Adresse du serveur SaturnFN invalide : ${value}`); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error(`Le serveur SaturnFN doit utiliser https:// (${value}).`);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error(`Indique seulement l’adresse du serveur SaturnFN, sans chemin : ${url.origin}`);
  return url.origin;
}

function parseAccount(json: any): OnlineAccount {
  const { accountId, username, displayName } = json ?? {};
  if (typeof accountId !== 'string' || !ACCOUNT_ID_PATTERN.test(accountId) || typeof username !== 'string' || !DISPLAY_NAME_PATTERN.test(username) ||
      typeof displayName !== 'string' || !DISPLAY_NAME_PATTERN.test(displayName)) throw new OnlineError(UNEXPECTED, 'rejected');
  return { accountId, username, displayName };
}
function parseSession(json: any): OnlineSession {
  const account = parseAccount(json);
  if (typeof json.token !== 'string' || !/^[a-f0-9]{64}$/.test(json.token) || typeof json.expiresAt !== 'string') throw new OnlineError(UNEXPECTED, 'rejected');
  return { account, token: json.token, expiresAt: json.expiresAt };
}
const numberOrNull = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const templateOrNull = (value: unknown) => typeof value === 'string' && /^Athena[A-Za-z]{2,30}:[A-Za-z0-9_.-]{1,100}$/.test(value) ? value : null;
const MATCH_RESULTS = new Set(['completed', 'failed', 'cancelled']);
function parseMatch(value: any): MatchRecord | null {
  if (!value || typeof value.id !== 'string' || typeof value.mode !== 'string' || typeof value.startedAt !== 'string') return null;
  return { id: value.id, mode: value.mode, startedAt: value.startedAt, endedAt: typeof value.endedAt === 'string' ? value.endedAt : null,
    durationSeconds: numberOrNull(value.durationSeconds) ?? 0, xpGained: numberOrNull(value.xpGained) ?? 0,
    result: MATCH_RESULTS.has(value.result) ? value.result : null };
}
/** The account page's summary (Server/Multiplayer/server.js summary), checked field by field. */
function parseSummary(json: any): AccountSummary {
  if (!json || typeof json.displayName !== 'string' || !Array.isArray(json.cosmetics)) throw new OnlineError(UNEXPECTED, 'rejected');
  const equipped = json.equipped ?? {};
  return {
    displayName: json.displayName.slice(0, 16), level: numberOrNull(json.level), xp: numberOrNull(json.xp), vbucks: numberOrNull(json.vbucks),
    equipped: { character: templateOrNull(equipped.character), pickaxe: templateOrNull(equipped.pickaxe), glider: templateOrNull(equipped.glider),
      backpack: templateOrNull(equipped.backpack) },
    cosmetics: COSMETIC_TYPES.map(type => {
      const entry = json.cosmetics.find((item: any) => item?.type === type);
      return { type, owned: numberOrNull(entry?.owned) ?? 0, available: numberOrNull(entry?.available) ?? 0 };
    }),
    matchesPlayed: numberOrNull(json.matchesPlayed) ?? 0, playtimeSeconds: numberOrNull(json.playtimeSeconds) ?? 0,
    lastMatch: parseMatch(json.lastMatch), recentXp: Array.isArray(json.recentXp) ? json.recentXp.map((xp: unknown) => numberOrNull(xp) ?? 0).slice(-20) : [],
  };
}
const IMAGE_NAME = /^[A-Za-z0-9_-]{1,100}\.png$/;
function parseNews(json: any): RemoteNews[] {
  if (!Array.isArray(json)) throw new OnlineError(UNEXPECTED, 'rejected');
  return json.filter(item => item && typeof item.title === 'string').slice(0, 20).map(item => ({ id: String(item.id ?? item.title), title: item.title,
    body: typeof item.body === 'string' ? item.body : '', image: typeof item.image === 'string' && IMAGE_NAME.test(item.image) ? item.image : null }));
}

const nonnegativeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const cosmeticText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 100;
/** An item's in-game name, or none when absent or malformed: the shop still opens, with names read from the ids. */
const cosmeticName = (value: any): CosmeticName | null =>
  value && cosmeticText(value.en) && cosmeticText(value.fr) ? { en: value.en.trim(), fr: value.fr.trim() } : null;
/** Reject incomplete/foreign catalogues rather than displaying an invented wallet or price. */
function parseShop(json: any): ShopCatalog {
  const invalid = () => { throw new OnlineError(UNEXPECTED, 'rejected'); };
  if (!json || !nonnegativeInteger(json.vbucks) || typeof json.expiresAt !== 'string'
    || !Number.isFinite(Date.parse(json.expiresAt)) || !Array.isArray(json.offers) || json.offers.length > 500) return invalid();
  const ids = new Set<string>();
  const offers: ShopOffer[] = json.offers.map((offer: any) => {
    if (!offer || typeof offer.offerId !== 'string' || !offer.offerId.trim() || offer.offerId.length > 256 || ids.has(offer.offerId)
      || !['daily', 'featured'].includes(offer.section) || offer.currency !== 'MtxCurrency'
      || !nonnegativeInteger(offer.price) || !nonnegativeInteger(offer.regularPrice) || offer.regularPrice < offer.price
      || typeof offer.owned !== 'boolean' || !Array.isArray(offer.items) || !offer.items.length || offer.items.length > 100) return invalid();
    ids.add(offer.offerId);
    const items = offer.items.map((item: any) => {
      const templateId = templateOrNull(item?.templateId);
      if (!templateId || !nonnegativeInteger(item.quantity) || item.quantity === 0) return invalid();
      const name = cosmeticName(item.name);
      return { templateId, quantity: item.quantity as number, ...(name ? { name } : {}) };
    });
    return { offerId: offer.offerId, section: offer.section, price: offer.price, regularPrice: offer.regularPrice,
      currency: 'MtxCurrency', owned: offer.owned, items };
  });
  return { vbucks: json.vbucks, expiresAt: json.expiresAt, offers };
}

const FRIEND_STATES = new Set<Friend['state']>(['playing', 'game', 'launcher', 'offline']);
/** The friends page (Server/Multiplayer/social.js launcherFriends): entries that do not read as a player are left out. */
function parseFriends(json: any): FriendsList {
  if (!json || !Array.isArray(json.friends) || !Array.isArray(json.incoming) || !Array.isArray(json.outgoing)) throw new OnlineError(UNEXPECTED, 'rejected');
  const person = (entry: any): FriendRequest | null => entry && typeof entry.accountId === 'string' && ACCOUNT_ID_PATTERN.test(entry.accountId)
    && typeof entry.displayName === 'string' && DISPLAY_NAME_PATTERN.test(entry.displayName)
    ? { accountId: entry.accountId, displayName: entry.displayName, since: typeof entry.since === 'string' ? entry.since : '' } : null;
  const people = (list: any[]) => list.slice(0, 500).map(person).filter((entry): entry is FriendRequest => entry !== null);
  const friends = json.friends.slice(0, 500).flatMap((entry: any): Friend[] => {
    const base = person(entry);
    if (!base) return [];
    const character = templateOrNull(entry.character);
    return [{ ...base, state: FRIEND_STATES.has(entry.state) ? entry.state : 'offline',
      activity: typeof entry.activity === 'string' ? entry.activity.replace(/\s+/g, ' ').trim().slice(0, 80) : '',
      character: character?.startsWith('AthenaCharacter:') ? character : null }];
  });
  return { friends, incoming: people(json.incoming), outgoing: people(json.outgoing) };
}
const integerIn = (value: unknown, min: number, max: number) => Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
function parsePresence(json: any): ServerPresence {
  if (!json || !['offline', 'lobby', 'playing'].includes(json.game) || typeof json.matchmaking?.state !== 'string') throw new OnlineError(UNEXPECTED, 'rejected');
  const party = json.party, match = json.match, startedAt = typeof match?.startedAt === 'string' ? Date.parse(match.startedAt) : NaN;
  return {
    game: json.game,
    party: party && typeof party.key === 'string' && /^[a-f0-9]{32}$/.test(party.key) && integerIn(party.size, 1, 16)
      ? { key: party.key, size: party.size, playlist: typeof party.playlist === 'string' && /^Playlist_[A-Za-z0-9_]{1,64}$/.test(party.playlist) ? party.playlist : null }
      : null,
    match: match && typeof match === 'object'
      ? { playersLeft: integerIn(match.playersLeft, 1, 100) ? match.playersLeft : null, startedAt: Number.isFinite(startedAt) ? startedAt : null } : null,
    matchmaking: { state: json.matchmaking.state.slice(0, 32), mode: typeof json.matchmaking.mode === 'string' ? json.matchmaking.mode.slice(0, 32) : null },
  };
}
function parseArena(json: any): ArenaStanding {
  if (!json || !integerIn(json.division, 1, 10) || !integerIn(json.hype, 0, 2147483647) || !['open', 'contender', 'champion'].includes(json.league))
    throw new OnlineError(UNEXPECTED, 'rejected');
  return { division: json.division, hype: json.hype, league: json.league };
}

function parseRanking(rows: unknown): RankedPlayer[] {
  if (!Array.isArray(rows) || rows.length > 101) throw new OnlineError(UNEXPECTED, 'rejected');
  let hasSelf = false;
  return rows.map((row, index) => {
    if (!row || typeof row.self !== 'boolean' || (row.self && hasSelf)
      || (index < 100 ? row.rank !== index + 1 : !row.self || !integerIn(row.rank, 101, Number.MAX_SAFE_INTEGER))
      || (row.displayName !== null && (typeof row.displayName !== 'string' || !DISPLAY_NAME_PATTERN.test(row.displayName)))
      || !integerIn(row.division, 1, 10) || !integerIn(row.hype, 0, 2147483647)
      || ![row.wins, row.matches, row.eliminations].every(nonnegativeInteger) || row.wins > row.matches)
      throw new OnlineError(UNEXPECTED, 'rejected');
    hasSelf ||= row.self;
    const { rank, self, displayName, division, hype, wins, matches, eliminations } = row;
    return { rank, self, displayName, character: displayName ? templateOrNull(row.character) : null, division, hype, wins, matches, eliminations };
  });
}

function parseFriendResult(json: any): FriendRequestResult {
  if (json?.result !== 'requested' && json?.result !== 'accepted') throw new OnlineError(UNEXPECTED, 'rejected');
  return { result: json.result, ...parseFriends(json) };
}

/** The SaturnFN server's account API (Server/Multiplayer/server.js). Errors carry the server's own French sentence. */
export class OnlineClient {
  /** `launcherVersion` goes with every request (X-SaturnFN-Launcher): the server refuses sign-in and Jouer to an outdated launcher. */
  constructor(readonly server: string, private readonly fetchImpl: typeof fetch = fetch, private readonly timeoutMs = 10000,
    private readonly launcherVersion: string | null = null) {}

  private async call(route: string, { method = 'GET', body, token, headers = {} }: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {}): Promise<any> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.server + route, {
        method, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: 'application/json', ...(this.launcherVersion ? { 'X-SaturnFN-Launcher': this.launcherVersion } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new OnlineError(UNREACHABLE, 'unreachable'); }
    if (response.status === 204) return null;
    let json: any = null;
    try { json = await response.json(); } catch { /* not JSON: a proxy page or another site */ }
    if (response.ok && json && typeof json === 'object') return json;
    const message = typeof json?.message === 'string' && json.message.trim() ? json.message.trim().slice(0, 200) : null;
    if (response.status === 401 && json?.error === 'invalid_token') throw new OnlineError(message ?? EXPIRED, 'unauthorized');
    if (response.status >= 500) throw new OnlineError(UNREACHABLE, 'unreachable');
    throw new OnlineError(response.status >= 400 && message ? message : UNEXPECTED, 'rejected');
  }

  async login(username: string, password: string): Promise<OnlineSession> {
    return parseSession(await this.call('/v1/auth/login', { method: 'POST', headers: { 'X-SaturnFN-Renew': '1' }, body: { username, password } }));
  }
  async register(username: string, password: string, invite: string): Promise<OnlineSession> {
    return parseSession(await this.call('/v1/auth/register', { method: 'POST', headers: { 'X-SaturnFN-Renew': '1' }, body: { username, password, invite } }));
  }
  async renew(token: string): Promise<OnlineSession> {
    return parseSession(await this.call('/v1/auth/refresh', { method: 'POST', token }));
  }
  async verify(token: string): Promise<{ account: OnlineAccount; expiresAt?: string }> {
    const json = await this.call('/v1/me', { token, headers: { 'X-SaturnFN-Renew': '1' } });
    return { account: parseAccount(json), ...(typeof json.expiresAt === 'string' ? { expiresAt: json.expiresAt } : {}) };
  }
  async me(token: string): Promise<OnlineAccount> { return parseAccount(await this.call('/v1/me', { token })); }
  async rename(token: string, displayName: string): Promise<OnlineAccount> {
    return parseAccount(await this.call('/v1/me', { method: 'PATCH', token, body: { displayName } }));
  }
  async logout(token: string): Promise<void> { await this.call('/v1/auth/logout', { method: 'POST', token }); }
  /** The game's one-time login code for this Jouer (-AUTH_TYPE=exchangecode); the game then talks to the server itself.
   *  `engineVersion`: the installed SaturnFN files, which the server also wants current (none for a repository checkout). */
  async exchangeCode(token: string, engineVersion: string | null = null): Promise<string> {
    const json = await this.call('/v1/auth/exchange', { method: 'POST', token, headers: engineVersion ? { 'X-SaturnFN-Engine': engineVersion } : {} });
    if (typeof json?.code !== 'string' || !/^[a-f0-9]{32}$/.test(json.code)) throw new OnlineError(UNEXPECTED, 'rejected');
    return json.code;
  }
  /** What the account page shows: level, XP, locker counts and matches, all kept by the server. */
  async summary(token: string): Promise<AccountSummary> { return parseSummary(await this.call('/v1/me/summary', { token })); }
  async leaderboard(token: string): Promise<Leaderboard> {
    const json = await this.call('/v1/leaderboard', { token });
    return { solo: parseRanking(json.solo), duo: parseRanking(json.duo) };
  }
  async shop(token: string): Promise<ShopCatalog> { return parseShop(await this.call('/v1/shop', { token })); }
  async purchase(token: string, offerId: string, expectedPrice: number): Promise<ShopCatalog> {
    return parseShop(await this.call('/v1/shop/purchase', { method: 'POST', token, body: { offerId, expectedPrice } }));
  }
  async news(language: Language): Promise<RemoteNews[]> { return parseNews(await this.call(`/v1/news?lang=${language}`)); }
  async friends(token: string): Promise<FriendsList> { return parseFriends(await this.call('/v1/friends', { token })); }
  async presence(token: string): Promise<ServerPresence> { return parsePresence(await this.call('/v1/me/presence', { token })); }
  async arena(token: string): Promise<ArenaStanding> { return parseArena(await this.call('/v1/me/arena', { token })); }
  async lateGame(token: string): Promise<LateGameStandings> {
    const json: any = await this.call('/v1/me/lategame', { token });
    return { solo: parseArena(json?.solo), duo: parseArena(json?.duo) };
  }
  /** A request by pseudo, or the acceptance of a received request by its accountId. */
  async addFriend(token: string, target: { displayName: string } | { accountId: string }): Promise<FriendRequestResult> {
    return parseFriendResult(await this.call('/v1/friends', { method: 'POST', token, body: target }));
  }
  async removeFriend(token: string, accountId: string): Promise<FriendsList> {
    return parseFriends(await this.call('/v1/friends/remove', { method: 'POST', token, body: { accountId } }));
  }
}
