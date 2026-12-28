'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { frame } = require('./xmpp');
const { hostArguments } = require('../Match/arguments');
const { readTestMode: readHostTestMode, lobbyHostArguments, checkClient } = require('../Match/host');
const { performanceHostArguments } = require('./performance');
const { project } = require('./prepare');
const { ACCOUNT_ID, MAX_MATCH_XP } = require('./profiles');

const playlists = { playlist_defaultsolo: 'solo', playlist_defaultduo: 'duo', playlist_defaultsquad: 'squad' };
const playlistNames = { solo: 'Playlist_DefaultSolo', duo: 'Playlist_DefaultDuo', squad: 'Playlist_DefaultSquad' };
// Two-Mac test (docs/test-deux-macs.md): Saved/Lobby/multiplayer-test.json, see Tools/Match/host.js.
const readTestMode = saved => readHostTestMode(saved);
class MatchError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function parseBucket(value) {
  const parts = typeof value === 'string' ? value.split(':') : [];
  if (parts[3]?.toLowerCase() === 'playlist_showdownalt_solo')
    throw new MatchError('L’arène nécessite le service multijoueur du VPS et au moins deux joueurs connectés. Lance le jeu en ligne.', 503);
  const mode = parts.length === 4 ? playlists[parts[3].toLowerCase()] : undefined;
  if (!mode || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1]) || !/^[A-Z]{2,5}$/.test(parts[2]))
    throw new MatchError('Choisis Solo, Duo ou Squads. Ce mode ne prend pas en charge le Créatif.');
  return { mode, buildUniqueId: parts[0], region: parts[2] };
}

// A single local client owns a single host. This controller never launches another client.
class LobbyMatchmaking {
  constructor(saved, { spawnHost, checkClient: clientCheck, onMatchStarted, onMatchFinished, onMatchRewards, timeoutMs = 600000, persist = true,
    accountId = ACCOUNT_ID, profileDir = saved, testMode = () => readTestMode(saved) } = {}) {
    this.saved = saved; this.active = null; this.timeoutMs = timeoutMs; this.persist = persist; this.accountId = accountId; this.testMode = testMode;
    this.onMatchStarted = onMatchStarted || (() => {});
    this.onMatchFinished = onMatchFinished || (() => {});
    this.onMatchRewards = onMatchRewards || (() => {});
    this.checkClient = clientCheck || (() => {
      try { return checkClient({ folder: saved, root: project }); } catch (error) { throw new MatchError(error.message, 503); }
    });
    this.spawnHost = spawnHost || (job => {
      const profiles = JSON.parse(fs.readFileSync(path.join(profileDir, 'profiles.json'), 'utf8'));
      const args = hostArguments(job.mode, profiles, job.client.pid);
      args.push(...performanceHostArguments(job.client), ...lobbyHostArguments(job.test));
      return spawn(path.join(project, 'Binaries/Mac/FortExternalServer'), args, {
        cwd: project, stdio: ['ignore', 'pipe', 'pipe'],
      });
    });
  }
  status() {
    const job = this.active;
    return job ? { state: job.state, mode: job.mode, clientPid: job.client.pid, error: job.error || null } : { state: 'idle' };
  }
  save() {
    if (this.persist) fs.writeFileSync(path.join(this.saved, 'match-state.json'), JSON.stringify(this.status(), null, 2));
  }
  ticket(url, account, port) {
    if (account !== this.accountId) throw new MatchError('Ce compte n’est pas celui de ce lobby.', 404);
    const bucket = parseBucket(url.searchParams.get('bucketId'));
    if (url.searchParams.get('player.platform') !== 'Mac') throw new MatchError('Ce host utilise le build Mac 13.40.');
    const client = this.checkClient();
    let job = this.active;
    // A guest whose client never sent its join: the next search replaces it.
    if (job && job.test?.role === 'guest' && job.handedOff) { this.release(job); job = null; }
    if (job && job.state === 'ticket' && job.mode === bucket.mode && job.client.pid === client.pid) return this.ticketResponse(job, port);
    if (job) throw new MatchError('Une partie est déjà en préparation ou en cours.', 409);
    job = { ...bucket, client, id: crypto.randomBytes(24).toString('hex'), sessionId: crypto.randomBytes(16).toString('hex'),
      matchId: crypto.randomBytes(16).toString('hex'), ownerId: crypto.randomBytes(16).toString('hex'),
      state: 'ticket', socket: null, child: null, handedOff: false, test: this.testMode() };
    this.active = job;
    job.timer = setTimeout(() => this.cancel(job, 'Le lancement de la partie a expiré.'), this.timeoutMs);
    job.timer.unref(); this.save();
    return this.ticketResponse(job, port);
  }
  ticketResponse(job, port) {
    return { serviceUrl: `ws://127.0.0.1:${port}/local/matchmaking?ticket=${job.id}`, ticketType: 'mms-player',
      payload: Buffer.from(job.id).toString('base64'), signature: Buffer.from(job.sessionId).toString('base64') };
  }
  send(job, name, payload) {
    if (job.socket && !job.socket.destroyed && !job.socket.writableEnded) job.socket.write(frame(JSON.stringify({ name, payload })));
  }
  upgrade(req, socket, head) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/local/matchmaking') return false;
    const job = this.active, key = req.headers['sec-websocket-key'];
    if (!job || job.state !== 'ticket' || url.searchParams.get('ticket') !== job.id ||
        req.headers['sec-websocket-version'] !== '13' || typeof key !== 'string' || Buffer.from(key, 'base64').length !== 16) {
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'); return true;
    }
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    job.socket = socket; job.state = 'starting'; this.save();
    socket.on('error', () => {});
    socket.on('close', () => { if (!job.handedOff) this.cancel(job); });
    this.send(job, 'StatusUpdate', { state: 'Connecting' });
    this.send(job, 'StatusUpdate', { state: 'Waiting', totalPlayers: 1, connectedPlayers: 1 });
    this.send(job, 'StatusUpdate', { state: 'Queued', ticketId: job.id, queuedPlayers: 0, estimatedWaitSec: 0, status: {} });
    let buffer = Buffer.alloc(0);
    const receive = data => {
      buffer = Buffer.concat([buffer, data]);
      if (buffer.length > 65550) return socket.destroy();
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 15;
        if (!(buffer[0] & 128) || !(buffer[1] & 128) || opcode === 0 || opcode === 2 || (buffer[1] & 127) === 127) return socket.destroy();
        let length = buffer[1] & 127, offset = 2;
        if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
        if (buffer.length < offset + 4 + length) return;
        const mask = buffer.subarray(offset, offset + 4); offset += 4;
        const payload = Buffer.from(buffer.subarray(offset, offset + length)); buffer = buffer.subarray(offset + length);
        for (let i = 0; i < payload.length; ++i) payload[i] ^= mask[i % 4];
        if (opcode === 8) { socket.end(frame('', 8)); return; }
        if (opcode === 9) socket.write(frame(payload, 10));
        if (opcode === 1) {
          const message = payload.toString();
          if (message === 'ping' || message === 'PING') { socket.write(frame(message === 'ping' ? 'pong' : 'PONG')); continue; }
          try { if (JSON.parse(message).name === 'Cancel') this.cancel(job); } catch { socket.destroy(); return; }
        }
      }
    };
    socket.on('data', receive);
    if (head.length) receive(head);
    if (socket.destroyed || this.active !== job) return true;
    if (job.test?.role === 'guest') {
      // Joining another Mac's match: no host here, the client travels to that Mac (sessionDetails).
      job.state = 'assigned'; job.handedOff = true; clearTimeout(job.timer); this.save();
      this.send(job, 'StatusUpdate', { state: 'SessionAssignment', matchId: job.matchId });
      this.send(job, 'Play', { matchId: job.matchId, sessionId: job.sessionId, joinDelaySec: 1 });
      this.finishMatchmaking(job);
      return true;
    }
    try {
      // Recheck metadata immediately before attaching, including after ticket retries.
      const current = this.checkClient();
      if (current.pid !== job.client.pid) throw new Error('Le client a changé pendant la recherche de partie.');
      job.child = this.spawnHost(job);
      let lines = '';
      job.child.stdout.on('data', chunk => {
        if (this.persist) fs.appendFileSync(path.join(this.saved, 'match-host.log'), chunk);
        lines += chunk.toString();
        if (lines.length > 1048576) lines = lines.slice(-65536);
        const parts = lines.split('\n'); lines = parts.pop();
        for (const line of parts) {
          if (!line.startsWith('FORT_LOBBY_EVENT ')) continue;
          try { this.hostEvent(job, JSON.parse(line.slice(17))); } catch { this.cancel(job, 'Réponse invalide du host natif.'); }
        }
      });
      job.child.stderr.on('data', chunk => { if (this.persist) fs.appendFileSync(path.join(this.saved, 'match-host.log'), chunk); });
      job.child.once('error', error => this.finish(job, error.message));
      job.child.once('exit', (code, signal) => this.finish(job, code === 0 || job.state === 'cancelling' ? null : `Le host s’est arrêté (${code ?? signal}). Voir Saved/Lobby/match-host.log.`));
    } catch (error) { this.finish(job, error.message); }
    return true;
  }
  hostEvent(job, event) {
    if (this.active !== job || job.state === 'cancelling') return;
    if (event.state === 'rewards') {
      const { xp = 0 } = event;
      if (!Number.isInteger(event.kills) || event.kills < 0 || event.kills > 1000 || typeof event.victory !== 'boolean' ||
          !Number.isInteger(xp) || xp < 0 || xp > MAX_MATCH_XP)
        throw new MatchError('Récompenses de partie invalides.');
      if (job.state !== 'running' || job.test?.role === 'guest') return;
      // A profile write failure must not shut down the native host or its hooks.
      try { this.onMatchRewards(job, { kills: event.kills, victory: event.victory, xp }); }
      catch (error) { console.error(`Récompenses non mises à jour après la partie : ${error.message}`); }
      return;
    }
    if (event.state === 'ready' && job.state === 'starting') {
      job.state = 'assigned'; job.handedOff = true; this.save();
      this.send(job, 'StatusUpdate', { state: 'SessionAssignment', matchId: job.matchId });
      this.send(job, 'Play', { matchId: job.matchId, sessionId: job.sessionId, joinDelaySec: 1 });
      this.finishMatchmaking(job);
    } else if (event.state === 'travelling' && job.state === 'assigned') {
      job.state = 'travelling'; this.save();
    } else if (event.state === 'running' && job.state === 'travelling') {
      job.state = 'running'; job.reachedRunning = true; clearTimeout(job.timer); this.save();
      if (!job.socket.destroyed && !job.socket.writableEnded) job.socket.end(frame('', 8));
      // A profile failure must not be read as an invalid host event: that would end the match.
      try { this.onMatchStarted(job); } catch (error) { console.error(`Profil non mis à jour après le lancement : ${error.message}`); }
    } else if (event.state === 'failed') this.cancel(job, 'Le chargement natif de la partie a échoué.');
  }
  finishMatchmaking(job) {
    if (!job.socket || job.socket.destroyed || job.socket.writableEnded) return;
    const reason = 'service.success.0', payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(1000); payload.write(reason, 2);
    job.socket.end(frame(payload, 8));
  }
  session(id) {
    const job = this.active;
    if (!job || job.sessionId !== id || !job.handedOff || job.state === 'cancelling') throw new MatchError('Partie introuvable.', 404);
    return job;
  }
  sessionDetails(id) {
    const job = this.session(id);
    const guest = job.test?.role === 'guest', name = guest ? 'Hôte SaturnFN' : 'SaturnFN';
    return { id, ownerId: job.ownerId, ownerName: name, serverName: name, serverAddress: guest ? job.test.host : '127.0.0.1', serverPort: 7777,
      maxPublicPlayers: 100, openPublicPlayers: job.state === 'running' ? 99 : 100, maxPrivatePlayers: 0, openPrivatePlayers: 0,
      attributes: { REGION_s: job.region, GAMEMODE_s: 'FORTATHENA', PLAYLISTNAME_s: playlistNames[job.mode],
        SESSIONKEY_s: job.sessionId, MATCHMAKINGPOOL_s: 'Any', TENANT_s: 'Fortnite', tenant_s: 'Fortnite', BEACONPORT_i: 7777,
        ALLOWBROADCASTING_b: true, SUBREGION_s: job.region, DCID_s: `SATURNFN-${job.region}`, STORMSHIELDDEFENSETYPE_i: 0, HOTFIXVERSION_i: 0 },
      publicPlayers: job.state === 'running' ? [this.accountId] : [], privatePlayers: [], totalPlayers: job.state === 'running' ? 1 : 0,
      allowJoinInProgress: false, shouldAdvertise: false,
      isDedicated: false, usesStats: false, allowInvites: false, usesPresence: false, allowJoinViaPresence: true,
      allowJoinViaPresenceFriendsOnly: false, buildUniqueId: job.buildUniqueId, lastUpdated: new Date().toISOString(), started: job.state === 'running' };
  }
  /** The client's join of the session it was given, its last request before travelling (backend-output.log of real runs):
   *  a guest is then in the host Mac's match, and nothing runs here for it. */
  joined(id) {
    const job = this.session(id);
    if (job.test?.role === 'guest') this.release(job);
  }
  /** Forgets a guest's handed-off job: nothing runs here for it. */
  release(job) {
    if (this.active !== job) return;
    clearTimeout(job.timer);
    if (job.socket && !job.socket.destroyed && !job.socket.writableEnded) job.socket.end(frame('', 8));
    this.active = null; this.save();
  }
  cancel(job = this.active, error) {
    if (!job || this.active !== job || job.state === 'cancelling') return;
    job.error = error || null; job.state = 'cancelling'; clearTimeout(job.timer); this.save();
    if (error) this.send(job, 'Error', { errorCode: 'errors.com.epicgames.fortnite.matchmaking.local_failure', errorMessage: error });
    if (job.socket && !job.socket.destroyed) job.socket.end(frame('', 8));
    if (job.child) job.child.kill('SIGTERM'); // Allow native hooks to be restored; never SIGKILL an attached host.
    else this.finish(job, error);
  }
  finish(job, error) {
    if (this.active !== job) return;
    clearTimeout(job.timer);
    if (error && job.state !== 'cancelling') this.send(job, 'Error', { errorCode: 'errors.com.epicgames.fortnite.matchmaking.local_failure', errorMessage: error });
    if (job.socket && !job.socket.destroyed && !job.socket.writableEnded) job.socket.end(frame('', 8));
    this.active = null; this.save();
    if (job.reachedRunning) {
      const result = error || job.error ? 'failed' : job.state === 'cancelling' ? 'cancelled' : 'completed';
      try { this.onMatchFinished(job, result); } catch (failure) { console.error(`Statistiques non mises à jour après la partie : ${failure.message}`); }
    }
    if (error && this.persist) fs.appendFileSync(path.join(this.saved, 'match-host.log'), `${new Date().toISOString()} ${error}\n`);
  }
  close() { this.cancel(); }
}
module.exports = { LobbyMatchmaking, MatchError, parseBucket, readTestMode, lobbyHostArguments };
