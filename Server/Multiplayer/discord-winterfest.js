'use strict';
// Winterfest on Discord: one panel in #winterfest, edited each Paris midnight with the day's present (winterfest.js), and a
// button that opens it. The account service (POST /internal/discord/winterfest) checks the member's linked account and grants.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { KIND, CONSOLATION_VBUCKS, winterfestState } = require('./winterfest');

const WINTERFEST_CHANNEL = '9000000000038251156', INVITE_CHANNEL = '9000000000047593572';
const SITE = 'https://saturnfn.invalid', LOGO = `${SITE}/assets/saturn-logo.png`;
// Served by the game service from Tools/Lobby/Season13/images (deploy.sh copies them).
const IMAGES = { party: `${SITE}/images/winterfest-party.png`, cabin: `${SITE}/images/winterfest-cabin.png` };
const POLL_MS = 5 * 60000, REFUSED_MS = 10 * 60000;
const COLORS = { panel: 0xd6303f, grand: 0xf5c542, gift: 0x2ecc71, nope: 0x5d6d7e, coal: 0x2c2f33, over: 0x5dade2 };
const EPHEMERAL = 1 << 6;
const OPEN = 'winterfest:open';

const at = (time, style = 'R') => `<t:${Math.floor(time / 1000)}:${style}>`;
const kindLine = gift => gift.kind === 'vbucks' ? `${KIND.vbucks.emoji} Straight into your wallet`
  : `${KIND[gift.kind].emoji} ${gift.rarity} ${KIND[gift.kind].label}`;
// The reaction under an opened present: the same one for a member all day, another one tomorrow.
const REACTIONS = [
  'Santa approved. The elves are crying, they wanted it.',
  'Unwrapped faster than a panic edit in storm surge.',
  'Christmas came early. Well, late. Whatever, it came.',
  'Wrapping paper everywhere. Someone clean that up.',
  'The reindeer voted. It was unanimous. Rudolph abstained.',
  'Gift secured. No bots were harmed in the making of this present.',
];
const reaction = (discordId, day) => REACTIONS[crypto.createHash('sha256').update(`${discordId}:${day}`).digest()[0] % REACTIONS.length];

function panelMessage(state) {
  if (state.phase === 'before') return {
    embeds: [{ color: COLORS.panel, title: '🎄 Winterfest is coming to the SaturnFN cabin',
      description: 'The elves are still wrapping. Come back soon.', image: { url: IMAGES.party }, thumbnail: { url: LOGO } }],
    components: [], allowed_mentions: { parse: [] } };
  if (state.phase === 'over') return {
    embeds: [{ color: COLORS.over, title: '☃️ Winterfest is over',
      description: 'Santa went back to the Battle Bus, the elves are asleep and the cabin smells like burnt cookies.\n\n' +
        `Thanks for these ${state.total} days, family. See you next winter. ❤️`,
      image: { url: IMAGES.cabin }, thumbnail: { url: LOGO }, footer: { text: 'SaturnFN Winterfest 2026' } }],
    components: [], allowed_mentions: { parse: [] } };
  const { gift, number, total, last, nextAt } = state, grand = Boolean(gift.grand);
  const fields = [
    { name: grand ? '🌟 The big present' : '🎁 Today\'s present', value: `**${gift.name}**\n${kindLine(gift)}`, inline: true },
    grand ? { name: '🎅 After that', value: 'Nothing. It\'s Christmas. Go eat something.', inline: true }
      : { name: '⏰ Next present', value: at(nextAt), inline: true },
    { name: '​', value: `> *${gift.joke}*` },
  ];
  if (!grand) fields.push({ name: `🌟 Day ${total} · Christmas`, value: `A **${last.rarity}** outfit. Rarer than a Rosetta launch under 40 seconds. Don't miss it. 👀` });
  fields.push({ name: '📜 How it works', value: [
    `• Your Discord must be linked to your SaturnFN account: the one you created with an invite code from <#${INVITE_CHANNEL}>`,
    '• Press the button, once a day. It lands in your locker (restart the game if it\'s open)',
    '• Missed a day? That present is gone, like your loot after a storm death',
    `• Already own it? Santa swaps it for ${CONSOLATION_VBUCKS} V-Bucks`].join('\n') });
  return {
    embeds: [{ color: grand ? COLORS.grand : COLORS.panel,
      title: grand ? `🎄 MERRY CHRISTMAS · Day ${number}/${total}` : `🎄 Winterfest at the SaturnFN cabin · Day ${number}/${total}`,
      description: number === 1 ? 'Yes, it\'s December 6th. Yes, we\'re late. The elves were stuck in the matchmaking queue. 🧝\n' +
        'Anyway: **a present a day until Christmas** for everyone in the family. One click and it\'s yours.'
        : 'A present a day until Christmas for everyone in the family. One click and it\'s yours. 🎁',
      fields, image: { url: IMAGES.party }, thumbnail: { url: LOGO },
      footer: { text: 'SaturnFN Winterfest · a new present every day at midnight (Paris time)' } }],
    components: [{ type: 1, components: [{ type: 2, style: grand ? 1 : 3, custom_id: OPEN,
      label: grand ? 'Open the big one' : 'Open today\'s present', emoji: { name: '🎁' } }] }],
    allowed_mentions: { parse: [] },
  };
}

/** The private answer to a member who pressed the button, built from the service's answer. */
function claimMessage(result, discordId) {
  const embed = (color, title, description, extra = {}) => ({ embeds: [{ color, title, description, ...extra }], flags: EPHEMERAL, allowed_mentions: { parse: [] } });
  const next = result.nextAt ? `Next present ${at(result.nextAt)}.` : '';
  switch (result.status) {
    case 'claimed': {
      const { reward, gift, account } = result, name = account?.displayName ? `**${account.displayName}**` : 'your';
      const owner = account?.displayName ? `${name}'s` : 'your';
      const lines = [reaction(discordId, result.day), ''];
      let title;
      if (reward.kind === 'vbucks' && reward.alreadyOwned) {
        title = `💰 +${reward.amount} V-Bucks`;
        lines.push(`You already had **${reward.alreadyOwned}**, so Santa slipped **${reward.amount} V-Bucks** into your sock instead.`);
      } else if (reward.kind === 'vbucks') {
        title = `💰 +${reward.amount} V-Bucks!`;
        lines.push(`**${reward.amount} V-Bucks** added to ${owner} wallet.`);
      } else {
        title = gift.grand ? `🌟 ${reward.name} is yours. MERRY CHRISTMAS!` : `🎁 You unwrapped ${reward.name}!`;
        lines.push(`It's in ${owner} locker. ${KIND[reward.kind].emoji} ${gift.rarity} ${KIND[reward.kind].label}.`);
      }
      lines.push('Restart the game if it\'s already open.');
      if (next && !gift.grand) lines.push('', next);
      return embed(gift.grand ? COLORS.grand : COLORS.gift, title, lines.join('\n'),
        { image: { url: IMAGES.cabin }, footer: { text: `Winterfest · day ${result.number}/${result.total}` } });
    }
    case 'already':
      return embed(COLORS.nope, '😏 Nice try', `You already opened today's present${result.reward?.name ? ` (**${result.reward.name}**)` : ''}. ` +
        `Santa keeps a list, and you're on it twice now.${next ? `\n\n${next}` : ''}`);
    case 'busy':
      return embed(COLORS.nope, '🎁 Easy there', 'Santa is already unwrapping it for you. One click is enough.');
    case 'not_linked':
      return embed(COLORS.nope, '🏠 Santa can\'t find your chimney',
        `Your Discord isn't linked to a SaturnFN account. Accounts are linked when they're created with an invite code from <#${INVITE_CHANNEL}>.\n\n` +
        'Created yours another way? Ask the staff, they have Santa\'s phone number.');
    case 'banned':
      return embed(COLORS.coal, '🪨 Coal', 'Santa checked his list twice. Your account is on the naughty one this year.');
    case 'before':
      return embed(COLORS.nope, '⏳ Not yet', 'The elves are still wrapping. Come back when Winterfest starts.');
    case 'over':
      return embed(COLORS.over, '☃️ Winterfest is over', 'Santa went home. See you next winter. ❤️');
    default:
      return embed(COLORS.nope, '😵 The elves dropped the present', 'Something went wrong on our side. Try again in a minute.');
  }
}

function createWinterfestService({ url, key, fetchImpl = fetch, timeoutMs = 2500 }) {
  return {
    async claim(discordId) {
      const response = await fetchImpl(`${url}/internal/discord/winterfest`, { method: 'POST', signal: AbortSignal.timeout(timeoutMs),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'saturnfn-discord-bot' },
        body: JSON.stringify({ discordId }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) { const error = new Error(`winterfest : ${response.status} ${payload.error ?? ''}`.trim()); error.status = response.status; throw error; }
      return payload;
    },
  };
}

function createWinterfestController({ api, guild, service, stateFile, channel = WINTERFEST_CHANNEL, canSend = () => true, clock = Date.now, log = console.log }) {
  let busy = false, refusedUntil = 0;
  const pending = new Set();
  const read = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  const write = state => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };

  /** One panel in the channel: posted (and pinned) when missing, edited when the day (or its text) changed. */
  async function tick() {
    if (busy || !canSend() || clock() < refusedUntil) return;
    busy = true;
    try {
      const state = winterfestState(clock()), body = panelMessage(state);
      const version = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
      const saved = read();
      if (saved.messageId && saved.channel === channel) {
        try {
          if (saved.version === version) await api('GET', `/channels/${channel}/messages/${saved.messageId}`);
          else { await api('PATCH', `/channels/${channel}/messages/${saved.messageId}`, body); write({ ...saved, version }); log(`Panneau Winterfest mis à jour (${state.today}).`); }
          return;
        } catch (error) { if (error.status !== 404) throw error; }
      }
      const message = await api('POST', `/channels/${channel}/messages`, body);
      write({ channel, messageId: message.id, version });
      log(`Panneau Winterfest publié dans ${channel}.`);
      try { await api('PUT', `/channels/${channel}/messages/pins/${message.id}`); }
      catch (error) { log(`Panneau Winterfest non épinglé (${error.status ?? error.message}).`); }
    } catch (error) {
      refusedUntil = clock() + (error.retryAfter ? error.retryAfter * 1000 : REFUSED_MS);
      log(error.status === 403 ? `Winterfest : autorise Voir le salon, Envoyer des messages et Intégrer des liens dans ${channel}.` : `Panneau Winterfest : ${error.message}`);
    } finally { busy = false; }
  }

  async function interaction(event) {
    const custom = event.data?.custom_id;
    if (typeof custom !== 'string' || !custom.startsWith('winterfest:')) return false;
    const respond = body => api('POST', `/interactions/${event.id}/${event.token}/callback`, body);
    const finish = body => api('PATCH', `/webhooks/${event.application_id}/${event.token}/messages/@original`, body);
    const user = event.member?.user;
    try {
      if (event.guild_id !== guild || !user?.id || user.bot || custom !== OPEN) { await respond({ type: 4, data: claimMessage({ status: 'error' }, '') }); return true; }
      if (pending.has(user.id)) { await respond({ type: 4, data: claimMessage({ status: 'busy' }, user.id) }); return true; }
      pending.add(user.id);
      try {
        // The service can take longer than the 3 seconds Discord waits for a first answer.
        await respond({ type: 5, data: { flags: EPHEMERAL } });
        let result;
        try { result = await service.claim(user.id); }
        catch (error) { log(`Winterfest pour ${user.id} : ${error.message}`); result = { status: 'error' }; }
        if (result.status === 'claimed') log(`Winterfest ${result.day} : ${user.id} a ouvert ${result.reward.kind === 'vbucks' ? `${result.reward.amount} V-Bucks` : result.reward.name}.`);
        const { flags, ...message } = claimMessage(result, user.id);
        await finish(message);
      } finally { pending.delete(user.id); }
    } catch (error) { log(`Winterfest : ${error.message}`); }
    return true;
  }

  return { tick, interaction };
}

module.exports = { WINTERFEST_CHANNEL, POLL_MS, IMAGES, panelMessage, claimMessage, createWinterfestService, createWinterfestController };
