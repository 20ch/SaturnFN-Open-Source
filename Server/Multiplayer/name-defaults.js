'use strict';
const { inflateSync, deflateSync } = require('node:zlib');

const header = Buffer.from('4543464419f6000001000000', 'hex');
const tags = ['bAnonymousMode', 'bHideOtherPlayerNames'].map(name => {
  const length = Buffer.alloc(4);
  length.writeUInt32LE(name.length + 1);
  return Buffer.concat([length, Buffer.from(name + '\0\r\0\0\0BoolProperty'), Buffer.alloc(9)]);
});

// Season 13 saves omit false settings. Preserve offsets, all other values and the ECFD envelope.
function nameDefaults(data) {
  if (data.length < 17 || !data.subarray(0, 12).equals(header)) return null;
  const size = data.readUInt32LE(12);
  if (size < 4 || size > 4 * 1024 * 1024) return null;
  let decoded;
  try { decoded = inflateSync(data.subarray(16), { maxOutputLength: size, info: true }); }
  catch { return null; }
  const raw = decoded.buffer;
  if (decoded.engine.bytesWritten !== data.length - 16 || raw.length !== size || raw.readUInt32LE(0) !== 0x8c1809a0) return null;
  let changes = 0;
  for (const tag of tags) {
    const pos = raw.indexOf(tag);
    if (pos < 0) continue;
    const offset = pos + tag.length;
    if (raw.lastIndexOf(tag) !== pos || raw[offset + 1] !== 0 || raw[offset] > 1) return null;
    if (raw[offset]) { raw[offset] = 0; changes++; }
  }
  return { changes, data: changes ? Buffer.concat([data.subarray(0, 16), deflateSync(raw)]) : data };
}
module.exports = { nameDefaults };
