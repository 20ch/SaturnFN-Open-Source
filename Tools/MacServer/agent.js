'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { Slot, readConfig, SERVER_CVARS, startServiceProxy } = require('../Darling/match-server');

function macConfig(env = process.env) {
  if (!env.SATURN_GAME_ROOT || /[\r\n]/.test(env.SATURN_GAME_ROOT)) throw Error('SATURN_GAME_ROOT requis');
  const config = readConfig({ ...env, SATURN_SLOT: '1', SATURN_DIRECT: '0', SATURN_DIRECT_PORT: '7790' });
  if (!config.server.startsWith('https:')) throw Error('VPS HTTPS requis');
  const work = path.resolve('Saved/MacServer');
  return { ...config, work, logs: path.join(work, 'logs'), hostDir: path.resolve('Binaries/Mac'),
    gameRoot: path.resolve(config.gameRoot), mapPath: file => path.resolve(file) };
}

function childEnv() {
  return Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]));
}

class MacSlot extends Slot {
  constructor(config, runner = cp, signal = process.kill) {
    super(config);
    this.runner = runner;
    this.signal = signal;
    this.children = new Map();
  }

  launch(args, options) {
    if (this.stopping) throw Error('Arrêt en cours');
    const child = this.runner.spawn('/usr/bin/arch', ['-x86_64', ...args], { detached: true, ...options });
    const closed = new Promise(resolve => child.once('close', code => {
      this.killGroup(child, 'SIGKILL');
      this.children.delete(child);
      resolve(code);
    }));
    this.children.set(child, closed);
    child.on('error', error => console.error('Échec du processus Mac', error.code));
    return child;
  }

  killGroup(child, signal) {
    if (child.pid > 1 && this.children.has(child)) {
      try { this.signal(-child.pid, signal); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }

  terminate(child) {
    const closed = this.children.get(child);
    if (!closed) return Promise.resolve();
    this.killGroup(child, 'SIGTERM');
    const timer = setTimeout(() => this.killGroup(child, 'SIGKILL'), 5000);
    return closed.finally(() => clearTimeout(timer));
  }

  gameLog() { return path.join(this.game.logDir, 'client.log'); }

  async launchGame(code) {
    await this.previousGame;
    if (this.stopping) throw Error('Arrêt en cours');
    const { logs, gameRoot, hostDir } = this.config;
    const logDir = fs.mkdtempSync(path.join(logs, 'game-'));
    const exe = path.join(gameRoot, 'FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping');
    fs.rmSync(this.directCallsFlag, { force: true });
    const fd = fs.openSync(path.join(logDir, 'client.log'), 'wx', 0o600);
    let child;
    try {
      // arch is a system executable. Set DYLD on the target via arch -e.
      child = this.launch(['-e', 'DYLD_INSERT_LIBRARIES=' + path.join(hostDir, 'LocalServiceRedirect.dylib'), exe,
        '-MULTIHOME=127.0.0.1', '-nullrhi', '-nosound', '-unattended', '-nosplash', '-skippsoclear',
        '-epicapp=Fortnite', '-epicenv=Prod', '-epicportal', '-AUTH_LOGIN=unused', '-AUTH_PASSWORD=' + code,
        '-AUTH_TYPE=exchangecode', '-log', '-stdout', '-FullStdOutLogOutput'], {
        cwd: path.dirname(exe), stdio: ['ignore', fd, fd], env: { ...childEnv(), FORT_MAC_MATCH_EXPERIMENTAL: '1',
          SATURNFN_SERVICE_URL: this.serviceProxy.url, SATURN_DIRECT_CALLS_FLAG: this.directCallsFlag,
          SATURN_PERFORMANCE_CVARS: Object.entries(SERVER_CVARS).map(pair => pair.join('=')).join('\n') } });
    } finally { fs.closeSync(fd); }
    const game = this.game = { child, logDir, pid: null, exited: false, matches: 0 };
    const exited = () => {
      if (game.exited) return;
      game.exited = true;
      if (this.game !== game || this.stopping) return;
      if (this.match) this.match.abort.abort();
      else if (game.searching && !game.replacing) this.scheduleRestart('jeu arrêté');
    };
    child.once('exit', exited);
    child.once('error', exited);
    await this.waitFor(() => this.gameLogSince(0).includes('LoadMap(/Game/Maps/Frontend)'), 300, 'menu principal');
    game.pid = { darwin: child.pid };
    await this.search();
    game.searching = true;
    if (game.exited && !this.match) throw Error('Jeu arrêté');
  }

  stopGame() {
    if (!this.game) return;
    this.previousGame = this.terminate(this.game.child);
    this.game = null;
  }

  // A fresh process releases the previous map's memory on the 8 GB machine.
  scheduleNextSearch(reason) {
    if (this.game) this.game.replacing = true;
    if (!this.stopping) this.scheduleRestart(reason);
  }

  probe(command) {
    const result = this.runner.spawnSync('/usr/bin/arch', ['-x86_64', path.join(this.config.hostDir, 'MacReflectProbe'),
      String(this.game.pid.darwin), command], { env: childEnv(), encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' });
    return (result.stdout || '') + (result.stderr || '');
  }

  openRelay(relay, signal) {
    const url = new URL(relay.url);
    if (url.protocol !== 'wss:' || url.host !== new URL(this.config.server).host) throw Error('Relais hors VPS');
    return super.openRelay(relay, signal);
  }

  async spawnHost(job, args, abort, report) {
    abort.signal.throwIfAborted();
    const fd = fs.openSync(path.join(this.game.logDir, 'host.log'), 'a', 0o600);
    try {
      const host = this.launch([path.join(this.config.hostDir, 'FortExternalServer'), ...args],
        { env: childEnv(), stdio: ['ignore', 'pipe', fd] });
      this.readHostEvents(host, fd, report);
      const stop = () => void this.terminate(host);
      abort.signal.addEventListener('abort', stop, { once: true });
      try { return await this.children.get(host); }
      finally { abort.signal.removeEventListener('abort', stop); }
    } finally { fs.closeSync(fd); }
  }

  async shutdown() {
    this.stopping = true;
    this.match?.abort.abort();
    this.serviceProxy?.close();
    // Let the host detach while the game is still alive.
    if (this.match && this.game) {
      await Promise.all([...this.children].filter(([child]) => child !== this.game?.child).map(([, closed]) => closed));
    }
    await Promise.all([...this.children.keys()].map(child => this.terminate(child)));
  }

  async run() {
    // Reserve the single local proxy before logging in or starting the game.
    this.serviceProxy = await startServiceProxy(this.config.server, 3571);
    const stop = () => {
      if (!this.stopping) void this.shutdown().then(() => process.exit(0));
    };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop);
    process.on('SIGUSR2', () => this.match?.abort.abort());
    process.on('exit', () => {
      for (const child of this.children.keys()) this.killGroup(child, 'SIGKILL');
    });
    await this.api.login();
    void this.listen();
    this.scheduleRestart(null);
  }
}

if (require.main === module) {
  process.umask(0o077);
  new MacSlot(macConfig()).run().catch(error => { console.error(error.message); process.exit(1); });
}
module.exports = { MacSlot, macConfig };
