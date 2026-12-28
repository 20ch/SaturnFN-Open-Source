'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { parseArguments, hostArguments } = require('../Tools/Match/start');
const { canReuseMatchClient } = require('../Tools/Lobby/launch');

function profile() {
  return { athena: { items: {
    'AthenaCharacter:CID_Selected': { templateId: 'AthenaCharacter:CID_Selected' },
    'AthenaPickaxe:Pickaxe_Selected': { templateId: 'AthenaPickaxe:Pickaxe_Selected' },
  }, stats: { attributes: {
    favorite_character: 'AthenaCharacter:CID_Selected', favorite_pickaxe: 'AthenaPickaxe:Pickaxe_Selected',
    favorite_backpack: '', favorite_glider: '', favorite_skydivecontrail: '',
  } } } };
}

test('BR launcher accepts exactly solo, duo and squad, and keeps paths with spaces', () => {
  for (const mode of ['solo', 'duo', 'squad']) {
    const parsed = parseArguments([mode, '--build-root', '/tmp/Mac Build', '--dry-run']);
    assert.deepEqual(parsed, { mode, buildRoot: '/tmp/Mac Build', dryRun: true });
    const args = hostArguments(mode, profile(), 5479);
    assert.equal(args[args.indexOf('--playlist') + 1], mode);
    assert.equal(args[args.indexOf('--expected-pid') + 1], '5479');
  }
  for (const mode of ['creative', 'sandbox', 'Solo', '']) {
    assert.throws(() => parseArguments([mode]));
    assert.throws(() => hostArguments(mode, profile()));
  }
  assert.throws(() => parseArguments(['solo', '--build-root']));
  assert.throws(() => parseArguments(['solo', '--other']));
  assert.throws(() => hostArguments('solo', profile(), -1));
});

test('match uses owned locker selections and preserves empty cosmetic slots', () => {
  const args = hostArguments('duo', profile());
  assert.equal(args[args.indexOf('--character') + 1], 'CID_Selected');
  assert.equal(args[args.indexOf('--pickaxe') + 1], 'Pickaxe_Selected');
  assert.equal(args[args.indexOf('--backpack') + 1], '');
  const missing = profile(); delete missing.athena.items['AthenaCharacter:CID_Selected'];
  assert.throws(() => hostArguments('solo', missing), /Cosmétique invalide/);
  const wrong = profile(); wrong.athena.stats.attributes.favorite_character = 'AthenaPickaxe:Pickaxe_Selected';
  assert.throws(() => hostArguments('solo', wrong), /Cosmétique invalide/);
  const unset = profile(); unset.athena.stats.attributes.favorite_character = '';
  assert.throws(() => hostArguments('solo', unset), /Choisis un skin/);
});

test('bot population accepts zero and the player limit, rejects malformed counts before launch', () => {
  for (const bots of [0, 32, 99]) {
    assert.equal(parseArguments(['solo', '--bots', String(bots)]).bots, bots);
    const args = hostArguments('squad', profile(), undefined, bots);
    assert.equal(args[args.indexOf('--bots') + 1], String(bots));
  }
  for (const value of ['-1', '100', '2x', '1.5', '']) assert.throws(() => parseArguments(['solo', '--bots', value]));
  for (const value of [-1, 100, 1.5, NaN]) assert.throws(() => hostArguments('solo', profile(), undefined, value));
});

test('player bots draw random combos from player cosmetics only, never NPC or random entries', () => {
  const args = hostArguments('solo', profile());
  const index = args.indexOf('--bot-cosmetics');
  if (index < 0) return; // no cosmetic metadata extracted on this machine
  const lines = require('node:fs').readFileSync(args[index + 1], 'utf8').trim().split('\n');
  assert.ok(lines.length > 0);
  for (const line of lines) {
    const [member, asset] = line.split(' ');
    assert.ok(['Character', 'Backpack', 'Pickaxe', 'Glider', 'SkyDiveContrail'].includes(member));
    assert.match(asset, /^\/Game\/[A-Za-z0-9_/.-]+$/);
    assert.doesNotMatch(asset, /NPC|Henchman|_TBD_|CINE|VIP_|_Random\./i);
  }
  assert.equal(hostArguments('solo', profile(), undefined, 0).includes('--bot-cosmetics'), false);
});

test('an old running client cannot silently bypass the current Listen replacement', () => {
  assert.equal(canReuseMatchClient({ pid: 1 }, 'v2'), false);
  assert.equal(canReuseMatchClient({ experimentalMatch: false, libraryDigest: 'v2' }, 'v2'), false);
  assert.equal(canReuseMatchClient({ experimentalMatch: true, libraryDigest: 'v1' }, 'v2'), false);
  assert.equal(canReuseMatchClient({ experimentalMatch: true, libraryDigest: 'v2' }, 'v2'), true);
});

test('match transfers selected styles, pets, toys, sprays and emojis and rejects unowned styles', () => {
  const selected = profile();
  selected.athena.items['AthenaCharacter:CID_Selected'].attributes = { variants: [{ channel: 'Parts', active: 'Stage2', owned: ['Stage1', 'Stage2'] }] };
  const additions = ['AthenaPetCarrier:Pet_Test', 'AthenaToy:Toy_Test', 'AthenaSpray:SPID_Test', 'AthenaEmoji:Emoji_Test'];
  for (const template of additions) selected.athena.items[template] = { templateId: template };
  selected.athena.stats.attributes.favorite_backpack = additions[0];
  selected.athena.stats.attributes.favorite_dance = additions.slice(1);
  const args = hostArguments('solo', selected);
  assert.equal(args[args.indexOf('--cosmetic-variant') + 1], 'Character:Parts:Stage2');
  assert.equal(args[args.indexOf('--backpack') + 1], 'Pet_Test');
  const dances = args.flatMap((arg, index) => arg === '--dance' ? [args[index + 1]] : []);
  assert.deepEqual(dances, ['0:Toy_Test', '1:SPID_Test', '2:Emoji_Test']);
  // A picked colour is accepted but not passed to the host, which cannot set it yet.
  selected.athena.items['AthenaCharacter:CID_Selected'].attributes.variants.push({ channel: 'RichColor', active: 'RichColor.3F6666663CF5C28F3C23D70A3F800000', owned: ['RichColor'] });
  assert.deepEqual(hostArguments('solo', selected).filter(arg => arg.startsWith('Character:')), ['Character:Parts:Stage2']);
  selected.athena.items['AthenaCharacter:CID_Selected'].attributes.variants[0].active = 'Stage3';
  assert.throws(() => hostArguments('solo', selected), /Variante invalide/);
});

test('random locker choices become an owned item at match start, favorites first and never an NPC', () => {
  const random = profile(), items = random.athena.items;
  items['AthenaCharacter:CID_Owned'] = { templateId: 'AthenaCharacter:CID_Owned', attributes: { favorite: true, variants: [{ channel: 'Parts', active: 'Stage1', owned: ['Stage1', 'Stage2'] }] } };
  items['AthenaCharacter:CID_NPC_Athena_Commando_M_HenchmanBad'] = { templateId: 'AthenaCharacter:CID_NPC_Athena_Commando_M_HenchmanBad', attributes: { favorite: true } };
  Object.assign(random.athena.stats.attributes, { favorite_character: 'AthenaCharacter:CID_Random', favorite_glider: 'AthenaGlider:Glider_Random' });
  for (let i = 0; i < 20; i++) {
    const args = hostArguments('solo', random);
    assert.equal(args[args.indexOf('--character') + 1], 'CID_Owned');
    assert.equal(args[args.indexOf('--cosmetic-variant') + 1], 'Character:Parts:Stage1');
    assert.equal(args[args.indexOf('--glider') + 1], '');
  }
  items['AthenaCharacter:CID_Owned'].attributes.favorite = false;
  const picks = new Set(Array.from({ length: 40 }, () => { const args = hostArguments('solo', random); return args[args.indexOf('--character') + 1]; }));
  assert.deepEqual([...picks].sort(), ['CID_Owned', 'CID_Selected']);
  random.athena.stats.attributes.favorite_character = 'AthenaPickaxe:Pickaxe_Random';
  assert.throws(() => hostArguments('solo', random), /Cosmétique invalide/);
});

test('native CLI refuses unsupported modes and malformed inputs before attaching', () => {
  const binary = path.resolve(__dirname, '../Binaries/Mac/FortExternalServer');
  for (const args of [['--playlist', 'creative'], ['--playlist'], ['--expected-pid', '0'], ['--expected-pid', '5oops'], ['--character', 'CID_Invalid;command'], ['--bots'], ['--bots', '-1'], ['--bots', '100'], ['--bots', '2x']]) {
    const result = spawnSync(binary, args, { encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stderr);
  }
  const help = spawnSync(binary, ['--help'], { encoding: 'utf8' });
  assert.ifError(help.error);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /solo\|duo\|squad/);
});

test('the players’ host (make player) has no LateGame Arena or dedicated hosting, only the modes a player’s Mac hosts', () => {
  const binary = path.resolve(__dirname, '../Binaries/MacPlayer/FortExternalServer');
  for (const args of [['--playlist', 'lategame_solo'], ['--playlist', 'lategame_duo'], ['--lategame-plan', '/tmp/plan.txt'],
    ['--dedicated'], ['--preload', '/tmp/match.txt'], ['--csv-profile']]) {
    const result = spawnSync(binary, args, { encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
  }
  for (const playlist of ['solo', 'duo', 'squad', 'arena']) {
    const result = spawnSync(binary, ['--playlist', playlist, '--help'], { encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /dedicated|preload|lategame|anticheat/i);
  }
  // FortLateGame.cpp is not linked in: none of its logic, nor the plan reader, reaches the players' Macs.
  const symbols = spawnSync('/usr/bin/nm', [binary], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.ifError(symbols.error);
  // Mangled names, all present in the repository's full host (Binaries/Mac/FortExternalServer).
  for (const name of ['13FFortLateGame10StartStorm', '13FFortLateGame9TickSurge', '13FFortLateGame14GrantInventory', '13FFortLateGame10TakeReport',
    '13FFortLateGame12PreloadItems', '21FFortLateGameObserver', '12FortLateGame8ReadPlan', '15FGameServerHost19ApplyPreloadedMatch'])
    assert.equal(symbols.stdout.includes(name), false, name);
});

test('arena launcher always selects zero bots and rejects a positive bot override', () => {
  assert.equal(parseArguments(['arena']).bots, 0);
  assert.equal(parseArguments(['arena', '--bots', '0']).bots, 0);
  assert.throws(() => parseArguments(['arena', '--bots', '15']), /interdit tous les bots/);
  const args = hostArguments('arena', profile());
  assert.equal(args[args.indexOf('--bots') + 1], '0');
  assert.equal(args.includes('--bot-cosmetics'), false);
  assert.throws(() => hostArguments('arena', profile(), undefined, 1), /interdit tous les bots/);
});

test('native guest observers require the launcher-managed attached client and a nonzero PID', () => {
  const binary = path.resolve(__dirname, '../Binaries/Mac/FortExternalServer');
  for (const flags of [[], ['--attach'], ['--lobby-managed'], ['--attach', '--lobby-managed'],
    ['--attach', '--expected-pid', '42'], ['--lobby-managed', '--expected-pid', '42']]) {
    const result = spawnSync(binary, ['--anticheat-observer', ...flags], { encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /observers require --attach --lobby-managed --expected-pid PID/);
  }
  const help = spawnSync(binary, ['--anticheat-observer', '--attach', '--lobby-managed', '--expected-pid', '42', '--help'], { encoding: 'utf8' });
  assert.ifError(help.error);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--anticheat-observer/);
});

test('native CLI bounds coordinator reservations before attaching to Fortnite', () => {
  const binary = path.resolve(__dirname, '../Binaries/Mac/FortExternalServer');
  const ids = Array.from({ length: 17 }, (_, i) => i.toString(16).padStart(32, '0'));
  const run = args => spawnSync(binary, [...args, '--help'], { encoding: 'utf8' });
  for (const count of [1, 16]) {
    const result = run(ids.slice(0, count).flatMap(id => ['--reserved-player', id]));
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  }
  for (const args of [
    ['--reserved-player'], ['--reserved-player', 'invalid'], ['--reserved-player', 'A'.repeat(32)],
    ['--reserved-player', ids[0], '--reserved-player', ids[0]],
    ids.flatMap(id => ['--reserved-player', id]),
  ]) {
    const result = run(args);
    assert.ifError(result.error);
    assert.equal(result.status, 2, result.stderr);
  }
});
