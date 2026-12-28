'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AccountStore } = require('../Server/Multiplayer/store');
const { createServer } = require('../Server/Multiplayer/server');
const { verifyPassword } = require('../Server/Multiplayer/passwords');
const bot = require('../Server/Multiplayer/discord-password');

const GUILD = '9000000000030621040', HOUR = 3600000;
const MEMBER = '123456789012345678', OTHER = '234567890123456789';

function storeFixture(t, clock) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-password-'));
  const store = new AccountStore(path.join(dir, 'test.db'), { clock: () => clock.now });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const link = (discordId, username) => store.register({ username, passwordHash: 'scrypt$old',
    invite: store.issueDiscordInvite({ discordId, discordName: username }).code });
  return { store, link };
}

test('a linked member resets once per 24 hours; the account\'s sessions close; unlinked and banned members cannot', t => {
  const clock = { now: Date.parse('2026-12-13T10:00:00Z') };
  const { store, link } = storeFixture(t, clock);
  const account = link(MEMBER, 'frosty');
  const { token } = store.createSession(account.accountId, 'test');
  assert.ok(store.sessionAccount(token));

  assert.deepEqual(store.discordPasswordReset({ discordId: MEMBER }), { status: 'ready', account: { username: 'frosty', displayName: 'frosty' } });
  const done = store.discordPasswordReset({ discordId: MEMBER, passwordHash: 'scrypt$new' });
  assert.equal(done.status, 'reset');
  assert.equal(done.nextAt, clock.now + 24 * HOUR);
  assert.equal(store.loginRecord('frosty').passwordHash, 'scrypt$new');
  assert.equal(store.sessionAccount(token), null);

  clock.now += 23 * HOUR;
  const early = store.discordPasswordReset({ discordId: MEMBER, passwordHash: 'scrypt$again' });
  assert.equal(early.status, 'cooldown');
  assert.equal(early.nextAt, done.nextAt);
  assert.equal(store.loginRecord('frosty').passwordHash, 'scrypt$new');
  clock.now += HOUR;
  assert.equal(store.discordPasswordReset({ discordId: MEMBER }).status, 'ready');

  assert.equal(store.discordPasswordReset({ discordId: OTHER }).status, 'not_linked');
  store.issueDiscordInvite({ discordId: OTHER, discordName: 'lurker' });
  assert.equal(store.discordPasswordReset({ discordId: OTHER, passwordHash: 'scrypt$x' }).status, 'not_linked');

  const banned = link('345678901234567890', 'grinch');
  store.ban(banned.accountId, { days: 30, reason: 'test', source: 'admin' });
  assert.equal(store.discordPasswordReset({ discordId: '345678901234567890', passwordHash: 'scrypt$x' }).status, 'blocked');
  assert.equal(store.loginRecord('grinch').passwordHash, 'scrypt$old');
  assert.deepEqual(store.discordPasswordResets().map(reset => reset.username), ['frosty']);
  assert.throws(() => store.discordPasswordReset({ discordId: 'nope' }), /Discord/);
});

test('the internal route hashes the password, refuses short ones without spending the 24 hours, and never returns the account id', async t => {
  const clock = { now: Date.parse('2026-12-13T10:00:00Z') };
  const { store, link } = storeFixture(t, clock);
  const key = '7d'.repeat(32);
  const server = createServer({ store, discordInviteKey: key, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); });
  const root = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${root}/internal/discord/password`, { method: 'POST', body: '{}' })).status, 404);
  link(MEMBER, 'frosty');
  const service = bot.createPasswordService({ url: root, key });

  assert.deepEqual(await service.check(MEMBER), { status: 'ready', account: { username: 'frosty', displayName: 'frosty' } });
  assert.equal((await service.reset(MEMBER, 'short')).status, 'invalid_password');
  const done = await service.reset(MEMBER, 'correct horse battery');
  assert.equal(done.status, 'reset');
  assert.equal(done.account.accountId, undefined);
  assert.ok(await verifyPassword('correct horse battery', store.loginRecord('frosty').passwordHash));
  assert.equal((await service.reset(MEMBER, 'another password')).status, 'cooldown');
  assert.ok(await verifyPassword('correct horse battery', store.loginRecord('frosty').passwordHash));
  assert.equal((await service.check(OTHER)).status, 'not_linked');
});

function controllerFixture(service) {
  const calls = [];
  const api = async (method, route, body) => { calls.push({ method, route, body }); return {}; };
  const controller = bot.createPasswordController({ api, guild: GUILD, service, log: () => {} });
  const event = (type, data, id = MEMBER) => ({ id: 'i1', token: 'tok', application_id: 'app', type, guild_id: GUILD,
    member: { user: { id, username: 'frosty' } }, data });
  const modal = (password, confirm) => event(5, { custom_id: bot.SUBMIT, components: [
    { type: 18, component: { type: 4, custom_id: 'password', value: password } },
    { type: 18, component: { type: 4, custom_id: 'confirm', value: confirm } }] });
  return { calls, controller, event, modal };
}

test('the command opens a private form, every answer is ephemeral and the password is never logged or shown', async () => {
  const resets = [];
  const service = {
    check: async discordId => discordId === MEMBER ? { status: 'ready', account: { username: 'frosty' } }
      : { status: 'cooldown', account: { username: 'snow' }, nextAt: Date.parse('2026-12-14T10:00:00Z') },
    reset: async (discordId, password) => { resets.push([discordId, password]); return { status: 'reset', account: { username: 'frosty' }, nextAt: 1 }; },
  };
  const { calls, controller, event, modal } = controllerFixture(service);

  assert.equal(await controller.interaction(event(3, { custom_id: 'invite:request' })), false);
  assert.equal(await controller.interaction(event(2, { name: 'reset-password' })), true);
  assert.equal(calls[0].body.type, 9);
  assert.equal(calls[0].body.data.custom_id, bot.SUBMIT);
  assert.match(calls[0].body.data.title, /frosty/);

  calls.length = 0;
  await controller.interaction(event(2, { name: 'reset-password' }, OTHER));
  assert.equal(calls[0].body.type, 4);
  assert.equal(calls[0].body.data.flags, 1 << 6);
  assert.match(calls[0].body.data.embeds[0].title, /Not yet/);

  calls.length = 0;
  await controller.interaction(modal('one password', 'two password'));
  assert.match(calls[0].body.data.embeds[0].title, /differ/);
  await controller.interaction(modal('short', 'short'));
  assert.match(calls[1].body.data.embeds[0].title, /Invalid/);
  assert.equal(resets.length, 0);

  calls.length = 0;
  await controller.interaction(modal(' spaced password ', ' spaced password '));
  assert.deepEqual(resets, [[MEMBER, ' spaced password ']]);
  assert.deepEqual(calls[0].body, { type: 5, data: { flags: 1 << 6 } });
  assert.equal(calls[1].method, 'PATCH');
  assert.match(calls[1].body.embeds[0].title, /changed/);
  assert.ok(!JSON.stringify(calls).includes('spaced password'));

  // Another guild never reaches the service.
  calls.length = 0;
  await controller.interaction({ ...event(2, { name: 'reset-password' }), guild_id: '1' });
  assert.match(calls[0].body.data.embeds[0].title, /wrong/);
});

test('the form still opens when the service does not answer in time', async () => {
  const { calls, controller, event } = controllerFixture({ check: async () => { throw new Error('timeout'); }, reset: async () => ({}) });
  await controller.interaction(event(2, { name: 'reset-password' }));
  assert.equal(calls[0].body.type, 9);
});

test('registering removes every old global command and registers both account commands on the guild', async () => {
  const { calls, controller } = controllerFixture({});
  await controller.register('999');
  assert.deepEqual(calls.map(call => [call.method, call.route, call.body.map(command => command.name)]), [
    ['PUT', '/applications/999/commands', []],
    ['PUT', `/applications/999/guilds/${GUILD}/commands`, ['reset-password', 'pseudo']]]);
  assert.ok(bot.COMMANDS[0].description.length <= 100 && bot.COMMANDS[0].description_localizations.fr.length <= 100);
});

test('every answer is a valid private embed', () => {
  for (const status of ['reset', 'cooldown', 'not_linked', 'blocked', 'invalid_password', 'mismatch', 'busy', 'error']) {
    const message = bot.resultMessage({ status, account: { username: 'frosty' }, nextAt: Date.now() });
    assert.equal(message.flags, 1 << 6, status);
    assert.ok(message.embeds[0].title.length <= 256 && message.embeds[0].description.length <= 4096, status);
  }
  const form = bot.formModal({ username: 'a'.repeat(16) });
  assert.ok(form.title.length <= 45);
  for (const field of form.components) assert.ok(field.label.length <= 45 && field.description.length <= 100);
});

test('/pseudo changes only the linked profile, privately, with one free change shared with the launcher', async t => {
  const clock = { now: Date.now() };
  const { store, link } = storeFixture(t, clock);
  const first = link(MEMBER, 'frosty');
  const key = 'aa'.repeat(32);
  const server = createServer({ store, discordInviteKey: key, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const service = bot.createPasswordService({ url, key });
  assert.equal((await fetch(url + '/internal/discord/rename', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await service.rename(OTHER, 'Snow')).status, 'not_linked');
  const other = link(OTHER, 'Snow');
  assert.equal((await service.rename(MEMBER, 'bad name')).status, 'invalid_display_name');
  assert.equal((await service.rename(MEMBER, 'snow')).status, 'display_name_taken');
  assert.equal((await service.rename(MEMBER, 'frosty')).status, 'unchanged');
  const { calls, controller, event } = controllerFixture(service);
  const command = { ...event(2, { name: 'pseudo', options: [{ name: 'pseudo', value: 'Winter_1' }] }), locale: 'fr' };
  await controller.interaction({ ...command, guild_id: 'wrong' });
  assert.equal(calls.length, 0);
  await controller.interaction(command);
  assert.equal(calls[0].body.data.flags, 64);
  assert.match(calls[1].body.content, /Ton pseudo.*Winter_1/);
  assert.equal(store.loginRecord('frosty').displayName, 'Winter_1');
  assert.equal(store.loginRecord('Snow').displayName, 'Snow');
  assert.match(calls[1].body.content, /restants : 0/);
  clock.now += 30 * 24 * HOUR;
  assert.throws(() => store.rename(first.accountId, 'Again'), e => e.code === 'no_renames');
  assert.deepEqual(await service.rename(MEMBER, 'Again'), { status: 'no_renames' });
  assert.equal(store.renameBalance(other.accountId), 1);
  store.ban(other.accountId, { days: 30, reason: 'test', source: 'admin' });
  assert.equal((await service.rename(OTHER, 'Banned')).status, 'blocked');
});
