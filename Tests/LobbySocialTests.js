'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { createServer: createLobby } = require('../Tools/Lobby/server');
const { AccountStore } = require('../Server/Multiplayer/store');
const { createSocial } = require('../Server/Multiplayer/social');
const { createServer: createService } = require('../Server/Multiplayer/server');

const templates = ['AthenaCharacter:CID_028_Athena_Commando_F', 'AthenaPickaxe:DefaultPickaxe', 'AthenaGlider:DefaultGlider'];
const DOMAIN = 'prod.ol.epicgames.com';
const decode = text => text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function request(port, route, { method = 'GET', body, token } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: {
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}), ...(token ? { Authorization: `bearer ${token}` } : {}) } }, res => {
      let data = ''; res.on('data', chunk => { data += chunk; });
      res.on('end', () => { let json; try { json = JSON.parse(data); } catch {} resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject); req.end(payload);
  });
}
const until = async (check, what, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`timed out waiting for ${what}`);
};

/** The VPS service, and one Mac per player: its lobby (with the game token the launcher left) and its game's XMPP connection. */
async function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-lobby-social-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const store = new AccountStore(path.join(base, 'vps', 'saturnfn.db'));
  const social = createSocial({ store });
  const service = createService({ store, social, log: () => {} });
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    service.closeAllConnections?.(); await new Promise(resolve => service.close(resolve));
    // A closed event stream sets its player offline for friends, which reads the store: wait for those before closing it.
    while (social.connectedAccountIds().length) await new Promise(resolve => setTimeout(resolve, 5));
    store.close();
  });
  const vps = `http://127.0.0.1:${service.address().port}`;

  async function mac(name, { withToken = true } = {}) {
    const account = store.register({ username: name, invite: store.createInvite(), passwordHash: 'h' });
    const saved = path.join(base, name), folder = path.join(saved, 'accounts', account.accountId);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(saved, 'cosmetics.json'), JSON.stringify(templates));
    fs.writeFileSync(path.join(saved, 'keys.json'), JSON.stringify({ main: '00'.repeat(32), dynamic: {} }));
    fs.writeFileSync(path.join(saved, 'account.json'), JSON.stringify({ displayName: name, accountId: account.accountId, server: vps }));
    if (withToken) {
      const game = store.createSession(account.accountId, 'test', { scope: 'game' });
      fs.writeFileSync(path.join(folder, 'game-session.json'), JSON.stringify({ server: vps, token: game.token, expiresAt: game.expiresAt }));
    }
    const lobby = createLobby(saved);
    await new Promise(resolve => lobby.listen(0, '127.0.0.1', resolve));
    const xmppServer = lobby.createTcpXmpp();
    await new Promise(resolve => xmppServer.listen(0, '127.0.0.1', resolve));
    t.after(async () => { xmppServer.closeClients(); xmppServer.close(); await new Promise(resolve => lobby.close(resolve)); });
    const port = lobby.address().port;
    const login = await request(port, '/account/api/oauth/token', { method: 'POST', body: { grant_type: 'password' } });
    const socket = net.connect(xmppServer.address().port, '127.0.0.1');
    t.after(() => socket.destroy());
    let received = '';
    socket.on('data', chunk => { received += chunk.toString(); });
    const sees = fragment => until(() => received.includes(fragment), `${name} XMPP: ${fragment}`);
    const stream = `<stream:stream xmlns="jabber:client" xmlns:stream="http://etherx.jabber.org/streams" to="${DOMAIN}" version="1.0">`;
    socket.write(stream); await sees('<mechanism>PLAIN</mechanism>');
    socket.write(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">${Buffer.from(`\0${account.accountId}\0${login.json.access_token}`).toString('base64')}</auth>`);
    await sees('<success'); socket.write(stream); await sees('<bind xmlns=');
    socket.write('<iq type="set" id="bind"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>V2:Fortnite:MAC::Test</resource></bind></iq>');
    await sees(`<jid>${account.accountId}@${DOMAIN}/V2:Fortnite:MAC::Test</jid>`);
    if (withToken) await until(() => social.online(account.accountId), `${name} event stream`);
    const notices = () => [...received.matchAll(/<message xmlns="jabber:client" from="xmpp-admin@prod\.ol\.epicgames\.com"[^>]*><body>([\s\S]*?)<\/body><\/message>/g)].map(match => JSON.parse(decode(match[1])));
    return { ...account, port, token: login.json.access_token, socket, sees, notices, received: () => received,
      call: (route, options = {}) => request(port, route, { token: login.json.access_token, ...options }) };
  }
  return { mac, social, store };
}

test('two Macs: add a friend by name, see each other online, invite and join a party, all through the VPS', async t => {
  const { mac } = await setup(t);
  const nova = await mac('Nova'), orion = await mac('Orion');

  // Add a friend by name, from Nova's game.
  const found = await nova.call('/account/api/public/account/displayName/orion');
  assert.deepEqual([found.status, found.json.id, found.json.displayName], [200, orion.accountId, 'Orion']);
  assert.equal((await nova.call(`/friends/api/v1/${nova.accountId}/friends/${orion.accountId}`, { method: 'POST' })).status, 204);
  const friendRequest = await until(() => orion.notices().find(body => body.type === 'com.epicgames.friends.core.apiobjects.Friend'), 'friend request');
  assert.deepEqual([friendRequest.payload.accountId, friendRequest.payload.status, friendRequest.payload.direction], [nova.accountId, 'PENDING', 'INBOUND']);
  assert.equal((await orion.call(`/friends/api/v1/${orion.accountId}/summary`)).json.incoming[0].accountId, nova.accountId);
  assert.equal((await orion.call(`/friends/api/v1/${orion.accountId}/friends/${nova.accountId}`, { method: 'POST' })).status, 204);
  await until(() => nova.notices().some(body => body.payload?.status === 'ACCEPTED'), 'acceptance');
  const names = await orion.call(`/account/api/public/account?accountId=${nova.accountId}`);
  assert.deepEqual(names.json.map(entry => entry.displayName), ['Nova']);

  // Presence: Nova's game tells its status, Orion's game sees it from Nova's JID.
  nova.socket.write('<presence><status>{"Status":"Dans le lobby","bIsPlaying":false}</status></presence>');
  await orion.sees(`<presence xmlns="jabber:client" from="${nova.accountId}@prod.ol.epicgames.com/V2:Fortnite:MAC::Test"`);
  assert.match(orion.received(), /<status>\{&quot;Status&quot;:&quot;Dans le lobby&quot;,&quot;bIsPlaying&quot;:false\}<\/status>/);
  orion.socket.write('<iq type="get" id="roster"><query xmlns="jabber:iq:roster"/></iq>');
  await orion.sees(`<item jid="${nova.accountId}@prod.ol.epicgames.com" subscription="both"/>`);

  // Party: Nova invites Orion, Orion joins Nova's lobby.
  const created = await nova.call('/party/api/v1/Fortnite/parties', { method: 'POST', body: { config: { joinability: 'OPEN', max_size: 16 },
    join_info: { connection: { id: `${nova.accountId}@${DOMAIN}/V2:Fortnite:MAC::Test`, meta: {} }, meta: { 'urn:epic:member:dn_s': 'Nova' } }, meta: {} } });
  assert.equal(created.status, 200);
  const party = created.json;
  assert.equal((await nova.call(`/party/api/v1/Fortnite/parties/${party.id}/invites/${orion.accountId}?sendPing=true`, { method: 'POST', body: {} })).status, 204);
  await until(() => orion.notices().some(body => body.type === 'com.epicgames.social.party.notification.v0.PING'), 'party ping');
  assert.equal((await orion.call(`/party/api/v1/Fortnite/user/${orion.accountId}/pings/${nova.accountId}/parties`)).json[0].id, party.id);
  const joined = await orion.call(`/party/api/v1/Fortnite/parties/${party.id}/members/${orion.accountId}/join`, { method: 'POST',
    body: { connection: { id: `${orion.accountId}@${DOMAIN}/V2:Fortnite:MAC::Test`, meta: {} }, meta: { 'urn:epic:member:dn_s': 'Orion' } } });
  assert.deepEqual(joined.json, { status: 'JOINED', party_id: party.id });
  for (const player of [nova, orion])
    await until(() => player.notices().some(body => body.type === 'com.epicgames.social.party.notification.v0.MEMBER_JOINED' && body.account_id === orion.accountId), `${player.displayName} MEMBER_JOINED`);
  assert.equal((await orion.call(`/party/api/v1/Fortnite/parties/${party.id}/members/${orion.accountId}/meta`, { method: 'PATCH', body: { update: { 'Default:LobbyState_j': '{}' }, delete: [], revision: 0 } })).status, 204);
  await until(() => nova.notices().some(body => body.type === 'com.epicgames.social.party.notification.v0.MEMBER_STATE_UPDATED'), 'member update');

  // The game's own peer messages between party members.
  nova.socket.write(`<message to="${orion.accountId}@${DOMAIN}/V2:Fortnite:MAC::Test" type="chat"><body>{"type":"com.epicgames.party.memberdata"}</body></message>`);
  await orion.sees(`<message xmlns="jabber:client" type="chat" from="${nova.accountId}@prod.ol.epicgames.com/V2:Fortnite:MAC::Test"`);
});

test('without a game token the lobby answers the social routes alone, as for the local account', async t => {
  const { mac } = await setup(t);
  const nova = await mac('Nova', { withToken: false });
  const summary = await nova.call(`/friends/api/v1/${nova.accountId}/summary`);
  assert.deepEqual([summary.status, summary.json.friends], [200, []]);
  const party = await nova.call('/party/api/v1/Fortnite/parties', { method: 'POST', body: { config: {}, join_info: { connection: {} }, meta: {} } });
  assert.equal(party.status, 200);
});
