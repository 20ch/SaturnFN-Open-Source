'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize, findBlockedTerm, inspectMessage, createWordFilter, LOG_CHANNEL } = require('../Server/Multiplayer/discord-wordfilter');

const GENERAL = '9000000000028837367';
let nextId = 1;
const message = (content, extra = {}) => ({ id: String(nextId++), guild_id: '9000000000030621040', channel_id: GENERAL,
  author: { id: '42', username: 'member', bot: false }, content, ...extra });
const reason = text => findBlockedTerm(text)?.reason ?? null;

test('the text is read past accents, look-alikes, leet, stretching and spacing', () => {
  assert.equal(normalize('Nique TA MÈRE').words, ' nique ta mere ');
  assert.equal(normalize('n i g g e r').joined, ' nigger ');
  assert.equal(normalize('n.i.g.g.e.r!!!').joined, ' nigger ');
  assert.equal(normalize('n1gg3r').words, ' nigger ');
  assert.equal(normalize('1488').words, ' 1488 ');
  assert.equal(normalize('ni​gger').words, ' nigger ');
  assert.equal(normalize('nіggеr').words, ' nigger ', 'Cyrillic і and е');
  assert.equal(normalize('ｎｉｇｇｅｒ').words, ' nigger ', 'full width');
});

test('each kind of line that goes too far is caught', () => {
  const expected = {
    'racist slur': ['nigger', 'you NIGGA', 'niiiigggaaa', 'n1gg@', 'n i g g e r', 'sale nègre', 'NÉGRO', 'espèce de bougnoule',
      'sale arabe', 'sale juif', 'niggerfaggot'],
    'homophobic or transphobic slur': ['ftg sale pd', 'faggot', 'f4gg0t', 'tarlouze', 'espèce de tapette', 'sale gouine', 'tranny'],
    'incitement to suicide': ['kys', 'just kill yourself', 'kill urself lol', 'suicide-toi', 'va te pendre', 'tu devrais te suicider', 'hang yourself'],
    'nazi slogan': ['heil hitler', 'SIEG HEIL', '1488', 'hitler avait raison'],
    'sexual threat': ['je vais te violer', 'i will rape you'],
    'insult about family': ['nique ta mère', 'NTM', 'fdp', 'fils de pute', 'niquetamere', 'nik ta mer', 'ta mère la pute', 'ta mere c est une pute'],
  };
  for (const [kind, texts] of Object.entries(expected))
    for (const text of texts) assert.equal(reason(text), kind, text);
});

test('ordinary swearing and innocent words stay', () => {
  for (const text of ['putain de merde', 'quel con', 'wtf bro', 'fuck this storm', 'le Niger et le Nigeria', 'snickers',
    'je suis en retard', 'je vais te tuer au prochain duel', 'le fichier pdf', 'les pédales du vélo', 'tu vas mourir dans la zone',
    'GG ez', 'intègre', 'grape juice', 'il fait noir', 'ma chemise est sale', 'score 14 88', 'the Kiss emote', 'skin de Lara'])
    assert.equal(reason(text), null, text);
});

test('bots, webhooks and empty messages are left alone; forwarded messages are read', () => {
  assert.equal(inspectMessage(message('nigger', { author: { id: '1', bot: true } })), null);
  assert.equal(inspectMessage(message('nigger', { webhook_id: '5' })), null);
  assert.equal(inspectMessage(message('')), null);
  assert.equal(inspectMessage(message('', { message_snapshots: [{ message: { content: 'kys' } }] }))?.reason, 'incitement to suicide');
});

function harness({ fail } = {}) {
  const calls = [], logs = [], errors = [];
  const api = async (method, route, body) => {
    calls.push({ method, route, body });
    const failure = fail?.(method, route);
    if (failure) throw failure;
    return null;
  };
  const filter = createWordFilter({ api, now: () => 1_000_000, sleep: async () => {}, log: line => logs.push(line), error: line => errors.push(line) });
  return { filter, calls, logs, errors };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('a blocked message is deleted and logged with the text under a spoiler', async () => {
  const { filter, calls } = harness();
  const bad = message('ftg || sale pd');
  assert.equal(filter.check(bad), true);
  await settle(); await settle();
  assert.deepEqual(calls.map(call => `${call.method} ${call.route}`),
    [`DELETE /channels/${GENERAL}/messages/${bad.id}`, `POST /channels/${LOG_CHANNEL}/messages`]);
  const embed = calls[1].body.embeds[0];
  assert.deepEqual(calls[1].body.allowed_mentions, { parse: [] });
  assert.equal(embed.fields[0].value, 'homophobic or transphobic slur');
  assert.equal(embed.fields[2].value, '||ftg ¦¦ sale pd||');
  assert.equal(filter.check(message('gg wp')), false);
});

test('the log channel itself is never filtered', () => {
  const { filter, calls } = harness();
  assert.equal(filter.check(message('nigger', { channel_id: LOG_CHANNEL })), false);
  assert.equal(calls.length, 0);
});

test('a rate limit is waited out once; a refusal is reported once per channel', async () => {
  let limited = true;
  const rateLimit = Object.assign(new Error('429'), { status: 429, retryAfter: 1 });
  const limitedRun = harness({ fail: method => method === 'DELETE' && limited && !(limited = false) && rateLimit });
  limitedRun.filter.check(message('kys'));
  for (let i = 0; i < 4; i++) await settle();
  assert.equal(limitedRun.calls.filter(call => call.method === 'DELETE').length, 2);
  assert.equal(limitedRun.calls.filter(call => call.method === 'POST').length, 1);

  const refusal = Object.assign(new Error('403'), { status: 403 });
  const refused = harness({ fail: method => method === 'DELETE' && refusal });
  refused.filter.check(message('kys'));
  for (let i = 0; i < 4; i++) await settle();
  assert.equal(refused.filter.check(message('fdp')), true, 'still blocked from the FAQ');
  await settle();
  assert.equal(refused.calls.length, 1, 'no new DELETE while refused');
  assert.equal(refused.errors.length, 1);
});
