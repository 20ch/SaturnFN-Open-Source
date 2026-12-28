'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { atomicJSON } = require('./profiles');

// Played matches for the SaturnFN launcher's account page (Saved/Lobby/stats.json).
class MatchStats {
  constructor(saved, { now = () => new Date(), limit = 200 } = {}) {
    this.file = path.join(saved, 'stats.json'); this.now = now; this.limit = limit;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = data && data.schema === 1 && Array.isArray(data.matches) ? data : { schema: 1, matches: [] };
    } catch { this.data = { schema: 1, matches: [] }; }
  }
  read() { return this.data; }
  start(job, xpGained) {
    const matches = this.data.matches;
    matches.push({ id: job.matchId, mode: job.mode, startedAt: this.now().toISOString(), endedAt: null,
      durationSeconds: 0, xpGained, result: null });
    if (matches.length > this.limit) matches.splice(0, matches.length - this.limit);
    atomicJSON(this.file, this.data);
  }
  finish(job, result) {
    const match = this.data.matches.findLast(entry => entry.id === job.matchId && entry.endedAt === null);
    if (!match) return;
    const ended = this.now();
    match.endedAt = ended.toISOString();
    match.durationSeconds = Math.max(0, Math.round((ended - new Date(match.startedAt)) / 1000));
    match.result = result;
    atomicJSON(this.file, this.data);
  }
}
module.exports = { MatchStats };
