'use strict';
// The game's own services, in Epic's formats, as the Fortnite 13.40 Mac client calls them: its login (the launcher's exchange code,
// then refresh tokens), each account's profiles, the lobby's content, the game's files, friends and parties (social.js) and matchmaking
// (matchmaking.js). LocalServiceRedirect.dylib sends the client's Epic URLs here. Until 17/10/2026 a lobby ran on each Mac
// (Tools/Lobby/server.js, still the repo's offline lobby); its answers are kept, per account.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EpicError } = require('./social');
const { MatchError } = require('./matchmaking');
const { GIFT_SENDER, ShopError } = require('./game-profiles');
const { rules: arena } = require('./arena');
const lateGame = require('./lategame-rules');

const CLIENT_ID = 'saturnfn-fortnite';
const EXCHANGE_TTL_MS = 30 * 60 * 1000;
const BODY_LIMIT = 1024 * 1024;
// A request without a game session: the login form and the few small bodies the game sends before it.
const ANONYMOUS_BODY_LIMIT = 64 * 1024;
const EXCHANGE_CODES_PER_ACCOUNT = 16;
// The game's settings file (ClientSettings.Sav) is a few hundred kilobytes.
const CLOUD_FILE_LIMIT = 4 * 1024 * 1024, CLOUD_FILES_PER_ACCOUNT = 16;
const CLOUD_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const ID = /^[a-f0-9]{32}$/;
// Telemetry and feedback are read and dropped.
const DROPPED = pathname => pathname.includes('/datarouter/') || pathname.includes('/telemetry/') || pathname.endsWith('/api/v1/fortnite/feedback') ||
  pathname.startsWith('/fortnite/api/feedback/');
// The listen host's MCP heartbeat (several a minute during a match): only its failures are worth a line.
const SESSION_HEARTBEAT = /^\/fortnite\/api\/matchmaking\/session\/[a-f0-9]{32}\/heartbeat$/;
const now = () => new Date().toISOString();

/** The game's routes; everything else (/v1/..., /epic/...) belongs to server.js. */
const GAME_PREFIXES = ['/account/', '/fortnite/', '/lightswitch/', '/content/', '/party/', '/friends/', '/presence/', '/images/', '/datarouter/',
  '/telemetry/', '/api/v1/', '/statsproxy/', '/affiliate/', '/waitingroom/', '/catalog/', '/socialban/', '/content-controls/', '/eulatracking/',
  '/launcher/', '/events/'];
const isGamePath = pathname => GAME_PREFIXES.some(prefix => pathname.startsWith(prefix));

class GameError extends Error {
  constructor(status, code, message, vars = []) { super(message); this.status = status; this.code = code; this.vars = vars; }
  body() {
    return { errorCode: `errors.com.epicgames.${this.code}`, errorMessage: this.message, messageVars: this.vars, numericErrorCode: this.status,
      originatingService: 'saturnfn', intent: 'prod' };
  }
}
const unauthorized = () => new GameError(401, 'common.authentication.token_verification_failed', 'Session SaturnFN expirée : relance Fortnite depuis le launcher.');
const notFound = message => new GameError(404, 'common.not_found', message || 'Route inconnue du serveur SaturnFN.');
const forbidden = () => new GameError(403, 'common.missing_permission', 'Ce compte ne peut pas agir pour un autre.');

/** The hotfix files (Tools/Lobby/CloudStorage) with this server's XMPP and QoS addresses in place of the repo lobby's 127.0.0.1. */
function hotfixFiles(directory, { xmpp, qos }) {
  const files = new Map();
  for (const name of fs.readdirSync(directory).filter(file => file.endsWith('.ini')).sort()) {
    let text = fs.readFileSync(path.join(directory, name), 'utf8');
    if (name === 'DefaultEngine.ini') {
      text = text.replace(/^bUseSSL=.*$/gm, `bUseSSL=${xmpp.tls ? 'true' : 'false'}`)
        .replace(/^ServerAddr=.*$/gm, `ServerAddr="${xmpp.host}"`).replace(/^ServerPort=.*$/gm, `ServerPort=${xmpp.port}`)
        .replace(/^Domain=.*$/gm, `Domain=${xmpp.domain}`)
        .replace(/Servers\[0\]=\(Address="[^"]*",Port=\d+\)/g, `Servers[0]=(Address="${qos.address}",Port=${qos.port})`);
    }
    const data = Buffer.from(text);
    files.set(name, { data, hash: crypto.createHash('sha1').update(data).digest('hex'), hash256: crypto.createHash('sha256').update(data).digest('hex'),
      uploaded: fs.statSync(path.join(directory, name)).mtime.toISOString() });
  }
  return files;
}

function createGame({ store, social, profiles, matchmaking, game, network, publicUrl = null, clock = Date.now, log = console.log }) {
  const season = require(path.join(game.lobby, 'season.js'));
  const hotfixes = hotfixFiles(path.join(game.lobby, 'CloudStorage'), network);
  const shop = { templates: new Set(game.templates), metadata: game.metadata };
  const exchangeCodes = new Map();

  /** A one-time code for `-AUTH_TYPE=exchangecode`: the launcher asks for one at each Jouer (POST /v1/auth/exchange). */
  function exchangeCode(accountId) {
    const time = clock();
    for (const [code, entry] of exchangeCodes) if (entry.expiresAt <= time) exchangeCodes.delete(code);
    // An account's oldest unused codes go first: a loop of requests cannot grow this map without bound.
    const unused = [...exchangeCodes].filter(([, entry]) => entry.accountId === accountId);
    for (const [code] of unused.slice(0, Math.max(0, unused.length - EXCHANGE_CODES_PER_ACCOUNT + 1))) exchangeCodes.delete(code);
    const code = crypto.randomBytes(16).toString('hex');
    exchangeCodes.set(code, { accountId, expiresAt: time + EXCHANGE_TTL_MS });
    return { code, expiresAt: new Date(time + EXCHANGE_TTL_MS).toISOString() };
  }
  function redeem(code) {
    const entry = typeof code === 'string' ? exchangeCodes.get(code) : undefined;
    exchangeCodes.delete(code);
    return entry && entry.expiresAt > clock() ? entry.accountId : null;
  }

  const bearer = req => (String(req.headers.authorization || '').match(/^bearer\s+([a-f0-9]{64})$/i) || [])[1]?.toLowerCase() ?? null;
  const accountOf = req => store.sessionAccount(bearer(req), ['game']);
  const requireAccount = req => { const account = accountOf(req); if (!account) throw unauthorized(); return account; };
  const own = (account, id) => { if (id !== account.accountId) throw forbidden(); };
  const fullAccount = account => ({ id: account.accountId, displayName: account.displayName, name: account.displayName, email: `${account.accountId}@saturnfn`,
    failedLoginAttempts: 0, lastLogin: now(), numberOfDisplayNameChanges: 0, ageGroup: 'UNKNOWN', headless: false, country: 'FR', lastName: '',
    preferredLanguage: 'fr', canUpdateDisplayName: false, tfaEnabled: true, emailVerified: true, minorVerified: false, minorExpected: false,
    minorStatus: 'NOT_MINOR', hasHashedEmail: false, externalAuths: {}, cabinedMode: false });
  function tokens(account) {
    const access = store.createSession(account.accountId, 'Fortnite', { scope: 'game', oauth: 'access' });
    const refresh = store.createSession(account.accountId, 'Fortnite refresh', { scope: 'game', oauth: 'refresh', pairedAccess: access.token });
    const seconds = iso => Math.max(0, Math.round((Date.parse(iso) - clock()) / 1000));
    return { access_token: access.token, expires_in: seconds(access.expiresAt), expires_at: access.expiresAt, token_type: 'bearer',
      refresh_token: refresh.token, refresh_expires: seconds(refresh.expiresAt), refresh_expires_at: refresh.expiresAt,
      account_id: account.accountId, client_id: CLIENT_ID, internal_client: true, client_service: 'fortnite', displayName: account.displayName,
      app: 'fortnite', in_app_id: account.accountId, device_id: 'saturnfn-mac' };
  }
  function oauthToken(body) {
    const grant = body.grant_type;
    if (grant === 'client_credentials') {
      // Only for the requests the game makes before its login, which need no account here.
      const expiresAt = new Date(clock() + 4 * 3600 * 1000).toISOString();
      return { access_token: crypto.randomBytes(32).toString('hex'), expires_in: 14400, expires_at: expiresAt, token_type: 'bearer',
        client_id: CLIENT_ID, internal_client: true, client_service: 'fortnite' };
    }
    let account = null;
    if (grant === 'exchange_code') {
      const accountId = redeem(body.exchange_code);
      account = accountId ? store.accountsByIds([accountId])[0] ?? null : null;
      if (!account) throw new GameError(400, 'account.oauth.exchange_code_not_found', 'Code de connexion expiré : relance Fortnite depuis le launcher SaturnFN.');
    } else if (grant === 'refresh_token') {
      const rotated = store.rotateSession(body.refresh_token, 'refresh', tokens);
      if (!rotated) throw new GameError(400, 'account.auth_token.invalid_refresh_token', 'Session SaturnFN expirée : relance Fortnite depuis le launcher.');
      return rotated;
    } else throw new GameError(400, 'account.invalid_account_credentials', 'Lance Fortnite depuis le launcher SaturnFN pour te connecter.');
    return tokens(account);
  }

  // The game skips an entry without its hash and then overwrites the saved file with default settings.
  const cloudEntry = (file, accountId) => ({ uniqueFilename: file.name, filename: file.name, hash: file.sha1, hash256: file.sha256, length: file.size,
    contentType: 'application/octet-stream', uploaded: file.updatedAt, storageType: 'S3', storageIds: {}, accountId, doNotCache: false });
  const matchFailure = error => new GameError(error.status || 400, 'fortnite.matchmaking.saturnfn_failure', error.message);

  /** [status, body, contentType?] for one game request; body is JSON, a Buffer or a string. */
  async function route(req, url, raw) {
    const pathname = url.pathname, method = req.method;
    const type = String(req.headers['content-type'] || '');
    let body = {};
    if (type.includes('application/json') && raw.length) { try { body = JSON.parse(raw); } catch { throw new GameError(400, 'common.json_parse_error', 'JSON invalide.'); } }
    else if (type.includes('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(raw.toString()));
    let match;

    // ---- login
    if (pathname === '/account/api/oauth/token' && method === 'POST') return [200, oauthToken(body)];
    if (pathname === '/account/api/oauth/verify') {
      const token = bearer(req), account = accountOf(req), expiresAt = store.sessionExpiry(token);
      if (!account || !expiresAt) throw unauthorized();
      return [200, { token, session_id: crypto.createHash('sha256').update(token).digest('hex').slice(0, 32), token_type: 'bearer', client_id: CLIENT_ID,
        internal_client: true, client_service: 'fortnite', account_id: account.accountId, displayName: account.displayName,
        expires_in: Math.max(0, Math.ceil((expiresAt - clock()) / 1000)), expires_at: new Date(expiresAt).toISOString(), auth_method: 'exchange_code',
        app: 'fortnite', in_app_id: account.accountId, device_id: 'saturnfn-mac' }];
    }
    if ((match = pathname.match(/^\/account\/api\/oauth\/sessions\/kill\/([a-f0-9]{64})$/)) && method === 'DELETE') { store.revokeSession(match[1]); return [204]; }
    if (pathname === '/account/api/oauth/sessions/kill' && method === 'DELETE') return [204];
    if (pathname === '/account/api/oauth/exchange') return [200, { ...exchangeCode(requireAccount(req).accountId), expiresInSeconds: 1800, creatingClientId: CLIENT_ID }];
    if (pathname.startsWith('/account/api/epicdomains/ssodomains')) return [200, []];

    // ---- accounts, friends, parties: the social service, for the token's account
    if ((match = pathname.match(/^\/account\/api\/public\/account\/([a-f0-9]{32})(\/externalAuths)?$/))) {
      const account = requireAccount(req);
      if (match[2]) return [200, []];
      if (match[1] === account.accountId) return [200, fullAccount(account)];
      if (match[1] === GIFT_SENDER.accountId) return [200, fullAccount(GIFT_SENDER)];
    }
    if (pathname === '/account/api/public/account' && url.searchParams.getAll('accountId').includes(GIFT_SENDER.accountId)) {
      requireAccount(req);
      const ids = url.searchParams.getAll('accountId');
      return [200, [...store.accountsByIds(ids), GIFT_SENDER].map(account => ({ id: account.accountId, displayName: account.displayName, externalAuths: {} }))];
    }
    if (pathname === '/account/api/public/account' || pathname.startsWith('/account/api/public/account/') || pathname.startsWith('/friends/api/') ||
        pathname.startsWith('/party/api/v1/Fortnite/')) {
      const account = requireAccount(req);
      try {
        // The missed invitations and pings the game counts at login (GetNumMissedPings needs both fields).
        if (pathname.endsWith('/notifications/undelivered/count')) {
          const [, state] = social.epic(account, 'GET', pathname.slice(0, -'/notifications/undelivered/count'.length), url.searchParams, {});
          return [200, { pings: state?.pings?.length ?? 0, invites: state?.invites?.length ?? 0 }];
        }
        return social.epic(account, method, pathname, url.searchParams, body);
      }
      catch (error) {
        if (error instanceof EpicError) return [error.status, error.body()];
        throw error;
      }
    }

    // Fortnite 13.40 ReportPlayerToxicityUrl. This is separate from anonymous feedback and log uploads.
    if (method === 'POST' && (match = pathname.match(/^\/fortnite\/api\/game\/v2\/toxicity\/account\/([a-f0-9]{32})\/report\/([a-f0-9]{32})$/i))) {
      const account = requireAccount(req);
      own(account, match[1].toLowerCase());
      try { matchmaking.reportPlayer(account, match[2].toLowerCase(), body); }
      catch (error) { if (error instanceof MatchError) throw matchFailure(error); throw error; }
      return [204];
    }

    // ---- service state and content
    if (pathname.startsWith('/lightswitch/api/service/')) {
      // A temporary ban shows the game's ban screen from common_core (anti-cheat.js banStatus); a permanent one refuses the login with
      // the client's own "You are currently banned" message.
      const account = accountOf(req), banned = Boolean(account && store.activeBan(account.accountId)?.expiresAt === null);
      const status = { serviceInstanceId: 'fortnite', status: 'UP', message: 'SaturnFN', maintenanceUri: null, overrideCatalogIds: [],
        allowedActions: banned ? [] : ['PLAY', 'DOWNLOAD'], banned,
        launcherInfoDTO: { appName: 'Fortnite', catalogItemId: '4fe75bbc5a674f4f9b356b5c90567da5', namespace: 'fn' } };
      return [200, pathname.endsWith('/bulk/status') ? [status] : status];
    }
    if (pathname.includes('/fortnite/api/v2/versioncheck') || pathname.endsWith('/versioncheck')) return [200, { type: 'NO_UPDATE' }];
    if (pathname.startsWith('/launcher/api/public/assets')) return [200, []];
    if (pathname.startsWith('/launcher/api/public/distributionpoints')) return [200, { distributions: [] }];
    if (pathname.startsWith('/eulatracking/')) return [200, []];
    // This client expects a literal boolean with a non-JSON content type.
    if (pathname.startsWith('/fortnite/api/game/v2/tryPlayOnPlatform/')) return [200, 'true', 'text/plain'];
    if (pathname.startsWith('/fortnite/api/game/v2/grant_access/')) return [204];
    if (pathname === '/fortnite/api/game/v2/enabled_features') return [200, []];
    if (pathname === '/fortnite/api/game/v2/twitch/') return [200, {}];
    if ((match = pathname.match(/^\/fortnite\/api\/game\/v2\/privacy\/account\/([a-f0-9]{32})$/))) {
      const account = requireAccount(req); own(account, match[1]);
      const privacy = store.setting(account.accountId, 'privacy') ?? { accountId: account.accountId, optOutOfPublicLeaderboards: true };
      if (method === 'POST' && typeof body.optOutOfPublicLeaderboards === 'boolean') {
        privacy.optOutOfPublicLeaderboards = body.optOutOfPublicLeaderboards; store.setSetting(account.accountId, 'privacy', privacy);
      }
      return [200, privacy];
    }
    if (pathname.startsWith('/images/')) {
      const data = season.image(pathname.slice('/images/'.length));
      if (!data) throw notFound('Image introuvable.');
      return [200, data, 'image/png'];
    }
    if (pathname.startsWith('/affiliate/api/public/affiliates/slug/')) {
      const creator = store.accountByDisplayName(decodeURIComponent(pathname.split('/').pop()).trim());
      if (!creator || store.activeBan(creator.accountId)) throw notFound('Code créateur introuvable.');
      const slug = creator.displayName;
      return [200, { id: creator.accountId, slug, displayName: slug, status: 'ACTIVE', verified: false }];
    }
    if (pathname.startsWith('/affiliate/api/')) return [200, {}];
    if (pathname.startsWith('/fortnite/api/game/v2/friendcodes/')) return [200, []];
    if (pathname === '/waitingroom/api/waitingroom' || pathname.startsWith('/fortnite/api/game/v2/events/v2/setSubgroup/')) return [204];
    if (pathname === '/catalog/api/shared/bulk/offers') return [200, {}];
    if (pathname === '/fortnite/api/storefront/v2/keychain') {
      requireAccount(req);
      return [200, Object.entries(game.keys.dynamic).map(([guid, key]) => `${guid}:${Buffer.from(String(key).replace(/^0x/i, ''), 'hex').toString('base64')}`)];
    }
    if (pathname === '/fortnite/api/storefront/v2/catalog') return [200, season.catalog(shop, new Date(), { gifting: true, gameLayout: true })];
    if ((match = pathname.match(/^\/fortnite\/api\/storefront\/v2\/gift\/check_eligibility\/recipient\/([a-f0-9]{32})\/offer\/([^/]{1,768})$/)) && method === 'GET') {
      const account = requireAccount(req);
      let offerId;
      try { offerId = decodeURIComponent(match[2]); }
      catch { throw new GameError(400, 'common.bad_request', 'Identifiant d’offre invalide.'); }
      return [200, profiles.giftEligibility(account, match[1], offerId)];
    }
    if (pathname.startsWith('/fortnite/api/cloudstorage/system')) {
      const name = pathname.split('/')[5];
      if (name) { const file = hotfixes.get(name); if (!file) throw notFound('Hotfix introuvable.'); return [200, file.data, 'application/octet-stream']; }
      return [200, [...hotfixes].map(([filename, file]) => ({ uniqueFilename: filename, filename, hash: file.hash, hash256: file.hash256, length: file.data.length,
        contentType: 'application/octet-stream', uploaded: file.uploaded, storageType: 'S3', storageIds: {}, doNotCache: true }))];
    }
    if ((match = pathname.match(/^\/fortnite\/api\/cloudstorage\/user\/([a-f0-9]{32})(?:\/([^/]+))?$/))) {
      const account = requireAccount(req); own(account, match[1]);
      const name = match[2];
      if (!name) return [200, store.cloudFiles(account.accountId).map(file => cloudEntry(file, account.accountId))];
      if (!CLOUD_NAME.test(name)) throw new GameError(400, 'cloudstorage.invalid_filename', 'Nom de fichier invalide.');
      if (method === 'PUT') {
        if (raw.length > CLOUD_FILE_LIMIT) throw new GameError(413, 'cloudstorage.file_too_large', 'Fichier trop gros.');
        const files = store.cloudFiles(account.accountId);
        if (!files.some(file => file.name === name) && files.length >= CLOUD_FILES_PER_ACCOUNT) throw new GameError(400, 'cloudstorage.too_many_files', 'Trop de fichiers.');
        store.putCloudFile(account.accountId, name, raw); return [204];
      }
      if (method === 'DELETE') { store.deleteCloudFile(account.accountId, name); return [204]; }
      const file = store.cloudFile(account.accountId, name);
      if (!file) throw notFound('Fichier introuvable.');
      return [200, file.data, 'application/octet-stream'];
    }
    if (pathname.startsWith('/content/api/pages/')) return [200, season.contentPages(season.language(req.headers['accept-language']))];
    if (pathname.startsWith('/fortnite/api/calendar/v1/timeline')) {
      // The shop countdown ends at the next rotation, and the client asks again for the timeline then.
      const storeEnd = season.nextRotation().toISOString();
      return [200, { channels: { 'client-events': { states: [{ validFrom: '2020-08-01T00:00:00.000Z', activeEvents: season.calendarEvents(),
      state: { seasonNumber: 13, seasonTemplateId: 'AthenaSeason:athenaseason13', matchXpBonusPoints: 0, seasonBegin: '2020-06-17T00:00:00.000Z',
        seasonEnd: '2099-01-01T00:00:00.000Z', seasonDisplayedEnd: '2099-01-01T00:00:00.000Z', activeStorefronts: [], eventNamedWeights: {},
        dailyStoreEnd: storeEnd, weeklyStoreEnd: storeEnd, stwEventStoreEnd: '2099-01-01T00:00:00.000Z', stwWeeklyStoreEnd: '2099-01-01T00:00:00.000Z',
        sectionStoreEnds: season.shopSectionEnds(storeEnd) } }], cacheExpire: storeEnd } }, cacheIntervalMins: 10, currentTime: now() }];
    }
    if (pathname.startsWith('/presence/api/')) return [200, []];
    if (pathname.startsWith('/socialban/api/')) return [200, { bans: [], warnings: [] }];
    if (pathname.startsWith('/api/v1/access/fortnite/')) {
      const account = requireAccount(req);
      let key;
      try { key = decodeURIComponent(pathname.slice('/api/v1/access/fortnite/'.length)); }
      catch { throw new GameError(400, 'common.bad_request', 'Chemin de journal invalide.'); }
      const log = key.match(/^client-logs\/Fortnite\/user\/([a-f0-9]{32})\/([A-Za-z0-9][A-Za-z0-9_.-]{0,159}\.log\.gz)$/);
      if (!log) throw new GameError(400, 'common.bad_request', 'Chemin de journal invalide.');
      own(account, log[1]);
      if (method !== 'GET') throw new GameError(405, 'common.method_not_allowed', 'Opération de journal invalide.');
      // The client's data-storage response (readLink/writeLink/fileLocked). Use our feedback sink: logs, like
      // telemetry, are not retained. The configured public origin keeps the write link on HTTPS behind Caddy.
      const host = req.socket.localFamily === 'IPv6' ? `[${req.socket.localAddress}]` : req.socket.localAddress;
      const origin = publicUrl || `http://${host}:${req.socket.localPort}`;
      return [200, { readLink: '', writeLink: new URL(`/fortnite/api/feedback/log-snapshot/${log[2]}`, origin).href, fileLocked: false }];
    }
    if (pathname === '/api/v1/user/setting') return [200, { avatarInfos: [] }];
    // 13.40 enables parental controls on any successful profile lookup, even with parentalControls: false.
    if (pathname.startsWith('/content-controls/')) throw notFound('No content controls profile configured.');
    if (pathname.startsWith('/fortnite/api/receipts/')) return [200, []];
    if (pathname === '/api/v1/Fortnite/get') return [200, {}];
    if (pathname.startsWith('/api/v1/events/Fortnite/download/')) {
      const account = requireAccount(req);
      return [200, season.events(account.accountId, new Date(clock()), store.arenaStanding(account.accountId).hype, store.lateGameHype(account.accountId))];
    }
    if ((match = pathname.match(/^\/api\/v1\/events\/Fortnite\/([^/]+)\/history\/([^/]+)$/))) {
      const account = requireAccount(req);
      if (match[1] === arena.EVENT_ID) {
        own(account, match[2]);
        return [200, store.arenaHistory(account.accountId).map(result => ({ teamId: account.accountId, teamAccountIds: [account.accountId],
          sessionId: result.matchId, endTime: result.endedAt, placement: result.placement,
          trackedStats: { PLACEMENT_STAT_INDEX: result.placement, TEAM_ELIMS_STAT_INDEX: result.eliminations },
          scoreKey: { gameId: 'Fortnite', eventId: arena.EVENT_ID, eventWindowId: arena.windowId(store.arenaStanding(account.accountId).division) } }))];
      }
      return [200, season.eventHistory(match[1], match[2])];
    }
    if (pathname === '/api/v1/players/Fortnite/tokens') {
      requireAccount(req);
      const ids = (url.searchParams.get('teamAccountIds') || '').split(',').filter(id => ID.test(id)).slice(0, 100);
      return [200, season.tokens(ids, id => store.arenaStanding(id).hype, id => store.lateGameHype(id))];
    }
    if ((match = pathname.match(/^\/api\/v1\/leaderboards\/Fortnite\/([^/]+)\/([^/]+)\/([^/]+)$/))) {
      requireAccount(req);
      if (match[1] === arena.EVENT_ID) {
        const entries = store.arenaLeaderboard().map(player => ({ teamId: player.accountId, teamAccountIds: [player.accountId],
          eventId: arena.EVENT_ID, eventWindowId: match[2], rank: player.rank, score: player.hype, pointsEarned: player.hype }));
        return [200, { gameId: 'Fortnite', eventId: arena.EVENT_ID, eventWindowId: match[2], page: 0, totalPages: entries.length ? 1 : 0,
          entries, updatedTime: now() }];
      }
      const lateFormat = Object.keys(lateGame.FORMATS).find(format => lateGame.FORMATS[format].event === match[1]);
      if (lateFormat) {
        const entries = store.lateGameLeaderboard(lateFormat).map(player => ({ teamId: player.accountId, teamAccountIds: [player.accountId],
          eventId: match[1], eventWindowId: match[2], rank: player.rank, score: player.hype, pointsEarned: player.hype }));
        return [200, { gameId: 'Fortnite', eventId: match[1], eventWindowId: match[2], page: 0, totalPages: entries.length ? 1 : 0, entries, updatedTime: now() }];
      }
      return [200, season.eventLeaderboard(match[1], match[2], match[3])];
    }
    if ((match = pathname.match(/^\/fortnite\/api\/game\/v2\/leaderboards\/cohort\/([^/]+)$/)))
      return [200, { accountId: match[1], cohortAccounts: [match[1], ...season.players().slice(0, 5)], expiresAt: '9999-12-31T00:00:00.000Z', playlist: url.searchParams.get('playlist') }];
    if ((match = pathname.match(/^\/fortnite\/api\/leaderboards\/type\/(group|global)\/stat\/([^/]+)\/window\/([^/]+)$/))) {
      const accounts = match[1] === 'group' && Array.isArray(body) ? body.filter(id => typeof id === 'string').slice(0, 100) : season.players();
      return [200, { entries: accounts.map(accountId => ({ accountId, value: Math.floor(Math.random() * 68) + 1 })), statName: match[2], statWindow: match[3] }];
    }

    // ---- profiles
    if ((match = pathname.match(/^\/fortnite\/api\/game\/v2\/profile\/([^/]+)\/(client|public|dedicated_server)\/([^/]+)$/))) {
      const account = requireAccount(req), [, owner, kind, command] = match, profileId = url.searchParams.get('profileId') || 'athena';
      if (['SetAffiliateName', 'RefundMtxPurchase'].includes(command) && (kind !== 'client' || method !== 'POST' || owner !== account.accountId)) throw forbidden();
      if (command === 'GiftCatalogEntry' || command === 'SetReceiveGiftsEnabled') {
        own(account, owner);
        if (kind !== 'client' || method !== 'POST') throw new GameError(405, 'common.method_not_allowed', 'Opération de cadeau non prise en charge.');
        if (profileId !== 'common_core') throw new GameError(400, 'modules.profiles.operation_forbidden', 'Profil de cadeaux invalide.');
        if (command === 'GiftCatalogEntry') return [200, profiles.sendGift(account, body)];
      }
      // Another player's profile (party members' banners, a match host asking for its players) is read only.
      const other = owner === account.accountId ? null : ID.test(owner) && kind !== 'client' ? store.accountsByIds([owner])[0] : undefined;
      if (other === undefined) throw forbidden();
      try {
        if (other) return [200, profiles.get(other).command(profileId, 'QueryProfile', {})];
        const own = profiles.get(account), outfit = () => own.data.athena?.stats?.attributes?.favorite_character;
        const before = outfit(), result = own.clientCommand(profileId, command, body, url.searchParams.get('rvn'));
        // Friends' launchers show the outfit as the player's icon: a new one reloads their list.
        if (outfit() !== before) social.outfitChanged?.(account.accountId);
        return [200, result];
      }
      catch (error) { throw new GameError(400, 'modules.profiles.operation_forbidden', error.message); }
    }

    // ---- matchmaking
    const ticketPath = pathname.match(/^\/fortnite\/api\/game\/v2\/matchmakingservice\/ticket\/player\/([^/]+)$/);
    const accountSession = pathname.match(/^\/fortnite\/api\/game\/v2\/matchmaking\/account\/([^/]+)\/session\/([^/]+)$/);
    const gameSession = pathname.match(/^\/fortnite\/api\/matchmaking\/session\/([a-f0-9]{32})(\/(?:join|players|heartbeat|start|stop))?$/);
    if (ticketPath || accountSession || gameSession) {
      const account = requireAccount(req);
      try {
        if (ticketPath && method === 'GET') {
          own(account, ticketPath[1]);
          const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ? 'https' : 'http';
          return [200, matchmaking.ticket(account, url, `${proto}://${req.headers.host || 'localhost'}`,
            { userAgent: req.headers['user-agent'] })];
        }
        if (accountSession && method === 'GET') {
          return [200, matchmaking.playerSession(account, accountSession[1], accountSession[2])];
        }
        if (gameSession?.[2] === '/join' && method === 'POST') { matchmaking.joined(account, gameSession[1]); return [204]; }
        if (gameSession?.[2] && method === 'POST') {
          const result = matchmaking.gameSessionEvent(account, gameSession[1], gameSession[2].slice(1), body);
          return gameSession[2] === '/players' ? [200, result] : [204];
        }
        if (gameSession && !gameSession[2] && (method === 'PUT' || method === 'POST')) {
          return [200, matchmaking.updateSession(account, gameSession[1], body)];
        }
        if (gameSession && !gameSession[2] && method === 'DELETE') { matchmaking.cancel(matchmaking.session(account, gameSession[1])); return [204]; }
        if (gameSession && !gameSession[2] && method === 'GET') return [200, matchmaking.sessionDetails(gameSession[1], account)];
      } catch (error) {
        if (error instanceof MatchError) throw matchFailure(error);
        throw error;
      }
      throw new GameError(405, 'common.method_not_allowed', 'Opération de matchmaking non prise en charge.');
    }
    if (pathname.startsWith('/fortnite/api/matchmaking/session/findPlayer/')) return [204];
    if (pathname.includes('matchmakingservice/ticket') || pathname.includes('/matchmaking/'))
      throw new GameError(400, 'fortnite.matchmaking.unsupported', 'Choisis Solo, Duo ou Sections dans le lobby.');

    // ---- stats: none kept yet
    if (pathname.startsWith('/statsproxy/api/statsv2/account/') || pathname.startsWith('/fortnite/api/statsv2/account/') ||
        /^\/fortnite\/api\/stats\/accountId\/[^/]+\/bulk\/window\/alltime$/.test(pathname))
      return [200, { startTime: 0, endTime: 0, stats: {}, accountId: requireAccount(req).accountId }];
    if (pathname.startsWith('/statsproxy/') || pathname.startsWith('/fortnite/api/statsv2/') || pathname.startsWith('/events/') ||
        pathname.startsWith('/fortnite/api/stats/') || pathname.includes('/leaderboards/')) return [200, []];
    if (DROPPED(pathname)) return [204];
    throw notFound();
  }

  /** Answers one game request; `log` gets the method, the path without ids or tokens, the status and the time. */
  async function handle(req, res, url) {
    const started = clock(), pathname = url.pathname;
    const finish = (status, value, contentType) => {
      const data = value === undefined ? null : Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
      res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        ...(data ? { 'Content-Type': contentType || (Buffer.isBuffer(value) ? 'application/octet-stream' : 'application/json'), 'Content-Length': data.length } : {}) });
      res.end(data);
      // Never the body, the query or a header; ids and tokens in the path are masked. Telemetry is not worth a line.
      if (!DROPPED(pathname) && !(status < 400 && SESSION_HEARTBEAT.test(pathname))) log(`${new Date().toISOString()} ${req.method} ${pathname.match(/^\/(?:fortnite|account|friends|lightswitch|party|presence|social|waitingroom|content|launcher|entitlement|catalog|eulatracking)\//)?.[0] ?? '/game/'}:route ${status} ${clock() - started}ms`);
    };
    try {
      const chunks = []; let size = 0;
      // Only a signed-in game may make the server hold a large body, and telemetry is never kept: concurrent anonymous
      // uploads must not push the service past its memory limit (systemd MemoryMax) and end every match with it.
      const dropped = DROPPED(pathname);
      const limit = dropped ? BODY_LIMIT : !accountOf(req) ? ANONYMOUS_BODY_LIMIT
        : pathname.startsWith('/fortnite/api/cloudstorage/user/') ? CLOUD_FILE_LIMIT : BODY_LIMIT;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > limit * 4) throw new GameError(413, 'common.request_too_large', 'Requête trop grande.');
        if (size <= limit && !dropped) chunks.push(chunk);
      }
      if (size > limit) throw new GameError(413, 'common.request_too_large', 'Requête trop grande.');
      const [status, body, contentType] = await route(req, url, Buffer.concat(chunks));
      finish(status, body, contentType);
    } catch (error) {
      if (error instanceof GameError) return finish(error.status, error.body());
      if (error instanceof ShopError) return finish(error.status, new GameError(error.status, `modules.gamesubcatalog.${error.code}`, error.message).body());
      console.error(`${new Date().toISOString()} Erreur interne du service de jeu`);
      finish(500, new GameError(500, 'common.server_error', 'Erreur interne du serveur SaturnFN.').body());
    }
  }

  return { handle, exchangeCode };
}

module.exports = { createGame, isGamePath, hotfixFiles, GameError };
