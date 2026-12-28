'use strict';
// A player's Mac hosts each match and reports its own player's eliminations and win: the VPS pays only what such a match
// can produce, records every reduced report and lets the admin take hosting away from an account.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AccountStore } = require('../Server/Multiplayer/store');
const { MatchCoordinator } = require('../Server/Multiplayer/matchmaking');
const { run } = require('../Server/Multiplayer/admin');
const { plausibleRewards, plausibleQuestCounts, payable } = require('../Server/Multiplayer/fair-play');

const BUCKET = '14190742:0:EU:playlist_defaultsolo';
const MINUTE = 60000;

function tempStore(t, clock) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-fair-play-'));
  const file = path.join(dir, 'saturnfn.db'), store = new AccountStore(file, clock ? { clock } : undefined);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { store, file };
}

/** A solo match hosted by `Player`'s Mac, with a profile that pays like Profiles.recordMatchRewards (Tools/Lobby/profiles.js). */
function hostedMatches(t, options = {}) {
  let time = Date.parse('2026-10-22T10:00:00.000Z');
  const clock = () => time, { store } = tempStore(t, clock), logs = [];
  const account = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  const ledger = new Map(), wallet = { vbucks: 0, wins: 0 };
  const profile = { recordMatchTime: () => 0, recordLateGameResult: () => 0, recordMatchPlayed: () => 100, recordMatchRewards(matchId, { kills, victory }) {
    const previous = ledger.get(matchId) ?? { kills: 0, victory: false };
    const next = { kills: Math.max(previous.kills, kills), victory: previous.victory || victory };
    const won = next.victory && !previous.victory, gained = (next.kills - previous.kills) * 50 + (won ? 100 : 0);
    ledger.set(matchId, next); wallet.vbucks += gained; wallet.wins += won ? 1 : 0;
    return gained;
  } };
  const coordinator = new MatchCoordinator({ profiles: { get: () => profile, forget() {} }, store, clock, log: line => logs.push(line), ...options });
  t.after(() => coordinator.close());
  coordinator.connectAgent(account, () => {});
  const play = () => {
    coordinator.ticket(account, new URL(`http://localhost/ticket?bucketId=${BUCKET}&player.platform=Mac`), 'http://localhost');
    const job = coordinator.active.get(account.accountId);
    job.state = 'starting';
    for (const state of ['ready', 'travelling', 'running']) coordinator.hostEvent(account, { job: job.id, state });
    assert.equal(job.state, 'running');
    return job;
  };
  const report = (job, kills, victory) => coordinator.hostEvent(account, { job: job.id, state: 'rewards', kills, victory });
  const end = job => coordinator.hostEvent(account, { job: job.id, state: 'ended' });
  return { store, coordinator, account, wallet, logs, play, report, end, advance: ms => { time += ms; } };
}

test('a host report counts only the eliminations and win its match could produce', () => {
  // One human and the Mac host's 15 bots: 15 possible eliminations; sixteen humans and the bots: 30.
  assert.deepEqual(plausibleRewards({ kills: 1000, victory: true }, { elapsedMs: 20 * MINUTE, humans: 1 }),
    { kills: 15, victory: true, xp: 0, flags: ['kills_over_players'] });
  assert.deepEqual(plausibleRewards({ kills: 30, victory: false }, { elapsedMs: 20 * MINUTE, humans: 16 }), { kills: 30, victory: false, xp: 0, flags: [] });
  // Warmup and the battle bus come first, then at most one elimination per 8 seconds.
  assert.deepEqual(plausibleRewards({ kills: 3, victory: false }, { elapsedMs: 30000, humans: 2 }), { kills: 0, victory: false, xp: 0, flags: ['kills_too_fast'] });
  assert.deepEqual(plausibleRewards({ kills: 10, victory: false }, { elapsedMs: 100000, humans: 2 }), { kills: 5, victory: false, xp: 0, flags: ['kills_too_fast'] });
  // The storm alone keeps a match going longer than five minutes.
  assert.deepEqual(plausibleRewards({ kills: 0, victory: true }, { elapsedMs: 4 * MINUTE, humans: 2 }), { kills: 0, victory: false, xp: 0, flags: ['victory_too_early'] });
  assert.deepEqual(plausibleRewards({ kills: 4, victory: true }, { elapsedMs: 12 * MINUTE, humans: 2 }), { kills: 4, victory: true, xp: 0, flags: [] });
});

test('the in-match XP a host reports grows at most as fast as a real match can give it', () => {
  // Accolades only level the season up: a llama (730), chests (130) and eliminations (150) stay under 2000 XP a minute.
  assert.deepEqual(plausibleRewards({ kills: 2, victory: false, xp: 1500 }, { elapsedMs: 5 * MINUTE, humans: 1 }),
    { kills: 2, victory: false, xp: 1500, flags: [] });
  assert.deepEqual(plausibleRewards({ kills: 0, victory: false, xp: 100000 }, { elapsedMs: 3 * MINUTE, humans: 1 }),
    { kills: 0, victory: false, xp: 6000, flags: ['xp_too_fast'] });
  assert.deepEqual(plausibleRewards({ kills: 0, victory: false }, { elapsedMs: MINUTE, humans: 1 }), { kills: 0, victory: false, xp: 0, flags: [] });
});
test('a host\'s quest counts are capped like a real match, and only its own running match records them', t => {
  const objectives = new Map([['quest_elim', { stat: 'kill' }], ['quest_chests', { stat: 'chest' }], ['quest_wood', { stat: 'harvest' }], ['quest_storm', { stat: 'storm' }]]);
  assert.deepEqual(plausibleQuestCounts({ quest_elim: 3, quest_chests: 10, quest_wood: 900, quest_storm: 4 }, objectives, { elapsedMs: 5 * MINUTE, humans: 1 }),
    { counts: { quest_elim: 3, quest_chests: 10, quest_wood: 900, quest_storm: 4 }, flags: [] });
  assert.deepEqual(plausibleQuestCounts({ quest_elim: 100, quest_chests: 500, quest_storm: 40, quest_unknown: 1 }, objectives, { elapsedMs: 2 * MINUTE, humans: 1 }),
    { counts: { quest_elim: 7, quest_chests: 20, quest_storm: 12 }, flags: ['kill_too_fast', 'chest_too_fast', 'storm_too_fast', 'unknown_objective'] });

  const { coordinator, account, logs, play, advance } = hostedMatches(t);
  const recorded = [];
  const profile = coordinator.profiles.get();
  profile.constructor = { questObjectives: () => objectives };
  profile.recordQuestProgress = (matchId, counts) => { recorded.push({ matchId, counts }); return ['Quest:quest_elim']; };
  const job = play();
  advance(10 * MINUTE);
  assert.equal(coordinator.hostEvent(account, { job: job.id, state: 'quests', objectives: { quest_elim: 2, quest_chests: 4 } }), true);
  assert.deepEqual(recorded, [{ matchId: job.matchId, counts: { quest_elim: 2, quest_chests: 4 } }]);
  assert.ok(logs.some(line => line.includes('event=quests-completed count=1')));
  assert.throws(() => coordinator.hostEvent(account, { job: job.id, state: 'quests', objectives: { 'Quest Elim': 1 } }), /Progression de défis invalide/);
  assert.throws(() => coordinator.hostEvent(account, { job: job.id, state: 'quests', objectives: { quest_elim: -1 } }), /Progression de défis invalide/);
  assert.equal(coordinator.hostEvent(account, { job: 'old-job', state: 'quests', objectives: { quest_elim: 9 } }), false);
  assert.equal(recorded.length, 1);
});

test('out-of-order reports never reduce a paid counter', () => {
  assert.deepEqual(payable({ kills: 1, victory: false }, { kills: 4, victory: true }), { kills: 4, victory: true });
});

test('a forged host report is paid only as the match goes on, and the reductions stay visible to the admin', t => {
  const { store, wallet, logs, play, report, advance } = hostedMatches(t);
  const job = play();
  assert.equal(report(job, 30, true), true);
  assert.equal(wallet.vbucks, 0, 'nothing can be eliminated before the bus');
  advance(2 * MINUTE);
  report(job, 30, true);
  assert.equal(wallet.vbucks, 350);
  advance(10 * MINUTE);
  report(job, 30, true);
  assert.deepEqual(wallet, { vbucks: 850, wins: 1 }, 'one human and 15 bots: 15 eliminations and the win');
  report(job, 30, true);
  assert.equal(wallet.vbucks, 850);
  const [player] = store.rewardSummary(7);
  assert.deepEqual({ ...player, accountId: undefined }, { accountId: undefined, username: 'Player', displayName: 'Player', hostingBlocked: false,
    matches: 1, reportedKills: 30, paidKills: 15, wins: 1, vbucks: 850,
    flags: { kills_too_fast: 1, victory_too_early: 1, kills_over_players: 1 } });
  assert.ok(logs.some(line => /event=rewards-reduced reasons=kills_over_players,kills_too_fast,victory_too_early/.test(line)));
  assert.ok(logs.every(line => !line.includes(player.accountId)), 'logs never name the account');
});

test('same-day match rewards exceed 10,000 V-Bucks without paying duplicate reports', t => {
  const { store, wallet, play, report, end, advance } = hostedMatches(t);
  for (let i = 0; i < 7; i++) {
    const job = play();
    advance(20 * MINUTE);
    report(job, 15, true);
    report(job, 15, true);
    end(job);
  }
  assert.deepEqual(wallet, { vbucks: 5950, wins: 7 });
  assert.equal(store.rewardSummary(1)[0].vbucks, wallet.vbucks);
});

test('an account the admin removed from hosting is never paid for its own reports', t => {
  const { store, wallet, play, report, advance } = hostedMatches(t);
  store.setHosting('Player', false);
  const job = play();
  advance(20 * MINUTE);
  report(job, 3, true);
  assert.deepEqual(wallet, { vbucks: 0, wins: 0 });
  assert.deepEqual(store.rewardSummary(7)[0].flags, { host_blocked: 1 });
  assert.equal(store.rewardSummary(7)[0].hostingBlocked, true);
});

test('admin: hosting on/off and the rewards of the last days', async t => {
  const { store, wallet, play, report, advance } = hostedMatches(t);
  const lines = [], admin = args => run(args, { store, print: line => lines.push(line), catalog: null });
  const job = play();
  advance(MINUTE + 30000);
  report(job, 12, false);
  assert.equal(wallet.vbucks, 150);
  lines.length = 0;
  await admin(['rewards']);
  assert.match(lines.join('\n'), /Player.*1 partie.*12 kills déclarés, 3 payés.*0 victoire.*150 V-Bucks/);
  assert.match(lines.join('\n'), /kills trop rapides ×1/);
  lines.length = 0;
  await admin(['hosting', 'Player', 'off']);
  await admin(['hosting', 'Player']);
  await admin(['accounts']);
  assert.match(lines[0], /Player : ne sera plus élu hôte/);
  assert.match(lines[1], /Player : hébergement interdit/);
  assert.match(lines[2], /^Player .*hébergement interdit/);
  assert.deepEqual(store.hostingBlocked([job.account.accountId, 'ab'.repeat(16)]), new Set([job.account.accountId]));
  lines.length = 0;
  await admin(['hosting', 'Player', 'on']);
  await admin(['hosting', 'Player']);
  assert.match(lines[1], /Player : peut héberger/);
  assert.deepEqual(store.hostingBlocked([job.account.accountId]), new Set());
  await assert.rejects(admin(['hosting', 'Player', 'maybe']), /on ou off/);
  await assert.rejects(admin(['rewards', '0']), /1 à 90/);
});

test('a version 9 base gains the reward ledger, and every account may still host', t => {
  const { store, file } = tempStore(t);
  const { accountId } = store.register({ username: 'Player', invite: store.createInvite(), passwordHash: 'h' });
  store.db.exec('DROP TABLE moderation_outbox; DROP TABLE cheat_reports; DROP TABLE bans; DROP TABLE match_rewards; ALTER TABLE accounts DROP COLUMN hosting_blocked; PRAGMA user_version = 9');
  const upgraded = new AccountStore(file);
  t.after(() => upgraded.close());
  assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, 20);
  assert.deepEqual(upgraded.hostingBlocked([accountId]), new Set());
  assert.deepEqual(upgraded.rewardSummary(7), []);
  assert.deepEqual(upgraded.matchRewardState(accountId, 'cd'.repeat(16)), { paid: { kills: 0, victory: false } });
});

for (const mode of ['solo', 'duo', 'lategame_solo', 'lategame_duo']) {
  test(mode + ' first landing belongs to the joined player and can only come from the current host', t => {
    const { coordinator, account, play } = hostedMatches(t);
    const host = play(), id = 'b'.repeat(32);
    host.mode = mode;
    host.dedicated = mode.startsWith('lategame_');
    const guest = { mode, account: {accountId: id}, state: 'running', matchId: host.matchId, id: 'guest', joined: true };
    const target = mode === 'solo' ? host : guest;
    if (target === guest) {
      host.isHost = true;
      host.group = guest.group = { host, members: new Set([host, guest]), running: true };
      coordinator.active.set(id, guest);
    }
    const recorded = [];
    const get = coordinator.profiles.get;
    coordinator.profiles.get = who => who === target.account ? {
      needsLandingFeat: () => true,
      recordNativeFeats: (matchId, counts) => recorded.push({ matchId, counts }),
      recordQuestProgress: (matchId, counts) => recorded.push({matchId, counts})
    } : get(who);
    const { landingFeats } = coordinator.landingConfig([...host.group?.members ?? [host]]);
    assert.deepEqual(landingFeats, [target.account.accountId]);
    const report = { job: host.id, state: 'quests', objectives: { ['feat_land_' + target.account.accountId]: 1 } };
    assert.equal(coordinator.hostEvent(account, { ...report, objectives: { ['feat_land_' + 'c'.repeat(32)]: 1 } }), false);
    if (target === guest) {
      assert.equal(coordinator.hostEvent(guest.account, { ...report, job: guest.id }), false);
      guest.joined = false;
      assert.equal(coordinator.hostEvent(account, report), false);
      guest.joined = true;
    }
    assert.equal(coordinator.hostEvent(account, report), true);
    assert.equal(coordinator.hostEvent(account, report), false);
    assert.deepEqual(recorded, [{ matchId: host.matchId, counts: { quest_s13_feat_land_firsttime_obj0: 1 } }]);
    const legacy = key => ({ ...report, objectives: { ['legacy_' + target.account.accountId + '_' + key]: 1 } });
    assert.equal(coordinator.hostEvent(account, legacy('athenarank_solo_1x_obj0')), false);
    assert.equal(coordinator.hostEvent(account, legacy('kill_pickaxe_obj0')), true);
    assert.deepEqual(recorded[1], { matchId: host.matchId, counts: { quest_s13_feat_kill_pickaxe_obj0: 1 } });
    assert.equal(coordinator.hostEvent(account, { ...report, objectives: { ['legacy_' + 'c'.repeat(32) + '_kill_pickaxe_obj0']: 1 } }), false);
    coordinator.profiles.get = get;
    coordinator.active.delete(id);
    delete host.group;
  });
}
