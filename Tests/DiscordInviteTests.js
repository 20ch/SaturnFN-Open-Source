'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AccountStore } = require('../Server/Multiplayer/store');
const { createServer, readConfig } = require('../Server/Multiplayer/server');
const { run: admin } = require('../Server/Multiplayer/admin');
const invites = require('../Server/Multiplayer/discord-invites');

const GUILD = '9000000000030621040', PANEL = invites.PANEL_CHANNEL, LOG = invites.LOG_CHANNEL;
const NOW = Date.parse('2026-11-08T12:00:00Z');
let serial = 1;
// A Discord id made at `created`: the bot reads the account's age from it.
const snowflake = created => String(((BigInt(Date.parse(created)) - 1420070400000n) << 22n) | BigInt(serial++));
const member = ({ created = '2022-03-01T00:00:00Z', joined = '2026-09-01T00:00:00Z', avatar = 'a1b2', flags = 0, publicFlags = 0,
  pending = false, username = 'player', permissions = '0' } = {}) =>
  ({ user: { id: snowflake(created), username, global_name: 'Player', avatar, public_flags: publicFlags }, joined_at: joined, flags, pending, permissions, roles: [] });
const ANSWERS = { mac: 'MacBook Air M1 · 8 GB', source: 'friend', why: 'My friends play every evening and I want to join them.', alts: 'only', rules: 'accept' };
const press = (who, extra = {}) => ({ id: `i${serial++}`, token: 'token', application_id: 'app', type: 3, guild_id: GUILD, channel_id: PANEL,
  member: who, data: { custom_id: 'invite:request' }, ...extra });
const submit = (who, answers = ANSWERS) => ({ id: `i${serial++}`, token: 'token', application_id: 'app', type: 5, guild_id: GUILD, channel_id: PANEL,
  member: who, data: { custom_id: 'invite:form', components: [
    { type: 18, component: { type: 4, custom_id: 'mac', value: answers.mac } },
    { type: 18, component: { type: 3, custom_id: 'source', values: [answers.source] } },
    { type: 18, component: { type: 4, custom_id: 'why', value: answers.why } },
    { type: 18, component: { type: 3, custom_id: 'alts', values: [answers.alts] } },
    { type: 18, component: { type: 3, custom_id: 'rules', values: [answers.rules] } },
  ] } });

function fixture(t, { maxPerHour = 20, service: override } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-discord-invites-'));
  const store = new AccountStore(path.join(dir, 'test.db'));
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const calls = [], logs = [];
  const state = { dmClosed: false, panelGone: false, nextMessage: 500 };
  const api = async (method, route, body) => {
    calls.push({ method, route, body: structuredClone(body) });
    if (route === '/users/@me/channels') {
      if (state.dmClosed) { const error = new Error('Cannot send messages to this user'); error.status = 403; throw error; }
      return { id: 'dm-channel' };
    }
    if (method === 'POST' && route === `/channels/${PANEL}/messages`) return { id: String(state.nextMessage++) };
    if (method === 'GET' && route.startsWith(`/channels/${PANEL}/messages/`) && state.panelGone) { const error = new Error('Unknown Message'); error.status = 404; throw error; }
    return {};
  };
  const service = override ?? { status: async id => store.discordInvite(id), revoke: async id => store.revokeDiscordInvite(id),
    issue: async ({ discordId, discordName }) => store.issueDiscordInvite({ discordId, discordName, maxPerHour }) };
  const controller = invites.createInviteController({ api, guild: GUILD, service, stateFile: path.join(dir, 'invite-panel.json'),
    clock: () => NOW, log: line => logs.push(line) });
  const callbacks = () => calls.filter(call => call.route.startsWith('/interactions/')).map(call => call.body);
  const edits = () => calls.filter(call => call.route.endsWith('/messages/@original')).map(call => call.body.content);
  const logEntries = () => calls.filter(call => call.method === 'POST' && call.route === `/channels/${LOG}/messages`).map(call => call.body);
  const dms = () => calls.filter(call => call.route === '/channels/dm-channel/messages').map(call => call.body);
  return { store, calls, logs, state, controller, callbacks, edits, logEntries, dms, dir };
}
const fieldsOf = entry => Object.fromEntries(entry.embeds[0].fields.map(field => [field.name.replace(/ · .*/, ''), field.value]));

test('the panel is posted once, pinned, checked again later and posted again when deleted', async t => {
  const { controller, calls, state, dir } = fixture(t);
  await controller.tick();
  const posted = calls.filter(call => call.method === 'POST' && call.route === `/channels/${PANEL}/messages`);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body.components[0].components[0].custom_id, 'invite:request');
  assert.match(posted[0].body.embeds[0].description, /invite-only/);
  assert.ok(calls.some(call => call.method === 'PUT' && call.route === `/channels/${PANEL}/messages/pins/500`));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'invite-panel.json'), 'utf8')).messageId, '500');
  calls.length = 0;
  await controller.tick();
  assert.deepEqual(calls.map(call => `${call.method} ${call.route}`), [`GET /channels/${PANEL}/messages/500`]);
  state.panelGone = true; calls.length = 0;
  await controller.tick();
  assert.ok(calls.some(call => call.method === 'POST' && call.route === `/channels/${PANEL}/messages`), 'a deleted panel comes back');
});

test('an eligible member gets the five-question form', async t => {
  const { controller, callbacks, logEntries } = fixture(t);
  assert.equal(await controller.interaction(press(member())), true);
  const [modal] = callbacks();
  assert.equal(modal.type, 9);
  assert.equal(modal.data.custom_id, 'invite:form');
  assert.ok(modal.data.title.length <= 45);
  assert.deepEqual(modal.data.components.map(item => item.component.custom_id), ['mac', 'source', 'why', 'alts', 'rules']);
  assert.ok(modal.data.components.every(item => item.type === 18 && item.label.length <= 45 && (item.description ?? '').length <= 100));
  assert.equal(logEntries().length, 0, 'opening the form is not logged');
  assert.equal(await controller.interaction({ ...press(member()), data: { custom_id: 'shop:edit' } }), false, 'other buttons are left alone');
});

test('alt checks: young accounts, Discord spammer flag and pending members are refused and logged once', async t => {
  const { controller, callbacks, logEntries } = fixture(t);
  const young = member({ created: '2026-10-30T00:00:00Z' });
  await controller.interaction(press(young));
  await controller.interaction(press(young));
  assert.equal(callbacks().length, 2);
  for (const answer of callbacks()) { assert.equal(answer.type, 4); assert.equal(answer.data.flags, 1 << 6); assert.match(answer.data.content, /at least 30 days old/); }
  assert.equal(logEntries().length, 1, 'repeated clicks for the same refusal are logged once');
  assert.match(logEntries()[0].embeds[0].title, /refused/);
  assert.match(fieldsOf(logEntries()[0]).Reason, /younger than 30 days/);
  assert.deepEqual(logEntries()[0].allowed_mentions, { parse: [] });
  const cases = [[member({ publicFlags: 1 << 20 }), /flagged this account/], [member({ pending: true }), /Accept the server rules/]];
  for (const [who, message] of cases) {
    await controller.interaction(press(who));
    assert.match(callbacks().at(-1).data.content, message);
  }
  assert.equal(callbacks().filter(answer => answer.type === 9).length, 0, 'no form for a refused member');
  // Time on the server is not a condition: a member who joined a minute ago gets the form, without a warning for it.
  const newcomer = member({ joined: '2026-11-08T11:59:00Z' });
  await controller.interaction(press(newcomer));
  assert.equal(callbacks().at(-1).type, 9);
  assert.deepEqual(invites.inspectMember(newcomer, NOW).warnings, []);
});

test('a valid form sends the code in DMs, edits the private answer and logs everything with a revoke button', async t => {
  const { controller, store, callbacks, edits, dms, logEntries } = fixture(t);
  const who = member({ avatar: null, username: 'newplayer2024' });
  await controller.interaction(submit(who));
  assert.deepEqual(callbacks(), [{ type: 5, data: { flags: 1 << 6 } }], 'the answer is deferred first');
  const given = store.discordInvite(who.user.id);
  assert.match(given.code, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  assert.equal(dms().length, 1);
  assert.ok(dms()[0].embeds[0].description.includes(given.code));
  assert.match(JSON.stringify(dms()[0].embeds[0].fields), /I have an invitation code/);
  assert.match(edits()[0], /in your DMs/);
  assert.ok(!edits()[0].includes(given.code), 'the channel answer does not repeat a delivered code');
  const [entry] = logEntries(), fields = fieldsOf(entry);
  assert.match(entry.embeds[0].title, /sent/);
  assert.ok(fields.Code.includes(given.code));
  assert.equal(fields.Delivery, 'Direct message');
  assert.match(fields.Mac, /MacBook Air M1/);
  assert.equal(fields['Found SaturnFN via'], 'A friend');
  assert.match(fields.Signals, /No profile picture/);
  assert.match(fields.Signals, /long number/);
  assert.ok(entry.embeds[0].fields.every(field => field.value.length <= 1024 && field.value.length > 0));
  assert.equal(entry.components[0].components[0].custom_id, `invite:revoke:${who.user.id}`);
});

test('closed DMs show the code privately; a second request sends the same code again', async t => {
  const { controller, store, state, edits, dms, logEntries, callbacks } = fixture(t);
  const who = member();
  state.dmClosed = true;
  await controller.interaction(submit(who));
  const code = store.discordInvite(who.user.id).code;
  assert.ok(edits()[0].includes(code));
  assert.match(edits()[0], /DMs are closed/);
  assert.equal(fieldsOf(logEntries()[0]).Delivery, 'DMs closed: shown privately in the channel');
  state.dmClosed = false;
  await controller.interaction(press(who));
  assert.equal(callbacks().at(-1).type, 5, 'resending defers instead of opening the form');
  assert.match(dms().at(-1).embeds[0].title, /again/);
  assert.ok(dms().at(-1).embeds[0].description.includes(code));
  assert.match(edits().at(-1), /sent it to you again/);
  assert.match(logEntries().at(-1).embeds[0].title, /sent again/);
  assert.equal(store.listDiscordInvites().length, 1, 'still one code for the member');
  const sent = dms().length, logged = logEntries().length;
  await controller.interaction(press(who));
  assert.match(callbacks().at(-1).data.content, /already sent your invite code a moment ago/);
  assert.equal(dms().length, sent, 'clicking again within 10 minutes does not send another DM');
  assert.equal(logEntries().length, logged);
});

test('form answers: rules declined, a second account and a too short reason are refused', async t => {
  const { controller, store, edits, logEntries } = fixture(t);
  const cases = [[{ rules: 'decline' }, /accept the rules/], [{ alts: 'other' }, /one SaturnFN account/], [{ why: 'pleaseeeeeeeeeeeeeeeee' }, /in a sentence/]];
  for (const [change, message] of cases) {
    const who = member();
    await controller.interaction(submit(who, { ...ANSWERS, ...change }));
    assert.match(edits().at(-1), message);
    assert.equal(store.discordInvite(who.user.id), null);
  }
  assert.equal(logEntries().length, 3, 'every refused form is logged');
  assert.equal(invites.checkAnswers(ANSWERS), null);
});

test('a used code, a banned account and the hourly limit stop new codes', async t => {
  const { controller, store, callbacks, edits } = fixture(t, { maxPerHour: 2 });
  const first = member();
  await controller.interaction(submit(first));
  const account = store.register({ username: 'FirstPlayer', invite: store.discordInvite(first.user.id).code, passwordHash: 'test' });
  await controller.interaction(press(first));
  assert.match(callbacks().at(-1).data.content, /already created your SaturnFN account/);
  store.ban(account.accountId, { days: 30, reason: 'alt', source: 'admin' });
  await controller.interaction(press(first));
  assert.match(callbacks().at(-1).data.content, /banned/);
  await controller.interaction(submit(member()));
  await controller.interaction(submit(member()));
  assert.match(edits().at(-1), /Too many invite codes/);
});

test('the staff revoke an unused code from the log channel; members and other channels cannot', async t => {
  const { controller, store, callbacks, logEntries } = fixture(t);
  const who = member();
  await controller.interaction(submit(who));
  const message = { embeds: logEntries()[0].embeds };
  const staff = member({ permissions: String(1 << 10) });
  const click = (by, channel = LOG) => ({ id: `i${serial++}`, token: 'token', application_id: 'app', type: 3, guild_id: GUILD, channel_id: channel,
    member: by, message, data: { custom_id: `invite:revoke:${who.user.id}` } });
  await controller.interaction(click(staff, PANEL));
  assert.match(callbacks().at(-1).data.content, /Only the staff/);
  await controller.interaction(click(member({ permissions: '0' })));
  assert.match(callbacks().at(-1).data.content, /Only the staff/);
  assert.equal(store.discordInvite(who.user.id).revokedAt, null);
  await controller.interaction(click(staff));
  const update = callbacks().at(-1);
  assert.equal(update.type, 7);
  assert.deepEqual(update.data.components, []);
  assert.match(update.data.embeds[0].fields.at(-1).value, new RegExp(`<@${staff.user.id}>`));
  const code = store.discordInvite(who.user.id).code;
  assert.throws(() => store.register({ username: 'AltPlayer', invite: code, passwordHash: 'test' }), /invalide/);
  await controller.interaction(press(who));
  assert.match(callbacks().at(-1).data.content, /staff refused/);
  const lines = [];
  await admin(['discord-reset', who.user.id], { store, print: line => lines.push(line), catalog: [], names: new Map() });
  assert.match(lines[0], /supprimé/);
  assert.equal(store.discordInvite(who.user.id), null, 'after a reset the member may ask again');
});

test('the service being down answers a controlled message and logs the failure', async t => {
  const failing = { status: async () => { throw new Error('connect ECONNREFUSED'); }, issue: async () => { throw new Error('connect ECONNREFUSED'); }, revoke: async () => null };
  const { controller, callbacks, edits, logEntries } = fixture(t, { service: failing });
  await controller.interaction(press(member()));
  assert.match(callbacks().at(-1).data.content, /unavailable right now/);
  await controller.interaction(submit(member()));
  assert.match(edits().at(-1), /unavailable right now/);
  assert.equal(logEntries().filter(entry => /failed/.test(entry.embeds[0].title)).length, 2);
});

test('internal invite routes need the key on loopback, keep one code per member and never leak through a proxy', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-discord-routes-'));
  const store = new AccountStore(path.join(dir, 'test.db')), key = '7e'.repeat(32);
  const server = createServer({ store, discordInviteKey: key, discordInvitesPerHour: 5, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const root = `http://127.0.0.1:${server.address().port}`, discordId = '123456789012345678';
  const post = (route, body, headers = {}) => fetch(`${root}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  for (const headers of [{}, { Authorization: `Bearer ${'aa'.repeat(32)}` }, { Authorization: `Bearer ${key}`, 'X-Forwarded-For': '203.0.113.9' }])
    assert.equal((await post('/internal/discord/invites', { discordId }, headers)).status, 404);
  const service = invites.createInviteService({ url: root, key });
  assert.equal(await service.status(discordId), null);
  const first = await service.issue({ discordId, discordName: 'player' });
  assert.equal(first.created, true);
  const again = await service.issue({ discordId, discordName: 'player' });
  assert.equal(again.created, false);
  assert.equal(again.code, first.code);
  assert.equal(again.sentCount, 2);
  await assert.rejects(service.issue({ discordId: 'not-an-id' }), error => error.status === 400 && error.code === 'invalid_discord_id');
  const revoked = await service.revoke(discordId);
  assert.ok(revoked.revokedAt);
  assert.equal((await service.status(discordId)).revokedAt, revoked.revokedAt);
  assert.equal(readConfig({ SATURNFN_DISCORD_INVITE_KEY: key }).discordInviteKey, key);
  assert.equal(readConfig({}).discordInvitesPerHour, 20);
  assert.throws(() => readConfig({ SATURNFN_DISCORD_INVITE_KEY: 'short' }), /invalide/);
  assert.throws(() => invites.readRules({ SATURNFN_INVITE_MIN_ACCOUNT_DAYS: 'ten' }), /invalide/);
  assert.deepEqual(invites.readRules({ SATURNFN_INVITE_MIN_ACCOUNT_DAYS: '60' }), { minAccountDays: 60 });
});

test('a database from before version 14 gains the Discord invites table and keeps its codes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-discord-migrate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.db');
  const old = new AccountStore(file), code = old.createInvite();
  old.db.exec('DROP TABLE discord_invites; PRAGMA user_version = 13');
  old.close();
  const upgraded = new AccountStore(file);
  t.after(() => upgraded.close());
  assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, 20);
  assert.equal(upgraded.listInvites()[0].code, code);
  assert.equal(upgraded.issueDiscordInvite({ discordId: '223456789012345678' }).created, true);
});
