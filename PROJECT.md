# SaturnFN

SaturnFN fait revivre **Fortnite Chapitre 2 Saison 3** sur Mac, avec le build `13.40-CL-14190742-Mac`
(Unreal Engine 4.26). Ce n'est plus un serveur privé local : c'est une infrastructure complète.

- un **launcher macOS** qui connecte le joueur à son compte, installe le moteur et lance le jeu ;
- un **service central sur un VPS** (`https://saturnfn.invalid`) qui tient les comptes, tout le lobby du jeu,
  la boutique, les amis, le matchmaking et l'anti-triche ;
- des **parties hébergées par le Mac d'un des joueurs**, élu par le VPS, que les autres rejoignent par un relais.

Le dépôt garde son nom d'origine, `FortExternalServer` : c'est aussi le nom du programme hôte natif qui pilote
une partie dans le Fortnite du Mac hôte.

**Version publiée :** launcher **1.3.0-arena.23** avec le moteur `2026.11.08.230046-e58523c` (9 novembre 2026).
Les amis du launcher apparaissent avec le skin équipé dans leur jeu.
Le nouveau logo est livré dans le launcher, le site et le pak de la Série SaturnFN. Le lobby affiche uniquement
Solo, Duo, Squads et Arène Solo. Historique et téléchargements : [Launcher/README.md](Launcher/README.md#publier).

## Architecture

```mermaid
flowchart TB
  subgraph VPS["VPS · saturnfn.invalid"]
    Caddy["Caddy · HTTPS<br/>site public, /releases"]
    Service["Service SaturnFN<br/>Server/Multiplayer · Node 24 · SQLite"]
    Caddy --> Service
  end
  subgraph HostMac["Mac du joueur hôte"]
    L1["Launcher SaturnFN"]
    G1["Fortnite 13.40 Mac<br/>+ LocalServiceRedirect.dylib"]
    H1["host.js → FortExternalServer<br/>listen server, UDP 7777"]
    L1 -- "lance le jeu" --> G1
    L1 -- "match.start" --> H1
    H1 -- "s'attache et pilote la partie" --> G1
  end
  subgraph GuestMac["Mac d'un invité"]
    L2["Launcher SaturnFN"]
    G2["Fortnite 13.40 Mac<br/>+ LocalServiceRedirect.dylib"]
    L2 -- "lance le jeu" --> G2
  end
  L1 & L2 -- "compte, boutique, amis, flux d'événements" --> Caddy
  G1 & G2 -- "lobby Epic, XMPP 5222, QoS 3552, matchmaking" --> Service
  L2 -. "paquets UDP de l'invité (WebSocket)" .-> Service
  Service -. "relais vers l'hôte" .-> L1
```

### Parcours d'une partie

1. **Connexion.** Le joueur se connecte dans le launcher (compte créé avec un code d'invitation). La session est
   chiffrée par le trousseau macOS ; le mot de passe n'est jamais enregistré.
2. **Lancement du jeu.** À chaque *Jouer*, le launcher demande au VPS un code d'échange à usage unique et lance
   Fortnite avec (`-AUTH_TYPE=exchangecode`). `LocalServiceRedirect.dylib`, injectée dans le client, envoie ses
   adresses Epic vers le serveur donné par `SATURNFN_SERVICE_URL` et applique les correctifs natifs du client Mac
   (`Tools/Match/NativeMacMatch.cpp`).
3. **Lobby.** Le jeu parle directement au VPS : connexion, profils et casier, actualités, défis, boutique, hotfix,
   keychain, réglages du jeu, amis et groupes (XMPP en STARTTLS sur 5222), région **« Europe »** (écho QoS sur
   3552/udp). Aucun lobby ne tourne sur le Mac d'un joueur.
4. **Matchmaking.** *Jouer* dans Fortnite ouvre un ticket et un WebSocket de matchmaking. Le VPS regroupe pendant
   30 secondes les joueurs compatibles (mode, build, région ; 16 humains au plus), chronomètre leurs pings et élit
   l'hôte (latence, stabilité, capacités du Mac).
5. **Hôte.** Le VPS envoie `match.start` au launcher de chaque joueur (flux `/v1/launcher/events`) avec une
   configuration native préparée sur le serveur (`match-config.js` : objets équipés, styles, assets des bots).
   Chez l'hôte, le launcher lance `Tools/Match/host.js`, qui démarre `Binaries/Mac/FortExternalServer`. Ce
   programme s'attache au Fortnite de ce Mac, remplace le `UWorld::Listen` vide du client Mac, charge Apollo en
   listen server, ajoute bots, véhicules et gardes, puis renvoie ses étapes (`ready`, `running`, récompenses,
   anti-triche) au VPS par le launcher.
6. **Invités.** Leur jeu rejoint l'hôte à travers le relais WebSocket du VPS (`/v1/matchmaking/relay`) : aucun port
   à ouvrir sur les box, et l'hôte ne voit pas leur adresse IP. La simulation reste sur le Mac de l'hôte.
   Chaque invité observe aussi les joueurs répliqués avec l'anticheat ; le VPS recoupe les signalements de deux témoins
   distincts avant une sanction automatique.
7. **Fin de partie.** Le VPS enregistre l'historique, crédite V-Bucks et XP en les ramenant à ce qu'une vraie
   partie peut rapporter (`fair-play.js`), et traite les signalements de l'anti-triche (bans de 30 jours,
   alertes Discord, écran de ban du jeu).

## Contenu du dépôt

| Dossier | Rôle |
|---|---|
| [`Launcher/`](Launcher/README.md) | Le launcher SaturnFN (Electron, React) : connexion, bibliothèque, téléchargements, boutique, amis, réglages, mises à jour automatiques, agent de partie (`match-agent.ts`) et relais (`match-relay.ts`). Scripts de construction et de publication dans `Launcher/scripts/`. |
| [`Server/Multiplayer/`](Server/Multiplayer/README.md) | Le service du VPS : comptes et invitations, routes Epic du jeu, profils, boutique, amis, présence et groupes, XMPP, QoS, matchmaking et relais, arène, anti-triche, statistiques, bot Discord, commande `saturnfn-admin`, scripts d'installation dans `deploy/`. |
| `Tools/Lobby/` | Côté Mac : lancement du client (`launch.js`, `runtime.js`), redirection native (`LocalServiceRedirect.mm`), mode Performance (`performance.js`). Outils réservés au dépôt : lecture des paks et préparation des données du build (`prepare.js`, `pak.js`). Contenu du lobby saison 13 déployé sur le VPS (`Season13/`, `CloudStorage/`, `season.js`, `profiles.js`). Lobby hors ligne de développement (`server.js`, `backend.js`). |
| [`Tools/Match/`](Tools/Match/README.md) | L'hôte de partie : `host.js` (piloté par le launcher), `native-config.js`, `start.js` (lancement direct de diagnostic), le module client `NativeMacMatch.cpp` compilé dans la dylib, et les probes `MacProbe`, `MacEngineProbe`, `MacReflectProbe` ([essais de gameplay](Tools/Match/GAMEPLAY_TESTS.md)). |
| `Source/` | Le programme hôte natif `FortExternalServer` (C++20, Intel) : lecture du processus du jeu, UObject et ProcessEvent, profil du build 13.40 Mac, gameplay Athena (bus, loot, IA, inventaire, XP, anti-triche…). |
| `Website/` | Le site public `saturnfn.invalid` (Vite, React, Tailwind). |
| `Tests/` | Tests Node (lobby, match, hôte, service du VPS) et natifs (runtime C++, dylib). |
| [`docs/`](docs/) | Architecture, avancement, installation du VPS, arène, correctifs, migration d'hôte, essai à deux Macs. |
| `launcherbeta/` | Prototype de l'interface, devenu le launcher officiel en 1.2.0 ; conservé pour référence. |
| `Saved/` (hors git) | Données locales : `Saved/Lobby` (clés, catalogues préparés, dossier d'exécution du jeu, journaux) et le jeton du bot Discord. |

À la racine, `Lancer Fortnite.command`, `Lancer serveur.command` et `Lancer parties BR.command` sont des raccourcis
de développement (voir plus bas).

## Jouer

Il faut un Mac (Apple Silicon avec Rosetta, ou Intel), le dossier Fortnite `13.40-CL-14190742-Mac` et un code
d'invitation donné par l'admin.

1. Télécharge le DMG depuis [saturnfn.invalid](https://saturnfn.invalid), glisse **SaturnFN** dans
   Applications et lance-le depuis ce dossier (la mise à jour automatique refuse une app ouverte depuis le DMG).
2. L'app n'est pas signée par Apple : la première fois, clic droit sur SaturnFN > Ouvrir, ou Réglages Système >
   Confidentialité et sécurité > Ouvrir quand même.
3. Connecte-toi, ou crée un compte avec ton code d'invitation.
4. Dans la bibliothèque, importe ton dossier Fortnite 13.40. Installe Rosetta depuis *Paramètres → Installation du
   jeu* si le launcher le demande.
5. Clique **Jouer**, puis choisis ton mode dans Fortnite. **Garde le launcher ouvert** pendant le jeu : c'est lui
   qui démarre la partie quand ton Mac est élu hôte et qui relaie les invités. Launcher fermé, Fortnite affiche un
   message au lieu de chercher une partie.

Modes : **Solo, Duo et Squads**, complétés par des bots, et l'**Arène Solo** (au moins deux joueurs, sans bots).
Les autres modes (Créatif, Terrain de jeu…) ne sont pas pris en charge.

Ce que le joueur trouve aussi :

- **Compte** : 3 000 V-Bucks au départ, puis 50 V-Bucks par élimination et 100 par victoire, pour l'instant au
  joueur hôte seulement (sans plafond quotidien).
  Un nouveau compte a les objets de base ; l'admin donne le reste. Le casier est sur le serveur et suit le joueur
  sur n'importe quel Mac.
- **Boutique** dans le launcher et dans le jeu, avec les vrais noms des objets en français ou en anglais.
- **Amis** : liste, demandes et présence (en partie, dans Fortnite, sur le launcher, hors ligne) dans le launcher.
- **Paramètres → Fortnite → Mode Performance : graphismes patate** : préréglage au plus bas, sans limite de FPS,
  appliqué une fois au démarrage du client, hôte comme invité. Les réglages graphiques du jeu restent modifiables
  dans le lobby et en partie ; le lancement d'une partie ne réapplique pas le préréglage. Le client Mac 13.40
  ignore les fichiers `.ini` passés en ligne de commande.
- **Paramètres → Installation du jeu → Utiliser les bubble wrap builds** : copie `z_BubbleBuilds_P.pak` dans le
  dossier d'exécution du jeu, sans toucher aux 44 paks d'origine.
- Interface en français et en anglais, présence Discord au démarrage.
- **Mises à jour** : le launcher cherche sa nouvelle version au démarrage puis toutes les quatre heures et propose
  **Redémarrer et installer**. Le moteur se met à jour au démarrage et avant *Jouer*, avec contrôle du SHA256 :
  quitte Fortnite et relance SaturnFN pour le recevoir.

Journaux du joueur : `~/Library/Application Support/SaturnFN/engine/Saved/Lobby` (`client-output.log`,
`match-host.log`, `match-state.json`).

## Développer

### Prérequis

- macOS avec les Xcode Command Line Tools, et Rosetta sur Apple Silicon : l'hôte et la dylib sont en x86_64,
  comme le client.
- Node.js **24** pour tout faire : le service du VPS en a besoin (`node:sqlite`), comme les tests d'intégration
  de la boutique du launcher. Le launcher seul accepte Node 20.19+ (branche 20) ou 22.12+.
- Le build Fortnite. Son chemin par défaut est `/Volumes/ExampleDrive/13.40-CL-14190742-Mac`
  (`Tools/Lobby/paths.js`) ; les scripts acceptent un autre dossier en argument.
- `Saved/Lobby/keys.json` (clé principale et clés dynamiques des paks). Il ne doit **jamais** être commité ni
  publié dans une archive du moteur ; il sert à préparer les données du build et part sur le VPS avec `deploy.sh`.

### Compiler l'hôte et la dylib

```sh
make -f Makefile.mac -j4 all Binaries/Mac/LocalServiceRedirect.dylib
```

`Binaries/Mac/FortExternalServer` est signé ad hoc avec l'entitlement de débogage
(`Tools/mac-server.entitlements.plist`) pour pouvoir s'attacher au client ; macOS peut demander d'autoriser les
outils de développement. Ne lance pas le jeu en root. `Binaries/Mac/LocalServiceRedirect.dylib` réunit
`Tools/Lobby/LocalServiceRedirect.mm`, `Tools/Lobby/MacGameControllers.mm` et `Tools/Match/NativeMacMatch.cpp`.
En plus de la redirection et des correctifs de partie, la dylib ouvre le client en fenêtre 1600×900, écarte un
observateur AppKit qui pouvait bloquer le jeu et gère les manettes : celles que connaît le framework GameController
d'Apple (DualSense, DualShock 4, Xbox, Switch Pro, MFi) passent par lui et arrivent au moteur comme ses propres
manettes HID ; le chemin HID du moteur garde les autres, sans les claviers qui exposent une collection joystick
(Keychron HE). `FORT_LOBBY_DISABLE_GAMEPAD=1` remet le jeu en clavier/souris seulement.

### Lancer en développement

**Le launcher avec le moteur du dépôt, contre le VPS** (le parcours normal) :

```sh
cd Launcher
npm install
npm run dev:repo
```

`launch.js` recompile alors l'hôte et la dylib ; l'app installée utilise au contraire les binaires précompilés de
`~/Library/Application Support/SaturnFN/engine` (`FORT_PREBUILT=1`). `npm run dev` (ou un double-clic sur
`Launcher/Lancer SaturnFN.command`) ouvre le launcher de développement avec le moteur installé.
`npm run dev:web` donne un aperçu navigateur de l'écran de connexion.

**Le service du VPS sur ce Mac** :

```sh
SATURNFN_DATA=Saved/ServerTest node --disable-warning=ExperimentalWarning Server/Multiplayer/server.js
```

Il écoute sur `127.0.0.1:3560`, lit le contenu du lobby dans `Tools/Lobby` et les données du build dans
`Saved/Lobby`. Relie-y le launcher avec `SATURN_SERVER_URL=http://127.0.0.1:3560 npm run dev:repo`. Les
variables du service sont décrites dans [Server/Multiplayer/README.md](Server/Multiplayer/README.md).

**Le lobby hors ligne du dépôt** (sans VPS ni compte) : `Lancer Fortnite.command` démarre le lobby local puis le
client, `Lancer serveur.command` le lobby seul ; les deux acceptent le dossier du build en premier argument. Ce
lobby écoute seulement en local (HTTP `127.0.0.1:3551`, XMPP 3553, QoS 3552/udp), utilise un compte local fictif
(n'entre jamais un vrai mot de passe Epic) et lance l'hôte au clic sur *Jouer*. Journaux :
`Saved/Lobby/backend-output.log`, `client-output.log`, `match-host.log`.

**Une partie de diagnostic sans matchmaking** :

```sh
node Tools/Match/start.js solo --dry-run
node Tools/Match/start.js solo|duo|squad|arena [--build-root <dossier>] [--bots 0..99]
```

`--dry-run` affiche la configuration sans attacher le jeu ; `Lancer parties BR.command` lance le Solo direct.
Dans le terminal de l'hôte, `S` affiche l'état, `P` les joueurs, `B` force le départ et `Q` arrête. Les probes,
leurs commandes et les adresses vérifiées du binaire Mac sont dans [Tools/Match/README.md](Tools/Match/README.md)
et [GAMEPLAY_TESTS.md](Tools/Match/GAMEPLAY_TESTS.md).

### Tests

```sh
make -f Makefile.mac test              # règles natives et runtime C++ (MacRuntimeTests)
make -f Makefile.mac test-match        # lanceur de partie et matchmaking du lobby hors ligne
make -f Makefile.mac test-lobby        # dylib de redirection, lobby, lancement, mode Performance, social
make -f Makefile.mac test-multiplayer  # service du VPS (Node 24)
node --test Tests/MatchHostTests.js    # host.js piloté par le launcher
npm --prefix Launcher test
npm --prefix Launcher run typecheck
npm --prefix Website run typecheck
```

Ces tests ne prouvent pas qu'une partie Fortnite fonctionne : les essais en jeu restent nécessaires. Le dossier du
projet est dans iCloud, qui peut évincer `Website/node_modules` : construis le site depuis une copie hors iCloud si
Vite ou `tsc` restent bloqués.

## Publier

L'ordre compte : **le VPS d'abord**, puis le moteur et le launcher qui en dépendent. Un launcher récent face à un
ancien service affiche des erreurs visibles (boutique, amis).

1. **Données du build** (après un changement du build ou de son extraction) :

   ```sh
   node Tools/Lobby/prepare.js "/chemin/13.40-CL-14190742-Mac"
   ```

   Écrit `Saved/Lobby/cosmetics.json` et `cosmetic-metadata.json` (objets, styles, rareté, noms FR/EN lus dans le
   build) à partir de `keys.json`.

2. **Service du VPS** :

   ```sh
   bash Server/Multiplayer/deploy/deploy.sh <utilisateur>@<vps> saturnfn.invalid
   ```

   Copie le service, le contenu du lobby, les données du build et, s'il existe, `Saved/discord-bot.env`, puis lance
   `install.sh` sur le VPS (Node 24, Caddy, systemd, pare-feu, certificat du XMPP, sauvegardes). La base migre
   seule ; fais d'abord `saturnfn-admin backup`. Guide complet : [docs/vps-installation.md](docs/vps-installation.md).

3. **Moteur**, depuis `Launcher/` :

   ```sh
   npm run engine:pack
   node scripts/publish-release.mjs \
     --target <utilisateur>@<vps> --base-url https://saturnfn.invalid/releases --sudo \
     --engine dist-engine/engine-<version>.zip --dry-run
   ```

   Retire `--dry-run` pour publier. Le moteur distribué ne contient que 8 scripts protégés et 2 binaires : ni
   extracteur de paks, ni clés, ni catalogues complets.

4. **Launcher** : incrémente `version` dans `Launcher/package.json`, puis depuis `Launcher/` :

   ```sh
   npm run dist
   npm run test:electron -- \
     --launcher-zip dist/SaturnFN-<version>-universal.zip --launcher-version <version>
   node scripts/publish-release.mjs \
     --target <utilisateur>@<vps> --base-url https://saturnfn.invalid/releases --sudo \
     --engine dist-engine/engine-<version>.zip \
     --launcher dist/SaturnFN-<version>-universal.zip \
     --dmg dist/SaturnFN-<version>-universal.dmg
   ```

   `npm run dist` construit le DMG et le ZIP universels (Apple Silicon et Intel) avec le code protégé. Le script de
   publication envoie les archives sous des noms immuables, remplace `manifest.json` en dernier et vérifie les
   réponses HTTPS. Vérification : `curl -i https://saturnfn.invalid/releases/manifest.json`. Toutes les options
   et les contrôles sont décrits dans [Launcher/README.md](Launcher/README.md#publier).

5. **Site** : `npm --prefix Website run build`. Aucun script de déploiement n'est dans le dépôt : Caddy sert
   `/srv/saturnfn/website/current`, un lien vers le dossier de version actif. Un nouveau build va dans un nouveau
   dossier de version, puis le lien bascule ; les anciennes versions restent pour revenir en arrière.

Le dépôt GitHub doit rester **privé** : commit et push ne publient rien aux joueurs, mais les sources ne doivent
pas leur être accessibles.

## Administrer le VPS

Sur le VPS, `saturnfn-admin help` liste tout. Les commandes courantes :

| Commande | Effet |
|---|---|
| `saturnfn-admin invite 5` | Crée 5 codes d'invitation à usage unique |
| `saturnfn-admin accounts` | Liste les comptes |
| `saturnfn-admin locker <compte> full` | Offre le casier complet (`base` ou `reset` pour revenir en arrière) |
| `saturnfn-admin give <compte> <objet>…` | Donne des objets (`search <texte>` trouve leur nom exact) |
| `saturnfn-admin vbucks <compte> <montant>` | Ajoute des V-Bucks, même hors ligne |
| `saturnfn-admin rewards [jours]` | Récompenses déclarées par les hôtes, rapports réduits d'abord |
| `saturnfn-admin hosting <compte> off` | Retire un compte de l'hébergement des parties |
| `saturnfn-admin ban <compte> [jours\|perm] [raison]` | Bannit (`unban`, `bans`, `cheats` pour la suite) |
| `saturnfn-admin backup` | Sauvegarde immédiate de la base |

Le service n'écoute que sur `127.0.0.1:3560`, derrière Caddy. SSH n'accepte que les clés et fail2ban bloque les
essais répétés. Les redémarrages du service, de Caddy ou du VPS attendent `saturnfn-maintenance` (entre 3 h et 6 h,
seulement si personne ne joue). Les secrets restent hors du dépôt : le webhook Discord de l'anti-triche dans
`/etc/saturnfn/anticheat.env`, le jeton du bot Discord dans `Saved/discord-bot.env` (copié vers
`/etc/saturnfn/discord.env`).

## État actuel et limites

- **Multijoueur** : file collective, élection de l'hôte, relais et réélection pendant la préparation sont
  déployés. Une partie complète avec plusieurs vrais Macs reste à valider ; le correctif de l'invité bloqué au
  chargement en Duo (réplication du monde par l'hôte) attend sa confirmation sur deux Macs.
- **16 humains par partie** au plus pour l'instant. Les groupes d'amis ne sont pas encore réservés ensemble ni
  placés explicitement dans la même équipe.
- **Pas de migration d'hôte** : si l'hôte part après le départ de la partie (`running`), la partie s'arrête pour
  tous ([diagnostic](docs/migration-hote.md)).
- **L'hôte est le Mac d'un joueur** : il peut être modifié. Le VPS plafonne les récompenses déclarées et choisit
  l'hôte sur ses propres mesures, mais un hôte modifié peut couper sa surveillance anti-triche. La visée n'est
  qu'une suspicion statistique, et les détections comme l'écran de ban restent à essayer dans une vraie partie.
- **Récompenses côté hôte** : V-Bucks et XP de partie ne sont crédités qu'au compte de l'hôte ; l'XP en partie
  reste à vérifier en jeu. L'ancien profil Performance forcé par la console avait été mesuré en Solo sur un M1
  (environ 68 → 79 FPS, sans plafond). Le nouveau préréglage modifiable au démarrage reste à vérifier en jeu.
- **Bubble wrap builds** : l'acceptation des paks non signés est publiée ; le chargement et le rendu sont vérifiés
  dans une partie Solo.
- **Arène** : il faut deux joueurs humains ; une progression classée automatique demande une autorité de résultats
  indépendante du Mac de l'hôte.
- **Bots** : le monde du client n'a pas de navigation Recast ; les bots se déplacent avec des traces de collision,
  sans recherche de chemin complète dans les bâtiments.
- Le VPS ne peut pas faire tourner une partie lui-même : l'hôte dépend du client Fortnite Mac actif.

Suivi détaillé, étape par étape : [docs/multijoueur-avancement.md](docs/multijoueur-avancement.md).

Le profil Windows d'origine (CL 14113327, Unreal 4.25 : `Makefile`, `CMakeLists.txt`, `FortExternalServer.sln`)
reste dans le dépôt ; SaturnFN ne l'utilise pas.

## Documentation

| Document | Contenu |
|---|---|
| [docs/architecture-multijoueur-mac-vps.md](docs/architecture-multijoueur-mac-vps.md) | Conception : VPS central et hôte choisi parmi les joueurs |
| [docs/multijoueur-avancement.md](docs/multijoueur-avancement.md) | Ce qui est fait, déployé, vérifié ou encore à faire |
| [docs/vps-installation.md](docs/vps-installation.md) | Installer, mettre à jour, sauvegarder et entretenir le VPS |
| [docs/arene-s13.md](docs/arene-s13.md) | L'Arène Solo saison 13 : règles, classement, déploiement |
| [docs/correctifs-matchmaking.md](docs/correctifs-matchmaking.md) | Correctifs de connexion des invités et du host |
| [docs/migration-hote.md](docs/migration-hote.md) | Réélection avant le départ et reprise d'une partie à construire |
| [docs/test-deux-macs.md](docs/test-deux-macs.md) | Ancien essai manuel à deux Macs sur le même réseau |
| [Launcher/README.md](Launcher/README.md) | Développement, réglages et publication du launcher, historique des versions |
| [Server/Multiplayer/README.md](Server/Multiplayer/README.md) | Modules et variables du service, anti-triche, bot Discord |
| [Tools/Match/README.md](Tools/Match/README.md) | Hôte de partie, correctifs natifs, probes et adresses du binaire Mac |
