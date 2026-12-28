# Multijoueur via VPS : étape 1 (comptes, réseau privé, connexion)

- **Date** : 2026-10-11
- **Statut** : conception validée en discussion, en attente de relecture
- **Activation** : désactivé par défaut ; rien ne change tant que le joueur ne l'active pas

---

## 0. Comprendre en 5 minutes

### Comment le jeu marche aujourd'hui

Sur ton Mac tournent trois choses :

1. **Le jeu Fortnite 13.40** (le vrai client Mac).
2. **Le backend local** (`Tools/Lobby/server.js`) : un faux « serveur Epic » qui tourne sur ton propre Mac
   (adresse `127.0.0.1`, c'est-à-dire « moi-même »). Il répond au jeu pour la connexion, le casier, le lobby.
   Aujourd'hui il connaît un seul compte, toujours le même : « player ».
3. **Le host** (`FortExternalServer`) : quand tu cliques sur **Jouer**, ce programme prend le contrôle de
   ton propre jeu et le transforme en serveur de partie. **C'est ton Mac qui est le serveur** de la partie
   (on appelle ça un « listen server »). Il écoute sur le port UDP 7777.

### Pourquoi le VPS ne peut pas faire tourner la partie

Le « serveur de partie » n'est pas un programme séparé : c'est le client Fortnite Mac lui-même, piloté par
le host. Un VPS est un ordinateur Linux sans écran, sans carte graphique, qui ne peut pas exécuter le jeu Mac.
Donc **la partie sera toujours hébergée par le Mac d'un des joueurs**.

### Alors, à quoi sert le VPS ?

À deux choses :

1. **Un réseau privé (WireGuard)** : c'est comme un câble réseau virtuel qui relie tous vos Macs, même s'ils
   sont chez des gens différents, derrière des box différentes. Chaque Mac reçoit une adresse privée
   (`10.20.0.2`, `10.20.0.3`, …). Le VPS est le point central (`10.20.0.1`) : tout le trafic entre vous passe
   par lui, chiffré. Résultat : ton pote peut joindre ton Mac sans que tu ouvres quoi que ce soit sur ta box.
2. **Un annuaire des comptes** (`fort-accounts`) : la liste des joueurs avec leur identifiant et une empreinte
   de leur mot de passe. Il n'est joignable que **depuis l'intérieur** du réseau privé, donc invisible depuis
   Internet.

```
                      VPS Ubuntu (adresse publique, ex. 203.0.113.10)
             ┌─────────────────────────────────────────────────────┐
             │  WireGuard  wg0 = 10.20.0.1      port UDP 51820      │  ← seul port ouvert (+ SSH)
             │  fort-accounts  écoute sur 10.20.0.1:3560 seulement │
             └─────────────────────────────────────────────────────┘
                  ▲  tunnel chiffré                ▲  tunnel chiffré
                  │                                │
   Mac de toi : 10.20.0.2                Mac d'un pote : 10.20.0.3
   ├─ Lancer Fortnite.app → fenêtre de connexion (identifiant + mot de passe)
   ├─ backend local (127.0.0.1, inchangé) qui utilise ton identifiant comme pseudo
   └─ jeu Fortnite
```

### Ce que cette étape apporte, et ce qu'elle n'apporte pas

- **Apporte** : le réseau privé, la création de compte avec code d'invitation, la fenêtre de connexion au
  lancement, ton identifiant utilisé comme pseudo en jeu. Le tout désactivé par défaut.
- **N'apporte pas encore** : rejoindre la partie d'un pote. Faire entrer un deuxième Mac dans la partie
  hébergée par un autre Mac n'a jamais été testé dans ce projet. Ce sera l'**étape 2**, avec sa propre
  conception, testée à deux Macs (voir §12).

### Petit glossaire

| Mot | Signification |
|---|---|
| VPS | Un petit ordinateur Linux loué chez un hébergeur, allumé en permanence, avec une adresse publique. |
| SSH | La façon de « se connecter » au VPS depuis ton Mac pour y taper des commandes. |
| WireGuard | Le logiciel de réseau privé (VPN). Une app gratuite existe sur le Mac App Store. |
| Pair (peer) | Un membre du réseau WireGuard : chaque Mac est un pair, avec sa propre clé. |
| Adresse privée | Une adresse `10.20.0.x` qui n'existe qu'à l'intérieur du réseau privé. |
| Port | Une « porte » numérotée sur une machine. Le jeu utilise UDP 7777, WireGuard UDP 51820. |
| systemd | Le gestionnaire de services d'Ubuntu : il démarre `fort-accounts` au boot et le relance s'il plante. |
| scrypt | Une méthode pour transformer un mot de passe en empreinte impossible à inverser. |
| Code d'invitation | Un code à usage unique que l'administrateur crée ; sans lui, impossible de s'inscrire. |

---

## 1. Objectif et périmètre

**Objectif** : permettre à un groupe d'amis, tous sur Mac, d'avoir chacun un compte (identifiant + mot de
passe) sur un VPS commun, et d'être reliés par un réseau privé, en préparation du jeu à plusieurs.

**Dans le périmètre**
- Service de comptes `fort-accounts` sur le VPS (inscription, connexion, administration).
- Scripts d'installation du VPS et d'ajout/retrait de joueurs WireGuard.
- Côté Mac : configuration on/off, fenêtre de connexion au lancement, transmission de l'identité au backend local.
- Guide utilisateur détaillé `docs/multijoueur-vps.md`.
- Tests automatiques.

**Hors périmètre (étape 2)**
- Annoncer et rejoindre une partie, faire entrer plusieurs clients dans la partie d'un hôte.
- Groupes, amis, chat dans le lobby.
- Partage des casiers entre Macs (ils restent sur chaque Mac).

## 2. Décisions prises

| Sujet | Décision |
|---|---|
| Joueurs | Tous sur Mac, chacun avec **sa propre copie** du build 13.40 Mac (CL-14190742). Le VPS ne distribue jamais les fichiers du jeu. |
| VPS | Ubuntu ou Debian, avec systemd, apt et ufw. |
| Hébergement | Un joueur héberge depuis son Mac et joue en même temps (listen server). Le VPS Linux ne peut pas héberger : il n'existe aucun serveur de partie séparé pour ce build. Un Mac dédié (dans le cloud ou chez soi) est possible mais demande un mode serveur dédié ; écarté pour l'instant. |
| Liaison | Réseau privé WireGuard (approche A). |
| Comptes | Comptes propres au projet, **jamais des comptes Epic**. |
| Inscription | Uniquement avec un code d'invitation à usage unique. |
| Mot de passe | Demandé à chaque lancement, jamais enregistré sur le Mac. L'identifiant est mémorisé pour préremplir. |
| Activation | Désactivé par défaut, activé par Mac via `Saved/Lobby/multiplayer.json`. |
| Dépendances | Node.js ≥ 18, modules intégrés uniquement (comme le backend actuel). |

## 3. Architecture et fichiers

### Côté VPS : `Server/Multiplayer/`

| Fichier | Rôle |
|---|---|
| `accounts/server.js` | Service HTTP `fort-accounts`. Lit `/etc/fort-accounts/config.json`, écoute sur l'adresse privée. |
| `accounts/store.js` | Stockage des comptes et invitations dans un fichier JSON ; hachage scrypt ; écriture atomique. |
| `accounts/admin.js` | Commandes d'administration : `invite`, `list`, `reset-password <identifiant>`, `delete <identifiant>`. |
| `deploy/install-vps.sh` | Installe WireGuard, Node.js et ufw, active le routage, crée l'utilisateur système et le service. Idempotent. |
| `deploy/add-player.sh <nom>` | Crée les clés d'un joueur, lui attribue la prochaine adresse et écrit son fichier `<nom>.conf`. |
| `deploy/remove-player.sh <nom>` | Retire un joueur du réseau. |
| `deploy/fort-accounts.service` | Unité systemd, durcie. |

### Côté Mac : `Tools/Multiplayer/` et modifications du lobby

| Fichier | Rôle |
|---|---|
| `Tools/Multiplayer/config.js` | Lit `Saved/Lobby/multiplayer.json`. Absent ou `enabled: false` → désactivé. |
| `Tools/Multiplayer/configure.js` | Commande `enable [--server URL]`, `disable` et `status`. |
| `Tools/Multiplayer/client.js` | Appels HTTP au service de comptes, avec délai d'attente (5 s). |
| `Tools/Multiplayer/prompt.js` | Fenêtres macOS via `osascript` (identifiant, mot de passe masqué, choix). |
| `Tools/Multiplayer/login.js` | Enchaîne fenêtres → inscription/connexion → fichier d'identité, avec repli hors ligne. |
| `Tools/Lobby/identity.js` | Lit `Saved/Lobby/identity.json`, sinon l'identité locale actuelle (« player »). |
| `Tools/Lobby/launch.js` | Si activé, lance la connexion avant de démarrer un nouveau client. |
| `Tools/Lobby/server.js`, `xmpp.js`, `matchmaking.js`, `profiles.js` | Utilisent l'identité courante au lieu des constantes `ACCOUNT_ID` et `DISPLAY_NAME`. |

## 4. API du service de comptes

Tout est en JSON. Corps limité à 16 Ko. Erreur : `{ "error": "<code>", "message": "<texte en français>" }`.

| Requête | Corps | Réponse OK | Erreurs |
|---|---|---|---|
| `GET /v1/health` | | `200 { "service": "fort-accounts", "version": 1 }` | |
| `POST /v1/register` | `{ username, password, invite }` | `201 { accountId, displayName, token, expiresAt }` | `400 invalid_username`, `400 invalid_password`, `403 invalid_invite`, `409 username_taken`, `413`, `429 rate_limited` |
| `POST /v1/login` | `{ username, password }` | `200 { accountId, displayName, token, expiresAt }` | `401 invalid_credentials` (même message si l'identifiant n'existe pas), `429 rate_limited` |
| `GET /v1/me` | en-tête `Authorization: Bearer <token>` | `200 { accountId, displayName }` | `401 invalid_token` |

**Règles**
- Identifiant : `^[A-Za-z0-9_-]{3,16}$`, unique sans tenir compte des majuscules. Il sert aussi de pseudo en jeu (`displayName`), avec la casse choisie à l'inscription.
- Mot de passe : 8 à 128 caractères.
- `accountId` : 32 caractères hexadécimaux aléatoires, le même format que les identifiants Epic attendus par le jeu.
- Jeton : 32 octets aléatoires, gardés en mémoire 12 h. Ils sont perdus au redémarrage du service, ce qui ne gêne pas : l'étape 1 ne s'en sert qu'à la connexion, l'étape 2 s'en servira.
- Limitation : 5 échecs (inscription ou connexion) en 60 s pour une même adresse, ou pour un même identifiant à la connexion, entraînent un refus `429` pendant 60 s.

## 5. Stockage

**Configuration** : `/etc/fort-accounts/config.json`
```json
{ "host": "10.20.0.1", "port": 3560, "dataDir": "/var/lib/fort-accounts" }
```
Le service **refuse de démarrer** si `host` n'est pas une adresse privée (`10.0.0.0/8`, `172.16.0.0/12`,
`192.168.0.0/16`, `127.0.0.0/8`), pour qu'il ne soit jamais exposé sur Internet par erreur.

**Données** : `/var/lib/fort-accounts/accounts.json` (droits `0600`, propriétaire `fort-accounts`)
```json
{
  "version": 1,
  "accounts": [
    { "accountId": "3f9c…(32 hex)", "username": "Player", "usernameKey": "player",
      "passwordHash": "scrypt$16384$8$1$<sel base64>$<empreinte base64>", "createdAt": "2026-10-11T12:00:00.000Z" }
  ],
  "invites": [
    { "code": "K7QM-2XRP-9DTA-H4WC", "createdAt": "2026-10-11T12:00:00.000Z", "usedBy": null, "usedAt": null }
  ]
}
```
- scrypt : N = 16384, r = 8, p = 1, sel aléatoire de 16 octets, empreinte de 64 octets. La vérification utilise `timingSafeEqual`.
- Code d'invitation : 16 caractères en 4 groupes, tirés d'un alphabet sans caractères ambigus (pas de `0/O/1/I`). Il est marqué utilisé dès l'inscription.
- Écriture atomique : fichier temporaire, `fsync`, puis `rename`. Un seul processus, écritures synchrones : pas de conflit.
- Si le fichier est illisible ou corrompu, le service s'arrête avec un message clair et **n'écrase rien**.

## 6. Réseau WireGuard

- Sous-réseau `10.20.0.0/24`. VPS = `10.20.0.1`. Joueurs à partir de `10.20.0.2`. Port `51820/udp`.
- Le fichier de chaque joueur contient `AllowedIPs = 10.20.0.0/24` : **seul le trafic vers les autres joueurs et le VPS passe par le tunnel**. Le reste d'Internet (YouTube, etc.) n'est pas touché.
- Il contient aussi `PersistentKeepalive = 25` : le Mac garde le tunnel ouvert, ce qui permet aux autres de le joindre même derrière une box.
- Sur le VPS :
  - `net.ipv4.ip_forward=1`, pour que le VPS fasse passer le trafic d'un joueur à l'autre ;
  - ufw refuse tout en entrée par défaut, puis autorise : SSH, `51820/udp`, le trafic `wg0 → wg0` entre joueurs, et `wg0 → 10.20.0.1:3560/tcp` pour le service de comptes.
- Les clés d'un joueur sont générées sur le VPS par `add-player.sh`. Le fichier `.conf` contient sa clé privée : **c'est un secret**, à transmettre en privé.
- `remove-player.sh` retire le pair du fichier `wg0.conf` et de l'interface en cours d'exécution.

## 7. Intégration sur le Mac

**Configuration** : `Saved/Lobby/multiplayer.json` (jamais commité, `Saved/` est ignoré par git)
```json
{ "enabled": true, "server": "http://10.20.0.1:3560", "lastUsername": "Player" }
```

**Déroulé dans `launch.js`**, seulement quand un nouveau client va être démarré :
1. `config.enabled` est faux → comportement actuel, aucune fenêtre.
2. Sinon, une fenêtre « Connexion » s'ouvre avec l'identifiant prérempli. Boutons **Annuler**, **Créer un compte**, **Continuer**. Puis le mot de passe, masqué : **Annuler**, **Se connecter**.
3. « Créer un compte » demande l'identifiant, le mot de passe deux fois et le code d'invitation.
4. En cas d'erreur (mauvais mot de passe, code déjà utilisé…), le message s'affiche et la fenêtre revient.
5. Serveur injoignable : « Le serveur multijoueur ne répond pas. WireGuard est-il activé ? » Boutons **Annuler**, **Jouer hors ligne**, **Réessayer**.
6. Une fois connecté, `Saved/Lobby/identity.json` est écrit `{ accountId, displayName, source: "vps" }` et `lastUsername` est mis à jour. En hors ligne, l'identité locale actuelle est écrite avec `source: "local"`.
7. Annuler arrête le lancement avec le message « Connexion annulée ».

**Backend local** : il lit l'identité à chaque nouvelle connexion du jeu (`/oauth/token`, hors
`client_credentials` et `refresh_token`). Un backend déjà démarré prend donc la nouvelle identité sans
redémarrer. Elle remplace « player » dans le compte, les jetons, les routes de profil, l'identifiant XMPP et
le contrôle du matchmaking. Les casiers restent dans `profiles.json` sur chaque Mac ; les réponses de profil
portent l'`accountId` courant.

**Mot de passe** : tapé dans la fenêtre macOS, relu par Node sur la sortie d'`osascript` (jamais dans les
arguments d'une commande), envoyé dans le tunnel chiffré, jamais écrit sur le disque ni dans les journaux.

## 8. Erreurs et cas limites

| Situation | Comportement |
|---|---|
| WireGuard désactivé, VPS éteint | Fenêtre « ne répond pas », avec **Jouer hors ligne**. |
| Mauvais mot de passe | « Identifiant ou mot de passe incorrect », sans dire lequel. |
| Trop d'essais | « Trop d'essais, réessaie dans une minute. » |
| Identifiant pris, code invalide ou utilisé | Message précis, retour à la fenêtre d'inscription. |
| Client Fortnite déjà ouvert | Pas de fenêtre : l'identité ne change pas tant que le client tourne. |
| Service redémarré | Les jetons sont perdus, sans effet sur l'étape 1. |
| `accounts.json` corrompu | Le service refuse de démarrer et n'écrase rien. |
| Multijoueur désactivé | Comportement strictement identique à aujourd'hui (couvert par un test). |

## 9. Sécurité

- **Exposé sur Internet** : uniquement WireGuard (`51820/udp`) et SSH. Le service de comptes refuse les adresses publiques.
- Empreintes scrypt, comparaison en temps constant, message d'erreur générique, limitation des essais, corps limité à 16 Ko, aucun mot de passe dans les journaux.
- systemd : utilisateur dédié `fort-accounts`, `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `ReadWritePaths=/var/lib/fort-accounts`.
- Le guide recommande l'authentification SSH par clé et la désactivation des mots de passe SSH.
- Le guide rappelle de **ne jamais réutiliser un mot de passe Epic** et que les fichiers `.conf` WireGuard sont des secrets.

## 10. Tests

**`Tests/MultiplayerAccountsTests.js`** (`node:test`, service lancé sur `127.0.0.1` avec un dossier temporaire) :
- inscription avec un code valide → 201, et le code devient utilisé ; le même code une seconde fois → 403 ;
- identifiant déjà pris, même avec une autre casse → 409 ;
- connexion correcte → 200 ; mauvais mot de passe et identifiant inconnu → même 401 et même message ;
- 5 échecs → 429 ;
- l'empreinte stockée n'est pas le mot de passe et suit le format `scrypt$…` ;
- corps trop gros → 413 ;
- adresse publique refusée au démarrage ;
- `/v1/me` avec et sans jeton ;
- `admin.js` : `invite`, `reset-password` et `delete`.

**`Tests/MultiplayerClientTests.js`** :
- configuration absente ou `enabled: false` → désactivé, aucune fenêtre ;
- identité par défaut = identité locale actuelle quand `identity.json` est absent ;
- le backend renvoie l'identité courante dans `/oauth/token` et `/account/api/public/account` ;
- connexion simulée (fausses fenêtres, faux serveur) : succès → `identity.json` écrit ; serveur injoignable puis « Jouer hors ligne » → identité locale ; Annuler → lancement interrompu.

**Scripts du VPS** : `bash -n` sur chaque script.

**Intégration** : `make -f Makefile.mac test-lobby` lance aussi ces deux fichiers. Les tests existants doivent rester verts.

**Non couvert automatiquement** : l'installation réelle sur un VPS et la liaison WireGuard entre deux Macs.
Le guide fournit des vérifications manuelles (`ping 10.20.0.1`, `curl http://10.20.0.1:3560/v1/health`).

## 11. Guide utilisateur : `docs/multijoueur-vps.md`

En français, pas à pas, avec des commandes à copier-coller, des résultats attendus, et pour chaque étape un
encadré « si ça ne marche pas » :

1. **Comprendre** : reprise simplifiée du §0.
2. **Ce qu'il faut** : un VPS Ubuntu 22.04 ou 24.04 (le plus petit suffit, de préférence proche de vous pour le ping) ; pour chaque joueur, un Mac, le build 13.40 Mac, ce projet et l'app WireGuard.
3. **Installer le VPS** : connexion SSH, récupération du projet, `sudo bash Server/Multiplayer/deploy/install-vps.sh`, vérifications.
4. **Ajouter un pote** : `add-player.sh`, transmission du fichier `.conf`, création d'un code d'invitation.
5. **Sur chaque Mac** : installer et activer WireGuard, tester avec `ping`, puis `node Tools/Multiplayer/configure.js enable`.
6. **Premier lancement** : créer son compte, puis se connecter les fois suivantes.
7. **Revenir au solo** : `configure.js disable`, ou « Jouer hors ligne ».
8. **Administrer** : lister les comptes, réinitialiser un mot de passe, retirer un pote, sauvegarder `accounts.json`.
9. **Dépannage** : tableau symptôme → cause → solution.
10. **Sécurité** : les bons réflexes.
11. **Ce qui manque encore** : l'étape 2.

## 12. Aperçu de l'étape 2 (hors périmètre, pour situer)

- Celui qui héberge annonce sa partie au VPS (mode, adresse `10.20.0.x`). Le lobby des autres la propose.
- Le client de celui qui rejoint se connecte directement à `10.20.0.x:7777`, sans lancer de host chez lui. Il faut donc adapter la conversion d'URL (`MacLobbyURL.h`) et le matchmaking local.
- Le host accepte plusieurs connexions : le suivi `ScanForNewConnections` existe, mais n'a jamais été validé avec un vrai second client.
- Ce sera conçu et testé à deux Macs, avec sa propre spec.
