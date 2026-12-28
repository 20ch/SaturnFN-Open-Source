'use strict';
// One live status embed, independent of the incident announcements and voice counters.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { randomBytes } = require('node:crypto');

const SERVER_CHANNEL = '9000000000097972766';
const GAME_HOST = '192.0.2.73', GAME_PORT = 22;
const POLL_MS = 30000, TIMEOUT_MS = 7000;
const TITLE = 'SaturnFN • Server status';

async function probeMatchmaking(url, fetchImpl = fetch) {
  const started = Date.now();
  try {
    const target = new URL(url);
    target.searchParams.set('servers', '1');
    const response = await fetchImpl(target.href, { signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'User-Agent': 'saturnfn-discord-servers' } });
    if (!response.ok) return { ok: false };
    const body = await response.json();
    if (body?.service !== 'saturnfn' || typeof body.game !== 'boolean') return { ok: false };
    const slots = body.servers?.game;
    const valid = slots && ['configured', 'connected', 'ready', 'busy'].every(key => Number.isInteger(slots[key]) && slots[key] >= 0)
      && slots.connected <= slots.configured && slots.ready + slots.busy <= slots.connected;
    return { ok: body.game, latency: Date.now() - started, slots: valid ? slots : null };
  } catch { return { ok: false }; }
}

/** Connectivity only: SSH is already exposed on the game host; no credentials or new public game port needed. */
function probeGameHost(host = GAME_HOST, port = GAME_PORT) {
  const started = Date.now();
  return new Promise(resolve => {
    let socket, timer, finished = false;
    const done = ok => {
      if (finished) return;
      finished = true; clearTimeout(timer); socket?.destroy();
      resolve({ ok, ...(ok && { latency: Date.now() - started }) });
    };
    try {
      socket = net.createConnection({ host, port });
      timer = setTimeout(() => done(false), TIMEOUT_MS);
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
      socket.once('close', () => done(false));
    } catch { done(false); }
  });
}

function serverMessage({ matchmaking, game }, now = Date.now()) {
  const latency = result => Number.isFinite(result.latency) ? ` · ${result.latency} ms` : '';
  const slots = matchmaking.slots;
  let gameValue = game.ok ? `🟢 Host reachable${latency(game)}` : '🔴 Host unreachable';
  let gameOnline = game.ok, starting = false, connectivityOnly = true;
  if (slots?.configured > 0) {
    connectivityOnly = false;
    if (slots.ready + slots.busy > 0) {
      gameOnline = true;
      gameValue = `🟢 Online\n${slots.ready} ready · ${slots.busy} in use`;
    } else if (slots.connected > 0) {
      starting = true;
      gameValue = '🟡 Starting';
    } else {
      gameOnline = false;
      gameValue = game.ok ? '🟡 Host reachable\nNo game slot connected' : '🔴 Offline';
      starting = game.ok;
    }
  }
  return { allowed_mentions: { parse: [] }, embeds: [{ title: TITLE,
    color: !matchmaking.ok || (!gameOnline && !starting) ? 0xed4245 : starting ? 0xfee75c : 0x57f287,
    fields: [
      { name: 'Matchmaking', value: matchmaking.ok ? `🟢 Online${latency(matchmaking)}` : '🔴 Offline', inline: true },
      { name: 'Game', value: gameValue, inline: true },
    ], timestamp: new Date(now).toISOString(),
    footer: { text: `Checks every 30 s${connectivityOnly ? ' • Game: host connectivity' : ''}` },
  }] };
}

function createServerMonitor({ api, guild, channel = SERVER_CHANNEL, stateFile, healthUrl,
  gameHost = GAME_HOST, gamePort = GAME_PORT, botId = () => null, canSend = () => true,
  sample = async () => {
    const [matchmaking, game] = await Promise.all([probeMatchmaking(healthUrl), probeGameHost(gameHost, gamePort)]);
    return { matchmaking, game };
  }, clock = Date.now, log = console.log }) {
  let busy = false, retryAt = 0;
  const scope = `${guild}/${channel}`;
  const read = () => {
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      return state?.scope === scope && state.version === 1 ? state : {};
    } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return {}; throw error; }
  };
  const write = state => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  async function findMessage() {
    let before;
    for (;;) {
      const messages = await api('GET', `/channels/${channel}/messages?limit=100${before ? `&before=${before}` : ''}`);
      if (!Array.isArray(messages)) throw new Error('historique du salon invalide');
      const found = messages.find(item => item.author?.id === botId() && item.embeds?.some(embed => embed.title === TITLE));
      if (found) return found.id;
      if (messages.length < 100) return null;
      const cursor = messages.at(-1)?.id;
      if (!cursor || cursor === before) throw new Error('pagination de l’historique invalide');
      before = cursor;
    }
  }
  async function tick() {
    if (busy || !canSend() || !botId() || clock() < retryAt) return;
    busy = true;
    try {
      let state = read();
      const body = serverMessage(await sample(), clock());
      if (state.messageId) {
        try {
          await api('PATCH', `/channels/${channel}/messages/${state.messageId}`, body);
          return;
        } catch (error) {
          if (error.status !== 404) throw error;
          state = {}; write({ version: 1, scope });
        }
      }
      const existing = await findMessage();
      if (existing) {
        write({ version: 1, scope, messageId: existing });
        await api('PATCH', `/channels/${channel}/messages/${existing}`, body);
        return;
      }
      // Keep the nonce across a lost Discord response so a retry cannot create a duplicate.
      const nonce = state.nonce || randomBytes(12).toString('hex');
      write({ version: 1, scope, nonce });
      const message = await api('POST', `/channels/${channel}/messages`, { ...body, nonce, enforce_nonce: true });
      if (!/^\d{17,20}$/.test(message?.id)) throw new Error('identifiant du suivi serveurs invalide');
      write({ version: 1, scope, messageId: message.id });
      log(`Suivi Matchmaking / Game publié dans ${channel}.`);
    } catch (error) {
      retryAt = clock() + (error.retryAfter ? error.retryAfter * 1000 : error.status === 403 ? 600000 : POLL_MS);
      log(error.status === 403
        ? `Suivi serveurs Discord : autorise Voir le salon, Voir l’historique, Envoyer des messages et Intégrer des liens dans ${channel}.`
        : `Suivi serveurs Discord : ${error.message}`);
    } finally { busy = false; }
  }
  return { tick };
}

module.exports = { createServerMonitor, serverMessage, probeMatchmaking, probeGameHost, SERVER_CHANNEL, GAME_HOST, GAME_PORT, POLL_MS };
