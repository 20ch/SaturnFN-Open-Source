'use strict';
// Invite codes on demand. A pinned panel in #🎫・invitation-codes opens a short form; the bot checks the member's Discord account against
// alts (account age, Discord's own spam flag, one code per member, a banned earlier account), sends the
// code in DMs and writes every step to the staff log channel, where a button revokes a code the staff does not trust.
// The codes themselves come from the account service (POST /internal/discord/*, server.js), which keeps one per member.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// #🎫・invitation-codes, #moderator-logs, #📁・download, #📑・rules, #💬・general and #📁・bug-reports.
const PANEL_CHANNEL = '9000000000047593572', LOG_CHANNEL = '9000000000085932908', DOWNLOAD_CHANNEL = '9000000000074678536';
const RULES_CHANNEL = '9000000000021720324', GENERAL_CHANNEL = '9000000000028837367', BUGS_CHANNEL = '9000000000092888027';
const SITE = 'https://saturnfn.invalid', LOGO = `${SITE}/assets/saturn-logo.png`;
const RULES = { minAccountDays: 30 };
// The panel is checked again (still there, still current) this often.
const POLL_MS = 10 * 60000, REFUSED_MS = 10 * 60000;
// A member clicking again and again for the same refusal is logged once per 10 minutes.
const LOG_REPEAT_MS = 10 * 60000;
const DAY = 86400000, DISCORD_EPOCH = 1420070400000n;
const COLORS = { panel: 0x5865f2, sent: 0x57f287, again: 0x3ba55d, refused: 0xed4245, revoked: 0x99aab5, failed: 0xfee75c };
const EPHEMERAL = 1 << 6;
// The user flag Discord sets on accounts it believes are spammers (undocumented, but sent in public_flags).
const SPAMMER = 1 << 20;
// Guild member flags.
const DID_REJOIN = 1 << 0, QUARANTINED_USERNAME = 1 << 7;
const ADMINISTRATOR = 8n, VIEW_CHANNEL = 1n << 10n;
const ID = { request: 'invite:request', form: 'invite:form', revoke: 'invite:revoke:' };
const SOURCES = [['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['friend', 'A friend'], ['discord', 'Another Discord server'], ['other', 'Somewhere else']];
const UNAVAILABLE = 'Invite codes are unavailable right now. Try again in a few minutes.';

const short = (value, limit) => { const text = String(value ?? ''); return text.length > limit ? `${text.slice(0, limit - 1)}…` : text; };
// Members' answers are shown to the staff as plain text: no headings, links, mentions or code blocks of their own.
const safe = value => String(value).replace(/([\\`*_~|>\[\]<#])/g, '\\$1');
const seconds = time => Math.floor(time / 1000);
const createdAt = id => Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
const when = time => `<t:${seconds(time)}:f> (<t:${seconds(time)}:R>)`;
const userName = user => user.global_name && user.global_name !== user.username ? `${user.global_name} (@${user.username})` : `@${user.username}`;
const avatarUrl = user => user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
  : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
const notice = content => ({ content: short(content, 2000), flags: EPHEMERAL, allowed_mentions: { parse: [] } });

/** Thresholds from the bot's environment; a wrong value stops the bot rather than silently weakening the checks. */
function readRules(env = process.env) {
  const number = (name, fallback, max) => {
    if (env[name] === undefined || env[name] === '') return fallback;
    if (!/^\d{1,5}$/.test(env[name]) || Number(env[name]) > max) throw new Error(`${name}=${env[name]} invalide : un entier de 0 à ${max}.`);
    return Number(env[name]);
  };
  return { minAccountDays: number('SATURNFN_INVITE_MIN_ACCOUNT_DAYS', RULES.minAccountDays, 3650) };
}

/** What the member's Discord account shows: a refusal stops the request, a warning only goes to the staff log. */
function inspectMember(member, now, rules = RULES, supportChannel = PANEL_CHANNEL) {
  const user = member.user, created = createdAt(user.id), joined = Date.parse(member.joined_at ?? '');
  const refusals = [], warnings = [], flags = Number(user.public_flags ?? 0) | Number(user.flags ?? 0), memberFlags = Number(member.flags ?? 0);
  const oldEnoughAt = created + rules.minAccountDays * DAY;
  if (now < oldEnoughAt) refusals.push({ code: 'young_account', log: `Discord account younger than ${rules.minAccountDays} days`,
    message: `Your Discord account is too new: it must be at least ${rules.minAccountDays} days old to get an invite code. Come back <t:${Math.ceil(oldEnoughAt / 1000)}:R>.` });
  if (member.pending) refusals.push({ code: 'pending', log: 'Has not accepted the server rules yet',
    message: 'Accept the server rules first, then click the button again.' });
  if (flags & SPAMMER) refusals.push({ code: 'spammer', log: 'Flagged as a likely spammer by Discord',
    message: `Discord flagged this account as suspicious, so it cannot get a code automatically. Ask the staff in <#${supportChannel}>.` });
  if (memberFlags & QUARANTINED_USERNAME) refusals.push({ code: 'quarantined', log: 'Name quarantined by AutoMod',
    message: 'AutoMod blocked your name on this server. Change it, then try again.' });
  if (!user.avatar && !member.avatar) warnings.push('No profile picture');
  if (now - created < 90 * DAY) warnings.push('Discord account less than 90 days old');
  if (memberFlags & DID_REJOIN) warnings.push('Left and rejoined the server');
  if (/\d{4,}$/.test(user.username ?? '')) warnings.push('Username ends with a long number');
  return { createdAt: created, joinedAt: Number.isFinite(joined) ? joined : null, refusals, warnings };
}

/** The form's answers, from text inputs and selects, inside labels (type 18) or older action rows. */
function readAnswers(components = []) {
  const inputs = components.flatMap(component => component.component ? [component.component] : component.components || []);
  const input = id => inputs.find(item => item.custom_id === id);
  const text = id => String(input(id)?.value ?? '').trim();
  const choice = id => input(id)?.values?.[0] ?? null;
  return { mac: text('mac'), source: choice('source'), why: text('why'), alts: choice('alts'), rules: choice('rules') };
}

/** Null when the answers are acceptable, else the refusal to show and log. */
function checkAnswers(answers, supportChannel = PANEL_CHANNEL) {
  if (answers.alts === 'other') return { code: 'second_account', log: 'Says they already have a SaturnFN account',
    message: `Each person gets one SaturnFN account. If you lost access to yours, ask the staff in <#${supportChannel}>.` };
  if (answers.rules !== 'accept') return { code: 'rules_declined', log: 'Did not accept the rules',
    message: 'You need to accept the rules to get an invite code.' };
  if (answers.alts !== 'only' || !SOURCES.some(([value]) => value === answers.source) || answers.mac.length < 2 || answers.mac.length > 80)
    return { code: 'incomplete', log: 'Incomplete form', message: 'Some answers were missing. Click the button again and fill in every question.' };
  if (answers.why.length < 20 || answers.why.split(/\s+/).filter(Boolean).length < 3) return { code: 'short_answer', log: 'Answer to "why" too short',
    message: 'Tell us in a sentence why you want to join (at least 3 words), then click the button again.' };
  return null;
}

function panelMessage(rules = RULES) {
  return {
    embeds: [{ color: COLORS.panel, title: '🎟️ Get your SaturnFN invite code',
      description: 'SaturnFN accounts are invite-only. Click the button below, answer 5 quick questions, and the bot sends your personal code in DMs.',
      fields: [{ name: 'Before you start', value: [
        `• Read the rules in <#${RULES_CHANNEL}>`,
        '• Allow DMs from this server: server name › **Privacy Settings** › **Direct Messages**',
        `• Your Discord account must be at least **${rules.minAccountDays} days** old`,
        '• One code per person: alt accounts are refused and banned',
        '• Your code creates one account. Never share or sell it.'].join('\n') }],
      thumbnail: { url: LOGO }, footer: { text: 'Every request is checked and logged for the staff.' } }],
    components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: ID.request, label: 'Request an invite code', emoji: { name: '🎟️' } }] }],
    allowed_mentions: { parse: [] },
  };
}

const label = (text, description, component) => ({ type: 18, label: text, ...(description && { description }), component });
const options = list => list.map(([value, text]) => ({ label: text, value }));
function formModal() {
  return { custom_id: ID.form, title: 'SaturnFN invite request', components: [
    label('Which Mac will you play on?', 'Model, chip and memory', { type: 4, custom_id: 'mac', style: 1, min_length: 2, max_length: 80,
      required: true, placeholder: 'MacBook Air M1 · 8 GB' }),
    label('How did you find SaturnFN?', null, { type: 3, custom_id: 'source', required: true, min_values: 1, max_values: 1,
      placeholder: 'Choose one', options: options(SOURCES) }),
    label('Why do you want to join?', 'A sentence or two is enough.', { type: 4, custom_id: 'why', style: 2, min_length: 20, max_length: 400,
      required: true, placeholder: 'I want to play Chapter 2 Season 3 again with my friends…' }),
    label('Will this be your only SaturnFN account?', 'One account per person. Alt accounts get banned.', { type: 3, custom_id: 'alts',
      required: true, min_values: 1, max_values: 1, options: options([['only', 'Yes, it will be my only account'], ['other', 'No, I already have one']]) }),
    label('Do you accept the rules?', 'No cheating, no alts, never share or sell your code.', { type: 3, custom_id: 'rules',
      required: true, min_values: 1, max_values: 1, options: options([['accept', 'I accept the rules'], ['decline', 'I do not accept them']]) }),
  ] };
}

function dmMessage(code, { again = false, downloadChannel = DOWNLOAD_CHANNEL } = {}) {
  return {
    embeds: [{ color: COLORS.sent, title: again ? '🎟️ Your SaturnFN invite code (again)' : '🎟️ Your SaturnFN invite code',
      description: `\`\`\`\n${code}\n\`\`\`\nThis code is linked to your Discord account and creates **one** SaturnFN account.`,
      fields: [
        { name: '1 · Download the launcher', value: `Get it on <${SITE}> or in <#${downloadChannel}>, open the .dmg and drag SaturnFN into Applications.` },
        { name: '2 · Create your account', value: 'Open SaturnFN, choose **I have an invitation code**, pick a username and a password, then paste this code.' },
        { name: '3 · Play', value: 'Click **Play**. The first launch under Rosetta can take a few minutes.' },
        { name: 'Rules', value: 'Never share or sell your code. Alt accounts and cheating get banned.' },
        { name: 'Need help?', value: `Ask in <#${GENERAL_CHANNEL}>, or report a problem in <#${BUGS_CHANNEL}>.` },
      ],
      thumbnail: { url: LOGO }, footer: { text: 'SaturnFN · keep this code private' } }],
    allowed_mentions: { parse: [] },
  };
}

const fallbackText = (code, again) => `${again ? 'You already have an invite code, but' : 'Your invite code is ready, but'} I could not DM you (your DMs are closed). ` +
  `Only you can see this message:\n\`\`\`\n${code}\n\`\`\`\nDownload the launcher on <${SITE}>, choose **I have an invitation code** and paste it. Never share it.`;

const TITLES = { sent: '✅ Invite code sent', again: '🔁 Invite code sent again', refused: '⛔ Request refused', failed: '⚠️ Request failed' };
const RISK = count => count === 0 ? '🟢 low risk' : count <= 2 ? '🟡 check' : '🔴 suspicious';
const choiceLabel = (list, value) => list.find(([key]) => key === value)?.[1] ?? '—';

/** One staff log entry: who asked, what their Discord account looks like, their answers and what the bot did. */
function logMessage({ kind, member, inspection, answers = null, invite = null, delivery = null, reason = null, now }) {
  const user = member.user, field = (name, value, inline = false) => ({ name, value: short(value || '—', 1024), inline });
  const fields = [
    field('Member', `<@${user.id}> · ${safe(userName(user))}`),
    field('Discord account', `Created ${when(inspection.createdAt)}`, true),
    field('On the server', inspection.joinedAt ? `Joined ${when(inspection.joinedAt)}` : 'Unknown', true),
    field(`Signals · ${RISK(inspection.warnings.length)}`, inspection.warnings.length ? inspection.warnings.map(item => `• ${item}`).join('\n') : 'None'),
  ];
  if (reason) fields.push(field('Reason', reason));
  if (answers) fields.push(
    field('Mac', safe(short(answers.mac, 200)), true),
    field('Found SaturnFN via', choiceLabel(SOURCES, answers.source), true),
    field('Why they want to join', safe(short(answers.why, 1000))),
    field('Only account · rules', `${answers.alts === 'only' ? 'Only account' : answers.alts === 'other' ? 'Already has one' : '—'} · ${answers.rules === 'accept' ? 'Accepted' : 'Not accepted'}`));
  if (invite) {
    const state = invite.revokedAt ? 'revoked' : invite.usedAt ? `used by **${safe(invite.account?.username ?? 'a deleted account')}**` : 'not used yet';
    fields.push(field('Code', `\`${invite.code}\` · ${state}${invite.sentCount > 1 ? ` · sent ${invite.sentCount} times` : ''}`, true));
    if (invite.banned || invite.disabled) fields.push(field('SaturnFN account', `${safe(invite.account?.username ?? '?')} is ${invite.banned ? 'banned' : 'disabled'}`, true));
  }
  if (delivery) fields.push(field('Delivery', delivery === 'dm' ? 'Direct message' : 'DMs closed: shown privately in the channel', true));
  const revocable = invite && !invite.usedAt && !invite.revokedAt && (kind === 'sent' || kind === 'again');
  return {
    embeds: [{ color: COLORS[kind], title: TITLES[kind], fields, thumbnail: { url: avatarUrl(user) },
      footer: { text: `Discord ID ${user.id}` }, timestamp: new Date(now).toISOString() }],
    components: revocable ? [{ type: 1, components: [{ type: 2, style: 4, custom_id: `${ID.revoke}${user.id}`, label: 'Revoke code', emoji: { name: '🚫' } }] }] : [],
    allowed_mentions: { parse: [] },
  };
}

/** The account service's internal invite routes, reachable from the VPS only. */
function createInviteService({ url, key, fetchImpl = fetch, timeoutMs = 2000 }) {
  const call = async (route, body) => {
    const response = await fetchImpl(`${url}${route}`, { method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'saturnfn-discord-bot' }, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`${route} : ${response.status} ${payload.error ?? ''}`.trim());
      error.status = response.status; error.code = payload.error;
      throw error;
    }
    return payload;
  };
  return {
    status: async discordId => (await call('/internal/discord/invite', { discordId })).invite,
    issue: ({ discordId, discordName }) => call('/internal/discord/invites', { discordId, discordName }),
    revoke: async discordId => (await call('/internal/discord/invite-revoke', { discordId })).invite,
  };
}

function createInviteController({ api, guild, service, stateFile, channel = PANEL_CHANNEL, logChannel = LOG_CHANNEL, downloadChannel = DOWNLOAD_CHANNEL,
  rules = RULES, canSend = () => true, clock = Date.now, log = console.log }) {
  let busy = false, refusedUntil = 0;
  // Members whose form is being handled: a second click waits for the first answer instead of racing it.
  // `resent`: when a member may get their code in DMs again, so clicking in a loop does not flood their DMs and the log.
  const pending = new Set(), logged = new Map(), resent = new Map();

  const read = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  const write = state => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };

  /** Keeps one current panel in the channel: posted (and pinned) when missing, edited when its text changed. */
  async function tick() {
    if (busy || !canSend() || clock() < refusedUntil) return;
    busy = true;
    try {
      const body = panelMessage(rules), version = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16), state = read();
      if (state.messageId && state.channel === channel) {
        try {
          if (state.version === version) await api('GET', `/channels/${channel}/messages/${state.messageId}`);
          else { await api('PATCH', `/channels/${channel}/messages/${state.messageId}`, body); write({ ...state, version }); log('Panneau des codes d’invitation mis à jour.'); }
          return;
        } catch (error) { if (error.status !== 404) throw error; }
      }
      const message = await api('POST', `/channels/${channel}/messages`, body);
      write({ channel, messageId: message.id, version });
      log(`Panneau des codes d’invitation publié dans ${channel}.`);
      try { await api('PUT', `/channels/${channel}/messages/pins/${message.id}`); }
      catch (error) { log(`Panneau des codes d’invitation non épinglé (${error.status ?? error.message}) : épingle-le à la main ou donne au bot « Épingler des messages ».`); }
    } catch (error) {
      refusedUntil = clock() + (error.retryAfter ? error.retryAfter * 1000 : REFUSED_MS);
      log(error.status === 403 ? `Codes d’invitation : autorise Voir le salon, Envoyer des messages et Intégrer des liens dans ${channel}.`
        : `Panneau des codes d’invitation : ${error.message}`);
    } finally { busy = false; }
  }

  async function record({ dedupe = null, ...entry }) {
    const id = entry.member.user.id, now = clock();
    if (dedupe) {
      const key = `${id}:${dedupe}`;
      if ((logged.get(key) ?? 0) > now) return;
      if (logged.size > 1000) for (const [other, until] of logged) if (until <= now) logged.delete(other);
      logged.set(key, now + LOG_REPEAT_MS);
    }
    log(`Code d’invitation (${entry.kind}) pour ${id}${entry.reason ? ` : ${entry.reason}` : ''}.`);
    try { await api('POST', `/channels/${logChannel}/messages`, logMessage({ ...entry, now })); }
    catch (error) { log(`Journal des codes d’invitation (${logChannel}) : ${error.message}`); }
  }

  /** True when the DM arrived; closed DMs (403) are the member's setting, anything else is worth a journal line. */
  async function deliver(userId, code, again) {
    try {
      const dm = await api('POST', '/users/@me/channels', { recipient_id: userId });
      await api('POST', `/channels/${dm.id}/messages`, dmMessage(code, { again, downloadChannel }));
      return true;
    } catch (error) {
      if (error.status !== 403) log(`MP du code d’invitation à ${userId} : ${error.message}`);
      return false;
    }
  }

  /** The member already has a code: send it again while it is unused, otherwise say why there is no other. */
  async function existing({ member, inspection, invite, answers = null, say, prepare = async () => {} }) {
    const reasons = invite.banned || invite.disabled
      ? ['account_banned', `Their SaturnFN account ${invite.account?.username ?? ''} is ${invite.banned ? 'banned' : 'disabled'}`,
        'Your SaturnFN account is banned, so you cannot get a new invite code.']
      : invite.revokedAt ? ['revoked', 'The staff revoked their code', `The staff refused your invite request. If you think this is a mistake, ask in <#${channel}>.`]
      : invite.usedAt ? ['already_used', `Already created the account ${invite.account?.username ?? '(deleted)'} with their code`,
        `You already created your SaturnFN account with your invite code (<t:${seconds(Date.parse(invite.usedAt))}:D>). One account per person: if you lost your password, ask the staff in <#${channel}>.`]
      : null;
    if (reasons) {
      await say(reasons[2]);
      await record({ kind: 'refused', member, inspection, invite, answers, reason: reasons[1], dedupe: answers ? null : reasons[0] });
      return;
    }
    const id = member.user.id, now = clock();
    if ((resent.get(id) ?? 0) > now) {
      await say(`I already sent your invite code a moment ago. Check your DMs and message requests, or try again <t:${Math.ceil(resent.get(id) / 1000)}:R>.`);
      return;
    }
    if (resent.size > 1000) for (const [other, until] of resent) if (until <= now) resent.delete(other);
    resent.set(id, now + LOG_REPEAT_MS);
    await prepare();
    const delivered = await deliver(id, invite.code, true);
    await say(delivered ? '🔁 You already have an invite code: I sent it to you again in DMs.' : fallbackText(invite.code, true));
    await record({ kind: 'again', member, inspection, invite, answers, delivery: delivered ? 'dm' : 'private' });
  }

  async function request(event, member, respond, reply, finish) {
    const user = member.user, inspection = inspectMember(member, clock(), rules, channel);
    if (pending.has(user.id)) { await reply('Your request is already being processed. Check your DMs in a moment.'); return; }
    let invite;
    try { invite = await service.status(user.id); }
    catch (error) {
      await reply(UNAVAILABLE);
      await record({ kind: 'failed', member, inspection, reason: `Account service unreachable (${error.message})`, dedupe: 'unavailable' });
      return;
    }
    if (invite) {
      let deferred = false;
      await existing({ member, inspection, invite, say: text => deferred ? finish(text) : reply(text),
        prepare: async () => { await respond({ type: 5, data: { flags: EPHEMERAL } }); deferred = true; } });
      return;
    }
    const refusal = inspection.refusals[0];
    if (refusal) { await reply(refusal.message); await record({ kind: 'refused', member, inspection, reason: refusal.log, dedupe: refusal.code }); return; }
    await respond({ type: 9, data: formModal() });
  }

  async function submit(event, member, respond, reply, finish) {
    const user = member.user;
    if (pending.has(user.id)) { await reply('Your request is already being processed. Check your DMs in a moment.'); return; }
    pending.add(user.id);
    try {
      // The service and the DM can take longer than the 3 seconds Discord waits for a first answer.
      await respond({ type: 5, data: { flags: EPHEMERAL } });
      const inspection = inspectMember(member, clock(), rules, channel), answers = readAnswers(event.data.components);
      const refusal = inspection.refusals[0] ?? checkAnswers(answers, channel);
      if (refusal) { await finish(refusal.message); await record({ kind: 'refused', member, inspection, answers, reason: refusal.log }); return; }
      let invite;
      try { invite = await service.issue({ discordId: user.id, discordName: user.username }); }
      catch (error) {
        const quota = error.code === 'invite_quota';
        await finish(quota ? 'Too many invite codes were requested in the last hour. Try again a bit later.' : UNAVAILABLE);
        await record({ kind: quota ? 'refused' : 'failed', member, inspection, answers,
          reason: quota ? 'Hourly limit of invite codes reached' : `Account service unreachable (${error.message})` });
        return;
      }
      if (!invite.created) { await existing({ member, inspection, invite, answers, say: finish }); return; }
      const delivered = await deliver(user.id, invite.code, false);
      await finish(delivered ? '✅ Done! Your invite code is in your DMs, with everything you need to create your account.' : fallbackText(invite.code, false));
      await record({ kind: 'sent', member, inspection, answers, invite, delivery: delivered ? 'dm' : 'private' });
    } finally { pending.delete(user.id); }
  }

  /** The staff's Revoke button under a log entry: the unused code stops working and the entry shows who revoked it. */
  async function revoke(event, discordId, respond, reply) {
    let permissions = 0n;
    try { permissions = BigInt(event.member?.permissions ?? '0'); } catch { /* invalid permission field */ }
    if (event.type !== 3 || event.guild_id !== guild || (event.channel_id ?? event.channel?.id) !== logChannel || !event.member?.user?.id ||
        !(permissions & (ADMINISTRATOR | VIEW_CHANNEL)) || !/^\d{15,21}$/.test(discordId)) {
      await reply('Only the staff can revoke invite codes, from the log channel.'); return;
    }
    let invite;
    try { invite = await service.revoke(discordId); }
    catch (error) { log(`Révocation du code d’invitation de ${discordId} : ${error.message}`); await reply(UNAVAILABLE); return; }
    if (!invite) { await reply('This member has no invite code any more.'); return; }
    if (invite.usedAt) {
      await reply(`Too late: this code already created the account **${safe(invite.account?.username ?? 'deleted')}**. Ban it with \`saturnfn-admin ban\` if needed.`);
      return;
    }
    const staff = event.member.user, old = event.message?.embeds?.[0] ?? {};
    const embed = { title: '🚫 Invite code revoked', color: COLORS.revoked, fields: [...(old.fields ?? []).map(({ name, value, inline }) => ({ name, value, inline })),
      { name: 'Revoked', value: `By <@${staff.id}> <t:${seconds(clock())}:R>. The code no longer works and the member cannot ask again.` }],
      ...(old.thumbnail?.url && { thumbnail: { url: old.thumbnail.url } }), ...(old.footer?.text && { footer: { text: old.footer.text } }),
      ...(old.timestamp && { timestamp: old.timestamp }) };
    await respond({ type: 7, data: { embeds: [embed], components: [], allowed_mentions: { parse: [] } } });
    log(`Code d’invitation de ${discordId} révoqué par ${staff.id}.`);
  }

  async function interaction(event) {
    const custom = event.data?.custom_id;
    if (typeof custom !== 'string' || !custom.startsWith('invite:')) return false;
    let answered = false;
    const respond = async body => { await api('POST', `/interactions/${event.id}/${event.token}/callback`, body); answered = true; };
    const reply = content => respond({ type: 4, data: notice(content) });
    const finish = content => api('PATCH', `/webhooks/${event.application_id}/${event.token}/messages/@original`,
      { content: short(content, 2000), allowed_mentions: { parse: [] } });
    try {
      if (custom.startsWith(ID.revoke)) { await revoke(event, custom.slice(ID.revoke.length), respond, reply); return true; }
      const member = event.member;
      if (event.guild_id !== guild || !member?.user?.id || member.user.bot) { await reply('Invite codes are only available on the SaturnFN server.'); return true; }
      if (custom === ID.request && event.type === 3) await request(event, member, respond, reply, finish);
      else if (custom === ID.form && event.type === 5) await submit(event, member, respond, reply, finish);
      else await reply('This button is out of date. Use the pinned invite panel.');
    } catch (error) {
      log(`Codes d’invitation : ${error.message}`);
      // A controlled message for the member; details stay in the journal.
      try { await (answered ? finish(UNAVAILABLE) : reply(UNAVAILABLE)); } catch { /* Discord is unreachable or the interaction expired. */ }
    }
    return true;
  }

  return { tick, interaction };
}

module.exports = { PANEL_CHANNEL, LOG_CHANNEL, POLL_MS, RULES, readRules, inspectMember, readAnswers, checkAnswers, panelMessage, formModal,
  dmMessage, logMessage, createInviteService, createInviteController };
