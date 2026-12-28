'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { soundNodeTail } = require('../sounds');
test('cooked Mac SoundNode serialization retains strip flags and the WavePlayer hard reference', () => {
  // Native13 fixture: the original WavePlayer has UObject GUID flag0,
  // stripped editor data 01 00, and its hard SoundWave import -42.
  assert.equal(soundNodeTail(-42).toString('hex'), '000000000100d6ffffff');
  assert.equal(soundNodeTail().toString('hex'), '000000000100');
  assert.equal(soundNodeTail(-7).readInt32LE(6), -7);
});
