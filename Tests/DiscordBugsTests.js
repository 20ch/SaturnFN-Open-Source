'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bugs = require('../Server/Multiplayer/discord-bugs');

const GUILD = '9000000000030621040', BOT = '9000000000077481790', USER = '9000000000064178826';
const CHANNEL = bugs.BUGS_CHANNEL, ARCHIVE = bugs.ARCHIVE_CHANNEL;
const error = (status, retryAfter) => Object.assign(new Error(`HTTP ${status}`), { status, ...(retryAfter && { retryAfter }) });

function fixture(t, { download } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-discord-bugs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'bugs.json'), calls = [], logs = [];
  let now = 10_000_000, next = 9000000000033788040n, failure = null;
  const api = async (method, route, body) => {
    calls.push({ method, route, body });
    if (failure?.(method, route)) { const refused = failure(method, route); failure = null; throw refused; }
    return method === 'POST' ? { id: String(next++) } : null;
  };
  const options = { api, guild: GUILD, botId: () => BOT, stateFile, clock: () => now, log: line => logs.push(line),
    download: download || (async () => new Uint8Array([1, 2, 3])) };
  let controller = bugs.createBugsController(options);
  return { calls, logs, stateFile,
    tick: async (advance = 0) => { now += advance; await controller.tick(); },
    controller: () => controller,
    reload: () => { controller = bugs.createBugsController(options); },
    fail: fn => { failure = fn; } };
}

const report = (extra = {}) => ({ id: '9000000000006065873', type: 0, guild_id: GUILD, channel_id: CHANNEL, content: 'The bus jump does nothing',
  timestamp: '2026-12-18T15:00:00.000Z', author: { id: USER, username: 'player', global_name: 'Player' }, attachments: [], ...extra });

test('the reminder asks for bugs only, a screenshot, steps, and warns that trolling is a ban', () => {
  const { content, allowed_mentions } = bugs.reminderMessage();
  assert.match(content, /bug reports only/i);
  assert.match(content, /screenshot/i);
  assert.match(content, /steps to reproduce/i);
  assert.match(content, /troll.*ban/i);
  assert.match(content, /Tout troll = ban/);
  assert.deepEqual(allowed_mentions, { parse: [] });
});

test('the reminder is posted once per 5 hours and replaces the previous one, across restarts', async t => {
  const f = fixture(t);
  await f.tick();
  assert.deepEqual(f.calls.map(call => `${call.method} ${call.route}`), [`POST /channels/${CHANNEL}/messages`]);
  const first = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).messageId;
  await f.tick(60 * 60000);
  f.reload();
  await f.tick(3 * 60 * 60000);
  assert.equal(f.calls.length, 1, 'nothing before 5 hours, even after a restart');
  await f.tick(60 * 60000 + 1);
  assert.deepEqual(f.calls.slice(1).map(call => `${call.method} ${call.route}`),
    [`DELETE /channels/${CHANNEL}/messages/${first}`, `POST /channels/${CHANNEL}/messages`]);
});

test('a reminder deleted by a moderator does not block the next one', async t => {
  const f = fixture(t);
  await f.tick();
  f.fail((method) => method === 'DELETE' && error(404));
  await f.tick(bugs.REMINDER_MS);
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 2);
});

test('a refused send waits and logs the missing permission', async t => {
  const f = fixture(t);
  f.fail(() => error(403));
  await f.tick();
  assert.match(f.logs.at(-1), /autorise/);
  await f.tick(60000);
  assert.equal(f.calls.length, 1, 'waits 10 minutes after a refusal');
});

test('only real reports in the bug channel are archived', () => {
  const base = { guild: GUILD, botId: BOT };
  assert.equal(bugs.isReport(report(), base), true);
  assert.equal(bugs.isReport(report({ content: '', attachments: [{ url: 'https://cdn/x.png' }] }), base), true);
  assert.equal(bugs.isReport(report({ channel_id: '1' }), base), false);
  assert.equal(bugs.isReport(report({ author: { id: BOT } }), base), false);
  assert.equal(bugs.isReport(report({ author: { id: USER, bot: true } }), base), false);
  assert.equal(bugs.isReport(report({ webhook_id: '5' }), base), false);
  assert.equal(bugs.isReport(report({ type: 6 }), base), false);
  assert.equal(bugs.isReport(report({ content: '   ' }), base), false);
});

test('a report is copied with its screenshot, without pinging anyone', async t => {
  const f = fixture(t);
  const accepted = f.controller().message(report({ content: '@everyone steps: 1. jump', attachments: [
    { url: 'https://cdn.discordapp.com/a/shot one.png', filename: 'shot one.png', size: 3, content_type: 'image/png' }] }));
  assert.equal(accepted, true);
  assert.equal(f.controller().message(report()), false, 'the same message is archived once');
  await f.controller().idle();
  const call = f.calls.find(item => item.route === `/channels/${ARCHIVE}/messages`);
  assert.ok(call.body instanceof FormData);
  const payload = JSON.parse(call.body.get('payload_json'));
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.match(payload.content, new RegExp(`<@${USER}>.*discord\\.com/channels/${GUILD}/${CHANNEL}/9000000000006065873`));
  assert.match(payload.embeds[0].description, /steps: 1\. jump/);
  assert.equal(payload.embeds[0].image.url, 'attachment://0_shot_one.png');
  assert.equal(call.body.get('files[0]').name, '0_shot_one.png');
});

test('files too large or that fail to download are kept as links', async t => {
  const f = fixture(t, { download: async () => { throw new Error('gone'); } });
  f.controller().message(report({ attachments: [
    { url: 'https://cdn/big.mov', filename: 'big.mov', size: bugs.MAX_FILE_BYTES + 1 },
    { url: 'https://cdn/lost.png', filename: 'lost.png', size: 10, content_type: 'image/png' }] }));
  await f.controller().idle();
  const call = f.calls.find(item => item.route === `/channels/${ARCHIVE}/messages`);
  assert.equal(call.body instanceof FormData, false);
  assert.match(call.body.embeds[0].description, /big\.mov\]\(https:\/\/cdn\/big\.mov\)/);
  assert.match(call.body.embeds[0].description, /lost\.png/);
  assert.equal(call.body.embeds[0].image, undefined);
});
