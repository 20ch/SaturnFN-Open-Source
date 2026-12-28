'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { MacSlot, macConfig } = require('../Tools/MacServer/agent');
const env = { SATURN_SERVER_URL: 'https://vps.example', SATURN_SERVER_USERNAME: 'mock',
  SATURN_SERVER_PASSWORD: 'fixture', SATURN_GAME_ROOT: '/fake runtime', SATURN_SLOT: '3',
  SATURN_DIRECT: '1', SATURN_DIRECT_ADDRESS: 'invalid' };

function fixture(t) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-slot-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const processes = [], signals = [];
  const slot = new MacSlot({ ...macConfig(env), work, logs: work }, {
    spawn(bin, args, options) {
      assert.equal(bin, '/usr/bin/arch');
      assert.equal(args[0], '-x86_64');
      assert.equal(options.env.SATURN_SERVER_PASSWORD, undefined);
      const child = Object.assign(new EventEmitter(), { pid: 500 + processes.length, stdout: new EventEmitter(), args });
      processes.push(child);
      if (args.includes('-stdout')) fs.writeSync(options.stdio[1], 'LoadMap(/Game/Maps/Frontend)');
      return child;
    }
  }, (...args) => signals.push(args));
  slot.serviceProxy = { url: 'http://127.0.0.1:3571', close() {} };
  slot.search = async () => {};
  slot.api.report = async () => {};
  return { slot, processes, signals };
}

test('one slot, no direct UDP, only the configured VPS', t => {
  const { slot } = fixture(t);
  assert.equal(slot.config.port, 7777);
  assert.equal(slot.config.direct, null);
  assert.throws(() => slot.openRelay({ url: 'wss://other.example/v1/matchmaking/relay' }), /hors VPS/);
  assert.throws(() => macConfig({ ...env, SATURN_GAME_ROOT: '' }));
});

test('Mac launch, preload, host events, cancel and orderly replacement', async t => {
  const { slot, processes, signals } = fixture(t);
  await slot.launchGame('fake');
  assert.ok(processes[0].args.includes('-MULTIHOME=127.0.0.1'));
  let restarted = 0;
  slot.scheduleRestart = () => restarted++;
  const reports = [];
  slot.api.report = async (_, value) => reports.push(value.state);
  const run = slot.startPreload({ job: 'demo', reservedPlayers: ['a'.repeat(32)] });
  const host = processes[1];
  assert.ok(host.args.includes('--dedicated'));
  assert.ok(host.args.includes('/fake runtime'));
  assert.ok(host.args.includes(path.join(slot.config.work, 'match-arguments.txt')));
  assert.ok(host.args.includes('500'));
  host.stdout.emit('data', Buffer.from('FORT_LOBBY_EVENT {"state":"preloaded"}\n'));
  assert.deepEqual(reports, ['preloaded']);
  slot.cancel('demo');
  assert.deepEqual(signals[0], [-501, 'SIGTERM']);
  host.emit('close', 0);
  await run;
  assert.equal(slot.match, null);
  assert.equal(restarted, 1);
  const done = slot.shutdown();
  assert.deepEqual(signals.at(-1), [-500, 'SIGTERM']);
  processes[0].emit('close', 0);
  await done;
  assert.equal(slot.children.size, 0);
});

test('a stuck child receives group SIGKILL after grace', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { slot, processes, signals } = fixture(t);
  await slot.launchGame('fake');
  slot.stopGame();
  t.mock.timers.tick(5000);
  assert.deepEqual(signals, [[-500, 'SIGTERM'], [-500, 'SIGKILL']]);
  processes[0].emit('close', 1);
  await slot.previousGame;
});
