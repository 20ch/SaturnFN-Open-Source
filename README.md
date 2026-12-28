![SaturnFN • Archive du projet macOS, Chapitre 2 Saison 3](docs/orbit.svg)

<div align="center">

**[Démo locale](#démo-locale) · [Explorer les sources](#explorer-les-sources) · [Tests](#tests) · [Licence](#licence)**

</div>

# SaturnFN Open Source

SaturnFN était un projet étudiant indépendant porté par **Atomic** autour de Fortnite 13.40 sur Mac. Cette archive conserve une sélection du code qui organisait les parties, du choix des équipes au déplacement de la dernière zone.

> [!IMPORTANT]
> **Archive en lecture seule.** Je ne maintiens plus cette édition et je n’accepterai aucune pull request. Il n’y aura ni correctifs, ni assistance, ni nouvelles versions ici. Si vous souhaitez poursuivre le travail, vous pouvez créer votre propre fork dans les conditions de la licence.

## Démo locale

Comment répartir six joueurs en trois duos et préparer la tempête avant même le début de la partie ? Avec **Node.js 24** dans le dossier du dépôt, lancez simplement

```sh
node demo.js
```

Le premier tableau montre les équipes et leur équipement. Le second donne le rayon de chaque zone en mètres. Les six joueurs sont fictifs. Aucun compte, téléchargement de jeu ou service en ligne n’est nécessaire.

Pour essayer un autre tirage, donnez un mot au générateur. À configuration identique, le même mot reproduit le même plan.

```sh
node demo.js lagon
```

## Explorer les sources

| Si vous voulez comprendre… | Commencez ici |
| --- | --- |
| Comment une partie prend forme | [Plan LateGame](Server/Multiplayer/lategame-manager.js) |
| Comment garder les groupes ensemble | [Équipes](Server/Multiplayer/lategame-teams.js) et [file d’attente](Server/Multiplayer/lategame-matchmaking.js) |
| Où les joueurs apparaissent | [Points de départ](Server/Multiplayer/lategame-spawns.js) et [tempête](Server/Multiplayer/lategame-storm.js) |
| Comment calculer le classement | [Barème Arène](Tools/Lobby/arena.js) et [points LateGame](Server/Multiplayer/lategame-scoring.js) |
| Comment transitent les données | [Relais](Server/Multiplayer/relay.js) et [tests sur connexions simulées](Tests/MultiplayerRelaySecurityTests.js) |
| Ce que le Mac prend en charge | [Réglages graphiques](Tools/Lobby/performance.js), [préférences du launcher](Launcher/src/shared) et [calculs C++](Source/Runtime/Core/Public/Math) |

### Périmètre de l’archive

Le dépôt contient des modules autonomes et des extraits adaptés pour la lecture hors ligne. Le jeu, les fichiers de contenu, le launcher complet, les comptes, les données de production, les outils de déploiement et les contrôles anticheat ne sont pas distribués. Cette sélection ne permet pas de démarrer le service SaturnFN ou de jouer une partie.

## Tests

Les tests JavaScript utilisent uniquement les modules intégrés à Node.js.

```sh
node --test Tests/*.js
```

Pour vérifier le calcul des distances en C++17 sur macOS avec Clang, depuis la racine du dépôt, exécutez

```sh
build=$(mktemp -d)
clang++ -std=c++17 -ISource Tests/FortFloorLootDistanceTests.cpp Source/Runtime/Core/Private/Math/*.cpp -o "$build/distance"
"$build/distance"
```

## Licence

La [licence MIT](LICENSE) d’origine et la mention de copyright Alpha OGFN sont conservées. Merci aux personnes qui ont testé SaturnFN sur Mac.

SaturnFN est un projet indépendant, sans affiliation avec Epic Games. Fortnite et les marques citées appartiennent à leurs propriétaires respectifs.
