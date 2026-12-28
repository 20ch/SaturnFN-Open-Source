# Sécurité des connexions à l’hôte — 16 novembre 2026

Audit et corrections de la chaîne VPS → relais → launcher → moteur Mac. Les correctifs du commit `41b1b15` sont déployés sur le VPS et distribués dans le moteur `2026.11.16.181514-41b1b15` depuis le 16 novembre 2026.

## Constats et corrections

| Constat | Correction |
|---|---|
| Le lancement en ligne n’imposait aucune interface d’écoute au moteur Unreal. Le relais local ne suffisait donc pas à garantir que le port du jeu resterait inaccessible depuis le réseau. | `Tools/Lobby/launch.js` ajoute `-MULTIHOME=127.0.0.1` en ligne et exige un redémarrage des clients lancés sans cette protection. La liaison effective du vrai jeu reste à vérifier sur Mac. |
| L’adaptateur des invités automatiques acceptait aussi des adresses publiques ou LAN. | `Tools/Match/host.js` exige l’adresse exacte `127.0.0.1`, un port de relais explicite différent de 7777 et un identifiant de participant invité valide. L’essai direct du dépôt reste réservé au développement hors ligne. |
| Une variable de test pouvait désactiver le garde de connexion en ligne ; un échec d’installation du garde laissait le jeu continuer. | La variable `SATURNFN_DIRECT_JOIN` est retirée du lancement en ligne et ignorée par le module natif en ligne. Le démarrage est interrompu si le garde ne peut pas être installé, ou si un moteur de partie en ligne rencontre un exécutable dont l’UUID est inconnu. |
| Les pings/pongs du relais échappaient au compteur des paquets de jeu. Plusieurs invités pouvaient aussi multiplier le trafic reçu par l’hôte. | Toutes les trames sont comptées avant copie/réponse ; au plus 64 trames de contrôle par seconde. Le trafic est plafonné par émetteur et par destinataire à 8 000 paquets et 8 Mio par seconde. Le surplus agrégé est abandonné et les écritures en attente restent bornées. |
| Le matchmaking acceptait certaines trames WebSocket invalides et n’imposait pas de limite aux réponses répétées. | Refus des opcodes inconnus, bits réservés, longueurs non minimales et contrôles surdimensionnés ; limite de 128 trames et 256 Kio par seconde, avec contrôle du buffer de sortie. |
| Une cible HTTP/URL invalide pouvait faire sortir une exception du gestionnaire public. | Réponse HTTP 400 ou refus du WebSocket, sans laisser l’exception interrompre le service. Reproduction couverte par un test HTTP réel ; le comportement du proxy public n’a pas été testé. |
| La capacité du relais n’était pas directement liée à la validité actuelle de la session du launcher ; une révocation dépendait de la fermeture ultérieure du flux d’événements. | Le coordinateur impose une session encore authentifiée à l’ouverture et pour déclarer le relais prêt. Les émetteurs et destinataires sont revérifiés pendant le trafic, avec un cache d’une seconde au maximum. Un relais inactif est revérifié toutes les 20 secondes. |

## Protections existantes vérifiées

- Transport externe chiffré en `wss:` ; `ws:` accepté seulement en boucle locale par le launcher.
- Accès au relais aléatoire, propre à la réservation et consommé à la première connexion ; révocation au départ du participant ou de la partie.
- Un invité peut envoyer uniquement sous son propre numéro, vers l’hôte de sa partie. Il ne peut pas choisir une destination Internet ou un participant d’une autre partie.
- Sur le Mac hôte, chaque invité utilise un socket UDP local distinct, connecté au port du jeu. Les invités reçoivent uniquement leurs réponses.
- Les clés de connexion de jeu sont propres aux participants ; seul l’hôte élu peut obtenir celles des invités de sa session active. La réélection les renouvelle.
- Le service HTTP est configuré pour écouter en boucle locale derrière Caddy ; les scripts de déploiement isolent le service et n’ouvrent pas le port de jeu 7777 sur le VPS.

## Vérifications exécutées

- `PATH=/opt/homebrew/bin:$PATH make -f Makefile.mac test-multiplayer` : **357 tests réussis**, dont 11 tests de sécurité du relais, après liaison du relais à la session du launcher.
- Tests des adaptateurs de lancement et de partie : **62 tests réussis**, dont refus des destinations publiques/LAN, d’un ancien client dépourvu de confinement réseau et d’un exécutable natif inconnu en mode partie en ligne.
- Dans `Launcher`, `npm test -- --run tests/match-relay.test.ts tests/match-agent.test.ts` : **29 tests réussis**. Les 5 tests de relais ont également été rejoués après l’ajout de la limite agrégée.
- `make -f Makefile.mac -j4 test-lobby test` : tests du lobby et tests natifs Mac réussis ; bibliothèque de redirection recompilée et signée localement.
- Test natif supplémentaire : un exécutable inconnu lancé en mode partie en ligne doit quitter avec le code 1 avant son entrée dans le jeu.

## Déploiement du 16 novembre 2026

- Commit `41b1b15` poussé sur `main`. Sur le VPS, les 357 tests du service et du relais ont réussi sous Node.js 24.22.3 avant installation ; les 15 tests du script de publication ont également réussi.
- Les trois fichiers `server.js`, `matchmaking.js` et `relay.js` ont été installés après vérification de leurs empreintes et une double vérification d’absence de jeu connecté, de file et de partie active. Le service est actif depuis **18:18:53 UTC**.
- Sauvegarde cohérente de la base, ancien code, manifeste précédent et configuration du service : `/var/backups/saturnfn/host-security-20261116T181848Z-41b1b15`. Le script d’installation prévoyait une restauration automatique du code précédent en cas d’échec du redémarrage.
- [Moteur publié](https://saturnfn.invalid/releases/engine-2026.11.16.181514-41b1b15-1fde6cb9031499a5.zip) : **993 031 octets**, SHA256 `1fde6cb9031499a5972b22b9b748d8d48f228abce6d07212ec52e3c7b9edc6c8`. Le manifeste a été remplacé atomiquement ; le launcher `1.3.0-arena.31` et les trois paks cosmétiques ont été conservés.
- Vérifications après installation : santé HTTPS 200 avec `game: true`, keychain anonyme 401, route interne 404, relais sans ticket 403, empreintes des trois fichiers du service conformes au commit, archive téléchargée complète et SHA256 conforme, réponse `Range` HTTP 206. Les scripts protégés extraits, les signatures natives et le refus natif d’un exécutable inconnu ont aussi été vérifiés dans l’archive produite.

## Validation et limites restantes

Les joueurs doivent fermer Fortnite, mettre à jour le moteur depuis le launcher puis relancer le jeu pour charger ces protections.

Une vraie partie entre deux Macs reste nécessaire : sur l’hôte, vérifier avec `lsof -nP -iUDP:7777` que le jeu écoute sur `127.0.0.1:7777`, puis vérifier la connexion des invités, le retour au lobby et les modes concernés. Une écoute `*:7777` ne validerait pas le confinement. Il faut aussi confirmer que le changement d’interface ne perturbe pas les sondes QoS du vrai client et mesurer les plafonds avec une partie chargée.

Cet audit ne certifie pas l’absence de faille. Le relais transmet des paquets au moteur propriétaire Fortnite/Unreal 13.40, dont tous les parseurs et RPC n’ont pas été audités ici. Un participant autorisé peut encore chercher à perturber la partie ; les plafonds bornent le trafic sans garantir sa disponibilité. Un DDoS volumétrique exige une protection en amont du VPS. L’hôte contrôle sa propre simulation et son propre ordinateur ; le relais ne transforme pas cet hôte en serveur de confiance.

## Références techniques

- [Epic : argument réseau MULTIHOME](https://dev.epicgames.com/documentation/en-us/unreal-engine/command-line-arguments?application_version=4.27).
- [RFC 6455 : trames et considérations de sécurité WebSocket](https://www.rfc-editor.org/rfc/rfc6455.html).
- [Node.js : un socket UDP connecté filtre son correspondant](https://nodejs.org/download/release/v24.20.0/docs/api/dgram.html).
