'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TOPICS, isQuestion, findTopic, createFaqResponder } = require('../Server/Multiplayer/discord-faq');

const GENERAL = '9000000000028837367', SUPPORT = '9000000000047593572', BUGS = '9000000000092888027', BOT = '900';
let nextId = 1;
const message = (content, extra = {}) => ({ id: String(nextId++), type: 0, guild_id: '9000000000030621040', channel_id: GENERAL,
  author: { id: '42', bot: false }, content, mentions: [], mention_roles: [], mention_everyone: false, ...extra });
const topic = text => findTopic(text)?.id ?? null;

test('every topic has an English answer and a question title', () => {
  assert.equal(TOPICS.length, 18);
  assert.equal(new Set(TOPICS.map(item => item.id)).size, TOPICS.length);
  for (const item of TOPICS) {
    assert.match(item.question, /\?$/);
    assert.ok(item.answer.length > 20 && item.answer.length < 400, item.id);
    assert.doesNotMatch(item.answer, /[éèàùç]/, `${item.id} answers in English`);
  }
});

test('a question needs a question mark or a question word, and a short message', () => {
  for (const text of ['is it free?', 'Does it work on Windows', 'how do i get an invite code', 'c’est gratuit ?',
    'Comment on installe le launcher', 'est-ce que ça marche sur windows', 'je peux jouer avec mes potes'])
    assert.equal(isQuestion(text), true, text);
  for (const text of ['it is free', 'windows', 'gg', 'lol ?', 'I installed it on windows yesterday',
    `how ${'word '.repeat(45)}?`])
    assert.equal(isQuestion(text), false, text);
});

test('English and French questions find their one topic', () => {
  const expected = {
    free: ['Is SaturnFN free?', 'Do I have to pay?', 'c’est gratuit ?', 'Est-ce que c’est payant ?'],
    windows: ['Does it work on Windows?', 'Can I play on PC?', 'ça marche sur windows ?'],
    friends: ['Can I play with my friends?', 'how do I invite my friends to a duo?', 'je peux jouer avec mes potes ?'],
    solo: ['Are there bots?', 'What if I play alone?', 'il y a des bots ?'],
    invite: ['How do I get an invite code?', 'How do I create an account?', 'comment avoir un code d’invitation ?'],
    locker: ['Will I lose my skins on another Mac?', 'Where is my locker saved?', 'est-ce que je perds mon casier ?'],
    cheaters: ['What about cheaters?', 'Why was I banned?', 'il y a des tricheurs ?'],
    launcher: ['Do I need to keep the launcher open?', 'Can I close the app while playing?', 'je dois laisser le launcher ouvert ?'],
    epic: ['Is this affiliated with Epic Games?', 'Is SaturnFN official?', 'c’est lié à epic ?'],
    download: ['Where do I download SaturnFN?', 'How do I install it?', 'où télécharger le launcher ?'],
    blocked: ['macOS says the app is damaged, what do I do?', 'It says SaturnFN can’t be opened?', 'comment faire ouvrir quand même ?'],
    build: ['Which Fortnite build do I need?', 'Where do I get 13.40?', 'c’est quelle version de fortnite ?', 'how do I install the build?'],
    loading: ['Why is the loading so slow?', 'stuck on the loading screen?', 'le chargement est trop long ?'],
    modes: ['Which modes can I play?', 'How does LateGame Arena work?', 'il y a un mode classé ?', 'Is there a solo mode?'],
    outfits: ['How do I get Lara Croft?', 'where are the new skins?', 'comment avoir le T-800 ?', 'how to get the superheroes?'],
    colors: ['How do I change the colour of the superheroes?', 'comment changer la couleur du super héros ?', 'can I customize Joltara?'],
    controller: ['Can I play with a controller?', 'ça marche avec une manette ps5 ?', 'does the xbox controller work?'],
    fps: ['How do I get more FPS?', 'mon jeu saccade, comment faire ?', 'how to enable performance mode?'],
  };
  for (const [id, questions] of Object.entries(expected))
    for (const question of questions) assert.equal(topic(question), id, question);
});

test('no topic, two topics or a statement stay silent', () => {
  for (const text of ['What time is it?', 'How do I get vbucks?', 'Can I play solo or duo with friends?',
    'Does it work on Windows and is it free?', 'Fortnite won’t open?', 'it is free on windows'])
    assert.equal(topic(text), null, text);
});

test('the responder answers as a silent reply in its channels only', () => {
  const faq = createFaqResponder({ channels: [GENERAL, SUPPORT], clock: () => 0 });
  const asked = message('Is SaturnFN free?');
  const reply = faq.reply(asked, BOT);
  assert.equal(reply.channelId, GENERAL);
  assert.match(reply.body.content, /^\*\*Is SaturnFN free\?\*\*\n/);
  assert.match(reply.body.content, /10,000/);
  assert.match(reply.body.content, /\n-# Automatic answer/);
  assert.deepEqual(reply.body.message_reference, { message_id: asked.id, channel_id: GENERAL, guild_id: asked.guild_id, fail_if_not_exists: false });
  assert.deepEqual(reply.body.allowed_mentions, { parse: [], replied_user: false });
  assert.equal(faq.reply(message('Does it work on Windows?', { channel_id: BUGS }), BOT), null);
});

test('the responder ignores bots, webhooks, replies, mentions and statements', () => {
  const faq = createFaqResponder({ channels: [GENERAL], clock: () => 0 });
  const ignored = [
    message('Is it free?', { author: { id: '7', bot: true } }),
    message('Is it free?', { webhook_id: '5' }),
    message('Is it free?', { type: 19, message_reference: { message_id: '1' } }),
    message('Is it free <@77>?', { mentions: [{ id: '77' }] }),
    message('Is it free?', { mention_everyone: true }),
    message('Is it free?', { mention_roles: ['3'] }),
    message('it is free'),
    message(''),
  ];
  for (const item of ignored) assert.equal(faq.reply(item, BOT), null, JSON.stringify(item));
  // A question asked to the bot itself is still a question.
  assert.ok(faq.reply(message('<@900> is it free?', { mentions: [{ id: BOT }] }), BOT));
});

test('a topic waits 15 minutes per channel and a member one minute', () => {
  let now = 0;
  const faq = createFaqResponder({ channels: [GENERAL, SUPPORT], clock: () => now });
  assert.ok(faq.reply(message('Is it free?'), BOT));
  now += 60000;
  assert.equal(faq.reply(message('Is it free?', { author: { id: '43' } }), BOT), null);
  assert.ok(faq.reply(message('Is it free?', { channel_id: SUPPORT, author: { id: '43' } }), BOT));
  assert.ok(faq.reply(message('Does it work on Windows?', { author: { id: '44' } }), BOT));
  // The same member, another topic, within the minute.
  assert.equal(faq.reply(message('Are there bots?', { author: { id: '44' } }), BOT), null);
  now += 15 * 60000;
  assert.ok(faq.reply(message('Is it free?', { author: { id: '45' } }), BOT));
});
