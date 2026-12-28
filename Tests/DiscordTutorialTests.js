'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tutorial = require('../Server/Multiplayer/discord-tutorial');

const GUILD = '9000000000030621040', BOT = '9000000000077481790';
const CHANNEL = '9000000000002801795', MESSAGE = '9000000000086176054';
const V2 = 1 << 15, EPHEMERAL = 1 << 6;
const flatten = components => (components || []).flatMap(item => [item, ...flatten(item.components), ...(item.accessory ? [item.accessory] : [])]);
const textOf = body => flatten(body.components).filter(item => item.type === 10).map(item => item.content).join('\n');
const buttonsOf = body => flatten(body.components).filter(item => item.type === 2);
const error = (status, retryAfter) => Object.assign(new Error(`HTTP ${status}`), { status, ...(retryAfter && { retryAfter }) });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-discord-tutorial-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'tutorial.json'), calls = [], logs = [], history = new Map();
  let now = 1000000, allowed = true, failure = null, gate = null;
  const api = async (method, route, body) => {
    const call = { method, route, body: structuredClone(body) }; calls.push(call);
    if (gate?.predicate(call)) { const waiting = gate; gate = null; waiting.enter(); await waiting.wait; }
    if (failure?.predicate(call)) { const refused = failure.error; failure = null; throw refused; }
    if (method === 'GET' && route.startsWith(`/channels/${CHANNEL}/messages?`)) {
      return history.get(new URL(`https://discord.test${route}`).searchParams.get('before') || '') || [];
    }
    if (method === 'POST' && route === `/channels/${CHANNEL}/messages`) return { id: MESSAGE };
    return { id: MESSAGE };
  };
  const options = { api, guild: GUILD, channel: CHANNEL, botId: () => BOT, stateFile,
    clock: () => now, canSend: () => allowed, log: line => logs.push(line) };
  let controller = tutorial.createTutorialController(options);
  return { calls, logs, history, stateFile, options,
    tick: async (advance = 0) => { now += advance; await controller.tick(); },
    controller: () => controller,
    reload: () => { controller = tutorial.createTutorialController(options); },
    allow: value => { allowed = value; },
    saved: () => JSON.parse(fs.readFileSync(stateFile, 'utf8')),
    posts: () => calls.filter(call => call.method === 'POST' && call.route === `/channels/${CHANNEL}/messages`),
    failNext: (predicate, failureError) => { failure = { predicate, error: failureError }; },
    holdNext: predicate => {
      let enter, release;
      const entered = new Promise(resolve => { enter = resolve; }), wait = new Promise(resolve => { release = resolve; });
      gate = { predicate, enter, wait }; return { entered, release };
    },
  };
}

test('all guide pages fit Components V2 limits and expose only working command/help buttons', () => {
  assert.equal(tutorial.TUTORIAL_CHANNEL, CHANNEL);
  const pages = [tutorial.tutorialMessage({ guild: GUILD }), tutorial.commandsMessage(), tutorial.helpMessage()];
  for (const body of pages) {
    const components = flatten(body.components);
    assert.equal(body.flags & V2, V2);
    assert.equal(body.content, undefined);
    assert.equal(body.embeds, undefined);
    assert.ok(components.length <= 40, `${components.length} components`);
    assert.ok(textOf(body).length <= 4000, `${textOf(body).length} text characters`);
    assert.deepEqual(body.allowed_mentions, { parse: [] });
    assert.ok(components.some(component => component.type === 17), 'guide pages have a V2 container');
    for (const row of components.filter(component => component.type === 1)) assert.ok(row.components.length <= 5);
  }
  const guideButtons = buttonsOf(pages[0]);
  assert.ok(guideButtons.some(button => button.custom_id === 'tutorial:commands'));
  assert.ok(guideButtons.some(button => button.custom_id === 'tutorial:help'));
  for (const button of guideButtons) {
    if (button.style === 5) assert.match(button.url, /^https:\/\//);
    else assert.ok(['tutorial:commands', 'tutorial:help'].includes(button.custom_id));
  }
  const text = pages.map(textOf).join('\n');
  assert.match(text, /chmod \+x/);
  assert.match(text, /com\.apple\.quarantine/);
  assert.match(text, /\$HOME\/Library\/Application Support\/SaturnFN\/engine\/Saved\/Lobby\/Runtime/);
  assert.match(text, /FortniteClient-Mac-Shipping\.app\/Contents\/MacOS\/FortniteClient-Mac-Shipping/);
  assert.doesNotMatch(text, /\/Users\/ar\b/);
  const shell = [...text.matchAll(/```(?:bash|sh|zsh)?\n([\s\S]*?)```/g)].map(match => match[1]).join('\n');
  assert.doesNotMatch(shell, /chmod\s+(?:-R\s+)?777|spctl\s+--(?:master-disable|global-disable)/);
});

test('publishes once, uses a deduplicated nonce, and keeps the same message across restarts', async t => {
  const f = fixture(t);
  await f.tick(); await f.tick();
  assert.equal(f.posts().length, 1);
  const posted = f.posts()[0].body, state = f.saved();
  assert.equal(posted.enforce_nonce, true);
  assert.ok(typeof posted.nonce === 'string' && posted.nonce.length > 0 && posted.nonce.length <= 25);
  assert.equal(state.messageId, MESSAGE);
  assert.equal(state.channel, CHANNEL);
  assert.equal(state.guild, GUILD);
  assert.ok(state.version);
  const beforeRestart = f.calls.length;
  f.reload(); await f.tick();
  assert.equal(f.posts().length, 1);
  assert.equal(f.calls.length, beforeRestart, 'a saved unchanged guide does not keep fetching Discord');
});

test('updates a saved old guide in place without publishing another message', async t => {
  const f = fixture(t);
  await f.tick();
  fs.writeFileSync(f.stateFile, JSON.stringify({ ...f.saved(), version: 'older-guide' }));
  f.reload(); await f.tick();
  assert.equal(f.posts().length, 1);
  assert.ok(f.calls.some(call => call.method === 'PATCH' && call.route === `/channels/${CHANNEL}/messages/${MESSAGE}`));
  assert.notEqual(f.saved().version, 'older-guide');
});

test('a deleted saved guide is not silently reposted', async t => {
  const f = fixture(t);
  await f.tick();
  fs.writeFileSync(f.stateFile, JSON.stringify({ ...f.saved(), version: 'older-guide' }));
  f.reload();
  f.failNext(call => call.method === 'PATCH', error(404));
  await f.tick(); await f.tick(600000);
  assert.equal(f.posts().length, 1);
  assert.equal(f.saved().messageId, MESSAGE);
  const edits = f.calls.filter(call => call.method === 'PATCH').length;
  fs.writeFileSync(f.stateFile, JSON.stringify({ ...f.saved(), version: 'another-guide-update' }));
  f.reload(); await f.tick();
  assert.equal(f.calls.filter(call => call.method === 'PATCH').length, edits, 'a deleted-guide tombstone also suppresses future edits');
});

test('recovers an accepted post after a lost response without a second send attempt', async t => {
  const f = fixture(t);
  f.failNext(call => call.method === 'POST', error(500));
  await f.tick();
  assert.equal(f.posts().length, 1);
  assert.equal(f.saved().pending, true);
  f.history.set('', [{ ...tutorial.tutorialMessage({ guild: GUILD }), id: MESSAGE, author: { id: BOT } }]);
  f.reload(); await f.tick(60000);
  assert.equal(f.posts().length, 1);
  assert.equal(f.saved().messageId, MESSAGE);
});

test('recovers its own guide after state loss, including older history pages', async t => {
  const f = fixture(t);
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ id: String(9000000000052934387n - BigInt(index)), author: { id: '9000000000033686251' }, components: [] }));
  firstPage[0] = { ...tutorial.tutorialMessage({ guild: GUILD }), id: '9000000000000757133', author: { id: '9000000000033686251' } };
  f.history.set('', firstPage);
  const recovered = { ...tutorial.tutorialMessage({ guild: GUILD }), id: MESSAGE, author: { id: BOT } };
  f.history.set(firstPage.at(-1).id, [recovered]);
  await f.tick();
  assert.equal(f.posts().length, 0);
  assert.equal(f.saved().messageId, MESSAGE);
  assert.ok(f.calls.some(call => call.route.includes(`before=${firstPage.at(-1).id}`)));
  f.reload(); await f.tick();
  assert.equal(f.posts().length, 0);
});

test('does not adopt a guide-shaped message belonging to another author', async t => {
  const f = fixture(t);
  f.history.set('', [{ ...tutorial.tutorialMessage({ guild: GUILD }), id: '9000000000058849234', author: { id: '9000000000033686251' } }]);
  await f.tick();
  assert.equal(f.posts().length, 1);
  assert.equal(f.saved().messageId, MESSAGE);
});

test('missing send readiness never writes state or calls Discord', async t => {
  const f = fixture(t);
  f.allow(false); await f.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(fs.existsSync(f.stateFile), false);
  f.allow(true); await f.tick();
  assert.equal(f.posts().length, 1);
});

test('concurrent ticks cannot publish duplicate public guides', async t => {
  const f = fixture(t), gate = f.holdNext(call => call.method === 'POST');
  const pending = f.tick();
  await gate.entered;
  await f.tick();
  assert.equal(f.posts().length, 1);
  gate.release(); await pending;
  assert.equal(f.saved().messageId, MESSAGE);
});

test('permission failures wait ten minutes before retrying', async t => {
  const f = fixture(t);
  f.failNext(() => true, error(403));
  await f.tick();
  const attempts = f.calls.length;
  await f.tick(599999);
  assert.equal(f.calls.length, attempts);
  await f.tick(1);
  assert.equal(f.posts().length, 1);
});

test('Discord rate-limit retry_after is respected', async t => {
  const f = fixture(t);
  f.failNext(() => true, error(429, 3));
  await f.tick();
  const attempts = f.calls.length;
  await f.tick(2999);
  assert.equal(f.calls.length, attempts);
  await f.tick(1);
  assert.equal(f.posts().length, 1);
});

test('a corrupt state file fails closed instead of generating a second guide', async t => {
  const f = fixture(t);
  fs.writeFileSync(f.stateFile, '{broken json');
  await f.tick();
  assert.equal(f.posts().length, 0);
  assert.ok(f.logs.length > 0);
  assert.equal(fs.readFileSync(f.stateFile, 'utf8'), '{broken json');
});

test('command and troubleshooting buttons answer privately, only in the configured guild and channel', async t => {
  const f = fixture(t);
  const press = (id, extra = {}) => ({ id: 'interaction', token: 'interaction-token', type: 3, guild_id: GUILD,
    channel_id: CHANNEL, member: { user: { id: 'player' } }, data: { custom_id: id }, ...extra });
  for (const customId of ['tutorial:commands', 'tutorial:help']) {
    await f.controller().interaction(press(customId));
    const callback = f.calls.at(-1);
    assert.equal(callback.method, 'POST');
    assert.equal(callback.route, '/interactions/interaction/interaction-token/callback');
    assert.equal(callback.body.type, 4);
    assert.equal(callback.body.data.flags & (V2 | EPHEMERAL), V2 | EPHEMERAL);
    assert.ok(textOf(callback.body.data).length > 100);
    assert.deepEqual(callback.body.data.allowed_mentions, { parse: [] });
  }
  const count = f.calls.length;
  for (const event of [press('invite:request'), press('tutorial:unknown'), press('tutorial:commands', { type: 5 }),
    press('tutorial:commands', { guild_id: 'another-guild' }), press('tutorial:help', { channel_id: 'another-channel' })]) {
    await f.controller().interaction(event);
  }
  assert.equal(f.calls.length, count);
  assert.equal(f.posts().length, 0, 'button clicks never add public messages');
});
