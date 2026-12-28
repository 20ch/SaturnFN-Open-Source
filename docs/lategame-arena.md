# LateGame Arena

Mode compétitif sans bus ni loot de départ. Conception : [spec](superpowers/specs/2026-11-06-lategame-arena-design.md).

Diagnostic des saccades et correctifs du 12 novembre : [performances LateGame](lategame-performance.md).

## Régler le mode sans toucher au code

| Fichier | Contenu |
| --- | --- |
| `Server/Multiplayer/lategame-loadouts.json` | Les loadouts, munitions et matériaux |
| `Server/Multiplayer/lategame-settings.json` | Capacité, largage, tempête, siphon, Storm Surge, règles de points et anti-triche des résultats (`scoring`) |
| `Server/Multiplayer/lategame-catalog.json` | Objets vérifiés dans les paks 13.40, régénéré par `node Tools/Lobby/lategame-catalog.js` |

Une config invalide désactive seulement LateGame : les tickets répondent « momentanément indisponible » et les
autres modes continuent. Le journal du service donne la liste des erreurs.

Valeurs à connaître, mesurées en jeu sur ce Mac :

- `drop.heightCm` : le planeur s'ouvre tout seul et descend à environ 5 m/s. Mesuré sur ce Mac chargé : 100 m donnent
  25 s de vol et 60 m 17 s. La valeur livrée est 50 m pour viser environ 10 à 15 s (non remesurée).
- `formats.*.maxPlayers` : 100 en Solo et en Duo (plafond `hardMaxPlayers`).
- Formats : Solo (`Playlist_Showdown_Solo`) et Duo (`Playlist_Showdown_Duos`, équipes de 2). Le Duo remplace le Trio
  depuis le 13 décembre 2026 : les lignes Trio de la base restent (schéma 16) mais n'ont plus de classement.

## Un serveur par format

`SATURNFN_DEDICATED_HOSTS` accepte `<id>:solo` ou `<id>:duo` : ce serveur n'héberge que ce format, même quand il est
le seul garé. Un identifiant seul héberge les deux. Sans serveur connecté pour un format, ses tickets répondent
« Le serveur LateGame Arena Duo est hors ligne ». Prod (hosting provider) : ExampleHost1 = Solo, ExampleHost2 = Duo.

Le Duo demande un launcher qui envoie `X-SaturnFN-LateGame-Duo: 1` (et son moteur, dont `native-config.js` connaît
`lategame_duo`) : un ancien launcher qui choisit Duo reçoit « Mets à jour le launcher ».
- `storm.landPoints` : points de terre relevés sur l'île (grille de 150 m, altitude au moins -1 500 uu).

## Tester sur un seul Mac

Une partie de développement utilise le vrai code de plan du VPS, avec une place pour le joueur local et une
place vide pour l'adversaire : elle ne se termine que par l'élimination du joueur.

```bash
node Tools/Lobby/launch.js
```

Une fois dans le lobby Battle Royale :

```bash
node Tools/Match/start.js lategame_solo
```

Le journal `[LateGame]` donne le loadout reçu, le point de largage, chaque cercle et le tableau final.

Sur un Mac de 8 Go, ne garde qu'un seul Fortnite ouvert : à deux clients, la mémoire d'échange se remplit, les appels
du host expirent et le client plante.

## Déploiement

Publié le 6 novembre 2026 (launcher 1.3.0-arena.21, présence Discord dans la 1.3.0-arena.22), VPS en schéma 12
(sauvegarde `/var/backups/saturnfn/saturnfn-20261106-182315.db`). Pour une prochaine version, publier le moteur et le
launcher avant le VPS, puis tester une vraie partie à deux Macs : journal du host et `GET /v1/me/lategame`.

## Points et anti-triche des résultats

Correctif du 7 novembre 2026. Avant lui, l'hôte ne voyait jamais la mort d'un invité : le serveur retire le pion mourant
au contrôleur dans la même image, et seul le jeu de l'invité reçoit la notification de mort. Résultat : aucun kill
crédité, pas de victoire tant que l'adversaire ne quittait pas, et un tableau final avec la place 0 que le VPS rejetait.
L'hôte suit maintenant le pion de chaque joueur (`FTrackedPlayer::PawnReference`) et lit son état `bIsDying`. Le pion
mourant donne aussi le tueur (`PawnDeathInstigator`), y compris quand l'hôte lui-même meurt.

L'hôte envoie son tableau à chaque changement (toutes les 2 s au plus), puis le tableau final. Le VPS
(`lategame-scoring.js`) ne paie que ce qu'il peut confirmer :

| Règle | Effet |
| --- | --- |
| Un kill demande une victime confirmée : le jeu de la victime a reçu sa place, ou un autre invité l'a vue éliminée pendant qu'elle était connectée | Sinon le kill est retiré, d'abord à l'équipe de l'hôte (`unconfirmed_kills`) |
| Un joueur qui quitte vivant n'est pas un kill | L'adversaire gagne par abandon (`forfeit_win`) |
| Un hôte qui quitte en cours de partie | Ce qui a été joué est payé d'après son dernier tableau ; ceux encore en jeu se partagent la meilleure place restante (`host_left`) |
| Abandon avant `minForfeitSeconds` (90 s) | Les points de placement du gagnant sont retenus |
| Un kill reçu moins de `minFirstKillSeconds` (5 s) après le largage | Partie contestée (`kill_before_landing`) |
| Un invité contredit le tableau de l'hôte | Partie contestée, sauf si au moins deux invités d'autres équipes confirment : l'objecteur est mis en minorité (`outvoted_witness`) |
| Adversaires sur le même réseau (empreinte salée de l'adresse, jamais l'adresse elle-même) | Signalé (`shared_network`), ou sans points si `sharedNetwork` vaut `void` |
| Contestations venant d'au moins 2 invités différents, ou 3 tableaux impossibles, en 7 jours | L'hôte perd l'hébergement automatiquement ; ses propres points sont retenus tant qu'il est bloqué |

Chaque rapport reçu est journalisé avec son heure d'arrivée (`lategame_report_log`), comme chaque départ
(`lategame_departures`). Les parties contestées ou à vérifier arrivent sur le Discord de modération.

```bash
sudo saturnfn-admin lategame
```

`lategame-match <partie>` montre tout ce qui a été reçu, `lategame-revert <partie>` reprend exactement les points
qu'une partie a donnés, `lategame-adjust <compte> <solo|duo> <points> [raison]` corrige la Hype à la main.

## Limites connues

- Le Mac host simule la partie. Un host modifié peut tricher pendant le match : ce qu'il fait réellement dans la
  simulation, les invités le voient aussi. Le VPS refuse ce que les invités ne confirment pas et retire l'hébergement
  après des contestations répétées, mais il ne peut pas empêcher la triche elle-même.
- Sans invité d'une autre équipe que l'hôte, une partie ne rapporte rien (`no_witness`).
- La détection de la mort d'un invité et le crédit du tueur n'ont pas encore été vus dans une vraie partie à deux Macs
  (ce Mac de 8 Go ne fait pas tourner deux clients).
- Les groupes du lobby ne restent ensemble que si chaque membre lance sa recherche : le matchmaking ne gère pas encore
  `partyPlayerIds`, le paramètre de groupe du client.
- Les points affichés en partie (placement +60/+30, élimination +20) sont ceux que l'hôte annonce ; les points
  classés restent calculés par le VPS.
- L'écran de chargement et le HUD de l'Arène dépendent de la bibliothèque du client (`NativeMacMatch.cpp`) : un client
  sans le moteur à jour garde l'affiche de tournoi et n'a pas de HUD de points.
