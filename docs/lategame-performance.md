# Diagnostic des performances LateGame — 12 novembre 2026

## Mesure de référence

Partie LateGame Solo à trois joueurs, de **21:27:07 à 21:29:26, Europe/Zurich**.
Les timestamps du client Fortnite sont en UTC, soit une heure de moins ce jour-là.

Sources :

- `~/Library/Application Support/SaturnFN/engine/Saved/Lobby/match-host.log` : moteur de l'installation réellement lancée.
- `~/Library/Logs/FortniteGame/FortniteGame.log` : client de la même partie.
- `~/Library/Logs/FortniteGame/FortniteGame-backup-2026.11.12-20.18.58.log` : session précédente pour les mises à jour MCP refusées.

`Saved/Logs/FortExternalServer.log` dans le dépôt correspond à une partie BR Solo. Ses pics de population de
plusieurs secondes ne mesurent pas cette partie LateGame.

| Travail mesuré | Résultat avant correctifs |
| --- | --- |
| Host en régime stable | Moyenne 2–4 ms ; p95 9–10 ms |
| Initialisation du host | Pic de 523 ms, dont HarvestHooks 232 ms et LootHooks 168 ms |
| Largage | Pic de 715 ms, dont Phase 701 ms |
| Élimination | Pic de 243 ms, dont Eliminations 199 ms et PawnDeaths 34 ms |
| Client pendant les 139 s avant le retour lobby | 75 hitches GameThread ; 15 ≥250 ms, 5 ≥500 ms ; maximum 918 ms |
| Spectateur après élimination | 38 échecs en 7,3 s, avec répétition des commandes caméra/état |
| Session précédente, mises à jour MCP FULL | 683 échecs en 33,738 s, environ 20,2/s |

Le résumé du moteur donne 54 FPS et 42,8 hitches/min ; il englobe aussi le retour lobby. Les 75 hitches ci-dessus
excluent ce retour et ne constituent pas un pourcentage de toutes les images : ce sont les événements que le
détecteur du moteur a journalisés.

## Attribution des grosses saccades

Les scopes du client montrent des attentes de tâches et du streaming de ressources : un hitch de 832 ms contient
environ 639 ms d'attente de tâches ; un autre de 628 ms contient 599 ms de mise à jour du streaming, dont 593 ms
d'attente de terminaison. Particules, audio et génération des commandes de dessin apparaissent aussi dans ces
captures. Le faible coût régulier du host ne suffit donc pas à expliquer les saccades du client.

L'intervalle de collecte des objets est déjà de 600 s dans cette partie. Une collecte de 336 ms suit le largage.
La rafale de collectes de 172–800 ms à 21:29:30–32 intervient après le lancement du retour lobby et doit rester
distincte des saccades de combat.

181 nouveaux pipelines graphiques sont journalisés, dont 154 dans les dix premières secondes. Seulement 10 des
75 hitches GameThread sont à ±250 ms d'un nouveau pipeline. Le cache Metal est déjà préservé (`-skippsoclear`) ;
la désactivation de la précompilation par masque est volontaire pour éviter de compiler environ 12 000 pipelines
pendant la partie sur ce Mac de 8 Go. Ces observations ne justifient pas d'inverser ce réglage.

Aucune erreur explicite d'épuisement mémoire ni de saturation du pool de streaming n'apparaît pendant cette partie.
La mémoire physique disponible indiquée est d'environ 1–1,5 Go ; cela n'exclut pas les attentes de ressources.

## Correctifs

- Le passage en spectateur d'un invité reconnaît la réussite de sa RPC fiable sans attendre que l'état du client
  distant change aussi sur le Mac du host. Une cible inchangée ne redéclenche plus toute la transition. Les échecs
  réessaient une fois par seconde, avec avertissements espacés ; les changements d'effectif restent immédiats.
- Les définitions des objets du loadout sont préchargées pendant la préparation de la partie. Au largage, seules
  les définitions encore manquantes sont retentées. Leur référence faible est revérifiée avant réutilisation et
  attribution : une collecte mémoire pendant l'attente ne laisse pas d'adresse périmée. Le spawn et l'attribution
  des objets restent à mesurer.
- Les mises à jour MCP ordinaires (`PUT /fortnite/api/matchmaking/session/:id`) et complètes (`POST` sur la même
  route) renvoient désormais le JSON attendu par le client pour l'hôte élu d'une session active. Une réponse vide
  204 ne suffit pas : le client exige un objet JSON avant de marquer sa tâche réussie. Le contenu envoyé ne
  modifie ni la destination, ni l'effectif, ni la disponibilité native.
- Après fermeture d'une session partagée, son ancien hôte peut terminer ces seules tâches de mise à jour pendant
  120 secondes grâce à un petit instantané borné à 256 sessions. Cet accusé de réception ne recrée aucune partie,
  ne contient aucune adresse ni clé et ne prolonge pas son expiration. Les anciennes routes de recherche,
  connexion, heartbeat et clés restent fermées. C'est le chemin de récupération que le client répétait environ
  vingt fois par seconde après son erreur 404 ; la baisse réelle doit encore être vérifiée en jeu.
- Le tableau des points n'est sérialisé que lorsqu'il change, avec la limite de deux secondes existante et un
  envoi final immédiat. L'observateur invité lit chaque entrée d'inventaire une fois par échantillon.
- Les journaux du host séparent désormais les étapes spectateur, kill feed, LateGame et population. Les opérations
  de connexion et de largage ont aussi leurs sous-étapes. La bibliothèque native donne toutes les quinze secondes
  le coût moyen/maximal de la réplication et du flush réseau, ainsi que le nombre d'images où leur somme dépasse
  16 ms. Ces mesures couvrent du travail interne à Fortnite absent du chronométrage du host externe.

## Vérifier la prochaine partie

Utiliser le moteur recompilé via `npm --prefix Launcher run dev:repo`, ou distribuer une nouvelle archive du moteur.
L'application installée charge les binaires de son dossier `engine` ; compiler le dépôt ne remplace pas ces fichiers.
Le correctif MCP du service multijoueur nécessite aussi le déploiement des sources serveur.

Comparer une vraie partie LateGame avec invités, en séparant chargement, largage, combat, spectateur et retour lobby :

1. Vérifier l'absence de répétition `could not enter spectating` pour une cible inchangée.
2. Vérifier les réponses aux mises à jour MCP et leur fréquence, notamment après fermeture d'une session.
3. Comparer les pics `Player join`, `LateGame drop`, `Spectating`, `PawnDeaths` et les résumés `Native network`.
4. Recompter les hitches du client avant le retour lobby, et comparer FPS et temps CPU/GPU sur la même plage.

Les tests et la compilation valident le comportement des correctifs. Aucun gain FPS après modification n'est
annoncé avant cette nouvelle mesure en jeu.

## Validation effectuée

- **230 tests JavaScript réussis**, dont matchmaking, LateGame, Arène, lifecycle HTTP/WebSocket, réélection de
  l'hôte, 700 accusés de réception terminaux, expiration et limite du cache.
- `make -f Makefile.mac -j4 all test` : compilation du host et tests C++ réussis, y compris cadence spectateur,
  cadence des tableaux et invalidation d'un objet préchargé dont l'adresse est réutilisée après collecte.
- Bibliothèque `LocalServiceRedirect.dylib` recompilée ; signatures du host et de la bibliothèque vérifiées.
- Archive du moteur préparée : `Launcher/dist-engine/engine-2026.11.12.204254-6d18c17.zip`. Contenu minimal protégé,
  sans sources ni clés, contrôlé par le script de packaging. Aucun déploiement dans l'application installée ni
  sur le VPS n'a été effectué.

## 14 novembre 2026 — joueurs saccadés et emotes au ralenti

Ce Mac n'a fait qu'héberger : les joueurs saccadés et les emotes lentes sont les invités vus par le host.

- Sur le host, `ACharacter::PossessedBy` réserve l'animation d'un invité aux mouvements qu'il envoie
  (`bOnlyAllowAutonomousTickPose`). Les maillages des joueurs sont des `FortPooledSkelMeshComponent`
  (sous-classe de `SkeletalMeshComponentBudgeted`, vérifié en partie). Sur un maillage budgété, `TickPose` n'avance
  que les images choisies par l'allocateur d'animation et du temps de l'allocateur, pas de celui du mouvement :
  le temps des mouvements arrivés sur une image sautée est perdu, d'où les emotes au ralenti et la marche par à-coups.
  Le host retire maintenant chaque maillage d'invité du budget et de l'URO (`FortGuestSmoothing::ApplyAnimation`,
  au spawn puis toutes les 5 s dans les lignes `[Guests]` : « animated by its moves »).
- Le mode Performance fixait `a.Budget.BudgetMs` à 1,0 ms (Fortnite : 1,5 ms). Sous Rosetta l'allocateur sautait
  la plupart des images d'animation des autres joueurs, pour tout le monde. Retiré : 22 réglages au lieu de 23,
  budget 1,5 ms vérifié dans le log client.
- Départ LateGame, partie solo de test : `Arena start held the game thread 340 ms: SuppressAI=3 StartMatch=337`,
  puis largage 288 ms. Le `StartMatch` natif de Fortnite prend l'essentiel ; le scan des spawners MANG n'est plus
  fait en LateGame (même règle que le tick).
- Chaque accolade XP du joueur local coûte 41–77 ms au host (`HighPrioXPEvent` + `OnXpUpdated`, travail de
  l'interface du jeu). Non corrigé.

À vérifier dans une vraie partie avec invités : les emotes et la marche des invités vus par le host.

## 14 décembre 2026 — LateGame Solo et Duo sur serveur dédié

Le 13 décembre entre 22 h 44 et 23 h 03 UTC, les cinq bilans de partie Solo du client Mac donnent
69,7, 72,1, 77,4, 86,2 et 89,6 FPS en moyenne. Ce sont les valeurs avant modification.
Sur les huit alertes du détecteur de blocage du thread de jeu entre le chargement d’Apollo et ces bilans,
sept incluent une attente `STAT_MetalMakeDrawableTime` d’environ une seconde. Certaines arrivent après la victoire.
Le journal ne permet pas d’en attribuer la cause au réseau ni de conclure que ces attentes ont disparu.

À chaque chargement, les sections graphiques de qualité faible remettaient la distance de vue et la densité
de végétation à 1, le bloom à 4 et les effets de lumière à 1. Pendant l’échauffement Solo ou Duo, le client
rétablit les cinq valeurs demandées au démarrage par le mode Potato (anciennement Performance) si leur groupe est toujours sur
Faible et si leur priorité le permet. Le journal du client indique le nombre de réglages rétablis dans
`LateGame warmup restored`. La résolution reste celle du joueur.

Le serveur répartit la maintenance des joueurs sur plusieurs images. Il traite au plus quatre entrées par
image et vérifie après chacune si 2 ms se sont écoulées. Une opération peut dépasser ce délai. Le largage
et les inventaires passent en premier. En LateGame dédié, le suivi des morts utilise les personnages déjà
parcourus au lieu de rechercher tous les personnages de la carte chaque seconde.

Les tests simulant 50 spectateurs et 50 survivants comptent 50 lectures de candidats par rafraîchissement,
contre 2 500 auparavant en Solo. Le choix du coéquipier garde la priorité en Duo. Pour retirer le premier
joueur d’une liste de 100, le test natif vérifie deux lectures et deux écritures, contre 103 lectures et
101 écritures dans la boucle précédente. Sur ce Mac, sur 300 retraits par version dans le processus de test
x86_64, les médianes étaient de 614,4 µs avant et 6,2 µs après. Cette mesure porte uniquement sur le tableau.

Pour mesurer l’effet en partie, comparer à effectif et réglages identiques les bilans `Athena Client`,
les pics `PingRTT` et `MaxPing`, les alertes Metal et les fenêtres `Native network` du serveur. Séparer
l’échauffement, le combat et le retour au lobby. Vérifier aussi le butin après une élimination rapide
et le passage en spectateur après une mise à terre suivie d’une élimination en Duo.
