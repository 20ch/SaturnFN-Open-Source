import { spawn } from 'node:child_process';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { MAX_RELAY_PEER, openMatchRelay, type MatchRelayConfig } from './match-relay';

/** A step of the match host, as Tools/Match/host.js prints it and the server takes it (POST /v1/launcher/match). */
export type HostEvent = { state: 'ready' | 'travelling' | 'listening' | 'running' | 'failed' | 'ended'; error?: string; address?: string; port?: number }
  | { state: 'rewards'; kills: number; victory: boolean; xp?: number }
  | { state: 'lategame'; planHash: string; final: boolean; inventory: 'unknown' | 'ok' | 'mismatch'; players: Array<{ account: string; kills: number; place: number }> }
  | { state: 'replay'; at: number; rows: Array<[string, ...number[]]> }
  | { state: 'anticheat'; account: string; check: string; verdict: 'cheat' | 'suspect'; detail?: string; evidence: Record<string, number> }
  | { state: 'quests'; objectives: Record<string, number> };
/** The VPS resolves the selected cosmetics and styles; the engine only applies its native configuration. */
export type MultiplayerJob = { role: 'host' | 'guest'; host?: string; port?: number; maxPlayers: number; relay?: MatchRelayConfig };
export type MatchJob = { job: string; mode: 'solo' | 'duo' | 'squad' | 'arena' | 'lategame_solo' | 'lategame_duo'; loadout?: unknown; nativeConfig?: unknown; multiplayer?: MultiplayerJob };
export type NetworkTelemetry = { latencyMs: number; jitterMs: number; cores: number; memoryMb: number; hostAddress?: string };
export type RunHost = (job: MatchJob, signal: AbortSignal, emit: (event: HostEvent) => void) => Promise<void>;
/** The match as the window shows it (GameStatus.match): idle, or the host's last step. */
export type AgentMatchState = 'idle' | 'starting' | 'assigned' | 'travelling' | 'listening' | 'running';
/** The match this launcher runs, as the Discord presence shows it: `players` counts the real players the server grouped. */
export type MatchActivity = { mode: MatchJob['mode']; players: number | null };

const EVENT = 'FORT_LOBBY_EVENT ';
const STATES = new Set(['ready', 'travelling', 'listening', 'running', 'failed', 'ended']);
const sleep = (ms: number) => new Promise<void>(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

/** A LateGame table (Tools/Match/host.js lateGameEvent), shape checked again; the server compares it with the others. */
export function lateGameEvent(value: Record<string, unknown>): HostEvent | null {
  const { planHash, final, inventory, players } = value;
  if (typeof planHash !== 'string' || !/^[a-f0-9]{64}$/.test(planHash) || typeof final !== 'boolean' || (inventory !== 'unknown' && inventory !== 'ok' && inventory !== 'mismatch') ||
      !Array.isArray(players) || players.length < 1 || players.length > 100) return null;
  const rows: Array<{ account: string; kills: number; place: number }> = [];
  for (const player of players as Array<Record<string, unknown>>) {
    if (typeof player?.account !== 'string' || !/^[a-f0-9]{32}$/.test(player.account) || !Number.isInteger(player.kills) || !Number.isInteger(player.place)) return null;
    rows.push({ account: player.account, kills: player.kills as number, place: player.place as number });
  }
  return { state: 'lategame', planHash, final, inventory, players: rows };
}

/** The host player's cumulative quest counts per objective (Tools/Match/host.js questsEvent), shape checked again; the server caps them. */
export function questsEvent(value: Record<string, unknown>): HostEvent | null {
  const { objectives } = value;
  if (!objectives || typeof objectives !== 'object' || Array.isArray(objectives)) return null;
  const entries = Object.entries(objectives as Record<string, unknown>);
  if (!entries.length || entries.length > 128) return null;
  const kept: Record<string, number> = {};
  for (const [name, count] of entries) {
    if (!/^[a-z0-9_]{1,96}$/.test(name) || !Number.isInteger(count) || (count as number) < 0 || (count as number) > 1000000) return null;
    kept[name] = count as number;
  }
  return { state: 'quests', objectives: kept };
}

/** A detection of the host's anti-cheat (Tools/Match/host.js anticheatEvent), shape checked again; the server judges it. */
export function anticheatEvent(value: Record<string, unknown>): HostEvent | null {
  const { account, check, verdict, detail, evidence } = value;
  if (typeof account !== 'string' || !/^[a-f0-9]{32}$/.test(account) || typeof check !== 'string' || !/^[a-z_]{2,24}$/.test(check) ||
      (verdict !== 'cheat' && verdict !== 'suspect')) return null;
  const kept: Record<string, number> = {};
  if (evidence && typeof evidence === 'object' && !Array.isArray(evidence))
    for (const [key, number] of Object.entries(evidence).slice(0, 12))
      if (/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key) && typeof number === 'number' && Number.isFinite(number)) kept[key] = number;
  const text = typeof detail === 'string' ? detail.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200) : '';
  return { state: 'anticheat', account, check, verdict, ...(text ? { detail: text } : {}), evidence: kept };
}

/** The actual round trip to this VPS, rather than a guessed score from the network interface or CPU model. */
export async function measureNetwork(server: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal,
  now = () => performance.now()): Promise<NetworkTelemetry> {
  const samples: number[] = [];
  for (let i = 0; i < 3; i++) {
    const started = now();
    const response = await fetchImpl(`${server}/v1/health`, { cache: 'no-store', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await response.arrayBuffer();
    samples.push(Math.max(0, now() - started));
  }
  const latencyMs = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  const jitterMs = samples.slice(1).reduce((sum, value, index) => sum + Math.abs(value - samples[index]), 0) / (samples.length - 1);
  return { latencyMs: Math.round(latencyMs), jitterMs: Math.round(jitterMs), cores: Math.max(1, cpus().length),
    memoryMb: Math.max(1, Math.round(totalmem() / 1024 / 1024)) };
}

/** Runs the engine's Tools/Match/host.js with the app's own runtime (ELECTRON_RUN_AS_NODE), the job on its standard input. */
export function engineHostRunner(options: { execPath: string; engineRoot: string; prebuilt: boolean; onLine?: (line: string) => void;
  openRelay?: typeof openMatchRelay }): RunHost {
  return async (job, signal, emit) => {
    const lifetime = new AbortController();
    const stopLifetime = () => lifetime.abort();
    signal.addEventListener('abort', stopLifetime, { once: true });
    if (signal.aborted) lifetime.abort();
    let relay: Awaited<ReturnType<typeof openMatchRelay>> | undefined;
    let relayFailed = false;
    try {
      if (job.multiplayer?.relay) {
        relay = await (options.openRelay ?? openMatchRelay)(job.multiplayer.relay, lifetime.signal);
        if (job.multiplayer.role === 'guest') job = { ...job, multiplayer: { ...job.multiplayer, host: relay.address, port: relay.port } };
        void relay.closed.then(() => {
          if (!lifetime.signal.aborted) {
            relayFailed = true;
            emit({ state: 'failed', error: 'La connexion multijoueur au VPS a été interrompue.' });
            lifetime.abort();
          }
        });
      }
      if (lifetime.signal.aborted) { emit({ state: 'ended' }); return; }
      await new Promise<void>(resolve => {
        const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
        if (options.prebuilt) env.FORT_PREBUILT = '1'; else delete env.FORT_PREBUILT;
        const child = spawn(options.execPath, [join(options.engineRoot, 'Tools/Match/host.js')], { cwd: options.engineRoot, env, stdio: ['pipe', 'pipe', 'pipe'] });
        let pending = '', ended = false, ready = false, reportedFailure = false, guestReady = false, childClosed = false;
        const read = (chunk: Buffer) => {
          pending += chunk.toString('utf8');
          const lines = pending.split('\n'); pending = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.startsWith(EVENT)) { if (line.trim()) options.onLine?.(line); continue; }
            try {
              const event = JSON.parse(line.slice(EVENT.length));
              if (event?.state === 'rewards') {
                // xp, the in-match XP of the HUD's accolades, is absent from older engines (bound: Tools/Lobby/profiles.js MAX_MATCH_XP).
                const xp = event.xp === undefined || (Number.isInteger(event.xp) && event.xp >= 0 && event.xp <= 100000);
                if (Number.isInteger(event.kills) && event.kills >= 0 && event.kills <= 1000 && typeof event.victory === 'boolean' && xp)
                  emit({ state: 'rewards', kills: event.kills, victory: event.victory, ...(event.xp === undefined ? {} : { xp: event.xp }) });
                continue;
              }
              if (event?.state === 'lategame') {
                const report = lateGameEvent(event);
                if (report) emit(report);
                continue;
              }
              if (event?.state === 'replay') {
                const { at, rows } = event;
                if (Number.isSafeInteger(at) && at >= 0 && Array.isArray(rows) && rows.length && rows.length <= 60 &&
                    rows.every(row => Array.isArray(row) && row.length === 11 && typeof row[0] === 'string' &&
                      /^[a-f0-9]{32}$/.test(row[0]) && row.slice(1).every(Number.isSafeInteger))) emit({ state: 'replay', at, rows });
                continue;
              }
              if (event?.state === 'anticheat') {
                const report = anticheatEvent(event);
                if (report) emit(report);
                continue;
              }
              if (event?.state === 'quests') {
                const report = questsEvent(event);
                if (report) emit(report);
                continue;
              }
              if (!STATES.has(event?.state)) continue;
              if (event.state === 'ended') ended = true;
              if (event.state === 'ready') ready = true;
              if (event.state === 'failed' || (typeof event.error === 'string' && event.error)) reportedFailure = true;
              if (event.state === 'ready' && typeof event.address === 'string') guestReady = true;
              emit({ state: event.state, ...(typeof event.error === 'string' ? { error: event.error.slice(0, 300) } : {}),
                ...(typeof event.address === 'string' ? { address: event.address } : {}),
                ...(Number.isInteger(event.port) && event.port > 0 && event.port <= 65535 ? { port: event.port } : {}) });
            } catch { /* not an event */ }
          }
        };
        child.stdout.on('data', read);
        child.stderr.on('data', chunk => { for (const line of chunk.toString('utf8').split('\n')) if (line.trim()) options.onLine?.(line); });
        child.stdin.on('error', () => {});
        const stop = () => { if (childClosed) finish(); else child.kill('SIGTERM'); };
        lifetime.signal.addEventListener('abort', stop, { once: true });
        let finished = false;
        const finish = (error?: string) => {
          if (finished) return;
          finished = true;
          lifetime.signal.removeEventListener('abort', stop);
          // A host.js that died without its last line still ends the match on the server.
          if (!ended) emit({ state: 'ended', ...(error ? { error } : {}) });
          resolve();
        };
        child.once('error', error => finish(`Le moteur de parties n’a pas démarré : ${error.message}`));
        child.once('close', code => {
          childClosed = true;
          // The guest adapter has finished preparing travel, while this runner keeps its relay and active job alive.
          if (code === 0 && guestReady && !ended && job.multiplayer?.role === 'guest' && !lifetime.signal.aborted) return;
          const error = lifetime.signal.aborted || reportedFailure ? undefined : code !== 0 ? 'Le moteur de parties s’est arrêté.'
            : !ready && !ended ? 'Le moteur de parties s’est arrêté avant de préparer la connexion. Relance Fortnite depuis SaturnFN.' : undefined;
          finish(error);
        });
        child.stdin.end(JSON.stringify({ mode: job.mode, loadout: job.loadout, nativeConfig: job.nativeConfig, multiplayer: job.multiplayer }));
        if (lifetime.signal.aborted) stop();
      });
    } catch (error) {
      if (!signal.aborted && !relayFailed) emit({ state: 'failed', error: `Le multijoueur n’a pas démarré : ${error instanceof Error ? error.message : 'connexion impossible'}` });
      emit({ state: 'ended' });
    } finally {
      lifetime.abort(); relay?.close();
      signal.removeEventListener('abort', stopLifetime);
    }
  };
}

/** The launcher's side of the server's matchmaking: it keeps /v1/launcher/events open while signed in, starts the match host when
 *  the server says match.start, stops it on match.cancel, and reports each step. A match needs the launcher open, as before
 *  17/10/2026 it needed the lobby that ran on this Mac. */
export class MatchAgent {
  private disconnected?: NodeJS.Timeout;
  private stopped = true;
  private abort: AbortController | null = null;
  private current: { job: string; abort: AbortController; done: Promise<void>; reporting: boolean } | null = null;
  private commands: Promise<void> = Promise.resolve();
  private posting: Promise<void> = Promise.resolve();
  private telemetryTimer: ReturnType<typeof setTimeout> | null = null;
  connected = false;
  state: AgentMatchState = 'idle';
  activity: MatchActivity | null = null;

  constructor(private readonly deps: { replay?: Pick<import('./game-replay').GameReplay, 'start' | 'stop' | 'report' | 'dispose'>; server: string; token: string; runHost: RunHost; fetchImpl?: typeof fetch; log?: (line: string) => void;
    onChange?: () => void; onFriends?: () => void; retryMs?: number; measureNetwork?: typeof measureNetwork; telemetryMs?: number }) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.listen();
  }
  /** Signing out: the stream closes; a match in progress keeps running until Fortnite ends it. */
  stop(): void {
    clearTimeout(this.disconnected); this.deps.replay?.dispose();
    this.stopped = true; this.abort?.abort(); this.setConnected(false);
    if (this.telemetryTimer) clearTimeout(this.telemetryTimer);
    this.telemetryTimer = null;
  }

  private setConnected(connected: boolean) { if (this.connected !== connected) { this.connected = connected; this.deps.onChange?.(); } }
  private setState(state: AgentMatchState) { if (this.state !== state) { this.state = state; this.deps.onChange?.(); } }

  private async listen() {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let backoff = 1000;
    while (!this.stopped) {
      this.abort = new AbortController();
      try {
        const response = await fetchImpl(`${this.deps.server}/v1/launcher/events`, { headers: { Authorization: `Bearer ${this.deps.token}`, Accept: 'text/event-stream',
          'X-SaturnFN-Match-Config': '1', 'X-SaturnFN-Multiplayer': '1', 'X-SaturnFN-Host-Reassignment': '1', 'X-SaturnFN-Arena': '1', 'X-SaturnFN-LateGame': '1', 'X-SaturnFN-LateGame-Duo': '1',
          ...(this.deps.replay ? { 'X-SaturnFN-Replay': '1' } : {}),
          'X-SaturnFN-Relay-Peers': String(MAX_RELAY_PEER) },
          signal: this.abort.signal, redirect: 'error' });
        // A closed session: the controller signs out and stops this agent.
        if (response.status === 401) { await sleep(this.deps.retryMs ?? 15000); continue; }
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        backoff = 1000;
        this.setConnected(true);
        void this.reportNetwork(this.abort.signal);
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
      } catch { /* cut: reconnect below */ }
      this.abort.abort();
      if (this.telemetryTimer) clearTimeout(this.telemetryTimer);
      this.telemetryTimer = null;
      if (this.connected && this.current && !this.stopped) {
        const job = this.current.job;
        this.disconnected = setTimeout(() => this.deps.replay?.stop(job), 15000);
      }
      this.setConnected(false);
      if (this.stopped) break;
      await sleep(backoff); backoff = Math.min(backoff * 2, 30000);
    }
  }

  private handle(event: any) {
    // The friends list is only a signal to reload, never queued behind a match. A (re)connection reloads it too: it may have changed meanwhile.
    if (event?.type === 'friends' || event?.type === 'hello') this.deps.onFriends?.();
    if (event?.type === 'friends') return;
    // A replacement may need time to restore the previous host's native hooks. Keep later starts/cancels in arrival order,
    // without waiting for the lifetime of the replacement itself.
    this.commands = this.commands.then(() => this.apply(event)).catch(error => {
      this.deps.log?.(`La commande de partie a échoué : ${error instanceof Error ? error.message : 'erreur inconnue'}`);
    });
  }

  private async apply(event: any) {
    if (event?.type === 'match.record' && this.current && this.current.job === event.job && !this.current.abort.signal.aborted) {
      this.deps.replay?.start(event.job);
    } else if (event?.type === 'match.video' && typeof event.job === 'string' && typeof event.reportId === 'string') {
      this.deps.replay?.report(event.job, event.reportId, this.deps.token);
    } else if (event?.type === 'hello') {
      clearTimeout(this.disconnected);
      if (this.current && this.current.job !== event.job) this.deps.replay?.stop(this.current.job);
      // The server believes a match runs here: if this launcher has none (it restarted), that match is over.
      if (typeof event.job === 'string' && event.job !== this.current?.job) void this.post(event.job, { state: 'ended', error: 'Le launcher SaturnFN a redémarré.' });
    } else if (event?.type === 'match.start' && typeof event.job === 'string' && ['solo', 'duo', 'squad', 'arena', 'lategame_solo', 'lategame_duo'].includes(event.mode)) {
      await this.run({ job: event.job, mode: event.mode, loadout: event.loadout, nativeConfig: event.nativeConfig, multiplayer: event.multiplayer });
    } else if (event?.type === 'match.cancel' && typeof event.job === 'string') {
      const current = this.current;
      if (current && current.job === event.job) {
        this.deps.log?.('Partie annulée par le serveur SaturnFN.');
        current.abort.abort(); await current.done;
      }
      else void this.post(event.job, { state: 'ended' });
    }
  }

  private async run(job: MatchJob) {
    if (this.current?.job === job.job) return;
    // Reassignments have a new job ID. Retire the previous callbacks before stopping its runner: delayed output must not
    // update this launcher's state or report old rewards after the server has replaced the assignment.
    if (this.current) {
      this.current.reporting = false;
      this.current.abort.abort(); await this.current.done;
    }
    const abort = new AbortController();
    this.deps.log?.(`Partie ${job.mode} demandée par le serveur SaturnFN : ${job.multiplayer?.role === 'guest' ? 'connexion à l’hôte' : 'démarrage du host'}.`);
    const players = job.multiplayer?.maxPlayers;
    this.activity = { mode: job.mode,
      players: typeof players === 'number' && Number.isSafeInteger(players) && players > 0 && players <= 100 ? players : null };
    this.setState('starting');
    const entry = { job: job.job, abort, done: Promise.resolve(), reporting: true };
    this.current = entry;
    let pendingFrames = 0;
    const emit = (event: HostEvent) => {
      if (this.current !== entry || !entry.reporting || (abort.signal.aborted && event.state !== 'ended')) return;
      // Independent snapshots have a bounded lifetime and never block rewards or match transitions.
      if (event.state === 'replay') {
        if (pendingFrames >= 4 || job.multiplayer?.role !== 'host') return;
        pendingFrames++;
        const fetchImpl = this.deps.fetchImpl ?? fetch;
        void fetchImpl(this.deps.server + '/v1/launcher/match', { method: 'POST', redirect: 'error',
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(2000)]),
          headers: { Authorization: `Bearer ${this.deps.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ job: job.job, ...event }) }).then(r => r.body?.cancel()).catch(() => {}).finally(() => { pendingFrames--; });
        return;
      }
      const next: Partial<Record<HostEvent['state'], AgentMatchState>> = { ready: 'assigned', travelling: 'travelling', listening: 'listening', running: 'running' };
      if (next[event.state]) this.setState(next[event.state]!);
      if ('error' in event && event.error) this.deps.log?.(event.error);
      void this.post(job.job, event);
    };
    // Install the entry before invoking runHost, which is allowed to emit synchronously or reject immediately.
    entry.done = Promise.resolve().then(() => this.deps.runHost(job, abort.signal, emit)).catch(error => {
      emit({ state: 'failed', error: `Le moteur de parties s’est arrêté : ${error instanceof Error ? error.message : 'erreur inconnue'}` });
      emit({ state: 'ended' });
    }).finally(() => {
      this.deps.replay?.stop(job.job);
      entry.reporting = false;
      if (this.current === entry) { this.current = null; this.activity = null; this.setState('idle'); }
    });
  }

  private async reportNetwork(signal: AbortSignal) {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    try {
      const network = await (this.deps.measureNetwork ?? measureNetwork)(this.deps.server, fetchImpl, signal);
      if (signal.aborted || this.stopped) return;
      await fetchImpl(`${this.deps.server}/v1/launcher/network`, { method: 'POST', redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        headers: { Authorization: `Bearer ${this.deps.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(network) });
    } catch { /* An older VPS or a failed probe leaves host selection to the server's fallback. */ }
    if (signal.aborted || this.stopped) return;
    this.telemetryTimer = setTimeout(() => { this.telemetryTimer = null; void this.reportNetwork(signal); }, this.deps.telemetryMs ?? 60000);
    this.telemetryTimer.unref?.();
  }

  /** Steps reach the server in their order (it only moves a match forward), one after the other. */
  private post(job: string, event: HostEvent): Promise<void> {
    this.posting = this.posting.then(() => this.send(job, event));
    return this.posting;
  }
  private async send(job: string, event: HostEvent) {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    // A step lost to a short cut is sent again; the server ignores steps of a job that is not the current one.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetchImpl(`${this.deps.server}/v1/launcher/match`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
          headers: { Authorization: `Bearer ${this.deps.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ job, ...event }) });
        if (response.status < 500) return;
      } catch { /* retried */ }
      await sleep(1000 * (attempt + 1));
    }
  }
}
