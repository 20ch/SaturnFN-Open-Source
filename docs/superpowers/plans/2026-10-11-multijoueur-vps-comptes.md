# Multijoueur VPS, étape 1 : plan de mise en œuvre

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Comptes multijoueur sur un VPS (inscription avec code d'invitation, connexion), réseau privé WireGuard, et fenêtre de connexion au lancement sur Mac, désactivés par défaut.

**Architecture:** Un service Node `fort-accounts` (modules intégrés) tourne sur le VPS et n'écoute que sur l'adresse WireGuard `10.20.0.1:3560`. Sur le Mac, `launch.js` demande identifiant et mot de passe quand `Saved/Lobby/multiplayer.json` est activé, puis écrit `Saved/Lobby/identity.json`. Le backend local lit cette identité à chaque nouvelle connexion du jeu, au lieu des constantes `ACCOUNT_ID` et `DISPLAY_NAME`.

**Tech Stack:** Node.js ≥ 18 (`node:http`, `node:crypto`, `node:test`, `fetch`), bash, WireGuard, ufw, systemd, osascript.

**Spec:** `docs/superpowers/specs/2026-10-11-multijoueur-vps-comptes-design.md`

## Global Constraints

- Node.js ≥ 18, modules intégrés uniquement, aucune dépendance npm.
- Désactivé par défaut : sans `Saved/Lobby/multiplayer.json`, ou avec `"enabled": false`, le comportement est strictement identique à aujourd'hui.
- Comptes propres au projet, jamais des comptes Epic.
- Sur le Mac, le mot de passe n'est jamais écrit sur le disque, ni dans les journaux, ni dans les arguments d'un processus.
- Le service n'écoute que sur une adresse privée : `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` ou `127.0.0.0/8`. Sinon il refuse de démarrer.
- Réseau : sous-réseau `10.20.0.0/24`, VPS `10.20.0.1`, service `3560/tcp`, WireGuard `51820/udp`, joueurs à partir de `10.20.0.2`.
- Identifiant : `^[A-Za-z0-9_-]{3,16}$`, unique sans tenir compte de la casse, et utilisé comme `displayName` avec la casse d'origine. Mot de passe : 8 à 128 caractères.
- scrypt : N = 16384, r = 8, p = 1, sel de 16 octets, empreinte de 64 octets, format `scrypt$16384$8$1$<sel base64>$<empreinte base64>`, vérification par `crypto.timingSafeEqual`.
- `accountId` : 32 caractères hexadécimaux minuscules aléatoires.
- Jetons : 32 octets aléatoires en hexadécimal, valables 12 h, gardés en mémoire.
- Limitation : 5 échecs en 60 s, par adresse ou par identifiant, entraînent un refus `429` pendant 60 s.
- Corps de requête limité à 16 Ko. Format d'erreur : `{ "error": "<code>", "message": "<français>" }`.
- Textes visibles en français, repris mot pour mot de la tâche concernée.
- Tests lancés avec un Node ≥ 18 : préfixer les commandes par `PATH=/opt/homebrew/bin:$PATH`, car le Node par défaut de ce shell est la v16.

## Review Focus

- **Identifiant avec espace, accent ou emoji** (« Jean Luc », « élodie », « 😀 ») : refus `400 invalid_username` avec le message prévu, sans planter ni créer de compte. Test dans la tâche 2.
- **Mot de passe contenant guillemets, antislash, accents ou emoji**, tapé dans la fenêtre macOS : il doit arriver intact au serveur. Test de `parseDialogOutput` dans la tâche 7.
- **Mauvaise URL de serveur** qui répond en HTML, en 502 ou en JSON inattendu : le client renvoie une erreur propre (« injoignable » ou message), sans exception non gérée. Test dans la tâche 6.
- **`identity.json` corrompu, ou avec un `accountId` invalide** : le backend revient à l'identité locale « player ». Test dans la tâche 5.
- **Code d'invitation créé par `fort-accounts-admin` pendant que le service tourne** : le service doit l'accepter sans redémarrer, et une inscription ne doit pas effacer une invitation créée entre-temps. Test dans la tâche 1.

---

### Task 1: Stockage des comptes (`store.js`)

**Files:**
- Create: `Server/Multiplayer/accounts/store.js`
- Test: `Tests/MultiplayerAccountsTests.js`

**Interfaces:**
- Produces:
  - `class AccountError extends Error { constructor(code: string, message: string, status: number) }`, avec les propriétés `code` et `status` ;
  - `USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,16}$/` ;
  - `hashPassword(password: string): string` et `verifyPassword(password: string, stored: string): boolean` ;
  - `class AccountStore`, avec `constructor(dataDir: string)` et les méthodes :
    - `register({ username, password, invite }): { accountId, displayName }` ;
    - `verify(username, password): { accountId, displayName } | null` ;
    - `createInvite(): string` ;
    - `list(): Array<{ username, accountId, createdAt }>` ;
    - `resetPassword(username): string`, qui renvoie un mot de passe temporaire de 12 caractères ;
    - `remove(username): boolean`.
- Le fichier de données est `<dataDir>/accounts.json`, au format de la spec §5.

- [ ] **Step 1: Écrire les tests qui échouent**

Dans `Tests/MultiplayerAccountsTests.js` (`node:test`, dossier temporaire par test) :
- `test('passwords are stored as scrypt hashes')` :
  - `hashPassword('secret123')` correspond à `/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/` et ne contient pas `secret123` ;
  - `verifyPassword('secret123', h)` vaut `true`, `verifyPassword('secret124', h)` vaut `false` ;
  - deux appels de `hashPassword` sur le même mot de passe donnent deux résultats différents.
- `test('registration consumes a single-use invite')` :
  - `createInvite()` correspond à `/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/` ;
  - `register` renvoie un `accountId` qui correspond à `/^[a-f0-9]{32}$/`, avec `displayName: 'Player'` ;
  - un second `register` avec le même code lève une `AccountError` `invalid_invite` de statut 403.
- `test('usernames are unique regardless of case')` : après `Player`, inscrire `player` lève `username_taken`, statut 409.
- `test('invalid usernames and passwords are rejected')` :
  - pour `'ab'`, `'a'.repeat(17)`, `'Jean Luc'`, `'élodie'`, `'😀😀😀'` : `invalid_username`, statut 400 ;
  - pour `'short'` et `'x'.repeat(129)` : `invalid_password`, statut 400 ;
  - aucun compte n'est créé.
- `test('verify returns the account only for the right password')` : `verify('PLAYER', 'secret123')` renvoie le compte, un mauvais mot de passe ou un identifiant inconnu renvoie `null`.
- `test('a second store instance sees invites created by another process')` :
  - `a = new AccountStore(dir)`, `b = new AccountStore(dir)` ;
  - `code = b.createInvite()`, puis `a.register({ …, invite: code })` réussit ;
  - un `c = b.createInvite()` créé après n'est pas effacé par un nouveau `a.register` : `b.list()` et le fichier contiennent encore `c`.
- `test('a corrupted data file is never overwritten')` : écrire `{oops` dans `accounts.json` ; `new AccountStore(dir).list()` lève une erreur et le fichier contient toujours `{oops`.
- `test('admin operations')` :
  - `resetPassword('Player')` renvoie 12 caractères, après quoi `verify` réussit avec ce mot de passe et échoue avec l'ancien ;
  - `remove('player')` vaut `true`, puis `verify` renvoie `null` ;
  - `remove('absent')` vaut `false`.
- `test('data file is private')` : `fs.statSync(file).mode & 0o777 === 0o600`.

- [ ] **Step 2: Lancer les tests et vérifier qu'ils échouent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerAccountsTests.js`
Expected: FAIL, `Cannot find module '../Server/Multiplayer/accounts/store'`.

- [ ] **Step 3: Implémenter `store.js`**

- Chaque méthode publique **relit le fichier** avant d'agir (lecture, modification, écriture), pour voir ce qu'un autre processus a écrit.
- Fichier absent : `{ version: 1, accounts: [], invites: [] }`. JSON invalide : erreur, sans rien écrire.
- Écriture : fichier temporaire, `fs.fsyncSync`, `fs.renameSync`, droits `0o600`.
- scrypt via `crypto.scryptSync`, avec les paramètres des contraintes globales.
- Codes d'invitation : alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, `crypto.randomInt`.
- Messages des `AccountError` :
  - `invalid_username` : « L'identifiant doit faire 3 à 16 caractères : lettres, chiffres, _ ou -. »
  - `invalid_password` : « Le mot de passe doit faire 8 à 128 caractères. »
  - `invalid_invite` : « Code d'invitation invalide ou déjà utilisé. »
  - `username_taken` : « Cet identifiant est déjà pris. »

- [ ] **Step 4: Lancer les tests et vérifier qu'ils passent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerAccountsTests.js`
Expected: PASS, tous les tests.

- [ ] **Step 5: Commit**

```bash
git add Server/Multiplayer/accounts/store.js Tests/MultiplayerAccountsTests.js
git commit -m "Add the multiplayer account store"
```

### Task 2: Service HTTP `fort-accounts`

**Files:**
- Create: `Server/Multiplayer/accounts/server.js`
- Test: `Tests/MultiplayerAccountsTests.js` (ajouts)

**Interfaces:**
- Consumes : `AccountStore`, `AccountError` (tâche 1).
- Produces :
  - `isPrivateAddress(host: string): boolean` ;
  - `loadConfig(file: string): { host, port, dataDir }`, avec les valeurs par défaut `10.20.0.1`, `3560` et `/var/lib/fort-accounts` pour les clés absentes ;
  - `createAccountServer(store: AccountStore, { now = Date.now } = {}): http.Server` ;
  - en exécution directe, le script lit `process.env.FORT_ACCOUNTS_CONFIG || '/etc/fort-accounts/config.json'`, refuse un hôte public avec le message « Adresse publique refusée : le service doit écouter sur l'adresse WireGuard. », puis écoute.

- [ ] **Step 1: Écrire les tests qui échouent**

Service démarré sur `127.0.0.1:0` avec un dossier temporaire, appels par `fetch` :
- `test('health')` : `GET /v1/health` renvoie 200 `{ service: 'fort-accounts', version: 1 }`.
- `test('register then login')` :
  - `POST /v1/register` avec un code valide renvoie 201, avec `accountId`, `displayName`, un `token` de 64 caractères hexadécimaux et un `expiresAt` au format ISO, environ 12 h plus tard (via `now` injecté) ;
  - `POST /v1/login` renvoie 200 avec le même `accountId`.
- `test('login failures are indistinguishable')` : mauvais mot de passe et identifiant inconnu renvoient tous deux 401 `{ error: 'invalid_credentials', message: 'Identifiant ou mot de passe incorrect.' }`.
- `test('five failures lock for a minute')` :
  - 5 connexions ratées, puis la 6e (même avec le bon mot de passe) renvoie 429 `{ error: 'rate_limited', message: "Trop d'essais, réessaie dans une minute." }` ;
  - en avançant `now` de 61 s, la connexion réussit.
- `test('register errors map to statuses')` :
  - `'Jean Luc'` donne 400 `invalid_username` ;
  - un code déjà utilisé donne 403 ;
  - un identifiant déjà pris donne 409.
- `test('me requires a valid token')` :
  - `GET /v1/me` avec `Bearer <token>` renvoie 200 `{ accountId, displayName }` ;
  - sans jeton, ou avec un jeton expiré (`now` + 12 h + 1 s) : 401 `{ error: 'invalid_token', message: 'Session expirée, reconnecte-toi.' }`.
- `test('bodies are limited and must be JSON')` :
  - un corps de 17 Ko donne 413 `{ error: 'too_large', message: 'Requête trop volumineuse.' }` ;
  - `not json` donne 400 `{ error: 'bad_request', message: 'Requête invalide.' }` ;
  - un chemin inconnu donne 404 `{ error: 'not_found', message: 'Introuvable.' }`.
- `test('only private addresses are allowed')` :
  - `isPrivateAddress` est vrai pour `10.20.0.1`, `172.16.0.1`, `172.31.255.1`, `192.168.1.10`, `127.0.0.1` ;
  - il est faux pour `0.0.0.0`, `8.8.8.8`, `172.32.0.1`, `::`, `'example.com'`.

- [ ] **Step 2: Lancer les tests et vérifier qu'ils échouent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerAccountsTests.js`
Expected: FAIL sur les nouveaux tests (module `server` introuvable).

- [ ] **Step 3: Implémenter `server.js`**

- Limiteur : une `Map` de clés `ip:<adresse>` et `user:<identifiant en minuscules>` vers `{ failures: number[], blockedUntil }`.
- Les jetons sont une `Map` jeton → `{ accountId, displayName, expiresAt }`.
- Ne jamais journaliser les corps de requête. Journaliser seulement : méthode, chemin, statut.

- [ ] **Step 4: Lancer les tests et vérifier qu'ils passent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerAccountsTests.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add Server/Multiplayer/accounts/server.js Tests/MultiplayerAccountsTests.js
git commit -m "Add the fort-accounts HTTP service"
```

### Task 3: Commande d'administration (`admin.js`)

**Files:**
- Create: `Server/Multiplayer/accounts/admin.js`
- Test: `Tests/MultiplayerAccountsTests.js` (ajouts)

**Interfaces:**
- Consumes : `AccountStore`, `loadConfig` (tâches 1 et 2).
- Produces : la commande `node admin.js [--data-dir DIR] <invite|list|reset-password NOM|delete NOM>`.
  - Sans `--data-dir`, le dossier vient de `loadConfig(FORT_ACCOUNTS_CONFIG ou /etc/fort-accounts/config.json)`.
  - Sorties :
    - `invite` affiche le code seul sur une ligne ;
    - `list` affiche `NOM<TAB>accountId<TAB>createdAt`, une ligne par compte, ou `Aucun compte.` ;
    - `reset-password` affiche `Nouveau mot de passe temporaire pour NOM : XXXXXXXXXXXX` ;
    - `delete` affiche `Compte NOM supprimé.`.
  - Erreurs : code de sortie 1 et message sur stderr (`Compte introuvable : NOM`, `Commande inconnue. Utilise : invite, list, reset-password NOM, delete NOM`).

- [ ] **Step 1: Écrire les tests qui échouent**

`test('admin cli manages invites and accounts')`, via `spawnSync(process.execPath, [admin, '--data-dir', dir, …])` :
- `invite` sort avec le code 0 et un code au format de la tâche 1 ;
- après une inscription faite par `AccountStore`, `list` contient `Player\t` ;
- `reset-password Player` affiche le mot de passe temporaire, qui fonctionne avec `verify` ;
- `delete Player` affiche `Compte Player supprimé.` ;
- `delete Player` une seconde fois sort avec 1, et stderr contient `Compte introuvable : Player` ;
- `foo` sort avec 1.

- [ ] **Step 2: Lancer les tests et vérifier qu'ils échouent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerAccountsTests.js`
Expected: FAIL sur le test admin.

- [ ] **Step 3: Implémenter `admin.js`**

- [ ] **Step 4: Lancer les tests et vérifier qu'ils passent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerAccountsTests.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add Server/Multiplayer/accounts/admin.js Tests/MultiplayerAccountsTests.js
git commit -m "Add the fort-accounts admin command"
```

### Task 4: Scripts de déploiement du VPS

**Files:**
- Create: `Server/Multiplayer/deploy/install-vps.sh`
- Create: `Server/Multiplayer/deploy/add-player.sh`
- Create: `Server/Multiplayer/deploy/remove-player.sh`
- Create: `Server/Multiplayer/deploy/fort-accounts.service`

**Interfaces:**
- Consumes : `Server/Multiplayer/accounts/*.js` (tâches 1 à 3), copiés dans `/opt/fort-accounts/accounts/`.
- Produces, sur le VPS :
  - `/etc/wireguard/wg0.conf` ;
  - `/etc/fort-accounts/config.json` et `/etc/fort-accounts/endpoint` (l'adresse publique) ;
  - `/etc/wireguard/players/<nom>.conf` ;
  - la commande `/usr/local/bin/fort-accounts-admin` ;
  - le service `fort-accounts`.

- [ ] **Step 1: Écrire `fort-accounts.service`**

- `User=fort-accounts`, `ExecStart=/usr/bin/node /opt/fort-accounts/accounts/server.js`, `Environment=FORT_ACCOUNTS_CONFIG=/etc/fort-accounts/config.json`.
- `After=wg-quick@wg0.service` et `Requires=wg-quick@wg0.service`.
- `Restart=on-failure`.
- Durcissement : `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `ReadWritePaths=/var/lib/fort-accounts`.

- [ ] **Step 2: Écrire `install-vps.sh [--endpoint ADRESSE]`**

- `set -euo pipefail` ; refuser si l'utilisateur n'est pas root ; idempotent (relançable sans rien casser).
- `apt-get install -y wireguard wireguard-tools ufw nodejs`. Vérifier ensuite que `node -v` donne au moins 18, sinon s'arrêter avec : « Node.js 18 ou plus est requis. Sur Ubuntu 22.04, suis la section « Node.js trop ancien » du guide. »
- Adresse publique : `--endpoint` ou `ip -4 route get 1.1.1.1` (champ `src`), écrite dans `/etc/fort-accounts/endpoint`.
- Utilisateur système `fort-accounts` (sans shell) ; `/var/lib/fort-accounts` en `0700` ; copie des fichiers `accounts/*.js` vers `/opt/fort-accounts/accounts/`.
- `config.json` créé seulement s'il est absent : `{ "host": "10.20.0.1", "port": 3560, "dataDir": "/var/lib/fort-accounts" }`.
- `wg0.conf` créé seulement s'il est absent (clé serveur générée, `Address = 10.20.0.1/24`, `ListenPort = 51820`) ; `systemctl enable --now wg-quick@wg0`.
- `/etc/sysctl.d/99-fort-wireguard.conf` avec `net.ipv4.ip_forward=1`, puis `sysctl --system`.
- ufw dans cet ordre :
  1. `allow OpenSSH` ;
  2. `allow 51820/udp` ;
  3. `route allow in on wg0 out on wg0` ;
  4. `allow in on wg0 to 10.20.0.1 port 3560 proto tcp` ;
  5. `--force enable`.
- `/usr/local/bin/fort-accounts-admin` contient : `exec sudo -u fort-accounts env FORT_ACCOUNTS_CONFIG=/etc/fort-accounts/config.json /usr/bin/node /opt/fort-accounts/accounts/admin.js "$@"`.
- Installation et `systemctl enable --now fort-accounts`.
- Pour finir, affiche les vérifications : `systemctl status fort-accounts`, `curl http://10.20.0.1:3560/v1/health`.

- [ ] **Step 3: Écrire `add-player.sh <nom>` et `remove-player.sh <nom>`**

- Le nom doit correspondre à `^[a-z0-9-]{1,32}$`, et ne doit pas déjà exister pour l'ajout.
- Adresse : la première `10.20.0.N` libre, N de 2 à 254, d'après les lignes `AllowedIPs = 10.20.0.N/32` de `wg0.conf`.
- Clés : `wg genkey`, `wg pubkey`, `wg genpsk`.
- Ajout à `wg0.conf` d'un bloc qui commence par `# player: <nom>`, puis application à chaud avec `wg set`.
- Fichier joueur `/etc/wireguard/players/<nom>.conf` en `0600` :
  - `[Interface]` : `PrivateKey`, `Address = 10.20.0.N/32` ;
  - `[Peer]` : la clé publique du serveur, `PresharedKey`, `Endpoint = <endpoint>:51820`, `AllowedIPs = 10.20.0.0/24`, `PersistentKeepalive = 25`.
- `add-player.sh` affiche le chemin du fichier et l'adresse attribuée.
- `remove-player.sh` retire le bloc du joueur de `wg0.conf` et l'enlève à chaud avec `wg set wg0 peer <clé> remove`, supprime le fichier joueur, et sort avec 1 si le joueur est inconnu.

- [ ] **Step 4: Vérifier la syntaxe**

Run: `for f in Server/Multiplayer/deploy/*.sh; do bash -n "$f" && echo "ok $f"; done; chmod +x Server/Multiplayer/deploy/*.sh`
Expected: `ok` pour les trois scripts.

- [ ] **Step 5: Commit**

```bash
git add Server/Multiplayer/deploy
git commit -m "Add VPS install and WireGuard player scripts"
```

### Task 5: Identité courante dans le backend local

**Files:**
- Create: `Tools/Lobby/identity.js`
- Modify: `Tools/Lobby/server.js` (uses of `ACCOUNT_ID` and `DISPLAY_NAME`, lines 16, 40, 43, 49, 71, 78, 111, 118, 142, 145, 147, 156)
- Modify: `Tools/Lobby/profiles.js` (`command`)
- Modify: `Tools/Lobby/xmpp.js:34`
- Modify: `Tools/Lobby/matchmaking.js:57,165`
- Test: `Tests/MultiplayerClientTests.js`

**Interfaces:**
- Produces :
  - `LOCAL_IDENTITY = { accountId: ACCOUNT_ID, displayName: DISPLAY_NAME, source: 'local' }`, figé ;
  - `readIdentity(saved): { accountId, displayName, source }`, qui revient à `LOCAL_IDENTITY` si le fichier est absent, illisible, si `accountId` ne correspond pas à `/^[a-f0-9]{32}$/`, ou si `displayName` ne correspond pas à `^[A-Za-z0-9_-]{3,16}$` ;
  - `writeIdentity(saved, identity)`, en écriture atomique ;
  - `clearIdentity(saved)` ;
  - `Profiles.command(id, command, body, accountId = ACCOUNT_ID)` fixe `profile.accountId` et `profile._id = \`${accountId}_${id}\`` avant de répondre ;
  - `new LobbyMatchmaking(saved, { …, accountId = () => ACCOUNT_ID })`.
- Côté XMPP : le JID utilise `tokens.get(token)` (le compte du jeton authentifié) au lieu de `ACCOUNT_ID`.

- [ ] **Step 1: Écrire les tests qui échouent**

Dans `Tests/MultiplayerClientTests.js` (même fixture que `Tests/LobbyTests.js` : `cosmetics.json` et `keys.json` dans un dossier temporaire) :
- `test('local identity is the default')` : sans fichier, `readIdentity(dir)` vaut `LOCAL_IDENTITY`.
- `test('invalid identity files fall back to local')` : pour `{oops`, `{"accountId":"xyz","displayName":"Player"}` et `{"accountId":"<32 hex>","displayName":"a b"}`, le résultat est `LOCAL_IDENTITY`.
- `test('backend uses the identity of each new login')`, avec `createServer(dir, { matchmaking: fake })` sur un port libre :
  - sans fichier, `POST /account/api/oauth/token` (`grant_type=password`) renvoie `account_id === ACCOUNT_ID` et `displayName === 'player'` ;
  - après `writeIdentity(dir, { accountId: 'ab'.repeat(16), displayName: 'Player', source: 'vps' })` et un nouveau `oauth/token`, `account_id` vaut `'ab'.repeat(16)` et `/account/api/public/account` renvoie `displayName` `'Player'` ;
  - `GET /fortnite/api/game/v2/profile/<abab…>/client/QueryProfile?profileId=athena` renvoie 200, et le `profile.accountId` vaut l'identité ;
  - le même appel avec `ACCOUNT_ID` renvoie 404.
- `test('xmpp binds the authenticated account')` : avec `createTcpXmpp(tokens)` et `tokens.set('t', 'ab'.repeat(16))`, le JID lié commence par `ab…ab@localhost/`.
- Les tests existants doivent rester verts (`Tests/LobbyTests.js` et `Tests/LobbyMatchNetworkTests.js`).

- [ ] **Step 2: Lancer les tests et vérifier qu'ils échouent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerClientTests.js`
Expected: FAIL, `Cannot find module '../Tools/Lobby/identity'`.

- [ ] **Step 3: Implémenter**

- Dans `createServer`, `let identity = readIdentity(saved)`, relu dans `/oauth/token` hors `client_credentials` et `refresh_token`.
- L'objet `account` est construit à partir de `identity` à chaque requête.
- La matchmaking reçoit `accountId: () => identity.accountId`, sauf si `options.matchmaking` est fourni.

- [ ] **Step 4: Lancer les tests et vérifier qu'ils passent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerClientTests.js Tests/LobbyTests.js Tests/LobbyMatchNetworkTests.js`
Expected: PASS, tous les tests.

- [ ] **Step 5: Commit**

```bash
git add Tools/Lobby/identity.js Tools/Lobby/server.js Tools/Lobby/profiles.js Tools/Lobby/xmpp.js Tools/Lobby/matchmaking.js Tests/MultiplayerClientTests.js
git commit -m "Let the local backend use the signed-in identity"
```

### Task 6: Configuration et client du service de comptes (Mac)

**Files:**
- Create: `Tools/Multiplayer/config.js`
- Create: `Tools/Multiplayer/configure.js`
- Create: `Tools/Multiplayer/client.js`
- Test: `Tests/MultiplayerClientTests.js` (ajouts)

**Interfaces:**
- Produces :
  - `DEFAULT_SERVER = 'http://10.20.0.1:3560'` ;
  - `readConfig(saved): { enabled: boolean, server: string, lastUsername: string }`, qui renvoie `{ enabled: false, server: DEFAULT_SERVER, lastUsername: '' }` si le fichier est absent ou invalide ;
  - `writeConfig(saved, config)` ;
  - `normalizeServer(url): string`, qui accepte `http:` ou `https:` avec un hôte, retire la barre finale, et lève `Error('Adresse de serveur invalide')` sinon ;
  - `createAccountClient(server, { timeoutMs = 5000, fetchImpl = fetch } = {})` → `{ register({ username, password, invite }), login({ username, password }) }`, chacun renvoyant `Promise<{ ok: true, account: { accountId, displayName } } | { ok: false, unreachable: true } | { ok: false, error, message }>` ;
  - `configure.js` : `node Tools/Multiplayer/configure.js enable [--server URL] | disable | status`. `status` affiche `Multijoueur : activé (URL)` ou `Multijoueur : désactivé`.

- [ ] **Step 1: Écrire les tests qui échouent**

- `test('multiplayer is disabled without a config file')` : `readConfig(dir).enabled === false`. Même résultat avec `{"enabled":"yes"}` et avec `{oops`.
- `test('server urls are normalized')` :
  - `normalizeServer('http://10.20.0.1:3560/')` donne `'http://10.20.0.1:3560'` ;
  - `ftp://x`, `10.20.0.1` et `''` lèvent une erreur.
- `test('configure enables and disables')`, via `spawnSync` avec `FORT_LOBBY_SAVED=<dir>` :
  - `enable` puis `status` affiche `Multijoueur : activé (http://10.20.0.1:3560)` ;
  - `disable` puis `status` affiche `Multijoueur : désactivé` ;
  - `lastUsername` est conservé.
- `test('client maps server answers')`, avec un `fetchImpl` simulé :
  - 200 JSON renvoie `{ ok: true, account }` ;
  - 401 JSON `{ error, message }` renvoie `{ ok: false, error: 'invalid_credentials', message }` ;
  - un rejet réseau ou un dépassement du délai renvoie `{ ok: false, unreachable: true }` ;
  - un 502 HTML, ou un 200 dont le JSON n'a pas d'`accountId`, renvoie `{ ok: false, error: 'bad_response', message: 'Réponse inattendue du serveur multijoueur.' }`.

- [ ] **Step 2: Lancer les tests et vérifier qu'ils échouent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerClientTests.js`
Expected: FAIL (modules introuvables).

- [ ] **Step 3: Implémenter**

- `configure.js` prend le dossier `saved` de `process.env.FORT_LOBBY_SAVED`, sinon de `require('../Lobby/prepare').saved`.
- Le délai d'attente passe par `AbortSignal.timeout(timeoutMs)`.

- [ ] **Step 4: Lancer les tests et vérifier qu'ils passent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerClientTests.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add Tools/Multiplayer/config.js Tools/Multiplayer/configure.js Tools/Multiplayer/client.js Tests/MultiplayerClientTests.js
git commit -m "Add the Mac multiplayer config and account client"
```

### Task 7: Fenêtres de connexion (`prompt.js`, `login.js`)

**Files:**
- Create: `Tools/Multiplayer/prompt.js`
- Create: `Tools/Multiplayer/login.js`
- Test: `Tests/MultiplayerClientTests.js` (ajouts)

**Interfaces:**
- Consumes : `readConfig`, `writeConfig`, `createAccountClient` (tâche 6) ; `writeIdentity`, `LOCAL_IDENTITY` (tâche 5).
- Produces :
  - `parseDialogOutput(stdout: string): { button: string, text: string }` (première ligne = bouton, le reste = texte) ;
  - `createPrompt({ run = spawnSync })` → `{ ask({ message, defaultAnswer = '', hidden = false, buttons, defaultButton }): { button, text } | null, choose({ message, buttons, defaultButton }): string | null, alert(message): void }`. `null` correspond à « Annuler » : `osascript` sort en code 1 avec l'erreur -128 ;
  - `loginToMultiplayer({ saved, config, prompt, client }): Promise<{ accountId, displayName, source } | null>`.
- Textes exacts : titre « Fortnite multijoueur ».

| Fenêtre | Message | Boutons |
|---|---|---|
| Identifiant | « Identifiant : » | Annuler, Créer un compte, Continuer |
| Mot de passe (masqué) | « Mot de passe pour NOM : » | Annuler, Se connecter |
| Inscription, identifiant | « Choisis un identifiant (3 à 16 caractères : lettres, chiffres, _ ou -) : » | Annuler, Continuer |
| Inscription, mot de passe (masqué) | « Choisis un mot de passe (8 caractères minimum) : » | Annuler, Continuer |
| Confirmation (masquée) | « Confirme le mot de passe : » | Annuler, Continuer |
| Code d'invitation | « Code d'invitation (donné par l'administrateur) : » | Annuler, Créer le compte |
| Serveur injoignable | « Le serveur multijoueur ne répond pas. WireGuard est-il activé ? » | Annuler, Jouer hors ligne, Réessayer |

Si les deux mots de passe diffèrent : alerte « Les deux mots de passe ne correspondent pas. ». Les autres erreurs affichent le `message` du serveur dans une alerte, puis la fenêtre concernée revient.

- [ ] **Step 1: Écrire les tests qui échouent**

- `test('dialog output keeps passwords intact')` : `parseDialogOutput('Se connecter\npa"ss\\wörd 😀\n')` renvoie `{ button: 'Se connecter', text: 'pa"ss\\wörd 😀' }`. Seul le saut de ligne final ajouté par `osascript` est retiré.
- `test('prompt never puts the answer in process arguments')` : avec un `run` simulé, après un `ask({ hidden: true, … })`, aucun argument passé à `run` ne contient le texte de la réponse, et le script contient `with hidden answer`.
- Tests de `loginToMultiplayer` avec de fausses fenêtres (une file de réponses) et un faux client :
  - `test('successful login writes the vps identity')` : `identity.json` contient `source: 'vps'`, et `multiplayer.json` contient `lastUsername: 'Player'` ;
  - `test('register flow sends the invite')` : le faux client reçoit `{ username, password, invite: 'K7QM-2XRP-9DTA-H4WC' }` ;
  - `test('mismatched passwords ask again')` : une alerte avec le message exact, et aucun appel `register` avant une confirmation identique ;
  - `test('server errors are shown and retried')` : `invalid_credentials`, puis succès ; une alerte avec le message du serveur ;
  - `test('unreachable server offers offline play')` : `unreachable`, puis « Jouer hors ligne » renvoie `LOCAL_IDENTITY`, et `identity.json` contient `source: 'local'` ;
  - `test('cancel stops the login')` : « Annuler » sur la première fenêtre renvoie `null`, et aucun fichier d'identité n'est écrit.

- [ ] **Step 2: Lancer les tests et vérifier qu'ils échouent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerClientTests.js`
Expected: FAIL (modules introuvables).

- [ ] **Step 3: Implémenter**

- `prompt.js` exécute `/usr/bin/osascript -` avec le script AppleScript sur l'entrée standard. Le message et la valeur par défaut passent en `argv`, via `on run argv` ; la réponse sort sur la sortie standard.
- Le script renvoie `button returned of r & linefeed & text returned of r`.

- [ ] **Step 4: Lancer les tests et vérifier qu'ils passent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerClientTests.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add Tools/Multiplayer/prompt.js Tools/Multiplayer/login.js Tests/MultiplayerClientTests.js
git commit -m "Add the multiplayer sign-in dialogs"
```

### Task 8: Intégration dans `launch.js`

**Files:**
- Modify: `Tools/Lobby/launch.js:39-95`
- Test: `Tests/MultiplayerClientTests.js` (ajouts)

**Interfaces:**
- Consumes : `readConfig` (tâche 6), `loginToMultiplayer` et `createPrompt` (tâche 7), `createAccountClient` (tâche 6), `clearIdentity` (tâche 5).
- Produces : `resolveLaunchIdentity({ saved, login = loginToMultiplayer }): Promise<void>`, exporté par `launch.js`.
  - Désactivé : `clearIdentity(saved)`, sans fenêtre.
  - Activé : `login(…)` ; s'il renvoie `null`, lever `Error('Connexion annulée')`.
  - `launch()` l'appelle juste avant de démarrer un **nouveau** client, après le contrôle « client déjà ouvert », et jamais en `--backend-only`.

- [ ] **Step 1: Écrire les tests qui échouent**

- `test('disabled multiplayer never prompts and clears old identities')` : avec un `identity.json` existant et sans `multiplayer.json`, `resolveLaunchIdentity({ saved, login: () => assert.fail() })` réussit, et le fichier d'identité a disparu.
- `test('enabled multiplayer signs in before launching')` : avec `multiplayer.json` à `enabled: true` et un `login` simulé qui renvoie une identité, le `login` est appelé une fois.
- `test('cancelled sign-in aborts the launch')` : un `login` qui renvoie `null` fait rejeter la promesse avec `Connexion annulée`.

- [ ] **Step 2: Lancer les tests et vérifier qu'ils échouent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerClientTests.js`
Expected: FAIL, `resolveLaunchIdentity is not a function`.

- [ ] **Step 3: Implémenter et brancher dans `launch()`**

- [ ] **Step 4: Lancer tous les tests du lobby et vérifier qu'ils passent**

Run: `PATH=/opt/homebrew/bin:$PATH node --test Tests/MultiplayerClientTests.js Tests/LobbyTests.js Tests/LobbyMatchNetworkTests.js Tests/MatchTests.js Tests/LobbyMatchTests.js`
Expected: PASS.

- [ ] **Step 5: Vérifier que rien ne change hors multijoueur**

Run: `PATH=/opt/homebrew/bin:$PATH "./Lancer Fortnite.app/Contents/MacOS/launch" --backend-only; tail -n 1 Saved/Lobby/launcher-output.log`
Expected: code de sortie 0, et la dernière ligne commence par `Service de lobby actif`. Aucune fenêtre n'apparaît, puisque `multiplayer.json` est absent.

- [ ] **Step 6: Commit**

```bash
git add Tools/Lobby/launch.js Tests/MultiplayerClientTests.js
git commit -m "Ask for multiplayer sign-in at launch when enabled"
```

### Task 9: Guide utilisateur, README et cible de test

**Files:**
- Create: `docs/multijoueur-vps.md`
- Modify: `README.md` (section « Local lobby on macOS » : une phrase et un lien)
- Modify: `Makefile.mac` (`test-lobby` : ajouter `node --test Tests/MultiplayerAccountsTests.js` et `node --test Tests/MultiplayerClientTests.js`)

**Interfaces:**
- Consumes : les commandes et chemins exacts des tâches 1 à 8.

- [ ] **Step 1: Écrire `docs/multijoueur-vps.md`**

Le plan du guide est fixé par la spec §11. Pour chaque étape : les commandes à copier-coller, le résultat attendu, et un encadré « Si ça ne marche pas ». Contenus obligatoires :
- **§1 Comprendre** : reprendre le schéma et le glossaire de la spec §0, avec la phrase sur l'hébergement par un joueur.
- **§2 Ce qu'il faut** : Ubuntu 24.04 recommandé ; pour 22.04, sous-titre « Node.js trop ancien » avec l'installation de Node 20 par NodeSource (`curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -` puis `sudo apt-get install -y nodejs`).
- **§3 Installer le VPS** :
  - `ssh root@ADRESSE` ;
  - `git clone https://example.invalid/SaturnFN-Open-Source.git` ;
  - `sudo bash SaturnFN-Open-Source/Server/Multiplayer/deploy/install-vps.sh` ;
  - les vérifications `systemctl status fort-accounts --no-pager` et `curl http://10.20.0.1:3560/v1/health`, avec la réponse attendue `{"service":"fort-accounts","version":1}`.
- **§4 Ajouter un pote** :
  - `sudo bash …/add-player.sh tom` ;
  - récupérer le fichier : `scp root@ADRESSE:/etc/wireguard/players/tom.conf .` ;
  - créer le code : `sudo fort-accounts-admin invite` ;
  - les règles de transmission privée.
- **§5 Sur chaque Mac** :
  - installer WireGuard (Mac App Store), « Importer le tunnel depuis un fichier », « Activer » ;
  - tester avec `ping -c 3 10.20.0.1` et `curl http://10.20.0.1:3560/v1/health` ;
  - activer avec `node Tools/Multiplayer/configure.js enable`.
- **§6 Premier lancement** : les fenêtres exactes de la tâche 7, dans l'ordre.
- **§7 Revenir au solo** : `node Tools/Multiplayer/configure.js disable`.
- **§8 Administrer** :
  - `sudo fort-accounts-admin list`, `reset-password NOM`, `delete NOM` ;
  - `sudo bash …/remove-player.sh tom` ;
  - sauvegarde : `sudo cp /var/lib/fort-accounts/accounts.json ~/accounts-$(date +%F).json`.
- **§9 Dépannage**, en tableau : ping impossible, port 51820 bloqué par l'hébergeur, service arrêté (`journalctl -u fort-accounts -n 50`), « Trop d'essais », code déjà utilisé, Node trop ancien, pare-feu macOS qui demande d'autoriser Fortnite.
- **§10 Sécurité** : clé SSH ; ne jamais réutiliser un mot de passe Epic ; fichiers `.conf` secrets ; ne jamais exposer le port 3560.
- **§11 Ce qui manque encore** : l'étape 2 (spec §12), en langage simple.

- [ ] **Step 2: README et Makefile**

- [ ] **Step 3: Vérifier**

Run: `PATH=/opt/homebrew/bin:$PATH make -f Makefile.mac test-lobby && grep -c "Si ça ne marche pas" docs/multijoueur-vps.md`
Expected: tous les tests passent, et le compte vaut au moins 5.

- [ ] **Step 4: Commit**

```bash
git add docs/multijoueur-vps.md README.md Makefile.mac
git commit -m "Document the VPS multiplayer setup step by step"
```
