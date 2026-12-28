'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { project, saved, defaultBuild } = require('./paths');
const { prepareRuntime, purgeLegacyBuildData, capLog, pruneFortniteLogBackups } = require('./runtime');
const { withLaunchLock, processAlive } = require('./launch-lock');
const { performanceMode, canReusePerformanceClient, performanceClientEnvironment, displayRefreshRate } = require('./performance');

function backendRequest(route, { method = 'GET', body, token, baseURL = 'http://127.0.0.1:3551' } = {}) {
  return new Promise(resolve => {
    let timer;
    const finish = value => { clearTimeout(timer); resolve(value); };
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(new URL(route, baseURL), { method, headers: {
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      ...(token ? { Authorization: `bearer ${token}` } : {}),
    } }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; if (data.length > 65536) req.destroy(); });
      res.on('error', () => finish(null));
      res.on('end', () => {
        let json; try { json = JSON.parse(data); } catch {}
        finish({ status: res.statusCode, json });
      });
    });
    timer = setTimeout(() => { req.destroy(); finish(null); }, 1500);
    req.on('error', () => finish(null)); req.end(payload);
  });
}
async function health() {
  const response = await backendRequest('/health');
  return response === null ? null : response.status === 200 && response.json?.service ? response.json : { service: 'unknown' };
}
async function checkLocalLogin(request = backendRequest) {
  const login = await request('/account/api/oauth/token', { method: 'POST', body: { grant_type: 'client_credentials' } });
  const token = login?.status === 200 && login.json?.access_token;
  if (typeof token !== 'string' || !token) throw new Error('Le lobby ne répond pas à la connexion. Relance le jeu.');
  let verified;
  try {
    verified = await request('/account/api/oauth/verify', { token });
    if (verified?.status !== 200) throw new Error('La connexion au lobby n’est pas prête. Relance le jeu.');
  } finally {
    const revoked = await request(`/account/api/oauth/sessions/kill/${encodeURIComponent(token)}`, { method: 'DELETE' });
    if (verified?.status === 200 && revoked?.status !== 204)
      throw new Error('Le lobby s’est arrêté pendant la vérification. Relance le jeu.');
  }
}

function savedSupervisor() {
  try { return JSON.parse(fs.readFileSync(path.join(saved, 'backend-pid.json'), 'utf8')).pid; }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
}
function supervisorAlive(pid) {
  if (!processAlive(pid)) return false;
  const result = spawnSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  return result.status === 0 && result.stdout.trim().endsWith(` ${path.join(__dirname, 'backend.js')}`);
}
async function startBackend() {
  capLog(path.join(saved, 'backend-output.log'));
  const log = fs.openSync(path.join(saved, 'backend-output.log'), 'a');
  const child = spawn(process.execPath, [path.join(__dirname, 'backend.js')], {
    cwd: project, detached: true, stdio: ['ignore', log, log],
  });
  try { await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); }); }
  finally { fs.closeSync(log); }
  child.unref();
  fs.writeFileSync(path.join(saved, 'backend-pid.json'), JSON.stringify({ pid: child.pid }));
  return child;
}
async function ensureBackend({ probe = health, start = startBackend, alive = supervisorAlive,
  rememberedPid = savedSupervisor, stop = pid => process.kill(pid, 'SIGTERM'),
  pause = () => new Promise(resolve => setTimeout(resolve, 100)), clientRunning = false } = {}) {
  // Only the repo's offline lobby: an engine for a SaturnFN server ships no lobby code to hash.
  const { computeBackendRevision } = require('./service-version');
  const backendRevision = computeBackendRevision();
  let service = await probe();
  let replaced = false;
  const validate = () => {
    if (service && service.service !== 'FortExternalServer-lobby') throw new Error('Le port 3551 est utilisé par un autre service.');
  };
  validate();
  if (service && (service.backendRevision !== backendRevision || !alive(service.supervisorPid))) {
    if (!Number.isInteger(service.pid) || service.pid <= 0 || service.pid === process.pid)
      throw new Error('Le backend de lobby ouvert est obsolète et son PID est invalide.');
    if (clientRunning) throw new Error('Quitte Fortnite puis relance le jeu pour mettre à jour le lobby.');
    if (service.match && service.match.state !== 'idle') throw new Error('Quitte la partie avant de mettre à jour le backend de lobby.');
    console.log('Mise à jour du lobby…');
    const pid = alive(service.supervisorPid) ? service.supervisorPid : service.pid;
    if (pid === process.pid) throw new Error('PID du superviseur local invalide.');
    stop(pid);
    replaced = true;
    for (let i = 0; i < 100 && service; i++) { await pause(); service = await probe(); validate(); }
    if (service) throw new Error('Le backend précédent ne s’est pas arrêté.');
  }
  let supervisor = replaced ? null : rememberedPid();
  if (!service && !alive(supervisor)) supervisor = (await start()).pid;
  for (let i = 0; i < 100; i++) {
    if (service?.backendRevision === backendRevision && service.ready === true && alive(service.supervisorPid)) return service;
    if (supervisor && !alive(supervisor)) break;
    await pause(); service = await probe(); validate();
  }
  throw new Error('Le lobby n’est pas prêt. Voir son journal : Saved/Lobby/backend-output.log.');
}
function compileRedirect() {
  const source = path.join(__dirname, 'LocalServiceRedirect.mm'), target = path.join(project, 'Binaries/Mac/LocalServiceRedirect.dylib');
  const controllerSource = path.join(__dirname, 'MacGameControllers.mm'), controllerState = path.join(__dirname, 'MacControllerState.h');
  const stretchSource = path.join(__dirname, 'MacStretchedResolution.mm');
  const quitSource = path.join(__dirname, 'MacQuitGuard.mm'), quitState = path.join(__dirname, 'MacQuitGuard.h');
  const matchSource = path.join(project, 'Tools/Match/NativeMacMatch.cpp');
  const damageNumbersSource = path.join(project, 'Tools/Match/MacDamageNumbers.h');
  const mapWidgetSource = path.join(project, 'Tools/Match/MacMapWidget.h');
  const performanceSource = path.join(project, 'Tools/Match/MacPerformance.h');
  const resetOnReleaseSource = path.join(project, 'Tools/Match/MacResetOnRelease.h');
  const preferredSlotsSource = path.join(project, 'Tools/Match/MacPreferredItemSlots.h');
  const guestNetworkSource = path.join(project, 'Tools/Match/MacGuestNetwork.h'), shaderRecordSource = path.join(project, 'Tools/Match/MacShaderRecord.h');
  // SaturnFN's in-game LateGame banner, with the art it embeds (paths relative to the project).
  const spectatorSource = path.join(__dirname, 'MacSpectatorControls.mm');
  const spectatorHeader = path.join(project, 'Tools/Match/MacSpectatorControls.h');
  const bannersSource = path.join(project, 'Tools/Match/MacSaturnBanners.cpp');
  const bannerArt = ['achievement-lategame.png'].map(name => path.join(project, 'Tools/Match/Art', name));
  if (fs.existsSync(target) && [__filename, source, controllerSource, controllerState, quitSource, quitState, stretchSource, matchSource, damageNumbersSource, mapWidgetSource, performanceSource, resetOnReleaseSource, preferredSlotsSource, guestNetworkSource, shaderRecordSource, spectatorSource, spectatorHeader, bannersSource, path.join(project, 'Tools/Match/MacShopLayout.inl'), ...bannerArt]
    .every(file => fs.statSync(target).mtimeMs >= fs.statSync(file).mtimeMs)) return target;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  for (const [command, args] of [
    ['/usr/bin/clang++', ['-std=c++17', '-arch', 'x86_64', '-O2', '-dynamiclib', '-fobjc-arc', '-framework', 'Foundation', '-framework', 'AppKit', '-framework', 'IOKit',
      '-framework', 'QuartzCore', '-framework', 'GameController', stretchSource, source, controllerSource, quitSource, spectatorSource, matchSource, bannersSource, '-o', target]],
    ['/usr/bin/codesign', ['--force', '--sign', '-', target]],
  ]) {
    const result = spawnSync(command, args, { stdio: 'inherit', cwd: project });
    if (result.error || result.status !== 0) throw new Error(`Cannot build local redirect: ${result.error?.message || command}`);
  }
  return target;
}

// A SaturnFN engine ships its binaries already built and signed: never compile there,
// since /usr/bin/make and clang++ open Apple's tools installer on Macs without them.
function resolveRedirect({ prebuilt, root = project }) {
  if (!prebuilt) return compileRedirect();
  const library = path.join(root, 'Binaries/Mac/LocalServiceRedirect.dylib');
  if (![library, path.join(root, 'Binaries/Mac/FortExternalServer')].every(file => fs.existsSync(file)))
    throw new Error('Le moteur SaturnFN est incomplet : réinstalle-le depuis les Paramètres du launcher.');
  return library;
}

/** The SaturnFN server the launcher started this launch for (SATURNFN_SERVICE_URL) and the one-time code of the account's login
 *  (SATURNFN_EXCHANGE_CODE): Fortnite then talks to that server only, and no lobby runs on this Mac. Null for the repo's offline lobby. */
function serverLaunch(env = process.env) {
  const url = env.SATURNFN_SERVICE_URL, code = env.SATURNFN_EXCHANGE_CODE;
  if (!url && !code) return null;
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Adresse du serveur SaturnFN invalide.'); }
  const loopback = ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if (!(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopback)) || parsed.pathname !== '/' || parsed.search)
    throw new Error('Adresse du serveur SaturnFN invalide.');
  if (typeof code !== 'string' || !/^[a-f0-9]{32}$/.test(code)) throw new Error('Code de connexion SaturnFN absent : relance le jeu depuis le launcher.');
  return { url: parsed.origin, code };
}
/** The client's login arguments: the server's exchange code, or the offline lobby's fixed login. */
function authArguments(server) {
  return server ? ['-AUTH_LOGIN=unused', `-AUTH_PASSWORD=${server.code}`, '-AUTH_TYPE=exchangecode']
    : ['-AUTH_LOGIN=local', '-AUTH_PASSWORD=local', '-AUTH_TYPE=epic'];
}
/** Fortnite's whole command line. -skippsoclear: Fortnite's r.ShaderPipelineCache.ClearOSCache=1 deleted macOS's
 *  compiled Metal shader cache at every launch ("Clearing the OS Cache"), so each match compiled its shaders again in
 *  play: 0.5 to 1.1 s freezes. The 13.40 client checks this switch before deleting (binary 0x1052bb670). */
function clientArguments(server, resolution = '') {
  let display = ['-windowed', '-ResX=1600', '-ResY=900'];
  if (resolution) {
    const match = /^([1-9]\d{2,3})x([1-9]\d{2,3})$/.exec(resolution);
    if (!match || +match[1] < 640 || +match[1] > 7680 || +match[2] < 480 || +match[2] > 4320)
      throw new Error('Résolution invalide.');
    display = ['-windowed', '-ForceRes', `-ResX=${match[1]}`, `-ResY=${match[2]}`];
  }
  return [...authArguments(server), '-epicapp=Fortnite', '-epicenv=Prod', '-epiclocale=fr', '-epicportal', '-nosplash', '-log',
    '-skippsoclear', ...display, ...(server ? ['-MULTIHOME=127.0.0.1'] : [])];
}

// An already open offline/older client may have a driver listening on every interface.
function canReuseNetworkClient(previous, server) {
  return previous.loopbackOnly === Boolean(server);
}

function canReuseMatchClient(previous, libraryDigest) {
  return previous.experimentalMatch === true && previous.libraryDigest === libraryDigest;
}

function canReuseResetOnReleaseClient(previous, enabled) {
  return (previous.resetOnRelease === true) === enabled;
}

/** The launcher's « Désactiver la pré-édition » choice: only its exact value 1 turns pre-edit off. */
function disablePreEdit(env = process.env) {
  return env.SATURN_DISABLE_PRE_EDIT === '1';
}

/** The native module reads the choice once at startup; clients from before this setting kept pre-edit. */
function canReusePreEditClient(previous, disabled) {
  return (previous.disablePreEdit === true) === disabled;
}

/** The launcher's « Touches multiples » choice: only its exact value 1 lets one key drive several actions. */
function dualKeybinds(env = process.env) {
  return env.SATURN_DUAL_KEYBINDS === '1';
}

/** The native module reads the choice once at startup; clients from before this setting kept single keybinds. */
function canReuseDualKeybindsClient(previous, enabled) {
  return (previous.dualKeybinds === true) === enabled;
}

function preferredItemSlots(env = process.env) {
  const value = env.SATURN_PREFERRED_ITEM_SLOTS || '';
  if (!value) return '';
  const categories = new Set(['any', 'assault', 'shotgun', 'smg', 'sniper', 'pistol', 'explosive', 'healing', 'utility']);
  const slots = value.split(',');
  if (slots.length !== 5 || slots.some(category => !categories.has(category)))
    throw new Error('Emplacements d’inventaire invalides.');
  return slots.join(',');
}

function canReusePreferredSlotsClient(previous, slots) {
  return (previous.preferredItemSlots ?? '') === slots;
}

async function launchUnlocked(buildRoot, backendOnly, experimentalMatch) {
  const stretchedResolution = process.env.SATURN_STRETCHED_RESOLUTION || '';
  const performance = performanceMode();
  const resetOnRelease = process.env.SATURN_RESET_ON_RELEASE === '1';
  const preEditDisabled = disablePreEdit();
  const sharedKeys = dualKeybinds();
  const inventorySlots = preferredItemSlots();
  const server = serverLaunch();
  if (server && backendOnly) throw new Error('Aucun lobby ne tourne sur ce Mac avec un serveur SaturnFN.');
  const prebuilt = process.env.FORT_PREBUILT === '1';
  if (prebuilt && !server) throw new Error('Lance le jeu depuis le launcher connecté au serveur SaturnFN.');
  if (prebuilt) { purgeLegacyBuildData(saved); pruneFortniteLogBackups(); }
  // Only the repository's offline mode extracts the pak catalog. Online clients get their match configuration from the VPS.
  if (!server) require('./prepare').prepare(buildRoot);
  if (experimentalMatch && !prebuilt) {
    const result = spawnSync('/usr/bin/make', ['-f', 'Makefile.mac', '-j4', 'all'], { cwd: project, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error('La compilation du host BR a échoué.');
  }
  const library = resolveRedirect({ prebuilt });
  // Prepare the potentially slow disk mirror before checking login readiness.
  const executable = backendOnly ? null : prepareRuntime(buildRoot, saved);
  const libraryDigest = crypto.createHash('sha256').update(fs.readFileSync(library)).digest('hex');
  const pidFile = path.join(saved, 'client-pid.json');
  let existingClient;
  if (fs.existsSync(pidFile)) {
    const previous = JSON.parse(fs.readFileSync(pidFile));
    if (Number.isInteger(previous.pid) && typeof previous.executable === 'string') {
      const running = spawnSync('/bin/ps', ['-p', String(previous.pid), '-o', 'comm='], { encoding: 'utf8' });
      if (running.status === 0 && running.stdout.trim() === previous.executable) {
        if (!backendOnly && !canReuseNetworkClient(previous, server))
          throw new Error('Quitte Fortnite puis relance le jeu pour appliquer la protection réseau de l’hôte.');
        if (!backendOnly && (previous.stretchedResolution || '') !== stretchedResolution)
          throw new Error('Quitte Fortnite puis relance le jeu pour appliquer la résolution.');
        if (!backendOnly && !canReusePerformanceClient(previous, performance))
          throw new Error('Quitte Fortnite puis relance le jeu pour appliquer le changement de mode Potato.');
        if (!backendOnly && !canReuseResetOnReleaseClient(previous, resetOnRelease))
          throw new Error('Quitte Fortnite puis relance le jeu pour appliquer le changement de Reset on Release.');
        if (!backendOnly && !canReusePreEditClient(previous, preEditDisabled))
          throw new Error('Quitte Fortnite puis relance le jeu pour appliquer le changement de pré-édition.');
        if (!backendOnly && !canReuseDualKeybindsClient(previous, sharedKeys))
          throw new Error('Quitte Fortnite puis relance le jeu pour appliquer le changement de touches multiples.');
        if (!backendOnly && !canReusePreferredSlotsClient(previous, inventorySlots))
          throw new Error('Quitte Fortnite puis relance le jeu pour appliquer les emplacements d’inventaire.');
        if (!backendOnly && (previous.executable !== executable || previous.libraryDigest !== libraryDigest ||
            (experimentalMatch && !canReuseMatchClient(previous, libraryDigest))))
          throw new Error('Quitte Fortnite puis relance le jeu : la fenêtre ouverte n’a pas la version actuelle du moteur de parties.');
        existingClient = previous;
      }
    }
  }
  if (server) console.log(`Serveur SaturnFN : ${server.url}. Lance Solo, Duo ou Sections avec Jouer.`);
  else {
    const service = await ensureBackend({ clientRunning: Boolean(existingClient) });
    await checkLocalLogin();
    console.log(`Service de lobby actif : ${service.cosmetics} cosmétiques. Lance Solo, Duo ou Sections avec Jouer.`);
  }
  if (backendOnly) return;
  if (existingClient) {
    console.log(`Fortnite est déjà ouvert (PID ${existingClient.pid}).`); return existingClient;
  }
  const refreshRate = performance ? displayRefreshRate() : null;
  if (performance) console.log(`Mode Potato activé. Modèles low poly, textures très floues, résolution 3D du jeu conservée, FPS calés sur l’écran (${refreshRate || 60}) et replays désactivés.`);
  capLog(path.join(saved, 'client-output.log'));
  const log = fs.openSync(path.join(saved, 'client-output.log'), 'a');
  const env = { ...process.env, ...performanceClientEnvironment(performance, refreshRate), DYLD_INSERT_LIBRARIES: library,
    SATURN_STRETCHED_RESOLUTION: stretchedResolution,
    SATURN_RESET_ON_RELEASE: resetOnRelease ? '1' : '0',
    SATURN_DISABLE_PRE_EDIT: preEditDisabled ? '1' : '0',
    SATURN_DUAL_KEYBINDS: sharedKeys ? '1' : '0',
    SATURN_PREFERRED_ITEM_SLOTS: inventorySlots,
    FORT_MAC_MATCH_EXPERIMENTAL: experimentalMatch ? '1' : '' };
  // LocalServiceRedirect.dylib reads SATURNFN_SERVICE_URL; the code is single-use and already in the arguments.
  delete env.SATURNFN_EXCHANGE_CODE;
  // The LAN developer opt-out must never disable the online client's join guard.
  if (server) delete env.SATURNFN_DIRECT_JOIN;
  if (!server) delete env.SATURNFN_SERVICE_URL;
  const client = spawn(executable, clientArguments(server, stretchedResolution), {
    cwd: path.dirname(executable), env, detached: true, stdio: ['ignore', log, log],
  });
  try { await new Promise((resolve, reject) => { client.once('spawn', resolve); client.once('error', reject); }); }
  finally { fs.closeSync(log); }
  client.unref();
  const metadata = { pid: client.pid, executable, experimentalMatch, libraryDigest, loopbackOnly: Boolean(server), performanceMode: performance, stretchedResolution, resetOnRelease, disablePreEdit: preEditDisabled, dualKeybinds: sharedKeys, preferredItemSlots: inventorySlots };
  fs.writeFileSync(pidFile, JSON.stringify(metadata));
  console.log(`Client démarré (PID ${client.pid}). Le premier chargement sous Rosetta peut prendre quelques minutes.`);
  return metadata;
}
async function launch(buildRoot = defaultBuild, backendOnly = false, experimentalMatch = true) {
  return withLaunchLock(saved, () => launchUnlocked(buildRoot, backendOnly, experimentalMatch));
}
if (require.main === module) launch(process.argv.slice(2).find(arg => !arg.startsWith('--')) || defaultBuild, process.argv.includes('--backend-only'), !process.argv.includes('--lobby-only')).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { launch, health, compileRedirect, resolveRedirect, canReuseMatchClient, canReuseNetworkClient, canReuseResetOnReleaseClient, disablePreEdit, canReusePreEditClient, dualKeybinds, canReuseDualKeybindsClient, preferredItemSlots, canReusePreferredSlotsClient, ensureBackend, checkLocalLogin, backendRequest, serverLaunch, authArguments, clientArguments };
