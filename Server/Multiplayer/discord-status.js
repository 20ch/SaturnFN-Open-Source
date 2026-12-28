'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomBytes } = require('node:crypto');

const run = promisify(execFile);
const POLL_MS = 10000, UPDATE_MS = 60000;
const EMOJIS = {
  warning: ['11781warning', '⚠️'], yes: ['1231233yes', '✅'], locked: ['184723locked', '🔒'],
  ban: ['187302ban', '⛔'], mail: ['373988mail', '📨'], bell: ['944992bell', '🔔'], search: ['808239search', '🔎'],
  planet: ['7619planet', '🪐'], star: ['510611star', '⭐'], bolt: ['709897bolt', '⚡'], refresh: ['1158refresh', '🎲'],
};

function guildEmojis(list = []) {
  return Object.fromEntries(Object.entries(EMOJIS).map(([key, [name, fallback]]) => {
    const item = list.find(item => item.name === name && item.id && item.available !== false);
    return [key, item ? `<${item.animated ? 'a' : ''}:${name}:${item.id}>` : fallback];
  }));
}

function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const parts = [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
  return parts.map((n, i) => n ? `${n} ${['d', 'h', 'min', 's'][i]}` : '').filter(Boolean).join(' ') || '0 s';
}
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : noun.endsWith('ch') ? 'es' : 's'}`;
const stamp = time => `<t:${Math.floor(time / 1000)}:F> (<t:${Math.floor(time / 1000)}:R>)`;
const parsedDate = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

/** Read only fixed, non-secret systemd properties. Never invoke a shell or publish journal entries. */
async function readService(exec = run) {
  try {
    const properties = ['LoadState', 'ActiveState', 'SubState', 'InvocationID', 'NRestarts', 'Result',
      'ExecMainCode', 'ExecMainStatus', 'ExecMainStartTimestamp', 'ExecMainExitTimestamp'];
    const { stdout } = await exec('systemctl', ['show', 'saturnfn.service', `--property=${properties.join(',')}`],
      { timeout: 3000, maxBuffer: 16384, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } });
    const fields = Object.fromEntries(stdout.trim().split('\n').map(line => { const i = line.indexOf('='); return [line.slice(0, i), line.slice(i + 1)]; }));
    if (fields.LoadState !== 'loaded' || !fields.ActiveState) return null;
    return { active: fields.ActiveState, sub: fields.SubState, invocation: fields.InvocationID || null,
      restarts: Number(fields.NRestarts) || 0, result: fields.Result || 'unknown',
      exitCode: Number(fields.ExecMainCode) || 0, exitStatus: Number(fields.ExecMainStatus) || 0,
      startedAt: parsedDate(fields.ExecMainStartTimestamp), exitedAt: parsedDate(fields.ExecMainExitTimestamp) };
  } catch { return null; } // Local development, unavailable D-Bus or a refused read is not a server crash.
}

async function probeHealth(url, fetchImpl = fetch) {
  const started = Date.now();
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(7000), headers: { 'User-Agent': 'saturnfn-discord-status' } });
    if (!response.ok) return { ok: false, detail: `HTTP ${response.status}`, latency: Date.now() - started };
    const body = await response.json();
    if (body?.service !== 'saturnfn' || typeof body.game !== 'boolean') return { ok: false, detail: 'Invalid health response' };
    return { ok: body.game, detail: body.game ? 'API and game service available' : 'API available, game service unavailable', latency: Date.now() - started };
  } catch (error) {
    return { ok: false, detail: ['TimeoutError', 'AbortError'].includes(error.name) ? 'Response timed out' : 'Connection or response unavailable' };
  }
}

function classify(health, service) {
  if (service?.active === 'failed' || (service && !['active', 'reloading'].includes(service.active) && !['success', 'unknown'].includes(service.result))) return 'crash';
  if (service?.active === 'deactivating') return 'stopping';
  if (service?.active === 'inactive') return 'stopped';
  if (service?.active === 'activating') return 'restarting';
  return health.ok ? 'online' : 'offline';
}

function serviceDetail(service) {
  if (!service) return 'Local supervision unavailable; state established by the HTTP probe.';
  const descriptions = { active: 'Process running', inactive: 'Process stopped', failed: 'Failure confirmed',
    activating: 'Starting', deactivating: 'Stopping', reloading: 'Reloading' };
  let text = descriptions[service.active] || 'Unknown local state';
  const reasons = { 'exit-code': 'non-zero exit code', signal: 'process stopped by a signal',
    'core-dump': 'stopped with a core dump', 'oom-kill': 'memory limit reached', timeout: 'system timeout',
    watchdog: 'watchdog triggered', 'start-limit-hit': 'restart limit reached', resources: 'insufficient system resources' };
  if (reasons[service.result]) text += ` — ${reasons[service.result]}`;
  if (service.exitCode && service.result !== 'success') text += ` (exit ${service.exitStatus})`;
  return text;
}

function messageFor(event, now, emojis = guildEmojis()) {
  const e = { ...guildEmojis(), ...emojis }, incident = event.incident;
  const titles = { online: `${e.yes} Servers operational`, stopped: `${e.locked} Servers stopped`,
    stopping: `${e.locked} Servers shutting down`, restarting: `${e.bell} Restart in progress`,
    crash: `${e.ban} Crash detected — automatic investigation`, offline: `${e.warning} Servers unreachable — automatic investigation` };
  const recovered = event.phase === 'online' && incident;
  const title = event.quickRestart ? `${e.bell} ${event.crashed ? 'Crash and automatic restart detected' : 'Server restart detected'}`
    : recovered ? `${e.yes} Incident resolved — servers back online` : titles[event.phase];
  const description = event.phase === 'online'
    ? 'SaturnFN core services are responding and the game service is available.'
    : `${e.mail} Sign-in, lobby and matchmaking may be unavailable.\n${e.search} Automatic diagnosis in progress: HTTP check and process state every 10 seconds.`;
  const fields = [{ name: 'State checked at', value: stamp(event.observedAt) },
    { name: 'HTTP check', value: `${event.health.detail}${Number.isFinite(event.health.latency) ? ` (${event.health.latency} ms)` : ''}` },
    { name: 'Core service', value: serviceDetail(event.service) }];
  if (incident) {
    fields.push({ name: 'Incident first observed', value: stamp(incident.startedAt) },
      { name: recovered ? 'Observed downtime' : 'Elapsed at check', value: duration(event.observedAt - incident.startedAt) });
    if (recovered) fields.push({ name: 'Recovery check', value: 'Two consecutive successful HTTP checks.' });
  }
  if (event.quickRestart) fields.push({ name: 'Interruption', value: 'Restart happened between two checks. Downtime not measured.' });
  if (event.service?.startedAt) fields.push({ name: 'Last process start', value: stamp(event.service.startedAt), inline: false });
  if (event.crashed || incident?.crashed) fields.push({ name: 'Automatic recovery', value: 'A process failure or an automatic restart was observed. The root cause is still to be confirmed.' });
  if (event.phase !== 'online') fields.push({ name: 'Cause and expected return', value: 'No confirmed timeline. Checks continue automatically; no human intervention is confirmed.' });
  if (event.stats) fields.push({ name: 'Last known counters', value: `${count(event.stats.online, 'player')} online · ${event.stats.inLobby} in lobby · ${event.stats.inMatch} in a match · ${count(event.stats.matches, 'match')}` });
  if (now - event.observedAt > UPDATE_MS) fields.push({ name: 'Delayed post', value: 'This state is as of the check time shown above.' });
  fields.push({ name: 'Last updated', value: stamp(now) });
  return { allowed_mentions: { parse: [] }, embeds: [{ title, description, color: event.phase === 'online' ? 0x57f287 : event.phase === 'crash' ? 0xed4245 : 0xfee75c,
    fields, timestamp: new Date(now).toISOString(), footer: { text: 'SaturnFN • Automatic monitoring of core services' } }] };
}

/** Independent of counter renames and their permissions/rate limits. State includes an outbox for failed Discord sends. */
function createStatusMonitor({ api, channel, guild, stateFile, healthUrl, canSend = () => true, getEmojis = guildEmojis,
  getStats = () => null, sample = async () => { const [health, service] = await Promise.all([probeHealth(healthUrl), readService()]); return { health, service }; },
  clock = Date.now, log = console.error }) {
  const scope = `${guild}/${channel}/${healthUrl}`;
  let state = { version: 1, scope, phase: 'unknown', failures: 0, successes: 0, outbox: [], service: null, incident: null }, busy = false, retryAt = 0;
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (saved.version === 1 && saved.scope === scope && Array.isArray(saved.outbox)) state = saved;
  } catch (error) { if (error.code !== 'ENOENT') log(`État des alertes Discord non chargé : ${error.message}`); }
  const save = () => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  const enqueue = event => {
    state.outbox.push({ ...event, nonce: randomBytes(12).toString('hex') });
  };

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const { health, service } = await sample(), now = clock();
      const previous = state.service;
      const crashed = Boolean(service && previous && service.restarts > previous.restarts);
      const changedProcess = Boolean(service?.invocation && previous?.invocation && service.invocation !== previous.invocation);
      if (crashed || changedProcess) state.pendingRestart = { crashed: crashed || Boolean(state.pendingRestart?.crashed) };
      const phase = classify(health, service);
      if (health.ok && phase === 'online') {
        state.successes++; state.failures = 0; state.firstFailureAt = null;
      } else {
        state.failures++; state.successes = 0; state.firstFailureAt ??= now;
      }
      const confirmed = phase === 'online' ? (state.phase === 'unknown' || state.phase === 'online' || state.successes >= 2)
        : phase !== 'offline' || state.failures >= 2;
      if (state.pendingRestart && phase === 'online' && state.phase === 'online') {
        enqueue({ phase, health, service, observedAt: now, quickRestart: true, crashed: state.pendingRestart.crashed, stats: getStats() });
        state.pendingRestart = null;
      } else if (confirmed && phase !== state.phase) {
        if (phase !== 'online') {
          state.incident ??= { startedAt: state.firstFailureAt || now, crashed: false };
          state.incident.crashed ||= phase === 'crash' || crashed || Boolean(state.pendingRestart?.crashed);
        }
        enqueue({ phase, health, service, observedAt: now, incident: state.incident ? { ...state.incident } : null, crashed, stats: getStats() });
        state.phase = phase;
        if (phase === 'online') { state.incident = null; state.pendingRestart = null; }
      } else if (state.incident) state.incident.crashed ||= crashed || Boolean(state.pendingRestart?.crashed);
      // A failed systemctl read must not erase the last invocation and hide a later restart.
      if (service) state.service = service;
      state.latest = { health, service, observedAt: now, stats: getStats() };
      save(); // Save the event before trying Discord; a bot restart must not swallow it.
      if (!canSend() || now < retryAt) return;
      while (state.outbox.length) {
        const event = state.outbox[0];
        const message = await api('POST', `/channels/${channel}/messages`, { ...messageFor(event, now, getEmojis()), nonce: event.nonce, enforce_nonce: true });
        state.message = { id: message.id, event, updatedAt: now };
        state.outbox.shift(); save();
      }
      if (state.incident && state.message && now - state.message.updatedAt >= UPDATE_MS) {
        const event = { ...state.message.event, ...state.latest, phase: state.phase, incident: state.incident };
        try { await api('PATCH', `/channels/${channel}/messages/${state.message.id}`, messageFor(event, now, getEmojis())); }
        catch (error) {
          if (error.status !== 404) throw error;
          enqueue(event); state.message = null; save(); return;
        }
        state.message.updatedAt = now; save();
      }
    } catch (error) {
      retryAt = clock() + (error.retryAfter ? error.retryAfter * 1000 : error.status === 403 ? 600000 : 30000);
      log(error.status === 403 ? `Alertes Discord refusées dans ${channel} : autorise Voir le salon, Envoyer des messages et Intégrer des liens.` : `Alertes Discord : ${error.message}`);
    } finally { busy = false; }
  }
  return { tick };
}

module.exports = { createStatusMonitor, guildEmojis, duration, messageFor, readService, probeHealth, POLL_MS };
