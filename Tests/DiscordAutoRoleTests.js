'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAutoRole, COMMUNITY_ROLE, SWEEP_MS } = require('../Server/Multiplayer/discord-autorole');

const GUILD = '9000000000030621040';
const member = (id, { roles = [], bot = false, pending = false } = {}) => ({ user: { id: String(id), username: `user${id}`, bot }, roles, pending });
const roleRoute = id => `/guilds/${GUILD}/members/${id}/roles/${COMMUNITY_ROLE}`;

function fixture({ members = [], refuse = new Set(), limitOnce = new Set() } = {}) {
  const calls = [], logs = [], errors = [], sleeps = [];
  let clock = 1_000_000;
  const api = async (method, route) => {
    calls.push(`${method} ${route}`);
    if (method === 'GET') {
      const after = BigInt(new URL(route, 'https://x').searchParams.get('after'));
      const limit = Number(new URL(route, 'https://x').searchParams.get('limit'));
      return members.filter(item => BigInt(item.user.id) > after).slice(0, limit);
    }
    const id = route.split('/')[4];
    if (refuse.has(id)) throw Object.assign(new Error('403 Missing Permissions'), { status: 403 });
    if (limitOnce.delete(id)) throw Object.assign(new Error('429'), { status: 429, retryAfter: 2 });
    return null;
  };
  const autoRole = createAutoRole({ api, guild: GUILD, now: () => clock, sleep: async ms => { sleeps.push(ms); },
    log: line => logs.push(line), error: line => errors.push(line) });
  return { autoRole, calls, logs, errors, sleeps, advance: ms => { clock += ms; } };
}

test('a sweep gives the role to every human without it, skipping bots and members on the rules screen', async () => {
  const members = [member(1), member(2, { roles: [COMMUNITY_ROLE] }), member(3, { bot: true }), member(4, { pending: true }), member(5, { roles: ['9'] })];
  const { autoRole, calls, logs } = fixture({ members });
  const result = await autoRole.sweep();
  assert.deepEqual(result, { members: 5, added: 2, screening: 1 });
  assert.deepEqual(calls.filter(call => call.startsWith('PUT')), [`PUT ${roleRoute(1)}`, `PUT ${roleRoute(5)}`]);
  assert.match(logs[0], /2\/2 membres rattrapés sur 5, 1 attendent/);
});

test('the sweep reads every page of the member list', async () => {
  const members = Array.from({ length: 2300 }, (_, index) => member(10 + index, { roles: [COMMUNITY_ROLE] }));
  members[2299].roles = [];
  const { autoRole, calls } = fixture({ members });
  const result = await autoRole.sweep();
  assert.equal(result.members, 2300);
  assert.equal(calls.filter(call => call.startsWith('GET')).length, 3);
  assert.deepEqual(calls.filter(call => call.startsWith('PUT')), [`PUT ${roleRoute(2309)}`]);
});

test('sweeps run again only after the interval', async () => {
  const { autoRole, advance } = fixture({ members: [member(1)] });
  assert.ok(await autoRole.sweep());
  assert.equal(await autoRole.sweep(), null);
  advance(SWEEP_MS);
  assert.ok(await autoRole.sweep());
});

test('a newcomer gets the role at once, or once the rules screen is passed', async () => {
  const { autoRole, calls } = fixture();
  await autoRole.memberAdd(member(7));
  await autoRole.memberAdd(member(8, { pending: true }));
  await autoRole.memberAdd(member(9, { bot: true }));
  assert.deepEqual(calls, [`PUT ${roleRoute(7)}`]);
  await autoRole.memberUpdate(member(8, { pending: true }));
  await autoRole.memberUpdate(member(7));
  assert.deepEqual(calls, [`PUT ${roleRoute(7)}`]);
  await autoRole.memberUpdate(member(8));
  assert.deepEqual(calls, [`PUT ${roleRoute(7)}`, `PUT ${roleRoute(8)}`]);
  await autoRole.memberUpdate(member(8));
  assert.equal(calls.length, 2);
});

test('a member who leaves during the rules screen is forgotten', async () => {
  const { autoRole, calls } = fixture();
  await autoRole.memberAdd(member(8, { pending: true }));
  autoRole.memberRemove({ user: { id: '8' } });
  await autoRole.memberUpdate(member(8));
  assert.deepEqual(calls, []);
});

test('a rate limit waits and retries; a refused permission stops the sweep', async () => {
  const limited = fixture({ members: [member(1)], limitOnce: new Set(['1']) });
  assert.equal((await limited.autoRole.sweep()).added, 1);
  assert.ok(limited.sleeps.includes(2000));

  const refused = fixture({ members: [member(1), member(2)], refuse: new Set(['1']) });
  assert.equal((await refused.autoRole.sweep()).added, 0);
  assert.equal(refused.calls.filter(call => call.startsWith('PUT')).length, 1);
  assert.match(refused.errors[0], /Gérer les rôles/);
});
