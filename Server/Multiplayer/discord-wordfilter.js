'use strict';
// Removes members' messages that contain a slur or a line that goes too far (racist, homophobic, "kill yourself", nazi,
// rape threats, insults aimed at someone's mother), in French or English, including when the word comes in an edit or a
// forwarded message. Ordinary swearing stays. Each removal is written to #moderator-logs with the message under a
// spoiler. The text is read the way people dodge filters: case, accents, look-alike letters (Cyrillic, Greek, full
// width), leet digits inside words (n1gg3r), stretched letters (niiigger), invisible characters and spaced-out letters
// (n i g g e r, n.i.g.g.e.r).
const { setTimeout: wait } = require('node:timers/promises');

const LOG_CHANNEL = '9000000000085932908';
const REFUSED_MS = 10 * 60000;

// Cyrillic and Greek letters drawn like Latin ones.
const LOOKALIKES = { а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ɡ: 'g', α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't',
  υ: 'u', χ: 'x', œ: 'oe', æ: 'ae', ß: 'ss' };
// Digits and signs standing for letters, only inside a word that has letters too: "1488" stays a number.
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '€': 'e', '!': 'i', '|': 'i', '£': 'l' };
const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿]/g;

/** The message as space-separated lowercase words, padded with a space at each end: " nique ta mere ". */
function normalize(text) {
  const plain = String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(INVISIBLE, '')
    .replace(/./gu, char => LOOKALIKES[char] ?? char);
  const words = [];
  for (const raw of plain.match(/[\p{L}\p{N}@$€!|£]+/gu) ?? []) {
    // ! and | around a word are punctuation ("nigger!!!", "||spoiler||"), inside it letters.
    const word = raw.replace(/^[!|]+|[!|]+$/g, '');
    if (!word) continue;
    words.push(/\p{L}/u.test(word) ? word.replace(/[0-9@$€!|£]/g, char => LEET[char]) : word);
  }
  // Letters typed one by one (n i g g e r) read as one word as well.
  const joined = [];
  for (let i = 0; i < words.length;) {
    let end = i;
    while (end < words.length && words[end].length === 1) end++;
    if (end - i >= 3) { joined.push(words.slice(i, end).join('')); i = end; } else joined.push(words[i++]);
  }
  return { words: ` ${words.join(' ')} `, joined: ` ${joined.join(' ')} ` };
}

// Each letter may be repeated: "niiiggger".
const stretch = word => [...word].map(char => `${char}+`).join('');
// Whole words or phrases, between spaces of the normalized text.
const phrase = source => new RegExp(` (?:${source}) `);
// Inside any word: for words that are never part of an innocent one ("niggerfaggot").
const inside = source => new RegExp(source);

const RULES = [
  { reason: 'racist slur', patterns: [
    inside(`${stretch('nigg')}(?:e+r+|a+|u+h+|a+h+)`),
    inside(stretch('bougnoul')),
    phrase(`${stretch('negr')}(?:e+|o+|e+s+e+)s?`),
    phrase('bamboulas?|bicots?|youpins?|youtres?|chinetoques?|chintoks?|kikes?|spics?|wetbacks?|beaners?|ragheads?|towelheads?|gooks?'),
    phrase('sale (?:noire?s?|arabes?|juif|juive|juifs|negre|negro|renoi|rebeu|feuj|bougnoule|bicot|chinetoque|bamboula|race de (?:noir|arabe|juif))'),
  ] },
  { reason: 'homophobic or transphobic slur', patterns: [
    inside(`${stretch('fagg')}(?:o+t+|i+t+)`),
    inside(stretch('tarlouz')),
    phrase('pd|pds|pedes?|tapettes?|tafioles?|fiottes?|gouines?|fags?|trann(?:y|ies)|sale (?:pd|gay|gouine|tapette|trans)'),
  ] },
  { reason: 'incitement to suicide', patterns: [
    phrase('kys|kill (?:your|ur|yo)(?: ?self)|kill urself|(?:hang|neck|end) (?:your|ur)(?: ?self)|suicide (?:your|ur)(?: ?self)'),
    phrase('suicides? toi|va te suicider|tu devrais te suicider|va (?:te|t) pendre|pends toi|va crever'),
  ] },
  { reason: 'nazi slogan', patterns: [
    phrase('heil hitler|sieg heil|1488|gas the jews|gazer les juifs|hitler (?:was right|avait raison|did nothing wrong)|white power'),
  ] },
  { reason: 'sexual threat', patterns: [
    phrase('(?:te|vous) violer|rape (?:you|u|ur|your|ta)|violer? ta (?:mere|soeur)'),
  ] },
  { reason: 'insult about family', patterns: [
    phrase('ntm|fdp|fils de (?:pute|chienne)|niquetamere|ni+(?:qu?|k)e*s? (?:ta|t) (?:mere?|mer|race|soeur|daronne|grand mere)'),
    phrase('ta (?:mere|daronne|soeur) (?:la|cette|est une|c est une|cest une) (?:pute|salope|chienne)'),
  ] },
];

/** The first rule broken by this text, or null. */
function findBlockedTerm(text) {
  const { words, joined } = normalize(text);
  for (const rule of RULES)
    for (const pattern of rule.patterns) {
      const match = pattern.exec(words) ?? pattern.exec(joined);
      if (match) return { reason: rule.reason, match: match[0].trim() };
    }
  return null;
}

/** What a message breaks, its own text or a forwarded one, or null. Bots and webhooks are left alone. */
function inspectMessage(message) {
  if (!message || message.author?.bot || message.webhook_id) return null;
  const texts = [message.content, ...(message.message_snapshots ?? []).map(snapshot => snapshot?.message?.content)];
  for (const text of texts) {
    if (!text) continue;
    const found = findBlockedTerm(text);
    if (found) return { ...found, text };
  }
  return null;
}

const spoiler = text => {
  const flat = text.replace(/\|/g, '¦').replace(/`/g, 'ˋ');
  return `||${flat.length > 900 ? `${flat.slice(0, 900)}…` : flat}||`;
};

function logMessage({ message, found, now }) {
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: 'Message removed by the word filter',
      color: 0xed4245,
      description: `<@${message.author?.id}> in <#${message.channel_id}>`,
      fields: [
        { name: 'Reason', value: found.reason, inline: true },
        { name: 'Member', value: `${message.author?.username ?? 'unknown'} (${message.author?.id ?? '?'})`, inline: true },
        { name: 'Message', value: spoiler(found.text) },
      ],
      timestamp: new Date(now).toISOString(),
    }],
  };
}

function createWordFilter({ api, logChannel = LOG_CHANNEL, exemptChannels = [logChannel], now = Date.now, sleep = wait,
  log = console.log, error = console.error }) {
  const pending = new Set(), refusedUntil = new Map();
  const exempt = new Set(exemptChannels);

  async function remove(message, found) {
    const { id, channel_id: channelId } = message;
    const route = `/channels/${channelId}/messages/${id}`;
    try {
      try { await api('DELETE', route); }
      catch (failure) {
        if (!failure.retryAfter) throw failure;
        await sleep(failure.retryAfter * 1000);
        await api('DELETE', route);
      }
    } catch (failure) {
      if (failure.status === 403) {
        if (now() >= (refusedUntil.get(channelId) ?? 0))
          error(`Filtre de mots : autorise « Gérer les messages » dans ${channelId}.`);
        refusedUntil.set(channelId, now() + REFUSED_MS);
      } else if (failure.status !== 404) error(`Filtre de mots : ${failure.message}`);
      return false;
    }
    log(`Filtre de mots : message de ${message.author?.id} supprimé dans ${channelId} (${found.reason}).`);
    try { await api('POST', `/channels/${logChannel}/messages`, logMessage({ message, found, now: now() })); }
    catch (failure) { error(`Journal du filtre de mots (${logChannel}) : ${failure.message}`); }
    return true;
  }

  /** True when the message breaks a rule (it is being removed): nothing else should answer it. */
  function check(message) {
    if (exempt.has(message?.channel_id) || pending.has(message?.id)) return false;
    const found = inspectMessage(message);
    if (!found) return false;
    if (now() < (refusedUntil.get(message.channel_id) ?? 0)) return true;
    pending.add(message.id);
    void remove(message, found).finally(() => pending.delete(message.id));
    return true;
  }

  return { check, remove };
}

module.exports = { LOG_CHANNEL, RULES, normalize, findBlockedTerm, inspectMessage, logMessage, createWordFilter };
