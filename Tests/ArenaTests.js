'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rules, validateResult } = require('../Server/Multiplayer/arena');
const { AccountStore } = require('../Server/Multiplayer/store');
const { createServer, readConfig } = require('../Server/Multiplayer/server');
const season = require('../Tools/Lobby/season');

function fixture(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-arena-'));
  const file = path.join(dir, 'test.db'), store = new AccountStore(file, options);
  const register = username => store.register({ username, invite: store.createInvite(), passwordHash: 'test' });
  const a = register('PlayerOne'), b = register('PlayerTwo'), outsider = register('PlayerThree');
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const matchId = 'ab'.repeat(16), ids = [a.accountId, b.accountId];
  const report = { matchId, results: [{ accountId: a.accountId, placement: 1, eliminations: 1 },
    { accountId: b.accountId, placement: 2, eliminations: 0 }] };
  return { store, file, a, b, outsider, matchId, ids, report };
}

test('arena divisions have consistent boundaries, cumulative season-13 tokens and bounded scores', () => {
  rules.THRESHOLDS.forEach((threshold, index) => {
    assert.equal(rules.standing(threshold).division, index + 1);
    assert.equal(rules.standing(threshold).tokens.length, index + 1);
    if (index) assert.equal(rules.standing(threshold - 1).division, index);
  });
  for (const invalid of [-1, 0.5, NaN, Infinity, '500', rules.MAX_HYPE + 1]) assert.throws(() => rules.standing(invalid));
  assert.deepEqual(rules.score({ participants: 2, placement: 1, eliminations: 1 }), { earned: 80, placementPoints: 60, eliminationPoints: 20 });
  assert.equal(rules.score({ participants: 2, placement: 2, eliminations: 0 }).earned, 0);
  assert.equal(rules.score({ participants: 26, placement: 25, eliminations: 0 }).earned, 60);
  assert.equal(rules.score({ participants: 25, placement: 25, eliminations: 0 }).earned, 0);
  assert.equal(rules.score({ participants: 100, placement: 1, eliminations: 2 }).earned, 220);
});

test('lobby keeps standings without advertising classic Arena through competitive events', () => {
  const accountId = '01'.repeat(16), data = season.events(accountId, new Date('2026-10-20'), 4500);
  assert.deepEqual(data.player.persistentScores, { Hype_S13: 4500, Hype: 4500, Hype_LateGame_Solo_S13: 0, Hype_LateGame_Duo_S13: 0 });
  const arenaTokens = data.player.tokens.filter(token => !token.startsWith('LATEGAME_'));
  assert.equal(arenaTokens.length, 7);
  assert.ok(arenaTokens.every(token => token.startsWith('ARENA_S13_')));
  assert.ok(!data.events.some(event => event.eventId === rules.EVENT_ID));
  assert.ok(!data.templates.some(template => template.playlistId === rules.PLAYLIST));
  assert.ok(!Object.hasOwn(data.scoringRuleSets, 'Arena_S13_Solo'));
  for (const lang of ['fr', 'en']) {
    const pages = season.contentPages(lang);
    const displays = pages.tournamentinformation.tournament_info.tournaments;
    assert.ok(!displays.some(row => row.tournament_display_id === rules.DISPLAY_ID || row.playlist_name === rules.PLAYLIST));
    for (const playlist of ['Playlist_Showdown_Solo', 'Playlist_Showdown_Duos']) {
      assert.ok(displays.some(row => row.playlist_name === playlist));
      assert.ok(data.templates.some(row => row.playlistId === playlist));
    }
  }
  assert.deepEqual(season.eventHistory(rules.EVENT_ID, accountId), []);
  assert.deepEqual(season.eventLeaderboard(rules.EVENT_ID, 'window', accountId).entries, []);
});

test('arena results reject invented points, duplicate players/placements and impossible eliminations', () => {
  const base = { matchId: 'aa'.repeat(16), results: [{ accountId: '01'.repeat(16), placement: 1, eliminations: 1 },
    { accountId: '02'.repeat(16), placement: 2, eliminations: 0 }] };
  const invalid = mutate => { const report = structuredClone(base); mutate(report); assert.throws(() => validateResult(report)); };
  invalid(report => { report.hype = 9999; });
  invalid(report => { report.results[0].points = 9999; });
  invalid(report => { report.results[0].eliminations = 100; });
  invalid(report => { report.results[1].placement = 1; });
  invalid(report => { report.results[1].accountId = report.results[0].accountId; });
  invalid(report => { report.results.pop(); });
  invalid(report => { report.results[1].placement = 3; });
  const three = { matchId: base.matchId, results: [...base.results.map(player => ({ ...player, eliminations: 1 })),
    { accountId: '03'.repeat(16), placement: 3, eliminations: 0 }] };
  three.results[0].eliminations = 2;
  assert.throws(() => validateResult(three), /éliminations/);
});

test('arena requires two distinct known accounts, settles atomically once and survives reopening SQLite', t => {
  const { store, file, a, b, outsider, ids, matchId, report } = fixture(t);
  assert.throws(() => store.startArenaMatch(matchId, [a.accountId]));
  assert.throws(() => store.startArenaMatch(matchId, [a.accountId, a.accountId]));
  assert.throws(() => store.applyArenaResult(report), /non enregistrée/);
  assert.equal(store.startArenaMatch(matchId, ids), true);
  assert.equal(store.startArenaMatch(matchId, [...ids].reverse()), false);
  assert.throws(() => store.startArenaMatch(matchId, [a.accountId, outsider.accountId]), /modifiés/);
  const other = structuredClone(report); other.results[1].accountId = outsider.accountId;
  assert.throws(() => store.applyArenaResult(other), /participants/);
  assert.equal(store.arenaStanding(a.accountId).hype, 0);
  assert.deepEqual(store.applyArenaResult(report), { applied: true, matchId });
  assert.equal(store.arenaStanding(a.accountId).hype, 80);
  assert.equal(store.arenaStanding(b.accountId).hype, 0);
  const second = new AccountStore(file);
  try {
    assert.equal(second.applyArenaResult({ ...report, results: [...report.results].reverse() }).applied, false);
    assert.equal(second.arenaStanding(a.accountId).matches, 1);
    assert.equal(second.arenaStanding(a.accountId).wins, 1);
    assert.equal(second.arenaHistory(a.accountId)[0].placement, 1);
    assert.equal(second.arenaLeaderboard()[0].accountId, a.accountId);
  } finally { second.close(); }
  const changed = structuredClone(report); changed.results[0].eliminations = 0;
  assert.throws(() => store.applyArenaResult(changed), /existe déjà/);
  assert.equal(store.arenaStanding(a.accountId).hype, 80);
});

test('arena applies start-time fares, clamps at zero and rolls back every player if persistence fails', t => {
  let time = Date.now();
  const { store, a, b, ids, matchId, report } = fixture(t, { clock: () => time });
  store.db.prepare('INSERT INTO arena_standings (account_id, hype, updated_at) VALUES (?, 6000, ?)').run(a.accountId, new Date(time).toISOString());
  store.startArenaMatch(matchId, ids);
  store.db.exec(`CREATE TRIGGER reject_arena_settlement BEFORE UPDATE OF result_hash ON arena_matches BEGIN SELECT RAISE(ABORT, 'test failure'); END`);
  assert.throws(() => store.applyArenaResult(report), /test failure/);
  assert.equal(store.arenaStanding(a.accountId).hype, 6000);
  assert.equal(store.arenaStanding(b.accountId).matches, 0);
  store.db.exec('DROP TRIGGER reject_arena_settlement');
  store.applyArenaResult(report);
  assert.equal(store.arenaStanding(a.accountId).hype, 6020);
  const next = { ...report, matchId: 'cd'.repeat(16) };
  store.startArenaMatch(next.matchId, ids);
  time += 86400001;
  assert.throws(() => store.applyArenaResult(next), /expiré/);
});

test('version-8 migration preserves existing accounts and starts all competitive data at zero', t => {
  const { store, file, a } = fixture(t);
  store.db.exec('DROP TABLE moderation_outbox; DROP TABLE cheat_reports; DROP TABLE bans; DROP TABLE match_rewards; ALTER TABLE accounts DROP COLUMN hosting_blocked; DROP TABLE arena_standings; DROP TABLE arena_matches; PRAGMA user_version = 8');
  const upgraded = new AccountStore(file);
  try {
    assert.equal(upgraded.loginRecord(a.username).accountId, a.accountId);
    assert.equal(upgraded.arenaStanding(a.accountId).hype, 0);
    assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, 20);
  } finally { upgraded.close(); }
});

test('an aborted arena never accepts a delayed result and a completed result cannot be reversed by cancellation', t => {
  const { store, a, ids, matchId, report } = fixture(t);
  store.startArenaMatch(matchId, ids);
  assert.equal(store.abortArenaMatch(matchId), true);
  assert.equal(store.abortArenaMatch(matchId), false);
  assert.throws(() => store.applyArenaResult(report), /invalidée/);
  assert.equal(store.arenaStanding(a.accountId).hype, 0);
  const next = { ...report, matchId: 'cd'.repeat(16) };
  store.startArenaMatch(next.matchId, ids);
  store.applyArenaResult(next);
  assert.equal(store.abortArenaMatch(next.matchId), false);
  assert.equal(store.arenaStanding(a.accountId).hype, 80);
  assert.equal(store.applyArenaResult(next).applied, false);
});

test('coordinator restart invalidation rejects pending games without affecting settled standings', t => {
  const { store, ids, matchId, report, a } = fixture(t);
  store.startArenaMatch(matchId, ids);
  store.applyArenaResult(report);
  const pending = { ...report, matchId: 'cd'.repeat(16) };
  store.startArenaMatch(pending.matchId, ids);
  assert.equal(store.abortPendingArenaMatches(), 1);
  assert.throws(() => store.applyArenaResult(pending), /invalidée/);
  assert.equal(store.applyArenaResult(report).applied, false);
  assert.equal(store.arenaStanding(a.accountId).hype, 80);
});

test('only a separate loopback authority can submit results; launcher/game tokens and forwarded requests fail closed', async t => {
  const { store, a, b, ids, matchId, report } = fixture(t);
  store.startArenaMatch(matchId, ids);
  const authority = '9c'.repeat(32), launcher = store.createSession(a.accountId).token;
  const game = store.createSession(b.accountId, '', { scope: 'game' }).token;
  const server = createServer({ store, arenaResultKey: authority, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); });
  const root = `http://127.0.0.1:${server.address().port}`;
  const submit = (token, headers = {}) => fetch(`${root}/internal/arena/results`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(report) });
  for (const token of [undefined, launcher, game, 'cc'.repeat(32)]) assert.equal((await submit(token)).status, 404);
  assert.equal((await submit(authority, { 'X-Forwarded-For': '127.0.0.1' })).status, 404);
  assert.equal((await submit(authority, { Forwarded: 'for=127.0.0.1' })).status, 404);
  assert.equal(store.arenaStanding(a.accountId).hype, 0);
  assert.equal((await submit(authority)).status, 200);
  assert.equal(store.arenaStanding(a.accountId).hype, 80);
  assert.equal((await submit(authority)).status, 200);
  assert.equal(store.arenaStanding(a.accountId).hype, 80);
  assert.equal((await fetch(`${root}/v1/me/arena`, { headers: { Authorization: `Bearer ${launcher}` } })).status, 200);
  assert.throws(() => readConfig({ SATURNFN_ARENA_RESULT_KEY: 'weak' }), /invalide/);
});
