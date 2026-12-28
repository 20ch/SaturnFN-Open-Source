'use strict';
// Solo, Duo and Squads: the VPS draws what used to be the host's chance (Server/Multiplayer/br-plan.js), the Mac adapter writes it
// for the native host (Tools/Match/native-config.js) and the reward caps use the plan's exact bot count (fair-play.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildBattleRoyalePlan, planProblems, planHash, RADII } = require('../Server/Multiplayer/br-plan');
const { plausibleRewards } = require('../Server/Multiplayer/fair-play');
const { buildMatchConfig } = require('../Server/Multiplayer/match-config');
const { nativeArguments, configurationFiles, battleRoyaleLines } = require('../Tools/Match/native-config');
const settings = require('../Server/Multiplayer/lategame-settings.json');

const SKIN = 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor';
const profile = { stats: { attributes: { favorite_character: SKIN } }, items: { [SKIN]: { templateId: SKIN, attributes: {} } } };

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-br-plan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the same match and seed always draw the same plan; another seed draws another', () => {
  const one = buildBattleRoyalePlan({ mode: 'solo', matchId: 'm', humans: 1, seed: '0123456789abcdef' });
  assert.deepEqual(one, buildBattleRoyalePlan({ mode: 'solo', matchId: 'm', humans: 1, seed: '0123456789abcdef' }));
  assert.notEqual(planHash(one), planHash(buildBattleRoyalePlan({ mode: 'solo', matchId: 'm', humans: 1, seed: 'fedcba9876543210' })));
  assert.deepEqual(planProblems(one), []);
  assert.equal(one.bots, 50);
});

test('every planned circle fits in the one before it and starts over the island', () => {
  for (let index = 0; index < 50; index++) {
    const plan = buildBattleRoyalePlan({ mode: 'squad', matchId: `m${index}`, humans: 4 });
    const centers = plan.storm.centers;
    assert.equal(centers.length, RADII.length);
    const xs = settings.storm.landPoints.map(point => point.x), ys = settings.storm.landPoints.map(point => point.y);
    assert.ok(centers[0].x >= Math.min(...xs) && centers[0].x <= Math.max(...xs) && centers[0].y >= Math.min(...ys) && centers[0].y <= Math.max(...ys));
    for (let phase = 1; phase < centers.length; phase++)
      assert.ok(Math.hypot(centers[phase].x - centers[phase - 1].x, centers[phase].y - centers[phase - 1].y) <= RADII[phase - 1] - RADII[phase] + 1);
    assert.ok(plan.bus.heading >= 0 && plan.bus.heading < 360 && Math.abs(plan.bus.offset) <= 0.25);
  }
});

test('a full lobby leaves room for the humans, and only Battle Royale modes get a plan', () => {
  assert.equal(buildBattleRoyalePlan({ mode: 'duo', matchId: 'm', humans: 16, bots: 99 }).bots, 84);
  for (const mode of ['arena', 'lategame_solo']) assert.throws(() => buildBattleRoyalePlan({ mode, matchId: 'm', humans: 2 }), /invalide/);
  assert.throws(() => buildBattleRoyalePlan({ mode: 'solo', matchId: 'm', humans: 1, seed: 'XYZ' }), /invalide/);
});

test('rewards are capped by the bots the plan spawned, not by the old default', () => {
  const elapsedMs = 60 * 60000;
  assert.equal(plausibleRewards({ kills: 30, victory: false }, { elapsedMs, humans: 1 }).kills, 15);
  assert.equal(plausibleRewards({ kills: 30, victory: false }, { elapsedMs, humans: 1, bots: 5 }).kills, 5);
  assert.deepEqual(plausibleRewards({ kills: 6, victory: false }, { elapsedMs, humans: 1, bots: 5 }).flags, ['kills_over_players']);
});

test('the Mac adapter writes the plan for the native host with its bot count, and removes it after the match', t => {
  const dir = folder(t);
  const plan = buildBattleRoyalePlan({ mode: 'solo', matchId: 'm', humans: 1, seed: '0123456789abcdef', bots: 7 });
  const config = { ...buildMatchConfig('solo', profile, {}, ['1'.repeat(32)]), br: plan, brPlanHash: planHash(plan) };
  const args = nativeArguments(config, 'solo', 42, { folder: dir });
  assert.equal(args[args.indexOf('--bots') + 1], '7');
  const file = args[args.indexOf('--br-plan') + 1];
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.deepEqual(lines, battleRoyaleLines(config));
  assert.deepEqual(lines.slice(0, 4), ['brplan 1', `hash ${planHash(plan)}`, 'seed 0123456789abcdef', 'bots 7']);
  assert.equal(lines.filter(line => line.startsWith('center ')).length, RADII.length);
  assert.match(lines.at(-1), /^bus \d+(\.\d)? -?\d(\.\d+)?$/);
  assert.ok(configurationFiles(config).includes('br-plan.txt'));
});

test('the Mac adapter refuses a malformed or misplaced plan before writing anything', t => {
  const dir = folder(t);
  const base = () => {
    const plan = buildBattleRoyalePlan({ mode: 'solo', matchId: 'm', humans: 1, seed: '0123456789abcdef' });
    return { ...buildMatchConfig('solo', profile, {}, ['1'.repeat(32)]), br: plan, brPlanHash: planHash(plan) };
  };
  const cases = [
    config => { config.br.seed = '0123'; }, config => { config.br.bots = 100; }, config => { config.br.mode = 'duo'; },
    config => { config.brPlanHash = 'x'; }, config => { config.br.storm.centers[2].phase = 9; }, config => { config.br.storm.centers[0].x = 1.5; },
    config => { config.br.storm.centers = []; }, config => { config.br.bus.heading = 360; }, config => { config.br.bus.offset = 0.6; },
    config => { config.br.bus = null; },
  ];
  for (const change of cases) {
    const config = base(); change(config);
    assert.throws(() => nativeArguments(config, 'solo', 42, { folder: dir }), /Configuration de partie/);
    assert.equal(fs.existsSync(path.join(dir, 'br-plan.txt')), false);
  }
  const arena = buildMatchConfig('arena', profile, {}, ['1'.repeat(32)]);
  assert.throws(() => nativeArguments({ ...arena, br: base().br, brPlanHash: base().brPlanHash }, 'arena', 42, { folder: dir }), /Configuration de partie/);
});
