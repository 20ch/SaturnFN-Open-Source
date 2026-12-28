import { validResolution } from '@shared/resolution';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ACCOUNT_ID_PATTERN, BUILD_VERSION, DISPLAY_NAME_PATTERN, DISPLAY_NAME_RULE, PASSWORD_RULE, USERNAME_RULE } from '@shared/constants';
import { formatBytes } from '@shared/format';
import { systemLanguage } from '@shared/i18n';
import { isPreferredItemSlots } from '@shared/preferred-item-slots';
import type { BuildCheck, FortForgeBuild, FortForgeStatus, GameStatus, Language, LauncherSettings, LauncherState, LauncherUpdateState, Manifest, ManifestStatus, OnlineAccount, OnlineState, Result, SaturnApi,
  SaturnEvent, ShopCatalog, SystemInfo, TaskKind, TaskProgress } from '@shared/types';
import { emptySummary, readAccountSummary, readNews, stopBackend, writeDisplayName } from './account';
import { validateBuild } from './build';
import { LITE_ROOT, LITE_SIZE, type LiteTask } from '@shared/lite';
import { ensureLite, liteFetch, LITE_ORIGIN } from './lite';
import { mountLite, ejectLite } from './lite-volumes';
import { BUBBLE_WRAP_FILES, syncBubbleWrapBuilds } from './bubble-wrap';
import { installServerCosmetics, removeServerCosmetics } from './cosmetic-paks';
import { downloadFile, DownloadError, type DownloadProgress } from './download';
import { archiveEngineVersion, bundledEngineUpdate, engineChanges, installEngineZip, isNewerVersion, readEngineVersion } from './engine';
import { extractZip } from './extract';
import { FortForgeError } from './fortforge';
import { clientRunning, GameLauncher, readGameStatus } from './game';
import { manifestStatus } from './manifest';
import { removeForeignRuntimePaks } from './runtime-paks';
import { engineHostRunner, MatchAgent, type MatchActivity, type RunHost } from './match-agent';
import { OnlineClient, OnlineError, type ArenaStanding, LateGameStandings, type OnlineSession, type ServerPresence } from './online';
import type { LauncherPaths } from './paths';
import { SessionStore, type SecretBox, type StoredSession } from './session-store';
import { secureHttpsFetch } from './secure-fetch';
import { loadSettings, saveSettings } from './settings';
import { detectSystem, freeSpace, installRosetta, requiredSpace } from './system';

export type ControllerApi = Omit<SaturnApi, 'onEvent' | 'initialLanguage' | 'pickBuildFolder' | 'pickInstallDir'
  | 'checkLauncherUpdate' | 'downloadLauncherUpdate' | 'installLauncherUpdate'>;
export type ControllerDeps = {
  replay?: import('./game-replay').GameReplay;
  paths: LauncherPaths; manifestUrl: string; execPath: string; emit: (event: SaturnEvent) => void;
  /** This launcher's version, sent to the SaturnFN server with each request. */
  launcherVersion?: string;
  /** The SaturnFN server (already normalized); null keeps the local account only. */
  serverUrl?: string | null;
  /** The addresses the same server had before (normalized): a session saved for one of them stays signed in. */
  previousServerUrls?: readonly string[];
  /** macOS's language (app.getLocale()), for a launcher whose language is not chosen. */
  locale?: string;
  /** Electron's safeStorage; without it no session is kept. */
  secrets?: SecretBox;
  fetchImpl?: typeof fetch;
  download?: typeof downloadFile;
  extract?: typeof extractZip;
  validate?: typeof validateBuild;
  launcher?: Pick<GameLauncher, 'launch' | 'prepare'>;
  /** Starts the match host the server asks for (Tools/Match/host.js by default). */
  runHost?: RunHost;
  system?: { detect: () => Promise<SystemInfo>; installRosetta: () => Promise<Result>; freeSpace: (dir: string) => Promise<number> };
  readStatus?: () => Promise<Pick<GameStatus, 'backend' | 'client' | 'match'>>;
  stopBackend?: (saved: string) => boolean;
  launcherUpdate?: () => LauncherUpdateState;
  /** FortForge's 13.40 Mac archive, used when the manifest publishes no build (main/fortforge.ts). Without it, only the manifest's build downloads. */
  fortForge?: { build: () => Promise<FortForgeBuild>; downloadUrl: () => Promise<string> };
};
/** An installed engine's release: its archive, and the server's entry for it (null for the engine bundled with the launcher). */
type EngineRelease = { version: string; zip: string; remote: Manifest['engine'] | null };
const NO_SECRETS: SecretBox = { isEncryptionAvailable: () => false,
  encryptString: () => { throw new Error('Chiffrement indisponible.'); }, decryptString: () => { throw new Error('Chiffrement indisponible.'); } };

const UNCONFIGURED = 'Le lien du build n’est pas encore configuré.';
const TAMPERED = 'Des fichiers de SaturnFN ont été modifiés ou supprimés : quitte Fortnite pour que le launcher les télécharge à nouveau.';
const REDOWNLOAD = 'Des fichiers de SaturnFN ont été modifiés : nouveau téléchargement…';
const OFFLINE_PLAY = 'Le serveur SaturnFN est injoignable : le lobby et les parties passent par lui. Vérifie ta connexion internet, puis réessaie.';

const sizeOf = (file: string) => existsSync(file) ? statSync(file).size : 0;
function folderSize(dir: string): number {
  let total = 0;
  try {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name), stat = lstatSync(path);
      total += stat.isDirectory() ? folderSize(path) : stat.isFile() ? stat.size : 0;
    }
  } catch { /* missing folder */ }
  return total;
}

/** What the Discord presence reads (launcher-activity.ts); the window never calls these. */
export type PresenceSources = { matchActivity(): MatchActivity | null; serverPresence(): Promise<ServerPresence>; arenaStanding(): Promise<ArenaStanding>; lateGameStanding(): Promise<LateGameStandings> };

export function createController(deps: ControllerDeps): ControllerApi & PresenceSources & { init(): Promise<void>; startPolling(intervalMs?: number): () => void;
  language(): Language; canInstallLauncherUpdate(): boolean } {
  const { paths, emit } = deps;
  const download = deps.download ?? downloadFile, extract = deps.extract ?? extractZip, validate = deps.validate ?? validateBuild;
  const system = deps.system ?? { detect: () => detectSystem(), installRosetta: () => installRosetta(), freeSpace };
  const stop = deps.stopBackend ?? stopBackend;
  const server = deps.serverUrl ?? null;
  const client = server ? new OnlineClient(server, deps.fetchImpl, undefined, deps.launcherVersion ?? null) : null;
  // With a SaturnFN server, the match is the one the server asked this launcher's agent for; the repo's offline lobby reports its own.
  const readStatus = deps.readStatus ?? (async () => server
    ? { backend: agent?.connected ? 'running' as const : 'stopped' as const, client: clientRunning(paths.saved) ? 'running' as const : 'stopped' as const, match: agent?.state ?? 'idle' }
    : readGameStatus(paths.saved));
  const sessions = new SessionStore(paths.sessionFile, deps.secrets ?? NO_SECRETS);
  const appendLog = (line: string) => {
    try { mkdirSync(dirname(paths.launcherLog), { recursive: true }); appendFileSync(paths.launcherLog, `${new Date().toISOString()} ${line}\n`); } catch { /* logging is best effort */ }
  };
  const onLine = (line: string) => {
    appendLog(line);
    emit({ type: 'log', source: 'launcher', line });
    if (game.launching) { game = { ...game, lastLine: line.trim() }; emit({ type: 'game', status: game }); }
  };
  /** Best effort: a file SaturnFN does not recognise stays, and the next launch reports it. */
  function removeCosmetics() {
    try { removeServerCosmetics(paths.saved); } catch (error) { onLine((error as Error).message); }
  }
  const launcher = deps.launcher ?? new GameLauncher({ execPath: deps.execPath, engineRoot: paths.engineRoot, saved: paths.saved,
    prebuilt: !paths.engineIsRepo, onLine,
    getStretchedResolution: () => loadSettings(paths.settingsFile).stretchedResolution,
    getPerformanceMode: () => loadSettings(paths.settingsFile).performanceMode,
    getResetOnRelease: () => loadSettings(paths.settingsFile).resetOnRelease,
    getDisablePreEdit: () => loadSettings(paths.settingsFile).disablePreEdit,
    getDualKeybinds: () => loadSettings(paths.settingsFile).dualKeybinds,
    getPreferredItemSlots: () => loadSettings(paths.settingsFile).preferredItemSlots,
    // The server's cosmetic paks are fetched for each session and removed once Fortnite is closed (startPolling).
    installCosmetics: async () => {
      removeServerCosmetics(paths.saved);
      let shown = -1;
      await installServerCosmetics({ saved: paths.saved, downloads: paths.downloads, download,
        cosmetics: manifest.status === 'ok' ? manifest.manifest.cosmetics ?? [] : [],
        onProgress: (_pak, progress) => {
          const tenth = Math.floor(progress.done * 10 / Math.max(progress.total, 1));
          if (tenth !== shown) { shown = tenth; onLine(`Téléchargement des cosmétiques SaturnFN : ${tenth * 10} %`); }
        } });
    },
    syncRuntimePaks: () => {
      // Fortnite mounts every pak of this folder: one someone added would load with the game.
      if (settings.buildRoot) for (const name of removeForeignRuntimePaks(paths.saved, settings.buildRoot, kept => BUBBLE_WRAP_FILES.some(file => file.name === kept)))
        onLine(`Fichier ajouté au jeu retiré : ${name}`);
      syncBubbleWrapBuilds({ saved: paths.saved, resourceDir: paths.bundledBubbleWrapDir, enabled: settings.bubbleWrapBuilds });
    } });
  const baseRunHost = deps.runHost ?? engineHostRunner({ execPath: deps.execPath, engineRoot: paths.engineRoot, prebuilt: !paths.engineIsRepo, onLine });
  let agent: MatchAgent | null = null;

  let settings: LauncherSettings = loadSettings(paths.settingsFile);
  let systemInfo: SystemInfo = { arch: process.arch === 'arm64' ? 'arm64' : 'x64', rosettaNeeded: false, rosettaInstalled: false, macosVersion: '' };
  let manifest: ManifestStatus = { status: 'unconfigured', error: UNCONFIGURED };
  let fortForge: FortForgeStatus = deps.fortForge ? { status: 'loading' } : { status: 'error', error: 'FortForge n’est pas configuré.' };
  let fortForgeAt = 0, fortForgeRequest: Promise<void> | null = null;
  let engine: LauncherState['engine'] = { root: paths.engineRoot, version: readEngineVersion(paths.engineRoot), isRepo: paths.engineIsRepo, updateAvailable: null };
  let game: GameStatus = { backend: 'stopped', client: 'stopped', match: 'idle', launching: false, lastLine: null, error: null };
  let downloadAbort: AbortController | null = null;
  let downloading: Promise<void> | null = null;
  let preparing: Promise<void> | null = null, launching: Promise<void> | null = null;
  let ready: Promise<void> | null = null;
  let lastManifest: Manifest | null = null;
  /** The release the installed engine came from in this session, whose archive its files are checked against. */
  let installedRelease: EngineRelease | null = null;
  let engineQueue: Promise<void> = Promise.resolve();
  let engineOperations = 0, activeHosts = 0;
  let session: StoredSession | null = server ? sessions.load(server, deps.previousServerUrls) : null;
  let shopPurchasePending = false;
  let online: OnlineState = server ? { mode: 'online', server, account: session?.account ?? null, offline: false } : { mode: 'local' };

  // Messages stay in French here, as in the logs: the window translates what it shows (shared/i18n.ts).
  const language = () => settings.language ?? systemLanguage(deps.locale);
  const state = (): LauncherState => ({ settings, manifest, system: systemInfo, engine, online, defaultInstallDir: paths.defaultInstallDir, fortForge, language: language(),
    launcherUpdate: deps.launcherUpdate?.() ?? { currentVersion: 'dev', available: null, status: 'unsupported', error: null } });
  const emitState = () => emit({ type: 'state', state: state() });
  const progress = (task: TaskKind, update: Omit<TaskProgress, 'task'>) => emit({ type: 'progress', progress: { task, ...update } });
  const fromDownload = (p: DownloadProgress): Omit<TaskProgress, 'task'> => ({ state: 'running', done: p.done, total: p.total, bytesPerSecond: p.bytesPerSecond,
    etaSeconds: p.etaSeconds, message: p.verifying ? 'Vérification de la partie déjà téléchargée…' : undefined });
  const update = (patch: Partial<LauncherSettings>) => { settings = saveSettings(paths.settingsFile, patch); emitState(); return settings; };
  const refreshEngine = () => {
    const version = readEngineVersion(paths.engineRoot);
    const latest = lastManifest?.engine.version ?? null;
    engine = { ...engine, version, updateAvailable: latest && isNewerVersion(latest, version) ? latest : null };
  };
  const requireManifest = () => {
    if (manifest.status !== 'ok') throw new Error(manifest.status === 'unconfigured' ? UNCONFIGURED : manifest.error);
    return manifest.manifest;
  };
  const gameIsOpen = async () => { const status = await readStatus(); return activeHosts > 0 || status.client === 'running' || status.match !== 'idle'; };
  const assertLauncherAvailable = () => {
    if (deps.launcherUpdate?.().status === 'installing') throw new Error('La mise à jour du launcher est en cours. Attends son redémarrage.');
  };
  // Preparation, launch, host starts and swaps share one queue. A failed task never poisons the next retry.
  const withEngine = <T>(run: () => Promise<T>): Promise<T> => {
    engineOperations++;
    const task = engineQueue.then(() => { assertLauncherAvailable(); return run(); }).finally(() => { engineOperations--; });
    engineQueue = task.then(() => {}, () => {});
    return task;
  };
  const runHost: RunHost = async (job, signal, onEvent) => {
    let done: Promise<void> | undefined;
    try {
      await withEngine(async () => {
        if (signal.aborted) return;
        // The match host runs the engine's own scripts: never from modified files.
        await ensureEngineIntact();
        activeHosts++;
        try { done = baseRunHost(job, signal, onEvent); }
        catch (error) { activeHosts--; throw error; }
      });
    } catch (error) { onEvent({ state: 'ended', error: (error as Error).message }); return; }
    try { await done; } finally { if (done) activeHosts--; }
  };
  const setOnline = (account: OnlineAccount | null, offline = false) => {
    if (server) online = { mode: 'online', server, account, offline };
    emitState();
  };
  const remember = (next: StoredSession | null) => { if (next) sessions.save(next); else sessions.clear(); session = next; };
  const emitGame = async () => { game = { ...game, ...(await readStatus()) }; emit({ type: 'game', status: game }); };

  /** The match agent follows the signed-in session: the server starts matches on this Mac through it (match-agent.ts). */
  function followSession() {
    if (agent && (!session || session.token !== agentToken)) { agent.stop(); agent = null; }
    if (!agent && server && session) {
      agentToken = session.token;
      agent = new MatchAgent({ server, replay: deps.replay, token: session.token, runHost, fetchImpl: deps.fetchImpl, log: onLine, onChange: () => void emitGame(), onFriends: friendsChanged });
      agent.start();
    }
  }
  let agentToken: string | null = null;
  // The server's "friends changed" signals arrive in bursts (a friend opens Fortnite, then says its status): the window reloads once.
  let friendsTimer: ReturnType<typeof setTimeout> | null = null;
  function friendsChanged() {
    if (friendsTimer) return;
    friendsTimer = setTimeout(() => { friendsTimer = null; emit({ type: 'friends' }); }, 250);
    friendsTimer.unref?.();
  }

  /** A call with the signed-in session; a session the server closed signs the launcher out. */
  async function accountRequest<T>(run: (client: OnlineClient, token: string) => Promise<T>, messages: { signedOut: string; changed: string }): Promise<T> {
    const current = session;
    if (!client || !current) throw new Error(messages.signedOut);
    try {
      const result = await run(client, current.token);
      if (session?.token !== current.token) throw new Error(messages.changed);
      return result;
    } catch (error) {
      if (session?.token === current.token && error instanceof OnlineError && error.kind === 'unauthorized') {
        remember(null); setOnline(null); followSession();
      }
      throw error;
    }
  }
  const shopRequest = (run: (client: OnlineClient, token: string) => Promise<ShopCatalog>) => accountRequest(run,
    { signedOut: 'Connecte-toi à ton compte SaturnFN pour accéder à la boutique.', changed: 'Le compte a changé. Recharge la boutique.' });
  const friendsRequest = <T>(run: (client: OnlineClient, token: string) => Promise<T>) => accountRequest(run,
    { signedOut: 'Connecte-toi à ton compte SaturnFN pour retrouver tes amis.', changed: 'Le compte a changé. Recharge tes amis.' });
  const presenceRequest = <T>(run: (client: OnlineClient, token: string) => Promise<T>) => accountRequest(run,
    { signedOut: 'Connecte-toi à ton compte SaturnFN.', changed: 'Le compte a changé.' });

  // Share one rotation between startup, Play and the timer. Never restart a busy host.
  let renewal: Promise<void> | null = null;
  async function renewIfDue() {
    if (renewal) return renewal;
    const saved = session, api = client;
    if (!api || !saved?.expiresAt || activeHosts || shopPurchasePending ||
        Date.parse(saved.expiresAt) > Date.now() + 2 * 86400000) return;
    renewal = (async () => {
      try {
        sessions.save(saved); // Check keychain availability before consuming a credential.
        const next = await api.renew(saved.token);
        if (session?.token !== saved.token || next.account.accountId !== saved.account.accountId) {
          await api.logout(next.token).catch(() => {});
          return;
        }
        session = { server: saved.server, ...next };
        followSession();
        sessions.save(session);
      } catch { /* Older service or offline: verify the current token normally. */ }
    })().finally(() => { renewal = null; });
    return renewal;
  }
  if (client) setInterval(() => void renewIfDue(), 3600000).unref?.();

  /** Asks the server about the saved session: ok, offline (no answer: the saved account stays usable) or signed-out. */
  async function verifySession(): Promise<'ok' | 'offline' | 'signed-out'> {
    await renewIfDue();
    const current = session;
    if (!client || !current) return 'signed-out';
    try {
      const verified = await client.verify(current.token);
      if (session !== current) return session ? 'ok' : 'signed-out';
      remember({ ...current, ...verified }); setOnline(verified.account);
      if (!current.expiresAt && verified.expiresAt) await renewIfDue();
      followSession();
      return 'ok';
    } catch (error) {
      if (session !== current) return session ? 'ok' : 'signed-out';
      if (error instanceof OnlineError && error.kind === 'unauthorized') { remember(null); setOnline(null); followSession(); return 'signed-out'; }
      setOnline(current.account, true);
      return 'offline';
    }
  }

  async function signIn(run: (client: OnlineClient) => Promise<OnlineSession>): Promise<Result> {
    if (!client || !server) return { ok: false, reason: 'Ce launcher n’a pas de serveur SaturnFN configuré.' };
    if ((await readStatus()).client === 'running') return { ok: false, reason: 'Quitte Fortnite pour changer de compte.' };
    let result: OnlineSession;
    try { result = await run(client); } catch (error) { return { ok: false, reason: (error as Error).message }; }
    try { remember({ server, token: result.token, expiresAt: result.expiresAt, account: result.account }); }
    catch (error) {
      void client.logout(result.token).catch(() => {});
      return { ok: false, reason: (error as Error).message };
    }
    setOnline(result.account);
    followSession();
    appendLog(`Connecté au serveur SaturnFN ${server} (${result.account.username}).`);
    return { ok: true };
  }
  const zipFor = (installDir: string, version: string) => join(installDir, '.saturnfn', `${version}.zip`);
  /** One space rule for the wizard and the download: bytes already downloaded count, a leftover extraction is reclaimable. */
  /** The catalogue is read at start and again when older than 10 minutes; a failure keeps the last answer. */
  function refreshFortForge(force = false): Promise<void> {
    if (!deps.fortForge || (!force && fortForge.status === 'ok' && Date.now() - fortForgeAt < 600_000)) return Promise.resolve();
    return (fortForgeRequest ??= deps.fortForge.build()
      .then(build => { fortForge = { status: 'ok', build }; fortForgeAt = Date.now(); },
        error => { if (fortForge.status !== 'ok') fortForge = { status: 'error', error: (error as Error).message }; })
      .finally(() => { fortForgeRequest = null; emitState(); }));
  }
  /** The archive Télécharger fetches: the manifest's, else FortForge's (no published hash; its size comes from the catalogue, then Content-Length). */
  const gameArchive = () => {
    const build = manifest.status === 'ok' ? manifest.manifest.build : undefined;
    if (build) return { version: build.version, size: build.size as number | undefined, sha256: build.sha256 as string | undefined, url: build.url as string | null };
    if (!deps.fortForge) return null;
    return { version: BUILD_VERSION, size: undefined, sha256: undefined, url: null };
  };
  const spaceFor = async (installDir: string) => {
    const archive = gameArchive();
    const size = archive?.size ?? (fortForge.status === 'ok' ? fortForge.build.size : null) ?? 0;
    const zip = archive ? zipFor(installDir, archive.version) : null;
    const downloaded = zip ? sizeOf(zip) + sizeOf(zip + '.part') : 0;
    const reclaimable = folderSize(join(installDir, '.saturnfn', 'extracting'));
    return { free: await system.freeSpace(installDir) + reclaimable, needed: Math.max(0, requiredSpace(size) - downloaded), downloaded };
  };

  async function refreshManifest() {
    manifest = await manifestStatus(deps.manifestUrl, deps.fetchImpl);
    // Keep a known required update when a later request is offline: it must not silently become optional.
    if (manifest.status === 'ok') lastManifest = manifest.manifest;
    refreshEngine(); emitState();
  }

  async function assertCanReplaceEngine(busy = 'Quitte Fortnite pour mettre à jour le moteur.') {
    assertLauncherAvailable();
    if (await gameIsOpen()) throw new Error(busy);
  }

  // A checksum makes a safe cache filename even if a remote version contains path characters.
  const archivePath = (remote: Manifest['engine']) => join(paths.downloads, `engine-${remote.sha256}.zip`);
  /** The cached archive of a published engine, checked against the server's checksum and downloaded again when missing or altered. */
  async function engineArchive(remote: Manifest['engine'], onProgress?: (p: DownloadProgress) => void) {
    const zip = archivePath(remote);
    await download({ url: remote.url, dest: zip, sha256: remote.sha256, fetchImpl: secureHttpsFetch(deps.fetchImpl ?? fetch), onProgress });
    return zip;
  }
  /** Only the installed engine's archive stays in the cache. */
  function keepEngineArchive(zip: string) {
    try {
      for (const name of readdirSync(paths.downloads))
        if (/^engine-[a-f0-9]{64}\.zip$/.test(name) && join(paths.downloads, name) !== zip) rmSync(join(paths.downloads, name), { force: true });
    } catch { /* no downloads yet */ }
  }

  /** The archive of the installed engine's release: the server's (preferred, its checksum is the reference) or the bundled one. */
  async function releaseOf(version: string | null): Promise<EngineRelease | null> {
    if (!version) return null;
    const remote = installedRelease?.version === version ? installedRelease.remote : lastManifest?.engine.version === version ? lastManifest.engine : null;
    if (remote) return { version, zip: await engineArchive(remote), remote };
    if (installedRelease?.version === version || await archiveEngineVersion(paths.bundledEngineZip) === version)
      return { version, zip: paths.bundledEngineZip, remote: null };
    return null;
  }

  /** The installed engine must be its release file for file. A modified, added or deleted file blocks Play and hosting
   *  until the launcher has downloaded the release again and reinstalled it (the player's Saved folder stays). */
  async function ensureEngineIntact() {
    if (paths.engineIsRepo) return;
    try {
      const release = await releaseOf(readEngineVersion(paths.engineRoot));
      const changes = release ? await engineChanges(paths.engineRoot, release.zip) : ['engine.json (version inconnue)'];
      if (!changes.length) { installedRelease = release; return; }
      appendLog(`Fichiers SaturnFN modifiés : ${changes.join(', ')}.`);
      // The same release again; the server's current one when the installed version itself is unknown.
      const remote = release ? release.remote : lastManifest?.engine ?? null;
      if (!release && !remote) throw new Error('Le serveur SaturnFN est injoignable : impossible de vérifier les fichiers du jeu. Vérifie ta connexion, puis réessaie.');
      await assertCanReplaceEngine(TAMPERED);
      progress('engine', { state: 'running', done: 0, total: 1, message: REDOWNLOAD });
      const zip = remote ? archivePath(remote) : release!.zip;
      if (remote) {
        rmSync(zip, { force: true });
        await engineArchive(remote, p => progress('engine', { ...fromDownload(p), message: REDOWNLOAD }));
      }
      const version = await installEngineZip(zip, paths.engineRoot, { expectedVersion: remote?.version ?? release!.version,
        beforeReplace: () => assertCanReplaceEngine(TAMPERED) });
      installedRelease = { version, zip, remote };
      const left = await engineChanges(paths.engineRoot, zip);
      if (left.length) throw new Error(`Les fichiers de SaturnFN n’ont pas pu être réparés (${left[0]}). Réinstalle le launcher.`);
      appendLog(`Fichiers SaturnFN retéléchargés (${version}).`);
      progress('engine', { state: 'done', done: 1, total: 1 });
    } catch (error) {
      progress('engine', { state: 'error', done: 0, total: 1, message: (error as Error).message });
      throw error;
    } finally { refreshEngine(); emitState(); }
  }
  /** Up to date first, then intact. */
  async function ensureEngine() {
    await ensureCurrentEngine();
    await ensureEngineIntact();
  }

  /** Called only under withEngine; uses the newest known remote or bundled version without downgrading. */
  async function ensureCurrentEngine() {
    if (paths.engineIsRepo) return;
    let zipPath: string | null = null;
    try {
      refreshEngine();
      const bundled = await bundledEngineUpdate(paths.bundledEngineZip, paths.engineRoot);
      const latest = lastManifest?.engine;
      const remote = latest && isNewerVersion(latest.version, engine.version)
        && (!bundled || isNewerVersion(latest.version, bundled)) ? latest : null;
      if (!remote && !bundled) {
        if (!engine.version) throw new Error('Le moteur n’est pas installé. Vérifie ta connexion, puis réessaie la mise à jour avant de jouer.');
        return;
      }
      await assertCanReplaceEngine();
      if (remote) {
        progress('engine', { state: 'running', done: 0, total: 1, message: 'Téléchargement du moteur…' });
        zipPath = await engineArchive(remote, p => progress('engine', { ...fromDownload(p), message: 'Téléchargement du moteur…' }));
      } else progress('engine', { state: 'running', done: 0, total: 1, message: 'Installation du moteur…' });
      const version = await installEngineZip(zipPath ?? paths.bundledEngineZip, paths.engineRoot, {
        expectedVersion: remote?.version ?? bundled!, beforeReplace: () => assertCanReplaceEngine(),
      });
      // The archive stays: each launch checks the installed files against it (ensureEngineIntact).
      installedRelease = { version, zip: zipPath ?? paths.bundledEngineZip, remote };
      if (zipPath) keepEngineArchive(zipPath);
      progress('engine', { state: 'done', done: 1, total: 1 });
    } catch (error) {
      const message = (error as Error).message;
      progress('engine', { state: 'error', done: 0, total: 1, message });
      throw new Error(`La mise à jour du moteur est nécessaire avant de jouer. ${message}`);
    } finally { refreshEngine(); emitState(); }
  }

  async function initialize() {
    // Retired two-Mac settings must not silently redirect a player's next match.
    // Developer checkouts keep their independent test tooling.
    if (!paths.engineIsRepo) rmSync(join(paths.saved, 'multiplayer-test.json'), { force: true });
    if (!clientRunning(paths.saved)) removeCosmetics();
    // The lobby an earlier engine ran on this Mac: the game now talks to the SaturnFN server only.
    if (server && !paths.engineIsRepo) stop(paths.saved);
    systemInfo = await system.detect();
    void refreshFortForge();
    await refreshManifest();
    // The window stays usable if offline. Prepare, Update and Play all retry the required installation.
    try { await ensureEngine(); }
    catch (error) { appendLog((error as Error).message); }
    emitState();
    // The window opens with the saved account; the server's answer follows (it can take the 10 s timeout offline).
    followSession();
    if (session) void verifySession();
  }
  const init = () => (ready ??= withEngine(initialize).catch(error => { ready = null; throw error; }));

  async function useValidatedBuild(check: BuildCheck): Promise<BuildCheck> {
    if (check.ok) update({ buildRoot: check.root, setupStep: settings.setupStep === 'done' ? 'done' : 'prepare' });
    return check;
  }

  async function requireIdleGame() {
    if (launching || preparing || game.launching || await gameIsOpen())
      throw new Error('Quitte Fortnite avant de changer de build.');
  }

  async function loadLite(task: LiteTask, signal: AbortSignal, report: Parameters<typeof ensureLite>[0]['report']) {
    const fetchImpl = session?.server === LITE_ORIGIN ? liteFetch(session.token, deps.fetchImpl) : undefined;
    if (task.mode === 'download' && !fetchImpl) throw new Error('Connecte-toi à SaturnFN pour télécharger Lite.');
    mkdirSync(paths.userData, { recursive: true });
    const images = await ensureLite({ task, signal, report, cache: join(paths.userData, 'lite-checks.json'),
      freeSpace: system.freeSpace, download, fetchImpl });
    await mountLite(images);
    return images;
  }

  async function remountLite() {
    if (settings.buildRoot !== LITE_ROOT || !settings.liteImages) return;
    await loadLite({ dir: settings.liteImages, mode: 'import' }, new AbortController().signal, () => {});
  }

  async function runLite(task: LiteTask) {
    assertLauncherAvailable();
    if (task.mode !== 'import' && task.mode !== 'download') throw new Error('Action Lite invalide.');
    await requireIdleGame();
    const abort = new AbortController();
    downloadAbort = abort;
    let done = 0;
    const report = (state: TaskProgress['state'], message?: string) =>
      progress('download', { state, lite: task, done, total: LITE_SIZE, message });
    report('running');
    try {
      const liteImages = await loadLite(task, abort.signal, info => { done = info.done; progress('download', info); });
      await requireIdleGame();
      abort.signal.throwIfAborted();
      update({ liteImages, buildRoot: LITE_ROOT, setupStep: settings.setupStep === 'done' ? 'done' : 'prepare',
        standardBuildRoot: settings.buildRoot && settings.buildRoot !== LITE_ROOT ? settings.buildRoot : settings.standardBuildRoot });
      report('done');
    } catch (error) {
      if (abort.signal.aborted) { report('paused'); return; }
      report('error', (error as Error).message);
      throw error;
    } finally { downloadAbort = null; }
  }

  async function runDownload(installDir: string): Promise<void> {
    assertLauncherAvailable();
    const archive = gameArchive();
    if (!archive) { requireManifest(); throw new Error('Le téléchargement du jeu n’est pas encore configuré. Sélectionne un dossier Fortnite existant.'); }
    update({ installDir });
    const existing = join(installDir, BUILD_VERSION);
    if (existsSync(existing)) {
      const check = await validate(existing);
      if (check.ok) { await useValidatedBuild(check); return; }
      throw new Error(`Le dossier ${existing} existe déjà mais n’est pas un build complet : ${check.reason} Supprime-le ou choisis un autre dossier.`);
    }
    const zipPath = zipFor(installDir, archive.version);
    if (!archive.url) {
      await refreshFortForge();
      if (fortForge.status === 'ok' && !fortForge.build.available) throw new FortForgeError('Le téléchargement FortForge est momentanément indisponible : réessaie plus tard.');
    }
    const { free, needed } = await spaceFor(installDir);
    if (free < needed) throw new Error(`Il faut ${formatBytes(needed)} libres sur ce disque, il reste ${formatBytes(free)}.`);
    const abort = new AbortController();
    downloadAbort = abort;
    let total = archive.size ?? (fortForge.status === 'ok' ? fortForge.build.size : null) ?? 0;
    try {
      const url = archive.url ?? await deps.fortForge!.downloadUrl();
      await download({ url, dest: zipPath, size: archive.size, sha256: archive.sha256, signal: abort.signal,
        onProgress: p => { total = p.total; progress('download', fromDownload(p)); } });
      total = sizeOf(zipPath);
      progress('download', { state: 'done', done: total, total });
      const { root } = await extract({ zipPath, destDir: installDir, layout: 'build', signal: abort.signal,
        onProgress: p => progress('extract', { state: 'running', done: p.done, total: p.total }) });
      progress('extract', { state: 'done', done: 1, total: 1 });
      const check = await validate(root);
      if (!check.ok) throw new Error(check.reason);
      rmSync(zipPath, { force: true });
      await useValidatedBuild(check);
    } catch (error) {
      if (abort.signal.aborted) { progress('download', { state: 'paused', done: sizeOf(zipPath + '.part'), total }); return; }
      const message = error instanceof DownloadError || error instanceof Error ? error.message : String(error);
      progress('download', { state: 'error', done: sizeOf(zipPath + '.part'), total, message });
      throw error;
    } finally { if (downloadAbort === abort) downloadAbort = null; }
  }

  return {
    init,
    language,
    canInstallLauncherUpdate: () => engineOperations === 0 && !downloading && !preparing && !launching && activeHosts === 0
      && !game.launching && game.client === 'stopped' && game.match === 'idle',
    async getState() { await init(); return state(); },
    async updateSettings(patch) {
      const changesResolution = Object.prototype.hasOwnProperty.call(patch, 'stretchedResolution');
      if (changesResolution && patch.stretchedResolution !== '' && !validResolution(patch.stretchedResolution))
        throw new Error('Résolution invalide.');
      const changesPerformance = Object.prototype.hasOwnProperty.call(patch, 'performanceMode');
      const changesBuildStyle = Object.prototype.hasOwnProperty.call(patch, 'bubbleWrapBuilds');
      const changesResetOnRelease = Object.prototype.hasOwnProperty.call(patch, 'resetOnRelease');
      const changesPreferredSlots = Object.prototype.hasOwnProperty.call(patch, 'preferredItemSlots');
      const changesPreEdit = Object.prototype.hasOwnProperty.call(patch, 'disablePreEdit');
      const changesDualKeybinds = Object.prototype.hasOwnProperty.call(patch, 'dualKeybinds');
      if (!changesResolution && !changesPerformance && !changesBuildStyle && !changesResetOnRelease && !changesPreferredSlots && !changesPreEdit && !changesDualKeybinds) return update(patch);
      if (changesPerformance && typeof patch.performanceMode !== 'boolean') throw new Error('Mode Potato invalide.');
      if (changesResetOnRelease && typeof patch.resetOnRelease !== 'boolean') throw new Error('Réglage Reset on Release invalide.');
      if (changesPreferredSlots && !isPreferredItemSlots(patch.preferredItemSlots)) throw new Error('Emplacements d’inventaire invalides.');
      if (changesPreEdit && typeof patch.disablePreEdit !== 'boolean') throw new Error('Réglage de pré-édition invalide.');
      if (changesDualKeybinds && typeof patch.dualKeybinds !== 'boolean') throw new Error('Réglage des touches multiples invalide.');
      const busyMessage = changesResolution ? 'Quitte Fortnite pour modifier la résolution.'
        : changesPreferredSlots ? 'Quitte Fortnite pour modifier les emplacements d’inventaire.'
        : changesPreEdit ? 'Quitte Fortnite pour modifier la pré-édition.'
        : changesDualKeybinds ? 'Quitte Fortnite pour modifier les touches multiples.'
        : changesResetOnRelease ? 'Quitte Fortnite pour modifier Reset on Release.'
        : changesPerformance ? 'Quitte Fortnite pour modifier le mode Potato.' : 'Quitte Fortnite pour modifier le style des constructions.';
      if (launching || game.launching) throw new Error(busyMessage);
      await init();
      return withEngine(async () => {
        const open = await gameIsOpen();
        if (launching || game.launching || open) throw new Error(busyMessage);
        return update(patch);
      });
    },
    async installRosetta() {
      const result = await system.installRosetta();
      systemInfo = await system.detect(); emitState();
      return result;
    },
    diskSpace: dir => spaceFor(dir),
    async validateBuild(dir) {
      if (dir === LITE_ROOT) await remountLite();
      return validate(dir);
    },
    async useBuildFolder(dir) {
      if (downloading) throw new Error('Termine le téléchargement en cours.');
      await requireIdleGame();
      const check = await validate(dir);
      if (check.ok && check.root === LITE_ROOT) return { ok: false, reason: 'Utilise Importer Lite et choisis le dossier des sept images.' };
      if (check.ok && settings.buildRoot === LITE_ROOT && settings.liteImages) await ejectLite(settings.liteImages);
      if (check.ok) progress('download', { state: 'done', done: 1, total: 1 });
      return useValidatedBuild(check);
    },
    installLite(dir, mode) {
      downloading ??= runLite({ dir, mode }).finally(() => { downloading = null; });
      return downloading;
    },
    async unmountLite() {
      if (downloading) throw new Error('Termine le téléchargement en cours.');
      await requireIdleGame();
      if (settings.liteImages) await ejectLite(settings.liteImages);
    },
    startDownload(installDir) {
      // One download at a time: a second click on Reprendre must not start another writer on the same .part.
      downloading ??= runDownload(installDir).finally(() => { downloading = null; });
      return downloading;
    },
    async pauseDownload() { downloadAbort?.abort(); },
    prepare() {
      if (downloading) return Promise.reject(new Error('Termine le téléchargement en cours.'));
      return (preparing ??= (async () => {
        await init();
        await withEngine(async () => {
          if (!settings.buildRoot) throw new Error('Choisis d’abord le dossier du build.');
          if (manifest.status !== 'ok') await refreshManifest();
          await ensureEngine();
          progress('prepare', { state: 'running', done: 0, total: 1 });
          try { await remountLite(); await launcher.prepare(settings.buildRoot, settings.lastLaunchedBuildRoot); progress('prepare', { state: 'done', done: 1, total: 1 }); }
          catch (error) { progress('prepare', { state: 'error', done: 0, total: 1, message: (error as Error).message }); throw error; }
        });
      })().finally(() => { preparing = null; }));
    },
    launch() {
      if (downloading) return Promise.reject(new Error('Termine le téléchargement en cours.'));
      return (launching ??= (async () => {
        await init();
        await withEngine(async () => {
          if (!settings.buildRoot) throw new Error('Choisis d’abord le dossier du build.');
          if (server && !session) throw new Error('Connecte-toi à ton compte SaturnFN avant de jouer.');
          game = { ...game, launching: true, error: null, lastLine: null }; emit({ type: 'game', status: game });
          try {
            await refreshManifest();
            await ensureEngine();
            await remountLite();
            let capture = false;
            let login: { url: string; code: string } | undefined;
            if (server) {
              const check = await verifySession();
              if (check === 'signed-out' || !session) throw new Error('Ta session SaturnFN a expiré : reconnecte-toi pour jouer.');
              if (check === 'offline') throw new Error(OFFLINE_PLAY);
              capture = await deps.replay?.prepare(language()) ?? false;
              // Fortnite logs in to the server itself, with a code valid once; its lobby, locker and friends are all there.
              const files = paths.engineIsRepo || !engine.version || engine.version === 'dev' ? null : engine.version;
              try { login = { url: server, code: await client!.exchangeCode(session.token, files) }; }
              catch (error) { throw new Error(error instanceof OnlineError && error.kind === 'unreachable' ? OFFLINE_PLAY : (error as Error).message); }
            }
            // The game folder is checked again: a pak added or removed since it was chosen.
            const build = await validate(settings.buildRoot);
            if (!build.ok) throw new Error(`Le dossier du jeu n’est plus valide : ${build.reason}`);
            await launcher.launch(settings.buildRoot, settings.lastLaunchedBuildRoot, login);
            if (capture) deps.replay?.bindClient();
            update({ lastLaunchedBuildRoot: settings.buildRoot });
            game = { ...game, ...(await readStatus()), launching: false };
          } catch (error) {
            game = { ...game, launching: false, error: (error as Error).message };
            throw error;
          } finally { emit({ type: 'game', status: game }); }
        });
      })().finally(() => { launching = null; }));
    },
    async gameStatus() { game = { ...game, ...(await readStatus()) }; return game; },
    async checkConnection() {
      if (server && session) await verifySession();
      return online;
    },
    async accountSummary() {
      if (!server) return readAccountSummary(paths.saved);
      const current = session;
      if (!client || !current) return emptySummary('SaturnFN');
      // Everything lives on the server; offline, the page shows the account's name with empty figures.
      try { return await client.summary(current.token); }
      catch { return emptySummary(current.account.displayName); }
    },
    getLeaderboard() { return accountRequest((api, token) => api.leaderboard(token),
      { signedOut: 'Connecte-toi pour voir le classement.', changed: 'Le compte a changé. Recharge le classement.' }); },
    getShop() { return shopRequest((api, token) => api.shop(token)); },
    async purchaseShopOffer(offerId, expectedPrice) {
      if (typeof offerId !== 'string' || !offerId.trim() || offerId.length > 256
        || !Number.isSafeInteger(expectedPrice) || expectedPrice < 0) throw new Error('Achat de boutique invalide.');
      if (shopPurchasePending) throw new Error('Un achat est déjà en cours.');
      shopPurchasePending = true;
      try { return await shopRequest((api, token) => api.purchase(token, offerId, expectedPrice)); }
      finally { shopPurchasePending = false; }
    },
    async setDisplayName(name) {
      if ((await readStatus()).client === 'running') return { ok: false, reason: 'Quitte Fortnite pour changer de pseudo.' };
      if (!server) {
        const result = writeDisplayName(paths.saved, name);
        if (result.ok) stop(paths.saved);
        return result;
      }
      // A server account's pseudo belongs to the server: it must stay unique among the players.
      const displayName = name.trim(), current = session;
      if (!DISPLAY_NAME_PATTERN.test(displayName)) return { ok: false, reason: DISPLAY_NAME_RULE };
      if (!client || !current) return { ok: false, reason: 'Connecte-toi à ton compte SaturnFN.' };
      try {
        const account = await client.rename(current.token, displayName);
        remember({ ...current, account }); setOnline(account);
        return { ok: true };
      } catch (error) {
        if (error instanceof OnlineError && error.kind === 'unauthorized') { remember(null); setOnline(null); }
        return { ok: false, reason: (error as Error).message };
      }
    },
    login(username, password) {
      if (!DISPLAY_NAME_PATTERN.test(username.trim())) return Promise.resolve({ ok: false, reason: USERNAME_RULE });
      if (!password) return Promise.resolve({ ok: false, reason: 'Entre ton mot de passe.' });
      return signIn(api => api.login(username.trim(), password));
    },
    register(username, password, invite, acceptance) {
      if (!acceptance || typeof acceptance !== 'object' || Array.isArray(acceptance) ||
          !Object.hasOwn(acceptance, 'privacy') || !Object.hasOwn(acceptance, 'terms') ||
          acceptance.privacy !== true || acceptance.terms !== true)
        return Promise.resolve({ ok: false, reason: 'Lis et accepte la politique de confidentialité et les conditions d’utilisation.' });
      if (!DISPLAY_NAME_PATTERN.test(username.trim())) return Promise.resolve({ ok: false, reason: USERNAME_RULE });
      const length = [...password].length;
      if (length < 8 || length > 128) return Promise.resolve({ ok: false, reason: PASSWORD_RULE });
      if (!invite.trim()) return Promise.resolve({ ok: false, reason: 'Entre le code d’invitation que tu as reçu.' });
      return signIn(api => api.register(username.trim(), password, invite.trim()));
    },
    async logout() {
      if (!server) return { ok: true };
      if ((await readStatus()).client === 'running') return { ok: false, reason: 'Quitte Fortnite pour te déconnecter.' };
      const token = session?.token;
      remember(null); setOnline(null); followSession();
      if (token) await client!.logout(token).catch(() => {});
      appendLog('Déconnecté du serveur SaturnFN.');
      return { ok: true };
    },
    async news() {
      if (!client) return readNews(paths.engineRoot, language());
      // Images are served by the server; the window loads them through saturn-engine://images/ (index.ts).
      try { return (await client.news(language())).map(item => ({ ...item, image: item.image ? `saturn-engine://images/${item.image}` : null })); }
      catch { return []; }
    },
    friends() { return friendsRequest((api, token) => api.friends(token)); },
    matchActivity: () => agent?.activity ?? null,
    serverPresence() { return presenceRequest((api, token) => api.presence(token)); },
    arenaStanding() { return presenceRequest((api, token) => api.arena(token)); },
    lateGameStanding() { return presenceRequest((api, token) => api.lateGame(token)); },
    async addFriend(displayName) {
      const name = typeof displayName === 'string' ? displayName.trim() : '';
      if (!DISPLAY_NAME_PATTERN.test(name)) throw new Error('Un pseudo SaturnFN fait 3 à 16 caractères : lettres, chiffres, _ ou -.');
      return friendsRequest((api, token) => api.addFriend(token, { displayName: name }));
    },
    async acceptFriend(accountId) {
      if (typeof accountId !== 'string' || !ACCOUNT_ID_PATTERN.test(accountId)) throw new Error('Joueur invalide.');
      return friendsRequest((api, token) => api.addFriend(token, { accountId }));
    },
    async removeFriend(accountId) {
      if (typeof accountId !== 'string' || !ACCOUNT_ID_PATTERN.test(accountId)) throw new Error('Joueur invalide.');
      return friendsRequest((api, token) => api.removeFriend(token, accountId));
    },
    async checkEngineUpdate() {
      await init();
      return withEngine(async () => { await refreshManifest(); return engine.updateAvailable; });
    },
    async updateEngine() {
      await init();
      return withEngine(async () => {
        await assertCanReplaceEngine();
        if (paths.engineIsRepo) throw new Error('Le moteur du repo se met à jour avec git.');
        await refreshManifest();
        if (!lastManifest && !await bundledEngineUpdate(paths.bundledEngineZip, paths.engineRoot)) requireManifest();
        await ensureEngine();
      });
    },
    startPolling(intervalMs = 2000) {
      let busy = false;
      const timer = setInterval(async () => {
        if (busy) return; busy = true;
        try {
          const status = await readStatus();
          // The axe pak only exists while Fortnite runs: removed as soon as the game is closed.
          if (game.client === 'running' && status.client === 'stopped' && !launching && !game.launching) removeCosmetics();
          if (status.backend !== game.backend || status.client !== game.client || status.match !== game.match) {
            game = { ...game, ...status }; emit({ type: 'game', status: game });
          }
        } finally { busy = false; }
      }, intervalMs);
      return () => clearInterval(timer);
    },
  };
}
