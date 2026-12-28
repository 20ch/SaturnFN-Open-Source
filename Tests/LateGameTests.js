'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, loadoutProblems, assignLoadouts, inventoryOf } = require('../Server/Multiplayer/lategame-loadouts');
const { formTeams } = require('../Server/Multiplayer/lategame-teams');
const { planGroups, capacity, minimumPlayers } = require('../Server/Multiplayer/lategame-matchmaking');
const { buildStorm } = require('../Server/Multiplayer/lategame-storm');
const { buildSpawns } = require('../Server/Multiplayer/lategame-spawns');
const { buildPlan, planHash, guestView, seededRandom, createLateGame, settingsProblems } = require('../Server/Multiplayer/lategame-manager');
const { scoreResult, parseReport, reconcile } = require('../Server/Multiplayer/lategame-scoring');
const { rules: arena } = require('../Server/Multiplayer/arena');
const lobby = require('../Tools/Lobby/lategame');
const { lateGameLines } = require('../Tools/Match/lategame-config');

const service = path.join(__dirname, '../Server/Multiplayer');
const json = name => JSON.parse(fs.readFileSync(path.join(service, name), 'utf8'));
const settings = json('lategame-settings.json'), catalog = json('lategame-catalog.json'), shipped = json('lategame-loadouts.json');
const id = index => index.toString(16).padStart(32, '0');
const players = (count, party = () => null) => Array.from({ length: count }, (_, index) => ({ accountId: id(index + 1), partyKey: party(index) }));
const random = (seed = 'test') => seededRandom(seed);

// ---- loadouts
test('the eight shipped loadouts are valid with five slots and 999 of each material', () => {
  assert.deepEqual(loadoutProblems(shipped, catalog), []);
  assert.equal(shipped.loadouts.length, 8);
  for (const loadout of shipped.loadouts) assert.equal(loadout.items.length, 5, loadout.id);
  assert.deepEqual(shipped.resources, { wood: 999, stone: 999, metal: 999 });
});
test('five pumps, two tactical shotguns and a single charge in Rotation', () => {
  const shotguns = shipped.loadouts.map(loadout => [loadout.id, loadout.items.filter(item => catalog.items[item.id].category === 'shotgun').map(item => item.id)]);
  assert.deepEqual(shotguns, [
    ['balanced', ['WID_Shotgun_Standard_Athena_SR_Ore_T03']],
    ['pressure', ['WID_Shotgun_Standard_Athena_SR_Ore_T03']],
    ['rotation', ['WID_Shotgun_Charge_Athena_SR_Ore_T03']],
    ['height', ['WID_Shotgun_Standard_Athena_VR_Ore_T03']],
    ['w_key', ['WID_Shotgun_Standard_Athena_VR_Ore_T03']],
    ['tarper', ['WID_Shotgun_HighSemiAuto_Athena_SR_Ore_T03']],
    ['low_ground', ['WID_Shotgun_Standard_Athena_SR_Ore_T03']],
    ['heal_off', ['WID_Shotgun_HighSemiAuto_Athena_SR_Ore_T03']],
  ]);
});
test('every loadout has six minis and four fish or splashes, with both in Heal Off', () => {
  for (const loadout of shipped.loadouts) {
    const count = id => loadout.items.find(item => item.id === id)?.count ?? 0;
    assert.equal(count('Athena_ShieldSmall'), 6, loadout.id);
    assert.equal(count('WID_Athena_Flopper'), ['w_key', 'tarper'].includes(loadout.id) ? 0 : 4, loadout.id);
    assert.equal(count('Athena_ChillBronco'), ['w_key', 'tarper', 'heal_off'].includes(loadout.id) ? 4 : 0, loadout.id);
  }
});
test('a loadout cannot hold what the 13.40 build lacks, nor a vaulted item without saying so', () => {
  const mutate = change => { const copy = structuredClone(shipped); change(copy.loadouts[0]); return loadoutProblems(copy, catalog); };
  assert.match(mutate(loadout => { loadout.items[0].id = 'WID_Not_In_This_Build'; }).join(), /absent de la 13\.40/);
  assert.match(mutate(loadout => { loadout.items[0] = { id: 'WID_Shotgun_Standard_Athena_SR_Ore_T03', count: 1 }; }).join(), /hors du loot pool/);
  assert.match(mutate(loadout => { loadout.items.push({ id: 'Athena_Bandage', count: 1 }); }).join(), /Emplacements invalides/);
  assert.match(mutate(loadout => { loadout.items[3].count = 99; }).join(), /Quantité invalide/);
  const twice = structuredClone(shipped); twice.loadouts[1].id = twice.loadouts[0].id;
  assert.match(loadoutProblems(twice, catalog).join(), /en double/);
});
test('only standard pumps and shockwave grenades use the explicit vaulted exception', () => {
  const vaulted = shipped.loadouts.flatMap(loadout => loadout.items.filter(item => !catalog.items[item.id].pool).map(item => [loadout.id, item.id]));
  assert.deepEqual(vaulted, [
    ['balanced', 'WID_Shotgun_Standard_Athena_SR_Ore_T03'],
    ['pressure', 'WID_Shotgun_Standard_Athena_SR_Ore_T03'],
    ['rotation', 'Athena_ShockGrenade'],
    ['height', 'WID_Shotgun_Standard_Athena_VR_Ore_T03'],
    ['height', 'Athena_ShockGrenade'],
    ['w_key', 'WID_Shotgun_Standard_Athena_VR_Ore_T03'],
    ['low_ground', 'WID_Shotgun_Standard_Athena_SR_Ore_T03'],
  ]);
  for (const loadout of shipped.loadouts)
    for (const item of loadout.items.filter(item => !catalog.items[item.id].pool)) assert.equal(item.vaulted, true);
});
test('three loadouts are required for distinct team inventories, and floppers cannot exceed four', () => {
  const tooFew = { ...shipped, loadouts: shipped.loadouts.slice(0, 2) };
  assert.match(loadoutProblems(tooFew, catalog).join(), /au moins 3 loadouts/);
  const tooManyFish = structuredClone(shipped);
  tooManyFish.loadouts[0].items.find(item => item.id === 'WID_Athena_Flopper').count = 5;
  assert.match(loadoutProblems(tooManyFish, catalog).join(), /Quantité invalide.*WID_Athena_Flopper/);
  const tooMuchWood = structuredClone(shipped); tooMuchWood.resources.wood = 1000;
  assert.match(loadoutProblems(tooMuchWood, catalog).join(), /Matériau invalide/);
});
test('the natural 13.40 loot pool still excludes the pump and includes floppers', () => {
  assert.equal(catalog.items.WID_Shotgun_Standard_Athena_SR_Ore_T03.pool, false);
  assert.equal(catalog.items.WID_Athena_Flopper.pool, true);
  assert.equal(catalog.items.WID_Athena_Flopper.category, 'heal');
});
test('a duo team has two different loadouts, one long and one explosive at most, someone close', () => {
  const config = loadConfig({ loadouts: shipped, catalog });
  for (let seed = 0; seed < 300; ++seed) {
    const teams = formTeams(players(16), settings.formats.duo);
    const dealt = assignLoadouts(teams, config, random(`deal${seed}`));
    for (const team of teams) {
      const chosen = team.map(account => dealt.get(account));
      assert.equal(new Set(chosen.map(loadout => loadout.id)).size, chosen.length);
      assert.ok(chosen.filter(loadout => loadout.role === 'long').length <= 1);
      assert.ok(chosen.filter(loadout => loadout.role === 'explosive').length <= 1);
      assert.ok(chosen.some(loadout => loadout.role === 'close'));
    }
  }
});
test('solo players avoid sharing an inventory until the deck runs out', () => {
  const config = loadConfig({ loadouts: shipped, catalog });
  const teams = formTeams(players(shipped.loadouts.length), settings.formats.solo);
  const dealt = assignLoadouts(teams, config, random());
  assert.equal(new Set([...dealt.values()].map(loadout => loadout.id)).size, shipped.loadouts.length);
});
test('an inventory has resolved paths, precise quantities, ammunition and the materials', () => {
  const config = loadConfig({ loadouts: shipped, catalog });
  const inventory = inventoryOf(config.loadouts[0], config);
  assert.equal(inventory.items.length, config.loadouts[0].items.length);
  for (const item of [...inventory.items, ...inventory.ammo]) assert.match(item.path, /^\/Game\/[A-Za-z0-9_/.-]+$/);
  assert.deepEqual(inventory.resources, { wood: 999, stone: 999, metal: 999 });
});

// ---- teams and queue
test('a lobby party stays together and the rest fill in', () => {
  const list = players(6, index => index < 2 ? 'party' : null);
  const teams = formTeams(list, settings.formats.duo);
  assert.equal(teams.length, 3);
  assert.ok(teams.some(team => team.includes(id(1)) && team.includes(id(2))));
  assert.ok(teams.every(team => team.length === 2));
});
test('two players alone are two opponents, not one team', () => {
  assert.deepEqual(formTeams(players(2), settings.formats.duo).map(team => team.length), [1, 1]);
});
test('two parties of two make two teams, never a split party', () => {
  const teams = formTeams(players(4, index => `party${index >> 1}`), settings.formats.duo);
  assert.deepEqual(teams.map(team => team.length), [2, 2]);
});
const job = (index, party) => ({ account: { accountId: id(index) }, party });
test('Duo starts with two full teams only: four players', () => {
  assert.equal(minimumPlayers('duo', settings), 4);
  assert.equal(minimumPlayers('solo', settings), 2);
  const three = planGroups('duo', [job(1, null), job(2, null), job(3, null)], settings, item => item.party);
  assert.deepEqual([three.matches.length, three.waiting.length], [0, 3]);
  const four = planGroups('duo', [job(1, 'p'), job(2, null), job(3, null), job(4, null)], settings, item => item.party);
  assert.deepEqual(four.matches.map(match => match.length), [4]);
});
test('one party alone in the duo queue waits for an opposing team', () => {
  const queued = [job(1, 'p'), job(2, 'p')];
  const { matches, waiting } = planGroups('duo', queued, settings, item => item.party);
  assert.deepEqual(matches, []);
  assert.equal(waiting.length, 2);
});
test('a full queue splits into matches at the configured capacity, keeping parties whole', () => {
  const queued = [...Array.from({ length: 100 }, (_, index) => job(index + 1, null)), job(101, 'p'), job(102, 'p')];
  const { matches, waiting } = planGroups('solo', queued, settings);
  assert.equal(capacity('solo', settings), 100);
  assert.equal(capacity('duo', settings), 100);
  assert.deepEqual(matches.map(match => match.length), [100, 2]);
  assert.equal(waiting.length, 0);
  const duo = planGroups('duo', Array.from({ length: 104 }, (_, index) => job(index + 1, index >= 100 ? null : `p${index >> 1}`)), settings, item => item.party);
  assert.ok(duo.matches.length >= 2);
  for (const match of duo.matches) {
    assert.ok(match.length <= 100);
    for (const party of new Set(match.map(item => item.party).filter(Boolean))) assert.equal(match.filter(item => item.party === party).length, 2);
  }
});
test('a lone solo player waits', () => {
  const { matches, waiting } = planGroups('solo', [job(1, null)], settings);
  assert.deepEqual(matches, []);
  assert.equal(waiting.length, 1);
});

// ---- storm and spawns
const landless = { ...settings, storm: { ...settings.storm, landPoints: [{ x: 0, y: 0 }, { x: 40000, y: 0 }, { x: 0, y: 40000 }, { x: -40000, y: 0 }, { x: 0, y: -40000 }], landToleranceUu: 60000 } };
test('the circles shrink, start at a random place and follow half-in-half-out then moving zones', () => {
  const starts = new Set();
  for (let seed = 0; seed < 40; ++seed) {
    const { circles, graceSeconds } = buildStorm(landless, random(`storm${seed}`));
    starts.add(`${circles[0].x},${circles[0].y}`);
    assert.ok(graceSeconds > 0);
    for (let index = 1; index < circles.length; ++index) {
      assert.ok(circles[index].radius < circles[index - 1].radius);
      const gap = Math.hypot(circles[index].x - circles[index - 1].x, circles[index].y - circles[index - 1].y);
      if (circles[index].kind === 'half-in-half-out') assert.ok(Math.abs(gap - circles[index - 1].radius) < 2, `gap ${gap}`);
      if (circles[index].kind === 'moving') assert.ok(gap > 0);
    }
  }
  assert.ok(starts.size > 30, 'the first circle must move from match to match');
});
test('the grace outlasts the landing and ends before the first circle closes', () => {
  const first = settings.storm.phases[0];
  assert.ok(settings.storm.graceSeconds >= 10);
  assert.ok(settings.storm.graceSeconds < first.holdSeconds + first.shrinkSeconds);
  assert.ok(first.holdSeconds >= settings.storm.graceSeconds, 'nobody takes storm damage while the first circle still holds');
});
test('every spawn is inside the first circle, teammates next to each other', () => {
  for (let seed = 0; seed < 60; ++seed) {
    const rand = random(`spawn${seed}`);
    const { circles } = buildStorm(landless, rand);
    const teams = formTeams(players(16), settings.formats.duo);
    const spawns = buildSpawns(teams, circles[0], settings, rand);
    for (const team of teams) for (const account of team) {
      const spot = spawns[account];
      assert.ok(Math.hypot(spot.x - circles[0].x, spot.y - circles[0].y) <= circles[0].radius * settings.drop.spawnRadiusFactor + 1, 'inside');
      for (const other of team) assert.ok(Math.hypot(spot.x - spawns[other].x, spot.y - spawns[other].y) <= settings.drop.teamSpreadCm + 1, 'together');
    }
  }
});

// ---- the plan
const lateGame = createLateGame({ log: () => {} });
test('the configuration loads and the absolute cap stays at 100', () => {
  assert.equal(lateGame.error, null);
  assert.deepEqual(settingsProblems(settings), []);
  assert.deepEqual(settingsProblems({ ...settings, hardMaxPlayers: 101 }).length > 0, true);
  assert.deepEqual(settingsProblems({ ...settings, queue: { ...settings.queue, onlineShare: 2 } }).length > 0, true);
  assert.deepEqual(settingsProblems({ ...settings, queue: undefined }), []);
});
test('a broken configuration disables only LateGame', () => {
  const broken = createLateGame({ log: () => {}, loadouts: { ...shipped, loadouts: [] } });
  assert.equal(broken.enabled, false);
  assert.throws(() => broken.plan('lategame_solo', 'a'.repeat(32), players(2)), /désactivé/);
});
test('a plan is drawn from its seed, and the fingerprint changes with any field', () => {
  const a = lateGame.plan('lategame_duo', 'a'.repeat(32), players(6), 'seed'), b = lateGame.plan('lategame_duo', 'a'.repeat(32), players(6), 'seed');
  assert.deepEqual(a, b);
  assert.equal(planHash(a), planHash(b));
  assert.notEqual(planHash(a), planHash({ ...a, seed: 'other' }));
  assert.notEqual(planHash(a), planHash(lateGame.plan('lategame_duo', 'a'.repeat(32), players(6), 'other')));
});
test('solo and duo native plans preserve every loadout, item count and all 999 materials', () => {
  for (const [mode, count] of [['lategame_solo', 16], ['lategame_duo', 16]]) {
    const plan = lateGame.plan(mode, 'a'.repeat(32), players(count), 'new-loadouts');
    const lines = lateGameLines({ lategame: plan, planHash: planHash(plan) });
    assert.deepEqual(new Set(plan.players.map(player => player.loadout)), new Set(shipped.loadouts.map(loadout => loadout.id)));
    for (const player of plan.players) {
      assert.ok(lines.some(line => line.startsWith(`player ${player.accountId} `) && line.endsWith(' 999 999 999')));
      const loadout = shipped.loadouts.find(loadout => loadout.id === player.loadout);
      assert.deepEqual(player.items.map(({ id, count }) => ({ id, count })), loadout.items.map(({ id, count }) => ({ id, count })));
      for (const item of player.items) assert.ok(lines.includes(`item ${player.accountId} ${item.count} ${item.path}`));
      assert.ok(lines.includes(`ammo ${player.accountId} 30 ${catalog.items.AthenaAmmoDataShells.path}`));
    }
  }
});
test('a guest sees its own inventory and the fingerprint, not the storm or the others', () => {
  const plan = lateGame.plan('lategame_solo', 'a'.repeat(32), players(4), 'seed');
  const view = guestView(plan, id(1));
  assert.equal(view.planHash, planHash(plan));
  assert.equal(view.storm, undefined);
  assert.equal(view.players, undefined);
  assert.equal(view.me.items.length, plan.players[0].items.length);
  assert.throws(() => guestView(plan, id(99)), /fait pas partie/);
});
test('a plan cannot exceed the capacity or lack an opponent', () => {
  assert.equal(lateGame.plan('lategame_solo', 'a'.repeat(32), players(100)).players.length, 100);
  assert.throws(() => lateGame.plan('lategame_solo', 'a'.repeat(32), players(101)), /invalide/);
  assert.throws(() => lateGame.plan('lategame_solo', 'a'.repeat(32), players(1)), /deux équipes/);
});

// ---- points
test('the scale is exactly the Arena’s', () => {
  for (const [placement, eliminations, entrants] of [[1, 3, 30], [5, 0, 30], [15, 1, 30], [25, 0, 30], [26, 2, 30], [1, 1, 2], [1, 4, 16]])
    assert.equal(scoreResult({ placement, eliminations, entrants }).earned, arena.score({ placement, eliminations, participants: entrants + 40 > 100 ? 100 : Math.max(entrants, placement, eliminations + placement) }).earned);
});
test('the ranking events and tokens stay apart from the Arena’s', () => {
  const built = lobby.events({ solo: 300, duo: 0 });
  assert.equal(built.persistentScores.Hype_LateGame_Solo_S13, 300);
  assert.ok(built.tokens.every(token => token.startsWith('LATEGAME_')));
  assert.ok(built.events.every(event => event.eventId !== arena.EVENT_ID));
  assert.ok(built.templates.every(template => template.playlistId !== arena.PLAYLIST));
  assert.equal(lobby.standing('solo', 300).division, arena.standing(300).division);
});

test('the selector shows LateGame’s own image, at a full address the game can download', () => {
  for (const format of Object.keys(lobby.FORMATS)) {
    const display = lobby.display(format, 'fr');
    assert.match(display.playlist_tile_image, /^https:\/\/.+\/images\/lategame_selector\.png$/);
    assert.equal(display.tournament_view_background_image, display.playlist_tile_image);
  }
  const image = fs.readFileSync(path.join(__dirname, '../Tools/Lobby/Season13/images/lategame_selector.png'));
  assert.equal(image.subarray(1, 4).toString(), 'PNG');
});

const hash = 'f'.repeat(64);
const report = (rows, extra = {}) => parseReport({ planHash: hash, final: true, inventory: 'ok', players: rows.map(([account, kills, place]) => ({ account, kills, place })), ...extra });
const roster = [{ accountId: id(1), team: 0 }, { accountId: id(2), team: 1 }, { accountId: id(3), team: 2 }];
const table = [[id(1), 2, 1], [id(2), 0, 2], [id(3), 0, 3]];
const settle = (reports, options = {}) => reconcile({ format: 'solo', roster, hostId: id(1), reports: new Map(reports), planHash: hash, elapsedMs: 120000, settings, ...options });
test('points are paid when the host’s table and a witness agree', () => {
  const outcome = settle([[id(1), report(table)], [id(2), report(table)]]);
  assert.equal(outcome.status, 'settled');
  assert.equal(outcome.results.find(result => result.accountId === id(1)).eliminationPoints, 40);
  assert.deepEqual(outcome.results.map(result => result.vbucks), [{ kills: 2, victory: true }, { kills: 0, victory: false }, { kills: 0, victory: false }]);
});
test('a host alone never pays itself', () => assert.deepEqual(settle([[id(1), report(table)]]).reason, 'no_witness'));
test('no report from the host means no points', () => assert.equal(settle([[id(2), report(table)]]).reason, 'no_host_report'));
test('a contradiction disputes the match and pays nobody', () => {
  const outcome = settle([[id(1), report(table)], [id(2), report([[id(1), 1, 1], [id(2), 0, 2], [id(3), 0, 3]])]]);
  assert.equal(outcome.status, 'disputed');
  assert.deepEqual(outcome.results, []);
});
test('an eliminated guest’s earlier view is accepted while it does not contradict', () => {
  const early = report([[id(1), 1, 0], [id(2), 0, 2], [id(3), 0, 3]], { final: false });
  assert.equal(settle([[id(1), report(table)], [id(2), early]]).status, 'settled');
  const wrong = report([[id(1), 5, 0], [id(2), 0, 2], [id(3), 0, 3]], { final: false });
  assert.equal(settle([[id(1), report(table)], [id(2), wrong]]).status, 'disputed');
});
test('a place this witness has not received yet proves nothing', () => {
  const lagging = report([[id(1), 2, 0], [id(2), 0, 2], [id(3), 0, 3]]);
  assert.equal(settle([[id(1), report(table)], [id(2), lagging]]).status, 'settled');
});
test('another plan or a wrong inventory disputes the match', () => {
  assert.equal(settle([[id(1), report(table)], [id(2), report(table, { planHash: 'e'.repeat(64) })]]).reason, 'plan_mismatch');
  assert.equal(settle([[id(1), report(table)], [id(2), report(table, { inventory: 'mismatch' })]]).reason, 'inventory_mismatch');
});
test('impossible tables are refused', () => {
  for (const rows of [[[id(1), 9, 1], [id(2), 0, 2], [id(3), 0, 3]], [[id(1), 0, 1], [id(2), 0, 1], [id(3), 0, 3]], [[id(1), 0, 1], [id(2), 0, 2]]])
    assert.equal(settle([[id(1), report(rows)], [id(2), report(rows)]]).reason, 'impossible_table');
});
test('too short a match pays nothing', () => {
  assert.equal(settle([[id(1), report(table)], [id(2), report(table)]], { elapsedMs: 5000 }).reason, 'too_short');
});
test('a duo shares its team’s eliminations and placement', () => {
  const teams = [{ accountId: id(1), team: 0 }, { accountId: id(2), team: 0 }, { accountId: id(3), team: 1 }];
  const rows = [[id(1), 1, 1], [id(2), 0, 1], [id(3), 0, 2]];
  const outcome = reconcile({ format: 'duo', roster: teams, hostId: id(1), reports: new Map([[id(1), report(rows)], [id(3), report(rows)]]), planHash: hash, elapsedMs: 120000, settings });
  assert.equal(outcome.status, 'settled');
  assert.equal(outcome.results.find(result => result.accountId === id(2)).eliminationPoints, 20);
});
test('a malformed report is refused', () => {
  for (const body of [null, { planHash: 'x' }, { planHash: hash, final: 'yes', players: [] }, { planHash: hash, final: true, players: [{ account: 'bad', kills: 0, place: 0 }] }])
    assert.throws(() => parseReport(body), /invalide/);
});

// ---- the whole path through the coordinator, with a real store
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { MatchCoordinator } = require('../Server/Multiplayer/matchmaking');
const { AccountStore } = require('../Server/Multiplayer/store');

class GameSocket extends EventEmitter {
  constructor() { super(); this.destroyed = false; this.writableEnded = false; }
  setNoDelay() {}
  write() { return true; }
  end() { if (!this.writableEnded) { this.writableEnded = true; setImmediate(() => this.emit('close')); } }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close'); } }
}
const SKIN = 'AthenaCharacter:CID_Test';
const athena = { stats: { attributes: { favorite_character: SKIN } }, items: { [SKIN]: { templateId: SKIN, attributes: {} } } };
const SOLO = '14190742:0:EU:Playlist_Showdown_Solo', DUO = '14190742:0:EU:Playlist_Showdown_Duos';

function world(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-lategame-')), store = new AccountStore(path.join(dir, 'test.db'));
  const disputes = [], moderation = [], parties = new Map();
  const relay = { create: (matchId, hostId, ids) => new Map([hostId, ...ids.filter(entry => entry !== hostId)].map((entry, index) => [entry, { token: `t${index}`, peerId: index, role: entry === hostId ? 'host' : 'guest' }])),
    ready: () => true, remove() {}, removePeer() {}, close() {}, upgrade: () => false };
  const coordinator = new MatchCoordinator({ profiles: { get: () => ({ data: { athena }, recordMatchTime: () => 0, recordLateGameResult: () => 0, recordMatchPlayed: () => 0 }), forget() {} }, store, relay, log() {}, queueWaitMs: 40,
    partyKey: accountId => parties.get(accountId) ?? null, onLateGameDisputed: dispute => disputes.push(dispute),
    onLateGameModeration: event => moderation.push(event), ...options });
  t.after(() => { coordinator.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let next = 0;
  const player = (agent = { lateGame: true, lateGameDuo: true }, party = null) => {
    const { accountId } = store.register({ username: `Player${++next}`, invite: store.createInvite(), passwordHash: 'test' });
    if (party) parties.set(accountId, party);
    const account = { accountId, displayName: `Player${next}` }, events = [];
    coordinator.connectAgent(account, event => events.push(event), { nativeConfig: true, multiplayer: true, reassignment: true, ...agent });
    coordinator.registerNetwork(account, { latencyMs: 40, jitterMs: 2, cores: 8, memoryMb: 16384 }, '203.0.113.1');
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
  const startOf = entry => entry.events.find(event => event.type === 'match.start');
  const begin = entries => {
    t.mock.timers.tick(40);
    const host = entries.find(entry => entry.job.isHost), guests = entries.filter(entry => !entry.job.isHost);
    step(host, 'ready');
    for (const [index, guest] of guests.entries()) step(guest, 'ready', { address: '127.0.0.1', port: 22100 + index });
    step(host, 'travelling'); step(host, 'listening');
    for (const entry of entries) coordinator.joined(entry.account, host.job.sessionId);
    step(host, 'running');
    return { host, guests };
  };
  return { coordinator, store, player, queue, step, startOf, begin, disputes, moderation, advance: ms => t.mock.timers.tick(ms) };
}
const finalReport = (hashValue, rows, extra = {}) => ({ state: 'lategame', planHash: hashValue, final: true, inventory: 'ok',
  players: rows.map(([entry, kills, place]) => ({ account: entry.account.accountId, kills, place })), ...extra });

test('a launcher without LateGame support is told to update, and no plan leaves', t => {
  const { player, queue } = world(t);
  assert.throws(() => queue(player({ arena: true })), /Mets à jour le launcher/);
});
test('LateGame disabled by a broken configuration refuses its tickets only', t => {
  const { player, queue } = world(t, { lateGame: { enabled: false, settings: null, plan() { throw new Error('off'); } } });
  assert.throws(() => queue(player()), /indisponible/);
  const other = player({ arena: true });
  assert.ok(queue(other, '14190742:0:EU:Playlist_ShowdownAlt_Solo').job);
});
test('a lone player waits and no match starts', t => {
  const { player, queue, startOf, advance } = world(t);
  const lone = queue(player());
  advance(40);
  assert.equal(startOf(lone), undefined);
  assert.equal(lone.job.state, 'queued');
});
test('the host receives the whole plan, a guest its own inventory and the same fingerprint', t => {
  const { player, queue, startOf, begin } = world(t);
  const entries = [queue(player()), queue(player())];
  const { host, guests } = begin(entries);
  const hostConfig = startOf(host).nativeConfig, guestConfig = startOf(guests[0]).nativeConfig;
  assert.equal(startOf(host).mode, 'lategame_solo');
  assert.equal(hostConfig.lategame.players.length, 2);
  assert.ok(hostConfig.lategame.storm.circles.length >= 2);
  assert.equal(guestConfig.lategame.storm, undefined);
  assert.equal(guestConfig.lategame.players, undefined);
  assert.equal(guestConfig.planHash, hostConfig.planHash);
  assert.equal(guestConfig.lategame.planHash, hostConfig.planHash);
  assert.deepEqual([...hostConfig.reservedPlayers].sort(), entries.map(entry => entry.account.accountId).sort());
});
test('agreeing reports pay the Arena’s scale into LateGame’s own ranking, once, and the Arena’s stays untouched', t => {
  const { coordinator, store, player, queue, step, startOf, begin, advance } = world(t);
  const entries = [queue(player()), queue(player())];
  const { host, guests: [guest] } = begin(entries);
  const hashValue = startOf(host).nativeConfig.planHash, rows = [[host, 1, 1], [guest, 0, 2]];
  assert.equal(step(host, 'lategame', finalReport(hashValue, rows)), true);
  assert.equal(step(guest, 'lategame', finalReport(hashValue, rows)), true);
  const { matchId } = host.job;
  const started = store.lateGameMatch(matchId);
  store.db.prepare('UPDATE lategame_matches SET started_at = ? WHERE match_id = ?').run(started.startedAt - 120000, matchId);
  step(host, 'ended');
  assert.equal(store.lateGameMatch(matchId).status, 'settled');
  assert.equal(store.lateGameStanding(host.account.accountId, 'solo').hype, scoreResult({ placement: 1, eliminations: 1, entrants: 2 }).earned);
  assert.equal(store.lateGameStanding(host.account.accountId, 'solo').wins, 1);
  assert.equal(store.arenaStanding(host.account.accountId).hype, 0);
  assert.equal(store.lateGameHistory(host.account.accountId, 'solo')[0].kills, 1);
  assert.equal(store.lateGameLeaderboard('solo')[0].accountId, host.account.accountId);
  advance(1000);
  assert.equal(coordinator.active.size, 0);
});
test('a contradiction pays nobody and reaches moderation', t => {
  const { store, player, queue, step, startOf, begin, disputes } = world(t);
  const { host, guests: [guest] } = begin([queue(player()), queue(player())]);
  const hashValue = startOf(host).nativeConfig.planHash, { matchId } = host.job;
  store.db.prepare('UPDATE lategame_matches SET started_at = started_at - 120000 WHERE match_id = ?').run(matchId);
  step(host, 'lategame', finalReport(hashValue, [[host, 1, 1], [guest, 0, 2]]));
  step(guest, 'lategame', finalReport(hashValue, [[host, 0, 2], [guest, 1, 1]]));
  step(host, 'ended');
  assert.equal(store.lateGameMatch(matchId).status, 'disputed');
  assert.equal(store.lateGameStanding(host.account.accountId, 'solo').hype, 0);
  assert.deepEqual(disputes.map(dispute => dispute.reason), ['contradiction']);
});
test('a match cancelled before its end costs and pays nothing', t => {
  const { coordinator, store, player, queue, startOf, begin } = world(t);
  const { host } = begin([queue(player()), queue(player())]);
  assert.ok(startOf(host));
  const { matchId } = host.job;
  coordinator.cancel(host.job, 'Le host est parti.');
  assert.equal(store.lateGameMatch(matchId).status, 'aborted');
  assert.equal(store.lateGameStanding(host.account.accountId, 'solo').matches, 0);
});
test('an outsider’s report is ignored, and a report before the start too', t => {
  const { store, player, queue, step, startOf, begin } = world(t);
  const { host, guests: [guest] } = begin([queue(player()), queue(player())]);
  const hashValue = startOf(host).nativeConfig.planHash;
  const outsider = queue(player());
  assert.equal(step(outsider, 'lategame', finalReport(hashValue, [[guest, 0, 1]])), false);
  assert.equal(store.lateGameReports(host.job.matchId).size, 0);
});
test('Duo host receives each profile level by account, guests receive no roster levels', t => {
  const levels = new Map();
  const { player, queue, startOf, advance } = world(t, { profiles: {
    get: account => ({ data: { athena: { ...athena, stats: { attributes: {
      ...athena.stats.attributes, level: levels.get(account.accountId) } } } } }), forget() {}
  } });
  const entries = [1, 137, 200, undefined].map(level => {
    const entry = player();
    levels.set(entry.account.accountId, level);
    return queue(entry, DUO);
  });
  advance(40);
  const config = startOf(entries.find(entry => entry.job.isHost)).nativeConfig;
  const lines = lateGameLines(config);
  assert.equal(lines.filter(line => line.startsWith('level ')).length, 3);
  for (const [id, level] of levels) if (level) assert.ok(lines.includes(`level ${id} ${level}`));
  for (const entry of entries.filter(entry => !entry.job.isHost))
    assert.ok(!JSON.stringify(startOf(entry).nativeConfig.lategame).includes('seasonLevel'));
});
test('a lobby party in the duo queue is seated together', t => {
  const { player, queue, startOf, advance } = world(t);
  const friends = [queue(player(undefined, 'friends'), DUO), queue(player(undefined, 'friends'), DUO)];
  const others = [queue(player(), DUO), queue(player(), DUO)];
  advance(40);
  const host = [...friends, ...others].find(entry => entry.job.isHost);
  const { players: seats } = startOf(host).nativeConfig.lategame;
  const teamOf = entry => seats.find(seat => seat.accountId === entry.account.accountId).team;
  assert.equal(teamOf(friends[0]), teamOf(friends[1]));
  assert.ok(new Set(seats.map(seat => seat.team)).size >= 2);
  assert.equal(startOf(host).mode, 'lategame_duo');
});
test('one party alone in the duo queue waits for a second team', t => {
  const { player, queue, startOf, advance } = world(t);
  const friends = [queue(player(undefined, 'friends'), DUO), queue(player(undefined, 'friends'), DUO)];
  advance(40);
  assert.ok(friends.every(entry => startOf(entry) === undefined && entry.job.state === 'queued'));
  // Two teams, but not two teams of two: still waiting.
  const newcomer = queue(player(), DUO);
  advance(1);
  assert.equal(startOf(newcomer), undefined);
  const fourth = queue(player(), DUO);
  advance(1);
  assert.ok(startOf(newcomer) && startOf(fourth));
  const host = [...friends, newcomer, fourth].find(entry => entry.job.isHost);
  assert.equal(startOf(host).nativeConfig.lategame.players.length, 4);
});
test('the migration to schema 12 keeps the Arena’s standings', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-lategame-')), file = path.join(dir, 'test.db');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let store = new AccountStore(file);
  const { accountId } = store.register({ username: 'Keeper', invite: store.createInvite(), passwordHash: 'test' });
  store.db.prepare('INSERT INTO arena_standings (account_id, hype, updated_at) VALUES (?, 700, ?)').run(accountId, new Date().toISOString());
  store.db.exec('DROP TABLE lategame_reports; DROP TABLE lategame_matches; DROP TABLE lategame_standings; PRAGMA user_version = 11');
  store.close();
  store = new AccountStore(file);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 20);
  assert.equal(store.arenaStanding(accountId).hype, 700);
  assert.equal(store.lateGameStanding(accountId, 'solo').hype, 0);
  store.close();
});

// ---- the ranked event every client's Arena HUD and loading screen read
test('the client library names the lobby\'s ranked events for the Arena and LateGame playlists', () => {
  const arenaLobby = require('../Tools/Lobby/arena');
  const native = fs.readFileSync(path.join(__dirname, '../Tools/Match/NativeMacMatch.cpp'), 'utf8');
  const events = [[arenaLobby.PLAYLIST, arenaLobby.EVENT_ID, arenaLobby.windowId(1), 'Arena_S13'],
    ...Object.entries(lobby.FORMATS).map(([format, info]) => [info.playlist, info.event, lobby.windowId(format, 1), info.group])];
  for (const [playlist, event, window, group] of events)
    assert.ok(native.includes(`{u"${playlist}", GameString(u"${event}"), GameString(u"${window}"), GameString(u"${group}")}`), playlist);
  // The league loading screen is redirected for exactly the LateGame playlists.
  for (const info of Object.values(lobby.FORMATS)) assert.ok(native.includes(`Name(u"${info.playlist}")`), info.playlist);
});

// ---- the results anti-cheat: what the host can no longer get away with (2026-11-07)
const { hostSanction, partialTable } = require('../Server/Multiplayer/lategame-scoring');
const { embed } = require('../Server/Multiplayer/anti-cheat');
const duel = [{ accountId: id(1), team: 0 }, { accountId: id(2), team: 1 }];
const play = (options = {}) => reconcile({ format: 'solo', roster: duel, hostId: id(1), planHash: hash, elapsedMs: 120000, settings, ...options });
const view = (rows, final = false) => report(rows, { final });
const pointsOf = (outcome, index) => outcome.results.find(result => result.accountId === id(index));

test('a kill pays when the victim’s own game saw its elimination', () => {
  const outcome = play({ reports: new Map([[id(1), report([[id(1), 1, 1], [id(2), 0, 2]])], [id(2), view([[id(1), 1, 0], [id(2), 0, 2]])]]) });
  assert.equal(outcome.status, 'settled');
  assert.deepEqual([pointsOf(outcome, 1).kills, pointsOf(outcome, 1).earned], [1, 80]);
  assert.deepEqual(outcome.flags, []);
});
test('a guest who left alive is no kill: the claimed kill is taken back and the win is a forfeit', () => {
  const outcome = play({ reports: new Map([[id(1), report([[id(1), 1, 1], [id(2), 0, 2]])], [id(2), view([[id(1), 0, 0], [id(2), 0, 0]])]]),
    departures: new Map([[id(2), { at: 100000, cause: 'quit' }]]) });
  assert.equal(outcome.status, 'settled');
  assert.deepEqual([pointsOf(outcome, 1).kills, pointsOf(outcome, 1).placementPoints, pointsOf(outcome, 1).forfeit], [0, 60, true]);
  assert.ok(outcome.flags.includes('unconfirmed_kills') && outcome.flags.includes('forfeit_win'));
});
test('someone eliminated who quits at once is confirmed by another guest who saw it placed in time', () => {
  const threeRoster = [...duel, { accountId: id(3), team: 2 }];
  const final = report([[id(1), 2, 1], [id(2), 0, 3], [id(3), 0, 2]]);
  const quick = { reporterId: id(2), report: view([[id(1), 0, 0], [id(2), 0, 0], [id(3), 0, 0]]), at: 40000 };
  const seen = { reporterId: id(3), report: view([[id(1), 1, 0], [id(2), 0, 3], [id(3), 0, 0]]), at: 45000 };
  const base = { roster: threeRoster, reports: new Map([[id(1), final], [id(2), quick.report], [id(3), report([[id(1), 2, 1], [id(2), 0, 3], [id(3), 0, 2]])]]),
    departures: new Map([[id(2), { at: 50000, cause: 'quit' }]]) };
  assert.equal(pointsOf(play({ ...base, log: [quick, seen] }), 1).kills, 2);
  // The victim said it was alive after that view: the other guest's word is not enough, that kill is taken back.
  const alive = { reporterId: id(2), report: view([[id(1), 0, 0], [id(2), 0, 0], [id(3), 0, 0]]), at: 46000 };
  const outcome = play({ ...base, log: [quick, seen, alive] });
  assert.deepEqual([pointsOf(outcome, 1).kills, outcome.flags.includes('unconfirmed_kills')], [1, true]);
});
test('a host that quits mid-match still has what was played settled: the opponent still in wins', () => {
  const reports = new Map([[id(1), view([[id(1), 0, 0], [id(2), 0, 0]])], [id(2), view([[id(1), 0, 0], [id(2), 0, 0]])]]);
  const outcome = play({ reports, hostLeftAt: 100000, elapsedMs: 100000 });
  assert.equal(outcome.status, 'settled');
  assert.deepEqual([pointsOf(outcome, 2).placement, pointsOf(outcome, 2).earned, pointsOf(outcome, 1).placement], [1, 60, 2]);
  assert.ok(outcome.flags.includes('host_left') && outcome.flags.includes('forfeit_win'));
  // Quitting at once gives nothing away: the win is withheld, the match is still counted.
  const early = play({ reports, hostLeftAt: 40000, elapsedMs: 40000 });
  assert.deepEqual([pointsOf(early, 2).placementPoints, early.flags.includes('forfeit_too_early')], [0, true]);
  assert.deepEqual([pointsOf(outcome, 2).vbucks, pointsOf(early, 2).vbucks], [{ kills: 0, victory: true }, { kills: 0, victory: false }], 'a withheld win pays no V-Bucks');
  // Without the end and without the host leaving, nothing is decided.
  assert.equal(play({ reports }).reason, 'match_not_finished');
});
test('a host eliminated before quitting keeps the places it gave; whoever was still in shares the best place left', () => {
  const three = [...duel, { accountId: id(3), team: 2 }];
  const hostView = view([[id(1), 0, 3], [id(2), 1, 0], [id(3), 0, 0]]);
  const outcome = reconcile({ format: 'solo', roster: three, hostId: id(1), planHash: hash, elapsedMs: 150000, settings, hostLeftAt: 150000,
    reports: new Map([[id(1), hostView], [id(2), view([[id(1), 0, 3], [id(2), 1, 0], [id(3), 0, 0]])]]) });
  assert.equal(outcome.status, 'settled');
  assert.deepEqual(three.map(player => outcome.results.find(result => result.accountId === player.accountId).placement), [3, 2, 2]);
  assert.equal(pointsOf(outcome, 2).kills, 1);
  // Places the host gave must sit behind every team still in.
  assert.equal(partialTable(view([[id(1), 0, 2], [id(2), 0, 0], [id(3), 0, 0]]), three, () => Infinity), null);
});
test('one objector against several confirming guests is outvoted; alone against the host it disputes', () => {
  const four = [...duel, { accountId: id(3), team: 2 }, { accountId: id(4), team: 3 }];
  const rows = [[id(1), 2, 1], [id(2), 0, 2], [id(3), 0, 3], [id(4), 0, 4]];
  const lie = report([[id(1), 0, 1], [id(2), 0, 2], [id(3), 0, 3], [id(4), 0, 4]]);
  const outcome = reconcile({ format: 'solo', roster: four, hostId: id(1), planHash: hash, elapsedMs: 120000, settings,
    reports: new Map([[id(1), report(rows)], [id(2), report(rows)], [id(3), report(rows)], [id(4), lie]]) });
  assert.equal(outcome.status, 'settled');
  assert.ok(outcome.flags.includes('outvoted_witness'));
  assert.deepEqual(outcome.evidence.objectors, [id(4)]);
  assert.equal(play({ reports: new Map([[id(1), report([[id(1), 1, 1], [id(2), 0, 2]])], [id(2), report([[id(1), 0, 2], [id(2), 1, 1]])]]) }).reason, 'contradiction');
});
test('a kill before anyone could land disputes the match', () => {
  const reports = new Map([[id(1), report([[id(1), 1, 1], [id(2), 0, 2]])], [id(2), view([[id(1), 1, 0], [id(2), 0, 2]])]]);
  const outcome = play({ reports, log: [{ reporterId: id(2), report: reports.get(id(2)), at: 2000 }] });
  assert.deepEqual([outcome.status, outcome.reason, outcome.reporter], ['disputed', 'kill_before_landing', id(2)]);
});
test('opponents on one network are flagged, or paid nothing when the settings say so', () => {
  const sameNetwork = duel.map(player => ({ ...player, network: 'abcdef0123456789' }));
  const reports = new Map([[id(1), report([[id(1), 1, 1], [id(2), 0, 2]])], [id(2), view([[id(1), 1, 0], [id(2), 0, 2]])]]);
  assert.ok(play({ roster: sameNetwork, reports }).flags.includes('shared_network'));
  assert.equal(play({ roster: sameNetwork, reports, settings: { ...settings, scoring: { ...settings.scoring, sharedNetwork: 'void' } } }).reason, 'shared_network');
});
test('a host removed from hosting earns nothing of its own; its guests still do', () => {
  const outcome = play({ hostBlocked: true, reports: new Map([[id(1), report([[id(1), 0, 2], [id(2), 1, 1]])], [id(2), report([[id(1), 0, 2], [id(2), 1, 1]])]]) });
  assert.deepEqual([pointsOf(outcome, 1).earned, pointsOf(outcome, 2).earned], [0, 80]);
});
test('hosting is taken away only after several distinct accusers, or repeated impossible tables', () => {
  assert.equal(hostSanction({ accusers: new Set([id(2)]), impossibleTables: 2 }, settings), null);
  assert.equal(hostSanction({ accusers: new Set([id(2), id(3)]), impossibleTables: 0 }, settings), 'contradicted');
  assert.equal(hostSanction({ accusers: new Set(), impossibleTables: 3 }, settings), 'impossible_tables');
});
test('the shipped anti-cheat settings are valid, and nonsense in them disables only LateGame', () => {
  assert.deepEqual(settingsProblems(settings), []);
  assert.ok(settingsProblems({ ...settings, scoring: { ...settings.scoring, sharedNetwork: 'maybe' } }).length);
  assert.ok(settingsProblems({ ...settings, scoring: { ...settings.scoring, hostSanction: { accusers: 1 } } }).length);
});

test('seven same-day forfeits with the same players all award placement Hype and a paid win', t => {
  const { coordinator, store, player, queue, step, startOf, begin } = world(t);
  const first = player(), second = player();
  for (let round = 0; round < 7; round++) {
    first.events.length = second.events.length = 0;
    const { host, guests: [guest] } = begin([queue(first), queue(second)]);
    const hashValue = startOf(host).nativeConfig.planHash, { matchId } = host.job;
    store.db.prepare('UPDATE lategame_matches SET started_at = started_at - 120000 WHERE match_id = ?').run(matchId);
    assert.equal(step(guest, 'lategame', finalReport(hashValue, [[host, 0, 0], [guest, 0, 0]], { final: false })), true);
    coordinator.cancel(guest.job, 'Le relais réseau de la partie a été coupé.');
    assert.equal(store.lateGameDepartures(matchId).get(guest.account.accountId).cause, 'error');
    step(host, 'lategame', finalReport(hashValue, [[host, 1, 1], [guest, 0, 2]]));
    step(host, 'ended');
    const match = store.lateGameMatch(matchId);
    assert.equal(match.status, 'settled');
    assert.ok(match.flags.includes('unconfirmed_kills') && match.flags.includes('forfeit_win'));
    const winner = match.results.find(result => result.accountId === host.account.accountId);
    assert.equal(winner.placementPoints, 60);
    assert.deepEqual(winner.vbucks, { kills: 0, victory: true });
    const standing = store.lateGameStanding(host.account.accountId, 'solo');
    assert.equal(standing.eliminations, 0);
    assert.equal(standing.hype, standing.wins * 60);
  }
});
test('a host quitting mid-match pays the guest still in, and the moderation channel hears of it', t => {
  const { coordinator, store, player, queue, step, startOf, begin, moderation } = world(t);
  const { host, guests: [guest] } = begin([queue(player()), queue(player())]);
  const hashValue = startOf(host).nativeConfig.planHash, { matchId } = host.job;
  store.db.prepare('UPDATE lategame_matches SET started_at = started_at - 120000 WHERE match_id = ?').run(matchId);
  step(host, 'lategame', finalReport(hashValue, [[host, 0, 0], [guest, 0, 0]], { final: false }));
  step(guest, 'lategame', finalReport(hashValue, [[host, 0, 0], [guest, 0, 0]], { final: false }));
  coordinator.cancel(host.job, 'Le host est parti.');
  const match = store.lateGameMatch(matchId);
  assert.equal(match.status, 'settled');
  assert.equal(store.lateGameStanding(guest.account.accountId, 'solo').wins, 1);
  assert.equal(store.lateGameStanding(host.account.accountId, 'solo').wins, 0);
  assert.deepEqual(moderation.map(event => event.event), ['flagged']);
  assert.ok(moderation[0].flags.includes('host_left'));
});
test('the store logs every view, keeps departures, and an admin revert takes back exactly what a match moved', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-lategame-')), store = new AccountStore(path.join(dir, 'test.db'));
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const [a, b] = ['Alpha', 'Bravo'].map(username => store.register({ username, invite: store.createInvite(), passwordHash: 'test' }).accountId);
  const matchId = 'a'.repeat(32);
  store.startLateGameMatch({ matchId, format: 'solo', hostId: a, planHash: hash, seed: 's', roster: [{ accountId: a, team: 0, network: 'n1' }, { accountId: b, team: 1 }] });
  store.recordLateGameReport(matchId, b, view([[a, 1, 0], [b, 0, 2]]));
  store.recordLateGameReport(matchId, b, view([[a, 1, 0], [b, 0, 2]]));
  assert.equal(store.lateGameReportLog(matchId).length, 2);
  assert.equal(store.recordLateGameDeparture(matchId, b, 'quit'), true);
  assert.equal(store.recordLateGameDeparture(matchId, b, 'error'), false);
  assert.equal(store.lateGameMatch(matchId).roster[0].network, 'n1');
  store.closeLateGameMatch(matchId, { status: 'settled', flags: ['forfeit_win'], evidence: { mode: 'final' },
    results: [{ accountId: a, placement: 1, kills: 1, earned: 80 }, { accountId: b, placement: 2, kills: 0, earned: 0 }] });
  assert.equal(store.lateGameStanding(a, 'solo').hype, 80);
  assert.deepEqual(store.lateGameMatch(matchId).flags, ['forfeit_win']);
  assert.equal(store.revertLateGameMatch(matchId).length, 2);
  assert.equal(store.revertLateGameMatch(matchId), null);
  assert.deepEqual([store.lateGameStanding(a, 'solo').hype, store.lateGameStanding(a, 'solo').wins, store.lateGameStanding(a, 'solo').matches], [0, 0, 0]);
  assert.equal(store.lateGameHistory(a, 'solo').length, 0);
  assert.equal(store.adjustLateGameHype(b, 'solo', 120, 'test'), 120);
  assert.equal(store.adjustLateGameHype(b, 'solo', -500, 'test'), 0);
  assert.equal(store.findLateGameMatch('aaaaaa').matchId, matchId);
  assert.throws(() => store.findLateGameMatch('bbbbbb'), /introuvable/);
});
test('disputes count against a host by distinct accusers and impossible tables, over the sanction window', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-lategame-')), store = new AccountStore(path.join(dir, 'test.db'));
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const [host, b, c] = ['Hosty', 'Bravo', 'Charlie'].map(username => store.register({ username, invite: store.createInvite(), passwordHash: 'test' }).accountId);
  for (const [index, guest] of [b, c, b].entries()) {
    const matchId = String(index + 1).repeat(32);
    store.startLateGameMatch({ matchId, format: 'solo', hostId: host, planHash: hash, seed: 's', roster: [{ accountId: host, team: 0 }, { accountId: guest, team: 1 }] });
    store.closeLateGameMatch(matchId, { status: 'disputed', reason: 'contradiction', reporter: guest, objectors: [guest] });
  }
  const tally = store.lateGameDisputesAgainst(host, 0);
  assert.deepEqual([[...tally.accusers].sort(), tally.impossibleTables], [[b, c].sort(), 0]);
  assert.equal(hostSanction(tally, settings), 'contradicted');
  store.setHostingById(host, false);
  assert.ok(store.hostingBlocked([host]).has(host));
});
test('LateGame moderation events reach the outbox and read well on Discord', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-lategame-')), store = new AccountStore(path.join(dir, 'test.db'));
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.queueModeration('lategame', { event: 'disputed', matchId: 'a'.repeat(32), format: 'solo', reason: 'contradiction', hostName: 'Hosty', reporterName: 'Bravo',
    players: [{ name: 'Hosty' }, { name: 'Bravo' }] });
  const [pending] = store.pendingModeration();
  const card = embed(pending.kind, pending.payload);
  assert.match(card.title, /contesté/);
  assert.ok(card.fields.some(field => /contredit/.test(field.value)));
  assert.match(embed('lategame', { event: 'host_blocked', why: 'contradicted', time: Date.now() }).footer.text, /hosting/);
});
test('the migration to schema 13 keeps LateGame matches and gives them empty flags', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-lategame-')), file = path.join(dir, 'test.db');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let store = new AccountStore(file);
  const [a, b] = ['Alpha', 'Bravo'].map(username => store.register({ username, invite: store.createInvite(), passwordHash: 'test' }).accountId);
  store.startLateGameMatch({ matchId: 'c'.repeat(32), format: 'solo', hostId: a, planHash: hash, seed: 's', roster: [{ accountId: a, team: 0 }, { accountId: b, team: 1 }] });
  store.db.exec(`DROP TABLE lategame_report_log; DROP TABLE lategame_departures; DROP TABLE lategame_adjustments;
    ALTER TABLE lategame_matches DROP COLUMN flags; ALTER TABLE lategame_matches DROP COLUMN evidence; ALTER TABLE lategame_matches DROP COLUMN reverted_at;
    PRAGMA user_version = 12`);
  store.close();
  store = new AccountStore(file);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 20);
  assert.deepEqual(store.lateGameMatch('c'.repeat(32)).flags, []);
  store.queueModeration('lategame', { event: 'flagged' });
  store.close();
});

test('the migration to schema 16 keeps LateGame Trio’s rows and their reports, and accepts Duo', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-lategame-')), file = path.join(dir, 'test.db');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let store = new AccountStore(file);
  const [a, b] = ['Alpha', 'Bravo'].map(username => store.register({ username, invite: store.createInvite(), passwordHash: 'test' }).accountId);
  // Back to schema 15: the three tables as they were, accepting only Solo and Trio.
  store.db.exec('PRAGMA foreign_keys = OFF');
  for (const table of ['lategame_standings', 'lategame_matches', 'lategame_adjustments']) {
    const { sql } = store.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    const indexes = store.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table);
    store.db.exec(`${sql.replace("'solo', 'duo', 'trio'", "'solo', 'trio'").replace(table, `${table}_old`)}; DROP TABLE ${table}; ALTER TABLE ${table}_old RENAME TO ${table};`);
    for (const index of indexes) store.db.exec(index.sql);
  }
  store.db.exec('PRAGMA foreign_keys = ON; PRAGMA user_version = 15');
  assert.throws(() => store.db.prepare("INSERT INTO lategame_adjustments (account_id, format, points, reason, created_at) VALUES (?, 'duo', 1, 'x', 0)").run(a), /CHECK/);
  store.db.prepare(`INSERT INTO lategame_matches (match_id, format, host_id, plan_hash, seed, roster, roster_key, started_at) VALUES (?, 'trio', ?, ?, 's', ?, 'k', 0)`)
    .run('d'.repeat(32), a, hash, JSON.stringify([{ accountId: a, team: 0 }, { accountId: b, team: 1 }]));
  store.db.prepare("INSERT INTO lategame_reports (match_id, reporter_id, report, received_at) VALUES (?, ?, '{}', 0)").run('d'.repeat(32), a);
  store.db.prepare("INSERT INTO lategame_departures (match_id, account_id, left_at, cause) VALUES (?, ?, 0, 'quit')").run('d'.repeat(32), b);
  store.db.prepare("INSERT INTO lategame_standings (account_id, format, hype, updated_at) VALUES (?, 'trio', 900, 'x')").run(a);
  store.close();
  store = new AccountStore(file);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 20);
  assert.equal(store.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(store.lateGameMatch('d'.repeat(32)).format, 'trio');
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM lategame_reports').get().n, 1);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM lategame_departures').get().n, 1);
  assert.equal(store.db.prepare("SELECT hype FROM lategame_standings WHERE format = 'trio'").get().hype, 900);
  assert.deepEqual(store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'lategame_matches' AND sql IS NOT NULL ORDER BY name").all().map(row => row.name),
    ['lategame_matches_host', 'lategame_matches_roster']);
  assert.equal(store.adjustLateGameHype(a, 'duo', 300, 'test'), 300);
  assert.deepEqual(store.lateGameHype(a), { solo: 0, duo: 300 });
  const board = store.launcherLeaderboard(a);
  assert.deepEqual(Object.keys(board).sort(), ['duo', 'solo', 'trio']);
  assert.equal(board.duo[0].hype, 300);
  assert.equal(board.trio, board.duo);
  // A Trio match's reports still go with it.
  store.db.prepare('DELETE FROM lategame_matches WHERE match_id = ?').run('d'.repeat(32));
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM lategame_reports').get().n, 0);
  store.close();
});

// ---- a SaturnFN match server (Linux, dedicated) is the service's own: its table needs no guest's word (2026-12-04)
const server = id(99);
const serverTable = (rows, extra) => report(rows, extra);
const onServer = (options = {}) => reconcile({ format: 'solo', roster, hostId: server, planHash: hash, elapsedMs: 120000, settings, trustedHost: true, ...options });
test('a match server’s table alone settles its match, kills included', () => {
  const eliminations = [{ reporterId: server, report: serverTable([[id(1), 1, 0], [id(2), 0, 0], [id(3), 0, 3]], { final: false }), at: 50000 },
    { reporterId: server, report: serverTable(table), at: 90000 }];
  const outcome = onServer({ reports: new Map([[server, serverTable(table)]]), log: eliminations,
    departures: new Map([[id(3), { at: 60000, cause: 'quit' }], [id(2), { at: 95000, cause: 'quit' }]]) });
  assert.equal(outcome.status, 'settled');
  assert.deepEqual(roster.map(player => outcome.results.find(result => result.accountId === player.accountId).placement), [1, 2, 3]);
  assert.equal(outcome.results.find(result => result.accountId === id(1)).kills, 2);
  assert.deepEqual(outcome.flags, []);
  // The same table from a player's host still needs a witness.
  assert.equal(settle([[id(1), report(table)]]).reason, 'no_witness');
});
test('a guest’s objection against a match server goes to moderation, the match is still settled', () => {
  const lie = report([[id(1), 0, 1], [id(2), 2, 2], [id(3), 0, 3]]);
  const outcome = onServer({ reports: new Map([[server, serverTable(table)], [id(2), lie]]) });
  assert.equal(outcome.status, 'settled');
  assert.ok(outcome.flags.includes('witness_objection'));
  assert.equal(outcome.results.find(result => result.accountId === id(1)).kills, 2);
});
test('on a match server, an opponent who left alive is still no elimination: the win is a forfeit', () => {
  const duelTable = [[id(1), 0, 1], [id(2), 0, 2]];
  const outcome = reconcile({ format: 'solo', roster: duel, hostId: server, planHash: hash, elapsedMs: 120000, settings, trustedHost: true,
    reports: new Map([[server, serverTable(duelTable)]]), log: [{ reporterId: server, report: serverTable(duelTable), at: 101000 }],
    departures: new Map([[id(2), { at: 100000, cause: 'quit' }]]) });
  assert.equal(outcome.status, 'settled');
  assert.ok(outcome.flags.includes('forfeit_win'));
});

test('a premature guest claim cannot cancel a dedicated result, an early server kill still blocks it', () => {
  const final = { reporterId: server, report: serverTable(table), at: 90000 };
  const reports = new Map([[server, final.report], [id(2), report(table)]]);
  const check = reporterId => onServer({ reports, log: [{ reporterId, report: report(table), at: 500 }, final] });
  assert.equal(check(id(2)).status, 'settled');
  assert.ok(check(id(2)).flags.includes('witness_objection'));
  assert.equal(check(server).reason, 'kill_before_landing');
});
