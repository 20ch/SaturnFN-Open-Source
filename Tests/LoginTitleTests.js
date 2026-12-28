'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { redirect, encodeTitle, build } = require('../Tools/Lobby/build-login-title-pak');
const { nameEntry } = require('../Tools/Cosmetics/Port/lib/package13');

test('login title replaces only the two references without moving cooked offsets', () => {
  const header = name => Buffer.concat([nameEntry('/Game/UI/Foundation/Textures/Logo/' + name),
    nameEntry('I_Fortnite'), nameEntry(name), nameEntry('Logging In...')]);
  const before = header('T-Logo-Wordmark-1024x256');
  assert.deepEqual(redirect(before), header('T-Logo-SaturnFN-1024x256'));
  assert.throws(() => redirect(Buffer.concat([before, before])), /Unexpected/);
  assert.throws(() => redirect(Buffer.alloc(8)), /Unexpected/);
});

test('white title uses BC3 alpha with correct row order and transparent margins', () => {
  const mask = Buffer.alloc(1024 * 256);
  for (let i = 0; i < mask.length; i++) mask[i] = (i * 37 + (i >> 10)) % 256;
  const data = encodeTitle(mask);
  assert.equal(data.length, mask.length);
  for (let at = 0; at < data.length; at += 16) {
    assert.equal(data.readUInt16LE(at + 8), 65535);
    const bits = data.readUIntLE(at + 2, 6);
    for (let j = 0; j < 16; j++) {
      const k = Math.floor(bits / 2 ** (3 * j)) % 8;
      const value = k === 0 ? 255 : k === 1 ? 0 : Math.round(255 * (8 - k) / 7);
      const pos = (Math.floor(at / 4096) * 4 + (j >> 2)) * 1024 + ((at / 16) % 256) * 4 + j % 4;
      assert.ok(Math.abs(value - mask[pos]) <= 19);
    }
  }
  assert.throws(() => encodeTitle(Buffer.alloc(1)), /1024x256/);
});

test('startup redirects the mode selector before packaging the SATURN texture', () => {
  const seen = [];
  const header = Buffer.concat([nameEntry('/Game/UI/Foundation/Textures/Logo/T-Logo-Wordmark-1024x256'),
    nameEntry('T-Logo-Wordmark-1024x256')]);
  const source = { extract(file) {
    if (!file.startsWith('FortniteGame/Content/UI/Login/')) throw Error('Reached texture');
    if (file.endsWith('.uexp')) return Buffer.alloc(0);
    seen.push(file.split('/').pop());
    return header;
  } };
  assert.throws(() => build(source), /Reached texture/);
  assert.deepEqual(seen.sort(), ['SplashScreenWidget.uasset', 'StatusWidget.uasset', 'SubgameSelectScreen.uasset']);
});

test('PLAY tab uses a fresh localization key without moving adjacent labels', () => {
  const { renameTab } = require('../Tools/Lobby/build-login-title-pak');
  const key = '37020CCD402F073607D9D4A9561EF035';
  const input = Buffer.from('PLAY\0' + '\x00'.repeat(5) + '\x01\0\0\0\0!\0\0\0' + key + '\0\x05\0\0\0PLAY\0COMPETE');
  const out = renameTab(input, key);
  assert.equal(out.length, input.length);
  assert.equal(out.includes(key), false);
  assert.equal(out.subarray(0, 5).toString(), 'PLAY\0');
  assert.ok(out.toString().endsWith('\x07\0\0\0SATURN\0COMPETE'));
  assert.throws(() => renameTab(out, key), /Unexpected/);
  assert.throws(() => renameTab(Buffer.concat([input, input]), key), /Unexpected/);
});
