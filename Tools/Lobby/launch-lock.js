'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; if (error.code === 'EPERM') return true; throw error; }
}

// Serialize double-clicks, including runtime preparation and backend replacement.
async function withLaunchLock(directory, action, timeoutMs = 300000) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'launch.lock');
  const owner = String(process.pid);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    // macOS shlock atomically acquires a PID lock and reclaims dead owners.
    const result = spawnSync('/usr/bin/shlock', ['-p', owner, '-f', file], { encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status === 0) break;
    if (Date.now() >= deadline) throw new Error('Un autre lancement de Fortnite est encore en cours.');
    await delay(100);
  }
  try { return await action(); }
  finally {
    try { if (fs.readFileSync(file, 'utf8').trim() === owner) fs.unlinkSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
module.exports = { withLaunchLock, processAlive };
