'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { launch } = require('../Lobby/launch');
const { project, saved, defaultBuild } = require('../Lobby/prepare');
const { readIdentity, accountDir } = require('../Lobby/profiles');

const { hostArguments } = require('./arguments');
const { performanceHostArguments } = require('../Lobby/performance');

function parseArguments(args) {
  const mode = args[0];
  if (!['solo', 'duo', 'squad', 'arena', 'lategame_solo', 'lategame_duo'].includes(mode)) throw new Error('Usage : node Tools/Match/start.js solo|duo|squad|arena|lategame_solo|lategame_duo [--build-root <dossier>] [--bots 0..99] [--dry-run]');
  const result = { mode, buildRoot: defaultBuild, dryRun: false };
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--dry-run') result.dryRun = true;
    else if (args[i] === '--bots' && /^\d{1,2}$/.test(args[i + 1] || '')) result.bots = Number(args[++i]);
    else if (args[i] === '--build-root' && args[i + 1] && !args[i + 1].startsWith('--')) result.buildRoot = path.resolve(args[++i]);
    else throw new Error(`Argument inconnu ou incomplet : ${args[i]}`);
  }
  if (mode === 'arena' || mode.startsWith('lategame_')) {
    if (result.bots !== undefined && result.bots !== 0) throw new Error('L’arène interdit tous les bots.');
    result.bots = 0;
  }
  return result;
}


/** A developer's LateGame match on this Mac alone: the VPS's own plan code, with a seat for the local player and one for a missing opponent. */
function developerLateGamePlan(mode) {
  if (!mode.startsWith('lategame_')) return [];
  const { createLateGame, planHash } = require('../../Server/Multiplayer/lategame-manager');
  const { lateGameLines, writePrivate } = require('./native-config');
  const local = readIdentity(saved).accountId;
  const plan = createLateGame().plan(mode, crypto.randomBytes(16).toString('hex'), [{ accountId: local, partyKey: null }, { accountId: 'f'.repeat(32), partyKey: null }]);
  return ['--lategame-plan', writePrivate(saved, 'lategame-plan.txt', lateGameLines({ lategame: plan, planHash: planHash(plan) }, { minHumans: 1 }))];
}

/** A developer's Solo, Duo or Squads match follows a plan drawn by the VPS's own code too (Server/Multiplayer/br-plan.js). */
function developerBattleRoyalePlan(mode, bots) {
  if (!['solo', 'duo', 'squad'].includes(mode)) return [];
  const { buildBattleRoyalePlan, planHash } = require('../../Server/Multiplayer/br-plan');
  const { battleRoyaleLines, writePrivate } = require('./native-config');
  const plan = buildBattleRoyalePlan({ mode, matchId: crypto.randomBytes(16).toString('hex'), humans: 1, ...(bots === undefined ? {} : { bots }) });
  return ['--bots', String(plan.bots), '--br-plan', writePrivate(saved, 'br-plan.txt', battleRoyaleLines({ br: plan, brPlanHash: planHash(plan) }))];
}

async function start(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  const readProfile = () => JSON.parse(fs.readFileSync(path.join(accountDir(saved, readIdentity(saved).accountId), 'profiles.json'), 'utf8'));
  // Validate the locker and mode before opening or altering the client.
  hostArguments(options.mode, readProfile(), undefined, options.bots);
  if (options.dryRun) {
    console.log(JSON.stringify({ experimental: true, mode: options.mode, buildRoot: options.buildRoot,
      executable: path.join(project, 'Binaries/Mac/FortExternalServer'), args: hostArguments(options.mode, readProfile(), undefined, options.bots) }, null, 2));
    return;
  }
  const compile = spawnSync('/usr/bin/make', ['-f', 'Makefile.mac', '-j4', 'all'], { cwd: project, stdio: 'inherit' });
  if (compile.error || compile.status !== 0) throw new Error('La compilation du serveur a échoué.');
  const client = await launch(options.buildRoot, false, true);
  const host = spawn(path.join(project, 'Binaries/Mac/FortExternalServer'), [...hostArguments(options.mode, readProfile(), client.pid, options.bots),
    ...performanceHostArguments(client), ...developerLateGamePlan(options.mode), ...developerBattleRoyalePlan(options.mode, options.bots)], {
    cwd: project, stdio: 'inherit',
  });
  console.log(options.mode === 'arena' ? 'Arène S13 : aucun bot, attente illimitée de deux joueurs humains avant le départ. Q arrête le serveur.'
    : `BR ${options.mode} expérimental : chargement d’Apollo puis initialisation du joueur local. B démarre le bus, Q arrête le serveur.`);
  const stop = () => host.kill('SIGTERM');
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  await new Promise((resolve, reject) => {
    host.once('error', reject);
    host.once('exit', (code, signal) => code === 0 || signal === 'SIGTERM' ? resolve() : reject(new Error(`Le serveur s’est arrêté (${code ?? signal}).`)));
  });
  process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
}

if (require.main === module) start().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { parseArguments, hostArguments, start };
