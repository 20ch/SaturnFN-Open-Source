'use strict';
// The match host for one match the SaturnFN server asked for (Server/Multiplayer/matchmaking.js). The launcher runs this script when
// its /v1/launcher/events stream says match.start, writes the server-prepared job on its standard input, reads the host's steps
// (FORT_LOBBY_EVENT lines) on its standard output and sends them to the server; SIGTERM stops the host. The match itself still runs
// in this Mac's Fortnite, driven by Binaries/Mac/FortExternalServer.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { project, saved } = require('../Lobby/paths');
const { MODES, isLateGame, nativeArguments, validateNativeConfig, configurationFiles, guestLateGameArguments } = require('./native-config');
const { performanceHostArguments } = require('../Lobby/performance');
const { capLog } = require('../Lobby/runtime');

const EVENT = 'FORT_LOBBY_EVENT ';
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

class HostError extends Error {}

// Observations from the host only. The VPS verifies every value and binds the accounts to the roster.
function replayEvent({ at, rows }) {
  if (!Number.isSafeInteger(at) || at < 0 || !Array.isArray(rows) || !rows.length || rows.length > 60 ||
      !rows.every(row => Array.isArray(row) && row.length === 11 && typeof row[0] === 'string' &&
        /^[a-f0-9]{32}$/.test(row[0]) && row.slice(1).every(Number.isSafeInteger))) return null;
  return { state: 'replay', at, rows };
}

/** A detection of the native anti-cheat (FortAntiCheat), in the shape the server takes; null for anything else. The server decides what
 *  each check means, so a new check needs no launcher or script update. */
function anticheatEvent(value) {
  if (!/^[a-f0-9]{32}$/.test(value?.account ?? '') || !/^[a-z_]{2,24}$/.test(value.check ?? '') || !['cheat', 'suspect'].includes(value.verdict)) return null;
  const evidence = {};
  if (value.evidence && typeof value.evidence === 'object' && !Array.isArray(value.evidence))
    for (const [key, number] of Object.entries(value.evidence).slice(0, 12))
      if (/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key) && typeof number === 'number' && Number.isFinite(number)) evidence[key] = number;
  const detail = typeof value.detail === 'string' ? value.detail.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200) : '';
  return { state: 'anticheat', account: value.account, check: value.check, verdict: value.verdict, ...(detail ? { detail } : {}), evidence };
}

/** A LateGame table, checked by lategame-config.js. The engine players install has neither that file nor a native host that
 *  prints one, so there a table is never reported. */
function lateGameEvent(value) {
  try { return require('./lategame-config').lateGameEvent(value); }
  catch (error) { if (error?.code === 'MODULE_NOT_FOUND') return null; throw error; }
}

/** The host player's cumulative per-objective quest counts (FGameServerHost::ReportQuests); null for anything else. The server
 *  decides what each objective is worth. */
function questsEvent(value) {
  const objectives = value?.objectives;
  if (!objectives || typeof objectives !== 'object' || Array.isArray(objectives)) return null;
  const entries = Object.entries(objectives);
  if (!entries.length || entries.length > 128 || entries.some(([name, count]) => !/^[a-z0-9_]{1,96}$/.test(name) ||
      !Number.isInteger(count) || count < 0 || count > 1000000)) return null;
  return { state: 'quests', objectives: Object.fromEntries(entries) };
}

/** Two-Mac test (docs/test-deux-macs.md): Saved/Lobby/multiplayer-test.json, written by the repo launcher's settings.
 *  { "role": "host", "guests": 1 } hosts as usual and holds the warmup for the guests; { "role": "guest", "host": "192.168.1.20" }
 *  joins that Mac's match instead of starting a host here. Absent or invalid: solo, as always. */
function readTestMode(folder = saved) {
  let value;
  try { value = JSON.parse(fs.readFileSync(path.join(folder, 'multiplayer-test.json'), 'utf8')); } catch { return null; }
  if (value?.role === 'host') return { role: 'host', guests: Number.isInteger(value.guests) && value.guests >= 1 && value.guests <= 15 ? value.guests : 1 };
  const host = typeof value?.host === 'string' ? value.host.trim() : '';
  // This Mac's own address would only reach a match nobody hosts here.
  if (value?.role === 'guest' && (IPV4.test(host) || (HOSTNAME.test(host) && !/^[\d.]+$/.test(host))) && !/^127\./.test(host) && host.toLowerCase() !== 'localhost')
    return { role: 'guest', host };
  return null;
}
/** What a lobby adds to the host's arguments: lobby mode, and for a two-Mac test the humans the warmup waits for (host included). */
function lobbyHostArguments(test) {
  return ['--lobby-managed', ...(test?.role === 'host' ? ['--expect-humans', String(test.maxPlayers ?? 1 + test.guests)] : [])];
}

/** A VPS assignment takes precedence over the local developer test settings. The relay uses its own loopback UDP port. */
function multiplayerAssignment(value, limit = 16) {
  if (!value || typeof value !== 'object' || !['host', 'guest'].includes(value.role) ||
      !Number.isInteger(value.maxPlayers) || value.maxPlayers < 1 || value.maxPlayers > limit ||
      (value.port !== undefined && (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535)))
    throw new HostError('Configuration multijoueur SaturnFN invalide : relance le launcher.');
  if (value.role === 'host') {
    if (value.port !== undefined && value.port !== 7777) throw new HostError('Port de partie SaturnFN invalide.');
    return { role: 'host', maxPlayers: value.maxPlayers };
  }
  // Automatic games only join the endpoint opened by this launcher's authenticated relay.
  // Hostnames, LAN/public addresses and the native host port belong to no guest relay.
  if (value.host !== '127.0.0.1' || !Number.isInteger(value.port) || value.port === 7777 ||
      value.relay?.role !== 'guest' || !Number.isInteger(value.relay.peerId) || value.relay.peerId < 1 || value.relay.peerId > 99)
    throw new HostError('Adresse de partie SaturnFN invalide.');
  // dedicatedHost: a SaturnFN match server (Linux) hosts the match; its own anti-cheat and table are the ones that count.
  return { role: 'guest', host: value.host, port: value.port, maxPlayers: value.maxPlayers, dedicatedHost: value.dedicatedHost === true };
}

/** The Fortnite this Mac's launcher started (Tools/Lobby/launch.js client-pid.json), with the match engine loaded. */
function checkClient({ folder = saved, root = project, alive = pid => process.kill(pid, 0) } = {}) {
  let client;
  try { client = JSON.parse(fs.readFileSync(path.join(folder, 'client-pid.json'), 'utf8')); }
  catch { throw new HostError('Relance le jeu pour activer les parties du lobby.'); }
  const executable = path.join(folder, 'Runtime/FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping');
  const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'Binaries/Mac/LocalServiceRedirect.dylib'))).digest('hex');
  if (!Number.isInteger(client.pid) || client.pid <= 0 || client.executable !== executable || client.experimentalMatch !== true || client.libraryDigest !== digest)
    throw new HostError('Quitte Fortnite et relance le jeu pour charger le moteur de parties actuel.');
  try { alive(client.pid); } catch { throw new HostError('Fortnite est fermé ou inaccessible.'); }
  return client;
}

/** A guest without an observer: ready at once, ended when its Fortnite closes or the match is cancelled. Resolves with 0. */
function followGuestClient({ pid, address, port, emit, signal, alive, guestPollMs }) {
  if (signal?.aborted) { emit({ state: 'ended' }); return Promise.resolve(0); }
  emit({ state: 'ready', address, port });
  return new Promise(resolve => {
    const end = () => {
      clearInterval(timer); signal?.removeEventListener('abort', end);
      emit({ state: 'ended' }); resolve(0);
    };
    const timer = setInterval(() => { try { alive(pid); } catch { end(); } }, guestPollMs);
    signal?.addEventListener('abort', end, { once: true });
  });
}

/** Runs the host for `job` ({ mode, nativeConfig } from the server). `emit` gets each step or cumulative rewards ({ state, kills, victory, xp }); resolves with the
 *  exit code. `signal` stops the host (SIGTERM: its native hooks are restored; never SIGKILL an attached host). */
async function runHost(job, { emit, signal, folder = saved, root = project, spawnHost, client = () => checkClient({ folder, root }),
  prebuilt = process.env.FORT_PREBUILT === '1', alive = pid => process.kill(pid, 0), guestPollMs = 1000 } = {}) {
  const fail = message => { emit({ state: 'failed', error: message }); emit({ state: 'ended' }); return 1; };
  if (!MODES.includes(job?.mode)) return fail('Partie demandée invalide.');
  let test;
  try { test = job.multiplayer === undefined ? readTestMode(folder) : multiplayerAssignment(job.multiplayer, isLateGame(job.mode) ? 60 : 16); }
  catch (error) { return fail(error.message); }
  // A SaturnFN match server's guest uses no match configuration (followGuestClient below): the engine players install, which
  // cannot read a LateGame plan (lategame-config.js), has nothing to check in it.
  const serverGuest = job.multiplayer !== undefined && test?.role === 'guest' && test.dedicatedHost === true;
  // Older launchers serialize only mode/loadout; the server also carries the config there during rollout.
  const config = job.nativeConfig ?? job.loadout?.nativeConfig;
  if (!serverGuest) {
    if (config !== undefined) {
      try { validateNativeConfig(config, job.mode); } catch (error) { return fail(error.message); }
    } else if (prebuilt) return fail('Le serveur SaturnFN doit être mis à jour pour préparer cette partie.');
    else if (!job.loadout || typeof job.loadout !== 'object') return fail('Partie demandée invalide.');
  }
  if ((job.mode === 'arena' || isLateGame(job.mode)) && job.multiplayer !== undefined && test.maxPlayers < 2) return fail('L’arène exige au moins deux joueurs humains.');
  capLog(path.join(folder, 'match-host.log'));
  const log = chunk => { try { fs.appendFileSync(path.join(folder, 'match-host.log'), chunk); } catch { /* the log is best effort */ } };
  const spawnNative = spawnHost ?? (argv => spawn(path.join(root, 'Binaries/Mac/FortExternalServer'), argv, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }));
  // Joining another Mac's match: the local process observes replicated pawns without starting a listen server.
  if (test?.role === 'guest') {
    if (signal?.aborted) { emit({ state: 'ended' }); return 0; }
    // Keep the developer's short-lived test adapter compatible. Automatic guests retain a reservation and a relay until their
    // Fortnite closes or the VPS cancels the match, so verify the client and monitor that same process throughout the join.
    if (job.multiplayer === undefined) { emit({ state: 'ready', address: test.host }); return 0; }
    let pid;
    try { ({ pid } = client()); } catch (error) { return fail(error.message); }
    // A SaturnFN match server's guest attaches nothing to its own game: the observer's task port is what made macOS ask for
    // the player's password at every LateGame. The server watches every player and its table settles the points
    // (Server/Multiplayer/lategame-scoring.js trustedHost); the injected client keeps the guest move cadence and LateGame GC
    // (Tools/Match/MacGuestNetwork.h). The reservation and relay still last as long as this Fortnite runs.
    if (test.dedicatedHost) return followGuestClient({ pid, address: test.host, port: test.port, emit, signal, alive, guestPollMs });
    const args = ['--attach', '--anticheat-observer', '--lobby-managed', '--expected-pid', String(pid),
      '--playlist', job.mode, '--build-root', path.join(folder, 'Runtime')];
    for (const account of config?.reservedPlayers ?? []) args.push('--reserved-player', account);
    const guestFiles = config?.lategame ? configurationFiles({ ...config, botCosmetics: [], players: undefined }) : [];
    let observer;
    try {
      args.push(...guestLateGameArguments(config, { folder }));
      observer = spawnNative(args);
    }
    catch (error) { return fail(`L’observateur anticheat n’a pas démarré : ${error.message}.`); }
    return new Promise(resolve => {
      let done = false, stopping = false, ready = false, lines = '';
      const end = (error, code = 0) => {
        if (done) return;
        done = true; clearInterval(timer); signal?.removeEventListener('abort', stop);
        for (const name of guestFiles) { try { fs.rmSync(path.join(folder, name), { force: true }); } catch { /* removed with the next match */ } }
        if (error) emit({ state: 'failed', error });
        emit({ state: 'ended' }); resolve(code);
      };
      const stop = () => {
        if (done || stopping) return;
        stopping = true; observer.kill('SIGTERM');
      };
      const timer = setInterval(() => { try { alive(pid); } catch { stop(); } }, guestPollMs);
      observer.stdout.on('data', chunk => {
        if (done || stopping) return;
        log(chunk);
        lines += chunk.toString();
        if (lines.length > 1048576) lines = lines.slice(-65536);
        const parts = lines.split('\n'); lines = parts.pop();
        for (const line of parts) {
          if (!line.startsWith(EVENT)) continue;
          try {
            const event = JSON.parse(line.slice(EVENT.length));
            if (event.state === 'observer_ready' && !ready) {
              ready = true;
              emit({ state: 'ready', address: test.host, port: test.port });
            } else if (event.state === 'anticheat' && ready) {
              const report = anticheatEvent(event); if (report) emit(report);
            } else if (event.state === 'lategame' && ready) {
              const report = lateGameEvent(event); if (report) emit(report);
            }
          } catch { /* unrelated or incomplete native output */ }
        }
      });
      observer.stderr.on('data', log);
      observer.once('error', error => end(`L’observateur anticheat n’a pas démarré : ${error.message}.`, 1));
      observer.once('exit', (code, exitSignal) => {
        const error = stopping || signal?.aborted ? null : !ready ? 'L’observateur anticheat s’est arrêté avant de préparer la connexion.'
          : code === 0 ? null : `L’observateur anticheat s’est arrêté (${code ?? exitSignal}).`;
        end(error, error ? 1 : 0);
      });
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
    });
  }
  let args, generatedFiles = [];
  const cleanupConfiguration = () => {
    for (const name of generatedFiles.splice(0)) {
      try { fs.rmSync(path.join(folder, name), { force: true }); }
      catch (error) { log(`Nettoyage des cosmétiques temporaires impossible : ${error.message}\n`); }
    }
  };
  try {
    const running = client(), { pid } = running;
    if (config !== undefined) generatedFiles = configurationFiles(config);
    const native = config !== undefined ? nativeArguments(config, job.mode, pid, { folder })
      : require('./arguments').hostArguments(job.mode, { athena: job.loadout }, pid);
    args = [...native, ...performanceHostArguments(running), ...lobbyHostArguments(test)];
  } catch (error) { cleanupConfiguration(); return fail(error.message); }
  if (signal?.aborted) { cleanupConfiguration(); emit({ state: 'ended' }); return 0; }
  let child;
  try {
    child = spawnNative(args);
  } catch (error) { cleanupConfiguration(); return fail(`Le host n’a pas démarré : ${error.message}.`); }
  let lines = '';
  child.stdout.on('data', chunk => {
    lines += chunk.toString();
    if (lines.length > 1048576) lines = lines.slice(-65536);
    const parts = lines.split('\n'); lines = parts.pop();
    for (const line of parts) {
      if (!line.startsWith(EVENT + '{"state":"replay"')) log(line + '\n');
      if (!line.startsWith(EVENT)) continue;
      try {
        const event = JSON.parse(line.slice(EVENT.length)), { state, kills, victory, xp = 0 } = event;
        if (state === 'failed') emit({ state, error: 'Le chargement natif de la partie a échoué.' });
        else if (state === 'replay') { const frame = replayEvent(event); if (frame) emit(frame); }
        else if (state === 'anticheat') { const report = anticheatEvent(event); if (report) emit(report); }
        else if (state === 'lategame') { const report = lateGameEvent(event); if (report) emit(report); }
        else if (['ready', 'travelling', 'listening', 'running'].includes(state)) emit({ state });
        // xp: the in-match XP of the HUD's accolades, at most Tools/Lobby/profiles.js MAX_MATCH_XP (0 from an older host).
        else if (state === 'quests') { const report = questsEvent(event); if (report) emit(report); }
        else if (state === 'rewards' && Number.isInteger(kills) && kills >= 0 && kills <= 1000 && typeof victory === 'boolean' &&
          Number.isInteger(xp) && xp >= 0 && xp <= 100000) emit({ state, kills, victory, xp });
      } catch { child.kill('SIGTERM'); }
    }
  });
  child.stderr.on('data', log);
  const stop = () => child.kill('SIGTERM');
  signal?.addEventListener('abort', stop, { once: true });
  return new Promise(resolve => {
    let done = false;
    const end = (error, code) => {
      if (done) return;
      done = true; signal?.removeEventListener('abort', stop);
      cleanupConfiguration();
      if (error) log(`${new Date().toISOString()} ${error}\n`);
      emit({ state: 'ended', ...(error ? { error: `${error} Voir Saved/Lobby/match-host.log.` } : {}) });
      resolve(code);
    };
    child.once('error', error => end(`Le host n’a pas démarré : ${error.message}.`, 1));
    child.once('exit', (code, exitSignal) => (signal?.aborted || code === 0) ? end(null, 0) : end(`Le host s’est arrêté (${code ?? exitSignal}).`, 1));
  });
}

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; if (input.length > 4 * 1024 * 1024) process.exit(2); });
  process.stdin.on('end', async () => {
    const abort = new AbortController();
    for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => abort.abort());
    let job = null;
    try { job = JSON.parse(input); } catch { /* reported by runHost */ }
    process.exitCode = await runHost(job, { signal: abort.signal, emit: event => process.stdout.write(`${EVENT}${JSON.stringify(event)}\n`) });
  });
}

module.exports = { runHost, checkClient, readTestMode, lobbyHostArguments, multiplayerAssignment, anticheatEvent, replayEvent, questsEvent, HostError, EVENT };
