'use strict';

// One match per instance. Store 4 samples/s in small blocks, never the raw launcher request.
// Native rows are [account, x,y,z (dm), yaw,pitch (0.1°), health,shield,kills,flags,team].
// The exported track contains only the reported player and the relative position of the nearest human opponent.
const STRIDE = 30, BLOCK = 240, LIMIT = 4 * 60 * 60;
const bounds = [1000000, 1000000, 1000000, 1800, 1800, 255, 255, 255, 31, 255];
function validRow(row) {
  return Array.isArray(row) && row.length === 11 && typeof row[0] === 'string' &&
    bounds.every((limit, i) => Number.isInteger(row[i + 1]) && row[i + 1] >= (i < 5 ? -limit : 0) && row[i + 1] <= limit);
}

class MatchReplay {
  constructor(group) {
    this.matchId = group.matchId;
    this.mode = group.host.mode;
    this.dedicated = !!group.dedicated;
    this.players = new Map();
    this.last = -250;
  }
  join(accountId, job) {
    if (!this.players.has(accountId)) this.players.set(accountId, { job, requests: new Set(), blocks: [], length: 0 });
  }
  append({ at, rows }, elapsed) {
    if (!Number.isInteger(at) || at > 0x7fffffff || at < this.last + 250 || at > elapsed + 5000 || !Array.isArray(rows) ||
        !rows.length || rows.length > 60 || !rows.every(validRow) || new Set(rows.map(row => row[0])).size !== rows.length) return false;
    const known = rows.filter(row => this.players.has(row[0]));
    if (!known.length) return false;
    this.last = at;
    for (const [id, x, y, z, yaw, pitch, hp, shield, kills, flags, team] of known) {
      const track = this.players.get(id);
      if (track.length >= LIMIT) continue;
      const offset = track.length % BLOCK * STRIDE;
      if (!offset) track.blocks.push(Buffer.alloc(BLOCK * STRIDE));
      const data = track.blocks.at(-1);
      data.writeUInt32LE(at, offset);
      data.writeInt32LE(x, offset + 4);
      data.writeInt32LE(y, offset + 8);
      data.writeInt32LE(z, offset + 12);
      data.writeInt16LE(yaw, offset + 16);
      data.writeInt16LE(pitch, offset + 18);
      data.set([hp, shield, kills, flags], offset + 20);
      let nearest = 3000 ** 2; // 300 m
      for (const other of known) {
        if (other[0] === id || other[10] === team || (other[9] & 24)) continue;
        const dx = other[1] - x, dy = other[2] - y, dz = other[3] - z;
        const distance = dx * dx + dy * dy + dz * dz;
        if (distance >= nearest) continue;
        nearest = distance;
        data.writeInt16LE(dx, offset + 24);
        data.writeInt16LE(dy, offset + 26);
        data.writeInt16LE(dz, offset + 28);
      }
      track.length++;
    }
    return true;
  }
  snapshot(accountId) {
    const track = this.players.get(accountId);
    return track?.length ? Buffer.concat(track.blocks, track.length * STRIDE).toString('base64') : null;
  }
}
module.exports = { MatchReplay, STRIDE };
