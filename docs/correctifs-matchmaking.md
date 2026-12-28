# Correctifs du matchmaking — 21 octobre 2026

## Invité bloqué sur l’écran de chargement (23 octobre 2026)

Essai Duo du 23 octobre à 22 h 50 (Europe/Zurich) : l’hôte joue, l’invité reste
sur l’écran de chargement jusqu’à ce qu’il quitte, 3 minutes plus tard. Côté
hôte, tout semble réussi : `Join succeeded`, pawn créé, équipe 3, `PostLogin`.
Mais à la fermeture, la connexion de l’invité n’avait que **6 canaux**, contre
1 228 pour l’enregistrement de replay.

Dans le client Mac 13.40, `UNetDriver::TickFlush` (RVA `0x6c71790`, entrée 97 de
la vtable `IpNetDriver`) appelle encore `IsServer()` (entrée 111), puis ignore
le résultat : le bloc `WITH_SERVER_CODE` qui lançait `ServerReplicateActors` a
été retiré à la compilation, comme `UWorld::Listen`. L’hôte n’envoyait donc aucun
acteur aux invités ; seuls les objets visés par un RPC (contrôleur, pawn)
ouvraient un canal. Or le jeu de l’invité garde l’écran de chargement tant que
toutes les fondations de bâtiments ne lui sont pas répliquées
(`Waiting for building foundations to be replicated`, fonction `0x39cbc60`).

`NativeMacMatch.cpp` remplace désormais, dans `Listen`, l’entrée `TickFlush` de
la vtable (`MacServerReplication.h`) : pour le `GameNetDriver` serveur qui a au
moins un invité, elle appelle `UReplicationGraph::ServerReplicateActors`
(entrée 94, `0x1a1cc10`, qui commence par `++NetDriver->ReplicationFrame`), puis
le `TickFlush` d’origine qui envoie les paquets. La redirection n’est posée que
si les deux adresses sont celles vérifiées.

Essai Solo sur ce Mac avec une variante qui réplique même sans invité :
`ReplicationFrame` passe de 0 à 1 au premier appel (il n’avait jamais tourné),
puis environ 0,03 à 0,06 ms par image, au plus 1 ms, partie et bots normaux.
`ServerUpdateLevelVisibility`, `ServerNotifyLoadedWorld`,
`ServerSetClientHasFinishedLoading` et `ServerReadyToStartMatch` ont un vrai
corps dans ce binaire. Une partie à deux Macs reste nécessaire pour confirmer
que l’invité quitte l’écran de chargement.

## Host arrêté au démarrage (« Installing listen server hooks »)

Les essais Duo du 21 octobre à 19 h 19 et 19 h 20 (Europe/Zurich) n’atteignent
même pas le chargement de la carte. Le launcher affiche « Le host s’est arrêté (1) »,
le VPS annule la partie (« Le relais réseau de la partie a été coupé ») et
`match-host.log` contient :

```
Remote code arena is outside relative branch range of the game image
Code arena is not within branch range of 0x10616D5F0
The server failed to start during stage Installing listen server hooks
```

Le correctif des réservations ci-dessous posait ses deux crochets
(`HasReservation` 0x35bd5f0 et `VerifyAuth` 0x35bdb40) avec un saut relatif
de ±2 Go. Sous Rosetta, la zone de code du host se trouve souvent plus loin
de l’image du jeu : tous les autres crochets Mac passent donc par des pointeurs
de données ou des sauts absolus. Le moteur publié échouait ainsi dans chaque
mode, Solo compris, puisque le coordinateur envoie toujours une réservation.

Le module chargé par le client (`NativeMacMatch.cpp`) reroute désormais ces deux
fonctions au lancement, avant la traduction Rosetta : saut absolu vers un thunk
`jmp *slot(%rip)`, dont le pointeur exécute par défaut une copie exacte du
prologue d’origine puis reprend la fonction native. Le host vérifie ce chemin
(`FortSessionAdmission::FindRoutedSlot`) puis pose des crochets sur pointeur,
sans contrainte de distance. Un client lancé avec un ancien module est refusé
avec un message demandant de quitter Fortnite et de relancer *Jouer*.

Validation du 22 octobre : tests natifs (dont le décodage du thunk et le refus
d’un pointeur laissé par un ancien host), 142 tests multijoueurs, 16 + 10 tests
du host et des parties, 293 tests launcher. Essai réel sur ce Mac avec un host
Duo réservé : le host installe les réservations, charge Apollo et le joueur du
host passe `PostLogin` sans le `Validation Failure: Aucune réservation dans le jeu`
observé la veille. L’admission d’un invité sur un second Mac reste à vérifier.

## « Aucune réservation dans le jeu » après la connexion de l’invité

L’essai Duo du 21 octobre à 18 h 42 (Europe/Zurich) passe le chiffrement :
l’hôte accepte la connexion, lit la clé de l’invité et atteint `PostLogin`.
Le journal indique ensuite `Validation Failure: Aucune réservation dans le jeu.`,
puis `KickPlayer`, avant même le message `Join succeeded`. Le joueur local de
l’hôte rencontre aussi cette validation. Ce refus est distinct du problème de
clé décrit plus bas.

Le `FortGameSession` du client Mac cherche la réservation dans les beacons Epic.
La réservation collective de SaturnFN ne remplissait pas ces beacons. Le moteur
reçoit désormais les identifiants des comptes réservés par le coordinateur et
remplace uniquement cette recherche de réservation pour sa session Apollo.
La liste est renouvelée lors d’une réélection et exclut les participants partis.
Les autres contrôles d’identité et les expulsions natives sont conservés ;
l’admission ne repose pas sur une désactivation globale de `KickPlayer` ou sur
le paramètre `NoAuth`.

Le lecteur d’identité utilise l’identifiant MCP complet de 32 caractères,
avec vérification du type et de la validité natifs. Les crochets sont installés
avant le voyage du joueur local, contrôlent le UUID et les octets du build et
ne s’appliquent qu’au `GameSession` d’autorité du monde Apollo. Le contrôle
de ticket adossé aux beacons Epic utilise la même autorisation SaturnFN ;
la validation native restante continue ensuite. Les appels natifs imbriqués
pendant un traitement du host conservent leur comportement d’origine pour
éviter une attente récursive.

Le même essai révèle des opérations MCP manquantes : deux `POST /players`,
un `POST /start`, un `POST /stop` et 341 `POST /heartbeat` refusés avec HTTP 400.
Ces opérations sont maintenant reconnues pour la session courante, avec le
jeton de jeu de l’hôte élu. L’enregistrement ne peut ajouter que les comptes
réservés auxquels la session a déjà été remise. Un signal HTTP `start` ne
remplace pas le signal natif de préparation et ne débloque pas le démarrage Arène.

Ce correctif nécessite une mise à jour du service **et du moteur des joueurs**.
Les launchers existants savent télécharger une nouvelle version du moteur
avant *Jouer*. Le test automatisé et la compilation doivent être complétés par
un nouvel essai Fortnite sur deux Macs.

Validation locale : compilation Intel et signature réussies, 142 tests backend,
24 tests de lancement, 16 tests de l’adaptateur et tests de runtime C++ réussis.
Les tests vérifient notamment le rejet des comptes hors réservation, les
réaffectations, la lecture mémoire de l’identifiant, l’ordre des arguments ABI,
le nettoyage des chaînes Unreal et le format JSON réellement lu par le client
pour `RegisterPlayers`.

Le moteur protégé `2026.10.21.170226-a01014a` est préparé, avec SHA256
`fd89ab3b28b187f1c326258c2ca503f62d0697d9b72bc33b086b25ebe03f7227`.
Après autorisation explicite, les trois fichiers du service (`game.js`,
`matchmaking.js`, `match-config.js`) sont installés le **21 octobre 2026 à
19 h 05 (Europe/Zurich)**. Une sauvegarde SQLite avec intégrité vérifiée,
l’ancien code et le manifeste sont conservés dans
`/var/backups/saturnfn/reservation-admission-20261021T170507Z`.
Les dépendances serveur non modifiées correspondent aux sources testées.
SaturnFN et Caddy sont actifs ; le service HTTPS annonce `game: true`.
Le moteur corrigé est publié atomiquement dans le manifeste officiel, avec
le launcher 1.3.0-arena.4 conservé. Les deux joueurs doivent quitter Fortnite
et relancer SaturnFN pour télécharger ce moteur avant leur nouvelle partie.
Le manifeste public, le SHA256 et les 545 619 octets du ZIP téléchargé en HTTPS,
ainsi que la réponse `Range` HTTP 206, sont vérifiés après publication.

Le launcher complet **1.3.0-arena.5** est ensuite publié sur ce même VPS à
**19 h 14 (Europe/Zurich)**, en ZIP et DMG universels, avec exactement ce moteur
embarqué. Les 293 tests launcher, 14 tests de publication, le contrôle TypeScript
et l’extraction du ZIP final dans Electron réussissent. Le manifeste officiel
propose cette version ; les deux téléchargements HTTPS et leurs réponses
`Range` HTTP 206 sont vérifiés. Voir les [liens de téléchargement](../Launcher/README.md#publier).

## Invité renvoyé au lobby après le chargement de l’hôte

L’essai Solo du 21 octobre à 00 h 37 (Europe/Zurich) atteint bien le relais UDP :
le journal de l’hôte contient `NotifyAcceptedConnection`, puis
`OnQueryEncryptionKeyForUniqueIdComplete` avec un HTTP 403 et
`encryption failure [NoKey]`. Le relais coupé apparaît ensuite, après le refus
de la connexion par Fortnite.

Pendant le handshake chiffré, le client de l’invité lit sa clé de session avec
son propre jeton de jeu. L’hôte doit ensuite lire **la clé de cet invité**, avec
le jeton de jeu de l’hôte. La route interdisait toute lecture pour un autre compte,
y compris cette vérification nécessaire entre les participants de la même partie.

Le coordinateur autorise désormais l’hôte élu à vérifier un invité de sa session
collective actuelle, seulement après la remise de session à cet invité. Les autres
invités, les comptes extérieurs, les participants partis et les anciennes
affectations restent refusés. Les jetons de launcher ne donnent pas accès à cette
route. La réponse conserve l’identifiant du joueur dont la clé est demandée.

L’ancienne valeur `key: "none"` était aussi impropre au chiffrement : sa lecture
Base64 ne donne que trois octets. Chaque réservation reçoit maintenant une clé
aléatoire de 32 octets, transmise en Base64, stable pour les lectures du joueur
et de son hôte. Une réélection pendant la préparation renouvelle les clés avec
les affectations et les capacités de relais. Elles ne sont pas journalisées.

Les tests HTTP reproduisent la lecture de la clé de l’invité par l’hôte après
la jonction et vérifient les refus hors session. Les tests du coordinateur
couvrent la rotation à la réélection. La reproduction avec l’ancien code échoue
sur la clé de trois octets et sur le refus 403 de la lecture par l’hôte ; les
**142 tests multijoueurs réussissent sur le VPS Linux** avec le correctif.

Le correctif des deux fichiers du service (`game.js`, `matchmaking.js`) est
installé le **21 octobre 2026 à 05 h 08 (Europe/Zurich)**. L’ancien code et une
sauvegarde SQLite vérifiée sont conservés dans
`/var/backups/saturnfn/guest-handshake-20261021T030851Z`. Le service est actif,
son état HTTPS annonce `game: true` et les empreintes des fichiers installés
correspondent aux sources testées. Aucune mise à jour du launcher ou du moteur
n’est nécessaire. La validation dans Fortnite nécessite encore une nouvelle
partie sur deux Macs.

## Tentatives antérieures

Les tentatives Solo/Duo du 20 octobre ont renvoyé `ServiceReturnedError` avant
toute lecture de session de jeu. Les demandes Arène ont reçu un HTTP 400
indiquant à tort que le client Mac 13.40 n'était pas le bon build. Le VPS était
actif, sans redémarrage automatique ni pression mémoire constatée.

## Message de maintien de connexion

Le client Fortnite 13.40 contient un maintien de connexion applicatif toutes les
30 secondes : il envoie le texte `ping` et attend `pong`. Les libellés de journal
`PING -->` et `PONG <--` sont en majuscules, mais les textes réellement échangés
sont en minuscules, ce que confirme le binaire Mac 13.40. Le serveur essayait de
lire chaque message texte comme du JSON, puis détruisait la connexion sur cette
erreur de lecture. Cette coupure coïncidait avec la fenêtre collective de 30
secondes et pouvait annuler la préparation avant le démarrage de l'hôte natif.

Le service répond désormais `pong` au texte exact `ping` ; il accepte aussi
`PING` et répond alors `PONG` pour les adaptateurs compatibles. Il conserve le
traitement des commandes JSON et des trames de contrôle WebSocket. Les tests
couvrent les messages fragmentés entre plusieurs lectures TCP, leur répétition,
et la survie de la file puis de l'affectation.

## Négociation de session

Après `SessionAssignment` et `Play`, le service ferme maintenant la connexion
WebSocket avec le code normal `1000` et le motif `service.success.0`. Il n'attend
plus le signal natif `running`, qui nécessite déjà le voyage du client. Le
transfert est marqué avant la fermeture pour que celle-ci n'annule pas la partie.
Les invités restent en attente jusqu'au signal natif prévu par leur mode.

Les tests vérifient les véritables trames et l'événement de fermeture d'un client
WebSocket, puis la lecture et la jonction de session avant `running`. Ils couvrent
également la compatibilité des anciens launchers, la réélection et les barrières
Arène. Une partie complète entre deux vrais Macs reste un essai distinct.

## Build Arène

Le premier champ de `bucketId` est l'identifiant de compatibilité réseau Unreal,
pas nécessairement le changelist `14190742`. Le service vérifie la version Mac
13.40 via le `User-Agent` Fortnite et conserve l'identifiant réseau d'origine
pour regrouper les joueurs et décrire les sessions. Les tests refusent une version
explicitement différente et acceptent un identifiant réseau opaque pour le client
attendu. Un identifiant fourni par un client ne constitue pas une attestation de
l'intégrité de son exécutable.

## Launchers et diagnostic

Un deuxième launcher du même compte ne reçoit plus, dans `hello`, l'ordre de
terminer le travail appartenant à une connexion encore active. Une vraie
reconnexion conserve le nettoyage du travail précédent.

Les journaux VPS indiquent le mode, le rôle et les étapes natives acceptées.
Les erreurs sont limitées à une ligne et expurgées des URL, identifiants longs et
chemins absolus. Le launcher indique aussi les annulations actives et une sortie
silencieuse du moteur avant sa préparation.

Le premier déploiement correctif a conservé une sauvegarde SQLite vérifiée et
l'ancien code dans `/var/backups/saturnfn/matchfix-20261020T215805Z`. Les mises à
jour suivantes conservent à leur tour le code, le manifeste et la base avant de
redémarrer le service.
