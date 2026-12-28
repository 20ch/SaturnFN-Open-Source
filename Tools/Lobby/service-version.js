'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
function computeBackendRevision({ savedDir = path.resolve(__dirname, '../../Saved/Lobby') } = {}) {
  const hash = crypto.createHash('sha256');
  const add = (name, file) => hash.update(name + '\0').update(fs.readFileSync(file)).update('\0');
  for (const file of ['server.js', 'backend.js', 'sessions.js', 'matchmaking.js', 'match-stats.js', 'xmpp.js', 'social.js', 'qos.js',
    'profiles.js', 'season.js', 'cosmetic-ports.js', '../Match/arguments.js']) add(file, path.join(__dirname, file));
  // Both the content and the prepared catalog are loaded once at startup.
  const season = path.join(__dirname, 'Season13');
  for (const file of fs.readdirSync(season).filter(name => name.endsWith('.json')).sort()) add(file, path.join(season, file));
  for (const file of ['cosmetics.json', 'cosmetic-metadata.json', 'cosmetic-ports.json']) {
    const full = path.join(savedDir, file); if (fs.existsSync(full)) add(file, full);
  }
  return hash.digest('hex');
}
// Snapshot at startup; an old backend must not advertise source code it has not loaded.
module.exports = { backendRevision: computeBackendRevision(), computeBackendRevision };
