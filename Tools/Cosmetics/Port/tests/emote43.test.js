'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { lockedLeaderYaw } = require('../emote43');

test('a leader with a locked heading has the follower on the side of the authored offset', () => {
  assert.equal(lockedLeaderYaw({ x: -130, y: 0, z: 0 }), 180); // Aura Transfer: behind
  assert.equal(lockedLeaderYaw({ x: 90, y: 0, z: 0 }), 0);
  assert.equal(lockedLeaderYaw(undefined), 0);
  // The follower's bearing in the turned leader's frame is the offset's own angle.
  for (const offset of [{ x: 90, y: 75 }, { x: -20, y: -60 }, { x: 0, y: 50 }]) {
    const bearing = -lockedLeaderYaw(offset) * Math.PI / 180, length = Math.hypot(offset.x, offset.y);
    assert.ok(Math.abs(Math.cos(bearing) * length - offset.x) < 1e-9 && Math.abs(Math.sin(bearing) * length - offset.y) < 1e-9);
  }
});
