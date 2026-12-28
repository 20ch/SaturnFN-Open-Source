# LateGame Arena Implementation Plan

> Exécution native dans la session, sur la branche `lategame-arena`, sans commit, push ni déploiement
> sans demande explicite de l'utilisateur.

**Goal:** ajouter les modes `lategame_solo` et `lategame_trio` sans changer les autres modes.

**Architecture:** le VPS construit un plan en données pures (équipes, inventaires, spawns, tempête) ; le
host natif l'applique ; les rapports des participants sont croisés par le VPS avant tout point.

**Tech Stack:** Node 24 (`node:test`, `node:sqlite`), C++20 pour le host natif, Electron/TypeScript pour le launcher.

**Spec:** `docs/superpowers/specs/2026-11-06-lategame-arena-design.md`

## Global Constraints

- Modes : `lategame_solo` (`Playlist_Showdown_Solo`), `lategame_trio` (`Playlist_Showdown_Trios`).
- Aucun bot, minimum 2 joueurs ou 2 équipes, file de 30 s.
- 500 de chaque matériau, 5 emplacements au plus, au moins 8 loadouts.
- Plafond de la config : 16 (Solo) et 15 (Trio) ; plafond absolu du code : 60, LateGame seulement.
- Barème repris d'`arena.js` sans le modifier ; Hype séparée par format.
- Suites de tests existantes vertes, sans modifier leurs attentes pour les autres modes.

## Review Focus

- Config invalide : le mode LateGame refuse les tickets avec un message, les autres modes continuent.
- Joueur qui quitte pendant la préparation : les autres sont annulés proprement, aucun point.
- Rapports contradictoires ou absents : `disputed` ou `void`, jamais de points.
- Trio avec un seul groupe en file : attend une seconde équipe au lieu de partir seul.
- Launcher ancien : message de mise à jour, jamais de plan envoyé.

---

### Task 1: Catalogue et loadouts

**Files:** `Tools/Lobby/lategame-catalog.js`, `Server/Multiplayer/lategame-catalog.json`,
`Server/Multiplayer/lategame-loadouts.json`, `Server/Multiplayer/lategame-loadouts.js`, `Tests/LateGameTests.js`

**Produces:** `loadConfig()`, `validateLoadouts(loadouts, catalog, settings)`, `assignLoadouts(teams, loadouts, random)`.

- [ ] Test : la config livrée est valide, a au moins 8 loadouts, 5 emplacements au plus.
- [ ] Test : objet inconnu, objet retiré sans `vaulted`, doublon d'identifiant sont refusés.
- [ ] Test : Trio sans doublon par équipe, au plus un `long` et un `explosive`, au moins un `close`.

### Task 2: Équipes, file, tempête, spawns

**Files:** `lategame-teams.js`, `lategame-matchmaking.js`, `lategame-storm.js`, `lategame-spawns.js`, `lategame-settings.json`

**Produces:** `formTeams(format, players, settings)`, `planGroups(format, jobs, settings, partyKey)`,
`buildStorm(settings, random)`, `buildSpawns(teams, storm, settings, random)`.

- [ ] Test : groupe gardé ; 2 joueurs seuls font 2 équipes ; un seul groupe attend.
- [ ] Test : half-in-half-out à distance du rayon courant, centres finis, rayons décroissants.
- [ ] Test : tous les spawns dans la première zone, coéquipiers à moins de `teamSpreadCm`.

### Task 3: Plan et points

**Files:** `lategame-manager.js`, `lategame-scoring.js`, `Tools/Lobby/lategame.js`, `store.js` (schéma 12)

**Produces:** `buildPlan(...)`, `planHash(plan)`, `guestView(plan, accountId)`, `scoreResult(...)`, `reconcile(...)`,
méthodes `lateGame*` du store.

- [ ] Test : le plan est déterministe pour une graine, l'invité ne voit que son inventaire.
- [ ] Test : points identiques au barème de l'Arène ; un rapport contradictoire donne `disputed`.
- [ ] Test : migration 11 → 12 conserve les données existantes.

### Task 4: Branchement VPS

**Files:** `matchmaking.js`, `match-config.js`, `server.js`, `game.js`, `Tools/Lobby/season.js`,
`Tools/Lobby/CloudStorage/DefaultGame.ini`, `deploy/deploy.sh`, `deploy/install.sh`

- [ ] Test de bout en bout : deux agents, un plan au host, une vue aux invités, points après rapports.
- [ ] Test : launcher sans `X-SaturnFN-LateGame` refusé ; suites existantes vertes.

### Task 5: Exécutant natif

**Files:** `FortLateGamePlan.h`, `FortLateGame.h/.cpp`, `FortAthenaMatch.*`, `ServerSettings.cpp`, `LaunchServer.cpp`,
`GameServerHost.cpp`, `Season13BuildProfile.cpp`, `Tests/MacRuntimeTests.cpp`, `Makefile.mac`

- [ ] Test natif : lecture du plan, plan invalide refusé, siphon et sélection du Surge.
- [ ] En jeu : inventaire, largage, planeur, tempête, siphon, fin de partie.

### Task 6: Launcher et host.js

**Files:** `Tools/Match/host.js`, `native-config.js`, `arguments.js`, `start.js`, `Launcher/src/main/match-agent.ts`, `online.ts`

- [ ] Tests : `Tests/MatchHostTests.js`, tests du launcher ; plan écrit en fichier privé et supprimé après la partie.
