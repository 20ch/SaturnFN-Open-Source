'use strict';
// Tools/Match/host.js: the match host the launcher starts when the SaturnFN server asks for a match.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { runHost, readTestMode, questsEvent } = require('../Tools/Match/host');
const { nativeArguments } = require('../Tools/Match/native-config');

const SKIN = 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor';
const loadout = { stats: { attributes: { favorite_character: SKIN, favorite_backpack: '', favorite_pickaxe: 'AthenaPickaxe:DefaultPickaxe',
  favorite_glider: '', favorite_skydivecontrail: '', favorite_dance: ['AthenaDance:EID_Floss', '', '', '', '', ''] } },
  items: { [SKIN]: { templateId: SKIN, attributes: { variants: [{ channel: 'Material', active: 'Mat2', owned: ['Mat1', 'Mat2'] }] } },
    'AthenaPickaxe:DefaultPickaxe': { templateId: 'AthenaPickaxe:DefaultPickaxe', attributes: {} },
    'AthenaDance:EID_Floss': { templateId: 'AthenaDance:EID_Floss', attributes: {} } } };

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturnfn-host-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** A FortExternalServer stand-in: its arguments, the lines it prints, its exit. */
function fakeHost() {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.killed = [];
  child.kill = signal => { child.killed.push(signal); setImmediate(() => child.emit('exit', null, signal)); };
  const spawnHost = args => { child.args = args; return child; };
  return { child, spawnHost, say: line => child.stdout.write(`${line}\n`) };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const relayGuest = (maxPlayers = 2) => ({ role: 'guest', host: '127.0.0.1', port: 41234, maxPlayers,
  relay: { url: 'wss://saturn.test/v1/matchmaking/relay', role: 'guest', peerId: 1 } });

function serverConfig(mode = 'solo') {
  return { schema: 1, mode, cosmetics: [
    { slot: 'character', id: 'CID_Server', path: '/Game/Athena/Items/Cosmetics/Characters/CID_Server.CID_Server', variants: [{ channel: 'Material', active: 'Mat2' }] },
    { slot: 'backpack', id: '', variants: [] }, { slot: 'pickaxe', id: 'Pickaxe_Server', variants: [] },
    { slot: 'glider', id: '', variants: [] }, { slot: 'contrail', id: '', variants: [] },
    { slot: 'dance2', id: 'EID_Server', variants: [] },
  ], botCosmetics: [{ member: 'Character', path: '/Game/Athena/Items/Cosmetics/Characters/CID_Bot.CID_Bot' }] };
}

test('packaged host uses only the server configuration, including the old launcher compatibility envelope', async t => {
  for (const legacy of [false, true]) {
    const dir = folder(t), host = fakeHost(), nativeConfig = serverConfig('duo'), events = [];
    nativeConfig.reservedPlayers = ['1'.repeat(32), '2'.repeat(32)];
    const payload = legacy ? { loadout: { ...loadout, nativeConfig } } : { nativeConfig };
    // No local metadata nor keys are available in this isolated engine root.
    const done = runHost({ mode: 'duo', ...payload }, { prebuilt: true, folder: dir, root: dir, emit: event => events.push(event),
      spawnHost: host.spawnHost, client: () => ({ pid: 42 }) });
    await tick();
    assert.equal(host.child.args[host.child.args.indexOf('--build-root') + 1], path.join(dir, 'Runtime'));
    assert.equal(host.child.args[host.child.args.indexOf('--character') + 1], 'CID_Server');
    assert.ok(host.child.args.includes('Character:Material:Mat2'));
    assert.ok(host.child.args.includes('2:EID_Server'));
    assert.deepEqual(host.child.args.flatMap((arg, index) => arg === '--reserved-player' ? [host.child.args[index + 1]] : []),
      nativeConfig.reservedPlayers);
    assert.equal(fs.readFileSync(path.join(dir, 'bot-cosmetics.txt'), 'utf8'), 'Character /Game/Athena/Items/Cosmetics/Characters/CID_Bot.CID_Bot\n');
    host.child.emit('exit', 0, null);
    assert.equal(await done, 0);
    assert.equal(fs.existsSync(path.join(dir, 'bot-cosmetics.txt')), false);
    assert.deepEqual(events, [{ state: 'ended' }]);
  }
});

test('server-prepared bot data is removed after spawn errors, crashes and cancellation', async t => {
  for (const ending of ['throw', 'error', 'crash', 'cancel', 'already-aborted']) {
    const dir = folder(t), host = fakeHost(), abort = new AbortController(), events = [];
    if (ending === 'already-aborted') abort.abort();
    const done = runHost({ mode: 'duo', nativeConfig: cohortConfig() }, { prebuilt: true, folder: dir, root: dir,
      signal: abort.signal, emit: event => events.push(event), client: () => ({ pid: 42 }), spawnHost: args => {
        const file = args[args.indexOf('--bot-cosmetics') + 1];
        assert.match(fs.readFileSync(file, 'utf8'), /^Character \/Game\//);
        assert.match(fs.readFileSync(args[args.indexOf('--player-cosmetics') + 1], 'utf8'), /^1{32} item Character /);
        if (ending === 'throw') throw new Error('spawn denied');
        return host.spawnHost(args);
      } });
    if (!['throw', 'already-aborted'].includes(ending)) {
      await tick();
      assert.equal(fs.existsSync(path.join(dir, 'bot-cosmetics.txt')), true);
      if (ending === 'error') host.child.emit('error', new Error('spawn failed'));
      if (ending === 'crash') host.child.emit('exit', 11, null);
      if (ending === 'cancel') abort.abort();
    }
    assert.equal(await done, ['cancel', 'already-aborted'].includes(ending) ? 0 : 1);
    assert.equal(fs.existsSync(path.join(dir, 'bot-cosmetics.txt')), false);
    assert.equal(fs.existsSync(path.join(dir, 'player-cosmetics.txt')), false);
    assert.equal(events.at(-1).state, 'ended');
  }
});

test('packaged host refuses an old server before touching the game or using local profile logic', async t => {
  const dir = folder(t), events = [];
  assert.equal(await runHost({ mode: 'solo', loadout }, { prebuilt: true, folder: dir, root: dir, emit: event => events.push(event),
    client: () => assert.fail('looked for client'), spawnHost: () => assert.fail('started') }), 1);
  assert.deepEqual(events, [{ state: 'failed', error: 'Le serveur SaturnFN doit être mis à jour pour préparer cette partie.' }, { state: 'ended' }]);
});

test('native adapter rejects malformed server data before writing a bot file or starting native code', t => {
  const dir = folder(t);
  const cases = [
    config => { config.schema = 2; }, config => { config.mode = 'duo'; },
    config => { config.cosmetics[0].id = '--bots=99'; }, config => { config.cosmetics[0].path = '/Game/../Unsafe'; },
    config => { config.cosmetics[0].variants[0].active = 'Mat2\n--bots'; }, config => { config.cosmetics[0].variants.push(config.cosmetics[0].variants[0]); },
    config => { config.cosmetics[1].path = '/Game/Empty.Empty'; }, config => { config.cosmetics.push(config.cosmetics[0]); },
    config => { config.cosmetics.splice(2, 1); }, config => { config.cosmetics.at(-1).slot = 'dance6'; },
    config => { config.botCosmetics[0].member = 'Character\n--bots'; }, config => { config.botCosmetics[0].path += '\nCharacter /Game/Other'; },
    config => { config.botCosmetics = Array(10001).fill(config.botCosmetics[0]); },
    ...[null, [], ['invalid'], ['A'.repeat(32)], [42], ['1'.repeat(32), '1'.repeat(32)],
      ['1'.repeat(32) + '\n--bots=99'], Array.from({ length: 17 }, (_, i) => i.toString(16).padStart(32, '0'))]
      .map(roster => config => { config.reservedPlayers = roster; }),
  ];
  for (const change of cases) {
    const config = serverConfig(); change(config);
    assert.throws(() => nativeArguments(config, 'solo', 42, { folder: dir }), /Configuration de partie/);
    assert.equal(fs.existsSync(path.join(dir, 'bot-cosmetics.txt')), false);
  }
});

function cohortConfig() {
  const config = serverConfig('duo'), guest = '2'.repeat(32);
  config.reservedPlayers = ['1'.repeat(32), guest];
  config.players = [
    { accountId: '1'.repeat(32), cosmetics: config.cosmetics },
    { accountId: guest, cosmetics: [
      { slot: 'character', id: 'CID_Guest', path: '/Game/Athena/Items/Cosmetics/Characters/CID_Guest.CID_Guest', variants: [{ channel: 'Parts', active: 'Stage3' }] },
      { slot: 'backpack', id: 'BID_Guest', variants: [] }, { slot: 'pickaxe', id: 'Pickaxe_Guest', variants: [] },
      { slot: 'glider', id: '', variants: [] }, { slot: 'contrail', id: '', variants: [] },
      { slot: 'dance0', id: 'EID_Guest', variants: [] },
    ] },
  ];
  return config;
}

test('every participant’s own locker reaches the native host, which wears it on that account’s pawn', async t => {
  const dir = folder(t), host = fakeHost(), events = [];
  const done = runHost({ mode: 'duo', nativeConfig: cohortConfig() }, { prebuilt: true, folder: dir, root: dir,
    emit: event => events.push(event), spawnHost: host.spawnHost, client: () => ({ pid: 42 }) });
  await tick();
  const file = host.child.args[host.child.args.indexOf('--player-cosmetics') + 1];
  assert.equal(file, path.join(dir, 'player-cosmetics.txt'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const host1 = '1'.repeat(32), guest = '2'.repeat(32);
  assert.deepEqual(fs.readFileSync(file, 'utf8').trimEnd().split('\n'), [
    `${host1} item Character CID_Server`,
    `${host1} path Character /Game/Athena/Items/Cosmetics/Characters/CID_Server.CID_Server`,
    `${host1} style Character Material Mat2`,
    `${host1} item Pickaxe Pickaxe_Server`,
    `${host1} item Dance2 EID_Server`,
    `${guest} item Character CID_Guest`,
    `${guest} path Character /Game/Athena/Items/Cosmetics/Characters/CID_Guest.CID_Guest`,
    `${guest} style Character Parts Stage3`,
    `${guest} item Backpack BID_Guest`,
    `${guest} item Pickaxe Pickaxe_Guest`,
    `${guest} item Dance0 EID_Guest`,
  ]);
  // The host's own locker stays on its command line, as for a solo match.
  assert.equal(host.child.args[host.child.args.indexOf('--character') + 1], 'CID_Server');
  host.child.emit('exit', 0, null);
  assert.equal(await done, 0);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(path.join(dir, 'bot-cosmetics.txt')), false);
});

test('participant lockers are refused unless each one belongs to a distinct reserved account', t => {
  const dir = folder(t);
  const cases = [
    config => { config.players = {}; },
    config => { delete config.reservedPlayers; },
    config => { config.players[1].accountId = '3'.repeat(32); },
    config => { config.players[1].accountId = config.players[0].accountId; },
    config => { config.players.push({ accountId: '3'.repeat(32), cosmetics: config.cosmetics }); },
    config => { config.players[1] = null; },
    config => { config.players[1].cosmetics = []; },
    config => { config.players[1].cosmetics[0].id = ''; },
    config => { config.players[1].cosmetics[0].id = 'CID_Guest\n1111 item Character CID_Other'; },
    config => { config.players[1].cosmetics[0].variants[0].active = 'Stage3 extra'; },
    config => { config.players[1].cosmetics[0].path = '/Game/../Private'; },
  ];
  for (const change of cases) {
    const config = cohortConfig(); change(config);
    assert.throws(() => nativeArguments(config, 'duo', 42, { folder: dir }), /Configuration de partie/);
    assert.equal(fs.existsSync(path.join(dir, 'player-cosmetics.txt')), false);
  }
});

test('the host player\'s quests become the native quest file, only outside the Arena modes', t => {
  const dir = folder(t), config = serverConfig();
  config.quests = [{ id: 'b6f7c1a0-1111-4222-8333-944455556666', xp: 31000,
    path: '/Game/Athena/Items/Quests/DailyQuests/Quests/Quest_S12_Daily_Elim_Far.Quest_S12_Daily_Elim_Far',
    objectives: [{ name: 'quest_s12_daily_elim_far', progress: 1, count: 2, stat: 'kill', minDistance: 50 }] },
    { id: 'QS13-Quest_S13_PunchCard_Elim_Assault_01', xp: 14000, path: '/Game/Athena/Items/Quests/PunchCards/Quest_S13_PunchCard_Elim_Assault_01.Quest_S13_PunchCard_Elim_Assault_01',
      objectives: [{ name: 'quest_s13_punchcard_elim_assault', progress: 0, count: 3, stat: 'kill', weapon: 'assault' }] }];
  const args = nativeArguments(config, 'solo', 42, { folder: dir });
  const file = args[args.indexOf('--player-quests') + 1];
  assert.equal(fs.readFileSync(file, 'utf8'), [
    'quest b6f7c1a0-1111-4222-8333-944455556666 31000 /Game/Athena/Items/Quests/DailyQuests/Quests/Quest_S12_Daily_Elim_Far.Quest_S12_Daily_Elim_Far',
    'objective b6f7c1a0-1111-4222-8333-944455556666 quest_s12_daily_elim_far 1 2 kill minDistance=50',
    'quest QS13-Quest_S13_PunchCard_Elim_Assault_01 14000 /Game/Athena/Items/Quests/PunchCards/Quest_S13_PunchCard_Elim_Assault_01.Quest_S13_PunchCard_Elim_Assault_01',
    'objective QS13-Quest_S13_PunchCard_Elim_Assault_01 quest_s13_punchcard_elim_assault 0 3 kill weapon=assault', ''].join('\n'));
  for (const bad of [{ stat: 'dance' }, { weapon: 'banana' }, { progress: 5 }, { name: 'Quest Elim' }]) {
    const broken = structuredClone(config);
    Object.assign(broken.quests[0].objectives[0], bad);
    assert.throws(() => nativeArguments(broken, 'solo', 42, { folder: dir }), /Configuration de partie/);
  }
  assert.deepEqual(questsEvent({ state: 'quests', objectives: { quest_s12_daily_elim_far: 2 } }), { state: 'quests', objectives: { quest_s12_daily_elim_far: 2 } });
  assert.equal(questsEvent({ state: 'quests', objectives: { 'Quest Elim': 2 } }), null);
  assert.equal(questsEvent({ state: 'quests', objectives: {} }), null);
});

test('native player reservations are optional for developer configs and bounded to the sixteen-player cohort', async t => {
  const dir = folder(t), config = serverConfig(); config.botCosmetics = [];
  assert.equal(nativeArguments(config, 'solo', 42, { folder: dir }).includes('--reserved-player'), false);
  const roster = Array.from({ length: 16 }, (_, i) => i.toString(16).padStart(32, '0'));
  config.reservedPlayers = roster;
  const args = nativeArguments(config, 'solo', 42, { folder: dir });
  assert.deepEqual(args.flatMap((arg, index) => arg === '--reserved-player' ? [args[index + 1]] : []), roster);
  config.reservedPlayers = ['--reserved-player'];
  const events = [];
  assert.equal(await runHost({ mode: 'solo', nativeConfig: config }, { prebuilt: true, folder: dir, root: dir,
    emit: event => events.push(event), client: () => assert.fail('looked for Fortnite with an invalid roster'),
    spawnHost: () => assert.fail('started a native host with an invalid roster') }), 1);
  assert.equal(events[0].state, 'failed');
  assert.equal(fs.existsSync(path.join(dir, 'bot-cosmetics.txt')), false);
});

test('the host starts with the server’s loadout and reports its steps until it exits', async t => {
  const dir = folder(t), host = fakeHost(), events = [];
  const done = runHost({ mode: 'duo', loadout }, { folder: dir, root: dir, emit: event => events.push(event), spawnHost: host.spawnHost, client: () => ({ pid: 4242 }) });
  await tick();
  const args = host.child.args;
  assert.deepEqual(args.slice(0, 3), ['--attach', '--playlist', 'duo']);
  assert.equal(args[args.indexOf('--expected-pid') + 1], '4242');
  assert.equal(args[args.indexOf('--character') + 1], 'CID_434_Athena_Commando_F_StealthHonor');
  assert.ok(args.includes('Character:Material:Mat2'));
  assert.ok(args.includes('0:EID_Floss'));
  assert.equal(args.at(-1), '--lobby-managed');
  host.say('Chargement d’Apollo…');
  host.say('FORT_LOBBY_EVENT {"state":"ready"}');
  host.say('FORT_LOBBY_EVENT {"state":"travelling"}');
  host.say('FORT_LOBBY_EVENT {"state":"running"}');
  await tick();
  host.child.emit('exit', 0, null);
  assert.equal(await done, 0);
  assert.deepEqual(events, [{ state: 'ready' }, { state: 'travelling' }, { state: 'running' }, { state: 'ended' }]);
  assert.match(fs.readFileSync(path.join(dir, 'match-host.log'), 'utf8'), /Chargement d’Apollo/);
});

test('a cancelled match stops the host with SIGTERM; a crashed host ends with its reason', async t => {
  const dir = folder(t), abort = new AbortController();
  let host = fakeHost(), events = [];
  const cancelled = runHost({ mode: 'solo', loadout }, { folder: dir, root: dir, signal: abort.signal, emit: event => events.push(event), spawnHost: host.spawnHost, client: () => ({ pid: 1 }) });
  await tick();
  abort.abort();
  assert.equal(await cancelled, 0);
  assert.deepEqual(host.child.killed, ['SIGTERM']);
  assert.deepEqual(events, [{ state: 'ended' }]);

  host = fakeHost(); events = [];
  const crashed = runHost({ mode: 'solo', loadout }, { folder: dir, root: dir, emit: event => events.push(event), spawnHost: host.spawnHost, client: () => ({ pid: 1 }) });
  await tick();
  host.child.emit('exit', 11, null);
  assert.equal(await crashed, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].state, 'ended');
  assert.match(events[0].error, /Le host s’est arrêté \(11\)/);
});

test('cumulative rewards survive fragmented output and duplicates without ending the host; invalid counters are ignored', async t => {
  const dir = folder(t), host = fakeHost(), events = [];
  const done = runHost({ mode: 'solo', loadout }, { folder: dir, root: dir, emit: event => events.push(event), spawnHost: host.spawnHost, client: () => ({ pid: 1 }) });
  host.say('FORT_LOBBY_EVENT {"state":"running"}');
  host.child.stdout.write('FORT_LOBBY_EV');
  host.child.stdout.write('ENT {"state":"rewards","kills":1,');
  host.child.stdout.write('"victory":false,"amount":999999}\n');
  for (const kills of [-1, 1.5, 1001, '2', null]) host.say(`FORT_LOBBY_EVENT ${JSON.stringify({ state: 'rewards', kills, victory: false })}`);
  for (const victory of [undefined, 1, 'true', null]) host.say(`FORT_LOBBY_EVENT ${JSON.stringify({ state: 'rewards', kills: 2, victory })}`);
  host.say('FORT_LOBBY_EVENT {"state":"rewards","kills":0,"victory":false}');
  host.say('FORT_LOBBY_EVENT {"state":"rewards","kills":1000,"victory":true}');
  host.say('FORT_LOBBY_EVENT {"state":"rewards","kills":1000,"victory":true}');
  await tick();
  assert.deepEqual(host.child.killed, []);
  assert.deepEqual(events, [{ state: 'running' }, { state: 'rewards', kills: 1, victory: false, xp: 0 },
    { state: 'rewards', kills: 0, victory: false, xp: 0 }, { state: 'rewards', kills: 1000, victory: true, xp: 0 },
    { state: 'rewards', kills: 1000, victory: true, xp: 0 }]);
  host.child.emit('exit', 0, null);
  assert.equal(await done, 0);
  assert.deepEqual(events.at(-1), { state: 'ended' });
});

test('a host forwards numeric replay frames without keeping them in the match log', async t => {
  const dir = folder(t), host = fakeHost(), events = [];
  const done = runHost({ mode: 'solo', loadout }, { folder: dir, root: dir, emit: event => events.push(event), spawnHost: host.spawnHost, client: () => ({ pid: 1 }) });
  const frame = { state: 'replay', at: 1000, rows: [['ab'.repeat(16), 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]] };
  host.say('diagnostic');
  host.say('FORT_LOBBY_EVENT ' + JSON.stringify(frame));
  host.say('FORT_LOBBY_EVENT ' + JSON.stringify({ ...frame, rows: [['invalid']] }));
  await tick();
  assert.deepEqual(events, [frame]);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'match-host.log'), 'utf8'), /replay/);
  host.child.emit('exit', 0, null);
  assert.equal(await done, 0);
});

test('anti-cheat detections pass through with their shape checked; the server judges them', async t => {
  const dir = folder(t), host = fakeHost(), events = [], account = 'ab'.repeat(16);
  const done = runHost({ mode: 'solo', loadout }, { folder: dir, root: dir, emit: event => events.push(event), spawnHost: host.spawnHost, client: () => ({ pid: 1 }) });
  const say = value => host.say(`FORT_LOBBY_EVENT ${JSON.stringify({ state: 'anticheat', ...value })}`);
  say({ account, check: 'fly', verdict: 'cheat', detail: 'en l’air\n6 s', evidence: { heightCm: 850, airborneMs: 6000, text: 'x', list: [1] }, extra: true });
  for (const bad of [{ account: 'AB'.repeat(16), check: 'fly', verdict: 'cheat' }, { account, check: 'Fly!', verdict: 'cheat' },
    { account, check: 'fly', verdict: 'ban' }, { check: 'fly', verdict: 'cheat' }]) say(bad);
  say({ account, check: 'aim_lock', verdict: 'suspect', evidence: 3 });
  await tick();
  assert.deepEqual(host.child.killed, []);
  assert.deepEqual(events, [{ state: 'anticheat', account, check: 'fly', verdict: 'cheat', detail: 'en l’air 6 s', evidence: { heightCm: 850, airborneMs: 6000 } },
    { state: 'anticheat', account, check: 'aim_lock', verdict: 'suspect', evidence: {} }]);
  host.child.emit('exit', 0, null);
  assert.equal(await done, 0);
});

test('without its Fortnite or with a bad job, nothing starts and the server hears why', async t => {
  const dir = folder(t), events = [];
  const never = () => assert.fail('started');
  assert.equal(await runHost({ mode: 'creative', loadout }, { folder: dir, root: dir, emit: event => events.push(event), spawnHost: never }), 1);
  assert.equal(await runHost({ mode: 'solo', loadout }, { folder: dir, root: dir, emit: event => events.push(event), spawnHost: never }), 1);
  assert.deepEqual(events, [{ state: 'failed', error: 'Partie demandée invalide.' }, { state: 'ended' },
    { state: 'failed', error: 'Relance le jeu pour activer les parties du lobby.' }, { state: 'ended' }]);
});

test('two-Mac test: a guest sends its game to the host Mac, a host waits for its guests', async t => {
  const dir = folder(t), events = [];
  fs.writeFileSync(path.join(dir, 'multiplayer-test.json'), JSON.stringify({ role: 'guest', host: '192.168.1.20' }));
  assert.deepEqual(readTestMode(dir), { role: 'guest', host: '192.168.1.20' });
  assert.equal(await runHost({ mode: 'solo', loadout }, { folder: dir, root: dir, emit: event => events.push(event), spawnHost: () => assert.fail('started') }), 0);
  assert.deepEqual(events, [{ state: 'ready', address: '192.168.1.20' }]);
  fs.writeFileSync(path.join(dir, 'multiplayer-test.json'), JSON.stringify({ role: 'host', guests: 2 }));
  const host = fakeHost();
  const done = runHost({ mode: 'solo', loadout }, { folder: dir, root: dir, emit: () => {}, spawnHost: host.spawnHost, client: () => ({ pid: 1 }) });
  await tick();
  assert.deepEqual(host.child.args.slice(-3), ['--lobby-managed', '--expect-humans', '3']);
  host.child.emit('exit', 0, null);
  await done;
});

test('VPS multiplayer assignments override developer settings and pass the shared human count to the host', async t => {
  const dir = folder(t), host = fakeHost(), events = [];
  fs.writeFileSync(path.join(dir, 'multiplayer-test.json'), JSON.stringify({ role: 'guest', host: '192.168.1.20' }));
  const done = runHost({ mode: 'squad', nativeConfig: serverConfig('squad'), multiplayer: { role: 'host', port: 7777, maxPlayers: 6 } },
    { prebuilt: true, folder: dir, root: dir, emit: event => events.push(event), client: () => ({ pid: 42 }), spawnHost: host.spawnHost });
  await tick();
  assert.deepEqual(host.child.args.slice(-3), ['--lobby-managed', '--expect-humans', '6']);
  host.say('FORT_LOBBY_EVENT {"state":"ready"}');
  host.child.emit('exit', 0, null);
  assert.equal(await done, 0);
  assert.deepEqual(events, [{ state: 'ready' }, { state: 'ended' }]);
});

test('a VPS relay guest verifies its observer before reporting its endpoint, without preparing host cosmetics', async t => {
  const dir = folder(t), events = [], abort = new AbortController(), observer = fakeHost();
  fs.writeFileSync(path.join(dir, 'multiplayer-test.json'), JSON.stringify({ role: 'host', guests: 2 }));
  const multiplayer = { role: 'guest', host: '127.0.0.1', port: 41234, maxPlayers: 2,
    relay: { url: 'wss://saturn.test/relay', role: 'guest', peerId: 1 } };
  const config = serverConfig('duo'); config.reservedPlayers = ['1'.repeat(32), '2'.repeat(32)];
  const running = runHost({ mode: 'duo', nativeConfig: config, multiplayer },
    { prebuilt: true, folder: dir, root: dir, signal: abort.signal, emit: event => events.push(event), client: () => ({ pid: 42 }),
      alive: () => {}, spawnHost: observer.spawnHost });
  await tick();
  assert.deepEqual(events, []);
  assert.deepEqual(observer.child.args, ['--attach', '--anticheat-observer', '--lobby-managed', '--expected-pid', '42',
    '--playlist', 'duo', '--build-root', path.join(dir, 'Runtime'), '--reserved-player', '1'.repeat(32), '--reserved-player', '2'.repeat(32)]);
  observer.say('FORT_LOBBY_EVENT {"state":"observer_ready"}');
  assert.deepEqual(events, [{ state: 'ready', address: '127.0.0.1', port: 41234 }]);
  assert.equal(fs.existsSync(path.join(dir, 'bot-cosmetics.txt')), false);
  abort.abort(); assert.equal(await running, 0);
  assert.deepEqual(observer.child.killed, ['SIGTERM']);
  assert.deepEqual(events.at(-1), { state: 'ended' });
});

test('automatic guests verify Fortnite before joining and end their reservation when that process closes', async t => {
  const dir = folder(t), multiplayer = relayGuest();
  const absent = [];
  assert.equal(await runHost({ mode: 'solo', nativeConfig: serverConfig(), multiplayer },
    { prebuilt: true, folder: dir, root: dir, emit: event => absent.push(event), spawnHost: () => assert.fail('started host') }), 1);
  assert.deepEqual(absent, [{ state: 'failed', error: 'Relance le jeu pour activer les parties du lobby.' }, { state: 'ended' }]);
  const events = [], observer = fakeHost();
  let checks = 0;
  const running = runHost({ mode: 'solo', nativeConfig: serverConfig(), multiplayer },
    { prebuilt: true, folder: dir, root: dir, emit: event => events.push(event), client: () => ({ pid: 42 }),
      guestPollMs: 5, alive: pid => { assert.equal(pid, 42); if (++checks === 2) throw new Error('closed'); },
      spawnHost: observer.spawnHost });
  observer.say('FORT_LOBBY_EVENT {"state":"observer_ready"}');
  assert.deepEqual(events, [{ state: 'ready', address: '127.0.0.1', port: 41234 }]);
  assert.equal(await running, 0); assert.equal(checks, 2);
  assert.deepEqual(observer.child.killed, ['SIGTERM']);
  assert.deepEqual(events.at(-1), { state: 'ended' });
});

test('a match server’s guest attaches nothing to its game (no macOS password) and still follows its Fortnite', async t => {
  const dir = folder(t), multiplayer = { ...relayGuest(), dedicatedHost: true };
  const config = { ...serverConfig(), reservedPlayers: ['1'.repeat(32), '2'.repeat(32)] };
  const absent = [];
  assert.equal(await runHost({ mode: 'solo', nativeConfig: config, multiplayer },
    { prebuilt: true, folder: dir, root: dir, emit: event => absent.push(event), spawnHost: () => assert.fail('attached to the game') }), 1);
  assert.deepEqual(absent, [{ state: 'failed', error: 'Relance le jeu pour activer les parties du lobby.' }, { state: 'ended' }]);
  const events = [];
  let checks = 0;
  const running = runHost({ mode: 'solo', nativeConfig: config, multiplayer },
    { prebuilt: true, folder: dir, root: dir, emit: event => events.push(event), client: () => ({ pid: 42 }), guestPollMs: 5,
      alive: pid => { assert.equal(pid, 42); if (++checks === 2) throw new Error('closed'); }, spawnHost: () => assert.fail('attached to the game') });
  await tick();
  assert.deepEqual(events, [{ state: 'ready', address: '127.0.0.1', port: 41234 }]);
  assert.equal(await running, 0); assert.equal(checks, 2);
  assert.deepEqual(events.at(-1), { state: 'ended' });
  assert.deepEqual(fs.readdirSync(dir), []);
  // The match being cancelled ends it at once too.
  const abort = new AbortController(), cancelled = [];
  const waiting = runHost({ mode: 'solo', nativeConfig: config, multiplayer }, { prebuilt: true, folder: dir, root: dir, signal: abort.signal,
    emit: event => cancelled.push(event), client: () => ({ pid: 42 }), alive: () => {}, spawnHost: () => assert.fail('attached to the game') });
  await tick(); abort.abort();
  assert.equal(await waiting, 0);
  assert.deepEqual(cancelled, [{ state: 'ready', address: '127.0.0.1', port: 41234 }, { state: 'ended' }]);
});

test('a guest forwards independently observed detections and ignores host lifecycle and reward events', async t => {
  const dir = folder(t), observer = fakeHost(), events = [], abort = new AbortController();
  const multiplayer = relayGuest(3);
  const running = runHost({ mode: 'solo', nativeConfig: serverConfig(), multiplayer }, {
    prebuilt: true, folder: dir, root: dir, signal: abort.signal, emit: event => events.push(event),
    client: () => ({ pid: 42 }), alive: () => {}, spawnHost: observer.spawnHost,
  });
  const report = { state: 'anticheat', account: '1'.repeat(32), check: 'speed', verdict: 'cheat', evidence: { speed: 4200 } };
  observer.say(`FORT_LOBBY_EVENT ${JSON.stringify(report)}`);
  for (const state of ['ready', 'running', 'listening', 'failed', 'ended']) observer.say(`FORT_LOBBY_EVENT ${JSON.stringify({ state })}`);
  observer.say('FORT_LOBBY_EVENT {"state":"rewards","kills":99,"victory":true}');
  assert.deepEqual(events, []);
  observer.say('FORT_LOBBY_EVENT {"state":"observer_ready"}');
  observer.say('FORT_LOBBY_EVENT {"state":"observer_ready"}');
  const line = `FORT_LOBBY_EVENT ${JSON.stringify(report)}\n`;
  observer.child.stdout.write(line.slice(0, 22)); observer.child.stdout.write(line.slice(22));
  observer.say(`FORT_LOBBY_EVENT ${JSON.stringify({ ...report, account: 'invalid' })}`);
  assert.deepEqual(events, [{ state: 'ready', address: multiplayer.host, port: multiplayer.port }, report]);
  abort.abort(); assert.equal(await running, 0);
});

test('observer startup errors and early exits fail the guest before its relay endpoint is assigned', async t => {
  const multiplayer = relayGuest();
  for (const failure of ['throw', 'error', 'exit']) {
    const dir = folder(t), observer = fakeHost(), events = [];
    const running = runHost({ mode: 'solo', nativeConfig: serverConfig(), multiplayer }, {
      prebuilt: true, folder: dir, root: dir, emit: event => events.push(event), client: () => ({ pid: 42 }), alive: () => {},
      spawnHost: args => { if (failure === 'throw') throw new Error('spawn denied'); return observer.spawnHost(args); },
    });
    if (failure === 'error') observer.child.emit('error', new Error('ENOENT'));
    if (failure === 'exit') observer.child.emit('exit', 1, null);
    assert.equal(await running, 1);
    assert.deepEqual(events.map(event => event.state), ['failed', 'ended']);
  }
});

test('a cancelled guest never starts an observer and cancellation during startup waits for its SIGTERM cleanup', async t => {
  const multiplayer = relayGuest();
  const dir = folder(t), abort = new AbortController(), events = [];
  abort.abort();
  assert.equal(await runHost({ mode: 'solo', nativeConfig: serverConfig(), multiplayer }, {
    prebuilt: true, folder: dir, root: dir, signal: abort.signal, emit: event => events.push(event),
    client: () => assert.fail('checked aborted client'), spawnHost: () => assert.fail('spawned aborted observer'),
  }), 0);
  assert.deepEqual(events, [{ state: 'ended' }]);
  const starting = new AbortController(), observer = fakeHost(), startupEvents = [];
  const running = runHost({ mode: 'solo', nativeConfig: serverConfig(), multiplayer }, {
    prebuilt: true, folder: dir, root: dir, signal: starting.signal, emit: event => startupEvents.push(event),
    client: () => ({ pid: 42 }), alive: () => {}, spawnHost: observer.spawnHost,
  });
  starting.abort();
  observer.say('FORT_LOBBY_EVENT {"state":"observer_ready"}');
  assert.equal(await running, 0);
  assert.deepEqual(observer.child.killed, ['SIGTERM']);
  assert.deepEqual(startupEvents, [{ state: 'ended' }]);
});

test('invalid VPS assignments fail closed instead of falling back to a different local game', async t => {
  const dir = folder(t);
  const cases = [
    { role: 'host', maxPlayers: 0 }, { role: 'host', maxPlayers: 17 }, { role: 'host', maxPlayers: 2, port: 7778 },
    { role: 'guest', maxPlayers: 2, host: '127.0.0.1' }, { role: 'guest', maxPlayers: 2, host: '203.0.113.4:7777' },
    { role: 'guest', maxPlayers: 2, host: '203.0.113.4', port: -1 }, { role: 'guest', maxPlayers: 2, host: '--playlist' },
    ...['203.0.113.4', '192.168.1.5', 'localhost', '127.0.0.2', 'relay.example'].map(host => ({ ...relayGuest(), host })),
    { ...relayGuest(), port: 7777 }, { ...relayGuest(), port: undefined },
    { ...relayGuest(), relay: { role: 'host', peerId: 0 } },
  ];
  for (const multiplayer of cases) {
    const events = [];
    assert.equal(await runHost({ mode: 'solo', nativeConfig: serverConfig(), multiplayer },
      { prebuilt: true, folder: dir, root: dir, emit: event => events.push(event), client: () => assert.fail('attached'), spawnHost: () => assert.fail('started') }), 1);
    assert.deepEqual(events.map(event => event.state), ['failed', 'ended']);
  }
});

test('arena native config rejects bots or incompatible rules before accessing Fortnite', async t => {
  const dir = folder(t), base = serverConfig('arena');
  base.botCosmetics = [];
  base.arena = { season: 13, minHumans: 2, bots: 0 };
  const args = nativeArguments(base, 'arena', 42, { folder: dir });
  assert.equal(args[args.indexOf('--bots') + 1], '0');
  assert.equal(args.includes('--bot-cosmetics'), false);
  for (const change of [value => { value.arena.season = 17; }, value => { value.arena.minHumans = 1; },
    value => { value.arena.bots = 1; }, value => { value.botCosmetics = serverConfig().botCosmetics; }, value => { delete value.arena; }]) {
    const config = structuredClone(base); change(config);
    assert.throws(() => nativeArguments(config, 'arena', 42, { folder: dir }), /Configuration de partie/);
  }
  const events = [];
  const result = await runHost({ mode: 'arena', nativeConfig: base, multiplayer: { role: 'host', maxPlayers: 1 } }, {
    prebuilt: true, folder: dir, emit: event => events.push(event), client: () => assert.fail('accessed Fortnite'),
  });
  assert.equal(result, 1);
  assert.match(events[0].error, /deux joueurs humains/);
});

test('arena exposes listening before running so the VPS can send its second human into the world', async t => {
  const dir = folder(t), host = fakeHost(), config = serverConfig('arena'), events = [];
  config.botCosmetics = []; config.arena = { season: 13, minHumans: 2, bots: 0 };
  const done = runHost({ mode: 'arena', nativeConfig: config, multiplayer: { role: 'host', maxPlayers: 2 } }, {
    prebuilt: true, folder: dir, root: dir, emit: event => events.push(event), spawnHost: host.spawnHost, client: () => ({ pid: 42 }),
  });
  await tick();
  assert.equal(host.child.args[host.child.args.indexOf('--bots') + 1], '0');
  assert.equal(host.child.args[host.child.args.indexOf('--expect-humans') + 1], '2');
  host.say('FORT_LOBBY_EVENT {"state":"listening"}');
  await tick();
  assert.deepEqual(events, [{ state: 'listening' }]);
  host.say('FORT_LOBBY_EVENT {"state":"running"}');
  host.child.emit('exit', 0, null);
  assert.equal(await done, 0);
  assert.deepEqual(events, [{ state: 'listening' }, { state: 'running' }, { state: 'ended' }]);
});

// ---- LateGame Arena
const { lateGameEvent, lateGameLines } = require('../Tools/Match/lategame-config');
const { configurationFiles, validateNativeConfig } = require('../Tools/Match/native-config');
const { createLateGame, planHash, guestView } = require('../Server/Multiplayer/lategame-manager');

function lateGameConfig(mode = 'lategame_solo') {
  const a = 'a'.repeat(32), b = 'b'.repeat(32);
  const plan = createLateGame().plan(mode, 'c'.repeat(32), [{ accountId: a, partyKey: null }, { accountId: b, partyKey: null }], 'seed');
  return { base: { ...serverConfig(mode), reservedPlayers: [a, b], lategame: plan, planHash: planHash(plan) }, a, b, plan };
}
test('a LateGame plan reaches the native host as a private file listed for removal', t => {
  const dir = folder(t), { base, plan } = lateGameConfig();
  const args = nativeArguments(base, 'lategame_solo', 42, { folder: dir });
  assert.equal(args[args.indexOf('--bots') + 1], '0');
  const file = args[args.indexOf('--lategame-plan') + 1];
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  assert.ok(lines.includes('lategame 1') && lines.includes(`hash ${base.planHash}`) && lines.includes('minhumans 2'));
  assert.equal(lines.filter(line => line.startsWith('circle ')).length, plan.storm.circles.length);
  assert.equal(lines.filter(line => line.startsWith('player ')).length, 2);
  assert.ok(configurationFiles(base).includes(path.basename(file)));
});
test('a guest’s plan file holds its own items and the fingerprint only', () => {
  const { base, a, plan } = lateGameConfig();
  const lines = lateGameLines({ ...base, lategame: guestView(plan, a) });
  assert.ok(lines.includes(`guest ${a}`));
  assert.ok(lines.some(line => line.startsWith('guestitem ')));
  assert.ok(!lines.some(line => line.startsWith('circle ') || line.startsWith('player ')));
});
test('a malformed LateGame plan is refused before the native host starts', t => {
  const dir = folder(t), { base, plan } = lateGameConfig();
  for (const broken of [{ ...base, lategame: undefined }, { ...base, planHash: 'x' }, { ...base, lategame: { ...plan, players: [] } },
    { ...base, lategame: { ...plan, players: [{ ...plan.players[0], items: [{ path: '/Tmp/evil', count: 1 }] }, plan.players[1]] } },
    { ...base, lategame: { ...plan, storm: { ...plan.storm, circles: [{ phase: 'x' }, { phase: 'y' }] } } }])
    assert.throws(() => nativeArguments(broken, 'lategame_solo', 42, { folder: dir }), /Configuration de partie/);
  assert.throws(() => validateNativeConfig({ ...serverConfig('solo'), lategame: plan }, 'solo'), /Configuration de partie/);
});
test('other modes keep their limit of 16 reserved players, LateGame goes up to 60', () => {
  const players = Array.from({ length: 17 }, (_, index) => (index + 1).toString(16).padStart(32, '0'));
  assert.throws(() => validateNativeConfig({ ...serverConfig('solo'), reservedPlayers: players }, 'solo'), /Configuration de partie/);
  const { base } = lateGameConfig();
  assert.ok(validateNativeConfig({ ...base, reservedPlayers: players }, 'lategame_solo'));
});
test('only a well-formed LateGame table is relayed', () => {
  const players = [{ account: 'a'.repeat(32), kills: 1, place: 1 }];
  assert.deepEqual(lateGameEvent({ state: 'lategame', planHash: 'f'.repeat(64), final: true, inventory: 'ok', players, extra: 1 }),
    { state: 'lategame', planHash: 'f'.repeat(64), final: true, inventory: 'ok', players });
  for (const value of [{}, { planHash: 'x', final: true, inventory: 'ok', players }, { planHash: 'f'.repeat(64), final: 1, inventory: 'ok', players },
    { planHash: 'f'.repeat(64), final: true, inventory: 'maybe', players }, { planHash: 'f'.repeat(64), final: true, inventory: 'ok', players: [{ account: 'x', kills: 0, place: 0 }] }])
    assert.equal(lateGameEvent(value), null);
});

// ---- The engine players install: no LateGame host (lategame-config.js and the native LateGame code stay on the match servers)
/** host.js with its modules laid out as in the players' engine (Launcher/scripts/engine-layout.mjs), from this repository's sources. */
async function playerEngineHost(t) {
  const root = folder(t), { ENGINE_FILES } = await import('../Launcher/scripts/engine-layout.mjs');
  for (const file of ENGINE_FILES.filter(entry => entry.endsWith('.js'))) {
    const source = path.join(__dirname, '..', file === 'Tools/Lobby/prepare.js' ? 'Tools/Lobby/client-prepare.js' : file);
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(source, path.join(root, file));
  }
  assert.equal(fs.existsSync(path.join(root, 'Tools/Match/lategame-config.js')), false);
  return require(path.join(root, 'Tools/Match/host.js'));
}
test('the players’ engine still joins a LateGame match server, but never hosts or observes LateGame itself', async t => {
  const { runHost: playerRunHost } = await playerEngineHost(t), dir = folder(t), { base, a, plan } = lateGameConfig();
  const never = () => assert.fail('started the native host');
  // A match server's guest: ready at once, its own plan copy unread.
  const events = [], abort = new AbortController();
  const joining = playerRunHost({ mode: 'lategame_solo', nativeConfig: { ...base, lategame: guestView(plan, a) }, multiplayer: { ...relayGuest(), dedicatedHost: true } },
    { prebuilt: true, folder: dir, root: dir, signal: abort.signal, emit: event => events.push(event), client: () => ({ pid: 42 }), alive: () => {}, spawnHost: never });
  await tick(); abort.abort();
  assert.equal(await joining, 0);
  assert.deepEqual(events, [{ state: 'ready', address: '127.0.0.1', port: 41234 }, { state: 'ended' }]);
  // Hosting LateGame, or observing another player's LateGame host, stops before Fortnite is touched.
  for (const [nativeConfig, multiplayer] of [[base, { role: 'host', port: 7777, maxPlayers: 2 }], [{ ...base, lategame: guestView(plan, a) }, relayGuest()]]) {
    const refused = [];
    assert.equal(await playerRunHost({ mode: 'lategame_solo', nativeConfig, multiplayer },
      { prebuilt: true, folder: dir, root: dir, emit: event => refused.push(event), client: never, spawnHost: never }), 1);
    assert.deepEqual(refused, [{ state: 'failed', error: 'LateGame Arena se joue uniquement sur les serveurs SaturnFN.' }, { state: 'ended' }]);
  }
  // Solo stays hosted by the player's own Mac; a LateGame table, which its native host cannot print, would not be relayed.
  const host = fakeHost(), solo = [];
  const hosting = playerRunHost({ mode: 'solo', nativeConfig: serverConfig() },
    { prebuilt: true, folder: dir, root: dir, emit: event => solo.push(event), client: () => ({ pid: 42 }), spawnHost: host.spawnHost });
  await tick();
  assert.deepEqual(host.child.args.slice(0, 3), ['--attach', '--playlist', 'solo']);
  host.say('FORT_LOBBY_EVENT {"state":"lategame","planHash":"' + 'f'.repeat(64) + '","final":true,"inventory":"ok","players":[{"account":"' + 'a'.repeat(32) + '","kills":1,"place":1}]}');
  host.child.emit('exit', 0, null);
  assert.equal(await hosting, 0);
  assert.deepEqual(solo, [{ state: 'ended' }]);
});

test('a landing is tracked only for reserved players and the host forwards one named objective', t => {
  const config = cohortConfig(), dir = folder(t), id = config.reservedPlayers[1];
  config.landingFeats = [id];
  const args = nativeArguments(config, 'duo', 42, { folder: dir });
  assert.ok(args.indexOf('--landing-feat') > args.lastIndexOf('--reserved-player'));
  assert.equal(args[args.indexOf('--landing-feat') + 1], id);
  const report = { state: 'quests', objectives: { ['feat_land_' + id]: 1 } };
  assert.deepEqual(questsEvent(report), report);
  for (const bad of [[id,id], ['3'.repeat(32)], [null]]) {
    assert.throws(() => nativeArguments({ ...config, landingFeats: bad }, 'duo', 42, { folder: dir }));
  }
});
