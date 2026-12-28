'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AccountStore } = require('../Server/Multiplayer/store');
const { createServer } = require('../Server/Multiplayer/server');
const winterfest = require('../Server/Multiplayer/winterfest');
const panel = require('../Server/Multiplayer/discord-winterfest');
const { BASE_ITEMS } = require('../Tools/Lobby/profiles');

const GUILD = '9000000000030621040', CHANNEL = panel.WINTERFEST_CHANNEL;

function storeFixture(t, time) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-winterfest-'));
  const store = new AccountStore(path.join(dir, 'test.db'), { clock: () => time });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  // A member who created their account with the bot's code.
  const link = (discordId, username) => store.register({ username, passwordHash: 'x',
    invite: store.issueDiscordInvite({ discordId, discordName: username }).code });
  return { store, link };
}

test('the calendar runs 6 → 25 December in Paris time, ends on a SaturnFN Series outfit and avoids the Battle Pass and base items', () => {
  const { CALENDAR } = winterfest;
  assert.equal(CALENDAR.length, 20);
  assert.equal(CALENDAR.at(-1).item, 'AthenaCharacter:Character_StallionAviator');
  CALENDAR.forEach((gift, index) => {
    assert.equal(Date.parse(`${gift.day}T12:00:00Z`) - Date.parse('2026-12-06T12:00:00Z'), index * 86400000);
    assert.ok(gift.joke && gift.name && winterfest.KIND[gift.kind]);
  });
  const pass = JSON.stringify(require('../Tools/Lobby/Season13/battlepass.json').tiers).toLowerCase();
  const base = new Set(BASE_ITEMS.map(item => item.toLowerCase()));
  for (const gift of CALENDAR.filter(gift => gift.item)) {
    assert.ok(!pass.includes(gift.item.split(':')[1].toLowerCase()), `${gift.name} est dans le Battle Pass`);
    assert.ok(!base.has(gift.item.toLowerCase()), `${gift.name} est un objet de base`);
  }
  // 23:30 UTC on 5 December is already the 6th in Paris.
  assert.equal(winterfest.winterfestState(Date.parse('2026-12-05T23:30:00Z')).gift.name, 'Sgt. Winter');
  assert.equal(winterfest.winterfestState(Date.parse('2026-12-05T22:30:00Z')).phase, 'before');
  assert.equal(winterfest.winterfestState(Date.parse('2026-12-25T23:30:00Z')).phase, 'over');
  assert.equal(winterfest.nextMidnight(Date.parse('2026-12-06T10:00:00Z')), Date.parse('2026-12-06T23:00:00Z'));
});

test('a linked member opens today\'s present once; owned items become V-Bucks; unlinked and banned members get nothing', t => {
  const { store, link } = storeFixture(t, Date.parse('2026-12-06T10:00:00Z'));
  const day = '2026-12-06', gift = winterfest.CALENDAR[0];
  const account = link('123456789012345678', 'snowman');
  const first = store.claimWinterfest({ discordId: '123456789012345678', day, gift });
  assert.equal(first.status, 'claimed');
  assert.deepEqual(first.reward, { kind: 'outfit', item: gift.item, name: 'Sgt. Winter' });
  assert.ok(store.locker(account.accountId).items.includes(gift.item));
  assert.equal(store.claimWinterfest({ discordId: '123456789012345678', day, gift }).status, 'already');
  const vbucks = store.claimWinterfest({ discordId: '123456789012345678', day: '2026-12-09', gift: winterfest.CALENDAR[3] });
  assert.deepEqual(vbucks.reward, { kind: 'vbucks', amount: 500 });
  assert.equal(store.pendingVbucksGrants(account.accountId)[0].amount, 500);

  assert.equal(store.claimWinterfest({ discordId: '999999999999999999', day, gift }).status, 'not_linked');
  // A code given but never used is no link either.
  store.issueDiscordInvite({ discordId: '888888888888888888', discordName: 'lurker' });
  assert.equal(store.claimWinterfest({ discordId: '888888888888888888', day, gift }).status, 'not_linked');

  const owner = link('234567890123456789', 'collector');
  store.grantItems('collector', [gift.item]);
  const swapped = store.claimWinterfest({ discordId: '234567890123456789', day, gift, consolationVbucks: 250 });
  assert.deepEqual(swapped.reward, { kind: 'vbucks', amount: 250, alreadyOwned: 'Sgt. Winter' });
  assert.equal(store.pendingVbucksGrants(owner.accountId)[0].amount, 250);

  const banned = link('345678901234567890', 'grinch');
  store.ban(banned.accountId, { days: 30, reason: 'test', source: 'admin' });
  assert.equal(store.claimWinterfest({ discordId: '345678901234567890', day, gift }).status, 'banned');
  assert.equal(store.locker(banned.accountId).items.length, 0);
  assert.equal(store.winterfestClaims().length, 3);
  assert.throws(() => store.claimWinterfest({ discordId: 'nope', day, gift }), /Discord/);
});

test('the internal route decides the day itself, and the panel follows the days', async t => {
  const { store, link } = storeFixture(t, Date.parse('2026-12-25T09:00:00Z'));
  const key = '5c'.repeat(32);
  const server = createServer({ store, discordInviteKey: key, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); });
  const root = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${root}/internal/discord/winterfest`, { method: 'POST', body: '{}' })).status, 404);
  link('123456789012345678', 'elf');
  const service = panel.createWinterfestService({ url: root, key });
  const result = await service.claim('123456789012345678');
  assert.equal(result.status, 'claimed');
  assert.equal(result.reward.name, 'Polo Prodigy');
  assert.equal(result.number, 20);
  assert.equal(result.account.accountId, undefined);
  assert.equal((await service.claim('123456789012345678')).status, 'already');

  const calls = [];
  const api = async (method, route, body) => { calls.push({ method, route, body }); return method === 'POST' && route.endsWith('/messages') ? { id: '42' } : {}; };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-winterfest-bot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { now: Date.parse('2026-12-24T10:00:00Z') };
  const controller = panel.createWinterfestController({ api, guild: GUILD, service, stateFile: path.join(dir, 'panel.json'), clock: () => clock.now, log: () => {} });
  await controller.tick();
  await controller.tick();
  assert.deepEqual(calls.map(call => `${call.method} ${call.route}`), [`POST /channels/${CHANNEL}/messages`, `PUT /channels/${CHANNEL}/messages/pins/42`,
    `GET /channels/${CHANNEL}/messages/42`]);
  assert.match(calls[0].body.embeds[0].title, /Day 19\/20/);
  clock.now = Date.parse('2026-12-25T10:00:00Z');
  await controller.tick();
  assert.equal(calls.at(-1).method, 'PATCH');
  assert.match(calls.at(-1).body.embeds[0].title, /MERRY CHRISTMAS/);

  calls.length = 0;
  await controller.interaction({ id: 'i1', token: 'tok', application_id: 'app', type: 3, guild_id: GUILD,
    member: { user: { id: '456789012345678901', username: 'stranger' } }, data: { custom_id: 'winterfest:open' } });
  assert.equal(calls[0].body.type, 5);
  assert.match(calls[1].body.embeds[0].title, /chimney/);
});

test('every answer is a valid private embed', () => {
  const body = panel.panelMessage(winterfest.winterfestState(Date.parse('2026-12-06T10:00:00Z')));
  assert.match(body.embeds[0].description, /late/);
  assert.ok(body.embeds[0].fields.every(field => field.value.length <= 1024));
  for (const status of ['already', 'busy', 'not_linked', 'banned', 'before', 'over', 'error'])
    assert.equal(panel.claimMessage({ status }, '1').flags, 1 << 6);
  const opened = panel.claimMessage({ status: 'claimed', day: '2026-12-06', number: 1, total: 20, nextAt: 1, gift: winterfest.CALENDAR[0],
    reward: { kind: 'vbucks', amount: 250, alreadyOwned: 'Sgt. Winter' }, account: { displayName: 'elf' } }, '1');
  assert.match(opened.embeds[0].description, /sock/);
});
