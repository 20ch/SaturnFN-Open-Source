import { LITE_ROOT } from '@shared/lite';
import { BUILD_VERSION, COSMETIC_TYPES, DISPLAY_NAME_PATTERN, DISPLAY_NAME_RULE } from '@shared/constants';
import { systemLanguage, translate } from '@shared/i18n';
import { normalizePreferredItemSlots } from '@shared/preferred-item-slots';
import type { AccountSummary, FriendsList, GameStatus, Language, LauncherSettings, LauncherState, LauncherUpdateState, OnlineAccount, SaturnApi, SaturnEvent, TaskProgress } from '@shared/types';

const BUILD_SIZE = 51971424291;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A believable window.saturn for working on the UI in a browser. */
export function createMockApi(scenario: 'new' | 'ready', options: { partial?: boolean; language?: Language | null; updates?: boolean; offline?: boolean } = {}): SaturnApi {
  const listeners = new Set<(event: SaturnEvent) => void>();
  const emit = (event: SaturnEvent) => listeners.forEach(listener => listener(event));
  let settings: LauncherSettings = scenario === 'new'
    ? { introSeen: false, setupStep: 'pseudo', buildRoot: null, installDir: null, lastLaunchedBuildRoot: null, language: options.language ?? null, bubbleWrapBuilds: false, performanceMode: false, stretchedResolution: '', resetOnRelease: false, disablePreEdit: false, dualKeybinds: false, preferredItemSlots: normalizePreferredItemSlots(null) }
    : { introSeen: true, setupStep: 'done', buildRoot: `/Volumes/ExampleDrive/${BUILD_VERSION}`, installDir: null, lastLaunchedBuildRoot: `/Volumes/ExampleDrive/${BUILD_VERSION}`, language: options.language ?? null, bubbleWrapBuilds: false, performanceMode: false, stretchedResolution: '', resetOnRelease: false, disablePreEdit: false, dualKeybinds: false, preferredItemSlots: normalizePreferredItemSlots(null) };
  // ?partial=1: a download left from a previous session, to see the wizard resume it.
  if (options.partial) settings = { ...settings, introSeen: true, setupStep: 'build' };
  let rosettaInstalled = scenario !== 'new' || Boolean(options.partial);
  let displayName = scenario === 'new' ? 'player' : 'Nova';
  let offline = Boolean(options.offline);
  // A SaturnFN server, like the distributed app; "wrongpass" is refused.
  let onlineAccount: OnlineAccount | null = scenario !== 'new' || options.partial ? { accountId: 'ab'.repeat(16), username: 'Nova', displayName } : null;
  let game: GameStatus = { backend: scenario === 'new' ? 'stopped' : 'running', client: 'stopped', match: 'idle', launching: false, lastLine: null, error: null };
  let pendingDownload: Promise<void> | null = null;
  let engineVersion = '2026.10.16-bfa6ef6';
  let engineUpdate: string | null = options.updates ? '2026.10.18-c3d4e5f' : null;
  let launcherUpdate: LauncherUpdateState = { currentVersion: '1.1.0', available: options.updates ? {
    version: '1.2.0', url: 'https://cdn.example.com/SaturnFN-1.2.0-universal.zip', size: 230e6, sha256: 'c'.repeat(64),
  } : null, status: options.updates ? 'ready' : 'idle', error: null };
  let downloaded = options.partial ? BUILD_SIZE * 0.3 : 0, downloading: ReturnType<typeof setInterval> | null = null, finishDownload: (() => void) | null = null;
  const state = (): LauncherState => ({
    settings,
    launcherUpdate,
    manifest: options.updates || options.partial ? { status: 'ok', manifest: { schema: 1, build: { version: BUILD_VERSION, url: 'https://cdn.example.com/build.zip', size: BUILD_SIZE, sha256: 'a'.repeat(64) },
      engine: { version: '2026.10.18-c3d4e5f', url: 'https://cdn.example.com/engine.zip', sha256: 'b'.repeat(64) } } } : { status: 'unconfigured', error: 'Le lien du build n’est pas encore configuré.' },
    system: { arch: 'arm64', rosettaNeeded: true, rosettaInstalled, macosVersion: '26.1' },
    engine: { root: '/Users/toi/Library/Application Support/SaturnFN/engine', version: engineVersion, isRepo: false, updateAvailable: engineUpdate },
    online: { mode: 'online', server: 'https://saturnfn.example.com', account: onlineAccount, offline },
    defaultInstallDir: '/Users/toi/SaturnFN',
    fortForge: { status: 'ok', build: { size: 51969104282, releaseDate: '2020-08-05', downloads: 249, available: true } },
    language: settings.language ?? systemLanguage(navigator.language),
  });
  const emitState = () => emit({ type: 'state', state: state() });
  // Friends in every state, a request each way; Lyra opens and closes Fortnite now and then, as the server would signal.
  const friendId = (n: number) => n.toString(16).padStart(32, '0'), since = '2026-10-20T18:00:00.000Z';
  let friends: FriendsList = scenario === 'new' ? { friends: [], incoming: [], outgoing: [] } : {
    friends: [
      { accountId: friendId(1), displayName: 'Orion', since, state: 'playing', activity: 'Battle Royale - 37 restants', character: 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor' },
      { accountId: friendId(2), displayName: 'Vega', since, state: 'game', activity: 'Salon Battle Royale - 2 / 4', character: 'AthenaCharacter:CID_175_Athena_Commando_M_Celestial' },
      { accountId: friendId(3), displayName: 'Lyra', since, state: 'launcher', activity: '', character: 'AthenaCharacter:CID_028_Athena_Commando_F' },
      { accountId: friendId(4), displayName: 'Kestrel', since, state: 'offline', activity: '', character: 'AthenaCharacter:CID_556_Athena_Commando_F_RebirthDefaultA' },
      { accountId: friendId(5), displayName: 'Zephyr_7', since, state: 'offline', activity: '', character: null },
    ],
    incoming: [{ accountId: friendId(6), displayName: 'Maelstrom', since }],
    outgoing: [{ accountId: friendId(7), displayName: 'Coral', since }],
  };
  if (scenario === 'ready') setInterval(() => {
    friends = { ...friends, friends: friends.friends.map(friend => friend.displayName !== 'Lyra' ? friend
      : friend.state === 'launcher' ? { ...friend, state: 'game', activity: 'Salon Battle Royale - 1 / 4' } : { ...friend, state: 'launcher', activity: '' }) };
    emit({ type: 'friends' });
  }, 12000);
  const copyFriends = () => structuredClone(friends);
  const progress = (progress: TaskProgress) => emit({ type: 'progress', progress });
  const line = (text: string) => { emit({ type: 'log', source: 'launcher', line: text }); if (game.launching) { game = { ...game, lastLine: text }; emit({ type: 'game', status: game }); } };
  const account = (): AccountSummary => ({
    displayName, level: 100, xp: 9258, vbucks: 13500,
    equipped: { character: 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', pickaxe: 'AthenaPickaxe:Pickaxe_ID_138_Gnome',
      glider: 'AthenaGlider:Glider_ID_196_CycloneMale', backpack: 'AthenaBackpack:BID_138_Celestial' },
    cosmetics: COSMETIC_TYPES.map((type, index) => ({ type, owned: [824, 588, 465, 412, 742, 210, 160, 98, 13][index], available: [824, 588, 465, 412, 742, 210, 160, 98, 13][index] })),
    matchesPlayed: 12, playtimeSeconds: 15120,
    lastMatch: { id: 'm12', mode: 'solo', startedAt: new Date(Date.now() - 2 * 3600_000).toISOString(), endedAt: new Date(Date.now() - 6600_000).toISOString(), durationSeconds: 1100, xpGained: 640, result: 'completed' },
    recentXp: [320, 540, 410, 880, 260, 720, 650, 930, 480, 710, 560, 640],
  });

  return {
    initialLanguage: state().language,
    async getState() { await wait(250); return state(); },
    onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async updateSettings(patch) { settings = { ...settings, ...patch }; emitState(); return settings; },
    async installRosetta() { await wait(1200); rosettaInstalled = true; emitState(); return { ok: true }; },
    async diskSpace() { return { free: 412e9, needed: BUILD_SIZE + 102 * 2 ** 30 - downloaded, downloaded }; },
    async pickBuildFolder() { return `/Volumes/ExampleDrive/${BUILD_VERSION}`; },
    async pickInstallDir() { return '/Volumes/ExampleDrive/SaturnFN'; },
    async validateBuild(dir) { await wait(400); return { ok: true, root: dir }; },
    async useBuildFolder(dir) {
      await wait(500);
      if (dir.includes('TOSHIBA') && dir.endsWith('SaturnFN')) return { ok: false, reason: 'Ce dossier ne contient pas de build Fortnite (dossier FortniteGame introuvable).' };
      settings = { ...settings, buildRoot: dir, setupStep: settings.setupStep === 'done' ? 'done' : 'prepare' }; emitState();
      return { ok: true, root: dir };
    },
    async installLite(dir) {
      settings = { ...settings, liteImages: dir, standardBuildRoot: settings.buildRoot ?? undefined, buildRoot: LITE_ROOT };
      emitState();
    },
    async unmountLite() {},
    startDownload(installDir) {
      if (pendingDownload) return pendingDownload; // one download at a time, like the real controller
      settings = { ...settings, installDir }; emitState();
      pendingDownload = new Promise<void>(resolve => {
        finishDownload = resolve;
        downloading = setInterval(() => {
          downloaded = Math.min(BUILD_SIZE, downloaded + BUILD_SIZE / 60);
          const speed = 41_800_000 + Math.random() * 6_000_000;
          progress({ task: 'download', state: 'running', done: downloaded, total: BUILD_SIZE, bytesPerSecond: speed, etaSeconds: (BUILD_SIZE - downloaded) / speed });
          if (downloaded < BUILD_SIZE) return;
          clearInterval(downloading!); downloading = null;
          progress({ task: 'download', state: 'done', done: BUILD_SIZE, total: BUILD_SIZE });
          let extracted = 0;
          const total = 97 * 2 ** 30;
          const timer = setInterval(() => {
            extracted = Math.min(total, extracted + total / 25);
            progress({ task: 'extract', state: extracted < total ? 'running' : 'done', done: extracted, total });
            if (extracted < total) return;
            clearInterval(timer);
            settings = { ...settings, buildRoot: `${installDir}/${BUILD_VERSION}`, setupStep: 'prepare' }; emitState();
            resolve();
          }, 120);
        }, 150);
      }).finally(() => { pendingDownload = null; });
      return pendingDownload;
    },
    async pauseDownload() {
      if (downloading) { clearInterval(downloading); downloading = null; }
      progress({ task: 'download', state: 'paused', done: downloaded, total: BUILD_SIZE });
      finishDownload?.(); finishDownload = null;
    },
    async prepare() {
      progress({ task: 'prepare', state: 'running', done: 0, total: 1 });
      for (const text of ['Lecture des 44 paquets…', 'Index AES vérifiés : 44 paquets.', 'Cosmétiques disponibles : 3512.']) { await wait(700); line(text); }
      progress({ task: 'prepare', state: 'done', done: 1, total: 1 });
    },
    async launch() {
      game = { ...game, launching: true, error: null, lastLine: null }; emit({ type: 'game', status: game });
      for (const text of ['Service de lobby actif : 3512 cosmétiques.', 'Client démarré (PID 4242). Le premier chargement sous Rosetta peut prendre quelques minutes.']) { await wait(1400); line(text); }
      game = { ...game, launching: false, backend: 'running', client: 'running' }; emit({ type: 'game', status: game });
      setTimeout(() => { game = { ...game, client: 'stopped' }; emit({ type: 'game', status: game }); }, 15000);
    },
    async gameStatus() { return game; },
    async accountSummary() { await wait(200); return account(); },
    async getLeaderboard() { throw new Error('Le classement nécessite une connexion au serveur SaturnFN.'); },
    async getShop() { throw new Error('La boutique nécessite une connexion au serveur SaturnFN.'); },
    async purchaseShopOffer() { throw new Error('La boutique nécessite une connexion au serveur SaturnFN.'); },
    async setDisplayName(name) {
      if (game.client === 'running') return { ok: false, reason: 'Quitte Fortnite pour changer de pseudo.' };
      if (!DISPLAY_NAME_PATTERN.test(name.trim())) return { ok: false, reason: DISPLAY_NAME_RULE };
      displayName = name.trim();
      if (onlineAccount) { onlineAccount = { ...onlineAccount, displayName }; emitState(); }
      return { ok: true };
    },
    async login(username, password) {
      await wait(700);
      if (password === 'wrongpass') return { ok: false, reason: 'Identifiant ou mot de passe incorrect.' };
      displayName = username.trim(); onlineAccount = { accountId: 'ab'.repeat(16), username: displayName, displayName }; emitState();
      return { ok: true };
    },
    async register(username, _password, invite, acceptance) {
      if (acceptance?.privacy !== true || acceptance?.terms !== true)
        return Promise.resolve({ ok: false, reason: 'Lis et accepte la politique de confidentialité et les conditions d’utilisation.' });
      await wait(900);
      if (!/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/i.test(invite.trim())) return { ok: false, reason: 'Code d’invitation invalide ou déjà utilisé.' };
      displayName = username.trim(); onlineAccount = { accountId: 'cd'.repeat(16), username: displayName, displayName }; emitState();
      return { ok: true };
    },
    async logout() { onlineAccount = null; emitState(); return { ok: true }; },
    async checkConnection() { await wait(600); offline = false; emitState(); return state().online; },
    async news() { return [
      { id: 'season', title: 'Le grand plongeon', body: 'Retrouve l’île du Chapitre 2 et les personnages de la Saison 3.', image: `${import.meta.env.BASE_URL}assets/season-keyart.jpg` },
      { id: 'island', title: 'Un air de vacances', body: 'Solo, Duo ou Section : choisis ton mode dans le lobby.', image: `${import.meta.env.BASE_URL}assets/season-world.jpg` },
    ].map(item => ({ ...item, title: translate(state().language, item.title), body: translate(state().language, item.body) })); },
    async friends() { await wait(300); return copyFriends(); },
    async addFriend(name) {
      await wait(400);
      const typed = name.trim(), key = typed.toLowerCase(), same = (entry: { displayName: string }) => entry.displayName.toLowerCase() === key;
      if (!DISPLAY_NAME_PATTERN.test(typed)) throw new Error('Un pseudo SaturnFN fait 3 à 16 caractères : lettres, chiffres, _ ou -.');
      if (key === displayName.toLowerCase()) throw new Error('Tu ne peux pas t’ajouter toi-même en ami.');
      if (friends.friends.some(same)) throw new Error('Vous êtes déjà amis.');
      if (friends.outgoing.some(same)) throw new Error('Demande d’ami déjà envoyée.');
      const asked = friends.incoming.find(same);
      if (asked) return this.acceptFriend(asked.accountId);
      if (key === 'ghost') throw new Error('Aucun joueur SaturnFN avec ce pseudo.');
      friends = { ...friends, outgoing: [...friends.outgoing, { accountId: friendId(100 + friends.outgoing.length), displayName: typed, since: new Date().toISOString() }] };
      return { result: 'requested', ...copyFriends() };
    },
    async acceptFriend(accountId) {
      await wait(300);
      const asked = friends.incoming.find(entry => entry.accountId === accountId);
      if (!asked) throw new Error('Cette amitié n’existe pas.');
      friends = { ...friends, incoming: friends.incoming.filter(entry => entry !== asked), friends: [...friends.friends, { ...asked, state: 'launcher', activity: '', character: null }] };
      return { result: 'accepted', ...copyFriends() };
    },
    async removeFriend(accountId) {
      await wait(300);
      const keep = (entry: { accountId: string }) => entry.accountId !== accountId;
      friends = { friends: friends.friends.filter(keep), incoming: friends.incoming.filter(keep), outgoing: friends.outgoing.filter(keep) };
      return copyFriends();
    },
    async checkEngineUpdate() { await wait(600); return state().engine.updateAvailable; },
    async checkLauncherUpdate() { await wait(500); return launcherUpdate; },
    async downloadLauncherUpdate() {
      launcherUpdate = { ...launcherUpdate, status: 'downloading' }; emitState();
      progress({ task: 'launcher', state: 'running', done: 0, total: 230e6 });
      await wait(1500);
      launcherUpdate = { ...launcherUpdate, status: 'ready' }; emitState();
      progress({ task: 'launcher', state: 'done', done: 230e6, total: 230e6 });
    },
    async installLauncherUpdate() { launcherUpdate = { ...launcherUpdate, status: 'installing' }; emitState(); },
    async updateEngine() {
      progress({ task: 'engine', state: 'running', done: 0, total: 1 });
      await wait(1500);
      engineVersion = engineUpdate ?? engineVersion; engineUpdate = null;
      progress({ task: 'engine', state: 'done', done: 1, total: 1 }); emitState();
    },
  };
}
