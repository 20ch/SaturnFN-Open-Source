'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AccountStore } = require('../Server/Multiplayer/store');
const { createSocial, EpicError } = require('../Server/Multiplayer/social');
const { createServer } = require('../Server/Multiplayer/server');

const PARTY = type => `com.epicgames.social.party.notification.v0.${type}`;
function world(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-social-'));
  const store = new AccountStore(path.join(dir, 'saturnfn.db'));
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const social = createSocial({ store, offlineGraceMs: 60000, ...options });
  const account = name => store.register({ username: name, invite: store.createInvite(), passwordHash: 'h' });
  const events = {};
  const online = acc => { events[acc.accountId] = []; return social.connect(acc.accountId, event => events[acc.accountId].push(event)); };
  const messages = acc => events[acc.accountId].filter(event => event.type === 'message').map(event => JSON.parse(event.body));
  const types = acc => messages(acc).map(body => body.type);
  const call = (acc, method, route, body = {}, query = '') => social.epic(acc, method, route, new URLSearchParams(query), body);
  const clear = (...accounts) => { for (const acc of accounts) events[acc.accountId].length = 0; };
  return { store, social, account, online, events, messages, types, call, clear };
}
const friends = (w, a, b) => { w.call(a, 'POST', `/friends/api/v1/${a.accountId}/friends/${b.accountId}`); w.call(b, 'POST', `/friends/api/v1/${b.accountId}/friends/${a.accountId}`); };
const create = (w, acc, connection = `${acc.accountId}@prod.ol.epicgames.com/V2:Fortnite:MAC::A`) =>
  w.call(acc, 'POST', '/party/api/v1/Fortnite/parties', { config: { joinability: 'OPEN', max_size: 4 }, join_info: { connection: { id: connection, meta: { 'urn:epic:conn:platform_s': 'MAC' } },
    meta: { 'urn:epic:member:dn_s': acc.displayName } }, meta: { 'Default:PrivacySettings_j': '{}' } })[1];

test('friends: a request, its acceptance and a removal reach both players in the game’s formats', t => {
  const w = world(t), nova = w.account('Nova'), orion = w.account('Orion');
  w.online(nova); w.online(orion);
  assert.deepEqual(w.call(nova, 'GET', '/account/api/public/account/displayName/ORION')[1], { id: orion.accountId, displayName: 'Orion', externalAuths: {} });
  assert.throws(() => w.call(nova, 'GET', '/account/api/public/account/displayName/Ghost'), error => error instanceof EpicError && error.status === 404 &&
    error.body().errorCode === 'errors.com.epicgames.account.account_not_found');
  assert.deepEqual(w.call(nova, 'GET', '/account/api/public/account', {}, `accountId=${orion.accountId}&accountId=${'f'.repeat(32)}`)[1].map(entry => entry.displayName), ['Orion']);

  assert.deepEqual(w.call(nova, 'POST', `/friends/api/v1/${nova.accountId}/friends/${orion.accountId}`), [204]);
  assert.deepEqual(w.messages(orion)[0].payload, { accountId: nova.accountId, status: 'PENDING', direction: 'INBOUND', created: w.messages(orion)[0].payload.created, favorite: false });
  assert.equal(w.messages(orion)[0].type, 'com.epicgames.friends.core.apiobjects.Friend');
  assert.equal(w.messages(nova)[0].payload.direction, 'OUTBOUND');
  assert.deepEqual(w.call(orion, 'GET', `/friends/api/v1/${orion.accountId}/summary`)[1].incoming.map(entry => entry.accountId), [nova.accountId]);
  assert.throws(() => w.call(nova, 'POST', `/friends/api/v1/${nova.accountId}/friends/${orion.accountId}`), error => error.body().errorCode === 'errors.com.epicgames.friends.friend_request_already_sent');
  assert.throws(() => w.call(nova, 'GET', `/friends/api/v1/${orion.accountId}/summary`), error => error.status === 403, 'nobody reads another player’s friends');

  w.clear(nova, orion);
  w.call(orion, 'POST', `/friends/api/v1/${orion.accountId}/friends/${nova.accountId}`);
  assert.deepEqual(w.messages(nova).map(body => [body.payload.status, body.payload.direction]), [['ACCEPTED', 'OUTBOUND']]);
  assert.deepEqual(w.messages(orion).map(body => [body.payload.status, body.payload.direction]), [['ACCEPTED', 'INBOUND']]);
  assert.deepEqual(w.call(nova, 'GET', `/friends/api/v1/${nova.accountId}/friends`)[1].map(entry => entry.accountId), [orion.accountId]);
  assert.throws(() => w.call(orion, 'POST', `/friends/api/v1/${orion.accountId}/friends/${nova.accountId}`), error => error.body().errorCode === 'errors.com.epicgames.friends.duplicate_friendship');
  assert.equal(w.call(nova, 'GET', `/friends/api/public/friends/${nova.accountId}`)[1][0].status, 'ACCEPTED');

  w.clear(nova, orion);
  w.call(nova, 'DELETE', `/friends/api/v1/${nova.accountId}/friends/${orion.accountId}`);
  assert.deepEqual(w.messages(orion)[0], { payload: { accountId: nova.accountId, reason: 'DELETED' }, type: 'com.epicgames.friends.core.apiobjects.FriendRemoval', timestamp: w.messages(orion)[0].timestamp });
  assert.deepEqual(w.events[orion.accountId].find(event => event.type === 'presence'), { type: 'presence', from: nova.accountId, resource: '', available: false, status: '', show: '' });
  assert.throws(() => w.call(nova, 'DELETE', `/friends/api/v1/${nova.accountId}/friends/${orion.accountId}`), error => error.status === 404);
  assert.throws(() => w.call(nova, 'POST', `/friends/api/v1/${nova.accountId}/friends/${nova.accountId}`), error => error.status === 400);
});

test('presence: friends see each other come online, change status and leave', t => {
  const w = world(t), nova = w.account('Nova'), orion = w.account('Orion'), vega = w.account('Vega');
  friends(w, nova, orion);
  const closeNova = w.online(nova);
  w.social.setPresence(nova.accountId, { status: '{"Status":"Dans le lobby"}', resource: 'V2:Fortnite:MAC::N', show: 'away' });
  w.online(orion); w.online(vega);
  // A lobby that connects receives its online friends at once, never a stranger's.
  assert.deepEqual(w.events[orion.accountId].find(event => event.type === 'presence'),
    { type: 'presence', from: nova.accountId, resource: 'V2:Fortnite:MAC::N', available: true, status: '{"Status":"Dans le lobby"}', show: 'away' });
  assert.equal(w.events[vega.accountId].some(event => event.type === 'presence'), false);
  w.clear(orion);
  w.social.setPresence(nova.accountId, { status: '{"Status":"En partie"}', resource: 'V2:Fortnite:MAC::N' });
  assert.equal(w.events[orion.accountId].at(-1).status, '{"Status":"En partie"}');
  closeNova();
  assert.equal(w.events[orion.accountId].at(-1).available, false);
  w.social.expire(nova.accountId);
  assert.equal(w.events[orion.accountId].at(-1).available, false);
});

test('presence: a game that quits is offline for its friends at once, while its party place waits for the grace', t => {
  const w = world(t), nova = w.account('Nova'), orion = w.account('Orion');
  friends(w, nova, orion);
  const closeNova = w.online(nova), closeSecond = w.online(nova);
  w.online(orion);
  w.social.setPresence(nova.accountId, { status: '{}', resource: 'V2:Fortnite:MAC::N' });
  const party = create(w, nova);
  w.call(orion, 'POST', `/party/api/v1/Fortnite/parties/${party.id}/members/${orion.accountId}/join`, { connection: { id: 'o' } });
  w.clear(orion);
  closeSecond();
  assert.equal(w.events[orion.accountId].some(event => event.type === 'presence'), false, 'another stream of the same game is still open');
  // The game ends its stream without an unavailable presence: the server says it for the game.
  closeNova();
  assert.deepEqual(w.events[orion.accountId].filter(event => event.type === 'presence'),
    [{ type: 'presence', from: nova.accountId, resource: 'V2:Fortnite:MAC::N', available: false, status: '{}', show: '' }]);
  assert.equal(w.types(orion).includes(PARTY('MEMBER_EXPIRED')), false);
  // A game that comes back within the grace announces itself again and keeps its party.
  w.online(nova);
  w.social.setPresence(nova.accountId, { status: '{}', resource: 'V2:Fortnite:MAC::N2' });
  assert.equal(w.events[orion.accountId].at(-1).available, true);
  assert.deepEqual(w.call(orion, 'GET', `/party/api/v1/Fortnite/parties/${party.id}`)[1].members.map(member => member.account_id), [nova.accountId, orion.accountId]);
});

test('launcher friends: offline, in the launcher, in the game or in a match; launchers hear only visible changes', t => {
  const w = world(t), nova = w.account('Nova'), orion = w.account('Orion'), vega = w.account('Vega');
  friends(w, nova, orion);
  w.call(vega, 'POST', `/friends/api/v1/${vega.accountId}/friends/${nova.accountId}`);
  const signals = { [orion.accountId]: [], [vega.accountId]: [] }, signal = acc => event => signals[acc.accountId].push(event);
  w.social.connectLauncher(orion.accountId, signal(orion)); w.social.connectLauncher(vega.accountId, signal(vega));
  const state = () => w.social.launcherFriends(orion.accountId).friends.map(friend => [friend.displayName, friend.state, friend.activity]);
  assert.deepEqual(state(), [['Nova', 'offline', '']]);
  assert.deepEqual(w.social.launcherFriends(nova.accountId).incoming.map(entry => entry.displayName), ['Vega']);
  assert.deepEqual(w.social.launcherFriends(vega.accountId).outgoing.map(entry => [entry.accountId, entry.displayName]), [[nova.accountId, 'Nova']]);

  const closeLauncher = w.social.connectLauncher(nova.accountId, () => {});
  assert.deepEqual(state(), [['Nova', 'launcher', '']]);
  assert.deepEqual(signals[orion.accountId], [{ type: 'friends' }]);
  assert.deepEqual(signals[vega.accountId], [], 'a pending request is not a friendship');

  const closeGame = w.online(nova);
  assert.deepEqual(state(), [['Nova', 'launcher', '']], 'the game counts once it says its presence');
  w.social.setPresence(nova.accountId, { status: '{"Status":"Battle Royale  - 1 / 4","bIsPlaying":false}' });
  assert.deepEqual(state(), [['Nova', 'game', 'Battle Royale - 1 / 4']]);
  w.social.setPresence(nova.accountId, { status: '{"Status":"Battle Royale  - 1 / 4","bIsPlaying":false,"Properties":{"x":1}}' });
  assert.equal(signals[orion.accountId].length, 2, 'the rest of the presence reloads nothing');
  w.social.setPresence(nova.accountId, { status: '{"Status":"En partie - 42 restants","bIsPlaying":true}' });
  assert.deepEqual(state(), [['Nova', 'playing', 'En partie - 42 restants']]);
  w.social.setPresence(nova.accountId, { status: 'pas du JSON' });
  assert.deepEqual(state(), [['Nova', 'game', '']]);
  closeGame();
  assert.deepEqual(state(), [['Nova', 'launcher', '']], 'Fortnite closed, the launcher still open');
  closeLauncher();
  assert.deepEqual(state(), [['Nova', 'offline', '']]);
  assert.equal(signals[orion.accountId].length, 6);

  // Requests and removals reload both lists.
  signals[orion.accountId].length = 0; signals[vega.accountId].length = 0;
  assert.equal(w.social.addFriend(orion.accountId, vega.accountId), 'requested');
  assert.equal(w.social.addFriend(vega.accountId, orion.accountId), 'accepted');
  w.social.removeFriend(orion.accountId, nova.accountId);
  assert.deepEqual([signals[orion.accountId].length, signals[vega.accountId].length], [3, 2]);
  assert.deepEqual(state(), [['Vega', 'launcher', '']]);
});

test('parties: invite with a ping, join, member and party updates, promotion, kick and leave', t => {
  const w = world(t), nova = w.account('Nova'), orion = w.account('Orion'), vega = w.account('Vega');
  w.online(nova); w.online(orion); w.online(vega);
  const party = create(w, nova), base = `/party/api/v1/Fortnite/parties/${party.id}`;
  assert.deepEqual([party.members[0].role, party.config.max_size, party.config.joinability], ['CAPTAIN', 4, 'OPEN']);
  assert.throws(() => w.call(nova, 'POST', `${base}/invites/${orion.accountId}`, {}, 'sendPing=true'), error => error.status === 403, 'friends only');

  friends(w, nova, orion);
  w.clear(nova, orion);
  w.call(nova, 'POST', `${base}/invites/${orion.accountId}`, { 'urn:epic:invite:platformdata_s': '' }, 'sendPing=true');
  assert.deepEqual(w.types(orion), [PARTY('INITIAL_INVITE'), PARTY('PING')]);
  const [invite, ping] = w.messages(orion);
  assert.deepEqual([invite.party_id, invite.inviter_id, invite.inviter_dn, invite.invitee_id, invite.members_count], [party.id, nova.accountId, 'Nova', orion.accountId, 1]);
  assert.deepEqual([ping.pinger_id, ping.pinger_dn, ping.ns], [nova.accountId, 'Nova', 'Fortnite']);
  const user = w.call(orion, 'GET', `/party/api/v1/Fortnite/user/${orion.accountId}`)[1];
  assert.deepEqual([user.current.length, user.invites[0].sent_by, user.pings[0].sent_by], [0, nova.accountId, nova.accountId]);
  assert.deepEqual(w.call(orion, 'GET', `/party/api/v1/Fortnite/user/${orion.accountId}/pings/${nova.accountId}/parties`)[1].map(entry => entry.id), [party.id]);

  w.clear(nova, orion);
  const connection = `${orion.accountId}@prod.ol.epicgames.com/V2:Fortnite:MAC::O`;
  assert.deepEqual(w.call(orion, 'POST', `${base}/members/${orion.accountId}/join`, { connection: { id: connection, meta: {} }, meta: { 'urn:epic:member:dn_s': 'Orion' } })[1],
    { status: 'JOINED', party_id: party.id });
  for (const acc of [nova, orion]) {
    const joined = w.messages(acc).find(body => body.type === PARTY('MEMBER_JOINED'));
    assert.deepEqual([joined.account_id, joined.account_dn, joined.connection.id, joined.member_state_updated['urn:epic:member:dn_s']], [orion.accountId, 'Orion', connection, 'Orion']);
  }
  assert.deepEqual(w.call(orion, 'GET', `/party/api/v1/Fortnite/user/${orion.accountId}`)[1].current[0].members.map(member => member.account_id), [nova.accountId, orion.accountId]);

  w.clear(nova, orion);
  w.call(orion, 'PATCH', `${base}/members/${orion.accountId}/meta`, { update: { 'Default:LobbyState_j': '{"ready":true}' }, delete: [], revision: 0 });
  const state = w.messages(nova).find(body => body.type === PARTY('MEMBER_STATE_UPDATED'));
  assert.deepEqual([state.account_id, state.revision, state.member_state_updated['Default:LobbyState_j']], [orion.accountId, 1, '{"ready":true}']);
  assert.throws(() => w.call(orion, 'PATCH', base, { meta: { update: { x: '1' } }, revision: 0 }), error => error.status === 403, 'only the captain changes the party');
  w.call(nova, 'PATCH', base, { meta: { update: { 'Default:PlaylistData_j': '{"playlistName":"Playlist_DefaultDuo"}' }, delete: [] }, revision: 0 });
  const updated = w.messages(orion).find(body => body.type === PARTY('PARTY_UPDATED'));
  assert.deepEqual([updated.captain_id, updated.revision, updated.party_state_updated['Default:PlaylistData_j']], [nova.accountId, 1, '{"playlistName":"Playlist_DefaultDuo"}']);
  assert.throws(() => w.call(nova, 'PATCH', base, { meta: { update: {} }, revision: 0 }), error => error.body().errorCode === 'errors.com.epicgames.social.party.stale_revision');

  w.clear(nova, orion);
  w.call(nova, 'POST', `${base}/members/${orion.accountId}/promote`);
  assert.equal(w.messages(nova).find(body => body.type === PARTY('MEMBER_NEW_CAPTAIN')).account_id, orion.accountId);
  w.call(orion, 'DELETE', `${base}/members/${nova.accountId}`);
  assert.ok(w.types(nova).includes(PARTY('MEMBER_KICKED')), 'the kicked member learns it');
  assert.equal(w.call(nova, 'GET', `/party/api/v1/Fortnite/user/${nova.accountId}`)[1].current.length, 0);
  // A stranger never joins without an invite; the last member leaving ends the party.
  assert.throws(() => w.call(vega, 'POST', `${base}/members/${vega.accountId}/join`, { connection: { id: 'v' } }), error => error.status === 403);
  w.call(orion, 'DELETE', `${base}/members/${orion.accountId}`);
  assert.throws(() => w.call(orion, 'GET', base), error => error.status === 404);
});

test('parties: a friend joins an open party from the friends list; a new party leaves the old one; an absent player expires', t => {
  const w = world(t), nova = w.account('Nova'), orion = w.account('Orion');
  friends(w, nova, orion);
  w.online(nova); const closeOrion = w.online(orion);
  const party = create(w, nova), base = `/party/api/v1/Fortnite/parties/${party.id}`;
  w.call(orion, 'POST', `${base}/members/${orion.accountId}/join`, { connection: { id: 'o' } });
  const own = create(w, orion);
  assert.notEqual(own.id, party.id);
  assert.ok(w.types(nova).includes(PARTY('MEMBER_LEFT')));
  assert.deepEqual(w.call(nova, 'GET', base)[1].members.map(member => member.account_id), [nova.accountId]);
  w.call(orion, 'DELETE', `/party/api/v1/Fortnite/parties/${own.id}/members/${orion.accountId}`);
  w.call(orion, 'POST', `${base}/members/${orion.accountId}/join`, { connection: { id: 'o' } });
  w.clear(nova);
  closeOrion();
  w.social.expire(orion.accountId);
  assert.ok(w.types(nova).includes(PARTY('MEMBER_EXPIRED')));
});

test('HTTP: the lobby’s game token reaches the social routes, the event stream delivers notifications', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-social-http-'));
  const store = new AccountStore(path.join(dir, 'saturnfn.db'));
  const server = createServer({ store, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const root = `http://127.0.0.1:${server.address().port}`;
  const call = async (route, { method = 'GET', token, body } = {}) => {
    const response = await fetch(root + route, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : null };
  };
  const signUp = async name => (await call('/v1/auth/register', { method: 'POST', body: { username: name, password: 'secret123', invite: store.createInvite() } })).json;
  const nova = await signUp('Nova'), orion = await signUp('Orion');
  const novaGame = (await call('/v1/auth/game-token', { method: 'POST', token: nova.token })).json.token;
  const orionGame = (await call('/v1/auth/game-token', { method: 'POST', token: orion.token })).json.token;
  assert.match(novaGame, /^[a-f0-9]{64}$/);
  assert.equal((await call(`/epic/friends/api/v1/${nova.accountId}/summary`, { token: nova.token })).status, 401, 'the launcher session is not the game token');
  assert.equal((await call('/v1/me', { token: novaGame })).status, 401, 'the game token reaches nothing else');
  assert.equal((await call('/v1/auth/game-token', { method: 'POST', token: novaGame })).status, 401);

  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = await fetch(`${root}/v1/events`, { headers: { Authorization: `Bearer ${orionGame}` }, signal: controller.signal });
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.getReader(), decoder = new TextDecoder();
  let buffered = '';
  const nextEvent = async () => {
    for (;;) {
      const end = buffered.indexOf('\n\n');
      if (end >= 0) {
        const chunk = buffered.slice(0, end); buffered = buffered.slice(end + 2);
        const data = chunk.split('\n').find(line => line.startsWith('data: '));
        if (data) return JSON.parse(data.slice(6));
        continue;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('stream ended');
      buffered += decoder.decode(value, { stream: true });
    }
  };
  assert.equal((await nextEvent()).type, 'hello');
  assert.equal((await call(`/epic/friends/api/v1/${nova.accountId}/friends/${orion.accountId}`, { method: 'POST', token: novaGame })).status, 204);
  const notice = await nextEvent();
  assert.equal(notice.type, 'message');
  assert.deepEqual([JSON.parse(notice.body).type, JSON.parse(notice.body).payload.accountId], ['com.epicgames.friends.core.apiobjects.Friend', nova.accountId]);
  const missing = await call('/epic/party/api/v1/Fortnite/parties/' + 'a'.repeat(32), { token: novaGame });
  assert.deepEqual([missing.status, missing.json.errorCode], [404, 'errors.com.epicgames.social.party.party_not_found']);
  assert.equal((await call('/v1/presence', { method: 'POST', token: novaGame, body: { status: '{}' } })).status, 204);
  const refreshed = await call('/v1/auth/game-token/refresh', { method: 'POST', token: novaGame });
  assert.equal(refreshed.status, 200);
  assert.equal((await call(`/epic/friends/api/v1/${nova.accountId}/summary`, { token: novaGame })).status, 401, 'a refreshed token replaces the old one');
  assert.equal((await call(`/epic/friends/api/v1/${nova.accountId}/summary`, { token: refreshed.json.token })).status, 200);
});
