'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { oggPackets, ue4Opus } = require('../lib/audio');
function page(segments, bytes, flags = 0) { const h = Buffer.alloc(27); h.write('OggS'); h[5] = flags; h.writeUInt32LE(1, 14); h[26] = segments.length; return Buffer.concat([h, Buffer.from(segments), Buffer.from(bytes)]); }
test('Ogg packet lacing handles a packet continued across pages', () => {
  const first = Buffer.alloc(255, 17), second = Buffer.alloc(7, 23);
  const packets = oggPackets(Buffer.concat([page([255], first), page([7, 3], Buffer.concat([second, Buffer.from('end')] ), 1)]));
  assert.equal(packets.length, 2); assert.deepEqual(packets[0], Buffer.concat([first, second])); assert.equal(packets[1].toString(), 'end');
});
test('Ogg parser rejects truncated data and broken continuation', () => {
  assert.throws(() => oggPackets(Buffer.from('OggS')), /truncated/);
  assert.throws(() => oggPackets(page([8], 'short')), /truncated/);
  assert.throws(() => oggPackets(page([3], 'abc', 1)), /continuation/);
  assert.throws(() => oggPackets(page([255], Buffer.alloc(255))), /truncated Ogg packet/);
});
test('UE4OPUS output has the expected native 60 ms packet framing', () => {
  const packets = [Buffer.from([0xf8, 1, 2]), Buffer.from([0xf8, 3])], result = ue4Opus({ rate: 48000, channels: 1, frames: 5760, packets });
  assert.equal(result.header.length, 17); assert.equal(result.header.toString('ascii', 0, 7), 'UE4OPUS');
  assert.equal(result.header.readUInt16LE(8), 48000); assert.equal(result.header.readUInt32LE(10), 5760); assert.equal(result.header.readUInt16LE(15), 2);
  assert.deepEqual(result.data, Buffer.from([3, 0, 0xf8, 1, 2, 2, 0, 0xf8, 3]));
  assert.throws(() => ue4Opus({ rate: 96000, channels: 1, frames: 1, packets }), /dimensions/);
});
