'use strict';

// The two clients serialize the simple collision primitives and constraint
// instances as properties. Chaos solver settings have no PhysX counterpart.
const physicsRules = {
  PhysicsAsset: properties => properties.filter(p => !['SolverSettings', 'ThumbnailInfo'].includes(p.name)),
  KTaperedCapsuleElem: properties => {
    if (properties.some(p => ['Width', 'bOneSidedCollision'].includes(p.name) && p.value))
      throw Error('Tapered capsule has Chaos-only collision geometry');
    return properties.filter(p => !['Width', 'bOneSidedCollision'].includes(p.name));
  },
};

function physicsTail(cursor, { end, export: entry }, bodyCount) {
  const start = cursor.at, count = cursor.i32();
  if (count < 0 || count > bodyCount * bodyCount || end - cursor.at !== count * 12)
    throw Error(entry.name + ': invalid collision-disable table size');
  for (let i = 0; i < count; i++) {
    if (cursor.u32() >= bodyCount || cursor.u32() >= bodyCount || cursor.u32() > 1)
      throw Error(entry.name + ': invalid collision-disable table entry');
  }
  return cursor.buffer.subarray(start, end);
}

function bodyTail(cursor, { end, export: entry }) {
  const data = cursor.take(end - cursor.at);
  if (data.length !== 28 || data.readUInt32LE(16) !== 1 || data.readBigUInt64LE(20) !== 0n)
    throw Error(entry.name + ': cooked collision data requires a Chaos-to-PhysX converter');
  return data;
}

module.exports = { physicsRules, physicsTail, bodyTail };
