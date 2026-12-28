'use strict';
// SaturnFN's Discord bot: players in game, live counters, independent server incident announcements and automatic
// answers to frequent questions (discord-faq.js). It also removes Discord server invites and slurs (discord-wordfilter.js)
// and gives every member the
// ┃Community role (discord-autorole.js). It stays in one guild and leaves
// any other. No dependency: Node's own WebSocket and fetch. Message moderation and the FAQ need the Message Content intent,
// the Community role the Server Members intent.
//   DISCORD_TOKEN=… node discord-bot.js      (optional: SATURNFN_STATS_URL, SATURNFN_DISCORD_GUILD, SATURNFN_DISCORD_FAQ_CHANNELS)

const API = 'https://discord.com/api/v10';
const TOKEN = process.env.DISCORD_TOKEN;
const GUILD = process.env.SATURNFN_DISCORD_GUILD || '9000000000030621040';
const STATS_URL = process.env.SATURNFN_STATS_URL || 'https://saturnfn.invalid/v1/stats';
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createStatusMonitor, guildEmojis, POLL_MS: STATUS_POLL_MS } = require('./discord-status');
const { createServerMonitor, SERVER_CHANNEL, GAME_HOST, GAME_PORT, POLL_MS: SERVER_POLL_MS } = require('./discord-servers');
const { createFaqResponder } = require('./discord-faq');
const { createTutorialController, TUTORIAL_CHANNEL, POLL_MS: TUTORIAL_POLL_MS } = require('./discord-tutorial');
const { createShopController, createDailyShopPost, loadShopData, SHOP_CHANNEL, DAILY_SHOP_CHANNEL, POLL_MS: SHOP_POLL_MS } = require('./discord-shop');
const { createInviteController, createInviteService, readRules, PANEL_CHANNEL, LOG_CHANNEL, POLL_MS: INVITE_POLL_MS } = require('./discord-invites');
const { createAutoRole, COMMUNITY_ROLE, POLL_MS: AUTOROLE_POLL_MS } = require('./discord-autorole');
const { createWinterfestController, createWinterfestService, WINTERFEST_CHANNEL, POLL_MS: WINTERFEST_POLL_MS } = require('./discord-winterfest');
const { createPasswordController, createPasswordService } = require('./discord-password');
const { createReportController, REPORT_CHANNEL } = require('./discord-reports');
const { createWordFilter } = require('./discord-wordfilter');
const { createBugsController, BUGS_CHANNEL, ARCHIVE_CHANNEL: BUG_ARCHIVE_CHANNEL, POLL_MS: BUGS_POLL_MS } = require('./discord-bugs');
const reportChannel = process.env.SATURNFN_DISCORD_REPORT_CHANNEL || REPORT_CHANNEL;
const WINTER_CHANNEL = process.env.SATURNFN_DISCORD_WINTERFEST_CHANNEL || WINTERFEST_CHANNEL;
const INVITE_CHANNEL = process.env.SATURNFN_DISCORD_INVITE_CHANNEL || PANEL_CHANNEL;
const INVITE_LOG_CHANNEL = process.env.SATURNFN_DISCORD_INVITE_LOG_CHANNEL || LOG_CHANNEL;
// Shared with the account service (/etc/saturnfn/discord-invite.env): its internal routes hand out the codes.
const INVITE_KEY = process.env.SATURNFN_DISCORD_INVITE_KEY;
const INVITE_SERVICE_URL = process.env.SATURNFN_INVITE_SERVICE_URL || 'http://127.0.0.1:3560';
const SHOP_SELECTION_CHANNEL = process.env.SATURNFN_DISCORD_SHOP_CHANNEL || SHOP_CHANNEL;
// Today's shop, posted publicly each day with ✅/❌ votes.
const TODAY_SHOP_CHANNEL = process.env.SATURNFN_DISCORD_DAILY_SHOP_CHANNEL || DAILY_SHOP_CHANNEL;
const GUIDE_CHANNEL = process.env.SATURNFN_DISCORD_TUTORIAL_CHANNEL || TUTORIAL_CHANNEL;
// #📁・bug-reports: a rule reminder every 5 h, and every report copied to the staff archive.
const BUG_CHANNEL = process.env.SATURNFN_DISCORD_BUGS_CHANNEL || BUGS_CHANNEL;
const BUG_ARCHIVE = process.env.SATURNFN_DISCORD_BUG_ARCHIVE_CHANNEL || BUG_ARCHIVE_CHANNEL;
const STATUS_CHANNEL = process.env.SATURNFN_DISCORD_STATUS_CHANNEL || '9000000000049326150';
const SERVERS_CHANNEL = process.env.SATURNFN_DISCORD_SERVERS_CHANNEL || SERVER_CHANNEL;
// #💬・general and #🎫・invitation-codes.
const FAQ_CHANNELS = (process.env.SATURNFN_DISCORD_FAQ_CHANNELS || '9000000000028837367,9000000000047593572').split(',').map(id => id.trim()).filter(Boolean);
// GUILDS, plus GUILD_MESSAGES and MESSAGE_CONTENT for moderation and the FAQ, and GUILD_MEMBERS for the Community role.
const GUILDS_INTENT = 1, MESSAGE_INTENTS = (1 << 9) | (1 << 15), MEMBER_INTENT = 1 << 1;
const SERVER_INVITE = /(?:^|[\s<(\[{"'`*_~|>])(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/[a-z0-9_-]+/i;
const STATUS_URL = process.env.SATURNFN_STATUS_URL || 'https://saturnfn.invalid/v1/health';
const STATUS_STATE = process.env.SATURNFN_DISCORD_STATE || path.resolve(__dirname, '../../Saved/Discord/status.json');
const POLL_MS = 30000;
// Discord renames a channel at most twice per 10 minutes.
const RENAME_MS = 5 * 60000 + 5000;
// A refused permission is retried after 10 minutes, not every poll.
const REFUSED_MS = 10 * 60000;
const CATEGORY = '📊 • STATS';
// Voice channels nobody joins: @everyone sees them (View Channel), without Connect.
const LOCKED = [{ id: GUILD, type: 0, allow: String(1 << 10), deny: String(1 << 20) }];
const players = n => `${n} player${n === 1 ? '' : 's'}`;
// Each counter's channel is found again by its `key:` inside the category, whatever its emoji became.
const COUNTERS = [
  { emoji: '📡', key: 'Server', value: stats => stats ? 'Online' : 'Offline' },
  { emoji: '🟢', key: 'Online', value: stats => stats && players(stats.online) },
  { emoji: '🏠', key: 'Lobby', value: stats => stats && players(stats.inLobby) },
  { emoji: '⚔️', key: 'In match', value: stats => stats && players(stats.inMatch) },
  { emoji: '🎮', key: 'Live matches', value: stats => stats && String(stats.matches) },
  { emoji: '👥', key: 'Accounts', value: stats => stats && String(stats.accounts) },
];
// Closing codes reconnecting cannot fix: bad token, intents or version.
const FATAL = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
// The exit for those (EX_CONFIG): systemd does not restart the bot in a loop (RestartPreventExitStatus=78).
const CONFIG_EXIT = 78;

if (!TOKEN) { console.error('DISCORD_TOKEN absent.'); process.exit(CONFIG_EXIT); }

let ws = null, seq = null, sessionId = null, resumeUrl = null, beat = null, acked = true, ready = false;
let stats = null, shown = null, busy = false, guildReady = false, refusedUntil = 0;
let emojis = guildEmojis(), missingChannelUntil = 0;
// Cleared when Discord refuses the Message Content intent: counters and alerts keep running.
let readsMessages = true, botId = null, faqRefusedUntil = 0;
// Cleared when Discord refuses the Server Members intent as well.
let readsMembers = true;
const intents = () => GUILDS_INTENT | (readsMessages ? MESSAGE_INTENTS : 0) | (readsMembers ? MEMBER_INTENT : 0);
const pendingInviteDeletes = new Set(), inviteDeleteRefusedUntil = new Map();
const faq = createFaqResponder({ channels: FAQ_CHANNELS });
// Slurs and lines that go too far: removed, and written to #moderator-logs (left alone there).
const wordFilter = createWordFilter({ api, logChannel: INVITE_LOG_CHANNEL });
const tutorial = createTutorialController({ api, guild: GUILD, channel: GUIDE_CHANNEL, inviteChannel: INVITE_CHANNEL,
  botId: () => botId, stateFile: path.join(path.dirname(STATUS_STATE), 'tutorial.json'),
  canSend: () => ready && guildReady && [0, 5].includes(channels.get(GUIDE_CHANNEL)?.type) });
// The guild's channels (id → { id, name, type, parent_id }), kept current by the gateway's CHANNEL_* events.
const channels = new Map(), nextRename = new Map();
const remember = ({ id, name, type, parent_id }) => { const channel = { id, name, type, parent_id }; channels.set(id, channel); return channel; };
const bugs = createBugsController({ api, guild: GUILD, channel: BUG_CHANNEL, archive: BUG_ARCHIVE, botId: () => botId,
  stateFile: path.join(path.dirname(STATUS_STATE), 'bugs-reminder.json'),
  canSend: () => ready && guildReady && [0, 5].includes(channels.get(BUG_CHANNEL)?.type) });
const statusMonitor = createStatusMonitor({ api, channel: STATUS_CHANNEL, guild: GUILD, stateFile: STATUS_STATE,
  healthUrl: STATUS_URL, getStats: () => stats, getEmojis: () => emojis, canSend: () => {
    if (!ready || !guildReady) return false;
    if ([0, 5].includes(channels.get(STATUS_CHANNEL)?.type)) return true;
    if (Date.now() >= missingChannelUntil) {
      console.error(`Salon d’alertes ${STATUS_CHANNEL} introuvable sur ${GUILD} : vérifie son identifiant et le droit Voir le salon.`);
      missingChannelUntil = Date.now() + REFUSED_MS;
    }
    return false;
  } });
const serverMonitor = createServerMonitor({ api, guild: GUILD, channel: SERVERS_CHANNEL,
  stateFile: path.join(path.dirname(STATUS_STATE), 'servers.json'), healthUrl: STATUS_URL,
  gameHost: process.env.SATURNFN_GAME_MONITOR_HOST || GAME_HOST,
  gamePort: Number(process.env.SATURNFN_GAME_MONITOR_PORT || GAME_PORT), botId: () => botId,
  canSend: () => ready && guildReady && [0, 5].includes(channels.get(SERVERS_CHANNEL)?.type) });
const autoRole = createAutoRole({ api, guild: GUILD, role: process.env.SATURNFN_DISCORD_MEMBER_ROLE || COMMUNITY_ROLE,
  canSend: () => ready && guildReady && readsMembers });
let shopController = null, dailyShop = null;
try {
  const shopData = loadShopData();
  shopController = createShopController({ api, guild: GUILD, channel: SHOP_SELECTION_CHANNEL, ...shopData, getEmojis: () => emojis,
    canSend: () => ready && guildReady && [0, 5].includes(channels.get(SHOP_SELECTION_CHANNEL)?.type) });
  dailyShop = createDailyShopPost({ community: true, api, guild: GUILD, channel: TODAY_SHOP_CHANNEL, ...shopData, getEmojis: () => emojis,
    stateFile: path.join(path.dirname(STATUS_STATE), 'daily-shop.json'),
    canSend: () => ready && guildReady && [0, 5].includes(channels.get(TODAY_SHOP_CHANNEL)?.type) });
} catch (error) { console.error(`Boutique Discord désactivée : ${error.message}`); }
let invites = null;
try {
  if (!INVITE_KEY || !/^[a-f0-9]{64}$/.test(INVITE_KEY)) throw new Error('SATURNFN_DISCORD_INVITE_KEY absent ou invalide (/etc/saturnfn/discord-invite.env)');
  invites = createInviteController({ api, guild: GUILD, channel: INVITE_CHANNEL, logChannel: INVITE_LOG_CHANNEL, rules: readRules(),
    service: createInviteService({ url: INVITE_SERVICE_URL, key: INVITE_KEY }),
    stateFile: path.join(path.dirname(STATUS_STATE), 'invite-panel.json'),
    canSend: () => ready && guildReady && [0, 5].includes(channels.get(INVITE_CHANNEL)?.type) });
} catch (error) { console.error(`Codes d’invitation Discord désactivés : ${error.message}.`); }
// Winterfest presents: same internal key and service as the invite codes.
const winterfest = invites && createWinterfestController({ api, guild: GUILD, channel: WINTER_CHANNEL,
  service: createWinterfestService({ url: INVITE_SERVICE_URL, key: INVITE_KEY }),
  stateFile: path.join(path.dirname(STATUS_STATE), 'winterfest-panel.json'),
  canSend: () => ready && guildReady && [0, 5].includes(channels.get(WINTER_CHANNEL)?.type) });
// /reset-password and /pseudo: same internal key and service.
const passwords = invites && createPasswordController({ api, guild: GUILD, inviteChannel: INVITE_CHANNEL,
  service: createPasswordService({ url: INVITE_SERVICE_URL, key: INVITE_KEY }) });
const reports = INVITE_KEY && /^[a-f0-9]{64}$/.test(INVITE_KEY) ? createReportController({ api, guild: GUILD, channel: reportChannel, botId: () => botId,
  url: INVITE_SERVICE_URL, key: INVITE_KEY,
  canSend: () => ready && guildReady && channels.get(reportChannel)?.type === 0 }) : null;
let commandsRegistered = false;

async function api(method, route, body) {
  const multipart = body instanceof FormData;
  const response = await fetch(API + route, { method, body: multipart ? body : body && JSON.stringify(body), signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bot ${TOKEN}`, 'User-Agent': 'DiscordBot (https://saturnfn.invalid, 1.0)', ...(body && !multipart && { 'Content-Type': 'application/json' }) } });
  if (response.ok) return response.status === 204 ? null : response.json();
  const text = await response.text();
  // Interaction tokens (callbacks and follow-up webhooks) are secrets: never in the journal.
  const safeRoute = route.split('?')[0].replace(/(\/(?:interactions|webhooks)\/)[^/]+\/[^/]+/, '$1:id/:token').replace(/\d{17,20}/g, ':id');
  const error = new Error(`${method} ${safeRoute} : ${response.status}`);
  error.status = response.status;
  if (response.status === 429) { try { error.retryAfter = Number(JSON.parse(text).retry_after); } catch { /* the default below */ } error.retryAfter ||= 60; }
  throw error;
}

/** The lobby's public counters (GET /v1/stats), or null while the VPS does not answer. */
async function readStats() {
  try {
    const response = await fetch(STATS_URL, { headers: { 'User-Agent': 'saturnfn-discord-bot' }, signal: AbortSignal.timeout(8000) });
    const body = response.ok ? await response.json() : null;
    return ['online', 'inGame', 'inLobby', 'inMatch', 'matches', 'accounts'].every(key => Number.isInteger(body?.[key])) ? body : null;
  } catch { return null; }
}

const presence = () => ({ since: null, afk: false, status: stats ? 'online' : 'dnd',
  activities: [{ type: 4, name: 'Custom Status', state: stats ? `🎮 ${players(stats.inGame)} in game` : '🔴 Servers offline' }] });

async function syncChannels() {
  let category = [...channels.values()].find(channel => channel.type === 4 && channel.name === CATEGORY);
  if (!category) {
    category = remember(await api('POST', `/guilds/${GUILD}/channels`, { name: CATEGORY, type: 4, position: 0, permission_overwrites: LOCKED }));
    console.log(`Catégorie ${CATEGORY} créée.`);
  }
  for (const counter of COUNTERS) {
    const value = counter.value(stats);
    if (!value) continue;
    const name = `${counter.emoji} ${counter.key}: ${value}`;
    const channel = [...channels.values()].find(other => other.type === 2 && other.parent_id === category.id && other.name.includes(`${counter.key}:`));
    if (!channel) {
      remember(await api('POST', `/guilds/${GUILD}/channels`, { name, type: 2, parent_id: category.id, permission_overwrites: LOCKED }));
      continue;
    }
    if (channel.name === name || (nextRename.get(channel.id) ?? 0) > Date.now()) continue;
    nextRename.set(channel.id, Date.now() + RENAME_MS);
    try { remember(await api('PATCH', `/channels/${channel.id}`, { name })); }
    catch (error) { if (!error.retryAfter) throw error; nextRename.set(channel.id, Date.now() + error.retryAfter * 1000); }
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const previous = stats;
    stats = await readStats();
    if (Boolean(previous) !== Boolean(stats)) console.log(stats ? 'Compteurs SaturnFN joignables.' : `Compteurs SaturnFN injoignables (${STATS_URL}).`);
    const current = presence(), key = JSON.stringify(current);
    if (ready && key !== shown) { send(3, current); shown = key; }
    if (guildReady && Date.now() >= refusedUntil) await syncChannels();
  } catch (error) {
    if (error.status === 403) { refusedUntil = Date.now() + REFUSED_MS; console.error('Discord refuse de créer ou renommer les salons : donne au bot « Gérer les salons », « Voir les salons » et « Se connecter ».'); }
    else console.error(`Compteurs : ${error.message}`);
  } finally { busy = false; }
}

async function answer(message) {
  if (Date.now() < faqRefusedUntil) return;
  const reply = faq.reply(message, botId);
  if (!reply) return;
  try {
    await api('POST', `/channels/${reply.channelId}/messages`, reply.body);
    console.log(`Réponse automatique « ${reply.topic} » dans ${reply.channelId}.`);
  } catch (error) {
    if (error.status === 403) {
      faqRefusedUntil = Date.now() + REFUSED_MS;
      console.error(`Réponses automatiques refusées dans ${reply.channelId} : autorise Envoyer des messages et Voir l’historique des messages.`);
    } else console.error(`Réponse automatique : ${error.message}`);
  }
}

function hasServerInvite(message) {
  if (message.author?.bot || message.webhook_id) return false;
  return SERVER_INVITE.test(message.content ?? '') ||
    message.message_snapshots?.some(snapshot => SERVER_INVITE.test(snapshot.message.content ?? ''));
}

async function deleteInviteMessage({ id, channel_id: channelId }) {
  if (pendingInviteDeletes.has(id) || Date.now() < (inviteDeleteRefusedUntil.get(channelId) ?? 0)) return;
  pendingInviteDeletes.add(id);
  const route = `/channels/${channelId}/messages/${id}`;
  try {
    await api('DELETE', route).catch(async error => {
      if (!error.retryAfter) throw error;
      await delay(error.retryAfter * 1000);
      await api('DELETE', route);
    });
  } catch (error) {
    if (error.status === 403) {
      if (Date.now() >= (inviteDeleteRefusedUntil.get(channelId) ?? 0)) {
        inviteDeleteRefusedUntil.set(channelId, Date.now() + REFUSED_MS);
        console.error(`Filtre d’invitations Discord : autorise « Gérer les messages » dans ${channelId}.`);
      }
    } else if (error.status !== 404) console.error(`Filtre d’invitations Discord : ${error.message}`);
  } finally {
    pendingInviteDeletes.delete(id);
  }
}

const leave = id => api('DELETE', `/users/@me/guilds/${id}`)
  .then(() => console.log(`Serveur ${id} quitté : le bot ne reste que sur ${GUILD}.`), error => console.error(`Départ de ${id} : ${error.message}`));

function dispatch(type, data) {
  if (type === 'READY' || type === 'RESUMED') {
    ready = true;
    if (type === 'READY') {
      sessionId = data.session_id; resumeUrl = data.resume_gateway_url; botId = data.user.id;
      // Once per process: the old global commands go, account commands are registered on the guild.
      if (!commandsRegistered && data.application?.id) {
        commandsRegistered = true;
        const applicationId = data.application.id;
        (passwords ? passwords.register(applicationId) : api('PUT', `/applications/${applicationId}/commands`, []))
          .catch(error => { commandsRegistered = false; console.error(`Commandes Discord : ${error.message}`); });
      }
      console.log(`Connecté à Discord : ${data.user.username}${readsMessages ? ', réponses automatiques, filtres d’invitations et de mots actifs' : ''}.`);
    }
  } else if (type === 'GUILD_CREATE') {
    if (data.id !== GUILD) { void leave(data.id); return; }
    channels.clear();
    for (const channel of data.channels) remember(channel);
    emojis = guildEmojis(data.emojis);
    guildReady = true;
    void tick();
    void statusMonitor.tick();
    void serverMonitor.tick();
    void shopController?.tick();
    void dailyShop?.tick();
    void invites?.tick();
    void winterfest?.tick();
    void tutorial.tick();
    void bugs.tick();
    void autoRole.sweep();
  } else if (type === 'GUILD_DELETE' && data.id === GUILD) {
    guildReady = false;
    if (!data.unavailable) { channels.clear(); console.log('Retiré du serveur SaturnFN.'); }
  } else if (type.startsWith('CHANNEL_') && data.guild_id === GUILD) {
    if (type === 'CHANNEL_DELETE') channels.delete(data.id); else remember(data);
  } else if (type === 'GUILD_MEMBER_ADD' && data.guild_id === GUILD) {
    void autoRole.memberAdd(data);
  } else if (type === 'GUILD_MEMBER_UPDATE' && data.guild_id === GUILD) {
    void autoRole.memberUpdate(data);
  } else if (type === 'GUILD_MEMBER_REMOVE' && data.guild_id === GUILD) {
    autoRole.memberRemove(data);
  } else if (type === 'GUILD_EMOJIS_UPDATE' && data.guild_id === GUILD) {
    emojis = guildEmojis(data.emojis);
  } else if ((type === 'MESSAGE_CREATE' || type === 'MESSAGE_UPDATE') && data.guild_id === GUILD) {
    if (hasServerInvite(data)) void deleteInviteMessage(data);
    else if (wordFilter.check(data)) { /* being removed: no automatic answer */ }
    else if (type === 'MESSAGE_CREATE') { bugs.message(data); void answer(data); }
  } else if (type === 'INTERACTION_CREATE') {
    // Each controller answers only its own custom_id prefix (report:, shop:, invite:, winterfest:, tutorial:, password:) or command.
    void reports?.interaction(data);
    void passwords?.interaction(data);
    void shopController?.interaction(data);
    void dailyShop?.interaction(data);
    void invites?.interaction(data);
    void winterfest?.interaction(data);
    void tutorial.interaction(data);
  }
}

const send = (op, d) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op, d })); };

function connect() {
  const resuming = Boolean(sessionId);
  const socket = ws = new WebSocket(`${resuming ? resumeUrl : 'wss://gateway.discord.gg'}/?v=10&encoding=json`);
  socket.onmessage = ({ data }) => {
    const { op, d, s, t } = JSON.parse(data);
    if (s) seq = s;
    if (op === 0) dispatch(t, d);
    else if (op === 10) {
      // A heartbeat Discord never acknowledged means a dead connection: close it and resume.
      const heartbeat = () => { if (!acked) { socket.close(4000, 'zombie'); return; } acked = false; send(1, seq); };
      acked = true; clearInterval(beat);
      beat = setTimeout(() => { heartbeat(); beat = setInterval(heartbeat, d.heartbeat_interval); }, Math.random() * d.heartbeat_interval);
      if (resuming) send(6, { token: TOKEN, session_id: sessionId, seq });
      else {
        const initial = presence();
        shown = JSON.stringify(initial);
        send(2, { token: TOKEN, intents: intents(),
          properties: { os: process.platform, browser: 'saturnfn', device: 'saturnfn' }, presence: initial });
      }
    } else if (op === 11) acked = true;
    else if (op === 1) send(1, seq);
    else if (op === 7) socket.close(4000, 'reconnect');
    else if (op === 9) { if (!d) { sessionId = null; seq = null; } socket.close(4000, 'invalid session'); }
  };
  socket.onclose = ({ code, reason }) => {
    clearInterval(beat); ready = false;
    // 4014: the Message Content intent is off in the developer portal. Identify again with GUILDS only.
    if (code === 4014 && readsMessages) {
      readsMessages = false; sessionId = null; seq = null;
      console.error('Discord refuse la lecture des messages : active « Message Content Intent » dans le portail développeur (Bot). Réponses automatiques et filtre d’invitations coupés, compteurs et alertes continuent.');
      setTimeout(connect, 1000 + Math.random() * 4000);
      return;
    }
    // Still refused without it: the Server Members intent is off too. Identify without it, the Community role stops.
    if (code === 4014 && readsMembers) {
      readsMembers = false; sessionId = null; seq = null;
      console.error('Discord refuse la liste des membres : active « Server Members Intent » dans le portail développeur (Bot). Rôle Community automatique coupé.');
      setTimeout(connect, 1000 + Math.random() * 4000);
      return;
    }
    if (FATAL.has(code)) { console.error(`Discord refuse la connexion (${code} ${reason}) : vérifie le jeton.`); process.exit(CONFIG_EXIT); }
    if (code === 4007 || code === 4009) { sessionId = null; seq = null; }
    setTimeout(connect, 1000 + Math.random() * 4000);
  };
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { ws?.close(1000); process.exit(0); });

readStats().then(first => {
  stats = first;
  connect();
  setInterval(tick, POLL_MS);
  setInterval(() => void reports?.tick(), 3000);
  void statusMonitor.tick();
  setInterval(() => void statusMonitor.tick(), STATUS_POLL_MS);
  setInterval(() => void serverMonitor.tick(), SERVER_POLL_MS);
  setInterval(() => void shopController?.tick(), SHOP_POLL_MS);
  setInterval(() => void dailyShop?.tick(), SHOP_POLL_MS);
  setInterval(() => void invites?.tick(), INVITE_POLL_MS);
  setInterval(() => void winterfest?.tick(), WINTERFEST_POLL_MS);
  setInterval(() => void tutorial.tick(), TUTORIAL_POLL_MS);
  setInterval(() => void bugs.tick(), BUGS_POLL_MS);
  setInterval(() => void autoRole.tick(), AUTOROLE_POLL_MS);
});
