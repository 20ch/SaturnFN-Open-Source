'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');

// Keep the local login service available if its process exits unexpectedly.
// The launcher terminates this supervisor when installing a newer backend.
function superviseBackend({ start = () => spawn(process.execPath, [path.join(__dirname, 'server.js')], {
  stdio: 'inherit', env: { ...process.env, FORT_LOBBY_SUPERVISOR_PID: String(process.pid) },
}), delayMs = 250, maxRestarts = 5, windowMs = 60000, log = console } = {}) {
  let child, timer, stopping = false;
  const restarts = [];
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  function run() {
    let settled = false;
    const ended = reason => {
      if (settled) return;
      settled = true; child = null;
      if (stopping) return finish(0);
      const now = Date.now();
      while (restarts.length && restarts[0] < now - windowMs) restarts.shift();
      if (restarts.length >= maxRestarts) {
        log.error('Le lobby s’arrête de façon répétée. Voir Saved/Lobby/backend-output.log.');
        return finish(1);
      }
      restarts.push(now);
      log.error(`Redémarrage du lobby (${reason}).`);
      timer = setTimeout(run, delayMs * restarts.length);
    };
    try {
      child = start();
      child.once('error', error => ended(error.message));
      child.once('exit', (code, signal) => ended(signal || `code ${code}`));
    } catch (error) { ended(error.message); }
  }
  run();
  return { done, stop() {
    stopping = true; clearTimeout(timer);
    if (child) child.kill('SIGTERM');
    else finish(0);
  } };
}

if (require.main === module) {
  const supervisor = superviseBackend();
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => supervisor.stop());
  // Closing the launcher's Terminal window must not interrupt local login.
  process.on('SIGHUP', () => {});
  supervisor.done.then(code => { process.exitCode = code; });
}
module.exports = { superviseBackend };
