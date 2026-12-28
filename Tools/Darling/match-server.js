'use strict';
// SaturnFN Linux match server: one slot is one headless Fortnite under Darling that hosts one LateGame Arena match at a time.
//
// The slot signs in with its server account, keeps the launcher event stream open, starts Fortnite with a one-time exchange code
// and makes its game search a match: the VPS parks that search (Server/Multiplayer/matchmaking.js dedicatedTicket) until a LateGame
// match needs a host. On match.start the slot opens the match's relay as its host, attaches FortExternalServer in dedicated mode
// (its own player only spectates) and reports each step. When the match ends, Fortnite is restarted for the next one.
//
// Environment (systemd: Tools/Darling/saturn-match-server@.service, secrets in /etc/saturnfn/match-server-<slot>.env):
//   SATURN_SERVER_URL        the VPS origin, https://… (http only on 127.0.0.1)
//   SATURN_SERVER_USERNAME   the slot's server account (its ID is in the VPS's SATURNFN_DEDICATED_HOSTS)
//   SATURN_SERVER_PASSWORD   its password
//   SATURN_SLOT              1..4: Darling prefix ~/.darling-slot<N>, match port 7776+N, logs ~/logs/slot<N>
//
// Darling's Secure Transport cannot open TLS to the VPS (SSL error -9836): the game's HTTP and WebSocket calls go to a plain relay
// on 127.0.0.1:3570+N that this agent forwards over HTTPS (startServiceProxy). Its XMPP uses the game's own TLS and goes direct.
//
// Darling cannot run the game with -MULTIHOME, so it listens on every address: the host's firewall must keep the match ports
// closed (harden-linux-host.sh opens SSH only). Players reach a match through the VPS relay, and those whose launcher can also
// send their game's packets straight to this agent's direct UDP port (openHostRelay), which install-match-server.sh opens.
//   SATURN_GAME_ROOT, SATURN_HOST_DIR   as in run-headless-client.sh (~/fortnite, ~/host)
//   SATURN_DIRECT_ADDRESS    the public IPv4 players send to (default: this machine's first public IPv4); SATURN_DIRECT=0 disables
//   SATURN_DIRECT_PORT       the direct UDP port (default 7789+N)
//   SATURN_LAG_COMPENSATION  off, observe (the host's default: late hits are counted in its log) or enforce (they miss)
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dgram = require('node:dgram');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { MODES, nativeArguments, validateNativeConfig } = require('../Match/native-config');
const { anticheatEvent, replayEvent, questsEvent, EVENT } = require('../Match/host');
const { lateGameEvent } = require('../Match/lategame-config');

const HOME = process.env.HOME || os.homedir();
const MAX_RELAY_PEER = 100, MAX_DATAGRAM = 65507, MAX_BUFFER = 2 * 1024 * 1024;
// Direct UDP between a guest's launcher and this server (Launcher/src/main/match-relay.ts speaks the other side). The VPS relay
// stays open, as the fallback and the authority: the launcher asks over it every 2 s (DIRECT_PING) and this agent answers with
// its address, its port and a token for that guest (DIRECT_OFFER). The launcher then says HELLO with that token over UDP, and its
// source becomes the guest's direct route while both its HELLOs and its pings through the VPS are fresh: a guest the VPS drops
// loses its direct route within DIRECT_FRESH_MS. Datagrams: [0][game packet], HELLO [1][peer u16][token], ACK [2][peer u16].
const DIRECT_MAGIC = Buffer.from('SaturnFN-direct\0', 'latin1');
const DIRECT_PING = 1, DIRECT_OFFER = 2, DIRECT_DATA = 0, DIRECT_HELLO = 1, DIRECT_ACK = 2;
const DIRECT_TOKEN_BYTES = 32, DIRECT_FRESH_MS = 6000;
const TRAFFIC_REPORT_MS = 60000;
const isDirectControl = (data, type) => data.length > DIRECT_MAGIC.length && data[DIRECT_MAGIC.length] === type &&
  data.subarray(0, DIRECT_MAGIC.length).equals(DIRECT_MAGIC);
/** An address players on the Internet can send to: no private, loopback, link-local, carrier-grade NAT or multicast range. */
function isPublicIPv4(address) {
  if (!net.isIPv4(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168));
}
const firstPublicIPv4 = () => Object.values(os.networkInterfaces()).flat()
  .find(entry => entry && entry.family === 'IPv4' && !entry.internal && isPublicIPv4(entry.address))?.address ?? null;
// The native host's steps the VPS takes; 'ended' is sent once by this agent when the host process exits.
/** The other processes of this agent's systemd unit (its cgroup): the Darling container, Xvfb and the host. Empty outside
 *  systemd or without cgroup v2. */
function unitProcesses() {
  try {
    const group = fs.readFileSync('/proc/self/cgroup', 'utf8').match(/^0::(\/.+)$/m)?.[1];
    if (!group || !/\.service$/.test(group)) return [];
    return fs.readFileSync(path.join('/sys/fs/cgroup', group, 'cgroup.procs'), 'utf8').split('\n').map(Number)
      .filter(pid => pid > 0 && pid !== process.pid);
  } catch { return []; }
}

/** Ends every other process of this unit: SIGTERM, then SIGKILL after `graceMs`, waiting up to `maxMs` for the cgroup to be
 *  empty. Without it a stop left mldr and Xvfb behind (« left-over process » at the next start), still holding memory. */
async function reapUnitProcesses(graceMs = 5000, maxMs = 20000) {
  const started = Date.now();
  let signal = 'SIGTERM';
  for (let left = unitProcesses(); left.length; left = unitProcesses()) {
    if (signal === 'SIGTERM' && Date.now() - started >= graceMs) signal = 'SIGKILL';
    if (Date.now() - started >= maxMs) return left;
    for (const pid of left) { try { process.kill(pid, signal); } catch { /* exited */ } }
    await sleep(500);
  }
  return [];
}

const STEPS = new Set(['ready', 'travelling', 'preloaded', 'listening', 'boarding', 'running', 'failed']);
// --preload: the match's arguments for a host that loaded the map first, one per line (written whole, then renamed).
const PRELOAD_FILE = 'match-arguments.txt';
// --roster-updates: the players of a match whose bus has not left yet (match.roster), the same way. Its first line is the update's
// number and whether the VPS still lets players in; each update has its own folder, so the host never reads half of the next one.
const ROSTER_FILE = 'match-roster.txt', ROSTER_FOLDER = 'roster';
// After a match, the same game goes back to its menu and searches again: a fresh Fortnite costs 3 minutes, a sign-in that can
// fail and a cold map load. A fresh one still comes after this many matches, or once the game holds this much memory.
const MAX_GAME_MATCHES = 4, MAX_REUSED_GAME_RSS_BYTES = 7 * 1024 ** 3;
// How long a finished match keeps its relay open for its 'ended' report to reach the VPS.
const END_REPORT_WAIT_MS = 5000;
const FRONTEND_LOADED = /LoadMap\(\/Game\/Maps\/Frontend[?)]/;
const LOBBY_ENTERED = /UI State changing from \[[^\]]*\] to \[UI\.State\.Athena\.Frontend\]/;
// What the headless match server's game applies at startup (LocalServiceRedirect.dylib reads SATURN_PERFORMANCE_CVARS).
// Startup runs at 30 fps. After assignment the dedicated host matches LateGame's frame cap to its network tick rate.
// Disable replay recording, grass and foliage, and minimize effects. Run garbage collection every 10 minutes
// to avoid the 0.4 to 2.9 s pauses previously seen once a minute.
const SERVER_CVARS = {
  't.MaxFPS': '30',
  'Fort.AutomaticClientReplayRecordingBR': '0',
  'foliage.DensityScale': '0',
  'grass.DensityScale': '0',
  'sg.FoliageQuality': '0',
  'sg.EffectsQuality': '0',
  'sg.ShadowQuality': '0',
  'sg.ViewDistanceQuality': '0',
  'r.ViewDistanceScale': '0.4',
  'gc.TimeBetweenPurgingPendingKillObjects': '600',
  // The game thread is the server's limit (one core at 100 % in a fight, five others mostly idle): packets are received on
  // their own thread, animation and effect updates run on the task graph's worker threads.
  'net.IpNetDriverUseReceiveThread': '1',
  // Unreliable multicasts (damage numbers, gameplay cues) queue until their actor's next replication: past 2 per
  // update the engine dropped them, and the shooter saw fewer damage numbers than the damage dealt.
  'net.MaxRPCPerNetUpdate': '10',
  // Damage cues leave through each victim's own gameplay cue RPC, which carries the shooter's prediction key, instead of
  // the shooter's batch, which carries none: the shooter's game showed its predicted number and the batch's (35 → 70).
  'Athena.GameplayCue.EnabledBatchOptimizations': '0',
  'a.ParallelAnimUpdate': '1',
  'a.ParallelAnimEvaluation': '1',
  'a.ParallelAnimInterpolation': '1',
  'a.ParallelBlendPhysics': '1',
  'a.ForceParallelAnimUpdate': '1',
  'fx.ParallelSystemInstanceTick': '1',
  'fx.ParallelSystemSimTick': '1',
  'FX.AllowAsyncTick': '1',
  'FX.BatchAsync': '1',
  // Nobody watches the server: no particles at all. Animation stays (hit detection and reload events use the poses).
  'r.EmitterSpawnRateScale': '0',
  'fx.SuppressNiagaraSystems': '1',
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// The menu's frame rate while the server waits for a match (12 % less CPU than 30).
const WAITING_MAX_FPS = 10;
const stamp = () => new Date().toISOString();
const log = line => process.stdout.write(`${stamp()} ${line}\n`);

function readConfig(env = process.env) {
  let server;
  try { server = new URL(env.SATURN_SERVER_URL); } catch { throw new Error('SATURN_SERVER_URL invalide.'); }
  if (!(server.protocol === 'https:' || (server.protocol === 'http:' && server.hostname === '127.0.0.1')) || server.pathname !== '/' || server.search)
    throw new Error('SATURN_SERVER_URL doit être une origine https:// (http seulement sur 127.0.0.1).');
  const slot = Number(env.SATURN_SLOT ?? '1');
  if (!Number.isInteger(slot) || slot < 1 || slot > 4) throw new Error('SATURN_SLOT doit valoir 1 à 4.');
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(env.SATURN_SERVER_USERNAME ?? '') || typeof env.SATURN_SERVER_PASSWORD !== 'string' || !env.SATURN_SERVER_PASSWORD)
    throw new Error('SATURN_SERVER_USERNAME et SATURN_SERVER_PASSWORD sont requis.');
  const hostDir = env.SATURN_HOST_DIR || path.join(HOME, 'host');
  const directPort = Number(env.SATURN_DIRECT_PORT ?? 7789 + slot);
  if (!Number.isInteger(directPort) || directPort < 1024 || directPort > 65535) throw new Error('SATURN_DIRECT_PORT doit valoir 1024 à 65535.');
  const directAddress = env.SATURN_DIRECT === '0' ? null : env.SATURN_DIRECT_ADDRESS || firstPublicIPv4();
  if (directAddress && !isPublicIPv4(directAddress)) throw new Error('SATURN_DIRECT_ADDRESS doit être une adresse IPv4 publique.');
  return { server: server.origin, username: env.SATURN_SERVER_USERNAME, password: env.SATURN_SERVER_PASSWORD, slot,
    direct: directAddress ? { address: directAddress, port: directPort } : null,
    port: 7776 + slot, gameRoot: env.SATURN_GAME_ROOT || path.join(HOME, 'fortnite'), hostDir,
    prefix: path.join(HOME, `.darling-slot${slot}`), work: path.join(HOME, `slot${slot}`), logs: path.join(HOME, 'logs', `slot${slot}`) };
}

// Hop-by-hop headers: each side of the relay has its own connection.
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host']);
const endToEnd = headers => Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_HEADERS.has(name.toLowerCase())));

/** The game's local service origin: plain HTTP and WebSocket on 127.0.0.1:<port>, forwarded to the https origin `target`.
 *  `tlsOptions` is for tests (their own certificate authority). */
function startServiceProxy(target, port, tlsOptions = {}) {
  const origin = new URL(target);
  if (origin.protocol !== 'https:') throw new Error('Le relais local ne sert qu’une origine https://.');
  const remote = { host: origin.hostname, port: Number(origin.port) || 443, ...tlsOptions };
  if (!net.isIP(origin.hostname)) remote.servername = origin.hostname;
  const agent = new https.Agent({ keepAlive: true, maxSockets: 32, ...tlsOptions });
  const loginAgent = new https.Agent({ keepAlive: true, maxSockets: 1, ...tlsOptions });
  const server = http.createServer((request, response) => {
    const pathname = request.url.split('?')[0];
    const login = pathname === '/account/api/oauth/token' || pathname === '/fortnite/api/v2/versioncheck/Mac';
    const upstream = https.request({ ...remote, agent: login ? loginAgent : agent, method: request.method, path: request.url, timeout: 90000,
      headers: { ...endToEnd(request.headers), host: origin.host } }, answer => {
      response.writeHead(answer.statusCode, answer.statusMessage, endToEnd(answer.headers));
      answer.pipe(response);
    });
    upstream.on('timeout', () => upstream.destroy(new Error('délai dépassé')));
    upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    request.pipe(upstream);
    response.once('close', () => { if (!response.writableFinished) upstream.destroy(); });
  });

  function pingLoginConnection(signal) {
    return new Promise((resolve, reject) => {
      const ping = https.get({ ...remote, agent: loginAgent, path: '/v1/health', signal }, answer => {
        answer.on('error', reject);
        answer.on('end', () => {
          if (answer.statusCode === 200) resolve();
          else reject(new Error(`HTTP ${answer.statusCode}`));
        });
        answer.resume();
      });
      ping.on('error', reject);
    });
  }

  // A fresh connection to the VPS can stall longer than Fortnite's login request. Reserve a warmed TLS socket for OAuth
  // and version checks, and keep it alive while the game loads its assets.
  async function warmLogin() {
    for (let attempt = 1; ; attempt++) {
      try { await pingLoginConnection(AbortSignal.timeout(25000)); break; }
      catch (error) {
        if (attempt === 3) throw error;
        log(`Préchauffage du relais OAuth interrompu (${error.code ?? error.message}), nouvel essai.`);
      }
    }
    const stop = new AbortController();
    let pinging = false;
    const timer = setInterval(async () => {
      if (pinging) return;
      pinging = true;
      try { await pingLoginConnection(AbortSignal.any([stop.signal, AbortSignal.timeout(5000)])); }
      catch (error) {
        if (!stop.signal.aborted) log(`Maintien du relais OAuth interrompu (${error.code ?? error.message}).`);
      } finally { pinging = false; }
    }, 10000);
    timer.unref();
    return () => { clearInterval(timer); stop.abort(); };
  }

  // WebSockets (matchmaking, the event stream): the upgrade request goes as written, the bytes then flow both ways untouched.
  server.on('upgrade', (request, socket, head) => {
    const secure = tls.connect({ ...remote, ALPNProtocols: ['http/1.1'] });
    const close = () => { socket.destroy(); secure.destroy(); };
    secure.on('error', close); socket.on('error', close); secure.on('close', close); socket.on('close', close);
    secure.once('secureConnect', () => {
      const lines = [`${request.method} ${request.url} HTTP/1.1`, `Host: ${origin.host}`];
      for (let index = 0; index < request.rawHeaders.length; index += 2)
        if (request.rawHeaders[index].toLowerCase() !== 'host') lines.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
      secure.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) secure.write(head);
      socket.pipe(secure).pipe(socket);
    });
  });
  // Idle connections stay open: Darling's HTTP stack does not see a closed keep-alive connection, sends its next request
  // into it and waits until it times out (POSIX error 60, a dozen times a match, login included). Loopback, one client.
  server.keepAliveTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve({ url: `http://127.0.0.1:${server.address().port}`, warmLogin,
        close: () => { agent.destroy(); loginAgent.destroy(); server.closeAllConnections(); server.close(); } });
    });
  });
}

/** The Linux root seen from Darling. */
const darwinPath = file => `/Volumes/SystemRoot${path.resolve(file)}`;
/** One word for `sh -c`. */
const quote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
/** A shell command for Darling: Node raised this process's soft open-file limit, with which Darling's mldr cannot create its
 *  darlingserver socket ("Failed to create socket"); Darling processes start with the usual 1024. */
const darlingCommand = words => `ulimit -Sn 1024; exec ${words.map(quote).join(' ')}`;

/** The host's file arguments point into Darling's view of this slot's folder; its build root is the shared game. */
function darwinHostArguments(args, gameRoot, mapPath = darwinPath) {
  const files = new Set(['--lategame-plan', '--player-cosmetics', '--bot-cosmetics', '--br-plan', '--player-quests']);
  const out = [];
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if (value === '--build-root') { out.push(value, mapPath(gameRoot)); index++; continue; }
    out.push(value);
    if (files.has(value)) out.push(mapPath(args[++index]));
  }
  return out;
}

/** The probe's listing: the transient object path ending with `suffix`, if any. */
function transientPath(listing, suffix) {
  return listing.split('\n').map(line => line.trim().split(/\s+/)[1]).find(name => name?.startsWith('/Engine/Transient.') && name.endsWith(suffix));
}

class Api {
  constructor(config) { this.config = config; this.token = null; }

  async authRequest(route, options, label) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fetch(`${this.config.server}/v1/auth/${route}`, {
          ...options, method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        });
      } catch (error) {
        if (error.message !== 'fetch failed' && error.name !== 'TimeoutError') throw error;
        const detail = error.cause?.code ?? error.name;
        if (attempt === 4) throw new Error(`${label} impossible (${detail})`, { cause: error });
        log(`${label} interrompue (${detail}), nouvel essai.`);
        await sleep(1000);
      }
    }
  }

  async login() {
    const response = await this.authRequest('login', {
      headers: { 'Content-Type': 'application/json', 'User-Agent': `SaturnFN-MatchServer/${this.config.slot}` },
      body: JSON.stringify({ username: this.config.username, password: this.config.password }),
    }, 'Connexion du compte serveur');
    if (!response.ok) throw new Error(`connexion du compte serveur refusée (HTTP ${response.status})`);
    const body = await response.json();
    if (typeof body.token !== 'string' || !/^[a-f0-9]{32}$/.test(body.accountId ?? '')) throw new Error('réponse de connexion invalide');
    this.token = body.token;
    return body;
  }
  headers(extra = {}) { return { Authorization: `Bearer ${this.token}`, 'User-Agent': `SaturnFN-MatchServer/${this.config.slot}`, ...extra }; }
  async exchangeCode(refreshed = false) {
    // An unused exchange code expires on the VPS. Requesting another is safe before Fortnite starts.
    const response = await this.authRequest('exchange', { headers: this.headers() }, 'Demande de code de connexion');
    if (response.status === 401 && !refreshed) { await this.login(); return this.exchangeCode(true); }
    if (!response.ok) throw new Error(`code de connexion refusé (HTTP ${response.status})`);
    const { code } = await response.json();
    if (!/^[a-f0-9]{32}$/.test(code ?? '')) throw new Error('code de connexion invalide');
    return code;
  }
  async matchmakingState(signal) {
    const timeout = AbortSignal.timeout(10000);
    const response = await fetch(`${this.config.server}/v1/me/presence`, { redirect: 'error', headers: this.headers(),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const state = (await response.json())?.matchmaking?.state;
    if (typeof state !== 'string') throw new Error('état du matchmaking invalide');
    return state;
  }
  /** A host step; the server ignores the steps of a job that is not its current one. */
  async report(job, event) {
    // Slow telemetry must never pile up behind a network outage or delay a match transition.
    if (event.state === 'replay') {
      if ((this.pendingFrames ?? 0) >= 4) return;
      this.pendingFrames = (this.pendingFrames ?? 0) + 1;
      try {
        await fetch(this.config.server + '/v1/launcher/match', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2000),
          headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ job, ...event }) }).then(r => r.body?.cancel());
      } catch { /* the next sample is independent */ }
      finally { this.pendingFrames--; }
      return;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(`${this.config.server}/v1/launcher/match`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
          headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ job, ...event }) });
        if (response.status === 401) { await this.login(); continue; }
        if (response.status < 500) return;
      } catch { /* retried */ }
      await sleep(1000 * (attempt + 1));
    }
  }
}

/** The relay's host end (Launcher/src/main/match-relay.ts, host role): one local UDP socket per guest towards the game's port.
 *  With `direct` ({ address, port }), guests' launchers may also reach this agent over UDP (see DIRECT_MAGIC). */
function openHostRelay(relay, gamePort, signal, { direct = null, log: report = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(relay?.url); } catch { reject(new Error('adresse du relais invalide')); return; }
    if (!['wss:', 'ws:'].includes(url.protocol) || url.pathname !== '/v1/matchmaking/relay' || url.username || url.password ||
        relay.role !== 'host' || relay.peerId !== 0 || (url.protocol === 'ws:' && url.hostname !== '127.0.0.1')) {
      reject(new Error('relais invalide')); return;
    }
    if (signal.aborted) { reject(new Error('partie annulée')); return; }
    let ws;
    try { ws = new WebSocket(url); } catch { reject(new Error('relais inaccessible')); return; }
    ws.binaryType = 'arraybuffer';
    const sockets = new Map(), pending = new Map();
    // Direct UDP: each guest's token, its route (the source of its last valid HELLO), routes by source, and its last ping
    // through the VPS.
    const tokens = new Map(), routes = new Map(), sources = new Map(), relaySeen = new Map(), announced = new Set();
    let udp = null;
    // Each guest's game packets this minute by the way they came: a guest the VPS still carries pays its extra hop and TCP's
    // head-of-line blocking, which players feel as lag spikes.
    const traffic = new Map();
    const countTraffic = (peerId, route) => {
      let entry = traffic.get(peerId);
      if (!entry) { entry = { relay: 0, direct: 0 }; traffic.set(peerId, entry); }
      entry[route]++;
    };
    const trafficTimer = setInterval(() => {
      if (!traffic.size) return;
      const relayed = [...traffic].filter(([, entry]) => entry.relay > entry.direct).map(([peerId]) => peerId).sort((a, b) => a - b);
      report(`Réseau (1 min) : ${traffic.size - relayed.length} joueur(s) en UDP direct, ${relayed.length} par le relais du VPS` +
        (relayed.length ? ` (${relayed.slice(0, 20).join(', ')}${relayed.length > 20 ? '…' : ''})` : '') + '.');
      traffic.clear();
    }, TRAFFIC_REPORT_MS);
    trafficTimer.unref?.();
    let settled = false, stopped = false, finishClosed = () => {};
    const closed = new Promise(done => { finishClosed = done; });
    const stop = reason => {
      if (stopped) return;
      stopped = true; clearTimeout(timer); clearInterval(trafficTimer); signal.removeEventListener('abort', abort);
      for (const socket of sockets.values()) { try { socket.close(); } catch { /* not bound */ } }
      sockets.clear(); pending.clear(); routes.clear(); sources.clear();
      if (udp) { try { udp.close(); } catch { /* not bound */ } udp = null; }
      try { ws.close(); } catch { /* not open */ }
      if (!settled) { settled = true; reject(new Error(reason || 'relais fermé')); }
      finishClosed();
    };
    const abort = () => stop();
    const timer = setTimeout(() => stop('le relais ne répond pas'), 15000);
    signal.addEventListener('abort', abort, { once: true });
    const relaySend = (peerId, data) => {
      // The host's socket carries every guest: a larger send buffer than a guest's before dropping datagrams.
      if (stopped || ws.readyState !== WebSocket.OPEN || data.length < 1 || data.length > MAX_DATAGRAM || ws.bufferedAmount > MAX_BUFFER * 8) return;
      const packet = Buffer.allocUnsafe(data.length + 2); packet.writeUInt16BE(peerId); data.copy(packet, 2);
      try { ws.send(packet); } catch { stop('relais interrompu'); }
    };
    const directRoute = peerId => {
      const route = routes.get(peerId), now = Date.now();
      return route && now - route.helloAt < DIRECT_FRESH_MS && now - (relaySeen.get(peerId) ?? 0) < DIRECT_FRESH_MS ? route : null;
    };
    const ignore = () => {};
    // The game's packet for a guest: straight to its launcher when its direct route is fresh, otherwise through the VPS.
    const send = (peerId, data) => {
      const route = udp ? directRoute(peerId) : null;
      if (!route) { relaySend(peerId, data); return; }
      if (stopped || data.length < 1 || data.length >= MAX_DATAGRAM) return;
      const packet = Buffer.allocUnsafe(data.length + 1); packet[0] = DIRECT_DATA; data.copy(packet, 1);
      udp.send(packet, route.port, route.address, ignore);
    };
    const offerDirect = peerId => {
      if (!udp) return;
      relaySeen.set(peerId, Date.now());
      let token = tokens.get(peerId);
      if (!token) { token = crypto.randomBytes(DIRECT_TOKEN_BYTES); tokens.set(peerId, token); }
      const address = Buffer.from(direct.address, 'latin1');
      const offer = Buffer.alloc(DIRECT_MAGIC.length + 4 + DIRECT_TOKEN_BYTES + address.length);
      let at = DIRECT_MAGIC.copy(offer, 0);
      offer[at++] = DIRECT_OFFER; offer.writeUInt16BE(direct.port, at); at += 2;
      at += token.copy(offer, at); offer[at++] = address.length; address.copy(offer, at);
      relaySend(peerId, offer);
    };
    const receiveDirect = (message, remote) => {
      if (stopped || message.length < 2) return;
      const key = `${remote.address}:${remote.port}`;
      if (message[0] === DIRECT_DATA) {
        const peerId = sources.get(key);
        if (peerId !== undefined && directRoute(peerId)) { countTraffic(peerId, 'direct'); toGame(peerId, message.subarray(1)); }
        return;
      }
      if (message[0] !== DIRECT_HELLO || message.length !== 3 + DIRECT_TOKEN_BYTES) return;
      const peerId = message.readUInt16BE(1), token = tokens.get(peerId);
      if (!token || !crypto.timingSafeEqual(token, message.subarray(3)) || Date.now() - (relaySeen.get(peerId) ?? 0) >= DIRECT_FRESH_MS) return;
      const previous = routes.get(peerId), owner = sources.get(key);
      if (previous && previous.key !== key) sources.delete(previous.key);
      // A home router can hand a departed guest's source to another one: the latest valid HELLO owns it.
      if (owner !== undefined && owner !== peerId) routes.delete(owner);
      routes.set(peerId, { address: remote.address, port: remote.port, key, helloAt: Date.now() }); sources.set(key, peerId);
      if (!announced.has(peerId)) { announced.add(peerId); report(`UDP direct : joueur ${peerId} (${announced.size} en direct).`); }
      const ack = Buffer.alloc(3); ack[0] = DIRECT_ACK; ack.writeUInt16BE(peerId, 1);
      udp.send(ack, remote.port, remote.address, ignore);
    };
    if (direct) {
      const socket = dgram.createSocket('udp4');
      udp = socket;
      // Without its port, every guest stays on the VPS relay.
      socket.on('error', error => {
        if (udp !== socket) return;
        report(`UDP direct indisponible (${error.code ?? error.message}) : relais du VPS seulement.`);
        udp = null; routes.clear(); sources.clear();
        try { socket.close(); } catch { /* not bound */ }
      });
      socket.on('message', receiveDirect);
      socket.bind(direct.port);
    }
    const dropped = new Set(['ECONNREFUSED', 'ENOBUFS', 'EAGAIN', 'EWOULDBLOCK']);
    const datagramError = error => { if (error && !dropped.has(error.code)) stop('transport local de la partie en échec'); };
    const toGame = (peerId, data) => {
      const existing = sockets.get(peerId);
      if (existing) {
        const queue = pending.get(peerId);
        if (queue) { if (queue.length < 32) queue.push(data); } else existing.send(data, datagramError);
        return;
      }
      const socket = dgram.createSocket('udp4'); sockets.set(peerId, socket); pending.set(peerId, [data]);
      socket.on('error', datagramError);
      socket.on('message', reply => send(peerId, reply));
      socket.bind(0, '127.0.0.1', () => {
        if (stopped) return;
        socket.connect(gamePort, '127.0.0.1', () => {
          if (stopped) return;
          const queue = pending.get(peerId) || []; pending.delete(peerId);
          for (const packet of queue) socket.send(packet, datagramError);
        });
      });
    };
    ws.addEventListener('open', () => { settled = true; clearTimeout(timer); resolve({ close: () => stop(), closed }); });
    ws.addEventListener('error', () => stop('relais inaccessible'));
    ws.addEventListener('close', () => stop('relais interrompu'));
    ws.addEventListener('message', event => {
      if (stopped || !(event.data instanceof ArrayBuffer)) { stop('paquet du relais invalide'); return; }
      const packet = Buffer.from(event.data);
      if (packet.length < 3 || packet.length > MAX_DATAGRAM + 2) { stop('paquet du relais invalide'); return; }
      const peerId = packet.readUInt16BE(0);
      if (peerId === 0 || peerId > MAX_RELAY_PEER) { stop('participant du relais invalide'); return; }
      const data = packet.subarray(2);
      // A launcher's direct request is never the game's: answered with an offer when this server takes direct UDP.
      if (isDirectControl(data, DIRECT_PING)) { offerDirect(peerId); return; }
      countTraffic(peerId, 'relay');
      toGame(peerId, data);
    });
  });
}

class Slot {
  constructor(config) {
    this.config = config; this.api = new Api(config);
    this.game = null; this.match = null; this.restart = Promise.resolve();
    this.directCallsFlag = path.join(config.work, 'direct-calls');
    fs.mkdirSync(config.work, { recursive: true, mode: 0o700 }); fs.mkdirSync(config.logs, { recursive: true });
  }

  gameLog() { return path.join(this.config.prefix, 'Users', os.userInfo().username, 'Library/Logs/FortniteGame/FortniteGame.log'); }

  /** The game's process: its Linux PID and its Darwin PID (its PID inside the container's namespace). */
  findGame(clientLog) {
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        if (!fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8').startsWith('./FortniteClient-Mac-Shipping')) continue;
        if (fs.readlinkSync(`/proc/${entry}/fd/1`) !== clientLog) continue;
        const nspid = fs.readFileSync(`/proc/${entry}/status`, 'utf8').match(/^NSpid:\s+(.+)$/m)?.[1].trim().split(/\s+/);
        const darwin = Number(nspid?.at(-1));
        if (Number.isInteger(darwin) && darwin > 0) return { linux: Number(entry), darwin };
      } catch { /* exited or not ours */ }
    }
    return null;
  }

  async waitFor(test, seconds, what, pollMs = 2000) {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
      if (!this.game || this.game.exited) throw new Error(`Fortnite s’est arrêté pendant : ${what}`);
      const value = await test();
      if (value) return value;
      await sleep(pollMs);
    }
    throw new Error(`délai dépassé : ${what}`);
  }

  /** A fresh headless Fortnite signed in with a one-time code, its game searching a match (parked by the VPS). */
  async startGame() {
    const code = await this.api.exchangeCode();
    const stopWarming = await this.serviceProxy?.warmLogin();
    try { await this.launchGame(code); }
    finally { stopWarming?.(); }
  }

  async launchGame(code) {
    const logDir = path.join(this.config.logs, stamp().replace(/[:.]/g, '-'));
    fs.mkdirSync(logDir, { recursive: true });
    const env = { ...process.env, DPREFIX: this.config.prefix, SATURN_LOG_DIR: logDir, SATURN_HOST_ARGS: '', SATURN_RUN_SECONDS: '86400',
      SATURNFN_SERVICE_URL: this.serviceProxy?.url ?? this.config.server, SATURN_GAME_ROOT: this.config.gameRoot, SATURN_HOST_DIR: this.config.hostDir,
      SATURN_DIRECT_CALLS_FLAG: darwinPath(this.directCallsFlag),
      SATURN_PERFORMANCE_CVARS: Object.entries(SERVER_CVARS).map(([name, value]) => `${name}=${value}`).join('\n'),
      SATURN_AUTH_ARGS: `-AUTH_LOGIN=unused -AUTH_PASSWORD=${code} -AUTH_TYPE=exchangecode` };
    // Neither the previous game's menu nor its direct-call activation applies to the new process.
    fs.rmSync(this.gameLog(), { force: true });
    fs.rmSync(this.directCallsFlag, { force: true });
    const child = spawn(path.join(this.config.hostDir, 'run-headless-client.sh'), [], { env, stdio: 'ignore', detached: true });
    const game = { child, logDir, exited: false, pid: null, matches: 0 };
    child.once('exit', () => { game.exited = true; });
    this.game = game;
    const clientLog = path.join(logDir, 'client.log'), gameLog = this.gameLog();
    await this.waitFor(() => { try { return fs.readFileSync(gameLog, 'utf8').includes('LoadMap(/Game/Maps/Frontend)'); } catch { return false; } },
      300, 'menu principal');
    game.pid = await this.waitFor(() => this.findGame(clientLog), 60, 'processus du jeu');
    log(`Fortnite au menu (PID Darwin ${game.pid.darwin}).`);
    await this.search();
  }

  /** MacReflectProbe under Darling, against this slot's game. */
  probe(command) {
    const { darwin } = this.game.pid;
    const words = ['darling', 'shell', 'env', 'SATURN_NO_REMOTE_THREAD_SUSPEND=1', `SATURN_LINUX_TARGET_PID=${darwin}`,
      darwinPath(path.join(this.config.hostDir, 'MacReflectProbe')), String(darwin), command];
    const result = spawnSync('script', ['-q', '-e', '-c', darlingCommand(words), '/dev/null'],
      { env: { ...process.env, DPREFIX: this.config.prefix }, encoding: 'utf8', timeout: 120000 });
    return `${result.stdout ?? ''}${result.stderr ?? ''}`;
  }

  /** The UI state the game last entered (its log's "UI State changing … to [UI.State.…]"). */
  uiState() {
    let text = '';
    try { text = fs.readFileSync(this.gameLog(), 'utf8'); } catch { return null; }
    const states = [...text.matchAll(/UI State changing from \[[^\]]*\] to \[([^\]]+)\]/g)];
    return states.length ? states.at(-1)[1] : null;
  }

  /** Whether the game gave up its automatic login (a request timed out) and shows the manual sign-in screen. */
  loginFailed() {
    try { return fs.readFileSync(this.gameLog(), 'utf8').includes('Could not auto-login'); } catch { return false; }
  }

  /** Whether the game focused a confirmation window after its login. */
  dialogShown() {
    try { return fs.readFileSync(this.gameLog(), 'utf8').includes('leaf-most node [ConfirmationWindow_ConfirmationWidget]'); } catch { return false; }
  }

  /** Presses the confirmation window's decline button (the "Find Best Settings?" question of a new account). */
  declineDialog() {
    const window = transientPath(this.probe('instances:ConfirmationWindow_C'), '.ConfirmationWindow_ConfirmationWidget');
    const button = window && this.probe(`live:${window}:DeclineButton`).match(/\(ConfirmationButton_C (\/Engine\/Transient\.\S+?)\)/)?.[1];
    if (!button) return false;
    const pressed = /called=1/.test(this.probe(`invoke:${button}:HandleButtonClicked`));
    log(pressed ? 'Question « Find Best Settings? » : non.' : 'La question de la première connexion n’a pas pu être fermée.');
    return pressed;
  }

  /** A previous game's preload can retain the slot for 10 minutes and take up to one more minute to cancel. */
  async waitForSearchSlot() {
    let logged = false;
    await this.waitFor(async () => {
      if (this.match) return true;
      let reason;
      try {
        if (await this.api.matchmakingState() === 'idle') return true;
        reason = 'Session précédente encore active sur le VPS';
      } catch (error) { reason = `État du matchmaking indisponible (${error.message})`; }
      if (!logged) { log(`${reason}. Recherche dès que le créneau est libre.`); logged = true; }
      return false;
    }, 12 * 60, 'libération du créneau de matchmaking', 5000);
  }

  /** Battle Royale's tile, then Play: the game opens its matchmaking ticket, and the VPS parks it. A probe call made while the
   *  game thread is busy (login, loading) can leave the game frozen: each step waits for the UI state that follows it. */
  async search() {
    const game = this.game;
    const lobby = 'UI.State.Athena.Frontend';
    let answered = false;
    const state = await this.waitFor(() => {
      const current = this.uiState();
      if (current === lobby || current === 'UI.State.Startup.SubgameSelect') return current;
      // A new account's first login asks "Find Best Settings?": the server keeps its settings, no hardware benchmark.
      if (!answered && this.dialogShown()) { answered = this.declineDialog(); }
      // The one-time code is spent: a game that fell back to its sign-in screen never gets further. Start a fresh one.
      if (this.loginFailed()) throw new Error('connexion automatique refusée (écran de connexion)');
      return null;
    }, 300, 'écran de choix du jeu');
    if (state !== lobby) {
      await sleep(5000);
      const tile = transientPath(this.probe('instances:FortSubgameTile'), '.SubgameTile_BattleRoyale');
      if (!tile) throw new Error('la tuile Battle Royale est introuvable');
      this.probe(`invoke:${tile}:HandleButtonClicked`);
      await this.waitFor(() => this.uiState() === lobby, 180, 'lobby Battle Royale');
    }
    await sleep(10000);
    let last = '', clicked = false, accepted = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      await this.waitForSearchSlot();
      if (this.game !== game || game.exited) throw new Error('Fortnite s’est arrêté pendant la recherche de partie');
      if (this.match) { accepted = this.match; break; }
      const listing = this.probe('instances:AthenaMatchmakingPlayButton_C'), button = transientPath(listing, '.Button_Play');
      last = button ? this.probe(`invoke:${button}:HandleButtonClicked`) : listing;
      if (!button || !/called=1/.test(last)) { await sleep(15000); continue; }
      if (!clicked) {
        clicked = true;
        try { fs.writeFileSync(this.directCallsFlag, ''); }
        catch (error) { log(`Activation des appels directs impossible : ${error.message}`); }
        // Waiting for a match, the menu needs no 30 frames a second; the host restores them when it attaches.
        if (/executed=1/.test(this.probe(`console:t.MaxFPS ${WAITING_MAX_FPS}`))) log(`Menu à ${WAITING_MAX_FPS} images/s en attente.`);
      }
      try {
        // The button reports that Fortnite ran its handler. Only the VPS can confirm that it issued a preload.
        accepted = await this.waitFor(() => this.match, 60, 'confirmation de la recherche par le VPS');
        break;
      } catch (error) {
        if (this.game !== game || game.exited) throw error;
        log('Recherche sans confirmation du VPS. Nouvelle tentative quand le créneau sera libre.');
      }
    }
    if (accepted) { log('Recherche acceptée par le VPS pour une partie LateGame.'); return; }
    if (clicked) throw new Error('le VPS n’a accepté aucune recherche de partie');
    // What the probe last said, for the journal: the diagnosis of a game that never shows its lobby.
    log(`Sonde : ${last.split('\n').map(line => line.trim()).filter(Boolean).slice(-4).join(' | ').slice(0, 600)}`);
    throw new Error('le bouton Jouer est introuvable');
  }

  stopGame() {
    const game = this.game;
    this.game = null;
    if (!game) return;
    spawnSync('sh', ['-c', darlingCommand(['darling', 'shutdown'])], { env: { ...process.env, DPREFIX: this.config.prefix }, timeout: 30000, stdio: 'ignore' });
    try { process.kill(-game.child.pid, 'SIGTERM'); } catch { /* already gone */ }
  }

  /** Stops whatever runs, then starts a new game; failures retry after a growing pause. */
  scheduleRestart(reason) {
    this.restart = this.restart.then(() => this.freshGame(reason));
  }

  async freshGame(reason) {
    if (reason) log(`Redémarrage du jeu : ${reason}.`);
    this.stopGame();
    for (let attempt = 1; ; attempt++) {
      try { await this.startGame(); return; }
      catch (error) { log(`Démarrage impossible (essai ${attempt}) : ${error.message}`); this.stopGame(); await sleep(Math.min(300000, 15000 * attempt)); }
    }
  }

  /** After a match: the same game back at its menu, searching again, when its host left it cleanly; otherwise a fresh game. */
  scheduleNextSearch(reason, reusable) {
    this.restart = this.restart.then(async () => {
      // A VPS that restarted since the game signed in no longer knows its session: the game's server then refuses every
      // player's encryption ("Unable to get user or session"). Only a fresh sign-in fixes that.
      if (this.game?.vpsLost) { await this.freshGame('le VPS a redémarré depuis la connexion du jeu'); return; }
      if (reusable && process.env.SATURN_REUSE_GAME !== '0') {
        const started = Date.now();
        try {
          await this.returnToMenu();
          await this.search();
          log(`Même jeu (partie ${this.game.matches + 1}), de nouveau en recherche ${Math.round((Date.now() - started) / 1000)} s après la fin.`);
          return;
        } catch (error) { log(`Retour au menu impossible : ${error.message}.`); }
      }
      await this.freshGame(reason);
    });
  }

  /** The game's resident memory in bytes (Linux /proc), or null. */
  gameMemory() {
    try { return Number(fs.readFileSync(`/proc/${this.game.pid.linux}/status`, 'utf8').match(/^VmRSS:\s+(\d+) kB/m)?.[1] ?? NaN) * 1024 || null; }
    catch { return null; }
  }

  /** The game's log from byte `offset` on (at most its last 64 MB). */
  gameLogSince(offset) {
    let fd;
    try {
      fd = fs.openSync(this.gameLog(), 'r');
      const size = fs.fstatSync(fd).size, start = Math.max(offset, size - 64 * 1024 * 1024);
      if (size <= start) return '';
      const buffer = Buffer.alloc(size - start);
      fs.readSync(fd, buffer, 0, buffer.length, start);
      return buffer.toString('utf8');
    } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
  }

  /** Apollo (or a half-loaded preload) back to the menu, through the engine's own disconnect: the game loads its front end
   *  and enters the Battle Royale lobby again. The host has left: nothing else drives the game thread meanwhile. */
  async returnToMenu() {
    const game = this.game;
    if (!game?.pid || game.exited) throw new Error('le jeu s’est arrêté');
    game.matches++;
    if (game.matches >= MAX_GAME_MATCHES) throw new Error(`${game.matches} parties sur ce jeu`);
    const memory = this.gameMemory();
    if (memory !== null && memory > MAX_REUSED_GAME_RSS_BYTES) throw new Error(`le jeu occupe ${Math.round(memory / 1024 ** 2)} Mo`);
    let offset = 0;
    try { offset = fs.statSync(this.gameLog()).size; } catch { /* no log yet */ }
    // A call that was in flight when the host restored its hooks returns through the host's code arena, which the probe
    // clears when it attaches: let it finish.
    await sleep(2000);
    // Fortnite's own way back (the player controller's ClientReturnToMainMenu, which also leaves the session), else the engine's
    // disconnect. The host may still be letting go of the game thread: a few tries.
    let answer = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await sleep(5000);
      answer = this.probe('return-to-menu');
      if (/requested=1/.test(answer)) break;
      answer = this.probe('console:disconnect');
      if (/executed=1/.test(answer)) break;
    }
    if (!/requested=1|executed=1/.test(answer))
      throw new Error(`retour au menu refusé (${answer.split('\n').map(line => line.trim()).filter(Boolean).slice(-3).join(' | ').slice(0, 300)})`);
    // A game that does not get there in time costs a fresh one anyway: give up early.
    await this.waitFor(() => FRONTEND_LOADED.test(this.gameLogSince(offset)), 90, 'menu après la partie');
    await this.waitFor(() => LOBBY_ENTERED.test(this.gameLogSince(offset)), 120, 'lobby après la partie');
  }

  async runMatch(event) {
    const { job, mode, nativeConfig, multiplayer } = event;
    if (this.match) { log(`Partie ${job.slice(0, 8)} refusée : une partie tourne déjà sur ce serveur.`); await this.api.report(job, { state: 'ended', error: 'Serveur déjà occupé.' }); return; }
    const abort = new AbortController(), match = { job, abort };
    this.match = match;
    const report = value => void this.api.report(job, value);
    // A host that exited cleanly (or on our SIGTERM) has restored the game's hooks: its game can go back to the menu.
    let relay = null, ended = false, hostCode = null, hostAborted = false;
    // The VPS hears 'ended' before the relay closes: a relay cut first would end the match in error for every player.
    let endReport = null;
    const end = error => { if (!ended) { ended = true; endReport = this.api.report(job, { state: 'ended', ...(error ? { error } : {}) }).catch(() => {}); } };
    try {
      if (!MODES.includes(mode) || multiplayer?.role !== 'host' || !multiplayer.relay) throw new Error('partie demandée invalide');
      validateNativeConfig(nativeConfig, mode);
      if (!this.game?.pid || this.game.exited) throw new Error('le jeu du serveur n’est pas prêt');
      const rosterArguments = this.rosterArguments(multiplayer);
      relay = await this.openRelay(multiplayer.relay, abort.signal);
      relay.closed.then(() => { if (!abort.signal.aborted) { report({ state: 'failed', error: 'Le relais de la partie a été coupé.' }); abort.abort(); } });
      const args = [...darwinHostArguments(nativeArguments(nativeConfig, mode, this.game.pid.darwin, { folder: this.config.work }), this.config.gameRoot, this.config.mapPath),
        ...this.serverHostArguments(), ...rosterArguments];
      log(`Partie ${mode} : hôte lancé pour ${nativeConfig.lategame?.players?.length ?? '?'} joueurs.`);
      const code = await this.spawnHost(job, args, abort, report);
      hostCode = code; hostAborted = abort.signal.aborted;
      end(code === 0 || abort.signal.aborted ? null : `L’hôte du serveur s’est arrêté (${code}).`);
    } catch (error) {
      log(`Partie ${job.slice(0, 8)} : ${error.message}`);
      report({ state: 'failed', error: `Serveur de partie : ${error.message}`.slice(0, 300) });
      end();
    } finally {
      if (endReport) await Promise.race([endReport, sleep(END_REPORT_WAIT_MS)]);
      abort.abort(); relay?.close(); match.relay?.close();
      this.match = null;
      // A match leaves the game in Apollo: back to its menu when its host left cleanly, otherwise a fresh game.
      this.scheduleNextSearch('fin de partie', hostCode === null || hostCode === 0 || hostAborted);
    }
  }

  /** The match's relay, as its host (peer 0), to this slot's game port. */
  openRelay(relay, signal) { return openHostRelay(relay, this.config.port, signal, { direct: this.config.direct, log }); }

  /** What every host of this server gets: lobby-managed, dedicated, its port, the frame profile on request, the full frame rate. */
  serverHostArguments() {
    return ['--lobby-managed', '--dedicated', '--listen-port', String(this.config.port),
      // Unreal's CSV frame profile of the match, only when asked: its writes cost frames.
      ...(process.env.SATURN_CSV_PROFILE === '1' ? ['--csv-profile'] : []),
      // How hits are checked against where their target was: off, observe (the host's default: counted only) or enforce.
      ...(['off', 'observe', 'enforce'].includes(process.env.SATURN_LAG_COMPENSATION) ? ['--lag-compensation', process.env.SATURN_LAG_COMPENSATION] : []),
      // Restore the startup rate for travel. The native host applies LateGame's rate in the match world.
      '--client-cvar', `t.MaxFPS=${SERVER_CVARS['t.MaxFPS']}`];
  }

  /** FortExternalServer attached to this slot's game for `job`, its events reported to the VPS. Resolves with its exit code. */
  spawnHost(job, args, abort, report) {
    // SATURN_HOST_JOB marks the host's own process (hostPids): Darling processes are Linux processes with a readable environment.
    const command = darlingCommand(['darling', 'shell', 'env', 'SATURN_NO_REMOTE_THREAD_SUSPEND=1', `SATURN_LINUX_TARGET_PID=${this.game.pid.darwin}`,
      `SATURN_HOST_JOB=${job}`, darwinPath(path.join(this.config.hostDir, 'FortExternalServer')), ...args]);
    const hostLog = fs.openSync(path.join(this.game.logDir, `host-${job.slice(0, 8)}.log`), 'a');
    const host = spawn('script', ['-q', '-e', '-c', command, '/dev/null'], { env: { ...process.env, DPREFIX: this.config.prefix }, stdio: ['ignore', 'pipe', hostLog] });
    this.readHostEvents(host, hostLog, report);
    // SIGTERM to the host itself: it restores the game's hooks, then exits. A SIGTERM to `script` kills its shell at once,
    // which left the game calling into the stubs of a dead host (the next probe then zeroed them under it). The session is
    // only the fallback for a host that does not exit after its own stop.
    abort.signal.addEventListener('abort', () => {
      const pids = this.hostPids(job);
      for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch { /* exited */ } }
      const fallback = setTimeout(() => { try { host.kill('SIGTERM'); } catch { /* exited */ } }, pids.length ? 60000 : 0);
      fallback.unref?.();
      host.once('exit', () => clearTimeout(fallback));
    }, { once: true });
    return new Promise(resolve => host.once('exit', code => { try { fs.closeSync(hostLog); } catch { /* closed */ } resolve(code); }));
  }

  /** The Linux PIDs of this slot's host for `job` (none outside Linux). */
  readHostEvents(host, hostLog, report) {
    let pending = '';
    host.stdout.on('data', chunk => {
      pending += chunk.toString('utf8');
      if (pending.length > 1048576) pending = pending.slice(-65536);
      const lines = pending.split('\n'); pending = lines.pop();
      for (const raw of lines) {
        const line = raw.replace(/\r$/, '');
        if (!line.startsWith(EVENT + '{"state":"replay"')) fs.writeSync(hostLog, raw + '\n');
        if (!line.startsWith(EVENT)) continue;
        try {
          const value = JSON.parse(line.slice(EVENT.length));
          if (value.state === 'lategame') { const checked = lateGameEvent(value); if (checked) report(checked); }
          else if (value.state === 'replay') { const frame = replayEvent(value); if (frame) report(frame); }
          else if (value.state === 'quests') { const checked = questsEvent(value); if (checked) report(checked); }
          else if (value.state === 'anticheat') { const checked = anticheatEvent(value); if (checked) report(checked); }
          else if (STEPS.has(value.state)) report({ state: value.state,
            ...(/^[a-f0-9]{64}$/.test(value.planHash ?? '') ? { planHash: value.planHash } : {}), ...(typeof value.error === 'string' ? { error: value.error.slice(0, 300) } : {}) });
        } catch { /* not an event */ }
      }
    });
  }

  hostPids(job) {
    const marker = `SATURN_HOST_JOB=${job}`, pids = [];
    let entries = [];
    try { entries = fs.readdirSync('/proc'); } catch { return pids; }
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        if (!fs.readFileSync(`/proc/${entry}/cmdline`, 'latin1').includes('FortExternalServer')) continue;
        if (fs.readFileSync(`/proc/${entry}/environ`, 'latin1').split('\0').includes(marker)) pids.push(Number(entry));
      } catch { /* gone, or not this user's */ }
    }
    return pids;
  }

  /** While parked, the VPS has this server's game join its own session: the host loads the map and the warmup island now, and
   *  the match it is given later starts in seconds (match.start then only hands it the match's arguments). */
  async startPreload(event) {
    const { job } = event;
    if (this.match) { void this.api.report(job, { state: 'ended', error: 'Serveur déjà occupé.' }); return; }
    const abort = new AbortController(), file = path.join(this.config.work, PRELOAD_FILE);
    const match = { job, abort, preload: { file, delivered: false } };
    this.match = match;
    const report = value => void this.api.report(job, value);
    let ended = false, hostCode = null, hostAborted = false;
    // The VPS hears 'ended' before the relay closes: a relay cut first would end the match in error for every player.
    let endReport = null;
    const end = error => { if (!ended) { ended = true; endReport = this.api.report(job, { state: 'ended', ...(error ? { error } : {}) }).catch(() => {}); } };
    try {
      if (!this.game?.pid || this.game.exited) throw new Error('le jeu du serveur n’est pas prêt');
      const reserved = Array.isArray(event.reservedPlayers) ? event.reservedPlayers.filter(id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)) : [];
      if (!reserved.length) throw new Error('préchargement sans compte réservé');
      fs.rmSync(file, { force: true });
      const args = [...darwinHostArguments(['--attach', '--playlist', 'solo', '--bots', '0', '--build-root', this.config.gameRoot,
        '--expected-pid', String(this.game.pid.darwin), ...reserved.flatMap(id => ['--reserved-player', id])], this.config.gameRoot, this.config.mapPath),
        ...this.serverHostArguments(), '--preload', (this.config.mapPath ?? darwinPath)(file)];
      log(`Préchargement ${job.slice(0, 8)} : la carte se charge avant la partie.`);
      const code = await this.spawnHost(job, args, abort, report);
      hostCode = code; hostAborted = abort.signal.aborted;
      end(code === 0 || abort.signal.aborted ? null : `L’hôte du serveur s’est arrêté (${code}).`);
    } catch (error) {
      log(`Préchargement ${job.slice(0, 8)} : ${error.message}`);
      report({ state: 'failed', error: `Serveur de partie : ${error.message}`.slice(0, 300) });
      end();
    } finally {
      if (endReport) await Promise.race([endReport, sleep(END_REPORT_WAIT_MS)]);
      abort.abort(); match.relay?.close();
      fs.rmSync(file, { force: true });
      this.match = null;
      this.scheduleNextSearch('fin de partie', hostCode === null || hostCode === 0 || hostAborted);
    }
  }

  /** The match of a preloaded host: its relay, then its arguments, which the waiting host reads. */
  async deliverPreloadedMatch(event) {
    const match = this.match, { job, mode, nativeConfig, multiplayer } = event;
    if (!match?.preload || match.job !== job || match.preload.delivered) return;
    match.preload.delivered = true;
    const report = value => void this.api.report(job, value);
    try {
      if (!MODES.includes(mode) || multiplayer?.role !== 'host' || !multiplayer.relay) throw new Error('partie demandée invalide');
      validateNativeConfig(nativeConfig, mode);
      // Before anything waits: a roster can follow this match.start at once.
      const rosterArguments = this.rosterArguments(multiplayer);
      match.relay = await this.openRelay(multiplayer.relay, match.abort.signal);
      match.relay.closed.then(() => { if (!match.abort.signal.aborted) { report({ state: 'failed', error: 'Le relais de la partie a été coupé.' }); match.abort.abort(); } });
      const args = [...darwinHostArguments(nativeArguments(nativeConfig, mode, this.game.pid.darwin, { folder: this.config.work }), this.config.gameRoot, this.config.mapPath), ...rosterArguments];
      const temporary = `${match.preload.file}.tmp`;
      fs.writeFileSync(temporary, `${args.join('\n')}\n`, { mode: 0o600 });
      fs.renameSync(temporary, match.preload.file);
      log(`Partie ${mode} : arguments remis à l’hôte préchargé pour ${nativeConfig.lategame?.players?.length ?? '?'} joueurs.`);
      report({ state: 'ready' });
    } catch (error) {
      log(`Partie ${job.slice(0, 8)} : ${error.message}`);
      report({ state: 'failed', error: `Serveur de partie : ${error.message}`.slice(0, 300) });
      match.abort.abort();
    }
  }

  /** A match that takes players until its bus leaves: where its host reads them. Drops the previous match's updates. */
  rosterArguments(multiplayer) {
    const file = path.join(this.config.work, ROSTER_FILE);
    fs.rmSync(file, { force: true });
    fs.rmSync(path.join(this.config.work, ROSTER_FOLDER), { recursive: true, force: true });
    this.match.rosters = multiplayer.lateJoins === true ? 0 : null;
    return multiplayer.lateJoins === true ? ['--roster-updates', (this.config.mapPath ?? darwinPath)(file)] : [];
  }

  /** The match's players now (match.roster), for its waiting host. */
  deliverRoster({ job, mode, closed, nativeConfig }) {
    const match = this.match;
    if (!match || match.job !== job || !Number.isInteger(match.rosters) || match.abort.signal.aborted) return;
    try {
      validateNativeConfig(nativeConfig, mode);
      const update = match.rosters + 1, folder = path.join(this.config.work, ROSTER_FOLDER, String(update)), file = path.join(this.config.work, ROSTER_FILE);
      const args = darwinHostArguments(nativeArguments(nativeConfig, mode, this.game.pid.darwin, { folder }), this.config.gameRoot, this.config.mapPath);
      fs.writeFileSync(`${file}.tmp`, `${update} ${closed === true ? 'closed' : 'open'}\n${args.join('\n')}\n`, { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
      match.rosters = update;
      log(`Partie ${mode} : ${nativeConfig.lategame?.players?.length ?? '?'} joueurs${closed === true ? ', entrées fermées' : ''}.`);
    } catch (error) { log(`Partie ${job.slice(0, 8)} : liste des joueurs refusée (${error.message}).`); }
  }

  cancel(job) {
    if (this.match?.job === job) { log('Partie annulée par le VPS.'); this.match.abort.abort(); }
    else void this.api.report(job, { state: 'ended' });
  }

  async checkPreloadOnReconnect() {
    const match = this.match;
    if (!match?.preload || match.preload.checking) return;
    const { preload, abort } = match;
    const shouldCheck = () => this.match === match && !preload.delivered && !abort.signal.aborted;
    preload.checking = true;
    try {
      for (let delay = 1000; shouldCheck(); delay = Math.min(delay * 2, 30000)) {
        try {
          // Hello also omits a valid parked job. The account's matchmaking state tells those apart.
          if (await this.api.matchmakingState(abort.signal) === 'idle' && shouldCheck()) {
            log('Le VPS a perdu la session préchargée. Nouvelle recherche de partie.');
            // The game's sign-in went with it: a reused game's server refuses every player ("Unable to get user or session").
            if (this.game) this.game.vpsLost = true;
            abort.abort();
          }
          return;
        } catch (error) {
          if (!shouldCheck()) return;
          log(`Vérification du préchargement impossible (${error.message}), nouvel essai.`);
          await sleep(delay);
        }
      }
    } finally { preload.checking = false; }
  }

  async listen() {
    let backoff = 1000;
    for (;;) {
      let connected = false;
      try {
        if (!this.api.token) await this.api.login();
        const response = await fetch(`${this.config.server}/v1/launcher/events`, { redirect: 'error',
          headers: this.api.headers({ Accept: 'text/event-stream', 'X-SaturnFN-Match-Config': '1', 'X-SaturnFN-Multiplayer': '1',
            'X-SaturnFN-Host-Reassignment': '1', 'X-SaturnFN-Arena': '1', 'X-SaturnFN-LateGame': '1', 'X-SaturnFN-LateGame-Duo': '1', 'X-SaturnFN-Relay-Peers': String(MAX_RELAY_PEER),
            'X-SaturnFN-Preload': '1', 'X-SaturnFN-Late-Join': '1' }) });
        if (response.status === 401) { this.api.token = null; throw new Error('session expirée'); }
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        backoff = 1000;
        log('Flux du VPS connecté.');
        connected = true;
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          if (buffer.length > 4 * 1024 * 1024) throw new Error('flux trop gros');
          let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const data = buffer.slice(0, end).split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
            buffer = buffer.slice(end + 2);
            if (data) { try { this.handle(JSON.parse(data)); } catch { /* one bad event never ends the stream */ } }
          }
        }
        throw new Error('flux fermé');
      } catch (error) {
        log(`Flux du VPS : ${error.message}`);
        // The VPS restarted or the link dropped: the game's sign-in may be gone, so its next search starts a fresh game.
        if (connected && this.game) this.game.vpsLost = true;
        await sleep(backoff); backoff = Math.min(backoff * 2, 30000);
      }
    }
  }

  handle(event) {
    if (event?.type === 'hello') {
      if (event.job === null) return this.checkPreloadOnReconnect();
      if (typeof event.job === 'string' && event.job !== this.match?.job)
        void this.api.report(event.job, { state: 'ended', error: 'Le serveur de parties a redémarré.' });
    } else if (event?.type === 'match.preload' && typeof event.job === 'string') void this.startPreload(event);
    else if (event?.type === 'match.start' && typeof event.job === 'string')
      void (this.match?.preload && this.match.job === event.job ? this.deliverPreloadedMatch(event) : this.runMatch(event));
    else if (event?.type === 'match.roster' && typeof event.job === 'string') this.deliverRoster(event);
    else if (event?.type === 'match.cancel' && typeof event.job === 'string') this.cancel(event.job);
  }

  async run() {
    await this.api.login();
    log(`Serveur ${this.config.slot} connecté (${this.config.username}).`);
    if (this.config.server.startsWith('https:')) {
      this.serviceProxy = await startServiceProxy(this.config.server, 3570 + this.config.slot);
      log(`Relais local du jeu : ${this.serviceProxy.url} → ${this.config.server}`);
    }
    let stopping = false;
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      this.match?.abort.abort(); this.stopGame();
      const left = await reapUnitProcesses();
      if (left.length) log(`Arrêt : ${left.length} processus du créneau ne se sont pas arrêtés (${left.slice(0, 8).join(', ')}).`);
      process.exit(0);
    });
    // `kill -USR2 <agent>`: ends this slot's match or preload as a VPS cancellation does (its game then goes back to the menu).
    process.on('SIGUSR2', () => { if (this.match) { log('Partie arrêtée à la demande (SIGUSR2).'); this.match.abort.abort(); } });
    // A crash or a past stop can leave the previous game's processes in this unit: they would share its Darling prefix.
    const left = unitProcesses();
    if (left.length) { log(`${left.length} processus d’un lancement précédent arrêtés.`); await reapUnitProcesses(); }
    void this.listen();
    this.scheduleRestart(null);
  }
}

if (require.main === module) {
  let config;
  try { config = readConfig(); } catch (error) { console.error(error.message); process.exit(2); }
  new Slot(config).run().catch(error => { console.error(`Arrêt : ${error.message}`); process.exit(1); });
}

module.exports = { SERVER_CVARS, readConfig, startServiceProxy, darwinHostArguments, darwinPath, quote, darlingCommand, transientPath, openHostRelay, isPublicIPv4, Slot };
