# Launcher SaturnFN : plan de mise en œuvre

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Une app desktop macOS « SaturnFN » qui installe le build 13.40 et le moteur du repo chez un ami, puis lance le jeu, et qui montre compte et stats à ceux qui l'ont déjà, avec une intro animée façon Apple.

**Architecture:** Projet Electron dans `Launcher/` (electron-vite). Le processus principal fait tout le travail système dans des modules isolés et testés (manifeste, téléchargement, décompression, validation, moteur, lancement, compte), orchestrés par un contrôleur indépendant d'Electron ; l'IPC ne fait que relier ce contrôleur à `window.saturn`. Le renderer React n'affiche que de l'UI, avec un mock de `window.saturn` pour travailler dans un navigateur. Côté repo, trois petits changements dans `Tools/Lobby` : pseudo lu depuis `account.json`, compteurs de parties dans `stats.json`, mode « binaires précompilés ».

**Tech Stack:** Electron 44, electron-vite 6, Vite 8, React 19, TypeScript 5.9, Tailwind CSS 4.3 (`@tailwindcss/vite`), shadcn CLI + registre UImaxxing, motion 14, @phosphor-icons/react, yauzl 3.4, vitest 5, electron-builder 26. Lobby : Node (modules intégrés), `node:test`.

**Spec:** `docs/superpowers/specs/2026-10-16-saturnfn-launcher-design.md`

## Global Constraints

- macOS uniquement. Tout le texte visible est en français, au tutoiement. Nom du produit : `SaturnFN`.
- TypeScript 5.9 (pas la 7). Versions : electron `^44`, electron-vite `^6`, vite `^8`, react `^19`, tailwindcss et @tailwindcss/vite `^4.3`, motion `^14`, yauzl `^3.4`, vitest `^5`, electron-builder `^26`.
- `Tools/Lobby` reste en CommonJS avec les modules intégrés de Node uniquement (aucune dépendance npm).
- Build : `13.40-CL-14190742-Mac`, UUID de l'exécutable `7EB9B4BE-95D7-3AC4-B0B4-6715EC0145AD`, 44 paks, exécutable `FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping`.
- Espace nécessaire pour télécharger : taille du zip + 97 Gio + 5 Gio (`97 * 2**30 + 5 * 2**30` octets en plus du zip).
- Pseudo : `^[A-Za-z0-9_-]{3,16}$`, valeur par défaut `player`.
- Moteur : `SATURN_ENGINE=repo` → le repo lui-même (dev) ; sinon `<userData>/engine` avec `userData` = `~/Library/Application Support/SaturnFN`. Données joueur : `<moteur>/Saved/Lobby`.
- Les scripts du moteur tournent avec `process.execPath` et `ELECTRON_RUN_AS_NODE=1` ; `FORT_PREBUILT=1` seulement quand le moteur n'est pas le repo. Le fusible Electron `runAsNode` doit rester activé.
- Fenêtre : 1200 × 760, minimum 1000 × 640, `titleBarStyle: 'hiddenInset'`, fond `#000000`. Renderer : `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- Couleurs : fond `#000`, surfaces `#0d0d0d`/`#141414`, bordures `#1c1c1c`, dégradé `#6d28d9 → #8b5cf6 → #c084fc`, accent `#9a7bff`, cartes à 24–28 px de rayon, boutons en pilule. Toujours en thème sombre.
- Icônes de cosmétiques : `https://fortnite-api.com/images/cosmetics/br/<id en minuscules>/icon.png` (cache HTTP de Chromium, rien d'autre n'est envoyé).
- Les fichiers adaptés d'UImaxxing gardent leur en-tête de licence.
- Les tests n'écrivent jamais dans `Saved/` du repo : dossiers temporaires uniquement.
- `keys.json` et `resources/engine.zip` ne sont jamais commités.
- Travail sur la branche `saturnfn-launcher`, un commit par tâche.

## Review Focus

- **Build sur disque externe exFAT avec des fichiers `._*` partout et des espaces dans le chemin** (`/Volumes/ExampleDrive/…`) : la validation ignore les `._*` et accepte le chemin. Test dans la tâche 10.
- **Serveur qui ignore `Range` et renvoie 200 avec le fichier entier à la reprise** : le téléchargement repart de zéro au lieu d'ajouter à la suite (fichier corrompu sinon). Test dans la tâche 8.
- **App fermée pendant la décompression** : aucun build à moitié décompressé au chemin final, et la décompression suivante repart proprement. Test dans la tâche 9.
- **`profiles.json` ou `stats.json` absent ou tronqué** (première installation, crash pendant une écriture) : la page Compte affiche des valeurs par défaut sans planter. Test dans la tâche 13.
- **Double clic sur JOUER pendant un lancement** : un seul lancement. Test dans la tâche 12.

---

### Task 1: Pseudo lu depuis `account.json` (backend)

**Files:**
- Modify: `Tools/Lobby/profiles.js:9,97,246`
- Modify: `Tools/Lobby/server.js:6,18,50,57`
- Test: `Tests/LobbyTests.js`

**Interfaces:**
- Produces: `readDisplayName(saved: string): string` exporté par `profiles.js`. `DISPLAY_NAME` reste exporté et vaut `'player'` (valeur par défaut).

- [ ] **Step 1: Créer la branche**

Run: `git switch -c saturnfn-launcher`
Expected: `Switched to a new branch 'saturnfn-launcher'`

- [ ] **Step 2: Écrire les tests qui échouent**

Dans `Tests/LobbyTests.js` (réutiliser `fixture(t)`) :

```js
test('display name comes from account.json and falls back to player', t => {
  const dir = fixture(t), file = path.join(dir, 'account.json');
  assert.equal(readDisplayName(dir), 'player');
  fs.writeFileSync(file, JSON.stringify({ displayName: 'Saturne_42' }));
  assert.equal(readDisplayName(dir), 'Saturne_42');
  fs.writeFileSync(file, '{bad');
  assert.equal(readDisplayName(dir), 'player');
  fs.writeFileSync(file, JSON.stringify({ displayName: 'Jean Luc' }));
  assert.equal(readDisplayName(dir), 'player');
});
test('account routes, login and the public profile use the chosen display name', async t => {
  // account.json = { displayName: 'Nova' } ; serveur via createServer(dir) comme les tests HTTP existants.
  // GET /account/api/public/account/<ACCOUNT_ID> → displayName === 'Nova'
  // POST /account/api/oauth/token avec grant_type 'password' → displayName === 'Nova'
  // new Profiles(dir, templates).data.common_public.stats.attributes.homebase_name === 'Nova'
});
```

- [ ] **Step 3: Vérifier qu'ils échouent**

Run: `node --test Tests/LobbyTests.js`
Expected: FAIL, `readDisplayName is not a function`

- [ ] **Step 4: Implémenter `readDisplayName(saved)` dans `profiles.js`**

Lit `<saved>/account.json`. Renvoie `displayName` s'il respecte `^[A-Za-z0-9_-]{3,16}$`, sinon `'player'` (fichier absent, JSON invalide, nom invalide). Le constructeur de `Profiles` l'utilise pour `homebase_name`. Dans `server.js`, `const displayName = readDisplayName(saved)` au début de `createServer` remplace `DISPLAY_NAME` dans `account` et dans les deux réponses OAuth.

- [ ] **Step 5: Vérifier que tout passe**

Run: `node --test Tests/LobbyTests.js && node --test Tests/LobbyLaunchTests.js`
Expected: PASS, aucun test existant cassé

- [ ] **Step 6: Commit**

```bash
git add Tools/Lobby/profiles.js Tools/Lobby/server.js Tests/LobbyTests.js
git commit -m "Read the lobby display name from account.json"
```

---

### Task 2: Compteurs de parties (`match-stats.js`)

**Files:**
- Create: `Tools/Lobby/match-stats.js`
- Modify: `Tools/Lobby/profiles.js:155-160` (`recordMatchPlayed` renvoie l'XP gagnée)
- Modify: `Tools/Lobby/matchmaking.js:28,149-153,180-187` (option `onMatchFinished`)
- Modify: `Tools/Lobby/server.js:17`
- Test: `Tests/LobbyTests.js`, `Tests/LobbyMatchTests.js`

**Interfaces:**
- Produces:
  - `class MatchStats { constructor(saved: string, { now = () => new Date(), limit = 200 } = {}); start(job: { matchId: string, mode: string }, xpGained: number): void; finish(job: { matchId: string }, result: 'completed' | 'failed' | 'cancelled'): void; read(): { schema: 1, matches: MatchRecord[] } }`.
    `MatchRecord = { id, mode, startedAt, endedAt, durationSeconds, xpGained, result }` (`endedAt` et `result` à `null` jusqu'à `finish`). Écrit `<saved>/stats.json` avec `atomicJSON`.
  - `Profiles#recordMatchPlayed(): number` (l'XP ajoutée, entre 100 et 999).
  - Option `onMatchFinished(job, result)` de `LobbyMatchmaking`.

- [ ] **Step 1: Écrire les tests qui échouent**

`Tests/LobbyTests.js` :

```js
test('match stats record start and end with duration and xp, keeping the last entries', t => {
  const dir = fixture(t); let clock = new Date('2026-10-16T18:00:00.000Z');
  const stats = new MatchStats(dir, { now: () => clock, limit: 3 });
  stats.start({ matchId: 'm1', mode: 'solo' }, 640);
  clock = new Date('2026-10-16T18:20:34.000Z');
  stats.finish({ matchId: 'm1' }, 'completed');
  assert.deepEqual(stats.read().matches[0], { id: 'm1', mode: 'solo', startedAt: '2026-10-16T18:00:00.000Z',
    endedAt: '2026-10-16T18:20:34.000Z', durationSeconds: 1234, xpGained: 640, result: 'completed' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'))), stats.read());
  for (const id of ['m2', 'm3', 'm4', 'm5']) stats.start({ matchId: id, mode: 'duo' }, 100);
  assert.deepEqual(stats.read().matches.map(m => m.id), ['m3', 'm4', 'm5']);
  stats.finish({ matchId: 'unknown' }, 'failed');            // aucun changement
  fs.writeFileSync(path.join(dir, 'stats.json'), '{"schema":1,"matc');
  assert.deepEqual(new MatchStats(dir).read(), { schema: 1, matches: [] });
});
test('recordMatchPlayed returns the xp it added', t => {
  // xp avant + valeur renvoyée === xp après ; 100 <= valeur <= 999
});
```

`Tests/LobbyMatchTests.js` :

```js
test('a match that reached running reports its end once, with its result', t => {
  const results = [];
  const { manager, children } = fixture(t, { onMatchFinished: (job, result) => results.push(result) });
  // 1. ready → travelling → running, puis children[0].emit('exit', 0)        → ['completed']
  // 2. nouvelle partie qui n'atteint pas running, exit 1                       → inchangé
  // 3. running, manager.cancel(manager.active, 'boom'), exit                   → [..., 'failed']
  // 4. running, manager.cancel(), exit                                          → [..., 'cancelled']
  assert.deepEqual(results, ['completed', 'failed', 'cancelled']);
});
```

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `node --test Tests/LobbyTests.js Tests/LobbyMatchTests.js`
Expected: FAIL, `MatchStats is not a constructor` et `results` vide

- [ ] **Step 3: Implémenter**

- `match-stats.js` : JSON corrompu ou absent → `{ schema: 1, matches: [] }` ; `durationSeconds` = secondes entières entre début et fin.
- `matchmaking.js` : `job.reachedRunning = true` au passage à `running`. Dans `finish(job, error)`, si `job.reachedRunning`, appeler une fois `onMatchFinished(job, error || job.error ? 'failed' : job.state === 'cancelling' ? 'cancelled' : 'completed')` dans un `try/catch` qui journalise comme pour `onMatchStarted`.
- `server.js` : `const stats = new MatchStats(saved)`, `onMatchStarted: job => stats.start(job, profiles.recordMatchPlayed())`, `onMatchFinished: (job, result) => stats.finish(job, result)`.

- [ ] **Step 4: Vérifier que tout passe**

Run: `node --test Tests/LobbyTests.js Tests/LobbyMatchTests.js Tests/LobbyMatchNetworkTests.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Tools/Lobby/match-stats.js Tools/Lobby/profiles.js Tools/Lobby/matchmaking.js Tools/Lobby/server.js Tests/LobbyTests.js Tests/LobbyMatchTests.js
git commit -m "Record played matches in Saved/Lobby/stats.json"
```

---

### Task 3: Mode « binaires précompilés » dans `launch.js`

**Files:**
- Modify: `Tools/Lobby/launch.js:122-129,171`
- Test: `Tests/LobbyLaunchTests.js`

`Tools/Match/start.js` n'est pas chargé par le chemin du lobby : il reste inchangé et n'entre pas dans le moteur (correction de la spec §6).

**Interfaces:**
- Produces: `resolveRedirect({ prebuilt: boolean, root?: string }): string` exporté (`root` vaut `project` par défaut).

- [ ] **Step 1: Écrire le test qui échoue**

```js
test('prebuilt engines use the shipped binaries and report a missing one', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-engine-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'Binaries/Mac'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Binaries/Mac/LocalServiceRedirect.dylib'), '');
  assert.throws(() => resolveRedirect({ prebuilt: true, root }), /moteur SaturnFN est incomplet/);
  fs.writeFileSync(path.join(root, 'Binaries/Mac/FortExternalServer'), '');
  assert.equal(resolveRedirect({ prebuilt: true, root }), path.join(root, 'Binaries/Mac/LocalServiceRedirect.dylib'));
});
```

- [ ] **Step 2: Vérifier qu'il échoue**

Run: `node --test Tests/LobbyLaunchTests.js`
Expected: FAIL, `resolveRedirect is not a function`

- [ ] **Step 3: Implémenter**

`resolveRedirect` : en mode précompilé, vérifie les deux binaires et lève `Error('Le moteur SaturnFN est incomplet : réinstalle-le depuis les Paramètres du launcher.')` s'il en manque un, sans jamais lancer `make` ni `clang++`. Sinon il renvoie `compileRedirect()`. Dans `launchUnlocked`, `const prebuilt = process.env.FORT_PREBUILT === '1'` : pas de `make` si `prebuilt`, puis `const library = resolveRedirect({ prebuilt })`.

- [ ] **Step 4: Vérifier que tout passe**

Run: `node --test Tests/LobbyLaunchTests.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Tools/Lobby/launch.js Tests/LobbyLaunchTests.js
git commit -m "Let launch.js use prebuilt engine binaries"
```

---

### Task 4: Squelette de l'app (Electron, React, Tailwind v4, shadcn, UImaxxing)

**Files:**
- Create: `Launcher/package.json`, `Launcher/electron.vite.config.ts`, `Launcher/vite.web.config.ts`, `Launcher/vitest.config.ts`, `Launcher/tsconfig.json`, `Launcher/tsconfig.node.json`, `Launcher/tsconfig.web.json`, `Launcher/components.json`, `Launcher/saturnfn.config.json`, `Launcher/.gitignore`
- Create: `Launcher/src/main/index.ts`, `Launcher/src/preload/index.ts`
- Create: `Launcher/src/renderer/index.html`, `Launcher/src/renderer/src/main.tsx`, `Launcher/src/renderer/src/App.tsx`, `Launcher/src/renderer/src/lib/utils.ts`
- Create: `Launcher/src/renderer/src/styles/index.css`, `Launcher/src/renderer/src/styles/uimaxxing.css` (via CLI), `Launcher/src/renderer/src/styles/saturn.css`
- Create (via CLI): `Launcher/src/renderer/src/components/ui/*`, `Launcher/src/renderer/src/components/showcase/*`
- Test: `Launcher/tests/smoke.test.ts`

**Interfaces:**
- Produces: alias `@` → `src/renderer/src`, `@shared` → `src/shared` (Vite, vitest et les deux tsconfig) ; `cn(...inputs)` dans `@/lib/utils` ; scripts npm `dev`, `dev:repo`, `dev:web`, `build`, `typecheck`, `test`, `engine:pack`, `dist`.

- [ ] **Step 1: Écrire `package.json` et la configuration**

- `name: "saturnfn"`, `productName: "SaturnFN"`, `main: "out/main/index.js"`.
- Scripts :
  - `dev` : `electron-vite dev` ;
  - `dev:repo` : `SATURN_ENGINE=repo electron-vite dev` ;
  - `dev:web` : `vite --config vite.web.config.ts --port 5199` (renderer seul) ;
  - `build` : `electron-vite build` ;
  - `typecheck` : `tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json` ;
  - `test` : `vitest run` ;
  - `engine:pack` : `node scripts/pack-engine.mjs` ;
  - `dist` : `npm run engine:pack && electron-vite build && electron-builder --mac --universal`.
- Dépendances :
  - runtime : `react`, `react-dom`, `motion`, `@phosphor-icons/react`, `clsx`, `tailwind-merge`, `yauzl`, `@fontsource-variable/geist`, `@fontsource-variable/geist-mono`, `@fontsource/great-vibes` ;
  - dev : `electron`, `electron-vite`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `typescript@~5.9`, `@types/node`, `@types/react`, `@types/react-dom`, `@types/yauzl`, `vitest`, `electron-builder`.
- `saturnfn.config.json` : `{ "manifestUrl": "" }`.
- `.gitignore` : `node_modules/`, `out/`, `dist/`, `dist-engine/`, `resources/engine.zip`, `build/engine-staging/`.
- `index.html` : CSP `default-src 'self'; img-src 'self' data: https://fortnite-api.com saturn-engine:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'`, `<html lang="fr" class="dark" data-theme="dark">`.
- `src/main/index.ts` : la fenêtre décrite dans les contraintes globales, affichée sur `ready-to-show`. `src/preload/index.ts` : vide pour l'instant (la tâche 14 le remplit).

- [ ] **Step 2: Installer et brancher shadcn + UImaxxing**

Run (dans `Launcher/`) :
- `npm install` ;
- `npx shadcn@latest init` (CSS : `src/renderer/src/styles/index.css`, alias `@/components`, `@/lib/utils`) ;
- `npx shadcn@latest add https://uimaxx.ing/r/uimaxxing.json` ;
- puis `npx shadcn@latest add https://uimaxx.ing/r/<nom>.json` pour : gradient-glow-button, task-list-card, back-next-pills, linear-progress, donut-progress-ring, counter-progress-ring, terminal-card, settings-panel, arc-spinner, dot-matrix, progressive-blur, sparkline, ticker-text, tabs, badge, pill-button, orb-button, avatar.

Si la CLI dépose `uimaxxing.css` ailleurs (chemin `app/uimaxxing.css` du registre), le déplacer dans `src/renderer/src/styles/`. `index.css` doit contenir, dans cet ordre, `@import "tailwindcss";`, `@import "./uimaxxing.css";` et `@import "./saturn.css";`, sans variables shadcn qui écraseraient les tokens UImaxxing.

- [ ] **Step 3: Écrire `saturn.css`**

- Sur `:root`, redéfinir les accents UImaxxing en violet : `--color-accent-indigo: #6d28d9`, `--color-accent-violet: #8b5cf6`, `--color-accent-peach: #c084fc`, `--color-accent-blue: #a78bfa`.
- Ajouter `--color-saturn-deep: #6d28d9`, `--color-saturn: #8b5cf6`, `--color-saturn-light: #c084fc`, `--color-saturn-accent: #9a7bff`.
- Utilitaires `.saturn-gradient` (`linear-gradient(135deg, deep, saturn, light)`), `.saturn-text` (même dégradé en `background-clip: text`), `.saturn-glow` (`box-shadow: 0 0 60px rgb(139 92 246 / .35)`), `.drag` / `.no-drag` (`-webkit-app-region`).
- `body` : fond `#000`, police Geist, `user-select: none` hors champs.

`main.tsx` importe les trois polices et `index.css`. `App.tsx` affiche « SaturnFN » en `.saturn-text` au centre d'un écran noir.

- [ ] **Step 4: Écrire le test de fumée**

```ts
import { cn } from '@/lib/utils';
test('vitest resolves the renderer alias', () => { expect(cn('a', false && 'b', 'c')).toBe('a c'); });
```

- [ ] **Step 5: Vérifier**

Run: `npm run typecheck && npx vitest run`
Expected: PASS
Run: `npm run dev:web`, puis ouvrir `http://localhost:5199` dans le navigateur intégré
Expected: écran noir, « SaturnFN » en dégradé violet, aucune erreur dans la console

- [ ] **Step 6: Commit**

```bash
git add Launcher
git commit -m "Scaffold the SaturnFN launcher with Electron, React, Tailwind v4 and UImaxxing"
```

---

### Task 5: Types partagés, chemins et réglages

**Files:**
- Create: `Launcher/src/shared/types.ts`, `Launcher/src/shared/constants.ts`
- Create: `Launcher/src/main/paths.ts`, `Launcher/src/main/settings.ts`
- Test: `Launcher/tests/settings.test.ts`, `Launcher/tests/paths.test.ts`

**Interfaces:**
- Produces (`src/shared/types.ts`), contrat utilisé par toutes les tâches suivantes :

```ts
export type SetupStep = 'pseudo' | 'checks' | 'build' | 'prepare' | 'done';
export type LauncherSettings = { introSeen: boolean; setupStep: SetupStep; buildRoot: string | null;
  installDir: string | null; lastLaunchedBuildRoot: string | null };
export type Manifest = { schema: 1; build: { version: string; url: string; size: number; sha256: string };
  engine: { version: string; url: string; sha256: string } };
export type ManifestStatus = { status: 'ok'; manifest: Manifest }
  | { status: 'unconfigured' | 'unreachable' | 'invalid'; error: string };
export type SystemInfo = { arch: 'arm64' | 'x64'; rosettaNeeded: boolean; rosettaInstalled: boolean; macosVersion: string };
export type BuildCheck = { ok: true; root: string } | { ok: false; reason: string };
export type Result = { ok: true } | { ok: false; reason: string };
export type TaskKind = 'engine' | 'download' | 'extract' | 'prepare' | 'launch';
export type TaskProgress = { task: TaskKind; state: 'running' | 'paused' | 'done' | 'error'; done: number; total: number;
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
export type LogSource = 'launcher' | 'backend' | 'client' | 'host';
export type LauncherState = { settings: LauncherSettings; manifest: ManifestStatus; system: SystemInfo;
  engine: { root: string; version: string | null; isRepo: boolean; updateAvailable: string | null };
  defaultInstallDir: string };
export type SaturnEvent = { type: 'state'; state: LauncherState } | { type: 'progress'; progress: TaskProgress }
  | { type: 'game'; status: GameStatus } | { type: 'log'; source: LogSource; line: string };
export interface SaturnApi {
  getState(): Promise<LauncherState>;
  onEvent(listener: (event: SaturnEvent) => void): () => void;
  updateSettings(patch: Partial<LauncherSettings>): Promise<LauncherSettings>;
  installRosetta(): Promise<Result>;
  diskSpace(dir: string): Promise<{ free: number; needed: number }>;
  pickBuildFolder(): Promise<string | null>;
  pickInstallDir(): Promise<string | null>;
  validateBuild(dir: string): Promise<BuildCheck>;
  useBuildFolder(dir: string): Promise<BuildCheck>;   // valide, puis enregistre buildRoot et setupStep 'prepare'
  startDownload(installDir: string): Promise<void>;
  pauseDownload(): Promise<void>;
  prepare(): Promise<void>;
  launch(): Promise<void>;
  gameStatus(): Promise<GameStatus>;
  accountSummary(): Promise<AccountSummary>;
  setDisplayName(name: string): Promise<Result>;
  news(): Promise<NewsItem[]>;
  checkEngineUpdate(): Promise<string | null>;
  updateEngine(): Promise<void>;
  readLog(source: LogSource, lines: number): Promise<string[]>;
  openDataFolder(): Promise<void>;
}
```

- Produces (`src/shared/constants.ts`) : `BUILD_VERSION`, `CLIENT_UUID`, `PAK_COUNT = 44`, `CLIENT_EXECUTABLE`, `EXTRACTED_BUILD_BYTES = 97 * 2 ** 30`, `SPACE_MARGIN_BYTES = 5 * 2 ** 30`, `DISPLAY_NAME_PATTERN`, `DEFAULT_DISPLAY_NAME = 'player'`, `BACKEND_URL = 'http://127.0.0.1:3551'`, `COSMETIC_TYPES: CosmeticType[]` (dans l'ordre du type), valeurs des contraintes globales.
- Produces (`paths.ts`) : `resolvePaths(input: { userData: string; appPath: string; resourcesPath: string; engineMode?: string; home?: string }): LauncherPaths` avec `LauncherPaths = { userData; settingsFile; launcherLog; engineRoot; engineIsRepo: boolean; saved; downloads; bundledEngineZip; defaultInstallDir }`. `engineMode === 'repo'` → `engineRoot = path.resolve(appPath, '..')`, sinon `join(userData, 'engine')`. `saved = join(engineRoot, 'Saved/Lobby')`, `settingsFile = join(userData, 'settings.json')`, `launcherLog = join(userData, 'launcher.log')`, `downloads = join(userData, 'downloads')`, `bundledEngineZip = join(resourcesPath, 'engine.zip')`, `defaultInstallDir = join(home ?? os.homedir(), 'SaturnFN')`.
- Produces (`settings.ts`) : `DEFAULT_SETTINGS = { introSeen: false, setupStep: 'pseudo', buildRoot: null, installDir: null, lastLaunchedBuildRoot: null }`, `loadSettings(file: string): LauncherSettings`, `saveSettings(file: string, patch: Partial<LauncherSettings>): LauncherSettings` (écriture atomique `.tmp` puis `rename`).

- [ ] **Step 1: Écrire les tests qui échouent**

- `settings.test.ts` :
  - fichier absent → `DEFAULT_SETTINGS` ;
  - JSON corrompu → `DEFAULT_SETTINGS` ;
  - `saveSettings(file, { introSeen: true })` puis `loadSettings` → `introSeen: true`, le reste par défaut ;
  - `setupStep: 'nimporte'` dans le fichier → `'pseudo'` ;
  - clé inconnue retirée.
- `paths.test.ts` :
  - `engineMode: 'repo'` avec `appPath: '/r/Launcher'` → `engineRoot: '/r'`, `engineIsRepo: true`, `saved: '/r/Saved/Lobby'` ;
  - sans mode → `engineRoot: '<userData>/engine'`.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/settings.test.ts tests/paths.test.ts`
Expected: FAIL, modules introuvables

- [ ] **Step 3: Implémenter `constants.ts`, `paths.ts`, `settings.ts`**

- [ ] **Step 4: Vérifier que tout passe**

Run: `npx vitest run && npm run typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/shared Launcher/src/main/paths.ts Launcher/src/main/settings.ts Launcher/tests
git commit -m "Add launcher shared types, paths and settings"
```

---

### Task 6: Manifeste

**Files:**
- Create: `Launcher/src/main/manifest.ts`
- Test: `Launcher/tests/manifest.test.ts`

**Interfaces:**
- Consumes: `Manifest`, `ManifestStatus` (tâche 5).
- Produces:
  - `class ManifestError extends Error { code: 'unconfigured' | 'unreachable' | 'invalid' }` ;
  - `parseManifest(value: unknown): Manifest` ;
  - `fetchManifest(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 10_000): Promise<Manifest>` ;
  - `manifestStatus(url: string, fetchImpl?: typeof fetch): Promise<ManifestStatus>` (ne lève jamais).

- [ ] **Step 1: Écrire les tests qui échouent**

Avec un manifeste valide de référence (`build.size: 51971424291`, sha256 de 64 hexadécimaux, URL `https://…`) :
- valide → renvoyé tel quel ;
- `build.url` en `http://` → `ManifestError` code `invalid` dont le message contient `build.url` ;
- `engine.sha256` trop court → `invalid` ;
- `build.size: 0` → `invalid` ;
- `schema: 2` → `invalid` ;
- `fetchManifest('')` → code `unconfigured`, message exact `Le lien du build n’est pas encore configuré.` ;
- fetch factice qui répond 404 → `unreachable`, message `Le manifeste est injoignable (HTTP 404).` ;
- réponse non JSON → `invalid` ;
- `manifestStatus` renvoie `{ status: 'unconfigured', error }` au lieu de lever.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/manifest.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter**

Le format du message d'erreur est `Le manifeste est invalide : <champ>.` (exemple : `build.url`). L'URL du manifeste elle-même doit aussi être en https (sinon `invalid`). Le délai passe par `AbortSignal.timeout(timeoutMs)`, et un dépassement donne `unreachable`.

- [ ] **Step 4: Vérifier que tout passe**

Run: `npx vitest run tests/manifest.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/main/manifest.ts Launcher/tests/manifest.test.ts
git commit -m "Parse and fetch the SaturnFN manifest"
```

---

### Task 7: Vérifications système (Rosetta, espace disque)

**Files:**
- Create: `Launcher/src/main/system.ts`
- Test: `Launcher/tests/system.test.ts`

**Interfaces:**
- Consumes: `SystemInfo`, `Result`, `EXTRACTED_BUILD_BYTES`, `SPACE_MARGIN_BYTES`.
- Produces:
  - `type Run = (file: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>` et `defaultRun` (`execFile`, ne lève jamais) ;
  - `detectSystem(arch: string = process.arch, run: Run = defaultRun): Promise<SystemInfo>` ;
  - `installRosetta(run: Run = defaultRun): Promise<Result>` ;
  - `freeSpace(dir: string): Promise<number>` ;
  - `requiredSpace(zipSize: number): number`.

- [ ] **Step 1: Écrire les tests qui échouent**

- `detectSystem('arm64', run)` où `run('/usr/bin/arch', ['-x86_64', '/usr/bin/true'])` renvoie le code 0 → `{ rosettaNeeded: true, rosettaInstalled: true }` ; avec le code 1 → `rosettaInstalled: false`.
- `detectSystem('x64', run)` → `rosettaNeeded: false`, sans appeler `/usr/bin/arch`.
- `macosVersion` vient de `run('/usr/bin/sw_vers', ['-productVersion'])` sans espaces (`'26.1'`).
- `installRosetta` avec `stderr` contenant `(-128)` → `{ ok: false, reason: 'Installation annulée.' }` ; autre échec → raison qui commence par `Rosetta n’a pas pu s’installer`.
- `freeSpace(join(tmp, 'a/b/c'))` (inexistant) → nombre > 0.
- `requiredSpace(51971424291) === 51971424291 + 97 * 2 ** 30 + 5 * 2 ** 30`.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/system.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter**

`installRosetta` lance `/usr/bin/osascript -e 'do shell script "/usr/sbin/softwareupdate --install-rosetta --agree-to-license" with administrator privileges'`. `freeSpace` remonte jusqu'au premier parent existant, puis renvoie `fs.promises.statfs` → `bavail * bsize`.

- [ ] **Step 4: Vérifier que tout passe**

Run: `npx vitest run tests/system.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/main/system.ts Launcher/tests/system.test.ts
git commit -m "Add Rosetta and disk space checks"
```

---

### Task 8: Téléchargement avec reprise

**Files:**
- Create: `Launcher/src/main/download.ts`
- Test: `Launcher/tests/download.test.ts`

**Interfaces:**
- Produces:
  - `class DownloadError extends Error { code: 'checksum' | 'http' | 'network' | 'aborted' }` ;
  - `type DownloadProgress = { done: number; total: number; bytesPerSecond: number; etaSeconds: number | null }` ;
  - `downloadFile(options: { url: string; dest: string; size: number; sha256: string; signal?: AbortSignal; onProgress?: (p: DownloadProgress) => void; retries?: number; retryDelayMs?: (attempt: number) => number }): Promise<void>`.

- [ ] **Step 1: Écrire les tests qui échouent**

Serveur `http.createServer` local qui sert un tampon aléatoire de 1 Mio, avec `Range` géré, et des réglages par test : `ignoreRange`, `dropAfter` (coupe la connexion après N octets à la première requête), `status`. Il compte les requêtes et garde les en-têtes `range` reçus.

- `downloads the whole file, removes the .part and reports full progress`.
- `resumes from an existing .part with a Range request` : `.part` contenant les 300 Kio du début, puis `range` reçu `bytes=307200-` et fichier final identique.
- `restarts from zero when the server ignores Range` : `.part` de 300 Kio, `ignoreRange: true`, puis fichier final de 1 Mio identique. *(Review Focus)*
- `retries after a dropped connection` : `dropAfter: 400 * 1024`, `retryDelayMs: () => 0`, puis fichier final identique.
- `rejects a wrong checksum and deletes everything` : `DownloadError` code `checksum`, ni `dest` ni `.part` n'existent.
- `pauses on abort and keeps the .part` : abandon au premier `onProgress`, puis code `aborted` et `.part` présent.
- `does not retry a 404` : code `http`, 1 seule requête.
- `returns at once when dest already exists with the right hash`.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/download.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter**

- `fetch` (redirections suivies) avec `Range: bytes=<n>-` quand `.part` contient `n > 0` octets. Les `n` octets existants sont d'abord re-hachés dans le `sha256` en cours.
- Réponses : 206 → ajout à la suite ; 200 → on tronque et on repart de 0 avec un hachage neuf ; 416 avec `n === size` → terminé.
- Retentatives : 5xx et erreurs réseau, jusqu'à `retries` (5 par défaut), délai `retryDelayMs(attempt)` (par défaut `1000 * 2 ** attempt`), en reprenant depuis la longueur courante. 4xx (hors 416) → `http` sans retentative.
- Fin : taille et `sha256` vérifiés, puis `rename(.part, dest)`.
- Progression émise toutes les 250 ms au plus ; débit lissé sur 3 s ; `etaSeconds` à `null` tant que le débit est nul.

- [ ] **Step 4: Vérifier que tout passe**

Run: `npx vitest run tests/download.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/main/download.ts Launcher/tests/download.test.ts
git commit -m "Add resumable verified downloads"
```

---

### Task 9: Décompression

**Files:**
- Create: `Launcher/src/main/extract.ts`
- Create: `Launcher/tests/helpers/zip.ts`
- Test: `Launcher/tests/extract.test.ts`

**Interfaces:**
- Consumes: `BUILD_VERSION`.
- Produces:
  - `class ExtractError extends Error { code: 'invalid' | 'exists' | 'aborted' }` ;
  - `extractZip(options: { zipPath: string; destDir: string; layout: 'build' | 'flat'; signal?: AbortSignal; onProgress?: (p: { done: number; total: number }) => void }): Promise<{ root: string }>` ;
  - `readZipEntry(zipPath: string, name: string): Promise<Buffer | null>` ;
  - helper de test `makeZip(entries: Array<{ name: string; data?: Buffer; mode?: number }>): Buffer` (zip « stored », CRC via `zlib.crc32`, mode dans les attributs externes ; un nom qui finit par `/` est un dossier).

- [ ] **Step 1: Écrire les tests qui échouent**

- `layout build moves the single root folder into destDir` :
  - entrées `Build/a.txt`, `Build/sub/b.txt`, `Build/._a.txt`, `__MACOSX/Build/x` → `{ root: join(dest, 'Build') }` ;
  - `a.txt` et `sub/b.txt` présents, aucun `._a.txt` ni `__MACOSX` ;
  - dernier `onProgress`, `done === total`.
- `keeps the executable bit and symlinks` :
  - `Build/bin` en mode `0o100755` → `stat.mode & 0o777 === 0o755` ;
  - `Build/Current` en mode `0o120777` avec pour contenu `A` → `readlink === 'A'`.
- `rejects entries and links that leave the folder` :
  - entrée `Build/../../evil.txt` → `ExtractError` code `invalid`, rien d'écrit hors de `dest` ;
  - lien vers `/etc` → `invalid`.
- `layout flat puts the archive contents directly in destDir` : entrées `Tools/x.js` et `engine.json` → `{ root: dest }`, `dest` ne doit pas exister avant.
- `an interrupted extraction leaves no build behind and the next one succeeds` : abandon au premier `onProgress` → code `aborted`, `join(dest, 'Build')` n'existe pas ; un second appel sans abandon réussit. *(Review Focus)*
- `refuses to overwrite an existing build folder` : `join(dest, 'Build')` existe → code `exists`.
- `readZipEntry returns one entry or null`.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/extract.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter**

- `yauzl.open` avec `lazyEntries` et `validateEntrySizes`. Première passe sur le répertoire central pour le total (entrées ignorées exclues), seconde passe pour extraire.
- Extraction dans `<destDir>/.saturnfn/extracting/`, supprimé au début de chaque appel.
- Mode = `externalFileAttributes >>> 16` : si `(mode & 0o170000) === 0o120000`, le contenu est la cible du lien (refuser une cible absolue ou qui sort du dossier) ; sinon `chmod(mode & 0o777)` quand le mode est non nul.
- Fin, `layout 'build'` : le dossier racine unique est renommé en `join(destDir, <son nom>)` ; sans racine unique, `join(destDir, BUILD_VERSION)`. Fin, `layout 'flat'` : le dossier de travail est renommé en `destDir`. Puis suppression de `.saturnfn/extracting`.

- [ ] **Step 4: Vérifier que tout passe**

Run: `npx vitest run tests/extract.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/main/extract.ts Launcher/tests/extract.test.ts Launcher/tests/helpers/zip.ts
git commit -m "Add safe zip extraction with progress"
```

---

### Task 10: Validation d'un dossier de build

**Files:**
- Create: `Launcher/src/main/build.ts`
- Create: `Launcher/tests/helpers/macho.ts`
- Test: `Launcher/tests/build.test.ts`

**Interfaces:**
- Consumes: `BuildCheck`, `BUILD_VERSION`, `CLIENT_UUID`, `PAK_COUNT`, `CLIENT_EXECUTABLE`.
- Produces:
  - `readMachOUuid(file: string): Promise<string | null>` (UUID en majuscules avec tirets ; Mach-O 64 bits simple, ou binaire « fat », tranche x86_64 `0x01000007`) ;
  - `validateBuild(dir: string): Promise<BuildCheck>` ;
  - helpers de test `makeMachO(uuid: string): Buffer` et `makeFat(slices: Array<{ cpuType: number; data: Buffer }>): Buffer`.

- [ ] **Step 1: Écrire les tests qui échouent**

Fixture : `join(tmp, 'Mon Disque', BUILD_VERSION)`, avec 44 `.pak` vides, 44 fichiers `._N.pak` et un exécutable `makeMachO(CLIENT_UUID)`.

- valide → `{ ok: true, root }` ; *(Review Focus : espace dans le chemin, fichiers `._*`)*
- choisir `join(tmp, 'Mon Disque')` → retrouve le dossier `BUILD_VERSION` ; choisir `<root>/FortniteGame` → `root` ;
- 43 paks → `{ ok: false, reason: 'Il manque 1 pak sur 44 dans FortniteGame/Content/Paks.' }` ; 41 paks → `'Il manque 3 paks sur 44 dans FortniteGame/Content/Paks.'` ;
- 45 paks → `'Ce dossier contient 45 paks au lieu de 44 : ce n’est pas le build 13.40 Mac.'` ;
- exécutable absent → `'L’exécutable du jeu est introuvable : ce n’est pas un build Mac.'` ;
- autre UUID → `'Ce n’est pas le build 13.40 Mac (CL 14190742).'` ;
- dossier vide → `'Ce dossier ne contient pas de build Fortnite (dossier FortniteGame introuvable).'` ;
- `readMachOUuid` sur `makeFat([{ cpuType: 0x0100000c, … }, { cpuType: 0x01000007, data: makeMachO(CLIENT_UUID) }])` → `CLIENT_UUID`.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/build.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter**

Dossiers candidats, dans l'ordre : `dir`, `join(dir, BUILD_VERSION)`, `dirname(dir)` si `basename(dir) === 'FortniteGame'`. Le premier qui contient `FortniteGame/` est retenu. Lecture Mach-O : en-tête puis commandes de chargement, `LC_UUID = 0x1b`, avec une lecture partielle du fichier (les 64 premiers Kio suffisent).

- [ ] **Step 4: Vérifier que tout passe**

Run: `npx vitest run tests/build.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/main/build.ts Launcher/tests/build.test.ts Launcher/tests/helpers/macho.ts
git commit -m "Validate Fortnite 13.40 Mac build folders"
```

---

### Task 11: Moteur (empaquetage, installation, mise à jour)

**Files:**
- Create: `Launcher/scripts/pack-engine.mjs`
- Create: `Launcher/src/main/engine.ts`
- Test: `Launcher/tests/engine.test.ts`

**Interfaces:**
- Consumes: `extractZip`, `readZipEntry` (tâche 9).
- Produces:
  - `ENGINE_FILES = ['Tools/Lobby', 'Tools/Match/arguments.js', 'Binaries/Mac/FortExternalServer', 'Binaries/Mac/LocalServiceRedirect.dylib', 'Saved/Lobby/keys.json']` (dans `pack-engine.mjs`) ;
  - `readEngineVersion(root: string): string | null` (`engine.json` ; le repo sans `engine.json` → `'dev'`) ;
  - `isNewerVersion(candidate: string, current: string | null): boolean` ;
  - `installEngineZip(zipPath: string, root: string): Promise<string>` (renvoie la version installée) ;
  - `ensureBundledEngine(bundledZip: string, root: string): Promise<{ version: string | null; installed: boolean }>`.

- [ ] **Step 1: Écrire les tests qui échouent**

Zips de moteur faits avec `makeZip` : `engine.json` `{ version }`, `Tools/Lobby/server.js`, `Saved/Lobby/keys.json`.

- installation dans un dossier vide → renvoie la version ; fichiers présents.
- mise à jour : `root/Saved/Lobby/profiles.json` et `stats.json` existants, nouveau zip avec un autre `server.js` et un autre `keys.json` → profils et stats conservés, `keys.json` et `server.js` remplacés, ni `root.new` ni `root.old` restants.
- `ensureBundledEngine` : même version déjà installée → `installed: false` ; zip absent → `{ version: <actuelle>, installed: false }` ; version plus récente → `installed: true`.
- `isNewerVersion('2026.10.17-aaa', '2026.10.16-zzz') === true`, `isNewerVersion('2026.10.16-a', '2026.10.16-a') === false`, `isNewerVersion('x', null) === true`, `isNewerVersion('2027.01.01-a', 'dev') === false`.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/engine.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter `engine.ts`**

`installEngineZip` :
1. `extractZip({ layout: 'flat', destDir: root + '.new' })`, après avoir supprimé un éventuel `root + '.new'` ;
2. chaque entrée de l'ancien `root/Saved/Lobby` absente du nouveau y est déplacée (les fichiers du zip gagnent, donc `keys.json` est mis à jour) ;
3. `root` → `root + '.old'`, puis `root + '.new'` → `root`, puis suppression de `.old`.

Comparaison de versions : chaîne par chaîne ; `'dev'` n'est jamais mis à jour.

- [ ] **Step 4: Implémenter `pack-engine.mjs`**

1. Dans le repo (`..`), lancer `make -f Makefile.mac -j4 all Binaries/Mac/LocalServiceRedirect.dylib`.
2. Copier `ENGINE_FILES` dans `build/engine-staging/` avec `fs.cpSync(..., { recursive: true, verbatimSymlinks: true })`.
3. Écrire `engine.json` `{ version: 'AAAA.MM.JJ-<git rev-parse --short HEAD>', commit }`.
4. Zipper avec `/usr/bin/zip -qry -X`, vers `dist-engine/engine-<version>.zip` et une copie en `resources/engine.zip`.
5. Afficher la version, le sha256 et la taille, puis échouer si `keys.json` ou l'un des binaires manque.

- [ ] **Step 5: Vérifier**

Run: `npx vitest run tests/engine.test.ts`
Expected: PASS
Run: `npm run engine:pack`
Expected: `resources/engine.zip` créé ; `unzip -l resources/engine.zip` liste `engine.json`, `Tools/Lobby/launch.js`, `Binaries/Mac/FortExternalServer`, `Saved/Lobby/keys.json` ; `git status` ne montre ni `engine.zip` ni `keys.json`

- [ ] **Step 6: Commit**

```bash
git add Launcher/scripts/pack-engine.mjs Launcher/src/main/engine.ts Launcher/tests/engine.test.ts
git commit -m "Package, install and update the SaturnFN engine"
```

---

### Task 12: Exécution du moteur (préparation, lancement, état du jeu)

**Files:**
- Create: `Launcher/src/main/game.ts`
- Test: `Launcher/tests/game.test.ts`

**Interfaces:**
- Consumes: `GameStatus`, `BACKEND_URL`.
- Produces:
  - `runEngineScript(options: { execPath: string; engineRoot: string; script: string; args: string[]; prebuilt: boolean; onLine?: (line: string) => void }): Promise<{ code: number; lastLine: string }>` ;
  - `class GameLauncher { constructor(deps: { execPath: string; engineRoot: string; saved: string; prebuilt: boolean; onLine?: (line: string) => void; isClientRunning?: () => boolean }); launch(buildRoot: string, previousBuildRoot: string | null): Promise<void>; prepare(buildRoot: string): Promise<void> }` ;
  - `readGameStatus(saved: string, fetchHealth?: () => Promise<any | null>, isAlive?: (pid: number) => boolean): Promise<Pick<GameStatus, 'backend' | 'client' | 'match'>>`.

- [ ] **Step 1: Écrire les tests qui échouent**

Faux moteur dans un dossier temporaire : `Tools/Lobby/launch.js` et `Tools/Lobby/prepare.js` qui affichent `ELECTRON_RUN_AS_NODE`, `FORT_PREBUILT` et `argv`, ajoutent une ligne à `count.txt`, puis `process.exit(Number(process.env.FAKE_EXIT || 0))`. `execPath = process.execPath`.

- les lignes arrivent dans `onLine`, `lastLine` = dernière ligne non vide, `ELECTRON_RUN_AS_NODE=1` reçu ;
- `FORT_PREBUILT=1` seulement avec `prebuilt: true` ;
- sortie non nulle → `launch` lève une erreur dont le message est la dernière ligne ;
- deux `launch` simultanés → `count.txt` ne contient qu'une ligne, et les deux promesses se résolvent ; *(Review Focus)*
- changement de `buildRoot` avec le client arrêté → `saved/Runtime` supprimé avant le script ;
- changement de `buildRoot` avec le client ouvert → `'Quitte Fortnite avant de changer de dossier de build.'` ;
- `readGameStatus` :
  - santé `{ service: 'FortExternalServer-lobby', match: { state: 'running' } }` et `client-pid.json` avec `process.pid` → `{ backend: 'running', client: 'running', match: 'running' }` ;
  - santé `null` et pas de fichier → `{ backend: 'stopped', client: 'stopped', match: 'idle' }`.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/game.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter**

- `spawn(execPath, [join(engineRoot, script), ...args], { cwd: engineRoot, env })`, où `env` contient `ELECTRON_RUN_AS_NODE` et éventuellement `FORT_PREBUILT` ; stdout et stderr découpés en lignes, morceaux partiels gérés.
- `launch` exécute `Tools/Lobby/launch.js <buildRoot>` en un seul vol : la promesse en cours est réutilisée. `prepare` exécute `Tools/Lobby/prepare.js <buildRoot>`. Une erreur sans ligne donne `'Le lancement a échoué. Voir les logs.'`.
- `isClientRunning` par défaut : lit `saved/client-pid.json`, puis `process.kill(pid, 0)`. `fetchHealth` par défaut : `GET BACKEND_URL/health` avec 1,5 s de délai, `null` en cas d'échec.

- [ ] **Step 4: Vérifier que tout passe**

Run: `npx vitest run tests/game.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/main/game.ts Launcher/tests/game.test.ts
git commit -m "Run engine scripts and read the game status"
```

---

### Task 13: Compte, pseudo et news

**Files:**
- Create: `Launcher/src/main/account.ts`
- Test: `Launcher/tests/account.test.ts`

**Interfaces:**
- Consumes: `AccountSummary`, `NewsItem`, `Result`, `COSMETIC_TYPES`, `DISPLAY_NAME_PATTERN`, `DEFAULT_DISPLAY_NAME`.
- Produces:
  - `readAccountSummary(saved: string): AccountSummary` (ne lève jamais) ;
  - `writeDisplayName(saved: string, name: string): Result` ;
  - `stopBackend(saved: string, kill?: (pid: number, signal: string) => void): boolean` ;
  - `readNews(engineRoot: string): NewsItem[]`.

- [ ] **Step 1: Écrire les tests qui échouent**

Données synthétiques :
- `profiles.json` : `athena.stats.attributes = { level: 100, xp: 9258, favorite_character: 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', favorite_pickaxe: '', … }`, 3 objets `AthenaCharacter` et 1 `AthenaPickaxe` ; `common_core.items` avec un `Currency:MtxPurchased` de quantité `13500` ;
- `cosmetics.json` avec 10 `AthenaCharacter` ;
- `stats.json` avec 3 parties de 600 s et d'XP 100, 200, 300 ;
- `account.json` `{ displayName: 'Nova' }`.

Cas :
- résumé : `displayName: 'Nova'`, `level: 100`, `xp: 9258`, `vbucks: 13500`, `equipped.character` = le CID, `equipped.pickaxe: null`, `{ type: 'AthenaCharacter', owned: 3, available: 10 }`, `matchesPlayed: 3`, `playtimeSeconds: 1800`, `recentXp: [100, 200, 300]`, `lastMatch.id` = la dernière ;
- dossier vide → `displayName: 'player'`, `level: null`, `vbucks: null`, `matchesPlayed: 0`, `cosmetics` sur les 9 types avec `owned: 0` ; *(Review Focus)*
- `profiles.json` = `'{"athena":'` et `stats.json` = `'{'` → pas d'exception, mêmes valeurs par défaut ; *(Review Focus)*
- `writeDisplayName` : `' Nova '` → `{ ok: true }` et le fichier contient `Nova` ; `'Jean Luc'`, `'ab'`, `'éloïse'` → `{ ok: false, reason: 'Ton pseudo doit faire 3 à 16 caractères : lettres, chiffres, _ ou -.' }` ;
- `stopBackend` : `backend-pid.json` `{ pid: 4242 }` → `kill(4242, 'SIGTERM')` appelé, `true` ; sans fichier → `false` ;
- `readNews` : faux moteur dont `Tools/Lobby/season.js` exporte `contentPages()` avec une MOTD dont l'image vaut `https://…/images/welcome.png`, et `Season13/images/welcome.png` présent → `[{ id, title, body, image: 'saturn-engine://images/welcome.png' }]` ; une MOTD `hidden` est ignorée ; si `season.js` lève → `[]`.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/account.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter**

- `vbucks` : premier objet de `common_core` dont le `templateId` commence par `currency:mtx` (sans tenir compte de la casse).
- `readNews` : `createRequire(join(engineRoot, 'Tools/Lobby/season.js'))`, puis `contentPages('fr').battleroyalenewsv2.news.motds`. L'image devient `saturn-engine://images/<nom>` seulement si `<moteur>/Tools/Lobby/Season13/images/<nom>` existe, sinon `null`.

- [ ] **Step 4: Vérifier que tout passe**

Run: `npx vitest run tests/account.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/main/account.ts Launcher/tests/account.test.ts
git commit -m "Read the local account, stats and lobby news"
```

---

### Task 14: Contrôleur, IPC et fenêtre principale

**Files:**
- Create: `Launcher/src/shared/format.ts`
- Create: `Launcher/src/main/controller.ts`, `Launcher/src/main/ipc.ts`
- Modify: `Launcher/src/main/index.ts`, `Launcher/src/preload/index.ts`
- Create: `Launcher/src/renderer/src/env.d.ts`
- Test: `Launcher/tests/controller.test.ts`, `Launcher/tests/format.test.ts`

**Interfaces:**
- Consumes: tous les modules des tâches 5 à 13.
- Produces:
  - `format.ts` (utilisé aussi par le renderer) : `formatBytes(n: number): string`, `formatSpeed(bps: number): string`, `formatDuration(seconds: number): string`, `formatEta(seconds: number | null): string`, `formatDate(iso: string): string` ;
  - `type ControllerApi = Omit<SaturnApi, 'onEvent' | 'pickBuildFolder' | 'pickInstallDir' | 'openDataFolder'>` ;
  - `createController(deps: ControllerDeps): ControllerApi & { init(): Promise<void>; startPolling(intervalMs?: number): () => void }`.
  
  `ControllerDeps = { paths: LauncherPaths; manifestUrl: string; execPath: string; emit: (e: SaturnEvent) => void }` plus des remplacements facultatifs pour les tests : `fetchImpl`, `download`, `extract`, `validate`, `launcher`, `system: { detect, installRosetta, freeSpace }`, `readStatus`.

- [ ] **Step 1: Écrire les tests qui échouent**

`format.test.ts` (copie exacte) :

```ts
expect(formatBytes(51971424291)).toBe('52 Go');
expect(formatBytes(1536000)).toBe('1,5 Mo');
expect(formatBytes(999)).toBe('999 o');
expect(formatSpeed(1_500_000)).toBe('1,5 Mo/s');
expect(formatDuration(30)).toBe('< 1 min');
expect(formatDuration(3725)).toBe('1 h 2 min');
expect(formatDuration(7200)).toBe('2 h');
expect(formatEta(null)).toBe('—');
expect(formatEta(190)).toBe('environ 3 min');
```

`controller.test.ts` (faux modules, dossiers temporaires) :
- `startDownload` : manifeste OK, espace suffisant → appels dans l'ordre `download` → `extract` (layout `build`, `destDir` = `installDir`) → `validate` ; le zip est supprimé ; `settings.buildRoot` = racine validée, `setupStep: 'prepare'` ; événements `progress` émis pour `download` puis `extract`.
- validation en échec → le zip est gardé, l'erreur a pour message la raison.
- espace insuffisant (`free: 10e9`) → `'Il faut 161 Go libres sur ce disque, il reste 10 Go.'` (pour `size: 51971424291`), et `download` n'est pas appelé.
- manifeste non configuré → `'Le lien du build n’est pas encore configuré.'`.
- `join(installDir, BUILD_VERSION)` déjà valide → ni `download` ni `extract` appelés.
- `setDisplayName` avec le client ouvert → `{ ok: false, reason: 'Quitte Fortnite pour changer de pseudo.' }`.
- `updateEngine` avec le client ouvert → `'Quitte Fortnite pour mettre à jour le moteur.'`.

- [ ] **Step 2: Vérifier qu'ils échouent**

Run: `npx vitest run tests/controller.test.ts tests/format.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter `format.ts` et `controller.ts`**

- `formatBytes` : unités décimales `o`, `Ko`, `Mo`, `Go`, `To`. Une décimale sous 10, aucune au-dessus, virgule décimale écrite à la main (pas `Intl`).
- `init()` :
  1. installe le moteur embarqué si le moteur n'est pas le repo (`progress` `engine`) ;
  2. lit les réglages ;
  3. détecte le système ;
  4. lit `manifestStatus(manifestUrl)` et `updateAvailable` (`isNewerVersion(manifest.engine.version, version)`) ;
  5. émet `state`.
- `startDownload` : un seul `AbortController` à la fois ; `pauseDownload` l'interrompt et émet `progress` `paused`. Le zip va dans `join(installDir, '.saturnfn', '<version>.zip')`.
- `launch` : passe `lastLaunchedBuildRoot` à `GameLauncher.launch`, l'enregistre en cas de succès, et met à jour `launching`, `lastLine` et `error` du `GameStatus` émis.
- Lignes des scripts : ajoutées à `paths.launcherLog` et émises en `log` `launcher`.
- `readLog` : 256 Kio au plus en fin de fichier. Sources : `launcher` → `paths.launcherLog`, `backend` → `saved/backend-output.log`, `client` → `saved/client-output.log`, `host` → `saved/match-host.log`.
- `setDisplayName` : jeu fermé → `writeDisplayName` puis `stopBackend`.
- `startPolling` : `readGameStatus` toutes les 2 s, `game` émis seulement si l'état change.

- [ ] **Step 4: Implémenter `ipc.ts`, `index.ts`, preload, `env.d.ts`**

- `ipc.ts` : un `ipcMain.handle('saturn:<méthode>')` par méthode du contrôleur. `pickBuildFolder` et `pickInstallDir` passent par `dialog.showOpenDialog` (`openDirectory`, `createDirectory`), `openDataFolder` par `shell.openPath(paths.saved)`. Les événements partent sur `saturn:event`.
- `index.ts` :
  - `protocol.registerSchemesAsPrivileged([{ scheme: 'saturn-engine', privileges: { standard: true, secure: true, supportFetchAPI: true } }])` avant `ready` ;
  - `protocol.handle('saturn-engine', …)` sert `<moteur>/Tools/Lobby/Season13/images/<nom>` et refuse tout nom avec `/` ou `..` ;
  - `resolvePaths({ userData: app.getPath('userData'), appPath: app.getAppPath(), resourcesPath: process.resourcesPath, engineMode: process.env.SATURN_ENGINE })` ;
  - `manifestUrl` lu dans `saturnfn.config.json` (import JSON) ;
  - puis `controller.init()` et `startPolling()`.
- Preload : `contextBridge.exposeInMainWorld('saturn', api)`, `api` conforme à `SaturnApi`, `onEvent` renvoie la fonction de désabonnement. `env.d.ts` déclare `window.saturn?: SaturnApi`.

- [ ] **Step 5: Vérifier**

Run: `npx vitest run && npm run typecheck`
Expected: PASS
Run: `npm run dev:repo`, puis dans la console DevTools : `await window.saturn.getState()`
Expected: `engine.isRepo === true`, `engine.root` = le repo, `manifest.status === 'unconfigured'`, `system.arch === 'arm64'`

- [ ] **Step 6: Commit**

```bash
git add Launcher/src Launcher/tests
git commit -m "Wire the launcher controller to the window through IPC"
```

---

### Task 15: Fondations de l'UI (état, navigation, composants SaturnFN)

**Files:**
- Create: `Launcher/src/renderer/src/lib/api.ts`, `lib/mock.ts`, `lib/store.tsx`, `lib/cosmetics.ts`
- Create: `Launcher/src/renderer/src/components/saturn/` : `SaturnLogo.tsx`, `PlayButton.tsx`, `StepList.tsx`, `StepPills.tsx`, `ProgressBar.tsx`, `StatTile.tsx`, `CosmeticRing.tsx`, `CosmeticIcon.tsx`, `LogViewer.tsx`, `StatusPill.tsx`, `Card.tsx`, `TitleBar.tsx`, `Sidebar.tsx`, `AppShell.tsx`
- Modify: `Launcher/src/renderer/src/App.tsx`
- Test: `Launcher/tests/cosmetics.test.ts`

**Interfaces:**
- Consumes: `SaturnApi` et les types (tâche 5), `format.ts` (tâche 14).
- Produces:
  - `saturn: SaturnApi` (`window.saturn ?? createMockApi(scénario)`, scénario lu dans `?mock=new|ready`, `ready` par défaut) ;
  - `LauncherProvider` et `useLauncher(): { state: LauncherState | null; game: GameStatus; progress: Partial<Record<TaskKind, TaskProgress>>; logs: string[]; refresh(): Promise<void> }` (500 lignes de log au plus) ;
  - `cosmeticIconUrl(template: string | null): string | null`, `cosmeticLabel(template: string | null): string` ;
  - composants : `PlayButton({ label, sublabel?, disabled?, busy?, onClick })`, `StepList({ steps: Array<{ id: string; label: string; detail?: string; status: 'todo' | 'active' | 'done' | 'error' }> })`, `StepPills({ onBack?, onNext?, nextLabel?, nextDisabled? })`, `ProgressBar({ value, label, detail?, indeterminate? })` (`value` entre 0 et 1), `StatTile({ label, value, hint? })`, `CosmeticRing({ label, owned, available })`, `CosmeticIcon({ template, size })`, `LogViewer({ source, onSourceChange, lines })`, `StatusPill({ tone: 'ok' | 'warn' | 'off', label })`, `Card({ glow?, className, children })`, `SaturnLogo({ size, animated? })`, `Sidebar({ page, onNavigate })` et `AppShell({ page, onNavigate, children })` avec `page: 'home' | 'account' | 'settings'`.

- [ ] **Step 1: Écrire le test qui échoue**

```ts
expect(cosmeticIconUrl('AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor'))
  .toBe('https://fortnite-api.com/images/cosmetics/br/cid_434_athena_commando_f_stealthhonor/icon.png');
expect(cosmeticIconUrl(null)).toBeNull();
expect(cosmeticLabel('AthenaPickaxe:Pickaxe_ID_015_HolidayCandyCane')).toBe('Pickaxe ID 015 HolidayCandyCane');
expect(cosmeticLabel(null)).toBe('Aucun');
```

- [ ] **Step 2: Vérifier qu'il échoue**

Run: `npx vitest run tests/cosmetics.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter `lib/`**

`mock.ts` simule de façon crédible :
- un téléchargement de 52 Go qui avance avec des minuteries, puis une décompression ;
- un compte (niveau 100, 9 258 XP, 13 500 V-Bucks, 12 parties, skin `CID_434_Athena_Commando_F_StealthHonor`) ;
- une news ;
- un lancement qui passe le client à `running` après 3 s ;
- des lignes de log.

Le scénario `new` commence avec `introSeen: false` et `setupStep: 'pseudo'`.

- [ ] **Step 4: Implémenter les composants SaturnFN**

- `PlayButton` est adapté de `components/showcase/gradient-glow-button.tsx` : dégradé conique `#6d28d9`, `#8b5cf6`, `#c084fc`, `#9a7bff` ; hauteur 64 px, `px-14`, texte 18 px en capitales semi-grasses ; `busy` affiche un petit spinner ; `disabled` coupe la rotation et passe l'opacité à 50 %.
- `StepList` est adapté de `task-list-card`, `StepPills` de `back-next-pills`, `ProgressBar` de `linear-progress`, `CosmeticRing` de `donut-progress-ring`, `LogViewer` de `terminal-card` avec `Tabs` en pilules (`Launcher`, `Backend`, `Client`, `Partie`).
- `StatTile` utilise `TickerText` pour la valeur.
- `CosmeticIcon` revient à un rond `.bg-orb` avec l'initiale si l'image échoue.
- `SaturnLogo` est un SVG : planète en dégradé radial violet et anneau elliptique incliné (dégradé de trait), avec un halo animé si `animated`.
- `TitleBar` : 40 px en `.drag`, avec 80 px laissés aux feux de la fenêtre.
- `Sidebar` : icônes Phosphor `House`, `UserCircle`, `GearSix`, libellés `Accueil`, `Compte`, `Paramètres`, élément actif en pilule lumineuse.
- `Card` : `rounded-[26px] bg-surface border border-border`, halo `.saturn-glow` facultatif.

`App.tsx` : écran de démarrage tant que `state` est nul (logo animé) ; ensuite `introSeen` faux → intro (provisoirement un bouton), `setupStep !== 'done'` → assistant (provisoire), sinon `AppShell` avec trois pages provisoires et des transitions `AnimatePresence` (fondu et glissé de 8 px, 200 ms).

- [ ] **Step 5: Vérifier**

Run: `npx vitest run && npm run typecheck`
Expected: PASS
Run: `npm run dev:web`, puis ouvrir `http://localhost:5199/?mock=ready`
Expected: barre latérale et barre de titre visibles, la navigation entre les trois pages s'anime, aucune erreur dans la console

- [ ] **Step 6: Commit**

```bash
git add Launcher/src/renderer Launcher/tests/cosmetics.test.ts
git commit -m "Add the launcher UI foundation and SaturnFN components"
```

---

### Task 16: Intro animée

**Files:**
- Create: `Launcher/src/renderer/src/features/intro/timeline.ts`, `Intro.tsx`, `scenes.tsx`
- Modify: `Launcher/src/renderer/src/App.tsx`
- Test: `Launcher/tests/intro-timeline.test.ts`

**Interfaces:**
- Produces:
  - `INTRO_SCENES: ReadonlyArray<{ id: IntroSceneId; ms: number }>`, `INTRO_TOTAL_MS`, `sceneAt(elapsedMs: number): IntroSceneId | 'end'` ;
  - `Intro({ onDone }: { onDone: () => void })`.

- [ ] **Step 1: Écrire le test qui échoue**

```ts
expect(INTRO_SCENES.map(s => s.id)).toEqual(['planet', 'wordmark', 'slide-1', 'slide-2', 'slide-3', 'slide-4', 'welcome']);
expect(INTRO_TOTAL_MS).toBe(13_000);
expect(sceneAt(0)).toBe('planet');
expect(sceneAt(2_200)).toBe('wordmark');
expect(sceneAt(12_999)).toBe('welcome');
expect(sceneAt(13_000)).toBe('end');
```

Durées : `planet` 2200, `wordmark` 2000, chaque `slide-n` 1600, `welcome` 2400.

- [ ] **Step 2: Vérifier qu'il échoue**

Run: `npx vitest run tests/intro-timeline.test.ts`
Expected: FAIL

- [ ] **Step 3: Implémenter l'intro**

Scènes (spec §4.1), avec motion :
- **`planet`** : l'anneau se trace (`pathLength` de 0 à 1, 1,4 s), puis la planète arrive (échelle 0,8 → 1, opacité) et le halo respire.
- **`wordmark`** : « SaturnFN » lettre par lettre (flou de 12 px à 0, `y` de 20 à 0, décalage de 45 ms), puis « Chapitre 2 · Saison 3 ».
- **Quatre `slide`**, titres de 64 px, fondu et échelle 1,04 → 1, fond `DotMatrix` violet, textes exacts :
  - « Ton jeu. Installé en un clic. »
  - « 3 512 cosmétiques. Tout ton casier. »
  - « Solo, Duo, Section — avec 32 bots. »
  - « Ton niveau. Tes parties. Ton temps de jeu. »
- **`welcome`** : « Bienvenue » en `<text>` SVG, police Great Vibes, trait `#c084fc` animé par `stroke-dasharray` (1,8 s), puis remplissage en fondu ; la planète glisse vers le haut à gauche ; `onDone` à la fin.

Bouton « Passer » en haut à droite ; Espace et Échap appellent `onDone`. Avec `useReducedMotion()`, seulement des fondus. Dans `App.tsx`, `onDone` appelle `saturn.updateSettings({ introSeen: true })` puis `refresh()`.

- [ ] **Step 4: Vérifier**

Run: `npx vitest run tests/intro-timeline.test.ts && npm run typecheck`
Expected: PASS
Run: `npm run dev:web`, ouvrir `http://localhost:5199/?mock=new`, captures à 1 s, 3 s, 6 s et 11 s
Expected: l'anneau qui se trace, le nom qui apparaît, un plan de présentation, « Bienvenue » écrit ; « Passer » mène à l'assistant

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/renderer/src/features/intro Launcher/src/renderer/src/App.tsx Launcher/tests/intro-timeline.test.ts
git commit -m "Add the Apple-style SaturnFN intro"
```

---

### Task 17: Assistant d'installation

**Files:**
- Create: `Launcher/src/renderer/src/features/setup/SetupWizard.tsx`, `steps/PseudoStep.tsx`, `steps/ChecksStep.tsx`, `steps/BuildStep.tsx`, `steps/PrepareStep.tsx`, `steps/DoneStep.tsx`
- Modify: `Launcher/src/renderer/src/App.tsx`

**Interfaces:**
- Consumes: `useLauncher`, `saturn`, composants de la tâche 15, `format.ts`, `DISPLAY_NAME_PATTERN`.
- Produces: `SetupWizard()`, qui affiche l'étape `state.settings.setupStep`.

- [ ] **Step 1: Implémenter la mise en page**

À gauche, `SaturnLogo` et un `StepList` des cinq étapes (« Ton pseudo », « Vérifications », « Le jeu », « Préparation », « Terminé »), statut tiré de `setupStep`. À droite, une `Card` qui contient l'étape, avec `StepPills` en bas. Chaque passage à l'étape suivante appelle `saturn.updateSettings({ setupStep })`.

- [ ] **Step 2: Implémenter les étapes**

- **Pseudo** : champ arrondi, validation en direct avec `DISPLAY_NAME_PATTERN` et le message `Ton pseudo doit faire 3 à 16 caractères : lettres, chiffres, _ ou -.` ; « Suivant » appelle `setDisplayName`.
- **Vérifications** :
  - ligne Rosetta : OK, ou bouton « Installer Rosetta » avec la note `En cliquant, tu acceptes la licence d’Apple pour Rosetta. macOS va te demander ton mot de passe.` ; « Suivant » est bloqué tant que Rosetta manque ;
  - note : `La première fois qu’une partie démarre, macOS peut te demander ton mot de passe : c’est normal, le serveur de partie prend le contrôle du jeu.`
- **Le jeu** : deux cartes au choix.
  - « J’ai déjà le build » : sélecteur → `useBuildFolder` → chemin validé, ou la raison en rouge avec « Choisir un autre dossier ».
  - « Télécharger » : grisée avec `Le lien du build n’est pas encore configuré.` si le manifeste n'est pas `ok`. Sinon :
    - destination (défaut `state.defaultInstallDir`, bouton « Changer ») ;
    - `diskSpace` affiché « Nécessaire / Disponible » ;
    - bouton `Télécharger (${formatBytes(size)})` ;
    - vue de progression : `ProgressBar` avec `formatBytes(done) / formatBytes(total)`, `formatSpeed`, `formatEta`, boutons « Pause » / « Reprendre » ;
    - puis la décompression en `ProgressBar` « Décompression… ».
- **Préparation** : lance `saturn.prepare()` à l'affichage ; `ProgressBar` indéterminée avec la dernière ligne de log ; en cas d'erreur, le message et « Réessayer ».
- **Terminé** : coche animée, « Tout est prêt », `PlayButton` « Jouer » → `updateSettings({ setupStep: 'done' })`, puis `saturn.launch()`.

- [ ] **Step 3: Vérifier**

Run: `npm run typecheck`
Expected: PASS
Run: `npm run dev:web`, ouvrir `http://localhost:5199/?mock=new`, passer l'intro et parcourir les cinq étapes (pseudo invalide puis valide, téléchargement simulé avec pause et reprise)
Expected: chaque étape s'affiche sans erreur dans la console, le `StepList` coche les étapes, une capture par étape

- [ ] **Step 4: Commit**

```bash
git add Launcher/src/renderer/src/features/setup Launcher/src/renderer/src/App.tsx
git commit -m "Add the SaturnFN setup wizard"
```

---

### Task 18: Accueil, Compte, Paramètres

**Files:**
- Create: `Launcher/src/renderer/src/features/home/HomePage.tsx`, `features/account/AccountPage.tsx`, `features/settings/SettingsPage.tsx`
- Modify: `Launcher/src/renderer/src/App.tsx`

**Interfaces:**
- Consumes: `useLauncher`, `saturn`, composants de la tâche 15, `format.ts`, `cosmeticIconUrl`, `cosmeticLabel`.

- [ ] **Step 1: Implémenter l'Accueil**

- À gauche :
  - « Salut, <pseudo> » et le badge « Chapitre 2 · Saison 3 » ;
  - `PlayButton` selon l'état : « Jouer » ; « Démarrage… » (`busy`, `sublabel` = `game.lastLine`) ; « Fortnite est ouvert » (désactivé) quand `game.client === 'running'` ; en cas d'erreur, « Réessayer » avec l'erreur et le lien « Voir les logs » vers Paramètres.
- À droite : `CosmeticIcon` du skin équipé, 420 px, sur un halo radial violet, `ProgressiveBlur` en bas.
- Pastilles d'état :
  - « Backend actif » / « Backend arrêté » ;
  - « Build prêt » avec la fin du chemin ;
  - `Moteur ${version}`, plus le badge « Mise à jour dispo » si besoin.
- Grille de news (image, titre, texte).

- [ ] **Step 2: Implémenter le Compte**

- En-tête : avatar `CosmeticIcon` de 88 px dans un anneau en dégradé, pseudo modifiable en place (crayon → champ → Entrée ; erreurs de `setDisplayName` affichées dessous), badge `Niveau ${level}`.
- `StatTile` : Niveau, XP, V-Bucks, Parties jouées, Temps de jeu (`formatDuration`), Dernière partie (mode `Solo`/`Duo`/`Section` et `formatDate`). Une valeur `null` s'affiche `—`.
- `Sparkline` de `recentXp` si au moins 2 points, sinon `Joue quelques parties pour voir ta courbe.`
- Équipement : quatre cartes (Skin, Pioche, Planeur, Sac à dos), avec `CosmeticIcon` et `cosmeticLabel`.
- Cosmétiques : un `CosmeticRing` par type, libellés Tenues, Sacs à dos, Pioches, Planeurs, Emotes, Revêtements, Traînées, Écrans de chargement, Musiques.

- [ ] **Step 3: Implémenter les Paramètres**

Sections dans le style de `settings-panel` :
- **Build** : chemin ; « Vérifier » (résultat en ligne) ; « Changer de dossier » (sélecteur → `useBuildFolder` ; `setupStep` remis à `done` après la préparation) ; « Réparer » (`prepare`, avec progression).
- **Moteur** : version ; « Rechercher une mise à jour » (`checkEngineUpdate`) ; « Mettre à jour vers … » s'il y en a une (`updateEngine`, erreurs affichées).
- **Logs** : `LogViewer`, rafraîchi toutes les 2 s tant que la section est visible (`readLog(source, 300)`).
- **Divers** : « Ouvrir le dossier des données », « Revoir l’intro » (`updateSettings({ introSeen: false })`).

- [ ] **Step 4: Vérifier**

Run: `npm run typecheck && npx vitest run`
Expected: PASS
Run: `npm run dev:web`, ouvrir `http://localhost:5199/?mock=ready`, cliquer Jouer, changer le pseudo, parcourir les trois pages et les onglets de logs
Expected: états du bouton Jouer corrects, pseudo invalide refusé avec le message, aucune erreur dans la console, une capture par page

- [ ] **Step 5: Commit**

```bash
git add Launcher/src/renderer
git commit -m "Add the home, account and settings pages"
```

---

### Task 19: Empaquetage `.dmg` et vérification finale

**Files:**
- Create: `Launcher/electron-builder.yml`, `Launcher/scripts/make-icon.cjs`, `Launcher/build/icon.png`, `Launcher/README.md`

- [ ] **Step 1: Icône**

`scripts/make-icon.cjs`, lancé avec `npx electron scripts/make-icon.cjs` : ouvre une `BrowserWindow` hors écran de 1024 × 1024 sur le SVG de `SaturnLogo` (fond noir, coins arrondis à 22 %), enregistre `capturePage()` dans `build/icon.png`, puis quitte.

- [ ] **Step 2: `electron-builder.yml`**

- `appId: fn.saturn.launcher`, `productName: SaturnFN`, `directories.output: dist`, `files: ['out/**']`, `asar: true` ;
- `extraResources: [{ from: resources/engine.zip, to: engine.zip }]` ;
- `mac: { target: [{ target: dmg, arch: [universal] }], category: public.app-category.games, icon: build/icon.png, identity: null }` ;
- `electronFuses: { runAsNode: true }`.

- [ ] **Step 3: `README.md` du launcher (français, court)**

Contenu :
- lancer en dev (`npm run dev:repo`, `npm run dev:web`) ;
- publier un moteur (`npm run engine:pack`, héberger le zip, reporter version et sha256 dans le manifeste) ;
- format du manifeste et `saturnfn.config.json` ;
- construire le `.dmg` (`npm run dist`) ;
- première ouverture chez un ami (clic droit > Ouvrir).

- [ ] **Step 4: Construire le `.dmg`**

Run: `npm run dist`
Expected: `dist/SaturnFN-<version>-universal.dmg` créé ; `file dist/mac-universal/SaturnFN.app/Contents/MacOS/SaturnFN` indique `x86_64` et `arm64`
Run: `open dist/mac-universal/SaturnFN.app`
Expected: la fenêtre s'ouvre sur l'intro ; `~/Library/Application Support/SaturnFN/engine/engine.json` existe

- [ ] **Step 5: Vérification complète**

Run: `npx vitest run && npm run typecheck`
Expected: PASS
Run (racine du repo) : `node --test Tests/LobbyTests.js Tests/LobbyLaunchTests.js Tests/LobbyMatchTests.js Tests/LobbyMatchNetworkTests.js`
Expected: PASS
Run: `npm run dev:repo` (moteur du repo, vraies données)
Expected : la page Compte montre le vrai niveau, l'XP et l'icône du skin équipé. Jouer lance `launch.js` avec le build réglé ; ses lignes apparaissent dans les logs et le bouton passe à « Fortnite est ouvert ».

- [ ] **Step 6: Commit**

```bash
git add Launcher/electron-builder.yml Launcher/scripts/make-icon.cjs Launcher/build/icon.png Launcher/README.md
git commit -m "Package SaturnFN as a universal dmg"
```
