import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { HOST_RULE, localAddresses, readTwoMacTest, validTestHost, writeTwoMacTest } from '../src/main/two-mac';

// The lobby reads what the launcher writes (Tools/Lobby/matchmaking.js readTestMode).
const require = createRequire(import.meta.url);
const { readTestMode } = require('../../Tools/Lobby/matchmaking.js');

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'saturn-two-mac-')); dirs.push(dir); return dir; };

test('a guest must name another Mac: an IPv4 address or a host name, never this one', () => {
  for (const host of ['192.168.1.20', '10.20.0.2', 'mac-de-nova.local']) expect(validTestHost(host)).toBe(true);
  for (const host of ['127.0.0.1', 'localhost', '192.168.1.20:7777', '300.1.1.1', 'a b', '']) expect(validTestHost(host)).toBe(false);
});

test('this Mac’s reachable addresses leave loopback and IPv6 out', () => {
  expect(localAddresses({
    lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0', mac: '', cidr: null }],
    en0: [{ address: '192.168.1.42', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '', cidr: null },
      { address: 'fe80::1', family: 'IPv6', internal: false, netmask: 'ffff::', mac: '', cidr: null, scopeid: 4 }],
    utun4: [{ address: '10.20.0.2', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '', cidr: null }],
  } as any)).toEqual(['192.168.1.42', '10.20.0.2']);
});

test('the role goes to the file the lobby reads at the next Jouer', () => {
  const saved = temp();
  expect(readTwoMacTest(saved, [])).toEqual({ role: 'off', host: '', addresses: [] });
  expect(writeTwoMacTest(saved, 'host')).toEqual({ ok: true });
  expect(readTestMode(saved)).toEqual({ role: 'host', guests: 1 });
  expect(writeTwoMacTest(saved, 'guest', ' 192.168.1.20 ')).toEqual({ ok: true });
  expect(readTwoMacTest(saved, ['192.168.1.42'])).toEqual({ role: 'guest', host: '192.168.1.20', addresses: ['192.168.1.42'] });
  expect(readTestMode(saved)).toEqual({ role: 'guest', host: '192.168.1.20' });
  expect(writeTwoMacTest(saved, 'guest', '127.0.0.1')).toEqual({ ok: false, reason: HOST_RULE });
  // A refused address keeps the previous role.
  expect(readTestMode(saved)).toEqual({ role: 'guest', host: '192.168.1.20' });
  expect(writeTwoMacTest(saved, 'off')).toEqual({ ok: true });
  expect(existsSync(join(saved, 'multiplayer-test.json'))).toBe(false);
  expect(readTestMode(saved)).toBeNull();
  writeFileSync(join(saved, 'multiplayer-test.json'), '{broken');
  expect(readTwoMacTest(saved, []).role).toBe('off');
});
