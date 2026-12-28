'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { AccountStore } = require('../Server/Multiplayer/store');
const { createServer } = require('../Server/Multiplayer/server');
const { MatchReplay, STRIDE } = require('../Server/Multiplayer/match-replay');
const { createReportController, REPORT_CHANNEL, replayFile } = require('../Server/Multiplayer/discord-reports');

function fixture(t) {
  const store = new AccountStore(':memory:');
  t.after(() => store.close());
  const [reporterId, accusedId] = ['Alex', 'Luna'].map(username =>
    store.register({ username, invite: store.createInvite(), passwordHash: 'test' }).accountId);
  const matchId = 'a'.repeat(32), mode = 'duo';
  const replay = new MatchReplay({ host: { mode }, matchId });
  replay.join(reporterId); replay.join(accusedId);
  const frame = at => ({ at, rows: [[accusedId, 15, -123, 100, 130, -55, 80, 0, 1, 2, 5],
    [reporterId, 123, -150, 0, 0, 0, 70, 20, 0, 0, 6]] });
  const report = { matchId, mode, reporterId, accusedId, reason: 'TeamingUpWithEnemies', details: '@everyone </script>', days: 30 };
  return { store, replay, frame, report };
}

test('only the reported track is exported, spans blocks, validates data and plays without network or account identifiers', t => {
  const { replay, frame, report } = fixture(t);
  assert.equal(replay.append(frame(-1), 0), false);
  assert.equal(replay.append(frame(9000), 0), false);
  const bad = frame(0); bad.rows[0][3] = Infinity;
  assert.equal(replay.append(bad, 0), false);
  for (let t = 0; t <= 60000; t += 250) assert.ok(replay.append(frame(t), t));
  const base64 = replay.snapshot(report.accusedId), data = Buffer.from(base64, 'base64');
  assert.equal(data.length, 241 * STRIDE);
  assert.equal(data.readInt16LE(24), 108);
  assert.equal(data.readUInt32LE(240 * STRIDE), 60000);
  assert.equal(new MatchReplay({ host: { mode: 'solo' } }).snapshot(report.accusedId), null);
  const html = replayFile(base64);
  assert.ok(!html.includes(report.accusedId));
  assert.throws(() => replayFile('</script>'));
  const canvas = new Proxy({}, { get: () => () => {} });
  const elements = { map: { getContext: () => canvas } };
  const document = { getElementById: id => elements[id] ??= {} };
  vm.runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], { document, atob });
  assert.equal(elements.clock.textContent, '0:00 / 1:00');
  elements.next.onclick();
  assert.equal(elements.clock.textContent, '0:05 / 1:00');
  elements.seek.value = '60000'; elements.seek.oninput();
  assert.equal(elements.clock.textContent, '1:00 / 1:00');
});

test('Discord gets a single report with the native reason, attachments are purged on delivery and decisions are bound to the staff message', async t => {
  const { store, replay, frame, report } = fixture(t);
  replay.append(frame(0), 0);
  const id = store.recordPlayerReport(report, () => replay.snapshot(report.accusedId));
  assert.equal(store.recordPlayerReport(report, () => assert.fail('duplicate')), id);
  const key = 'a'.repeat(64), guild = '9000000000030621040', moderator = '123456789012345678', messageId = '223456789012345678';
  const server = createServer({ store, discordInviteKey: key, log() {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(url + '/internal/discord/reports/next', { method: 'POST' })).status, 404);
  const calls = [], api = async (method, route, body) => { calls.push({ method, route, body }); return { id: messageId }; };
  const bot = createReportController({ guild, url, key, api, canSend: () => true, botId: () => 'bot', log: assert.fail });
  await Promise.all([bot.tick(), bot.tick()]);
  await bot.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].route, '/channels/' + REPORT_CHANNEL + '/messages');
  const form = calls[0].body, body = JSON.parse(form.get('payload_json'));
  assert.match(JSON.stringify(body.embeds), /TeamingUpWithEnemies/);
  assert.deepEqual(body.allowed_mentions.parse, []);
  assert.doesNotMatch(await form.get('files[0]').text(), /everyone/);
  assert.equal(store.nextPlayerReport(), null);
  assert.equal(store.db.prepare('SELECT replay FROM player_reports').get().replay, null);
  const [ban, leave, video] = body.components[0].components;
  const click = (button, permissions, changes = {}) => bot.interaction({ type: 3, id: 'interaction', token: 'private',
    data: { custom_id: button.custom_id }, guild_id: guild, channel_id: REPORT_CHANNEL, member: { user: { id: moderator }, permissions },
    message: { id: messageId, author: { id: 'bot' } }, ...changes });
  await click(ban, '4', { channel_id: 'other' });
  assert.equal(calls.length, 1);
  await click(video, '0');
  assert.match(calls.at(-1).body.data.content, /Permission/);
  await click(video, '4');
  assert.match(calls.at(-1).body.data.content, /Vidéo indisponible/);
  await click(ban, '0');
  assert.equal(calls.at(-1).body.data.flags, 64);
  await click(ban, '4', { message: { id: '323456789012345678', author: { id: 'bot' } } });
  assert.equal(store.activeBan(report.accusedId), null);
  await click(ban, '4');
  const sanction = store.activeBan(report.accusedId);
  assert.equal(sanction.details.moderator, moderator);
  assert.equal(sanction.expiresAt - sanction.createdAt, 30 * 86400000);
  assert.equal(calls.at(-1).body.type, 7);
  assert.deepEqual(calls.at(-1).body.data.components, [{ type: 1, components: [video] }]);
  await click(leave, '8');
  await click(ban, '8');
  assert.equal(store.listBans().length, 1);
  assert.equal(store.activeBan(report.reporterId), null);
});

test('leave does not ban, even when a second moderator tries to override it', t => {
  const { report, store } = fixture(t);
  const id = store.recordPlayerReport(report, () => null);
  const messageId = '123456789012345678', moderator = '323456789012345678';
  assert.ok(store.deliveredPlayerReport(id, messageId));
  assert.deepEqual(store.decidePlayerReport({ id, messageId, moderator, decision: 'leave' }), { decision: 'leave', moderator });
  assert.deepEqual(store.decidePlayerReport({ id, messageId, moderator, decision: 'ban' }), { decision: 'leave', moderator });
  assert.equal(store.activeBan(report.accusedId), null);
});

test('video chunks are bound to the reported launcher and the staff message, expire and allow seeking', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const videoDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'reports-'));
  t.after(() => fs.rmSync(videoDir, { recursive: true, force: true }));
  const { report, store } = fixture(t);
  const id = store.recordPlayerReport(report, () => null), key = 'b'.repeat(64), messageId = '123456789012345678';
  const user = store.createSession(report.accusedId).token, other = store.createSession(report.reporterId).token;
  const game = store.createSession(report.accusedId, '', { scope: 'game' }).token;
  const server = createServer({ store, videoDir, discordInviteKey: key, log() {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const chunk = 1024 * 1024;
  const box = (name, size) => {
    const bytes = Buffer.alloc(size);
    bytes.writeUInt32BE(size); bytes.write(name, 4); return bytes;
  };
  const media = box('mdat', 2 * chunk);
  media.writeUInt32BE(1); media.writeBigUInt64BE(BigInt(media.length), 8);
  const movie = Buffer.concat([box('ftyp', 32), box('moov', 100), media]);
  const upload = async (token, start, data = movie) => {
    const body = data.subarray(start, start + chunk);
    return (await fetch(url + '/v1/launcher/replay/' + id, { method: 'PUT', body, headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'video/mp4',
      'Content-Range': 'bytes ' + start + '-' + (start + body.length - 1) + '/' + data.length } })).status;
  };
  const link = async messageId => (await fetch(url + '/internal/discord/reports/video', { method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ id, messageId }) })).json();
  const guild = '9000000000030621040';
  let callback;
  const bot = createReportController({ guild, url, key, botId: () => 'bot', canSend: () => true, log: assert.fail,
    api: async (method, route, body) => { callback = body; } });
  const clickVideo = () => bot.interaction({ type: 3, id: 'interaction', token: 'private', guild_id: guild, channel_id: REPORT_CHANNEL,
    data: { custom_id: 'report:video:' + id }, member: { user: { id: '223456789012345678' }, permissions: '4' },
    message: { id: messageId, author: { id: 'bot' } } });
  store.deliveredPlayerReport(id, messageId);
  await clickVideo();
  assert.match(callback.data.content, /n’a encore rien reçu/);
  assert.equal(await upload(other, 0), 403);
  assert.equal(await upload(game, 0), 401);
  assert.equal(await upload(user, 0, box('ftyp', 12)), 400);
  assert.equal(await upload(user, chunk), 409);
  assert.deepEqual(await link(messageId), { status: 'missing' });
  assert.equal(await upload(user, 0), 204);
  assert.equal(await upload(user, 0), 204);
  assert.equal(await link('223456789012345678'), null);
  assert.deepEqual(await link(messageId), { status: 'uploading', percent: 49 });
  await clickVideo();
  assert.match(callback.data.content, /Transfert en cours · 49 %/);
  assert.equal(callback.data.flags, 64);
  const now = store.clock();
  store.clock = () => now + 61000;
  await clickVideo();
  assert.match(callback.data.content, /interrompu à 49 %/);
  assert.equal(await upload(user, chunk), 204);
  assert.deepEqual(await link(messageId), { status: 'uploading', percent: 99 });
  assert.equal(await upload(user, chunk * 2), 204);
  assert.equal(await upload(user, chunk * 2), 204);
  assert.equal(await link('223456789012345678'), null);
  await clickVideo();
  assert.equal(callback.type, 4);
  assert.equal(callback.data.flags, 64);
  const target = url + callback.data.content.match(/\/v1\/replays\/[a-f0-9]{64}/)[0];
  const seek = await fetch(target, { headers: { Range: 'bytes=4-7' } });
  assert.equal(seek.status, 206);
  assert.equal(await seek.text(), 'ftyp');
  assert.equal((await fetch(target, { headers: { Range: 'bytes=9999999-' } })).status, 416);
  assert.deepEqual(Buffer.from(await (await fetch(target)).arrayBuffer()), movie);
  store.clock = () => now + 12 * 60000;
  assert.equal((await fetch(target)).status, 404);
  store.clock = () => now + 49 * 3600000;
  assert.deepEqual(await link(messageId), { status: 'expired' });
  const videos = require('../Server/Multiplayer/report-video').reportVideos(videoDir, store);
  await videos.sweep(); videos.close();
  assert.deepEqual(fs.readdirSync(videoDir), []);
});

test('a live first chunk shows actual progress, and a failed or absent upload never leaves a permanent spinner', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'report-status-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { report, store } = fixture(t);
  const videos = require('../Server/Multiplayer/report-video').reportVideos(dir, store);
  t.after(() => videos.close());
  const id = store.recordPlayerReport(report, () => null), messageId = '123456789012345678';
  store.deliveredPlayerReport(id, messageId);
  const status = () => videos.link(id, messageId);
  const request = {
    headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-99/100', 'content-length': '100' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.alloc(35);
      assert.deepEqual(await status(), { status: 'uploading', percent: 35 });
      assert.equal(await videos.link(id, '123456789012345679'), null);
      throw Error('disconnected');
    }
  };
  await assert.rejects(videos.put(request, id, report.accusedId), /disconnected/);
  assert.deepEqual(await status(), { status: 'missing' });
  const now = store.clock();
  store.clock = () => now + 15 * 60000;
  assert.deepEqual(await status(), { status: 'unavailable' });
  assert.equal(await videos.put(request, id, report.accusedId), 403);
});
