'use strict';
// The VPS owns the 30-second queues, elects one player host and gates the shared session on launcher/transport readiness.
// Only that player's Mac simulates gameplay; outbound WebSocket tunnels carry guest UDP through the VPS across NAT.
const crypto = require('node:crypto');
const fs = require('node:fs');
const { RelayHub } = require('./relay');
const { isWebSocketKey, refuseUpgrade, acceptWebSocket, frame } = require('./websocket');
const { loadout, buildMatchConfig } = require('./match-config');
const { plausibleRewards, plausibleQuestCounts, payable } = require('./fair-play');
const { MatchReplay } = require('./match-replay');
const { sanitizeText, BAN_DAYS, HOST_BANS_PER_DAY, CONFIRMATION_WINDOW_MS, parseReport, decide, banMessage, bannedUntil } = require('./anti-cheat');
const { createLateGame, planHash, guestView, leavePlan } = require('./lategame-manager');
const { isBattleRoyale, buildBattleRoyalePlan } = require('./br-plan');
const { formatOf, isLateGameMode, planGroups, capacity: lateGameCapacityOf, minimumPlayers: lateGameMinimumPlayers } = require('./lategame-matchmaking');
const { parseReport: parseLateGameReport, reconcile, hostSanction, scoringOf } = require('./lategame-scoring');
// Settled LateGame matches worth a look on the moderation channel; a plain forfeit win is not.
const LATEGAME_REVIEW_FLAGS = new Set(['unconfirmed_kills', 'shared_network', 'outvoted_witness', 'witness_objection', 'forfeit_too_early', 'host_left', 'host_blocked']);
/** The network a player connects from, as a fingerprint salted per service run: opponents can be compared, the address is never kept.
 *  IPv6 counts by its /64, the block one household gets. */
function networkFingerprint(address, salt) {
  if (typeof address !== 'string' || !address) return undefined;
  const plain = address.replace(/^::ffff:/i, '');
  const key = plain.includes(':') ? plain.split(':').slice(0, 4).join(':').toLowerCase() : plain;
  return crypto.createHmac('sha256', salt).update(key).digest('hex').slice(0, 16);
}

const PLAYLISTS = { playlist_defaultsolo: 'solo', playlist_defaultduo: 'duo', playlist_defaultsquad: 'squad', playlist_showdownalt_solo: 'arena',
  playlist_showdown_solo: 'lategame_solo', playlist_showdown_duos: 'lategame_duo' };
const PLAYLIST_NAMES = { solo: 'Playlist_DefaultSolo', duo: 'Playlist_DefaultDuo', squad: 'Playlist_DefaultSquad', arena: 'Playlist_ShowdownAlt_Solo',
  lategame_solo: 'Playlist_Showdown_Solo', lategame_duo: 'Playlist_Showdown_Duos' };
const HOST_STATES = new Set(['ready', 'travelling', 'preloaded', 'listening', 'boarding', 'running', 'rewards', 'quests', 'replay', 'anticheat', 'lategame', 'failed', 'ended']);
// What a host reports of its player's quests: one cumulative count per objective of the quests it was sent (Tools/Lobby/quests.js).
const MAX_QUEST_OBJECTIVES = 128, QUEST_OBJECTIVE = /^[a-z0-9_]{1,96}$/;
// While a game waits in the queue the VPS pings its socket and keeps the latest round trips.
const PING_INTERVAL_MS = 2000, ROUND_TRIPS = 8;
const ENDED_SESSION_UPDATE_TTL_MS = 120000, ENDED_SESSION_UPDATE_LIMIT = 256;
// A launcher's hardware is its word: beyond a real Mac (24 cores, 64 GiB), more earns nothing in the host score.
const MAX_CORES = 24, MAX_MEMORY_MB = 65536;
// Launchers before relay peer 100 accept guests 1 to 99 only: a LateGame match fills its 100th seat once every player can take it.
const LEGACY_RELAY_PEERS = 99;
// A Linux match server's map and warmup island load in about 3 minutes; a host that has not said it is ready by then restarts.
const PRELOAD_TIMEOUT_MS = 10 * 60 * 1000;
// A player who joins a match during its warmup must reach it within this time; the bus waits for them meanwhile.
const LATE_JOIN_TIMEOUT_MS = 45 * 1000;
// How a Linux match server's queue waits (lategame-settings.json "queue" overrides each one).
// LateGame Solo waits queueWaitMs (30 s) from its first player, then joinWaitSeconds more for each player who joins,
// at most joinWaitMaxSeconds after the countdown opened; a full match starts at once.
// A queue too small for the format's full teams (a lone Duo party) ends after opponentWaitSeconds instead of maxQueueMinutes.
const LATEGAME_QUEUE_DEFAULTS = Object.freeze({ onlineShare: 0.25, maxWaitSeconds: 90, expectedMatchSeconds: 480,
  serverStartSeconds: 60, serverRestartSeconds: 120, maxQueueMinutes: 30, joinWaitSeconds: 10, joinWaitMaxSeconds: 120, opponentWaitSeconds: 180 });
// Arena rules: real players only, at least two, gated on a compatible launcher. LateGame shares them and adds a plan.
const isArena = job => job?.mode === 'arena' || isLateGameMode(job?.mode);
const isLateGame = job => isLateGameMode(job?.mode);
// A bucket's buildUniqueId is Unreal's network compatibility ID, not the changelist.
// Fortnite identifies its actual release in the HTTP User-Agent. Keep synthetic CL buckets
// usable by existing adapters without a User-Agent, but never override an explicitly different client build.
const arenaClientBuild = (userAgent, buildUniqueId) => userAgent === undefined
  ? buildUniqueId === '14190742'
  : typeof userAgent === 'string' && userAgent.length <= 512 &&
    /^Fortnite\/\+\+Fortnite\+Release-13\.40-CL-14190742(?:\s|$)/.test(userAgent);
const diagnosticError = value => String(value)
  .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
  .replace(/\b(?:https?|wss?):\/\/[^\s"'<>]+/gi, '[url]')
  .replace(/(?:[A-Za-z]:\\|\/)[^\s"'<>]+/g, '[path]')
  .replace(/[A-Za-z0-9_-]{24,}/g, '[redacted]')
  .replace(/\s+/g, ' ').trim().slice(0, 200);

class MatchError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function parseBucket(value) {
  const parts = typeof value === 'string' ? value.split(':') : [];
  const mode = parts.length === 4 ? PLAYLISTS[parts[3].toLowerCase()] : undefined;
  // A game that still shows the selector from before LateGame Duo (2026-12-13).
  if (parts.length === 4 && parts[3].toLowerCase() === 'playlist_showdown_trios')
    throw new MatchError('LateGame Trio est remplacé par LateGame Duo : relance le jeu pour mettre le sélecteur de modes à jour.');
  if (!mode || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1]) || !/^[A-Z]{2,5}$/.test(parts[2]))
    throw new MatchError('Choisis Solo, Duo, Squads, Arène Solo ou LateGame Arena. Ce mode ne prend pas en charge le Créatif.');
  return { mode, buildUniqueId: parts[0], bucketRevision: parts[1], region: parts[2] };
}

// The dedicated host has no local XP profile for a remote player.
function setDuoLevel(plan, accountId, athena) {
  const level = athena.stats?.attributes?.level;
  if (plan.format !== 'duo' || !Number.isInteger(level) || level < 1 || level > 200) return;
  const seat = plan.players.find(player => player.accountId === accountId);
  if (seat) seat.seasonLevel = level;
}

/** A filming reservation and the matches it already used (its state file, when it is for the same accounts and count). */
function loadReservation({ accounts, matches, stateFile = null }) {
  const key = `${[...accounts].sort().join(',')}:${matches}`;
  let played = 0;
  try { const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (saved.key === key && Number.isSafeInteger(saved.played)) played = saved.played; }
  catch { /* first start, or no state file */ }
  return { accounts: new Set(accounts), matches, key, played, stateFile };
}

/** The accounts' matches. `profiles` is GameProfiles (game-profiles.js), `store` the AccountStore (match history). */
class MatchCoordinator {
  constructor({ profiles, store, metadata = {}, publicUrl = null, timeoutMs = 600000, agentGraceMs = 30000, queueWaitMs = 30000,
    networkTtlMs = 90000, relay, onArenaStarted = () => {}, onArenaAborted = () => {}, log = console.log,
    clock = () => Date.now(), banDays = BAN_DAYS, hostBansPerDay = HOST_BANS_PER_DAY, autoBanAim = false, anticheatExempt = [],
    lateGame = createLateGame({ log }), partyKey = () => null, partySize = () => 1, onLateGameDisputed = () => {}, onLateGameModeration = () => {},
    dedicatedHosts = [], testLateGameAccounts = [], lateGameReserved = null }) {
    // `clock` times a running match for its host's rewards.
    // `banDays`, `hostBansPerDay` and `autoBanAim` are the anti-cheat's sanctions (anti-cheat.js); `anticheatExempt` lists the account IDs
    // its detections never concern (SATURNFN_ANTICHEAT_EXEMPT: the admin's own account, which tests movement in real matches).
    // `onLateGameDisputed` and `onLateGameModeration` receive the LateGame events for the moderation channel (server.js: the outbox).
    Object.assign(this, { profiles, store, metadata, publicUrl, timeoutMs, agentGraceMs, queueWaitMs, networkTtlMs,
      onArenaStarted, onArenaAborted, log, clock, banDays, hostBansPerDay, autoBanAim, lateGame, partyKey, partySize, onLateGameDisputed,
      onLateGameModeration });
    this.networkSalt = crypto.randomBytes(16);
    this.anticheatExempt = new Set(anticheatExempt);
    // Linux match servers' accounts (SATURNFN_DEDICATED_HOSTS). When any is configured, they alone host LateGame Arena:
    // each parks its game's matchmaking until a match needs a host, and hosts one match at a time.
    // An entry is an account ID (any format) or { accountId, format }: that server only hosts LateGame of this format.
    const entries = dedicatedHosts.map(entry => typeof entry === 'string' ? { accountId: entry, format: null } : { accountId: entry.accountId, format: entry.format ?? null });
    this.dedicatedFormats = new Map(entries.map(entry => [entry.accountId, entry.format]));
    this.dedicatedHosts = new Set(this.dedicatedFormats.keys()); this.dedicatedPool = new Set(); this.dedicatedGroups = new Set();
    this.lateGameDurations = [];
    // Local trials only (server.js refuses it with a public address): these accounts' searches are LateGame Solo whatever their game
    // selected, for automated tests whose headless game cannot open the mode selector.
    this.testLateGameAccounts = new Set(testLateGameAccounts);
    // A filming session (SATURNFN_LATEGAME_RESERVED): only these accounts may search LateGame Arena for its next `matches` matches.
    // The count of those already started survives restarts in `stateFile`; a new list or count starts again from zero.
    this.reservation = lateGameReserved?.accounts?.length && lateGameReserved.matches > 0 ? loadReservation(lateGameReserved) : null;
    this.agents = new Map(); this.active = new Map(); this.tickets = new Map(); this.sessions = new Map(); this.agentTimers = new Map();
    this.endedSessionUpdates = new Map();
    this.recentReplays = new Map();
    this.nativeAgents = new WeakSet(); this.agentDetails = new WeakMap(); this.network = new Map(); this.queues = new Map();
    this.relay = relay ?? new RelayHub({ isAuthorized: id => {
      const job = this.tickets.get(id);
      return Boolean(job && this.active.get(job.account.accountId) === job && job.agent && this.authenticatedAgent(job.agent));
    }, onDisconnect: id => this.relayDisconnected(id) });
  }
  /** A relay connection closed. After a LateGame's final table its server stops and closes the relay, sometimes before its
   *  'ended' report arrives: that is the normal end of the match, never an error for its players. */
  relayDisconnected(id) {
    const job = this.tickets.get(id);
    if (!job?.group) return;
    if (job.group.lateGameFinal && !job.group.ending) return this.finish(job, null);
    this.cancel(job, 'Le relais réseau de la partie a été coupé.');
  }

  // ---- the launcher's control stream
  /** One /v1/launcher/events stream of a signed-in launcher. Returns its close function. */
  connectAgent(account, send, { video = false, nativeConfig = false, multiplayer = false, reassignment = false, arena = false, lateGame = false, lateGameDuo = false,
    isAuthenticated = () => true, address = null, relayPeers = LEGACY_RELAY_PEERS, preload = false, lateJoin = false } = {}) {
    const { accountId } = account;
    let set = this.agents.get(accountId);
    if (!set) this.agents.set(accountId, set = new Set());
    set.add(send); this.agentDetails.set(send, { video, multiplayer, reassignment, arena, lateGame, lateGameDuo: lateGameDuo === true, address, isAuthenticated, preload: preload === true, lateJoin: lateJoin === true,
      relayPeers: Number.isInteger(relayPeers) && relayPeers >= LEGACY_RELAY_PEERS && relayPeers <= 100 ? relayPeers : LEGACY_RELAY_PEERS });
    if (nativeConfig) this.nativeAgents.add(send);
    clearTimeout(this.agentTimers.get(accountId)); this.agentTimers.delete(accountId);
    // The match this server believes runs on that Mac: a launcher that restarted ends it if it has no host for it.
    let job = this.active.get(accountId);
    if (isArena(job) && job.group && !job.group.running && job.agent && job.agent !== send) {
      this.cancel(job, 'Le launcher a changé pendant la préparation de l’arène. Relance la recherche.');
      job = this.active.get(accountId);
    }
    // Another launcher signed into the same account must not be told to end the
    // runner owned by a stream that is still connected. A genuine restart still
    // receives the stale job after its assigned stream has disconnected.
    const assignedElsewhere = job?.agent && job.agent !== send && set.has(job.agent) && this.authenticatedAgent(job.agent);
    if (job?.agent && !assignedElsewhere) job.agent = send;
    send({ type: 'hello', job: job && !assignedElsewhere && !['ticket', 'queued', 'parked'].includes(job.state) ? job.id : null });
    if (video && !assignedElsewhere) {
      const track = (job?.group?.replay ?? this.recentReplays.get(accountId)?.replay)?.players.get(accountId);
      if (track && job?.id === track.job && job.state === 'running') send({ type: 'match.record', job: track.job });
      if (track) for (const reportId of track.requests) send({ type: 'match.video', job: track.job, reportId });
    }
    return () => {
      set.delete(send);
      this.nativeAgents.delete(send); this.agentDetails.delete(send);
      if (set.size) {
        const current = this.active.get(accountId);
        if (isArena(current) && !current.group?.running && (current.agent === send || !this.arenaAgent(accountId, current.mode)))
          this.cancel(current, 'Le launcher compatible arène s’est déconnecté.');
        return;
      }
      this.agents.delete(accountId);
      // A competitive reservation cannot survive on an absent launcher during preparation.
      const preparing = this.active.get(accountId);
      if (isArena(preparing) && !preparing.group?.running) this.cancel(preparing, 'Un joueur a quitté la préparation de l’arène.');
      const timer = setTimeout(() => {
        this.agentTimers.delete(accountId);
        const current = this.active.get(accountId);
        if (current && !this.agents.has(accountId)) this.cancel(current, 'Le launcher SaturnFN s’est fermé : la partie ne peut plus être suivie.');
      }, this.agentGraceMs);
      timer.unref?.();
      this.agentTimers.set(accountId, timer);
    };
  }
  multiplayerAgent(accountId, reassignment = false) {
    return [...(this.agents.get(accountId) ?? [])].reverse().find(send => {
      const details = this.agentDetails.get(send);
      return this.authenticatedAgent(send) && details?.multiplayer && (!reassignment || details.reassignment);
    });
  }
  /** The launcher able to play this competitive mode: LateGame needs one that understands its plan. */
  arenaAgent(accountId, mode = 'arena') {
    const feature = isLateGameMode(mode) ? 'lateGame' : 'arena';
    // Launchers before LateGame Duo (X-SaturnFN-LateGame-Duo) refuse its match.start: their player is asked to update instead.
    const duo = mode === 'lategame_duo' && !this.dedicatedHosts.has(accountId);
    return [...(this.agents.get(accountId) ?? [])].reverse().find(send =>
      this.authenticatedAgent(send) && this.agentDetails.get(send)?.[feature] && (!duo || this.agentDetails.get(send)?.lateGameDuo) &&
      this.agentDetails.get(send)?.multiplayer && this.nativeAgents.has(send));
  }
  authenticatedAgent(send) {
    try { return this.agentDetails.get(send)?.isAuthenticated() === true; } catch { return false; }
  }
  arenaMemberConnected(job) {
    return Boolean(job.agent && this.arenaAgent(job.account.accountId, job.mode) === job.agent && this.relay.ready(job.id));
  }
  connectedGame(job) { return Boolean(job.socket && !job.socket.destroyed && !job.socket.writableEnded); }
  /** A parked server's game is ready: its ticket still open, or its map preloaded (Play closed that ticket on purpose). */
  freeServerGame(job) { return job.preloaded ? job.agent === this.arenaAgent(job.account.accountId, 'lategame_solo') : this.connectedGame(job); }
  registerNetwork(account, metrics = {}, address = null) {
    const ranges = { latencyMs: [0, 10000], jitterMs: [0, 10000], cores: [1, 1024], memoryMb: [128, 4194304] };
    for (const [key, [min, max]] of Object.entries(ranges))
      if (!Number.isFinite(metrics[key]) || metrics[key] < min || metrics[key] > max) throw new MatchError('Mesures réseau invalides.');
    const value = Object.fromEntries(Object.keys(ranges).map(key => [key, metrics[key]]));
    this.network.set(account.accountId, { ...value, address, updatedAt: Date.now() });
    return { accepted: true };
  }
  agentOnline(accountId) { return [...(this.agents.get(accountId) ?? [])].some(send => this.authenticatedAgent(send)); }
  notifyAgent(accountId, event) { for (const send of this.agents.get(accountId) ?? []) if (this.authenticatedAgent(send)) send(event); }
  status(accountId) {
    const job = this.active.get(accountId);
    return job ? { state: job.state, mode: job.mode, error: job.error || null } : { state: 'idle' };
  }
  /** The public counters (GET /v1/stats): matches running now, and the players waiting in a queue. */
  liveCounts() {
    const running = new Set();
    let queued = 0;
    for (const job of this.active.values()) {
      if (job.reachedRunning) running.add(job.group ?? job);
      else if (job.state === 'queued') queued++;
    }
    return { matches: running.size, queued };
  }
  lifecycle(job, event, error) {
    const role = job.group ? (job.isHost ? 'host' : 'guest') : job.address ? 'guest' : 'host';
    this.log(`Match ${job.mode}: role=${role} event=${event} state=${job.state}${error ? ` error=${diagnosticError(error)}` : ''}`);
    if (error) job.loggedFailure = true;
  }

  // ---- the game's requests
  /** `base` is the origin the game reached (behind Caddy: https://<domain>), for the WebSocket address when publicUrl is not set. */
  ticket(account, url, base, { userAgent } = {}) {
    let bucket = parseBucket(url.searchParams.get('bucketId'));
    if (this.testLateGameAccounts.has(account.accountId) && !this.dedicatedHosts.has(account.accountId)) bucket = { ...bucket, mode: 'lategame_solo' };
    if (url.searchParams.get('player.platform') !== 'Mac') throw new MatchError('Ce serveur utilise le build Mac 13.40.');
    const ban = this.store.activeBan(account.accountId);
    if (ban) throw new MatchError(`${bannedUntil(ban)} ${banMessage(ban)}`, 403);
    if (this.dedicatedHosts.has(account.accountId)) return this.dedicatedTicket(account, bucket, base);
    if (isArena(bucket) && !arenaClientBuild(userAgent, bucket.buildUniqueId))
      throw new MatchError('L’arène utilise uniquement le build Mac 13.40 CL 14190742 du chapitre 2 saison 3.');
    if (isLateGame(bucket) && !this.lateGame.enabled) throw new MatchError('LateGame Arena est momentanément indisponible.', 503);
    if (isLateGame(bucket) && this.reservedLateGame() && !this.reservation.accounts.has(account.accountId))
      throw new MatchError('LateGame Arena est réservé pour un tournage pendant quelques parties. Réessaie dans un moment.', 503);
    if (isLateGame(bucket) && this.dedicatedHosts.size && !this.dedicatedServersOnline(formatOf(bucket.mode)))
      throw new MatchError(`Le serveur LateGame Arena ${formatOf(bucket.mode) === 'duo' ? 'Duo' : 'Solo'} est hors ligne pour le moment. Réessaie dans quelques minutes.`, 503);
    if (!this.agentOnline(account.accountId))
      throw new MatchError('Garde le launcher SaturnFN ouvert pendant que tu joues : c’est lui qui lance la partie sur ton Mac.', 503);
    if (isArena(bucket) && !this.arenaAgent(account.accountId, bucket.mode))
      throw new MatchError(isLateGame(bucket) ? 'Mets à jour le launcher pour jouer à LateGame Arena.'
        : 'Mets à jour le launcher pour jouer en arène avec au moins deux joueurs réels.', 503);
    let job = this.active.get(account.accountId);
    // A guest clicking Play again has returned to its lobby. Release its previous participation before reserving a new one.
    if (job?.group && !job.isHost && job.handedOff && ['assigned', 'travelling', 'running'].includes(job.state)) {
      this.cancel(job); job = null;
    }
    // A guest whose game never sent its join (two-Mac test): the next search replaces it.
    if (job && !job.group && job.address && job.state === 'assigned') { this.release(job); job = null; }
    if (job && ['ticket', 'queued'].includes(job.state) && job.mode === bucket.mode && job.buildUniqueId === bucket.buildUniqueId &&
        job.bucketRevision === bucket.bucketRevision && job.region === bucket.region) return this.ticketResponse(job, base);
    if (job) throw new MatchError('Une partie est déjà en préparation ou en cours.', 409);
    job = { ...bucket, account: { accountId: account.accountId, displayName: account.displayName }, id: crypto.randomBytes(24).toString('hex'),
      sessionId: crypto.randomBytes(16).toString('hex'), matchId: crypto.randomBytes(16).toString('hex'), ownerId: crypto.randomBytes(16).toString('hex'),
      encryptionKey: crypto.randomBytes(32).toString('base64'),
      state: 'ticket', socket: null, handedOff: false, address: null, base, multiplayer: Boolean(this.multiplayerAgent(account.accountId)) };
    this.active.set(account.accountId, job); this.tickets.set(job.id, job); this.sessions.set(job.sessionId, job);
    job.timer = setTimeout(() => this.cancel(job, 'Le lancement de la partie a expiré.'), this.timeoutMs);
    job.timer.unref?.();
    return this.ticketResponse(job, base);
  }
  /** A Linux match server's game searching: its job parks (upgrade) until a LateGame match needs a host. Its own bucket is irrelevant. */
  dedicatedTicket(account, bucket, base) {
    if (!this.arenaAgent(account.accountId, 'lategame_solo'))
      throw new MatchError('Le serveur de parties doit garder son agent SaturnFN connecté.', 503);
    let job = this.active.get(account.accountId);
    if (job?.dedicated && ['ticket', 'parked'].includes(job.state)) return this.ticketResponse(job, base);
    if (job) throw new MatchError('Une partie est déjà en préparation ou en cours.', 409);
    job = { ...bucket, mode: `lategame_${this.dedicatedFormats.get(account.accountId) ?? 'solo'}`, dedicated: true,
      account: { accountId: account.accountId, displayName: account.displayName },
      id: crypto.randomBytes(24).toString('hex'), sessionId: crypto.randomBytes(16).toString('hex'), matchId: crypto.randomBytes(16).toString('hex'),
      ownerId: crypto.randomBytes(16).toString('hex'), encryptionKey: crypto.randomBytes(32).toString('base64'),
      state: 'ticket', socket: null, handedOff: false, address: null, base, multiplayer: true };
    this.active.set(account.accountId, job); this.tickets.set(job.id, job); this.sessions.set(job.sessionId, job);
    job.timer = setTimeout(() => this.cancel(job, 'Le lancement de la partie a expiré.'), this.timeoutMs);
    job.timer.unref?.();
    return this.ticketResponse(job, base);
  }
  ticketResponse(job, base) {
    const origin = new URL(this.publicUrl || base);
    const ws = `${origin.protocol === 'https:' ? 'wss' : 'ws'}://${origin.host}`;
    return { serviceUrl: `${ws}/v1/matchmaking?ticket=${job.id}`, ticketType: 'mms-player',
      payload: Buffer.from(job.id).toString('base64'), signature: Buffer.from(job.sessionId).toString('base64') };
  }
  send(job, name, payload) {
    if (job.socket && !job.socket.destroyed && !job.socket.writableEnded) job.socket.write(frame(JSON.stringify({ name, payload }), 1));
  }
  closeSocket(job, success = false) {
    if (!job.socket || job.socket.destroyed || job.socket.writableEnded) return;
    let payload = Buffer.alloc(0);
    if (success) {
      const reason = 'service.success.0';
      payload = Buffer.alloc(2 + Buffer.byteLength(reason));
      payload.writeUInt16BE(1000); payload.write(reason, 2);
    }
    job.socket.end(frame(payload, 8));
  }
  /** The game's matchmaking WebSocket; false when the upgrade is for another path. */
  upgrade(req, socket, head) {
    if (this.relay.upgrade(req, socket, head)) return true;
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch { refuseUpgrade(socket); return true; }
    if (url.pathname !== '/v1/matchmaking') return false;
    const job = this.tickets.get(url.searchParams.get('ticket') ?? ''), key = req.headers['sec-websocket-key'];
    if (!job || job.state !== 'ticket' || this.active.get(job.account.accountId) !== job || req.headers['sec-websocket-version'] !== '13' ||
        !isWebSocketKey(key)) {
      refuseUpgrade(socket); return true;
    }
    acceptWebSocket(socket, key);
    job.socket = socket; job.state = job.dedicated ? 'parked' : 'queued';
    socket.on('close', () => { if (!job.handedOff) this.cancelSearch(job); });
    this.send(job, 'StatusUpdate', { state: 'Connecting' });
    this.send(job, 'StatusUpdate', { state: 'Waiting', totalPlayers: 1, connectedPlayers: 1 });
    let buffer = Buffer.alloc(0), windowStart = Date.now(), frames = 0, bytes = 0;
    const receive = data => {
      if (socket.destroyed || socket.writableEnded || this.active.get(job.account.accountId) !== job) return;
      buffer = buffer.length ? Buffer.concat([buffer, data]) : data;
      if (buffer.length > 65550) return socket.destroy();
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 15;
        if ((buffer[0] & 0xf0) !== 0x80 || !(buffer[1] & 128) || ![1, 8, 9, 10].includes(opcode) || (buffer[1] & 127) === 127)
          return socket.destroy();
        let length = buffer[1] & 127, offset = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2); offset = 4;
          if (length < 126) return socket.destroy();
        }
        if (opcode !== 1 && (length > 125 || (opcode === 8 && length === 1))) return socket.destroy();
        if (buffer.length < offset + 4 + length) return;
        // Queue traffic is a heartbeat or cancellation, never a game-packet stream.
        if (Date.now() - windowStart >= 1000) { windowStart = Date.now(); frames = bytes = 0; }
        if (++frames > 128 || (bytes += offset + 4 + length) > 256 * 1024 || socket.writableLength >= 2 * 1024 * 1024)
          return socket.destroy();
        const mask = buffer.subarray(offset, offset + 4); offset += 4;
        const payload = Buffer.from(buffer.subarray(offset, offset + length)); buffer = buffer.subarray(offset + length);
        for (let i = 0; i < payload.length; ++i) payload[i] ^= mask[i % 4];
        if (opcode === 8) { socket.end(frame('', 8)); return; }
        if (opcode === 9) socket.write(frame(payload, 10));
        if (opcode === 10) this.answeredPing(job, payload);
        if (opcode === 1) {
          // Fortnite's 30-second service heartbeat is a text message, not JSON
          // or a WebSocket control ping. It must survive the queue window.
          const message = payload.toString();
          if (message === 'ping' || message === 'PING') { socket.write(frame(message === 'ping' ? 'pong' : 'PONG', 1)); continue; }
          try { if (JSON.parse(message).name === 'Cancel') this.cancelSearch(job); } catch { socket.destroy(); return; }
        }
      }
    };
    socket.on('data', receive);
    if (head.length) receive(head);
    if (socket.destroyed || this.active.get(job.account.accountId) !== job) return true;
    if (!this.agentOnline(job.account.accountId)) { this.cancel(job, 'Le launcher SaturnFN ne répond plus : relance-le, puis Jouer.'); return true; }
    if (job.dedicated) { this.park(job); return true; }
    this.enqueue(job);
    this.ping(job);
    return true;
  }
  /** A launcher can understate its round trip to become host. The game's socket answers WebSocket pings itself, echoing their
   *  payload (RFC 6455): a random one times the trip to that Mac, and a pong cannot be sent before its ping arrives. */
  ping(job) {
    clearTimeout(job.pingTimer);
    if (job.state !== 'queued' || !this.connectedGame(job)) return;
    job.ping = { payload: crypto.randomBytes(8), sentAt: Date.now() };
    job.socket.write(frame(job.ping.payload, 9));
    job.pingTimer = setTimeout(() => this.ping(job), PING_INTERVAL_MS); job.pingTimer.unref?.();
  }
  answeredPing(job, payload) {
    if (!job.ping || !payload.equals(job.ping.payload)) return;
    (job.roundTrips ||= []).push(Date.now() - job.ping.sentAt);
    if (job.roundTrips.length > ROUND_TRIPS) job.roundTrips.shift();
    job.ping = null;
  }

  queueKey(job) { return [job.buildUniqueId, job.bucketRevision, job.region, job.mode, job.multiplayer ? 'shared' : job.account.accountId].join(':'); }
  enqueue(job) {
    const key = this.queueKey(job);
    // A LateGame match whose bus has not left yet takes them at once.
    if (this.joinOpenMatch(job, key)) return;
    let queue = this.queues.get(key);
    if (!queue) {
      queue = { key, members: new Set(), deadline: Date.now() + this.queueWaitMs, countdown: this.joinCountdown(job), openedAt: Date.now() };
      this.queues.set(key, queue);
      queue.timer = setTimeout(() => this.launchQueue(queue), this.queueWaitMs); queue.timer.unref?.();
    }
    queue.members.add(job); job.queue = queue; job.queuedAt = Date.now();
    if (queue.countdown) this.extendCountdown(queue);
    // After the collection window, a lone arena player waits for an actual opponent.
    // No polling timer or fabricated countdown is needed while that opponent is absent.
    else if (isArena(job) && queue.deadline === null && queue.members.size >= 2) {
      queue.deadline = Date.now();
      queue.timer = setTimeout(() => this.launchQueue(queue), 0); queue.timer.unref?.();
    }
    this.queueStatus(queue);
  }
  /** LateGame Solo on the Linux match servers: every player who joins gives the others a little more time to come. */
  joinCountdown(job) { return isLateGame(job) && formatOf(job.mode) === 'solo' && this.dedicatedHosts.size > 0 && !!this.lateGame.settings; }
  /** Another player joined a countdown queue: it launches joinWaitSeconds later (at once when full). A lone player's first
   *  opponent opens a new countdown. */
  extendCountdown(queue) {
    if (queue.members.size < 2) return;
    const rules = this.lateGameQueueRules(), now = Date.now(), extra = rules.joinWaitSeconds * 1000;
    if (queue.deadline === null) queue.openedAt = now;
    const full = queue.members.size >= this.lateGameCapacity('solo', [...queue.members]);
    queue.deadline = full ? now : Math.min(Math.max(queue.deadline ?? now, now) + extra,
      Math.max(queue.openedAt + rules.joinWaitMaxSeconds * 1000, now));
    clearTimeout(queue.timer);
    queue.timer = setTimeout(() => this.launchQueue(queue), Math.max(0, queue.deadline - now)); queue.timer.unref?.();
  }
  queueStatus(queue) {
    const dedicated = this.dedicatedLateGame(queue);
    const eta = dedicated ? this.lateGameEta(queue) : null;
    const minimum = dedicated && !queue.countdown ? this.lateGameMinimum(dedicated.format, dedicated.limit) : 2;
    for (const job of queue.members) {
      const missingOpponent = isArena(job) && queue.members.size < 2;
      this.send(job, 'StatusUpdate', { state: 'Queued', ticketId: job.id,
        queuedPlayers: queue.members.size - 1,
        estimatedWaitSec: missingOpponent ? -1 : dedicated ? eta : Math.max(0, Math.ceil((queue.deadline - Date.now()) / 1000)),
        status: isArena(job) ? { minimumPlayers: minimum, waitingForPlayers: missingOpponent || queue.members.size < minimum, bots: 0 } : {} });
    }
  }
  waitForArenaOpponent(queue, members) {
    const pending = { key: queue.key, members: new Set(members), deadline: null, timer: null };
    this.queues.set(queue.key, pending);
    for (const job of members) { job.queue = pending; job.state = 'queued'; }
    this.queueStatus(pending);
  }
  removeQueue(job) {
    const queue = job.queue;
    if (!queue) return;
    queue.members.delete(job); job.queue = null;
    if (!queue.members.size) { clearTimeout(queue.timer); clearTimeout(queue.opponentTimer); clearInterval(queue.statusTimer); if (this.queues.get(queue.key) === queue) this.queues.delete(queue.key); }
    else this.queueStatus(queue);
  }
  hostScore(job) {
    const metrics = this.network.get(job.account.accountId);
    if (!metrics || Date.now() - metrics.updatedAt > this.networkTtlMs) return Infinity;
    // RTT to the common relay estimates the added delay for every guest. Hardware is a bounded capacity penalty.
    // The VPS's own pings of the game can only make the launcher's figures worse, never better.
    const trips = job.roundTrips ?? [], sorted = [...trips].sort((a, b) => a - b);
    const latency = Math.max(metrics.latencyMs, sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0);
    const jitter = Math.max(metrics.jitterMs, trips.length > 1 ? trips.slice(1).reduce((sum, trip, index) => sum + Math.abs(trip - trips[index]), 0) / (trips.length - 1) : 0);
    return latency + 2 * jitter + 80 / Math.min(metrics.cores, MAX_CORES) + 32768 / Math.min(metrics.memoryMb, MAX_MEMORY_MB);
  }
  /** The host controls its match: an account the admin removed from hosting is chosen only when no other participant can host. */
  electHost(members) {
    const blocked = this.store.hostingBlocked([...members].map(job => job.account.accountId));
    return [...members].sort((a, b) => blocked.has(a.account.accountId) - blocked.has(b.account.accountId) ||
      this.hostScore(a) - this.hostScore(b) || a.queuedAt - b.queuedAt)[0];
  }
  launchQueue(queue) {
    if (this.queues.get(queue.key) !== queue) return;
    this.queues.delete(queue.key); clearTimeout(queue.timer); clearTimeout(queue.opponentTimer); clearInterval(queue.statusTimer);
    const waiting = [...queue.members]; queue.members.clear();
    const valid = [];
    for (const job of waiting) {
      job.queue = null;
      if (this.active.get(job.account.accountId) !== job || job.state !== 'queued') continue;
      if (!this.connectedGame(job) || !this.agentOnline(job.account.accountId) ||
          (job.multiplayer && !this.multiplayerAgent(job.account.accountId)) || (isArena(job) && !this.arenaAgent(job.account.accountId, job.mode))) {
        this.finish(job, 'Le launcher SaturnFN ne répond plus : relance-le, puis Jouer.'); continue;
      }
      try {
        job.selected = loadout(this.profiles.get(job.account).data.athena);
        job.config = buildMatchConfig(job.mode, job.selected, this.metadata, [job.account.accountId]);
        valid.push(job);
      } catch (error) { this.finish(job, `Profil illisible : ${error.message}`); }
    }
    if (isLateGame(valid[0]) && this.dedicatedHosts.size) { this.launchDedicatedLateGame(queue, valid); return; }
    if (isLateGame(valid[0])) {
      const { matches, waiting } = planGroups(formatOf(valid[0].mode), valid, this.lateGame.settings, job => this.partyKey(job.account.accountId));
      for (const members of matches) this.startGroup(members);
      if (waiting.length) this.waitForArenaOpponent(queue, waiting);
      return;
    }
    while (valid.length) {
      if (isArena(valid[0]) && valid.length < 2) { this.waitForArenaOpponent(queue, valid); break; }
      this.startGroup(valid.splice(0, 16));
    }
  }
  // ---- Linux match servers (dedicated hosts) for LateGame Arena
  /** Whether the server `accountId` hosts LateGame `format` (null: any). */
  servesFormat(accountId, format) {
    const own = this.dedicatedFormats.get(accountId);
    return this.dedicatedHosts.has(accountId) && (!format || !own || own === format);
  }
  dedicatedServersOnline(format = null) {
    return [...this.dedicatedHosts].some(accountId => this.servesFormat(accountId, format) && this.arenaAgent(accountId, 'lategame_solo'));
  }
  /** Public aggregate readiness: an agent alone does not establish that its Fortnite process is available. */
  serverStatus() {
    const counts = { configured: this.dedicatedHosts.size, connected: 0, ready: 0, busy: 0 };
    for (const accountId of this.dedicatedHosts) {
      const agent = this.arenaAgent(accountId, 'lategame_solo');
      if (!agent) continue;
      counts.connected++;
      const job = this.active.get(accountId);
      if (!job?.dedicated) continue;
      if (job.state === 'parked' && this.dedicatedPool.has(job) && this.freeServerGame(job)) counts.ready++;
      else {
        const group = job.group;
        // Play closes the matchmaking socket on purpose: the host's relay is its live transport afterwards.
        if (group?.dedicated && this.dedicatedGroups.has(group) && group.host === job && group.members.has(job) &&
            !group.ending && job.agent === agent && (job.handedOff ? this.relay.ready(job.id) : this.connectedGame(job))) counts.busy++;
      }
    }
    return counts;
  }
  lateGameQueueRules() { return { ...LATEGAME_QUEUE_DEFAULTS, ...(this.lateGame.settings?.queue ?? {}) }; }
  // Fortnite rejects SessionAssignment in WaitingForParty, even when the ticket bypasses the normal queue.
  sendQueuedStatus(job) {
    this.send(job, 'StatusUpdate', { state: 'Queued', ticketId: job.id, queuedPlayers: 0, estimatedWaitSec: -1, status: {} });
  }
  /** A server's parked game: it hosts the next LateGame match that finds no other free server. */
  park(job) {
    clearTimeout(job.timer); job.parkedAt = Date.now();
    this.sendQueuedStatus(job);
    // An agent that preloads first joins this job's own session and loads the map: the server only counts as free once its host
    // says the world is ready, and a match then starts in seconds instead of minutes.
    const agent = this.arenaAgent(job.account.accountId, 'lategame_solo');
    if (!job.preloaded && agent && this.agentDetails.get(agent)?.preload) {
      job.state = 'preloading'; job.agent = agent;
      job.timer = setTimeout(() => this.cancel(job, 'Le préchargement de la carte a expiré.'), PRELOAD_TIMEOUT_MS); job.timer.unref?.();
      if (this.authenticatedAgent(agent)) agent({ type: 'match.preload', job: job.id, reservedPlayers: [job.account.accountId] });
      this.log(`Match lategame: role=server event=preloading servers=${this.dedicatedPool.size}`);
      return;
    }
    this.dedicatedPool.add(job);
    this.log(`Match lategame: role=server event=parked servers=${this.dedicatedPool.size}`);
    this.retryLateGameQueues();
  }
  takeDedicatedHost(format) {
    for (const job of [...this.dedicatedPool]) {
      // Another format's server stays parked for its own players.
      if (this.active.get(job.account.accountId) === job && !this.servesFormat(job.account.accountId, format)) continue;
      this.dedicatedPool.delete(job);
      if (this.active.get(job.account.accountId) === job && job.state === 'parked' && this.freeServerGame(job) &&
          this.arenaAgent(job.account.accountId, 'lategame_solo')) return job;
      if (this.active.get(job.account.accountId) === job) this.cancel(job, 'Le serveur de parties ne répond plus.');
    }
    return null;
  }
  /** LateGame queues waiting for players or for a server try again: a server parked, or a match ended. */
  retryLateGameQueues() {
    for (const queue of [...this.queues.values()])
      if (queue.lateGame && queue.deadline === null && queue.members.size >= 2 && this.queues.get(queue.key) === queue) this.launchQueue(queue);
  }
  /** The format and seat limit of a LateGame queue served by Linux match servers; null for any other queue. */
  dedicatedLateGame(queue) {
    const first = queue.members.values().next().value;
    if (!this.dedicatedHosts.size || !isLateGame(first) || !this.lateGame.settings) return null;
    const format = formatOf(first.mode);
    return { format, limit: this.lateGameCapacity(format, [...queue.members]) };
  }
  /** At most the format's capacity. Every player is a relay guest (the server is peer 0): 99 of them until every player's launcher
   *  accepts relay peer 100. */
  lateGameCapacity(format, jobs) {
    const peers = Math.min(...jobs.map(job => this.agentDetails.get(this.arenaAgent(job.account.accountId, job.mode))?.relayPeers ?? LEGACY_RELAY_PEERS));
    return Math.min(lateGameCapacityOf(format, this.lateGame.settings), Number.isFinite(peers) ? peers : LEGACY_RELAY_PEERS, 100);
  }
  /** The players a match waits for: a share of everyone signed in (20 online: at least 5), at most a full match, and never fewer
   *  than the format's full teams (Solo 2, Duo 4: lategame-matchmaking.js minimumPlayers). */
  lateGameMinimum(format, limit) {
    const share = this.lateGameQueueRules().onlineShare;
    const online = [...this.agents.keys()].filter(accountId => !this.dedicatedHosts.has(accountId) && this.agentOnline(accountId)).length;
    return Math.max(lateGameMinimumPlayers(format, this.lateGame.settings), Math.min(limit, Math.ceil(online * share)));
  }
  /** How long a match lasts on a server, from the last ones (or the configured estimate before any). */
  expectedLateGameMs() {
    const recent = this.lateGameDurations;
    return recent.length ? recent.reduce((sum, value) => sum + value, 0) / recent.length : this.lateGameQueueRules().expectedMatchSeconds * 1000;
  }
  /** Seconds until a busy server is free again, its game restarted; null when no server is connected. */
  dedicatedBusySeconds(format = null) {
    const rules = this.lateGameQueueRules(), now = Date.now(), expected = this.expectedLateGameMs();
    const remaining = [...this.dedicatedGroups].filter(group => this.servesFormat(group.host.account.accountId, format))
      .map(group => Math.max(15000, expected - (now - group.createdAt)) / 1000 + rules.serverRestartSeconds);
    if (remaining.length) return Math.ceil(Math.min(...remaining));
    return this.dedicatedServersOnline(format) ? rules.serverRestartSeconds : null;
  }
  /** The wait shown in the queue: for the minimum of players (or the longest wait), then for a free server, then its travel. */
  lateGameEta(queue) {
    const dedicated = this.dedicatedLateGame(queue);
    // Too few players for the format's two full teams: no match can start before others search, so no wait to show.
    if (!dedicated || queue.members.size < lateGameMinimumPlayers(dedicated.format, this.lateGame.settings)) return -1;
    const rules = this.lateGameQueueRules(), now = Date.now(), members = [...queue.members];
    let wait = 0;
    if (queue.countdown) wait = queue.deadline === null ? 0 : Math.max(0, Math.ceil((queue.deadline - now) / 1000));
    else if (members.length < this.lateGameMinimum(dedicated.format, dedicated.limit)) {
      const oldest = Math.min(...members.map(job => job.queuedAt ?? now));
      wait = Math.max(0, Math.ceil((oldest + rules.maxWaitSeconds * 1000 - now) / 1000));
    }
    const free = [...this.dedicatedPool].some(job => job.state === 'parked' && this.freeServerGame(job) && this.servesFormat(job.account.accountId, dedicated.format));
    if (!free) {
      const busy = this.dedicatedBusySeconds(dedicated.format);
      if (busy === null) return -1;
      wait = Math.max(wait, busy);
    }
    return wait + rules.serverStartSeconds;
  }
  /** Groups the queue's players, waits for the minimum (at most maxWaitSeconds from the oldest) and gives each match a free server. */
  launchDedicatedLateGame(queue, valid) {
    const format = formatOf(valid[0].mode), settings = this.lateGame.settings, rules = settings.formats[format];
    const limit = this.lateGameCapacity(format, valid);
    const sized = { ...settings, formats: { ...settings.formats, [format]: { ...rules, maxPlayers: Math.min(rules.maxPlayers, limit) } } };
    const { matches, waiting } = planGroups(format, valid, sized, job => this.partyKey(job.account.accountId));
    // A countdown queue already waited for its players: whoever is there plays.
    const countdown = this.joinCountdown(valid[0]), now = Date.now();
    const patientUntil = countdown ? now : Math.min(...valid.map(job => job.queuedAt ?? now)) + this.lateGameQueueRules().maxWaitSeconds * 1000;
    const required = countdown ? 2 : this.lateGameMinimum(format, limit), left = [...waiting];
    for (const members of matches) {
      if (members.length < required && now < patientUntil) { left.push(...members); continue; }
      const host = this.takeDedicatedHost(format);
      if (!host) { left.push(...members); continue; }
      this.startGroup(members, host);
    }
    if (left.length) this.waitForLateGame(queue, left, now < patientUntil ? patientUntil : null);
  }
  waitForLateGame(queue, members, retryAt) {
    const pending = { key: queue.key, members: new Set(members), deadline: null, timer: null, lateGame: true,
      countdown: this.joinCountdown(members[0]), openedAt: null };
    this.queues.set(queue.key, pending);
    const now = Date.now(), patience = this.lateGameQueueRules().maxQueueMinutes * 60000;
    for (const job of members) {
      job.queue = pending; job.state = 'queued';
      // Waiting for opponents or for a busy server outlasts the launch timeout: the search ends only after maxQueueMinutes.
      clearTimeout(job.timer);
      job.timer = setTimeout(() => this.cancel(job, 'Aucune partie LateGame n’a pu commencer : relance la recherche.'),
        Math.max(0, (job.queuedAt ?? now) + patience - now));
      job.timer.unref?.();
    }
    if (retryAt !== null) { pending.timer = setTimeout(() => this.launchQueue(pending), Math.max(0, retryAt - Date.now())); pending.timer.unref?.(); }
    this.armOpponentWait(pending);
    // The estimate moves with the servers' matches: keep the queue's screen up to date.
    pending.statusTimer = setInterval(() => this.queueStatus(pending), 10000); pending.statusTimer.unref?.();
    this.queueStatus(pending);
  }
  /** A LateGame queue that cannot make a single match (a lone Duo party: one team, nobody to fight) ends after opponentWaitSeconds
   *  from its oldest player, with a message, instead of holding the players' lobby in matchmaking for maxQueueMinutes. */
  armOpponentWait(queue) {
    clearTimeout(queue.opponentTimer);
    const members = [...queue.members];
    if (!members.length || queue.countdown) return;
    const format = formatOf(members[0].mode), settings = this.lateGame.settings;
    if (!format || !settings || planGroups(format, members, settings, job => this.partyKey(job.account.accountId)).matches.length) return;
    const oldest = Math.min(...members.map(job => job.queuedAt ?? Date.now()));
    queue.opponentTimer = setTimeout(() => {
      if (this.queues.get(queue.key) !== queue) return;
      const left = [...queue.members];
      if (!left.length || planGroups(format, left, settings, job => this.partyKey(job.account.accountId)).matches.length) return;
      const label = format === 'duo' ? 'LateGame Duo' : 'LateGame Solo';
      for (const job of left) this.cancel(job, `Aucune équipe adverse ne cherche en ${label} pour le moment. Relance la recherche plus tard ou joue en LateGame Solo.`);
    }, Math.max(0, oldest + this.lateGameQueueRules().opponentWaitSeconds * 1000 - Date.now()));
    queue.opponentTimer.unref?.();
  }
  /** The player left the queue (Cancel or closed socket). In a LateGame queue its lobby party's other searches end too: Fortnite lets
   *  only the party leader cancel, so a member whose search the server kept would stay greyed out in matchmaking. */
  cancelSearch(job) {
    const key = isLateGame(job) && job.state === 'queued' && job.queue ? this.partyKey(job.account.accountId) : null;
    const mates = key ? [...job.queue.members].filter(other => other !== job && other.state === 'queued' && this.partyKey(other.account.accountId) === key) : [];
    this.cancel(job);
    for (const mate of mates) this.cancel(mate, 'Ton groupe a annulé la recherche.');
  }
  playerMembers(group) { return [...group.members].filter(member => !member.dedicated); }
  startGroup(members, dedicatedHost = null) {
    if (!members.length) return;
    if (members.some(isArena) && (members.length < 2 || members.some(job => !isArena(job) || !this.connectedGame(job) ||
        !this.arenaAgent(job.account.accountId, job.mode)) || new Set(members.map(job => job.account.accountId)).size !== members.length))
      throw new MatchError('L’arène nécessite au moins deux joueurs distincts connectés.', 409);
    if (dedicatedHost) {
      const host = dedicatedHost;
      host.mode = members[0].mode;
      try {
        host.selected = loadout(this.profiles.get(host.account).data.athena);
        host.config = buildMatchConfig(host.mode, host.selected, this.metadata, [host.account.accountId]);
      } catch (error) {
        this.finish(host, `Profil du serveur illisible : ${error.message}`);
        for (const job of members) this.enqueue(job);
        return;
      }
      clearTimeout(host.timer);
      host.timer = setTimeout(() => this.cancel(host, 'Le lancement de la partie a expiré.'), this.timeoutMs); host.timer.unref?.();
      const group = { host, members: new Set([host, ...members]), sessionId: host.sessionId, matchId: host.matchId,
        assigned: false, running: false, listening: false, nativeRunning: false, dedicated: true, createdAt: Date.now(),
        queueKey: this.queueKey(members[0]), lateJoins: this.agentDetails.get(this.arenaAgent(host.account.accountId, 'lategame_solo'))?.lateJoin === true, joinsClosed: false };
      for (const job of group.members) this.sessions.delete(job.sessionId);
      this.sessions.set(group.sessionId, group); this.dedicatedGroups.add(group);
      this.log(`Match ${host.mode}: role=server event=assigned players=${members.length}`);
      this.prepareGroup(group);
      return;
    }
    const host = this.electHost(members);
    if (!host.multiplayer && members.length === 1) {
      // Existing launchers may explicitly join a second Mac instead of hosting. Keep their original lifecycle/envelope.
      host.state = 'starting';
      try { this.attachBattleRoyalePlan(host, 1); } catch (failure) { this.finish(host, `Plan de partie : ${failure.message}`); return; }
      Object.assign(host.config, this.landingConfig([host]));
      host.config = this.withQuests(host);
      const start = { type: 'match.start', job: host.id, mode: host.mode };
      for (const send of this.agents.get(host.account.accountId) ?? []) if (this.authenticatedAgent(send)) send(this.nativeAgents.has(send)
        ? { ...start, nativeConfig: host.config }
        : { ...start, loadout: { ...host.selected, nativeConfig: host.config } });
      delete host.config; delete host.selected;
      return;
    }
    const group = { host, members: new Set(members), sessionId: host.sessionId, matchId: host.matchId,
      assigned: false, running: false, listening: false, nativeRunning: false };
    for (const job of members) this.sessions.delete(job.sessionId);
    this.sessions.set(group.sessionId, group);
    this.prepareGroup(group);
  }
  prepareGroup(group) {
    const { host } = group, members = [...group.members];
    const shared = members.length > 1;
    // Everything the match depends on is drawn before any command leaves: a plan that cannot be built starts nothing.
    if (isLateGame(host)) {
      try {
        group.lateGamePlan = this.lateGame.plan(host.mode, group.matchId, members.filter(job => !job.dedicated)
          .map(job => ({ accountId: job.account.accountId, partyKey: this.partyKey(job.account.accountId) })));
        if (group.lateGamePlan.format === 'duo') {
          for (const job of members) if (!job.dedicated)
            setDuoLevel(group.lateGamePlan, job.account.accountId, this.profiles.get(job.account).data.athena);
        }
      } catch (failure) { this.endGroup(group, `LateGame Arena : ${failure.message}`, true); return; }
    }
    // Solo, Duo and Squads: the storm, the bus, the bots and the seed of the host's chance come from here too (br-plan.js).
    if (isBattleRoyale(host.mode)) {
      try { group.battleRoyalePlan = buildBattleRoyalePlan({ mode: host.mode, matchId: group.matchId, humans: members.length }); }
      catch (failure) { this.endGroup(group, `Plan de partie : ${failure.message}`, true); return; }
    }
    const credentials = shared ? this.relay.create(group.matchId, host.id, members.map(job => job.id)) : null;
    // Set every reservation before dispatching commands: reports from replaced runners must already be stale.
    for (const job of members) {
      job.group = group; job.sessionId = group.sessionId; job.matchId = group.matchId; job.ownerId = host.account.accountId;
      job.state = 'starting'; job.isHost = job === host;
      // Every observer needs the whole roster to associate replicated pawns with this match, including the host.
      job.config = { ...job.config, reservedPlayers: members.map(member => member.account.accountId) };
      // The host simulates every pawn, so it dresses each participant with that participant's own locker.
      if (job.isHost) job.config = { ...job.config, ...this.landingConfig(members),
        players: members.filter(member => !member.dedicated).map(member => ({ accountId: member.account.accountId, cosmetics: member.config.cosmetics })) };
      // Only the host applies the Battle Royale plan; a guest learns the storm and the bus from the game like everyone.
      if (job.isHost && group.battleRoyalePlan) { job.battleRoyalePlan = group.battleRoyalePlan;
        job.config = { ...job.config, br: group.battleRoyalePlan, brPlanHash: planHash(group.battleRoyalePlan) }; }
      else delete job.battleRoyalePlan;
      if (group.lateGamePlan) job.config = { ...job.config, lategame: job.isHost ? group.lateGamePlan : guestView(group.lateGamePlan, job.account.accountId),
        planHash: planHash(group.lateGamePlan) };
      if (job.isHost) job.config = this.withQuests(job);
      if (group.lateJoins) {
        // Kept for a later roster (sendRoster): the host's configuration and everyone's locker.
        if (job.isHost) { group.hostConfig = job.config; group.lateGamePlans = new Map([[planHash(group.lateGamePlan), group.lateGamePlan]]); }
        else (group.lockers ??= new Map()).set(job.account.accountId, job.config.cosmetics);
      }
      job.recordId = shared ? crypto.createHash('sha256').update(`${job.matchId}:${job.account.accountId}`).digest('hex').slice(0, 32) : job.matchId;
    }
    for (const job of members) this.sendStart(job, group, credentials?.get(job.id));
  }
  /** match.start to the job's launcher, with its place in the match's relay (`credential`, absent for a lone host). */
  sendStart(job, group, credential) {
    const players = this.playerMembers(group).length;
    const start = { type: 'match.start', job: job.id, mode: job.mode };
    if (job.multiplayer) {
      // dedicatedHost: a SaturnFN match server plays this match, so its guests attach nothing to their own game (no macOS
      // password prompt): the server's own anti-cheat and table are enough (lategame-scoring.js trustedHost).
      start.multiplayer = { role: job.isHost ? 'host' : 'guest', maxPlayers: players, port: 7777,
        ...(job.dedicated ? { dedicated: true, ...(group.lateJoins ? { lateJoins: true } : {}) } : {}), ...(group.dedicated && !job.isHost ? { dedicatedHost: true } : {}) };
      if (credential) {
        const origin = new URL(this.publicUrl || job.base);
        start.multiplayer.relay = { url: `${origin.protocol === 'https:' ? 'wss:' : 'ws:'}//${origin.host}/v1/matchmaking/relay?ticket=${credential.token}`,
          peerId: credential.peerId, role: credential.role,
          // A Linux match server's guests may also send it their packets over plain UDP (its agent's offer, through this relay).
          ...(group.dedicated && !job.isHost ? { direct: true } : {}) };
      }
      job.agent = isArena(job) ? this.arenaAgent(job.account.accountId, job.mode) : this.multiplayerAgent(job.account.accountId, group.reassigned);
    }
    const recipients = job.agent ? [job.agent] : this.agents.get(job.account.accountId) ?? [];
    for (const send of recipients) if (this.authenticatedAgent(send)) send(this.nativeAgents.has(send)
      ? { ...start, nativeConfig: job.config }
      : { ...start, loadout: { ...job.selected, nativeConfig: job.config } });
    delete job.config; delete job.selected;
  }
  /** Before guests travel, a lost host can be replaced without losing any played world state. */
  replacePreparingHost(job, error, cancelled) {
    const group = job.group;
    if (this.closing || group.running || group.ending || group.replacing || (isArena(job) && group.listening) || group.dedicated) return false;
    group.replacing = true;
    // Revocation is intentional, so RelayHub suppresses the old transports' disconnect callbacks.
    this.relay.remove(group.matchId);
    this.endMember(job, error, cancelled);
    if (group.ending) return true;
    for (const member of [...group.members]) {
      if (!this.multiplayerAgent(member.account.accountId, true) || member.socket?.destroyed || member.socket?.writableEnded) {
        this.endMember(member, 'La reprise de préparation nécessite le launcher SaturnFN à jour et le jeu connecté.', true); continue;
      }
      try {
        member.selected = loadout(this.profiles.get(member.account).data.athena);
        member.config = buildMatchConfig(member.mode, member.selected, this.metadata, [member.account.accountId]);
      } catch (failure) { this.endMember(member, `Profil illisible : ${failure.message}`, true); }
    }
    if (!group.members.size) {
      group.replacing = false; this.endGroup(group, error, cancelled); return true;
    }
    group.host = this.electHost(group.members); group.assigned = false; group.listening = false; group.nativeRunning = false; group.reassigned = true;
    for (const member of group.members) {
      const oldId = member.id;
      this.tickets.delete(oldId);
      member.id = crypto.randomBytes(24).toString('hex'); this.tickets.set(member.id, member);
      member.encryptionKey = crypto.randomBytes(32).toString('base64');
      member.ready = false; member.handedOff = false; member.joined = false;
      delete member.registered; delete member.nativeSessionState; delete member.sessionHeartbeatAt;
      member.address = null; delete member.port;
      clearTimeout(member.timer);
      member.timer = setTimeout(() => this.cancel(member, 'Le lancement de la partie a expiré.'), this.timeoutMs);
      member.timer.unref?.();
      this.notifyAgent(member.account.accountId, { type: 'match.cancel', job: oldId });
    }
    group.replacing = false;
    this.prepareGroup(group);
    return true;
  }
  assign(group) {
    if (this.closing || group.assigned || group.replacing || group.ending || !group.members.size) return;
    // A preloaded server's game closed its ticket on purpose when it joined its session; its relay below is its live transport.
    if (isArena(group.host) && (this.playerMembers(group).length < 2 || ![...group.members].every(job =>
        this.active.get(job.account.accountId) === job && (job.preloaded || this.connectedGame(job)) && job.agent &&
        this.arenaAgent(job.account.accountId, job.mode) === job.agent))) {
      this.endGroup(group, 'Une connexion de joueur a changé pendant la préparation de l’arène.', true); return;
    }
    const shared = group.members.size > 1;
    if (![...group.members].every(job => job.ready && (!shared || this.relay.ready(job.id)))) return;
    group.assigned = true;
    // A preloaded server already played its session and loaded the map: its host applies the match and listens.
    if (group.dedicated && group.host.preloaded) {
      group.host.state = 'travelling';
      if (group.nativeListening) this.releaseArenaGuests(group);
      return;
    }
    // Native "ready" only installs the host's lobby travel hook. Its UDP NetDriver appears after that host travels.
    // Guests stay queued until native "running", so they cannot send game traffic to an unopened local UDP port.
    this.play(group.host);
  }
  releaseArenaGuests(group) {
    if (group.listening) return true;
    if (this.playerMembers(group).length < 2 || ![...group.members].every(member => this.arenaMemberConnected(member))) {
      this.endGroup(group, 'Il faut au moins deux joueurs connectés pour lancer l’arène.', true); return false;
    }
    group.listening = true;
    for (const member of group.members) if (!member.isHost) this.play(member);
    this.lifecycle(group.host, 'listening');
    // Whoever searched while this match was being prepared.
    for (const job of [...(this.queues.get(group.queueKey)?.members ?? [])])
      if (job.state === 'queued' && this.takesLatePlayers(group)) this.admitLatePlayer(job, group);
    return true;
  }
  // ---- players who join a LateGame match during its warmup (its server's agent says X-SaturnFN-Late-Join)
  /** From the moment its server listens until that server asks to leave ('boarding'). */
  takesLatePlayers(group) {
    return Boolean(group.lateJoins && group.listening && !group.joinsClosed && !group.nativeRunning && !group.running && !group.ending && !this.closing);
  }
  joinOpenMatch(job, key) {
    if (!isLateGame(job) || job.dedicated) return false;
    for (const group of this.dedicatedGroups)
      if (group.queueKey === key && this.takesLatePlayers(group) && this.admitLatePlayer(job, group)) return true;
    return false;
  }
  /** Seats `job` in a match that has not left yet: its own plan seat and relay place, then the server's new roster. False: no room. */
  admitLatePlayer(job, group) {
    const { accountId } = job.account, agent = this.arenaAgent(accountId, job.mode), players = this.playerMembers(group);
    if (!agent || !this.connectedGame(job) || players.length >= this.lateGameCapacity(formatOf(job.mode), [...players, job])) return false;
    let config, plan, credential;
    try {
      const athena = this.profiles.get(job.account).data.athena;
      config = buildMatchConfig(job.mode, loadout(athena), this.metadata, [accountId]);
      const key = this.partyKey(accountId);
      plan = this.lateGame.join(group.lateGamePlan, { accountId, partySize: this.partySize(accountId),
        mates: key ? players.map(member => member.account.accountId).filter(id => this.partyKey(id) === key) : [] });
      setDuoLevel(plan, accountId, athena);
      credential = this.relay.add(group.matchId, job.id);
      // This launcher cannot take that relay number (99 at most before it says otherwise).
      if (credential.peerId > this.agentDetails.get(agent).relayPeers) { this.relay.removePeer(job.id); return false; }
    } catch (failure) { this.log(`Match ${job.mode}: event=late-join-refused error=${diagnosticError(failure.message)}`); return false; }
    if (job.queue) this.removeQueue(job);
    else this.sendQueuedStatus(job);
    this.sessions.delete(job.sessionId);
    group.members.add(job); group.lateGamePlan = plan; group.lockers.set(accountId, config.cosmetics);
    Object.assign(job, { group, sessionId: group.sessionId, matchId: group.matchId, ownerId: group.host.account.accountId, state: 'starting', isHost: false,
      lateJoin: true, agent, recordId: crypto.createHash('sha256').update(`${group.matchId}:${accountId}`).digest('hex').slice(0, 32),
      config: { ...config, reservedPlayers: [...group.members].map(member => member.account.accountId), lategame: guestView(plan, accountId), planHash: planHash(plan) } });
    clearTimeout(job.timer);
    job.timer = setTimeout(() => { if (!job.joined) this.cancel(job, 'Ton jeu n’a pas rejoint la partie à temps : relance la recherche.'); }, LATE_JOIN_TIMEOUT_MS);
    job.timer.unref?.();
    // The server first: its bus waits for this player from now on, and its session accepts them.
    this.sendRoster(group);
    this.sendStart(job, group, credential);
    this.lifecycle(job, 'late-join');
    return true;
  }
  /** The match's current players to its server, which applies them until the bus leaves. `closed`: nobody else will join. */
  sendRoster(group) {
    const { host, lateGamePlan: plan } = group, hash = planHash(plan);
    group.lateGamePlans.set(hash, plan);
    if (!host.agent || !this.authenticatedAgent(host.agent)) return;
    host.agent({ type: 'match.roster', job: host.id, mode: host.mode, closed: group.joinsClosed, nativeConfig: { ...group.hostConfig, ...this.landingConfig(this.playerMembers(group)),
      reservedPlayers: [...group.members].map(member => member.account.accountId), lategame: plan, planHash: hash,
      players: this.playerMembers(group).map(member => ({ accountId: member.account.accountId, cosmetics: group.lockers.get(member.account.accountId) })) } });
  }
  /** The server's bus left with the plan `hash`: that one is the match. Late players who never reached it search again. */
  closeRoster(group, hash) {
    group.joinsClosed = true;
    group.lateGamePlan = group.lateGamePlans.get(hash) ?? group.lateGamePlan;
    const seated = new Set(group.lateGamePlan.players.map(player => player.accountId));
    for (const member of this.playerMembers(group))
      if (!seated.has(member.account.accountId) || (member.lateJoin && (!member.joined || !this.arenaMemberConnected(member))))
        this.endMember(member, 'La partie est partie sans toi : relance la recherche.', true);
  }
  play(job) {
    if (job.handedOff) return;
    job.state = 'assigned'; job.handedOff = true;
    this.send(job, 'StatusUpdate', { state: 'SessionAssignment', matchId: job.matchId });
    this.send(job, 'Play', { matchId: job.matchId, sessionId: job.sessionId, joinDelaySec: 1 });
    // Fortnite starts its delayed session lookup when matchmaking closes successfully.
    // Waiting for native running here would require travel before the client can join.
    this.closeSocket(job, true);
  }
  /** A lone host's Battle Royale plan (prepareGroup draws a group's), kept with its job for the reward caps. */
  attachBattleRoyalePlan(job, humans) {
    if (!isBattleRoyale(job.mode)) return;
    job.battleRoyalePlan = buildBattleRoyalePlan({ mode: job.mode, matchId: job.matchId, humans });
    job.config = { ...job.config, br: job.battleRoyalePlan, brPlanHash: planHash(job.battleRoyalePlan) };
  }
  replayEvent(id, event) {
    for (const send of this.agents.get(id) ?? []) {
      if (this.agentDetails.get(send)?.video && this.authenticatedAgent(send)) send(event);
    }
  }
  recordStarted(job) {
    if (job.reachedRunning) return;
    job.state = 'running'; job.reachedRunning = true; clearTimeout(job.timer); this.closeSocket(job);
    this.forgetReplay(job.account.accountId);
    if (job.group && !job.dedicated) {
      job.group.replay ??= new MatchReplay(job.group);
      job.group.replay.join(job.account.accountId, job.id);
      this.replayEvent(job.account.accountId, { type: 'match.record', job: job.id });
    }
    job.runningAt = this.clock(); job.humans = job.group?.members.size ?? 1;
    try {
      const profile = this.profiles.get(job.account);
      job.xpAtStart = profile.data?.progression?.totalXp;
      const xpGained = profile.recordMatchPlayed();
      this.store.startMatch(job.account.accountId, { matchId: job.recordId || job.matchId, mode: job.mode, xpGained });
    } catch (failure) { this.log(`Profil non mis à jour après le lancement : ${failure.message}`); }
  }
  /** Season XP and V-Bucks for a settled LateGame table: each player's checked eliminations and the winners' victory. */
  awardLateGameXp(group, matchId, results = []) {
    // Use the starting roster even after players leave. Only accounts still active at settlement qualify.
    const accounts = new Map(this.store.accountsByIds(group.arenaRoster).map(account => [account.accountId, account]));
    for (const result of results) {
      const account = accounts.get(result.accountId);
      if (!account || this.store.activeBan(result.accountId)) continue;
      try {
        const profile = this.profiles.get(account);
        profile.recordLateGameResult(matchId, { kills: result.kills, placement: result.placement });
        if (result.placement === 1) profile.recordWinFeats?.(matchId, group.host.mode, result.kills);
        if (result.vbucks && profile.recordLateGameVbucks) this.payLateGameVbucks(profile, result.accountId, matchId, result.vbucks);
      } catch (failure) {
        this.profiles.forget?.(result.accountId);
        this.log(`Récompenses LateGame non enregistrées : ${failure.message}`);
      }
    }
  }
  /** Record LateGame V-Bucks from the settled results in the reward ledger. */
  payLateGameVbucks(profile, accountId, matchId, reported) {
    this.store.transaction(() => {
      const state = this.store.matchRewardState(accountId, matchId);
      const paid = payable(reported, state.paid);
      const vbucks = profile.recordLateGameVbucks(matchId, { kills: paid.kills, victory: paid.victory });
      this.store.recordMatchReward(accountId, matchId, { reported, paid, vbucks, flags: [] });
    });
  }
  /** Season XP for the time this player spent in its running match, once it leaves it (every mode, host or guest). */
  awardMatchTime(job) {
    if (!job.reachedRunning || job.timeAwarded || !Number.isFinite(job.runningAt)) return;
    job.timeAwarded = true;
    const { accountId } = job.account;
    try {
      if (this.store.activeBan(accountId)) return;
      const profile = this.profiles.get(job.account), recordId = job.recordId || job.matchId;
      profile.recordMatchTime(recordId, this.clock() - job.runningAt);
      const total = profile.data?.progression?.totalXp;
      if (Number.isSafeInteger(total) && Number.isSafeInteger(job.xpAtStart)) this.store.setMatchXp?.(recordId, accountId, total - job.xpAtStart);
    } catch (failure) {
      this.profiles.forget?.(accountId);
      this.log(`XP de temps de jeu non enregistrée : ${failure.message}`);
    }
  }
  arenaStarted(group) {
    // A preloaded server's game joined its session while parked, before this match existed: it never joins again.
    const inWorld = job => job.joined || (job.dedicated && job.preloaded && job === group.host);
    if (!isArena(group.host) || !group.running || group.arenaStarted || this.playerMembers(group).length < 2 ||
        ![...group.members].every(job => inWorld(job) && this.arenaMemberConnected(job))) return;
    try {
      group.arenaRoster = Object.freeze(this.playerMembers(group).map(job => job.account.accountId));
      if (isLateGame(group.host)) this.lateGameStarted(group);
      else this.onArenaStarted(group.host);
      group.arenaStarted = true;
    } catch (failure) { this.log(`Arène non enregistrée : ${failure.message}`); }
  }
  /** True while a filming reservation still has matches to play. */
  reservedLateGame() { return Boolean(this.reservation && this.reservation.played < this.reservation.matches); }
  lateGameStarted(group) {
    const plan = group.lateGamePlan;
    group.lateGameStartedAt = this.clock();
    if (this.reservedLateGame()) {
      const reservation = this.reservation;
      reservation.played += 1;
      try { fs.writeFileSync(reservation.stateFile, JSON.stringify({ key: reservation.key, played: reservation.played })); }
      catch (failure) { this.log(`Réservation LateGame non enregistrée : ${failure.message}`); }
      this.log(`Match lategame: event=reserved-match played=${reservation.played}/${reservation.matches}`);
    }
    const networks = new Map([...group.members].map(job => [job.account.accountId, networkFingerprint(this.network.get(job.account.accountId)?.address, this.networkSalt)]));
    this.store.startLateGameMatch({ matchId: group.matchId, format: plan.format, hostId: group.host.account.accountId, planHash: planHash(plan), seed: plan.seed,
      roster: plan.players.map(player => ({ accountId: player.accountId, team: player.team, network: networks.get(player.accountId) })) });
  }
  /** Decides a finished match once, from every report and departure received (lategame-scoring.js). A host that left mid-match
   *  still has what was played settled from its last table; without any table, or on a service restart, nothing is paid or charged. */
  settleLateGame(group) {
    const plan = group.lateGamePlan;
    if (!plan || !group.arenaStarted || group.lateGameSettled) return;
    group.lateGameSettled = true;
    try {
      const match = this.store.lateGameMatch(group.matchId);
      if (!match) return;
      const { matchId } = group, reports = this.store.lateGameReports(matchId), hostReport = reports.get(match.hostId), now = this.clock();
      // A match that had ended (final table) is settled even during a shutdown; one still being played is not cut short by it.
      if (!hostReport || (this.closing && !hostReport.final)) {
        const reason = hostReport ? 'service_restart' : 'cancelled';
        this.store.closeLateGameMatch(matchId, { status: 'aborted', reason });
        this.log(`Match ${group.host.mode}: event=lategame-aborted reason=${reason}`);
        return;
      }
      if (this.store.activeBan(match.hostId)) {
        this.store.closeLateGameMatch(matchId, { status: 'void', reason: 'host_banned' });
        this.log(`Match ${group.host.mode}: event=lategame-void reason=host_banned`);
        return;
      }
      const since = time => time - match.startedAt;
      const departures = new Map([...this.store.lateGameDepartures(matchId)].map(([accountId, { leftAt, cause }]) => [accountId, { at: since(leftAt), cause }]));
      const log = this.store.lateGameReportLog(matchId).map(entry => ({ reporterId: entry.reporterId, report: entry.report, at: since(entry.receivedAt) }));
      const outcome = reconcile({ format: match.format, roster: match.roster, hostId: match.hostId, reports, planHash: match.planHash,
        elapsedMs: now - match.startedAt, settings: this.lateGame.settings,
        departures, hostLeftAt: hostReport.final ? null : since(now), log,
        hostBlocked: !group.dedicated && this.store.hostingBlocked([match.hostId]).has(match.hostId), trustedHost: group.dedicated === true });
      this.store.closeLateGameMatch(matchId, outcome);
      for (const player of match.roster) this.profiles.forget(player.accountId);
      if (outcome.status === 'settled') this.awardLateGameXp(group, matchId, outcome.results);
      this.log(`Match ${group.host.mode}: event=lategame-${outcome.status}${outcome.reason ? ` reason=${outcome.reason}` : ''}` +
        (outcome.flags?.length ? ` flags=${outcome.flags.join(',')}` : ''));
      const names = new Map([...group.members].map(job => [job.account.accountId, job.account.displayName]));
      names.set(match.hostId, group.host.account.displayName);
      const nameOf = accountId => names.get(accountId) ?? accountId?.slice(0, 8) ?? null;
      const about = { matchId, format: match.format, hostId: match.hostId, hostName: nameOf(match.hostId),
        players: match.roster.map(player => ({ accountId: player.accountId, name: nameOf(player.accountId), team: player.team })) };
      if (outcome.status === 'disputed') {
        this.onLateGameDisputed({ event: 'disputed', ...about, reason: outcome.reason, reporter: outcome.reporter ?? null, reporterName: nameOf(outcome.reporter) });
        // A Linux match server is the service's own: a dispute goes to moderation, never takes its hosting away.
        if (!group.dedicated) this.sanctionLateGameHost(match, about, now);
      } else if (outcome.status === 'settled' && outcome.flags.some(flag => LATEGAME_REVIEW_FLAGS.has(flag)))
        this.onLateGameModeration({ event: 'flagged', ...about, flags: outcome.flags,
          results: outcome.results.map(result => ({ name: nameOf(result.accountId), placement: result.placement, kills: result.kills, earned: result.earned })) });
    } catch (failure) { this.log(`Résultat LateGame non enregistré : ${failure.message}`); }
  }
  /** Repeated disputes from several guests, or impossible tables, take hosting away (lategame-scoring.js hostSanction). */
  sanctionLateGameHost(match, about, now) {
    const { days } = scoringOf(this.lateGame.settings).hostSanction;
    const why = hostSanction(this.store.lateGameDisputesAgainst(match.hostId, now - days * 86400000), this.lateGame.settings);
    if (!why || this.store.hostingBlocked([match.hostId]).has(match.hostId)) return;
    this.store.setHostingById(match.hostId, false);
    this.log(`Match lategame: event=host-blocked why=${why}`);
    this.onLateGameModeration({ event: 'host_blocked', ...about, why });
  }
  maybeStartArena(group) {
    if (!isArena(group.host) || group.running || group.ending || !group.listening || !group.nativeRunning) return false;
    if (this.playerMembers(group).length < 2 || ![...group.members].every(member => this.arenaMemberConnected(member))) {
      this.endGroup(group, 'Un joueur ou son relais s’est déconnecté avant le départ de l’arène.', true); return false;
    }
    if (this.playerMembers(group).filter(member => member.joined).length < 2) return false;
    group.running = true;
    this.recordStarted(group.host);
    for (const member of group.members) if (!member.isHost) {
      this.play(member);
      if (member.joined) this.recordStarted(member);
    }
    this.arenaStarted(group);
    return true;
  }
  /** A step of the host the launcher started (or of the test guest it sent elsewhere); false for a job that is not the current one. */
  hostEvent(account, event = {}) {
    const { job: id, state, error, address, port, kills, victory, xp = 0, objectives, planHash: runningPlan } = event;
    if (typeof id !== 'string' || !HOST_STATES.has(state)) throw new MatchError('Étape de partie inconnue.');
    // xp: the in-match XP of the HUD's accolades, absent from older engines (bound: Tools/Lobby/profiles.js MAX_MATCH_XP).
    let lateGameReport;
    if (state === 'lategame') {
      try { lateGameReport = parseLateGameReport(event); } catch (failure) { throw new MatchError(failure.message); }
    }
    if (state === 'rewards' && (!Number.isInteger(kills) || kills < 0 || kills > 1000 || typeof victory !== 'boolean' ||
        !Number.isInteger(xp) || xp < 0 || xp > 100000))
      throw new MatchError('Récompenses de partie invalides.');
    let report;
    if (state === 'anticheat') {
      try { report = parseReport(event); } catch (failure) { throw new MatchError(failure.message); }
    }
    if (state === 'quests' && (!objectives || typeof objectives !== 'object' || Array.isArray(objectives) ||
        Object.keys(objectives).length > MAX_QUEST_OBJECTIVES || Object.entries(objectives).some(([name, count]) =>
          !QUEST_OBJECTIVE.test(name) || !Number.isInteger(count) || count < 0 || count > 1000000)))
      throw new MatchError('Progression de défis invalide.');
    const job = this.active.get(account.accountId);
    if (!job || job.id !== id) return false;
    if (state === 'replay') {
      const group = job.group;
      if (!job.isHost || group?.host !== job || !group.running || group.ending || job.state !== 'running' || !group.replay) return false;
      return group.replay.append(event, this.clock() - job.runningAt);
    }
    if (state === 'anticheat') {
      // Each joined participant observes its own world. A reservation, a previous job or another match cannot vote.
      if (job.group ? !this.anticheatParticipant(job, job.group) : job.state !== 'running' || job.address) return false;
      const accused = job.group ? [...job.group.members].find(member => member.account.accountId === report.account)
        : report.account === account.accountId ? job : undefined;
      if (!accused || (job.group && !this.anticheatParticipant(accused, job.group)) || this.store.activeBan(account.accountId)) return false;
      if (this.anticheatExempt.has(report.account)) {
        // Acknowledged so the host stops resending it, but neither stored, sent to Discord nor counted towards a ban.
        this.log(`Match ${job.mode}: role=${job.isHost || !job.group ? 'host' : 'guest'} event=anticheat check=${report.check} verdict=${report.verdict} action=ignore why=exempt`);
        return true;
      }
      this.reportCheat(job, accused, report);
      return true;
    }
    if (state === 'lategame') {
      // Identity comes from the signed-in launcher; the report's rows are only what that Mac saw.
      if (!isLateGame(job) || !job.group?.arenaStarted || !job.group.members.has(job)) return false;
      const recorded = this.store.recordLateGameReport(job.matchId, account.accountId, lateGameReport);
      // The match is over once the host has sent its final table (relayDisconnected).
      if (recorded && lateGameReport.final && job.isHost && job.group.host === job) job.group.lateGameFinal = true;
      return recorded;
    }
    if (state === 'rewards') {
      if (isArena(job)) return false;
      if (job.state !== 'running' || job.address || (job.group && !job.isHost)) return false;
      this.payRewards(job, { kills, victory, xp });
      return true;
    }
    if (state === 'quests') {
      if (Object.keys(objectives).some(key => key.startsWith('legacy_'))) return this.recordLegacy(job, objectives);
      const landing = Object.keys(objectives).find(key => key.startsWith('feat_land_'));
      if (landing) {
        if (!/^feat_land_[a-f0-9]{32}$/.test(landing) || objectives[landing] !== 1 || Object.keys(objectives).length !== 1) return false;
        return this.recordLanding(job, landing.slice('feat_land_'.length));
      }
      if (isArena(job) || job.state !== 'running' || job.address || (job.group && !job.isHost)) return false;
      this.recordQuests(job, objectives);
      return true;
    }
    if (job.dedicated && !job.group && state === 'ready' && job.state === 'preloading') {
      // Its host hooks the lobby travel: the game joins its own session now and the host turns that travel into the map's load.
      this.play(job); this.lifecycle(job, state);
      return true;
    }
    if (state === 'preloaded') {
      if (!job.dedicated || job.group || !['assigned', 'travelling'].includes(job.state)) return false;
      clearTimeout(job.timer); job.preloaded = true; job.state = 'parked';
      this.dedicatedPool.add(job);
      this.log(`Match lategame: role=server event=parked preloaded=1 servers=${this.dedicatedPool.size}`);
      this.lifecycle(job, state);
      this.retryLateGameQueues();
      return true;
    }
    if (state === 'ready' && job.state === 'starting') {
      if (job.group) {
        if (!job.isHost) {
          if (address !== '127.0.0.1' || !Number.isInteger(port) || port < 1024 || port > 65535 || port === 7777)
            throw new MatchError('Destination du relais local invalide.');
          job.address = address; job.port = port;
        }
        job.ready = true;
        if (!job.lateJoin) this.assign(job.group);
        // The server already listens: this player travels as soon as their relay is up.
        else if (this.arenaMemberConnected(job) && this.connectedGame(job)) this.play(job);
        else { this.cancel(job, 'La connexion à la partie a été coupée : relance la recherche.'); return true; }
      } else {
        // Compatibility with the explicitly configured two-Mac test and older launcher protocol.
        if (typeof address === 'string' && /^[A-Za-z0-9.-]{1,253}$/.test(address)) { job.address = address; clearTimeout(job.timer); }
        this.play(job);
      }
    } else if (state === 'travelling' && job.state === 'assigned') job.state = 'travelling';
    else if (state === 'listening') {
      const group = job.group;
      if (!isArena(job) || !job.isHost || !group || group.ending || group.running) return false;
      // A preloaded host can start listening while launchers are still preparing their relays.
      if (group.dedicated && job.preloaded && !group.assigned && job.state === 'starting') {
        group.nativeListening = true;
        return true;
      }
      if (job.state !== 'travelling' || !group.assigned) return false;
      return this.releaseArenaGuests(group);
    }
    else if (state === 'boarding') {
      // The server's warmup is over: nobody joins any more. It waits for this answer, then for whoever is still loading.
      const group = job.group;
      if (!job.isHost || !group?.lateJoins || !group.listening || group.running || group.nativeRunning || group.ending) return false;
      group.joinsClosed = true;
      this.sendRoster(group);
    }
    else if (state === 'running' && job.state === 'travelling') {
      if (job.group) {
        if (!job.isHost) return false;
        if (isArena(job)) {
          if (!job.group.listening) return false;
          if (job.group.lateJoins && !job.group.nativeRunning) { job.group.nativeRunning = true; this.closeRoster(job.group, runningPlan); if (job.group.ending) return false; }
          if (this.playerMembers(job.group).length < 2 || ![...job.group.members].every(member => this.arenaMemberConnected(member))) {
            this.endGroup(job.group, 'Un joueur ou son relais s’est déconnecté avant le départ de l’arène.', true); return false;
          }
          // The native process emits this once. HTTP joins can cross it in transit,
          // so retain the event and complete the transition when the second join arrives.
          job.group.nativeRunning = true;
          this.maybeStartArena(job.group);
          this.lifecycle(job, state);
          return true;
        }
        job.group.running = true;
        this.recordStarted(job);
        for (const member of job.group.members) if (!member.isHost) {
          this.play(member);
          if (member.joined) this.recordStarted(member);
        }
        this.arenaStarted(job.group);
      } else this.recordStarted(job);
    } else if (state === 'failed') {
      this.lifecycle(job, state, error);
      this.cancel(job, typeof error === 'string' && error ? error.slice(0, 300) : 'Le chargement de la partie a échoué sur ton Mac.');
      return true;
    } else if (state === 'ended') {
      this.lifecycle(job, state, error);
      this.finish(job, typeof error === 'string' && error ? error.slice(0, 300) : null);
      return true;
    } else return true; // Duplicate or out-of-order reports are acknowledged without a successful transition log.
    this.lifecycle(job, state);
    return true;
  }
  forgetReplay(id) {
    clearTimeout(this.recentReplays.get(id)?.timer);
    this.recentReplays.delete(id);
  }
  reportPlayer(account, accusedId, body) {
    const id = account.accountId, active = this.active.get(id);
    const replay = active ? active.group?.replay : this.recentReplays.get(id)?.replay;
    if (!replay?.players.has(id) || !replay.players.has(accusedId) || id === accusedId || this.store.activeBan(id))
      throw new MatchError('Ce joueur ne fait pas partie de ta partie.', 403);
    // Only these two fields of PlayerToxicityReportRequest are relevant. Never forward Token, platform or client IDs.
    const reason = body?.reason ?? body?.Reason, details = body?.details ?? body?.Details;
    if (typeof reason !== 'string' || !sanitizeText(reason) || (details != null && typeof details !== 'string'))
      throw new MatchError('Motif de signalement invalide.');
    const reportId = this.store.recordPlayerReport({ matchId: replay.matchId, mode: replay.mode, dedicated: replay.dedicated,
      reporterId: id, accusedId, reason: sanitizeText(reason, 120), details: sanitizeText(details, 500), days: this.banDays },
      () => replay.snapshot(accusedId));
    const track = replay.players.get(accusedId);
    if (!track.requests.has(reportId)) {
      track.requests.add(reportId);
      this.replayEvent(accusedId, { type: 'match.video', job: track.job, reportId });
    }
  }
  anticheatParticipant(job, group) {
    return Boolean(group.running && !group.ending && !group.replacing && job.group === group && group.members.has(job) &&
      this.active.get(job.account.accountId) === job && job.state === 'running' && job.reachedRunning && job.handedOff &&
      (job.isHost ? group.host === job : job.joined) && this.agentOnline(job.account.accountId) && this.relay.ready(job.id));
  }
  /** Independent observations are matched by player and check within a short server-timed window. */
  reportCheat(job, accused, report) {
    const reporterId = job.account.accountId, accusedId = accused.account.accountId, selfReport = reporterId === accusedId;
    let decision = null, ban = null;
    this.store.transaction(() => {
      const since = this.clock() - CONFIRMATION_WINDOW_MS;
      if (this.store.hasCheatReport(job.matchId, reporterId, accusedId, report.check, report.verdict, since)) return;
      const candidates = new Set(this.store.cheatReporters(job.matchId, accusedId, report.check, since));
      if (report.verdict === 'cheat' && !selfReport) candidates.add(reporterId);
      const blocked = this.store.hostingBlocked([...candidates, reporterId]);
      const reporterIds = [...candidates].filter(id => {
        const member = this.active.get(id);
        return id !== accusedId && job.group && member && this.anticheatParticipant(member, job.group) && !blocked.has(id) &&
          !this.store.activeBan(id) && this.store.reporterBansToday(id) < this.hostBansPerDay;
      });
      decision = decide(report, { selfReport, reporterBlocked: blocked.has(reporterId), confirmations: reporterIds.length,
        reporterBansToday: this.store.reporterBansToday(reporterId), alreadyBanned: Boolean(this.store.activeBan(accusedId)),
        autoBanAim: this.autoBanAim, hostBansPerDay: this.hostBansPerDay });
      const details = { detail: report.detail, evidence: report.evidence, why: decision.why, reporterIds };
      if (decision.action === 'ban') ban = this.store.ban(accusedId, { days: this.banDays, reason: report.check, source: 'anticheat',
        matchId: job.matchId, reporterId, details });
      this.store.recordCheatReport({ matchId: job.matchId, reporterId, accusedId, check: report.check, verdict: report.verdict,
        action: decision.action, details });
      if (decision.action !== 'ignore') this.store.queueModeration('anticheat', { accountId: accusedId, displayName: accused.account.displayName,
        check: report.check, verdict: report.verdict, detail: report.detail, evidence: report.evidence, matchId: job.matchId, mode: job.mode,
        hostName: job.account.displayName, self: selfReport, confirmations: reporterIds.length, banned: Boolean(ban),
        ...(ban ? { expiresAt: ban.expiresAt, days: this.banDays } : { why: decision.why }) });
    });
    if (!decision) return;
    this.log(`Match ${job.mode}: role=${job.isHost || !job.group ? 'host' : 'guest'} event=anticheat check=${report.check} verdict=${report.verdict} action=${decision.action} why=${decision.why}`);
    if (ban) this.enforceBans();
  }
  /** Banned accounts leave the queue and their matches: a guest loses its relay, a host's match ends (or, before running, gets a new host). */
  enforceBans() {
    const jobs = [...this.active.values()];
    const banned = this.store.bannedAmong(jobs.map(job => job.account.accountId));
    for (const job of jobs) {
      if (!banned.has(job.account.accountId) || this.active.get(job.account.accountId) !== job || job.state === 'cancelling') continue;
      const ban = this.store.activeBan(job.account.accountId);
      this.log(`Match ${job.mode}: role=${job.group && !job.isHost ? 'guest' : 'host'} event=banned-player-removed`);
      this.cancel(job, job.group && job.isHost && job.group.members.size > 1 ? 'Le joueur qui hébergeait la partie a été banni pour triche.'
        : `${bannedUntil(ban)} ${banMessage(ban)}`);
    }
  }
  /** The host's own cumulative counters, paid as fair-play.js allows. The profile and the report ledger are written together. */
  payRewards(job, reported) {
    const { accountId } = job.account, profile = this.profiles.get(job.account);
    let flags;
    try {
      this.store.transaction(() => {
        const allowed = this.store.activeBan(accountId) ? { kills: 0, victory: false, xp: 0, flags: ['banned'] }
          : this.store.hostingBlocked([accountId]).has(accountId) ? { kills: 0, victory: false, xp: 0, flags: ['host_blocked'] }
          : plausibleRewards(reported, { elapsedMs: this.clock() - job.runningAt, humans: job.humans, bots: job.battleRoyalePlan?.bots });
        const state = this.store.matchRewardState(accountId, job.matchId);
        const paid = payable(allowed, state.paid);
        flags = allowed.flags;
        const vbucks = profile.recordMatchRewards(job.matchId, { kills: paid.kills, victory: paid.victory, xp: allowed.xp,
          xpKills: paid.kills, xpVictory: paid.victory });
        if (paid.victory) profile.recordWinFeats?.(job.matchId, job.mode, paid.kills);
        this.store.recordMatchReward(accountId, job.matchId, { reported, paid, vbucks, flags });
      });
    } catch (error) {
      this.profiles.forget(accountId); // The cached profile may hold a credit the rolled-back transaction did not keep.
      throw error;
    }
    if (flags.length) this.log(`Match ${job.mode}: role=host event=rewards-reduced reasons=${flags.join(',')}`);
  }
  // The match host observes drops, but the feat belongs to the player who landed.
  landingConfig(members) {
    const landingFeats = [];
    for (const member of members) {
      member.landingPending = false;
      if (member.dedicated || !['solo', 'duo', 'lategame_solo', 'lategame_duo'].includes(member.mode)) continue;
      try {
        if (this.profiles.get(member.account).needsLandingFeat?.()) {
          member.landingPending = true;
          landingFeats.push(member.account.accountId);
        }
      } catch { this.log('Landing feat unavailable for this match'); }
    }
    return { landingFeats };
  }
  recordLegacy(host, objectives) {
    const group = host.group, counts = {};
    if (!['solo', 'duo', 'lategame_solo', 'lategame_duo'].includes(host.mode) ||
        host.state !== 'running' || host.address || (group && (group.host !== host || !host.isHost ||
        !group.running || group.ending || group.replacing))) return false;
    let id;
    for (const [key, count] of Object.entries(objectives)) {
      const match = /^legacy_([a-f0-9]{32})_([a-z0-9_]+)$/.exec(key);
      if (!match || (id && id !== match[1]) || count < 1 || /^(land_firsttime|athenarank_)/.test(match[2])) return false;
      id = match[1];
      counts['quest_s13_feat_' + match[2]] = count;
    }
    const target = group ? [...group.members].find(member => member.account.accountId === id) : host;
    if (!target || target.dedicated || target.account.accountId !== id || this.active.get(id) !== target ||
        target.state !== 'running' || target.matchId !== host.matchId || (target !== host && !target.joined) ||
        this.store.activeBan(id) || this.store.activeBan(host.account.accountId)) return false;
    const profile = this.profiles.get(target.account);
    try {
      if (counts.quest_s13_feat_win) {
        const kills = counts.quest_s13_feat_win - 1;
        if (isLateGame(host) || target === host || Object.keys(counts).length !== 1) return false;
        const allowed = plausibleRewards({ kills, victory: true }, { elapsedMs: this.clock() - host.runningAt,
          humans: host.humans, bots: host.battleRoyalePlan?.bots });
        if (!allowed.victory) return false;
        profile.recordWinFeats(host.matchId, host.mode, allowed.kills);
      } else profile.recordNativeFeats(host.matchId, counts);
    } catch (error) { this.profiles.forget(id); throw error; }
    return true;
  }
  recordLanding(host, id) {
    const group = host.group;
    if (host.state !== 'running' || host.address || (group && (group.host !== host || !host.isHost ||
        !group.running || group.ending || group.replacing))) return false;
    const target = group ? [...group.members].find(member => member.account.accountId === id) : host;
    if (!target?.landingPending || target.dedicated || target.account.accountId !== id || this.active.get(id) !== target ||
        target.state !== 'running' || target.matchId !== host.matchId || (target !== host && !target.joined) ||
        this.store.activeBan(id) || this.store.activeBan(host.account.accountId)) return false;
    const profile = this.profiles.get(target.account);
    if (!profile.needsLandingFeat()) return false;
    try { profile.recordQuestProgress(host.matchId, { quest_s13_feat_land_firsttime_obj0: 1 }); }
    catch (error) { this.profiles.forget(id); throw error; }
    target.landingPending = false;
    return true;
  }
  /** The host's own quest progress for this match, within what such a match can produce (fair-play.js). */
  recordQuests(job, objectives) {
    const { accountId } = job.account;
    if (this.store.activeBan(accountId) || this.store.hostingBlocked([accountId]).has(accountId)) return;
    const profile = this.profiles.get(job.account);
    const allowed = plausibleQuestCounts(objectives, profile.constructor.questObjectives(),
      { elapsedMs: this.clock() - job.runningAt, humans: job.humans, bots: job.battleRoyalePlan?.bots });
    let completed;
    try { completed = profile.recordQuestProgress(job.matchId, allowed.counts); }
    catch (error) { this.profiles.forget(accountId); throw error; }
    if (allowed.flags.length) this.log(`Match ${job.mode}: role=host event=quests-reduced reasons=${allowed.flags.join(',')}`);
    if (completed.length) this.log(`Match ${job.mode}: role=host event=quests-completed count=${completed.length}`);
  }
  /** A host's configuration with its player's active quests (none in the Arena modes), for the host to count and show them. */
  withQuests(job) {
    if (isArena(job) || !job.config) return job.config;
    let quests;
    try { quests = this.profiles.get(job.account).trackedQuests?.(); } catch { return job.config; }
    return quests?.length ? { ...job.config, quests } : job.config;
  }
  session(account, sessionId) {
    const session = this.sessions.get(sessionId);
    const job = session?.members ? [...session.members].find(member => member.account.accountId === account.accountId) : session;
    if (!job || job.account.accountId !== account.accountId || !job.handedOff || job.state === 'cancelling') throw new MatchError('Partie introuvable.', 404);
    return job;
  }
  /** Unreal's encrypted handshake asks the listen host to look up the joining player's key with the host's game token. */
  playerSession(account, accountId, sessionId) {
    let job;
    if (accountId === account.accountId) job = this.session(account, sessionId);
    else {
      const caller = this.active.get(account.accountId), group = caller?.group;
      job = this.active.get(accountId);
      // Only the elected host may verify a handed-off participant of its current shared session.
      // Neither an arbitrary account ID nor a session ID alone grants access to a player's key.
      if (!group || group.ending || group.replacing || group.host !== caller || !caller.isHost || !caller.handedOff ||
          caller.state === 'cancelling' || group.sessionId !== sessionId || this.sessions.get(sessionId) !== group ||
          !job || job.group !== group || !group.members.has(job) || !job.handedOff || job.state === 'cancelling')
        throw new MatchError('Ce compte ne peut pas vérifier ce joueur dans cette partie.', 403);
    }
    return { accountId: job.account.accountId, sessionId, key: job.encryptionKey };
  }
  /** MCP's game-session bookkeeping comes from the listen host's game token. It must never advance native readiness. */
  updateSession(account, sessionId, body = {}) {
    this.pruneEndedSessionUpdates();
    if (!this.sessions.has(sessionId)) {
      const ended = this.endedSessionUpdates.get(sessionId);
      if (!ended || ended.ownerId !== account.accountId) throw new MatchError('Partie introuvable.', 404);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new MatchError('Mise à jour de session invalide.');
      // Acknowledge the old host's final bookkeeping without making the session
      // joinable or restoring any keys, players, relay or native job. ACKs never
      // extend the expiry. The client needs JSON, even for this terminal update.
      return { ...ended.response, publicPlayers: [...ended.response.publicPlayers], privatePlayers: [...ended.response.privatePlayers] };
    }
    this.gameSessionEvent(account, sessionId, 'update', body);
    return this.sessionDetails(sessionId, account);
  }
  pruneEndedSessionUpdates() {
    const time = this.clock();
    for (const [id, entry] of this.endedSessionUpdates)
      if (entry.expiresAt <= time) this.endedSessionUpdates.delete(id);
  }
  rememberEndedSessionUpdate(group) {
    const host = group.host;
    if (!host?.isHost || !host.handedOff || this.sessions.get(group.sessionId) !== group ||
        !group.members.has(host) || this.active.get(host.account.accountId) !== host) return;
    // Derive directly from the terminal group's roster: cleanup must not call
    // session(), which can reject a host already marked as cancelling.
    const players = [...group.members].filter(member => member.reachedRunning || member.joined || member.registered)
      .map(member => member.account.accountId);
    const capacity = Math.max(16, group.members.size);
    this.pruneEndedSessionUpdates();
    while (this.endedSessionUpdates.size >= ENDED_SESSION_UPDATE_LIMIT)
      this.endedSessionUpdates.delete(this.endedSessionUpdates.keys().next().value);
    // Mac 13.40's update response consumes these counters and registration arrays.
    // Keep only that small snapshot: no addresses, ports, encryption keys or plan.
    this.endedSessionUpdates.set(group.sessionId, { ownerId: host.account.accountId, expiresAt: this.clock() + ENDED_SESSION_UPDATE_TTL_MS,
      response: { id: group.sessionId, ownerId: host.account.accountId,
        openPublicPlayers: capacity - players.length, openPrivatePlayers: 0,
        publicPlayers: players, privatePlayers: [] } });
  }
  gameSessionEvent(account, sessionId, event, body = {}) {
    const job = this.session(account, sessionId), group = job.group;
    if (job.address || (group && (group.host !== job || !job.isHost || group.ending || group.replacing)))
      throw new MatchError('Seul l’hôte peut mettre à jour cette partie.', 403);
    if (event === 'players') {
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          (!Object.hasOwn(body, 'publicPlayers') && !Object.hasOwn(body, 'privatePlayers')))
        throw new MatchError('Liste des joueurs invalide.');
      const publicPlayers = body.publicPlayers === undefined ? [] : body.publicPlayers;
      const privatePlayers = body.privatePlayers === undefined ? [] : body.privatePlayers;
      if (!Array.isArray(publicPlayers) || !Array.isArray(privatePlayers) || publicPlayers.length + privatePlayers.length > 100)
        throw new MatchError('Liste des joueurs invalide.');
      const ids = [...publicPlayers, ...privatePlayers];
      if (!ids.length || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) || new Set(ids).size !== ids.length)
        throw new MatchError('Liste des joueurs invalide.');
      const members = group ? [...group.members] : [job];
      const players = ids.map(id => members.find(member => member.account.accountId === id && member.handedOff &&
        member.state !== 'cancelling' && this.active.get(id) === member));
      // Validate the complete request before recording anyone. Registration cannot reserve an outsider or revive a departed guest.
      if (players.some(player => !player)) throw new MatchError('Un joueur ne fait pas partie de cette partie.', 403);
      for (const player of players) player.registered = true;
      return { publicPlayers: members.filter(member => member.registered || member.joined || member.reachedRunning)
        .map(member => member.account.accountId), privatePlayers: [] };
    } else if (event === 'update') {
      // The 13.40 client PUTs ordinary settings and POSTs a FULL recovery after
      // a failed heartbeat. A 405 leaves it retrying every few frames. Accept
      // only the current host's live session; addresses,
      // roster, playlist and native readiness remain coordinator-owned.
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new MatchError('Mise à jour de session invalide.');
    } else if (event === 'heartbeat') job.sessionHeartbeatAt = Date.now();
    else if (event === 'start' || event === 'stop') job.nativeSessionState = event === 'start' ? 'started' : 'stopped';
    else throw new MatchError('Étape de session inconnue.');
  }
  sessionDetails(sessionId, account) {
    const session = this.sessions.get(sessionId);
    const job = account ? this.session(account, sessionId) : (session?.members ? session.host : session);
    if (!job || !job.handedOff || job.state === 'cancelling') throw new MatchError('Partie introuvable.', 404);
    const host = job.group?.host ?? job;
    const name = job.address ? 'Hôte SaturnFN' : `SaturnFN · ${host.account.displayName}`, running = job.group?.running ?? job.state === 'running';
    const players = job.group ? [...job.group.members].filter(member => member.reachedRunning || member.joined || member.registered).map(member => member.account.accountId)
      : running || job.registered ? [job.account.accountId] : [];
    const capacity = job.group ? Math.max(16, job.group.members.size) : 100;
    return { id: sessionId, ownerId: job.ownerId, ownerName: name, serverName: name, serverAddress: job.address || '127.0.0.1', serverPort: job.port || 7777,
      maxPublicPlayers: capacity, openPublicPlayers: capacity - players.length, maxPrivatePlayers: 0, openPrivatePlayers: 0,
      attributes: { REGION_s: job.region, GAMEMODE_s: 'FORTATHENA', PLAYLISTNAME_s: PLAYLIST_NAMES[job.mode],
        SESSIONKEY_s: job.sessionId, MATCHMAKINGPOOL_s: 'Any', TENANT_s: 'Fortnite', tenant_s: 'Fortnite', BEACONPORT_i: job.port || 7777,
        ALLOWBROADCASTING_b: true, SUBREGION_s: job.region, DCID_s: `SATURNFN-${job.region}`, STORMSHIELDDEFENSETYPE_i: 0, HOTFIXVERSION_i: 0 },
      publicPlayers: players, privatePlayers: [], totalPlayers: players.length,
      allowJoinInProgress: false, shouldAdvertise: false, isDedicated: false, usesStats: false, allowInvites: false, usesPresence: false,
      allowJoinViaPresence: true, allowJoinViaPresenceFriendsOnly: false, buildUniqueId: job.buildUniqueId, lastUpdated: new Date().toISOString(), started: running };
  }
  joined(account, sessionId) {
    const job = this.session(account, sessionId);
    if (job.group) {
      job.joined = true;
      if (!job.isHost) {
        this.closeSocket(job);
        if (job.group.running) this.recordStarted(job);
        else job.state = 'travelling';
      }
      this.maybeStartArena(job.group);
      this.arenaStarted(job.group);
    } else if (job.address) this.release(job);
  }
  forget(job) {
    clearTimeout(job.timer); clearTimeout(job.pingTimer); this.removeQueue(job); this.dedicatedPool.delete(job);
    if (this.active.get(job.account.accountId) === job) this.active.delete(job.account.accountId);
    this.tickets.delete(job.id);
    if (!job.group) this.sessions.delete(job.sessionId);
  }
  release(job) {
    if (this.active.get(job.account.accountId) !== job) return;
    this.closeSocket(job); this.forget(job);
  }
  cancel(job, error) {
    if (!job || this.active.get(job.account.accountId) !== job || job.state === 'cancelling') return;
    this.lifecycle(job, 'cancelled', error);
    if (job.group) {
      if (job.isHost) {
        if (!this.replacePreparingHost(job, error, true)) this.endGroup(job.group, error, true);
        return;
      }
      this.endMember(job, error, true); return;
    }
    job.error = error || null;
    if (error) this.send(job, 'Error', { errorCode: 'errors.com.epicgames.fortnite.matchmaking.saturnfn_failure', errorMessage: error });
    this.closeSocket(job);
    if (['ticket', 'queued', 'parked'].includes(job.state) || !this.agentOnline(job.account.accountId)) return this.finish(job, error);
    job.state = 'cancelling'; clearTimeout(job.timer);
    this.notifyAgent(job.account.accountId, { type: 'match.cancel', job: job.id });
    job.timer = setTimeout(() => this.finish(job, error), 60000); job.timer.unref?.();
  }
  endMember(job, error, cancelled = false) {
    if (this.active.get(job.account.accountId) !== job) return;
    if (error && !job.loggedFailure) this.lifecycle(job, 'error', error);
    // A guest leaving a LateGame match still being played: its results are checked against when it left.
    if (isLateGame(job) && job.group?.arenaStarted && !job.group.ending && !job.group.lateGameSettled && !job.isHost) {
      try {
        this.store.recordLateGameDeparture(job.matchId, job.account.accountId,
          this.store.activeBan(job.account.accountId) ? 'banned' : error ? 'error' : cancelled ? 'quit' : 'ended');
      } catch (failure) { this.log(`Départ LateGame non enregistré : ${failure.message}`); }
    }
    job.error = error || null;
    if (error) this.send(job, 'Error', { errorCode: 'errors.com.epicgames.fortnite.matchmaking.saturnfn_failure', errorMessage: error });
    this.awardMatchTime(job);
    // Give the elimination screen time to submit its report even after the host has closed the match.
    const replay = job.group?.replay, id = job.account.accountId;
    if (replay?.players.has(id) && !this.closing) {
      this.forgetReplay(id);
      const timer = setTimeout(() => this.forgetReplay(id), 120000);
      timer.unref();
      this.recentReplays.set(id, { replay, timer });
    }
    this.forget(job); job.group?.members.delete(job);
    this.closeSocket(job); this.relay.removePeer?.(job.id);
    this.notifyAgent(job.account.accountId, { type: 'match.cancel', job: job.id });
    if (job.reachedRunning) {
      try { this.store.finishMatch(job.recordId || job.matchId, error ? 'failed' : cancelled ? 'cancelled' : 'completed'); }
      catch (failure) { this.log(`Statistiques non mises à jour après la partie : ${failure.message}`); }
    }
    if (isArena(job) && job.group && !job.group.running && !job.group.ending && this.playerMembers(job.group).length < 2) {
      this.endGroup(job.group, 'Un joueur a quitté : il faut au moins deux joueurs connectés pour lancer l’arène.', true);
      return;
    }
    // A player who leaves before the bus: the server stops waiting for them, and the plan forgets them.
    if (job.group?.lateJoins && !job.group.ending && !job.group.nativeRunning && !job.group.running && job.group.lateGamePlan) {
      job.group.lateGamePlan = leavePlan(job.group.lateGamePlan, job.account.accountId);
      this.sendRoster(job.group);
    }
    if (job.group && !job.group.ending) this.assign(job.group);
  }
  endGroup(group, error, cancelled = false) {
    if (group.ending) return;
    this.rememberEndedSessionUpdate(group);
    group.ending = true; this.sessions.delete(group.sessionId);
    if (group.dedicated) {
      this.dedicatedGroups.delete(group);
      if (group.running && !error && !cancelled) {
        this.lateGameDurations.push(Date.now() - group.createdAt);
        if (this.lateGameDurations.length > 10) this.lateGameDurations.shift();
      }
      this.log(`Match ${group.host.mode}: role=server event=freed${error ? ' error=1' : ''}`);
    }
    if (isLateGame(group.host)) this.settleLateGame(group);
    else if (isArena(group.host) && group.arenaStarted && (cancelled || error || this.closing)) {
      try { this.onArenaAborted(group.host); }
      catch (failure) { this.log(`Annulation de l’arène non enregistrée : ${failure.message}`); }
    }
    for (const member of [...group.members]) this.endMember(member, error, cancelled);
    delete group.replay;
    this.relay.remove(group.matchId);
  }
  finish(job, error) {
    if (this.active.get(job.account.accountId) !== job) return;
    if (error && !job.loggedFailure) this.lifecycle(job, 'error', error);
    if (job.group) {
      if (job.isHost) {
        if (!this.replacePreparingHost(job, error, false)) this.endGroup(job.group, error);
      }
      else this.endMember(job, error);
      return;
    }
    if (error && job.state !== 'cancelling') this.send(job, 'Error', { errorCode: 'errors.com.epicgames.fortnite.matchmaking.saturnfn_failure', errorMessage: error });
    this.closeSocket(job);
    const result = job.reachedRunning ? (error || job.error ? 'failed' : job.state === 'cancelling' ? 'cancelled' : 'completed') : null;
    this.awardMatchTime(job);
    this.forget(job);
    if (result) {
      try { this.store.finishMatch(job.matchId, result); } catch (failure) { this.log(`Statistiques non mises à jour après la partie : ${failure.message}`); }
    }
  }
  close() {
    this.closing = true;
    for (const job of [...this.active.values()]) this.finish(job, null);
    for (const queue of this.queues.values()) { clearTimeout(queue.timer); clearTimeout(queue.opponentTimer); clearInterval(queue.statusTimer); }
    this.queues.clear(); this.relay.close();
    this.endedSessionUpdates.clear();
    for (const id of this.recentReplays.keys()) this.forgetReplay(id);
    for (const timer of this.agentTimers.values()) clearTimeout(timer);
  }
}

module.exports = { MatchCoordinator, MatchError, parseBucket, loadout, frame, loadReservation };
