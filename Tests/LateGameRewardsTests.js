'use strict';
// Repro harness: LateGame Arena kills/wins → Hype (lategame_standings) and V-Bucks (profile wallet + match_rewards ledger).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { MatchCoordinator } = require('../Server/Multiplayer/matchmaking');
const { AccountStore } = require('../Server/Multiplayer/store');
const { scoreResult } = require('../Server/Multiplayer/lategame-scoring');

class GameSocket extends EventEmitter {
  constructor() { super(); this.destroyed = false; this.writableEnded = false; }
  setNoDelay() {} write() { return true; }
  end() { if (!this.writableEnded) { this.writableEnded = true; setImmediate(() => this.emit('close')); } }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close'); } }
}
const SKIN = 'AthenaCharacter:CID_Test';
const SOLO = '14190742:0:EU:Playlist_Showdown_Solo', DUO = '14190742:0:EU:Playlist_Showdown_Duos';

/** Profiles that persist like game-profiles.js: the document lives in game_profiles, a cache in front, commit = save. */
function profilesOver(store) {
  const cache = new Map();
  const load = accountId => {
    const data = store.gameProfile(accountId) ?? { athena: { stats: { attributes: { favorite_character: SKIN } }, items: { [SKIN]: { templateId: SKIN, attributes: {} } } },
      common_core: { items: { wallet: { templateId: 'Currency:MtxPurchased', quantity: 0 } } }, lateGameVbucks: {} };
    const profile = {
      data,
      save() { store.saveGameProfile(accountId, this.data); },
      commit(change) { const copy = structuredClone(this.data); try { const r = change(); this.save(); return r; } catch (e) { this.data = copy; throw e; } },
      recordMatchTime: () => 0, recordMatchPlayed: () => 0, recordLateGameResult: () => 0,
      // Same arithmetic as Tools/Lobby/profiles.js recordLateGameVbucks.
      recordLateGameVbucks(matchId, { kills, victory }) {
        const previous = this.data.lateGameVbucks?.[matchId] || { kills: 0, victory: false };
        const rewarded = { kills: Math.max(previous.kills, kills), victory: previous.victory || victory };
        const gained = (rewarded.kills - previous.kills) * 50 + (rewarded.victory && !previous.victory ? 100 : 0);
        if (!gained) return 0;
        return this.commit(() => { (this.data.lateGameVbucks ||= {})[matchId] = rewarded; this.data.common_core.items.wallet.quantity += gained; return gained; });
      },
    };
    return profile;
  };
  return {
    get: account => { if (!cache.has(account.accountId)) cache.set(account.accountId, load(account.accountId)); return cache.get(account.accountId); },
    forget: accountId => cache.delete(accountId),
    wallet: accountId => (store.gameProfile(accountId)?.common_core.items.wallet.quantity ?? 0),
  };
}

function world(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-rewards-')), store = new AccountStore(path.join(dir, 'test.db'));
  const parties = new Map(), logs = [];
  const relay = { create: (matchId, hostId, ids) => new Map([hostId, ...ids.filter(e => e !== hostId)].map((e, i) => [e, { token: `t${i}`, peerId: i, role: e === hostId ? 'host' : 'guest' }])),
    ready: () => true, remove() {}, removePeer() {}, close() {}, upgrade: () => false };
  const profiles = profilesOver(store);
  const coordinator = new MatchCoordinator({ profiles, store, relay, log: line => logs.push(line), queueWaitMs: 40,
    partyKey: accountId => parties.get(accountId) ?? null, onLateGameDisputed() {}, onLateGameModeration() {}, ...options });
  t.after(() => { coordinator.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let next = 0;
  const player = (party = null) => {
    const { accountId } = store.register({ username: `Player${++next}`, invite: store.createInvite(), passwordHash: 'test' });
    if (party) parties.set(accountId, party);
    const account = { accountId, displayName: `Player${next}` }, events = [];
    coordinator.connectAgent(account, event => events.push(event), { nativeConfig: true, multiplayer: true, reassignment: true, lateGame: true, lateGameDuo: true });
    coordinator.registerNetwork(account, { latencyMs: 40, jitterMs: 2, cores: 8, memoryMb: 16384 }, `203.0.113.${next}`);
    return { account, events };
  };
  const queue = (entry, bucket = SOLO) => {
    const response = coordinator.ticket(entry.account, new URL(`http://saturnfn.test/ticket?bucketId=${bucket}&player.platform=Mac`), 'https://saturnfn.test');
    entry.job = coordinator.active.get(entry.account.accountId);
    assert.equal(coordinator.upgrade({ url: new URL(response.serviceUrl).pathname + new URL(response.serviceUrl).search,
      headers: { 'sec-websocket-key': Buffer.alloc(16, 1).toString('base64'), 'sec-websocket-version': '13' } }, entry.socket = new GameSocket(), Buffer.alloc(0)), true);
    return entry;
  };
  const step = (entry, state, extra = {}) => coordinator.hostEvent(entry.account, { job: entry.job.id, state, ...extra });
  const startOf = entry => entry.events.findLast(event => event.type === 'match.start');
  const begin = entries => {
    t.mock.timers.tick(40);
    const host = entries.find(e => e.job.isHost), guests = entries.filter(e => !e.job.isHost);
    step(host, 'ready');
    for (const [i, guest] of guests.entries()) step(guest, 'ready', { address: '127.0.0.1', port: 22100 + i });
    step(host, 'travelling'); step(host, 'listening');
    for (const e of entries) coordinator.joined(e.account, host.job.sessionId);
    step(host, 'running');
    return { host, guests };
  };
  return { coordinator, store, profiles, player, queue, step, startOf, begin, logs, advance: ms => t.mock.timers.tick(ms) };
}
const report = (hashValue, rows, final = true) => ({ state: 'lategame', planHash: hashValue, final, inventory: 'ok',
  players: rows.map(([entry, kills, place]) => ({ account: entry.account.accountId, kills, place })) });
const age = (store, matchId) => store.db.prepare('UPDATE lategame_matches SET started_at = started_at - 600000 WHERE match_id = ?').run(matchId);

module.exports = { world, report, age, SOLO, DUO, scoreResult };

if (require.main === module) {
  test('solo: the winner with 2 kills gets Hype and 2×50 + 100 V-Bucks, for several matches in a row', t => {
    const w = world(t);
    const a = w.player(), b = w.player(), c = w.player();
    for (let round = 0; round < 3; round++) {
      const entries = [w.queue(a), w.queue(b), w.queue(c)];
      const { host } = w.begin(entries);
      const hash = w.startOf(host).nativeConfig.planHash, { matchId } = host.job;
      w.advance(1);
      const winner = entries[round % 3], others = entries.filter(e => e !== winner);
      const rows = [[winner, 2, 1], [others[0], 0, 2], [others[1], 0, 3]];
      age(w.store, matchId);
      for (const e of entries) assert.equal(w.step(e, 'lategame', report(hash, rows)), true);
      const before = w.profiles.wallet(winner.account.accountId), hypeBefore = w.store.lateGameStanding(winner.account.accountId, 'solo');
      w.step(host, 'ended');
      w.advance(5000);
      const match = w.store.lateGameMatch(matchId);
      assert.equal(match.status, 'settled', `round ${round}: ${match.status} ${match.reason} ${w.logs.join('\n')}`);
      assert.equal(w.profiles.wallet(winner.account.accountId) - before, 200, `round ${round} V-Bucks`);
      assert.equal(w.store.lateGameStanding(winner.account.accountId, 'solo').wins - hypeBefore.wins, 1, `round ${round} wins`);
    }
  });
}

if (require.main === module) {
  for (const [format, bucket, size] of [['solo', SOLO, 3], ['duo', DUO, 4]]) test(`${format}: a player eliminated after scoring who returns to the lobby before the end keeps its V-Bucks and its Hype`, t => {
    const w = world(t);
    const entries = Array.from({ length: size }, () => w.queue(w.player(), bucket));
    const { host, guests } = w.begin(entries);
    const config = w.startOf(host).nativeConfig, hash = config.planHash, { matchId } = host.job;
    const teamOf = e => config.lategame.players.find(p => p.accountId === e.account.accountId).team;
    // The leaver: a guest outside the host's team who scored 2 eliminations, then died (place 2) and left for the lobby.
    const leaver = guests.find(g => teamOf(g) !== teamOf(host));
    const rest = entries.filter(e => e !== leaver && teamOf(e) !== teamOf(host));
    // Solo: the leaver eliminated the third player, then the host eliminated it. Duo: the leaver's team lost, its 2 kills stand.
    const rows = format === 'solo'
      ? entries.map(e => e === host ? [e, 1, 1] : e === leaver ? [e, 1, 2] : [e, 0, 3])
      : entries.map(e => [e, e === leaver ? 2 : 0, teamOf(e) === teamOf(host) ? 1 : 2]);
    const kills = rows.find(([e]) => e === leaver)[1];
    age(w.store, matchId);
    w.step(leaver, 'lategame', report(hash, rows, false));
    for (const e of entries.filter(e => e !== leaver)) w.step(e, 'lategame', report(hash, rows, false));
    w.coordinator.cancel(leaver.job);              // back to the lobby before the end
    w.advance(61000);
    for (const e of entries.filter(e => e !== leaver)) w.step(e, 'lategame', report(hash, rows));
    w.step(host, 'ended');
    w.advance(5000);
    const match = w.store.lateGameMatch(matchId);
    assert.equal(match.status, 'settled', `${match.status} ${match.reason}`);
    const paid = match.results.find(r => r.accountId === leaver.account.accountId);
    assert.equal(paid.kills, kills, 'the eliminations are confirmed');
    const hype = w.store.lateGameStanding(leaver.account.accountId, format);
    assert.equal(hype.matches, 1, 'Hype standing recorded');
    assert.equal(w.store.matchRewardState(leaver.account.accountId, matchId).paid.kills, kills, 'match_rewards ledger records the paid kills');
    assert.equal(w.profiles.wallet(leaver.account.accountId), kills * 50, 'wallet credited 50 per kill');
    void rest;
  });
}

if (require.main === module) {
  test('duo: the winning team’s player who died and left before the end still gets the victory V-Bucks; nothing pays twice', t => {
    const w = world(t);
    const entries = Array.from({ length: 4 }, () => w.queue(w.player(), DUO));
    const { host } = w.begin(entries);
    const config = w.startOf(host).nativeConfig, hash = config.planHash, { matchId } = host.job;
    const teamOf = e => config.lategame.players.find(p => p.accountId === e.account.accountId).team;
    const mate = entries.find(e => e !== host && teamOf(e) === teamOf(host));
    // The host's teammate scored 1, died, and left; the host finished the other team (1 kill): the host's team wins.
    const rows = entries.map(e => [e, e === mate || e === host ? 1 : 0, teamOf(e) === teamOf(host) ? 1 : 2]);
    age(w.store, matchId);
    for (const e of entries) w.step(e, 'lategame', report(hash, rows, false));
    w.coordinator.cancel(mate.job);
    w.advance(61000);
    for (const e of entries.filter(e => e !== mate)) w.step(e, 'lategame', report(hash, rows));
    w.step(host, 'ended');
    w.advance(5000);
    const match = w.store.lateGameMatch(matchId);
    assert.equal(match.status, 'settled', `${match.status} ${match.reason}`);
    const result = match.results.find(r => r.accountId === mate.account.accountId);
    assert.deepEqual(result.vbucks, { kills: 1, victory: true });
    assert.equal(w.profiles.wallet(mate.account.accountId), 50 + 100, 'teammate: 1 kill + victory');
    assert.equal(w.profiles.wallet(host.account.accountId), 50 + 100, 'host: 1 kill + victory');
    assert.equal(w.store.lateGameStanding(mate.account.accountId, 'duo').wins, 1);
    // Duplicate: the same settled results delivered again pay nothing more, Hype included.
    const hype = w.store.lateGameStanding(mate.account.accountId, 'duo').hype;
    w.coordinator.awardLateGameXp({ members: new Set(), host: { account: host.account },
      arenaRoster: entries.map(e => e.account.accountId) }, matchId, match.results);
    w.coordinator.payLateGameVbucks(w.profiles.get(mate.account), mate.account.accountId, matchId, { kills: 1, victory: true });
    assert.equal(w.profiles.wallet(mate.account.accountId), 150, 'no double payment');
    assert.equal(w.profiles.wallet(host.account.accountId), 150, 'no double payment');
    assert.equal(w.store.closeLateGameMatch(matchId, { status: 'settled', results: match.results }), false, 'a settled match is never settled again');
    assert.equal(w.store.lateGameStanding(mate.account.accountId, 'duo').hype, hype);
    assert.equal(w.store.matchRewardState(mate.account.accountId, matchId).paid.kills, 1);
  });
  test('a departed player whose account is disabled is still not paid', t => {
    const w = world(t);
    const entries = Array.from({ length: 3 }, () => w.queue(w.player()));
    const { host, guests } = w.begin(entries);
    const hash = w.startOf(host).nativeConfig.planHash, { matchId } = host.job;
    const [leaver, other] = guests;
    const rows = [[host, 1, 1], [leaver, 1, 2], [other, 0, 3]];
    age(w.store, matchId);
    for (const e of entries) w.step(e, 'lategame', report(hash, rows, false));
    w.coordinator.cancel(leaver.job);
    w.store.db.prepare("UPDATE accounts SET status = 'disabled' WHERE account_id = ?").run(leaver.account.accountId);
    w.advance(61000);
    for (const e of [host, other]) w.step(e, 'lategame', report(hash, rows));
    w.step(host, 'ended');
    w.advance(5000);
    assert.equal(w.store.lateGameMatch(matchId).status, 'settled');
    assert.equal(w.profiles.wallet(leaver.account.accountId), 0);
  });
}
