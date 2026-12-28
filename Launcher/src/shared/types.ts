// The contract between the main process and the window (window.saturn).
import type { PreferredItemSlots } from './preferred-item-slots';
export type { PreferredItemCategory, PreferredItemSlotLayout, PreferredItemSlots } from './preferred-item-slots';
export type SetupStep = 'pseudo' | 'checks' | 'build' | 'prepare' | 'done';
export type Language = 'fr' | 'en';
/** `language` null: the launcher follows the language of macOS. */
export type LauncherSettings = { liteImages?: string; standardBuildRoot?: string; introSeen: boolean; setupStep: SetupStep; buildRoot: string | null;
  installDir: string | null; lastLaunchedBuildRoot: string | null; language: Language | null; bubbleWrapBuilds: boolean; performanceMode: boolean; stretchedResolution: string; resetOnRelease: boolean; disablePreEdit: boolean; dualKeybinds: boolean; preferredItemSlots: PreferredItemSlots };
export type LauncherRelease = { version: string; url: string; size: number; sha256: string; dmgUrl?: string };
/** A SaturnFN pak the server hands out for each game session (the Leviathan Axe). */
export type CosmeticPak = { name: string; url: string; size: number; sha256: string };
export type Manifest = { schema: 1; build?: { version: string; url: string; size: number; sha256: string };
  engine: { version: string; url: string; sha256: string }; launcher?: LauncherRelease; cosmetics?: CosmeticPak[] };
/** FortForge's catalogue entry for the 13.40 Mac build; `size` is null when the catalogue does not know it. */
export type FortForgeBuild = { size: number | null; releaseDate: string | null; downloads: number | null; available: boolean };
/** Télécharger takes the manifest's archive when SaturnFN publishes one, FortForge's otherwise. */
export type FortForgeStatus = { status: 'loading' } | { status: 'ok'; build: FortForgeBuild } | { status: 'error'; error: string };
export type LauncherUpdateState = { currentVersion: string; available: LauncherRelease | null;
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'installing' | 'error' | 'unsupported'; error: string | null };
export type ManifestStatus = { status: 'ok'; manifest: Manifest }
  | { status: 'unconfigured' | 'unreachable' | 'invalid'; error: string };
export type SystemInfo = { arch: 'arm64' | 'x64'; rosettaNeeded: boolean; rosettaInstalled: boolean; macosVersion: string };
export type BuildCheck = { ok: true; root: string } | { ok: false; reason: string };
export type Result = { ok: true } | { ok: false; reason: string };
export type TaskKind = 'engine' | 'launcher' | 'download' | 'extract' | 'prepare' | 'launch';
export type TaskProgress = { lite?: import('./lite').LiteTask; task: TaskKind; state: 'running' | 'paused' | 'done' | 'error'; done: number; total: number;
  bytesPerSecond?: number; etaSeconds?: number | null; message?: string };
export type GameStatus = { backend: 'running' | 'stopped'; client: 'running' | 'stopped'; match: string;
  launching: boolean; lastLine: string | null; error: string | null };
export type MatchRecord = { id: string; mode: string; startedAt: string; endedAt: string | null;
  durationSeconds: number; xpGained: number; result: 'completed' | 'failed' | 'cancelled' | null };
export type CosmeticType = 'AthenaCharacter' | 'AthenaBackpack' | 'AthenaPickaxe' | 'AthenaGlider' | 'AthenaDance'
  | 'AthenaItemWrap' | 'AthenaSkyDiveContrail' | 'AthenaLoadingScreen' | 'AthenaMusicPack';
export type AccountSummary = { displayName: string; level: number | null; xp: number | null; vbucks: number | null;
  equipped: { character: string | null; pickaxe: string | null; glider: string | null; backpack: string | null };
  cosmetics: Array<{ type: CosmeticType; owned: number; available: number }>;
  matchesPlayed: number; playtimeSeconds: number; lastMatch: MatchRecord | null; recentXp: number[] };
export type NewsItem = { id: string; title: string; body: string; image: string | null };
export type RankedPlayer = { rank: number; self: boolean; displayName: string | null; character: string | null;
  division: number; hype: number; wins: number; matches: number; eliminations: number };
export type Leaderboard = Record<'solo' | 'duo', RankedPlayer[]>;
/** A cosmetic's in-game name in each launcher language, read from the build's assets and string tables. */
export type CosmeticName = Record<Language, string>;
/** `name` is absent when the VPS's build data predates names: the launcher then reads one from the id. */
export type ShopOffer = { offerId: string; section: 'featured' | 'daily'; price: number; regularPrice: number;
  currency: 'MtxCurrency'; owned: boolean; items: Array<{ templateId: string; quantity: number; name?: CosmeticName }> };
/** A fresh view of the game's rotating shop and this account's wallet, supplied by the VPS. */
export type ShopCatalog = { vbucks: number; expiresAt: string; offers: ShopOffer[] };
/** What a friend is doing, as the SaturnFN server sees it: in a match, in Fortnite, only in the launcher, or away. */
export type FriendState = 'playing' | 'game' | 'launcher' | 'offline';
/** `activity` is the game's own status line (empty outside Fortnite); `since` the friendship's date; `character` the outfit the
 *  friend last equipped in the game (their icon), null before their first game or from an older server. */
export type Friend = { accountId: string; displayName: string; since: string; state: FriendState; activity: string; character: string | null };
export type FriendRequest = { accountId: string; displayName: string; since: string };
export type FriendsList = { friends: Friend[]; incoming: FriendRequest[]; outgoing: FriendRequest[] };
/** After a request: 'requested', or 'accepted' when that player had already asked. */
export type FriendRequestResult = FriendsList & { result: 'requested' | 'accepted' };
export type LogSource = 'launcher' | 'backend' | 'client' | 'host';
export type OnlineAccount = { accountId: string; username: string; displayName: string };
/** 'local': no SaturnFN server in saturnfn.config.json. 'online': its address and the signed-in account (null: sign-in needed);
 *  `offline` when the account comes from the saved session because the server did not answer. */
export type OnlineState = { mode: 'local' } | { mode: 'online'; server: string; account: OnlineAccount | null; offline: boolean };
export type LauncherState = { settings: LauncherSettings; manifest: ManifestStatus; system: SystemInfo; launcherUpdate: LauncherUpdateState;
  engine: { root: string; version: string | null; isRepo: boolean; updateAvailable: string | null };
  online: OnlineState; defaultInstallDir: string; fortForge: FortForgeStatus;
  /** The language the window speaks: the setting, or the one of macOS. */
  language: Language };
export type SaturnEvent = { type: 'state'; state: LauncherState } | { type: 'progress'; progress: TaskProgress }
  | { type: 'game'; status: GameStatus } | { type: 'log'; source: LogSource; line: string }
  /** The friends list changed on the server: read it again. */
  | { type: 'friends' };
export interface SaturnApi {
  /** Resolved before the window opens, so its loading screen already uses the saved language. */
  readonly initialLanguage?: Language;
  getState(): Promise<LauncherState>;
  onEvent(listener: (event: SaturnEvent) => void): () => void;
  updateSettings(patch: Partial<LauncherSettings>): Promise<LauncherSettings>;
  installRosetta(): Promise<Result>;
  /** `free` counts a leftover extraction as reclaimable; `needed` subtracts the bytes already downloaded. */
  diskSpace(dir: string): Promise<{ free: number; needed: number; downloaded: number }>;
  pickBuildFolder(): Promise<string | null>;
  pickInstallDir(): Promise<string | null>;
  validateBuild(dir: string): Promise<BuildCheck>;
  /** Validates, then saves buildRoot and moves the setup to 'prepare'. */
  useBuildFolder(dir: string): Promise<BuildCheck>;
  startDownload(installDir: string): Promise<void>;
  installLite(dir: string, mode: 'import' | 'download'): Promise<void>;
  unmountLite(): Promise<void>;
  pauseDownload(): Promise<void>;
  prepare(): Promise<void>;
  launch(): Promise<void>;
  gameStatus(): Promise<GameStatus>;
  accountSummary(): Promise<AccountSummary>;
  getLeaderboard(): Promise<Leaderboard>;
  getShop(): Promise<ShopCatalog>;
  /** The server checks the current offer and price, debits V-Bucks and saves its items to the account. */
  purchaseShopOffer(offerId: string, expectedPrice: number): Promise<ShopCatalog>;
  setDisplayName(name: string): Promise<Result>;
  /** Signs in to the SaturnFN server; the session is kept encrypted with the macOS keychain. */
  login(username: string, password: string): Promise<Result>;
  register(username: string, password: string, invite: string, acceptance: { privacy: boolean; terms: boolean }): Promise<Result>;
  logout(): Promise<Result>;
  /** Asks the SaturnFN server about the saved session again (after "serveur injoignable") and returns the new state. */
  checkConnection(): Promise<OnlineState>;
  news(): Promise<NewsItem[]>;
  /** The account's friends with what each is doing, and the requests both ways. */
  friends(): Promise<FriendsList>;
  /** A friend request by pseudo; it accepts that player's request if they asked first. */
  addFriend(displayName: string): Promise<FriendRequestResult>;
  acceptFriend(accountId: string): Promise<FriendRequestResult>;
  /** Removes a friend, declines or cancels a request. */
  removeFriend(accountId: string): Promise<FriendsList>;
  checkEngineUpdate(): Promise<string | null>;
  updateEngine(): Promise<void>;
  checkLauncherUpdate(): Promise<LauncherUpdateState>;
  downloadLauncherUpdate(): Promise<void>;
  installLauncherUpdate(): Promise<void>;
}
