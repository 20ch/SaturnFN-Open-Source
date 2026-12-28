'use strict';
// Each participant observes the pawns visible on its own Mac. The VPS requires matching, recent observations from two
// other participants before it bans: a player's own report or a single host must never decide a sanction alone.

/** Checks eligible for a corroborated automatic ban (aim statistics normally wait for a human). */
const CHECKS = {
  fly: { label: 'Vol (fly)', autoBan: true },
  speed: { label: 'Vitesse impossible (speedhack)', autoBan: true },
  teleport: { label: 'Téléportation', autoBan: true },
  aim_snap: { label: 'Visée qui saute sur les cibles (aimbot)', autoBan: false },
  aim_lock: { label: 'Visée collée aux cibles (aimbot)', autoBan: false },
};
const BAN_DAYS = 30;
/** Accounts one host's reports may ban per UTC day; beyond, its reports wait for the admin (a forged host cannot empty the server). */
const HOST_BANS_PER_DAY = 3;
const CONFIRMATION_WINDOW_MS = 30000;
const REQUIRED_REPORTERS = 2;
const DAY_MS = 86400000;
// Fortnite's EPlayerBanReasons has no "cheating"; Exploiting is the closest reason this build displays.
const GAME_BAN_REASON = 'Exploiting';
const EVIDENCE_KEYS = 12;

const sanitizeText = (value, max = 200) => String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** An observer's report, checked field by field. Reporter identity always comes from its authenticated launcher. */
function parseReport({ account, check, verdict, detail, evidence } = {}) {
  if (typeof account !== 'string' || !/^[a-f0-9]{32}$/.test(account)) throw new Error('Joueur signalé invalide.');
  if (!Object.hasOwn(CHECKS, check)) throw new Error('Détection inconnue.');
  if (!['cheat', 'suspect'].includes(verdict)) throw new Error('Verdict de détection invalide.');
  const kept = {};
  if (evidence !== undefined) {
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw new Error('Preuves de détection invalides.');
    for (const [key, value] of Object.entries(evidence).slice(0, EVIDENCE_KEYS))
      if (/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key) && typeof value === 'number' && Number.isFinite(value)) kept[key] = Math.round(value * 100) / 100;
  }
  return { account, check, verdict, detail: sanitizeText(detail), evidence: kept };
}

/** What the VPS does with a parsed report: 'ban', 'review' (Discord only) or 'ignore', and why. */
function decide({ check, verdict }, { selfReport, reporterBlocked, reporterBansToday, alreadyBanned, autoBanAim = false,
  hostBansPerDay = HOST_BANS_PER_DAY, confirmations = 0 }) {
  if (alreadyBanned) return { action: 'ignore', why: 'already_banned' };
  if (verdict !== 'cheat') return { action: 'review', why: 'suspicion' };
  if (!CHECKS[check].autoBan && !autoBanAim) return { action: 'review', why: 'needs_human' };
  if (selfReport) return { action: 'review', why: 'self' };
  if (reporterBlocked) return { action: 'review', why: 'host_blocked' };
  if (reporterBansToday >= hostBansPerDay) return { action: 'review', why: 'host_quota' };
  if (confirmations < REQUIRED_REPORTERS) return { action: 'review', why: 'awaiting_confirmation' };
  return { action: 'ban', why: 'confirmed' };
}

/** The common_core `ban_status` of an active ban (FortniteGame McpBanInfo): the client's PlayerBannedScreen reads it. */
function banStatus(ban) {
  if (!ban) return {};
  const days = ban.expiresAt === null ? 36500 : Math.max(1, Math.ceil((ban.expiresAt - ban.createdAt) / DAY_MS));
  return { bRequiresUserAck: true, banReasons: [GAME_BAN_REASON], bBanHasStarted: true, banStartTimeUtc: new Date(ban.createdAt).toISOString(),
    banDurationDays: days, additionalInfo: banMessage(ban), exploitProgramName: ban.source === 'anticheat' ? 'SaturnFN Anti-Cheat' : '',
    competitiveBanReason: 'None' };
}

/** What the player reads on the ban screen and in matchmaking. */
function banMessage({ reason, source }) {
  const label = CHECKS[reason]?.label;
  return source === 'anticheat' ? `Triche détectée par SaturnFN Anti-Cheat : ${label ?? reason}.` : `Banni par l’admin SaturnFN : ${sanitizeText(reason, 160)}.`;
}

const frenchDate = time => new Date(time).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Paris' });
function bannedUntil(ban) {
  return ban.expiresAt === null ? 'Ton compte SaturnFN est banni définitivement.' : `Ton compte SaturnFN est banni jusqu’au ${frenchDate(ban.expiresAt)}.`;
}

// ---- Discord
const WEBHOOK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,100}$/;
const COLORS = { ban: 0xe02424, review: 0xf59e0b, unban: 0x16a34a, admin: 0x7c3aed };
// Pseudos allow _ and -: escaped so Discord never turns them into formatting.
const md = value => sanitizeText(value, 100).replace(/([\\_*~`|>#[\]()])/g, '\\$1') || '?';
const unix = time => Math.floor(time / 1000);
const WHY = { suspicion: 'simple suspicion d’un observateur', needs_human: 'détection de visée : à vérifier par un humain',
  self: 'le joueur ne peut pas confirmer lui-même son signalement',
  awaiting_confirmation: 'attente de deux observateurs distincts dans les 30 dernières secondes',
  host_blocked: 'cet observateur n’a plus le droit d’héberger', host_quota: `cet observateur a déjà contribué à ${HOST_BANS_PER_DAY} bans aujourd’hui` };

/** LateGame verdicts and flags (lategame-scoring.js), as the admin reads them on Discord and in saturnfn-admin lategame. */
const LATEGAME_LABELS = {
  contradiction: 'le tableau de l’hôte contredit ce qu’un invité a vu', impossible_table: 'le tableau de l’hôte est impossible',
  plan_mismatch: 'un joueur n’avait pas le plan de la partie', inventory_mismatch: 'un inventaire différent du plan',
  kill_before_landing: 'un kill avant l’atterrissage', no_witness: 'aucun témoin hors de l’équipe de l’hôte', too_short: 'partie trop courte',
  repeat_roster: 'les mêmes joueurs trop souvent aujourd’hui', shared_network: 'des adversaires sur le même réseau',
  unconfirmed_kills: 'des kills sans victime confirmée, retirés', outvoted_witness: 'un invité contredit, d’autres confirment',
  witness_objection: 'un invité contredit le serveur de match (payé selon le serveur)',
  forfeit_win: 'victoire par abandon', forfeit_limit: 'trop de victoires par abandon aujourd’hui : placement retenu',
  forfeit_too_early: 'abandon trop tôt : placement retenu', host_left: 'l’hôte a quitté avant la fin', host_blocked: 'hôte privé d’hébergement : ses points retenus',
  host_banned: 'hôte banni', match_not_finished: 'partie non terminée', no_host_report: 'aucun tableau de l’hôte',
  contradicted: 'contredit par plusieurs invités différents', impossible_tables: 'plusieurs tableaux impossibles',
};
/** A LateGame moderation event: a disputed result, a settled one to look at, a host losing hosting, an admin correction. */
function lateGameEmbed(event) {
  const label = value => LATEGAME_LABELS[value] ?? value;
  const fields = [{ name: 'Partie', value: `LateGame ${event.format === 'duo' ? 'Duo' : 'Solo'} · \`${String(event.matchId ?? '?').slice(0, 12)}\``, inline: true }];
  if (event.hostName) fields.push({ name: 'Hôte', value: md(event.hostName), inline: true });
  if (event.players?.length) fields.push({ name: 'Joueurs', value: event.players.map(player => md(player.name)).join(', ').slice(0, 1000), inline: false });
  if (event.reason) fields.push({ name: 'Raison', value: md(label(event.reason)), inline: false });
  if (event.reporterName) fields.push({ name: 'Signalé par', value: md(event.reporterName), inline: true });
  if (event.why) fields.push({ name: 'Pourquoi', value: md(label(event.why)), inline: false });
  if (event.flags?.length) fields.push({ name: 'À vérifier', value: event.flags.map(flag => `• ${sanitizeText(label(flag), 120)}`).join('\n').slice(0, 1000), inline: false });
  if (event.results?.length) fields.push({ name: 'Résultat', value: event.results.map(result =>
    `${md(result.name)} : ${result.placement === 1 ? "1er" : `${result.placement}ᵉ`}, ${result.kills} kill${result.kills > 1 ? 's' : ''}, +${result.earned}`).join('\n').slice(0, 1000), inline: false });
  if (event.points !== undefined) fields.push({ name: 'Correction', value: `${md(event.displayName)} : ${event.points > 0 ? '+' : ''}${event.points} Hype (${md(event.note ?? '')})`, inline: false });
  const title = { disputed: '⚖️ LateGame : résultat contesté, aucun point', flagged: '🔎 LateGame : partie payée, à vérifier',
    host_blocked: '⛔ LateGame : hébergement retiré automatiquement', reverted: '↩️ LateGame : points de la partie repris par l’admin',
    adjusted: '✏️ LateGame : Hype corrigée par l’admin' }[event.event] ?? 'LateGame';
  const color = event.event === 'host_blocked' || event.event === 'disputed' ? COLORS.ban : event.event === 'flagged' ? COLORS.review : COLORS.admin;
  const footer = event.event === 'host_blocked' ? 'saturnfn-admin hosting <compte> on pour le rétablir' : 'saturnfn-admin lategame-match <partie> pour le détail';
  return { title, color, fields, footer: { text: `SaturnFN Anti-Cheat · ${footer}` }, timestamp: new Date(event.time).toISOString() };
}

/** One Discord embed of a moderation event stored in the outbox (store.queueModeration). */
function embed(kind, event) {
  if (kind === 'lategame') return lateGameEmbed(event);
  const fields = [{ name: 'Joueur', value: `${md(event.displayName)} (\`${event.accountId}\`)`, inline: false }];
  if (event.check) fields.push({ name: 'Détection', value: md(CHECKS[event.check]?.label ?? event.check), inline: true });
  if (event.verdict) fields.push({ name: 'Verdict de l’observateur', value: event.verdict === 'cheat' ? 'Triche' : 'Suspicion', inline: true });
  if (event.matchId) fields.push({ name: 'Partie', value: `${md(event.mode ?? '?')} · \`${String(event.matchId).slice(0, 12)}\``, inline: true });
  if (event.hostName) fields.push({ name: 'Signalé par', value: event.self ? 'son propre Mac' : md(event.hostName), inline: true });
  if (event.confirmations !== undefined) fields.push({ name: 'Confirmations indépendantes', value: String(event.confirmations), inline: true });
  if (event.detail) fields.push({ name: 'Détail', value: md(event.detail), inline: false });
  const evidence = Object.entries(event.evidence ?? {}).map(([key, value]) => `${key} = ${value}`).join('\n');
  if (evidence) fields.push({ name: 'Mesures', value: `\`\`\`\n${evidence.slice(0, 900)}\n\`\`\``, inline: false });
  if (event.expiresAt !== undefined) fields.push({ name: 'Sanction', value: event.expiresAt === null ? 'Ban définitif'
    : `Ban de ${event.days} jours, jusqu’au <t:${unix(event.expiresAt)}:F>`, inline: false });
  if (event.why && WHY[event.why]) fields.push({ name: 'Pas de ban automatique', value: WHY[event.why], inline: false });
  if (event.reason && kind !== 'anticheat') fields.push({ name: 'Raison', value: md(event.reason), inline: false });
  const title = { anticheat: event.banned ? '🚫 Tricheur banni' : '⚠️ Triche suspectée : à vérifier', ban: '🔨 Joueur banni par l’admin',
    unban: '✅ Joueur débanni' }[kind];
  const color = kind === 'unban' ? COLORS.unban : kind === 'ban' ? COLORS.admin : event.banned ? COLORS.ban : COLORS.review;
  const footer = kind === 'unban' ? 'saturnfn-admin bans pour la liste' : event.banned || kind === 'ban' ? 'saturnfn-admin unban <compte> pour lever le ban'
    : 'saturnfn-admin ban <compte> pour bannir';
  return { title, color, fields, footer: { text: `SaturnFN Anti-Cheat · ${footer}` }, timestamp: new Date(event.time).toISOString() };
}

/** Sends the outbox's events to the Discord webhook, one at a time, honouring Discord's rate limits. Without a URL, events stay
 *  stored (saturnfn-admin cheats shows the reports) and nothing leaves the VPS. */
function createDiscordNotifier({ url, store, fetchImpl = globalThis.fetch, log = console.log, clock = Date.now }) {
  if (url && !WEBHOOK.test(url)) throw new Error('SATURNFN_DISCORD_WEBHOOK invalide : une adresse https://discord.com/api/webhooks/<id>/<jeton> est attendue.');
  let busy = false, waitUntil = 0;
  async function flush() {
    if (!url || busy || clock() < waitUntil) return;
    busy = true;
    try {
      for (const event of store.pendingModeration(10)) {
        let response;
        try {
          response = await fetchImpl(`${url}?wait=true`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'SaturnFN Anti-Cheat', allowed_mentions: { parse: [] }, embeds: [embed(event.kind, event.payload)] }) });
        } catch (error) { log(`Discord injoignable : ${sanitizeText(error.message, 120)}`); waitUntil = clock() + 30000; return; }
        if (response.status === 429) {
          const body = await response.json().catch(() => ({}));
          waitUntil = clock() + Math.min(60000, Math.max(1000, Number(body.retry_after) * 1000 || 5000));
          return;
        }
        await response.arrayBuffer().catch(() => {});
        if (response.status >= 500) { waitUntil = clock() + 30000; return; }
        // Discord would refuse a rejected embed forever: it is dropped, with a line in the journal.
        if (response.status >= 400) log(`Discord a refusé l’événement de modération ${event.id} (HTTP ${response.status}).`);
        store.markModerationSent(event.id);
      }
    } finally { busy = false; }
  }
  return { flush, enabled: Boolean(url) };
}

module.exports = { CHECKS, BAN_DAYS, HOST_BANS_PER_DAY, CONFIRMATION_WINDOW_MS, REQUIRED_REPORTERS, GAME_BAN_REASON, WEBHOOK, LATEGAME_LABELS, parseReport, decide,
  banStatus, banMessage, bannedUntil, embed, createDiscordNotifier, sanitizeText };
