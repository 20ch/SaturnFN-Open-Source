# Launcher SaturnFN

- **Date** : 2026-10-16
- **Statut** : conception validée en discussion, en attente de relecture
- **Dossier** : `Launcher/` (nouveau), plus deux petits changements dans `Tools/Lobby`

---

## 0. Résumé

### Ce qui a été demandé

- Une app desktop **SaturnFN**.
- Pour quelqu'un qui n'a rien : elle installe le build 13.40 et tout ce qu'il faut, puis lance le jeu.
- Pour quelqu'un qui a déjà tout : elle montre son compte, ses stats et lance le jeu.
- UI moderne, très arrondie, noir et violet, avec des composants shadcn du registre UImaxxing
  (`npx shadcn@latest add https://uimaxx.ing/r/uimaxxing.json`).
- Au tout premier lancement, une **intro animée façon Apple** qui présente l'app.
- Le build se télécharge depuis **une URL fournie plus tard** (manifeste).
- Stats de la première version : **ce qui existe déjà + des compteurs** (pas de kills ni de victoires).

### Ce qui vient du code (hypothèses validées)

- **Mac uniquement.** Le client est le build Mac `13.40-CL-14190742-Mac` (x86_64, Rosetta sur Apple Silicon).
  Le host `FortExternalServer` et `LocalServiceRedirect.dylib` sont x86_64.
- **Tout est local chez chaque joueur** : backend sur `127.0.0.1:3551`, parties Solo/Duo/Section avec bots.
  Aucun deuxième client n'a jamais rejoint une partie. Le « compte » d'un joueur est donc son compte local.
- **Pas de vraies stats aujourd'hui** : `recordMatchPlayed` ajoute de l'XP aléatoire à chaque partie,
  `lifetime_wins` vaut 0, et le pseudo est codé en dur (`DISPLAY_NAME = 'player'`).
- **Le build pèse 97 Go décompressé, 52 Go en zip** (51 971 424 291 octets).

---

## 1. Objectifs et hors périmètre

### Objectifs

1. Un ami sans rien d'installé ouvre SaturnFN et arrive en jeu sans ouvrir de terminal.
2. Quelqu'un qui a déjà le build le branche en choisissant son dossier, sans le retélécharger.
3. Page Compte : pseudo, niveau, XP, V-Bucks, équipement, cosmétiques, parties jouées, temps de jeu.
4. Mises à jour du moteur (code lobby/match et binaires) sans réinstaller l'app.
5. Une app qui donne envie : intro animée, transitions fluides, noir pur et violet.

### Hors périmètre (version 1)

- Windows : seul macOS est visé (l'app est publiée en universal, arm64 + x86_64).
- Multijoueur en ligne et comptes partagés (voir la spec du 2026-10-11).
- Kills, victoires, classement par partie (il faudrait que le host envoie ces événements).
- Modifier le casier depuis le launcher (le casier reste dans le jeu).
- Signature et notarisation Apple, mise à jour automatique de l'app elle-même.

---

## 2. Choix technique

**Electron + Vite + React + TypeScript + Tailwind CSS v4 + shadcn/UImaxxing + Motion.**

- UImaxxing exige Tailwind v4 (`@theme`), et la CLI shadcn s'installe normalement dans un projet Vite.
- Le Node intégré à Electron exécute `Tools/Lobby` avec `ELECTRON_RUN_AS_NODE=1` : pas d'installation de Node chez les amis.
- `electron-builder` produit un `.dmg` universal.
- Écartés : Tauri (Rust absent, et Node resterait nécessaire pour le backend), SwiftUI (pas de shadcn).

Échafaudage : `electron-vite` (main, preload et renderer dans un seul projet), `motion` pour les animations,
`yauzl` pour décompresser le zip (zip64, progression exacte), `vitest` pour les tests.

---

## 3. Architecture

### Dossiers

```
Launcher/
  package.json, electron.vite.config.ts, electron-builder.yml, components.json
  saturnfn.config.json        # { "manifestUrl": "" } — rempli plus tard
  scripts/pack-engine.mjs     # fabrique engine-<version>.zip depuis le repo
  src/main/                   # processus principal (Node) : tout le travail système
    index.ts                  # fenêtre, cycle de vie
    ipc.ts                    # enregistre les handlers, envoie les événements de progression
    paths.ts                  # chemins (App Support, moteur, build, cache)
    settings.ts               # réglages du launcher (JSON)
    manifest.ts               # lecture et validation du manifeste
    system.ts                 # Rosetta, espace disque, version macOS
    download.ts               # téléchargement avec reprise, vitesse, pause, sha256
    extract.ts                # décompression yauzl avec progression
    build.ts                  # validation d'un dossier de build
    engine.ts                 # installation et mise à jour du moteur
    game.ts                   # lancement, état du backend et du client
    account.ts                # lecture du profil, pseudo, stats
    cosmetics.ts              # images de cosmétiques (cache disque)
  src/preload/index.ts        # expose window.saturn (API typée, rien d'autre)
  src/shared/types.ts         # types partagés main ↔ renderer
  src/renderer/               # React
    components/ui/            # composants shadcn/UImaxxing installés par la CLI
    features/intro/           # intro animée
    features/setup/           # assistant d'installation
    features/home/ account/ settings/
    lib/ (store d'état, mock de window.saturn pour le navigateur)
  tests/                      # vitest (modules du main)
```

### Processus

- **Main** : seul à toucher au disque, au réseau et aux processus. Chaque opération longue
  (téléchargement, décompression, préparation, lancement) émet des événements `progress` vers la fenêtre.
- **Preload** : `contextIsolation` activé, `nodeIntegration` désactivé. Expose `window.saturn` :
  `getState()`, `onEvent()`, `setup.*`, `game.launch()`, `account.*`, `settings.*`.
- **Renderer** : React, aucun accès Node. Un mock de `window.saturn` permet d'ouvrir l'UI seule dans un
  navigateur (contrôle visuel sans Electron).

### Le moteur

Le moteur est ce qu'il faut de ce repo pour jouer, sans les sources C++ :

- `Tools/Lobby/**` et `Tools/Match/{arguments.js,start.js}` ;
- `Binaries/Mac/FortExternalServer` et `Binaries/Mac/LocalServiceRedirect.dylib`, **déjà compilés et signés ad hoc** ;
- les fichiers d'entrée de `Saved/Lobby` (au minimum `keys.json`) — jamais les fichiers générés
  (`profiles.json`, `sessions.json`, `Runtime/`, logs) ;
- `engine.json` : `{ "version": "AAAA.MM.JJ-<commit>", "commit": "<sha>" }`.

`npm run engine:pack` (dans `Launcher/`) fabrique `engine-<version>.zip` et son sha256.

**Emplacements :**

| Contexte | Moteur | Données joueur |
|---|---|---|
| App installée | `~/Library/Application Support/SaturnFN/engine/` | `…/engine/Saved/Lobby/` |
| Dev sur ce Mac (`SATURN_ENGINE=repo`) | le repo lui-même | `Saved/Lobby/` du repo |

L'app embarque un `engine.zip` (dans ses ressources). Au démarrage, s'il n'y a pas de moteur installé
ou s'il est plus ancien, elle l'installe. Une mise à jour décompresse le nouveau moteur dans `engine.new/`,
y déplace `Saved/`, puis échange les dossiers. Elle est refusée tant que Fortnite ou une partie tourne.

### Le manifeste

`saturnfn.config.json` contient `manifestUrl`. Le manifeste, hébergé par toi :

```json
{
  "schema": 1,
  "build": {
    "version": "13.40-CL-14190742-Mac",
    "url": "https://…/13.40-CL-14190742-Mac.zip",
    "size": 51971424291,
    "sha256": "…"
  },
  "engine": {
    "version": "2026.10.16-a79ff16",
    "url": "https://…/engine-2026.10.16-a79ff16.zip",
    "sha256": "…"
  }
}
```

- Validé strictement (https obligatoire, champs typés). Un manifeste invalide est ignoré avec une erreur claire.
- Si `manifestUrl` est vide ou injoignable : le téléchargement du build est désactivé
  (« Le lien du build n'est pas encore configuré »), « J'ai déjà le build » reste possible,
  et le moteur embarqué est utilisé.

---

## 4. Parcours

### 4.1 Intro animée (premier lancement)

Plein écran, environ 12 secondes, **« Passer »** visible et touche Espace. Jouée une fois
(drapeau dans les réglages), rejouable depuis Paramètres.

1. **Noir total.** Un fin anneau violet se trace (contour SVG animé), puis une planète en dégradé
   violet apparaît derrière avec un halo qui respire : Saturne.
2. **« SaturnFN »** arrive lettre par lettre avec un effet de flou qui se dissipe (`roll-blur-in` d'UImaxxing),
   puis un sous-titre « Chapitre 2 · Saison 3 ».
3. **Quatre plans de présentation**, enchaînés en fondu et léger zoom, gros titres façon keynote :
   - « Ton jeu. Installé en un clic. »
   - « 3 512 cosmétiques. Tout ton casier. »
   - « Solo, Duo, Section — avec 32 bots. »
   - « Ton niveau. Tes parties. Ton temps de jeu. »
   Fond : matrice de points violette qui ondule (`dot-matrix`), particules en parallaxe.
4. **« Bienvenue »** écrit à la main, à la manière du « hello » des Mac (tracé SVG progressif),
   puis la planète glisse vers le coin et l'écran s'ouvre sur l'assistant.

`prefers-reduced-motion` : fondus simples, sans zoom ni parallaxe.

### 4.2 Assistant d'installation (première installation)

Une carte centrale avec la liste des étapes (`task-list-card`), chaque étape cochée en direct.
Navigation Précédent / Suivant en pilules (`back-next-pills`).

1. **Pseudo** : 3 à 16 caractères, lettres, chiffres, `_` et `-`. Enregistré dans `account.json`.
2. **Vérifications** :
   - Apple Silicon sans Rosetta → bouton « Installer Rosetta ». Il lance
     `softwareupdate --install-rosetta --agree-to-license` via la fenêtre de mot de passe administrateur de macOS,
     avec la mention que cliquer accepte la licence Apple de Rosetta.
   - Prévenir que macOS peut demander le mot de passe la première fois qu'une partie démarre
     (le host prend le contrôle du client).
3. **Le build**, deux choix :
   - **« J'ai déjà le build »** : sélecteur de dossier, puis validation (§5.3).
   - **« Télécharger »** : choix du dossier de destination (par défaut `~/SaturnFN`, un disque externe est possible),
     contrôle de l'espace libre sur ce volume (taille du zip + 97 Go + 5 Go de marge), puis téléchargement
     (§5.1), décompression (§5.2), suppression du zip.
4. **Préparation** : `prepare(buildRoot)` du moteur (vérification des 44 index de paks, catalogue de cosmétiques).
5. **Terminé** : « Tout est prêt », bouton JOUER.

L'état de l'assistant est enregistré à chaque étape : fermer l'app reprend au même endroit.

### 4.3 Accueil

- Disposition : barre latérale fine à gauche (Accueil, Compte, Paramètres), barre de titre macOS intégrée.
- Héros : rendu du skin équipé, grand, sur un halo violet, avec flou progressif en bas.
- Bouton **JOUER** : `gradient-glow-button` violet, états « Préparation… », « Démarrage du jeu… »,
  « Fortnite est ouvert », « Erreur — voir les logs ».
- Pastilles d'état : backend (actif/arrêté), build (dossier, validé), moteur (version, mise à jour dispo).
- Cartes de news reprises de `Tools/Lobby/Season13/contentpages.json` (images servies par le moteur).

### 4.4 Compte

- En-tête : avatar (icône du skin), pseudo modifiable, badge du niveau.
- Tuiles : niveau, XP, V-Bucks, parties jouées, temps de jeu, dernière partie (mode et date).
- Courbe (`sparkline`) de l'XP gagnée sur les 20 dernières parties.
- Équipement : skin, pioche, planeur, sac à dos (icônes et noms).
- Cosmétiques possédés par type (tenues, pioches, planeurs, emotes…) en anneaux de progression.

Lu directement dans les fichiers du moteur : la page marche jeu fermé.

### 4.5 Paramètres

- Build : dossier actuel, « Vérifier », « Changer de dossier », « Réparer » (relance la préparation).
- Moteur : version, « Rechercher une mise à jour ».
- Logs : visionneuse style terminal (`terminal-card`) de `launcher`, `backend`, `client`, `match-host`.
- Ouvrir le dossier des données, rejouer l'intro.

---

## 5. Installation détaillée

### 5.1 Téléchargement

- Fichier `<destination>/.saturnfn/<nom>.zip.part` sur le volume de destination.
- Reprise par en-tête `Range` (le serveur doit le supporter ; sinon, recommence depuis zéro avec un avertissement).
- Pause / reprise, vitesse lissée, temps restant.
- sha256 calculé au fil de l'eau ; à la reprise, la partie déjà téléchargée est d'abord re-hachée.
- Empreinte différente → fichier supprimé, erreur « Fichier corrompu, recommence ».
- Erreurs réseau : 5 nouvelles tentatives automatiques espacées, puis bouton Réessayer.

### 5.2 Décompression

- `yauzl` (zip64), progression en octets décompressés sur le total du répertoire central.
- Fichiers `._*` et `__MACOSX/` ignorés. Les chemins qui sortent du dossier cible sont refusés.
- Le dossier racine du zip est détecté (`13.40-CL-14190742-Mac/`) ; le build final est
  `<destination>/13.40-CL-14190742-Mac`.
- Le zip est supprimé seulement après validation du build.

### 5.3 Validation d'un dossier de build

- `FortniteGame/Content/Paks` contient 44 fichiers `.pak` (hors `._*`).
- L'exécutable `FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping`
  existe et son UUID Mach-O correspond à celui attendu par le moteur (lu en Node, sans outils Xcode).
- Si l'utilisateur choisit le dossier parent ou `FortniteGame`, le bon dossier est retrouvé.
- Message précis pour chaque échec (« Il manque 3 paks », « Ce n'est pas le build 13.40 Mac »).

### 5.4 Changement de dossier de build

`Saved/Lobby/Runtime` contient des liens vers l'ancien build et `runtime.js` refuse de les écraser.
Avant de lancer avec un nouveau dossier, le launcher supprime `Runtime/` (jeu fermé uniquement).

---

## 6. Lancement

- Le main exécute `engine/Tools/Lobby/launch.js <buildRoot>` avec l'exécutable de l'app,
  `ELECTRON_RUN_AS_NODE=1` et `FORT_PREBUILT=1`. `launch.js` lance ensuite le backend et le client
  avec `process.execPath` ; l'environnement hérité garde le mode Node.
- **Changement dans `launch.js` et `Tools/Match/start.js`** : avec `FORT_PREBUILT=1`, pas de `make` ni de `clang++` ;
  les binaires du moteur sont utilisés tels quels, et une erreur claire s'affiche s'ils manquent.
  Sans cette variable, rien ne change pour `Lancer Fortnite.command`.
- La sortie de `launch.js` est diffusée en direct dans les logs et la dernière ligne s'affiche sous JOUER.
- État du jeu : interrogation de `/health` et de `client-pid.json` toutes les 2 s. Fortnite ouvert →
  JOUER désactivé (« Fortnite est ouvert »).
- Les messages d'erreur de `launch.js` (déjà en français) remontent tels quels.

---

## 7. Changements dans le backend

### 7.1 Pseudo

- `profiles.js` lit `Saved/Lobby/account.json` (`{ "displayName": "…" }`) au démarrage,
  avec `player` comme valeur par défaut. Toutes les réponses qui utilisent `DISPLAY_NAME` prennent ce pseudo.
- Changer de pseudo jeu fermé : le launcher arrête le backend (PID du superviseur dans `backend-pid.json`)
  pour qu'il reparte avec le nouveau nom au prochain lancement. Jeu ouvert : modification refusée avec un message.

### 7.2 Compteurs de parties

- Nouveau module `Tools/Lobby/match-stats.js`, écrit dans `Saved/Lobby/stats.json` (écriture atomique) :

```json
{ "schema": 1, "matches": [
  { "mode": "solo", "startedAt": "2026-10-16T18:00:00.000Z", "endedAt": "2026-10-16T18:20:34.000Z",
    "durationSeconds": 1234, "xpGained": 640, "result": "completed" }
] }
```

- `matchmaking.js` : au passage à `running`, enregistre le début (mode, heure, XP gagnée renvoyée
  par `recordMatchPlayed`) ; à la fin de la partie (`finish`), la fin, la durée et le résultat
  (`completed`, `failed`, `cancelled`). 200 dernières parties gardées.
- Parties jouées = nombre d'entrées ; temps de jeu = somme des durées.

---

## 8. Direction visuelle

- **Fond noir pur** `#000`, surfaces `#0d0d0d` / `#141414`, bordures `#1c1c1c` (tokens UImaxxing).
- **Violet SaturnFN** : dégradé `#6d28d9 → #8b5cf6 → #c084fc`, accent `#9a7bff` d'UImaxxing pour les petits éléments.
  Halos et lueurs violets derrière les éléments importants, jamais de violet en aplat sur de grandes zones.
- **Formes** : cartes à 24–28 px de rayon, boutons en pilule, avatars ronds.
- **Matière** : flou progressif (`progressive-blur`), légers dégradés internes, bordures d'un pixel.
- **Mouvement** : transitions de page en fondu + glissé (Motion), compteurs qui défilent (`ticker-text`),
  survols doux. Durées courtes (150–300 ms) hors intro.
- **Fenêtre** : 1200 × 760, minimum 1000 × 640, `titleBarStyle: hiddenInset`, zone de glisser en haut.
- **Typo** : police sans-serif de UImaxxing, chiffres tabulaires pour les stats.
- Composants UImaxxing utilisés : `gradient-glow-button`, `orb-button`, `pill-button`, `tabs`, `task-list-card`,
  `back-next-pills`, `linear-progress`, `counter-progress-ring`, `donut-progress-ring`, `sparkline`, `avatar`,
  `badge`, `terminal-card`, `settings-panel`, `dot-matrix`, `progressive-blur`, `ticker-text`, `arc-spinner`.

### Images de cosmétiques

Les textures ne sont pas extraites des paks. Les icônes viennent de `fortnite-api.com`
(`/images/cosmetics/br/<id>/icon.png`), avec seulement l'identifiant du cosmétique envoyé,
mises en cache sur disque. Sans réseau : orbe violet avec l'initiale.

---

## 9. Erreurs

| Situation | Ce que voit le joueur |
|---|---|
| Lien du build non configuré | Téléchargement grisé, « J'ai déjà le build » proposé |
| Pas assez d'espace | Espace nécessaire / disponible, choisir un autre disque |
| Coupure réseau | Reprise automatique, puis Réessayer |
| sha256 différent | « Fichier corrompu », recommencer |
| Dossier de build invalide | Ce qui manque précisément, choisir un autre dossier |
| Rosetta refusée | Explication et bouton pour réessayer |
| Erreur de `launch.js` | Le message tel quel + lien vers les logs |
| Port 3551 occupé par autre chose | Message de `launch.js` |
| Mise à jour du moteur jeu ouvert | « Quitte Fortnite pour mettre à jour » |

---

## 10. Tests

- **vitest (main)** : validation du manifeste ; validation d'un build (dossier factice avec 44 paks
  et un faux Mach-O) ; téléchargement avec reprise contre un serveur HTTP local (`Range`, coupure, sha256) ;
  décompression (zip de test avec `._*` et chemin hors dossier) ; installation et mise à jour du moteur
  (conservation de `Saved/`) ; lecture du compte et des stats.
- **`make -f Makefile.mac test-lobby`** : pseudo lu depuis `account.json` ; `stats.json` rempli au début
  et à la fin d'une partie (matchmaking factice).
- **Contrôle visuel** : le renderer seul dans le navigateur intégré avec le mock de `window.saturn`
  (intro, assistant, accueil, compte, paramètres), puis l'app Electron réelle sur ce Mac avec le moteur du repo.
- **Empaquetage** : `npm run dist` produit un `.dmg` qui s'ouvre et démarre l'app.

---

## 11. Distribution

- `.dmg` universal non signé. Première ouverture chez un ami : clic droit > Ouvrir
  (ou Réglages Système > Confidentialité et sécurité > Ouvrir quand même).
- Signer et notariser demande un compte Apple Developer (99 €/an) : hors périmètre.
- Pour publier une mise à jour du moteur : `npm run engine:pack`, héberger le zip, mettre à jour le manifeste.
