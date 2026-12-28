'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Profiles, BASE_ITEMS, readIdentity, accountDir, now, atomicJSON } = require('./profiles');
const season = require('./season');
const { installXmpp, createTcpXmpp } = require('./xmpp');
const { SocialBridge, readServer } = require('./social');
const { saved: defaultSaved } = require('./prepare');
const { LobbyMatchmaking, MatchError } = require('./matchmaking');
const { backendRevision } = require('./service-version');
const { LocalSessions } = require('./sessions');
const { MatchStats } = require('./match-stats');

function createServer(saved = defaultSaved, options = {}) {
  const templates = JSON.parse(fs.readFileSync(path.join(saved, 'cosmetics.json')));
  // The SaturnFN account the launcher signed in with (account.json), or the local one.
  const identity = options.identity || readIdentity(saved), { accountId, displayName } = identity;
  const playerDir = accountDir(saved, accountId);
  const profiles = new Profiles(saved, templates, identity), tokens = new LocalSessions(saved, undefined, accountId), parties = new Map();
  const stats = new MatchStats(playerDir);
  // A SaturnFN server account: friends, parties and presence live on the VPS (Tools/Lobby/social.js).
  const serverUrl = readServer(saved);
  const social = options.social !== undefined ? options.social : serverUrl ? new SocialBridge({ folder: playerDir, accountId, server: serverUrl }) : null;
  social?.start();
  const forwardsToSocial = pathname => pathname.startsWith('/friends/api/') || pathname.startsWith('/party/api/') || pathname === '/account/api/public/account' ||
    pathname.startsWith('/account/api/public/account/displayName/') || (/^\/account\/api\/public\/account\/[a-f0-9]{32}$/.test(pathname) && !pathname.endsWith(accountId));
  const visitors = new Map();
  const visitorProfiles = id => {
    if (!visitors.has(id)) {
      if (visitors.size >= 64) visitors.delete(visitors.keys().next().value);
      visitors.set(id, new Profiles(saved, templates, { accountId: id, displayName: 'Joueur' }, new Set(BASE_ITEMS.map(item => item.toLowerCase())), { persist: false }));
    }
    return visitors.get(id);
  };
  const matchmaking = options.matchmaking || new LobbyMatchmaking(saved, { accountId, profileDir: playerDir,
    onMatchStarted: job => stats.start(job, profiles.recordMatchPlayed()),
    onMatchFinished: (job, result) => stats.finish(job, result),
    onMatchRewards: (job, rewards) => profiles.recordMatchRewards(job.matchId, rewards),
  });
  const account = { id: accountId, accountId, displayName, name: displayName, email: 'local@localhost', failedLoginAttempts: 0, lastLogin: now(), numberOfDisplayNameChanges: 0, ageGroup: 'UNKNOWN', headless: false, country: 'CH', preferredLanguage: 'fr', canUpdateDisplayName: false, tfaEnabled: true, emailVerified: true, minorVerified: false, minorExpected: false, minorStatus: 'NOT_MINOR', hasHashedEmail: false, externalAuths: {}, cabinedMode: false };
  const reply = (res, value, status = 200) => {
    if (value === undefined) { res.writeHead(status === 200 ? 204 : status); return res.end(); }
    const data = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
    res.writeHead(status, { 'Content-Type': Buffer.isBuffer(value) ? 'application/octet-stream' : 'application/json', 'Content-Length': data.length, 'Cache-Control': 'no-store' }); res.end(data);
  };
  const error = (res, message, code = 'errors.com.epicgames.common.bad_request', status = 400) => reply(res, { errorCode: code, errorMessage: message, numericErrorCode: status, originatingService: 'local-lobby', intent: 'prod' }, status);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost'), pathname = url.pathname;
    const loggedPath = pathname.replace(/(\/oauth\/sessions\/kill\/)[^/]+/, '$1<redacted>');
    console.log(`${now()} ${req.method} ${loggedPath}`);
    if (pathname.includes('/matchmaking/')) res.on('finish', () => console.log(`${now()} MATCH ${req.method} ${pathname} status=${res.statusCode}`));
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 8 * 1024 * 1024) return error(res, 'Request too large', undefined, 413); chunks.push(chunk); }
      const raw = Buffer.concat(chunks);
      if (social && forwardsToSocial(pathname)) {
        const result = await social.forward(req.method, req.url, raw, req.headers['content-type']);
        if (result) {
          res.writeHead(result.status, { 'Content-Type': result.contentType, 'Content-Length': result.body.length, 'Cache-Control': 'no-store' });
          return res.end(result.body);
        }
        // No game token yet (offline launch): the local answers below keep the lobby usable alone.
      }
      const body = (req.headers['content-type'] || '').includes('application/json') ? (raw.length ? JSON.parse(raw) : {}) : Object.fromEntries(new URLSearchParams(raw.toString()));
      if (pathname === '/health') return reply(res, { service: 'FortExternalServer-lobby', mode: 'lobby-br', backendRevision,
        build: '13.40-CL-14190742-Mac', cosmetics: templates.length, pid: process.pid,
        ready: options.isReady ? options.isReady() : true,
        ...(Number.isSafeInteger(options.supervisorPid) && options.supervisorPid > 0 ? { supervisorPid: options.supervisorPid } : {}),
        match: matchmaking.status() });
      if (pathname.endsWith('/oauth/token')) {
        const token = crypto.randomBytes(32).toString('hex');
        const refresh = body.grant_type === 'client_credentials' ? null : crypto.randomBytes(32).toString('hex');
        if (body.grant_type === 'refresh_token' && !tokens.has(body.refresh_token)) return error(res, 'Invalid local refresh token', undefined, 401);
        // A new local login must not rejoin a party left by a previous client process.
        if (!['client_credentials', 'refresh_token'].includes(body.grant_type)) { parties.clear(); matchmaking.close(); }
        const expiresAt = Date.now() + 8 * 3600 * 1000, expiration = new Date(expiresAt).toISOString();
        tokens.set(token, accountId, expiresAt);
        if (body.grant_type !== 'client_credentials') tokens.set(refresh, accountId, expiresAt);
        const result = { access_token: token, expires_in: 28800, expires_at: expiration, token_type: 'bearer', client_id: 'local-fortnite', internal_client: true, client_service: 'fortnite' };
        if (body.grant_type !== 'client_credentials') Object.assign(result, { account_id: accountId, displayName, refresh_token: refresh, refresh_expires: 28800, refresh_expires_at: expiration, app: 'fortnite', in_app_id: accountId, device_id: 'local-mac' });
        return reply(res, result);
      }
      if (pathname.endsWith('/oauth/verify')) {
        const token = (req.headers.authorization || '').replace(/^bearer /i, '');
        const expiresAt = tokens.expiresAt(token);
        if (expiresAt === undefined) return error(res, 'Invalid local token', undefined, 401);
        return reply(res, { token, session_id: token, token_type: 'bearer', client_id: 'local-fortnite', internal_client: true, client_service: 'fortnite', account_id: accountId, displayName, expires_in: Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)), expires_at: new Date(expiresAt).toISOString(), app: 'fortnite', in_app_id: accountId, device_id: 'local-mac' });
      }
      if (pathname.includes('/oauth/sessions/kill')) { tokens.delete(pathname.split('/').pop()); return reply(res); }
      if (pathname === '/account/api/public/account') return reply(res, [account]);
      if (pathname.includes('/account/api/public/account/')) return reply(res, pathname.endsWith('/externalAuths') ? [] : account);
      if (pathname.includes('/account/api/epicdomains/ssodomains')) return reply(res, []);
      if (pathname.includes('/account/api/oauth/exchange')) return reply(res, { code: 'local', expiresInSeconds: 300, creatingClientId: 'local-fortnite' });
      if (pathname.includes('/fortnite/api/game/v2/tryPlayOnPlatform/')) {
        // This client expects a literal boolean with a non-JSON content type.
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 4 }); return res.end('true');
      }
      if (pathname.includes('/lightswitch/api/service/')) {
        const status = { serviceInstanceId: 'fortnite', status: 'UP', message: 'Lobby SaturnFN', maintenanceUri: null, overrideCatalogIds: [], allowedActions: ['PLAY', 'DOWNLOAD'], banned: false, launcherInfoDTO: { appName: 'Fortnite', catalogItemId: '4fe75bbc5a674f4f9b356b5c90567da5', namespace: 'fn' } };
        return reply(res, pathname.endsWith('/bulk/status') ? [status] : status);
      }
      if (pathname.includes('/fortnite/api/v2/versioncheck') || pathname.endsWith('/versioncheck')) return reply(res, { type: 'NO_UPDATE' });
      if (pathname.includes('/launcher/api/public/assets')) return reply(res, []);
      if (pathname.includes('/launcher/api/public/distributionpoints')) return reply(res, { distributions: [] });
      if (pathname.includes('/eulatracking/')) return reply(res, []);
      if (pathname.includes('/fortnite/api/game/v2/grant_access/')) return reply(res);
      if (pathname === '/fortnite/api/game/v2/enabled_features') return reply(res, []);
      if (pathname === '/fortnite/api/game/v2/twitch/') return reply(res, {});
      if (pathname === '/fortnite/api/game/v2/privacy/account/' + accountId) {
        const file = path.join(playerDir, 'privacy.json');
        const privacy = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : { accountId, optOutOfPublicLeaderboards: true };
        if (req.method === 'POST' && typeof body.optOutOfPublicLeaderboards === 'boolean') { privacy.optOutOfPublicLeaderboards = body.optOutOfPublicLeaderboards; atomicJSON(file, privacy); }
        return reply(res, privacy);
      }
      if (pathname.startsWith('/images/')) {
        const data = season.image(pathname.slice('/images/'.length));
        if (!data) return error(res, 'Image not found', 'errors.com.epicgames.common.not_found', 404);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length }); return res.end(data);
      }
      if (pathname.startsWith('/affiliate/api/public/affiliates/slug/')) {
        // Any creator code is accepted, as the shop's "support a creator" field expects.
        const slug = decodeURIComponent(pathname.split('/').pop()).slice(0, 64);
        return reply(res, { id: slug, slug, displayName: slug, status: 'ACTIVE', verified: false });
      }
      if (pathname.startsWith('/fortnite/api/game/v2/friendcodes/')) return reply(res, []);
      if (pathname === '/waitingroom/api/waitingroom' || pathname.startsWith('/fortnite/api/game/v2/events/v2/setSubgroup/')) return reply(res);
      if (pathname === '/catalog/api/shared/bulk/offers') return reply(res, {});
      if (pathname === '/fortnite/api/storefront/v2/keychain') {
        const keys = JSON.parse(fs.readFileSync(path.join(saved, 'keys.json')));
        return reply(res, Object.entries(keys.dynamic).map(([guid, key]) => `${guid}:${Buffer.from(key.replace(/^0x/i, ''), 'hex').toString('base64')}`));
      }
      const profileMatch = pathname.match(/^\/fortnite\/api\/game\/v2\/profile\/([^/]+)\/(client|public|dedicated_server)\/([^/]+)$/);
      if (profileMatch) {
        const [, owner, route, command] = profileMatch, profileId = url.searchParams.get('profileId') || 'athena';
        if (owner === accountId) return reply(res, profiles.clientCommand(profileId, command, body, url.searchParams.get('rvn')));
        // A player from another Mac in a match hosted here (two-Mac test): the host asks for their profile. They get the
        // base items, kept in memory only; their own locker stays on their Mac and on the SaturnFN server.
        if (route !== 'client' && /^[a-f0-9]{32}$/.test(owner)) return reply(res, visitorProfiles(owner).command(profileId, command, body));
        return error(res, 'Unknown local account', undefined, 404);
      }
      if (pathname === '/fortnite/api/storefront/v2/catalog') return reply(res, season.catalog(profiles, new Date(), { gameLayout: true }));
      if (pathname.startsWith('/fortnite/api/cloudstorage/system')) {
        const root = path.join(__dirname, 'CloudStorage');
        const names = fs.readdirSync(root).filter(name => name.endsWith('.ini'));
        const filename = pathname.split('/')[5];
        if (filename) return names.includes(filename) ? reply(res, fs.readFileSync(path.join(root, filename))) : error(res, 'Hotfix not found', undefined, 404);
        return reply(res, names.map(name => {
          const data = fs.readFileSync(path.join(root, name));
          return { uniqueFilename: name, filename: name, hash: crypto.createHash('sha1').update(data).digest('hex'), hash256: crypto.createHash('sha256').update(data).digest('hex'), length: data.length, contentType: 'application/octet-stream', uploaded: fs.statSync(path.join(root, name)).mtime.toISOString(), storageType: 'S3', storageIds: {}, doNotCache: true };
        }));
      }
      if (pathname.startsWith('/fortnite/api/cloudstorage/user/')) {
        const parts = pathname.split('/').filter(Boolean), filename = parts[5];
        const directory = path.join(saved, 'cloudstorage'); fs.mkdirSync(directory, { recursive: true });
        if (!filename) return reply(res, fs.readdirSync(directory).map(name => { const data = fs.readFileSync(path.join(directory, name)); return { uniqueFilename: name, filename: name, hash: crypto.createHash('sha1').update(data).digest('hex'), hash256: crypto.createHash('sha256').update(data).digest('hex'), length: data.length, contentType: 'application/octet-stream', uploaded: fs.statSync(path.join(directory, name)).mtime.toISOString(), storageType: 'S3', accountId, doNotCache: false }; }));
        if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(filename)) return error(res, 'Invalid cloudstorage filename');
        const file = path.join(directory, filename);
        if (req.method === 'PUT') { fs.writeFileSync(file, raw); return reply(res); }
        if (req.method === 'DELETE') { if (fs.existsSync(file)) fs.unlinkSync(file); return reply(res); }
        return fs.existsSync(file) ? reply(res, fs.readFileSync(file)) : error(res, 'File not found', undefined, 404);
      }
      if (pathname.startsWith('/content/api/pages/')) return reply(res, season.contentPages(season.language(req.headers['accept-language'])));
      if (pathname.startsWith('/fortnite/api/calendar/v1/timeline')) {
        // The shop countdown ends at the next rotation, and the client asks again for the timeline then.
        const storeEnd = season.nextRotation().toISOString();
        return reply(res, { channels: { 'client-events': { states: [{ validFrom: '2020-08-01T00:00:00.000Z', activeEvents: season.calendarEvents(), state: { seasonNumber: 13, seasonTemplateId: 'AthenaSeason:athenaseason13', matchXpBonusPoints: 0, seasonBegin: '2020-06-17T00:00:00.000Z', seasonEnd: '2099-01-01T00:00:00.000Z', seasonDisplayedEnd: '2099-01-01T00:00:00.000Z', activeStorefronts: [], eventNamedWeights: {}, dailyStoreEnd: storeEnd, weeklyStoreEnd: storeEnd, stwEventStoreEnd: '2099-01-01T00:00:00.000Z', stwWeeklyStoreEnd: '2099-01-01T00:00:00.000Z', sectionStoreEnds: season.shopSectionEnds(storeEnd) } }], cacheExpire: storeEnd } }, cacheIntervalMins: 10, currentTime: now() });
      }
      if (pathname.startsWith('/friends/api/')) return reply(res, pathname.includes('/summary') ? { friends: [], incoming: [], outgoing: [], suggested: [], blocklist: [], settings: { acceptInvites: 'public' } } : pathname.includes('/settings') ? { acceptInvites: 'public' } : []);
      if (pathname.startsWith('/presence/api/')) return reply(res, []);
      if (pathname.startsWith('/socialban/api/')) return reply(res, { bans: [], warnings: [] });
      if (pathname.startsWith('/api/v1/access/fortnite/')) {
        const token = (req.headers.authorization || '').replace(/^bearer /i, '');
        if (tokens.get(token) !== accountId) return error(res, 'Invalid local token', undefined, 401);
        let key;
        try { key = decodeURIComponent(pathname.slice('/api/v1/access/fortnite/'.length)); }
        catch { return error(res, 'Invalid client log path'); }
        const log = key.match(/^client-logs\/Fortnite\/user\/([a-f0-9]{32})\/([A-Za-z0-9][A-Za-z0-9_.-]{0,159}\.log\.gz)$/);
        if (!log) return error(res, 'Invalid client log path', undefined, 400);
        if (log[1] !== accountId) return error(res, 'Unknown local account', undefined, 403);
        if (req.method !== 'GET') return error(res, 'Unsupported client log operation', undefined, 405);
        // 13.40 asks for a write link after its log snapshot. Feedback is accepted and discarded, as below.
        return reply(res, { readLink: '', writeLink: `http://127.0.0.1:${server.address().port}/fortnite/api/feedback/log-snapshot/${log[2]}`, fileLocked: false });
      }
      if (pathname === '/api/v1/user/setting') return reply(res, { avatarInfos: [] });
      // 13.40 enables parental controls on any successful profile lookup, even with parentalControls: false.
      if (pathname.startsWith('/content-controls/')) return error(res, 'No content controls profile configured.', 'errors.com.epicgames.common.not_found', 404);
      if (pathname.startsWith('/fortnite/api/receipts/')) return reply(res, []);
      if (pathname === '/api/v1/Fortnite/get') return reply(res, {});
      if (pathname.startsWith('/api/v1/events/Fortnite/download/')) return reply(res, season.events(accountId));
      const eventHistory = pathname.match(/^\/api\/v1\/events\/Fortnite\/([^/]+)\/history\/([^/]+)$/);
      if (eventHistory) return reply(res, season.eventHistory(eventHistory[1], eventHistory[2]));
      if (pathname === '/api/v1/players/Fortnite/tokens') return reply(res, season.tokens((url.searchParams.get('teamAccountIds') || '').split(',').filter(Boolean)));
      const eventBoard = pathname.match(/^\/api\/v1\/leaderboards\/Fortnite\/([^/]+)\/([^/]+)\/([^/]+)$/);
      if (eventBoard) return reply(res, season.eventLeaderboard(eventBoard[1], eventBoard[2], eventBoard[3]));
      const cohort = pathname.match(/^\/fortnite\/api\/game\/v2\/leaderboards\/cohort\/([^/]+)$/);
      if (cohort) return reply(res, { accountId: cohort[1], cohortAccounts: [cohort[1], ...season.players().slice(0, 5)], expiresAt: '9999-12-31T00:00:00.000Z', playlist: url.searchParams.get('playlist') });
      const statBoard = pathname.match(/^\/fortnite\/api\/leaderboards\/type\/(group|global)\/stat\/([^/]+)\/window\/([^/]+)$/);
      if (statBoard) {
        const accounts = statBoard[1] === 'group' && Array.isArray(body) ? body : season.players();
        return reply(res, { entries: accounts.map(accountId => ({ accountId, value: Math.floor(Math.random() * 68) + 1 })), statName: statBoard[2], statWindow: statBoard[3] });
      }
      if (pathname.startsWith('/affiliate/api/')) return reply(res, {});
      if (pathname.startsWith('/party/api/')) {
        if (pathname.endsWith('/notifications/undelivered/count')) return reply(res, { pings: 0, invites: 0 });
        if (pathname.includes('/user/')) return reply(res, { current: [...parties.values()], pending: [], invites: [], pings: [] });
        if (req.method === 'POST' && pathname.endsWith('/parties')) {
          const id = crypto.randomUUID().replace(/-/g, '');
          const party = { id, created_at: now(), updated_at: now(), revision: 0, config: body.config || {}, meta: body.meta || {}, members: [{ account_id: accountId, meta: body.join_info?.member_meta || {}, connections: [body.join_info?.connection || {}], revision: 0, updated_at: now(), joined_at: now(), role: 'CAPTAIN' }], applicants: [], invites: [], intentions: [] };
          parties.set(id, party); return reply(res, party);
        }
        const id = pathname.match(/\/parties\/([^/]+)/)?.[1], party = parties.get(id);
        if (!party) return error(res, 'Party not found', 'errors.com.epicgames.social.party.party_not_found', 404);
        if (req.method === 'PATCH') {
          const member = pathname.includes('/members/') ? party.members.find(member => member.account_id === pathname.match(/\/members\/([^/]+)/)?.[1]) : null;
          const target = pathname.includes('/members/') ? member : party;
          if (!target) return error(res, 'Party member not found', undefined, 404);
          Object.assign(target.meta, body.meta?.update || {});
          for (const key of body.meta?.delete || []) delete target.meta[key];
          target.revision++; target.updated_at = now();
          const state = body.meta?.update?.['Default:PartyState_s'];
          if (typeof state === 'string') console.log(`Lobby party state: ${state.replace(/[^a-zA-Z0-9_]/g, '')}`);
          return reply(res);
        }
        if (req.method === 'DELETE') { parties.delete(id); return reply(res); }
        return reply(res, party);
      }
      const ticketPath = pathname.match(/^\/fortnite\/api\/game\/v2\/matchmakingservice\/ticket\/player\/([^/]+)$/);
      const accountSession = pathname.match(/^\/fortnite\/api\/game\/v2\/matchmaking\/account\/([^/]+)\/session\/([^/]+)$/);
      const gameSession = pathname.match(/^\/fortnite\/api\/matchmaking\/session\/([a-f0-9]{32})(\/join)?$/);
      if (ticketPath || accountSession || gameSession) {
        const token = (req.headers.authorization || '').replace(/^bearer /i, '');
        if (tokens.get(token) !== accountId) return error(res, 'Invalid local token', undefined, 401);
        if (ticketPath && req.method === 'GET') return reply(res, matchmaking.ticket(url, ticketPath[1], server.address()?.port || 3551));
        if (accountSession && req.method === 'GET') {
          if (accountSession[1] !== accountId) return error(res, 'Unknown local account', undefined, 404);
          matchmaking.session(accountSession[2]);
          return reply(res, { accountId, sessionId: accountSession[2], key: 'none' });
        }
        if (gameSession?.[2] && req.method === 'POST') { matchmaking.joined(gameSession[1]); return reply(res); }
        if (gameSession && !gameSession[2] && (req.method === 'PUT' || req.method === 'POST')) {
          const job = matchmaking.session(gameSession[1]);
          if (job.test?.role === 'guest') return error(res, 'Only the host can update this session', undefined, 403);
          if (!body || typeof body !== 'object' || Array.isArray(body)) return error(res, 'Invalid session update');
          // Native MCP bookkeeping only: session destinations and readiness
          // still come from the host process, never from client-supplied JSON.
          return reply(res, matchmaking.sessionDetails(gameSession[1]));
        }
        if (gameSession && req.method === 'GET') return reply(res, matchmaking.sessionDetails(gameSession[1]));
        return error(res, 'Unsupported matchmaking operation', undefined, 405);
      }
      if (pathname.startsWith('/fortnite/api/matchmaking/session/findPlayer/')) return reply(res);
      if (pathname.includes('matchmakingservice/ticket') || pathname.includes('/matchmaking/')) return error(res,
        'Choisis Solo, Duo ou Sections dans le lobby.', 'errors.com.epicgames.fortnite.matchmaking.unsupported', 400);
      if (pathname.startsWith('/statsproxy/api/statsv2/account/') || pathname.startsWith('/fortnite/api/statsv2/account/') || /^\/fortnite\/api\/stats\/accountId\/[^/]+\/bulk\/window\/alltime$/.test(pathname))
        return reply(res, { startTime: 0, endTime: 0, stats: {}, accountId });
      if (pathname.startsWith('/statsproxy/') || pathname.startsWith('/fortnite/api/statsv2/') || pathname.startsWith('/events/') || pathname.startsWith('/fortnite/api/stats/') || pathname.includes('/leaderboards/')) return reply(res, []);
      if (pathname.includes('/datarouter/') || pathname.includes('/telemetry/') || pathname.endsWith('/api/v1/fortnite/feedback') || pathname.startsWith('/fortnite/api/feedback/')) return reply(res);
      console.warn(`UNIMPLEMENTED ${req.method} ${pathname}`); return error(res, 'Local endpoint not implemented', 'errors.com.epicgames.common.not_found', 404);
    } catch (failure) {
      console.error(failure.message); if (!res.headersSent) error(res, failure.message,
        failure instanceof MatchError ? 'errors.com.epicgames.fortnite.matchmaking.local_failure' : undefined, failure.status || 400);
    }
  });
  server.on('upgrade', (req, socket, head) => matchmaking.upgrade(req, socket, head));
  installXmpp(server, tokens, { social });
  server.matchmaking = matchmaking;
  server.on('close', () => { matchmaking.close(); social?.stop(); });
  server.social = social;
  server.createTcpXmpp = () => createTcpXmpp(tokens, { social });
  return server;
}

if (require.main === module) {
  let ready = false;
  const supervisorPid = Number(process.env.FORT_LOBBY_SUPERVISOR_PID);
  const server = createServer(defaultSaved, { isReady: () => ready, supervisorPid });
  const qos = require('./qos').createQosServer();
  const xmpp = server.createTcpXmpp();
  const listening = new Set();
  const started = name => {
    listening.add(name); ready = listening.size === 3;
    if (ready) console.log('Lobby 13.40 : http://127.0.0.1:3551 (connexion, casier et lancement BR depuis Jouer).');
  };
  const failed = (name, error) => {
    ready = false; console.error(`Local ${name}: ${error.message}`);
    // A partial backend can bind HTTP and authenticate with a different XMPP
    // process. Exit on any essential listener failure so the supervisor can retry.
    process.exit(1);
  };
  qos.once('listening', () => started('QoS'));
  xmpp.once('listening', () => started('XMPP'));
  server.once('listening', () => started('HTTP'));
  qos.on('error', error => failed('QoS', error));
  xmpp.on('error', error => failed('XMPP', error));
  server.on('error', error => failed('HTTP', error));
  xmpp.listen(3553, '127.0.0.1');
  server.listen(3551, '127.0.0.1');
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
    ready = false;
    server.matchmaking.close();
    try { qos.close(); } catch {}
    xmpp.closeClients(); xmpp.close();
    server.close(() => {
      if (!server.matchmaking.active) process.exit(0);
      else server.matchmaking.active.child?.once('exit', () => process.exit(0));
    });
  });
}
module.exports = { createServer };
