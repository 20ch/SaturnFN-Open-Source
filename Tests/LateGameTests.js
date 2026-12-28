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
const { scoreResult } = require('../Server/Multiplayer/lategame-scoring');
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
