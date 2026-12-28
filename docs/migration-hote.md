# Migration de l'hôte d'une partie SaturnFN

État au 20 octobre 2026. Ce document distingue la réélection pendant la préparation,
ajoutée au coordinateur, de la reprise d'une partie déjà simulée, qui reste à
implémenter et à vérifier avec plusieurs vrais clients Fortnite.

**Exigence utilisateur confirmée : reprendre exactement la même partie.**
Une nouvelle manche, même avec les mêmes participants et le même identifiant,
ne satisfait pas cette demande et ne constitue pas un repli acceptable présenté
comme une migration réussie.

## Ce que permet le code actuel

Le VPS choisit l'hôte à partir des mesures récentes de latence, de variation,
du nombre de cœurs et de la mémoire. Le score reste une estimation : il ne mesure
pas encore la charge en jeu, le débit montant ou les pertes réseau.

La réélection de préparation dans `Server/Multiplayer/matchmaking.js` réutilise ce
classement si l'hôte disparaît **avant le signal natif `running`**. Le coordinateur
retire le participant perdu, révoque les anciens relais, choisit parmi les
participants encore joignables et relance leur préparation avec de nouveaux
identifiants de travail et de nouvelles capacités de relais. Les anciens rapports
de lancement ne doivent plus affecter cette tentative. Les invités n'ont pas
encore reçu l'autorisation de rejoindre un monde simulé.

Cette réaffectation est réservée aux launchers annonçant
`X-SaturnFN-Host-Reassignment: 1` sur leur flux d'événements. Ceux-ci sérialisent
l'arrêt de l'ancien moteur et le démarrage du suivant, y compris après une
reconnexion du flux. Les invités sans cette capacité quittent la réservation ;
ils ne sont pas promus ni relancés avec un protocole qu'ils ne savent pas gérer.
Cette capacité concerne uniquement la préparation, pas la restauration native.

Cette frontière est volontairement plus stricte que le départ du bus : dès que
l'hôte a annoncé `running`, même pendant l'échauffement, la reprise exige un état
de partie. Le départ de cet hôte termine encore la session partagée. Changer
seulement le propriétaire de la session ou la destination du relais ne transfère
aucune simulation native.

Le service et le launcher **1.2.6 sont déployés le 20 octobre 2026**, avec le moteur
`2026.10.19.190838-6115688` conservé. Les 88 tests backend ont réussi sur le VPS
Linux avant installation ; le service HTTPS, le XMPP STARTTLS, le QoS et les
empreintes des deux fichiers installés ont été contrôlés. La distribution du
launcher a passé 18 tests ciblés, le typecheck et l'extraction du ZIP dans Electron
44.8.0 (identité, ressources, signature, Intel et Apple Silicon). Le manifeste et
les téléchargements HTTPS ont été vérifiés après publication. Cela ne constitue
pas un essai de réélection avec plusieurs vrais clients Fortnite.

## Pourquoi le moteur ne peut pas encore reprendre une partie

- `Tools/Match/host.js` ne démarre aucun moteur natif chez un invité : il annonce
  sa préparation puis surveille le processus du jeu.
- `FGameServerHost::WaitForLobbyTravel()` ignore un monde déjà chargé sur Apollo.
  Ce chemin attend le voyage initial depuis le lobby.
- Le remplacement de `UWorld::Listen` dans `Tools/Match/NativeMacMatch.cpp` refuse
  un monde qui possède déjà un NetDriver, comme celui d'un invité connecté.
- `FFortAthenaMatch::TravelToAthena()` exécute `open Apollo_Terrain?listen` ;
  `PrepareMatch()` configure ensuite une nouvelle partie et son échauffement.
- Aucun chemin ne capture et ne restaure l'état complet de la partie, le cache
  des identifiants réseau, les canaux des connexions ou la propriété des acteurs.

Une nouvelle carte suivie d'une reconnexion peut servir de base à une restauration.
Sans restauration, elle recommence une manche. La copie répliquée chez un invité
ne remplace pas un checkpoint : elle ne contient pas tous les acteurs, les
inventaires privés et les états réservés à l'autorité.

## Résultat visé

Après la perte de l'hôte, les participants restants voient une interruption de
reconnexion. Le VPS élit un successeur compatible, lui transmet le dernier
checkpoint complet validé, puis reconnecte les autres joueurs lorsque le nouveau
monde est restauré. La partie conserve son identité et les progrès contenus dans
ce checkpoint : joueurs, équipes, éliminations, monde et phase de jeu.

La première version doit assumer un retour en arrière borné au dernier checkpoint
accepté. Elle ne promet pas la dernière image jouée : une extinction peut perdre
les actions postérieures au dernier envoi confirmé. La garantie doit annoncer la
fraîcheur réellement obtenue, mesurée pendant les essais. Une reprise sans ce
retour en arrière demanderait en plus un journal d'événements autoritaires envoyé
et confirmé assez tôt pour couvrir ces actions.

Pour un départ normal, l'objectif est plus strict : intercepter la demande de
départ avant que le monde et ses connexions soient détruits, geler la simulation,
capturer un checkpoint final puis attendre sa confirmation par le VPS avant la
cession. La restauration doit reprendre cet état gelé. Détecter après coup que le
client a quitté Apollo ne permet plus cette garantie. Un crash, une fermeture
forcée ou une coupure avant confirmation utilise seulement le dernier checkpoint
confirmé, avec le retour en arrière explicitement annoncé et mesuré. Si la
politique retenue exige aussi zéro retour en arrière après crash, les snapshots
périodiques seuls sont insuffisants et la fonction ne doit pas être annoncée
conforme à cette exigence.

## Identités et autorité

Chaque partie garde un `matchId` stable et une génération d'autorité croissante
(`authorityEpoch`) décidée uniquement par le VPS. Chaque tentative de démarrage a
un identifiant distinct. L'hôte et ses messages sont liés à son compte, à la partie
et à cette génération ; les capacités de relais sont renouvelées lors du transfert.

L'admission native doit rattacher chaque connexion à une réservation de compte
authentifiée par un ticket bref, à usage unique. Un nom affiché, un numéro de
socket ou une adresse de contrôleur ne suffit pas. Le joueur récupère ainsi son
personnage et son équipe après reconnexion, même s'il devient lui-même l'hôte.

Les checkpoints transportent des identifiants logiques stables pour les joueurs,
acteurs dynamiques et objets d'inventaire. Les objets statiques de la carte sont
identifiés par build, niveau et chemin d'objet. Les classes et définitions d'objets
sont référencées par des chemins d'assets autorisés. Aucune adresse mémoire, aucun
handle de processus ni commande de console libre ne doit traverser ce protocole.

Il faut distinguer les `ItemGuid` des entrées d'inventaire et les NetGUID des objets
réseau. Le dépôt sait lire les premiers ; il ne sait pas exporter/importer les
seconds, leur `PackageMap` ni leurs canaux. La stratégie initiale proposée crée un
nouveau monde et de nouvelles connexions : elle attribue de nouvelles identités
réseau natives et résout les références grâce aux identifiants logiques du
checkpoint. Réutiliser les anciens paquets UDP après transfert serait incorrect.

Le changement de génération doit couper les anciens transports et refuser leurs
messages, checkpoints et récompenses. Un ancien hôte qui revient ne reprend pas
l'autorité. Les membres se reconnectent à la génération confirmée par le VPS ;
aucune décision autonome des launchers ne crée un second hôte accepté.

## Contenu du checkpoint

Le schéma ci-dessous est une proposition de contrat à développer, pas un format
déjà compris par le moteur. « Minimal » signifie ici le minimum pour reprendre
les domaines de jeu annoncés ; il ne suffit pas de sauvegarder les coordonnées et
les armes des joueurs.

| Domaine | Données à capturer et restaurer |
|---|---|
| Enveloppe | Version du schéma, build et UUID natif, `matchId`, génération, séquence monotone, tick logique, date de capture, empreinte et taille ; référence à la configuration native de départ. |
| Horloges et phase | Temps logique de partie, phase, temps restant des transitions, échauffement ou vol en cours, chronomètres d'élimination/fin de partie ; conversion des délais vers l'horloge du nouveau monde. |
| Aléatoire | État des générateurs utilisés pour loot, population, zone et IA, ainsi que les tirages déjà réalisés ; aucun nouveau tirage ne doit remplacer un résultat sauvegardé. |
| Joueurs | Compte réservé, identifiant logique, équipe et escouade, connecté/absent/spectateur/éliminé, position, rotation, vitesse, déplacement/planeur, vie/bouclier et maxima, DBNO, délais de réanimation, kills, place et cible de spectateur. |
| Inventaires | Identifiant logique de chaque pile/arme, chemin de définition, quantité, niveau et attributs nécessaires, munitions chargées et en réserve, matériaux, ordre des slots, arme équipée et lien entre entrée et arme native. |
| Capacités | États persistants des effets, durées restantes, rechargement, consommation et interactions en cours ; traitement explicite des états supportés, sans rejouer deux fois un effet ou une dépense. |
| Zone native | Phase du GameMode, acteur `SafeZoneIndicator`, centres/rayons précédent, courant et cible, délais de maintien et de rétrécissement, paramètres de dégâts et horaires réajustés. |
| Carte | Niveaux concernés, objets statiques détruits ou modifiés, santé restante pertinente, portes/interrupteurs et autres états de gameplay persistants ; réapplication lors du chargement des niveaux. |
| Loot et conteneurs | Coffres et boîtes déjà fouillés, points de loot traités, pickups encore présents, leur contenu et position, propriétaire éventuel, état de déplacement utile ; suppression des apparitions initiales qui contrediraient le checkpoint. |
| Constructions | Identifiant logique, classe exacte après édition, transform, miroir, équipe/propriétaire, santé, niveau, état de construction, liens/supports nécessaires et édition en cours. |
| Véhicules | Identifiant et classe, transform/vitesse, santé, carburant, état de destruction, sièges et occupants, autres états nécessaires au type de véhicule ; résolution des occupants après création des joueurs. |
| IA et PNJ | Identifiant, rôle/équipe, équipement, santé, position, vivant/éliminé, état de vol ou de patrouille et liens utiles ; restauration des gestionnaires sans recréer les PNJ déjà éliminés. |
| Gestion de partie | Joueurs suivis, équipes vivantes/éliminées, population totale, résultat éventuel, états du bus et des ravitaillements, événements et compteurs déjà appliqués. |
| Récompenses | Références aux événements/compteurs durables déjà acceptés par le VPS, par compte et par partie ; la restauration du monde ne remet jamais le registre des paiements en arrière. |

La compatibilité doit être explicite : un checkpoint contenant une capacité ou un
acteur dont l'état nécessaire n'est pas encore restaurable ne doit pas être
annoncé comme reprenable. L'absence d'une catégorie ne peut pas signifier
silencieusement « repartir avec les valeurs par défaut ».

## Capture et transport à construire

La source est exclusivement le moteur de l'hôte autoritaire. Il capture un état
cohérent sur le thread du jeu, puis un travail hors de ce thread encode et
transmet les données au launcher et au VPS. La capture ne peut pas conserver de
pointeurs natifs à relire après que les acteurs ont changé ou disparu.

Un découpage sur plusieurs ticks exige une barrière cohérente et un journal des
modifications pendant la copie. Sinon, un objet ramassé pourrait apparaître à la
fois au sol et dans l'inventaire. Une première expérience de capture doit donc
mesurer le coût réel et démontrer cette cohérence avant de choisir entre copie
atomique courte et copie découpée avec journal.

Objectifs initiaux à mesurer, puis ajuster explicitement :

- Demander un checkpoint complet chaque seconde ; conserver le précédent accepté
  tant que son remplaçant n'a pas été entièrement reçu, validé et confirmé.
- Cibler un surcoût de capture au plus 2 ms par tick au 95e percentile. La limite
  totale et le mécanisme de capture cohérente doivent être vérifiés sur la carte
  chargée, avec constructions et population, avant activation.
- Refuser la reprise automatique si le dernier checkpoint confirmé a plus de
  3 secondes au moment de la détection. Le délai de détection s'ajoute au retour
  en arrière observé ; ces deux mesures doivent apparaître séparément dans les logs.
- Borner un snapshot initialement à 8 Mio encodés et 32 Mio après décompression,
  avec maximums d'éléments et de longueur par tableau/chaîne. Ces bornes sont des
  propositions de protocole, pas des limites actuelles de l'API HTTP.
- Garder au plus deux snapshots acceptés et un en cours, avec quotas par partie,
  par compte et globaux ; borner les buffers, la décompression et le débit d'envoi.
  Aucun dépassement ne doit tronquer le monde. Il rend le checkpoint inutilisable
  et doit empêcher d'annoncer la reprise comme disponible.

Le VPS accepte seulement un snapshot de l'hôte courant, de séquence supérieure,
compatible avec le build et complet selon son manifeste. Il vérifie format,
références, bornes et empreinte, puis conserve l'état avant d'envoyer un accusé de
réception. Un hash détecte un transfert corrompu ; il ne prouve pas qu'un Mac
joueur a simulé honnêtement. Ce modèle conserve la confiance déjà accordée à
l'hôte, sans prétendre fournir une autorité anti-triche sur le VPS.

Une perte du flux SSE seule ne prouve pas immédiatement la mort du jeu. La
détection doit combiner le bail d'autorité, les battements et l'état du relais,
avec une période de grâce bornée. L'expiration du bail rend l'ancienne génération
invalide avant de confirmer la nouvelle. La persistance des générations et du
dernier checkpoint est nécessaire si l'on veut aussi couvrir un redémarrage du
coordinateur ; ce cas doit être distinct d'un simple départ d'hôte.

## Restauration et reconnexion à construire

Pour le départ volontaire, ajouter d'abord un protocole de cession : le crochet
natif retient la demande de départ et gèle les décisions du monde ; l'hôte envoie
un snapshot final portant un marqueur de cession ; le VPS confirme sa réception
durable, choisit la nouvelle génération et ordonne la fermeture de l'ancienne.
Le délai est borné et son expiration ne peut pas être annoncée comme une cession
exacte réussie. La sortie locale, l'annulation de partie et la fermeture du
launcher doivent emprunter ce parcours tant qu'ils peuvent coopérer. Le
coordinateur traite ensuite explicitement le retrait du compte de l'ancien hôte
sans effacer les états des autres joueurs. Ce parcours est entièrement à ajouter.

1. Le coordinateur fige la participation et le checkpoint choisi, invalide
   l'ancienne génération et élit le meilleur candidat encore joignable, capable
   de restaurer ce schéma et ce build. Il garde une liste bornée de candidats.
2. Les launchers arrêtent leurs anciens adaptateurs avec `SIGTERM`, attendent la
   libération des crochets et ferment les relais précédents. Les invités ne
   continuent pas à envoyer des paquets d'une ancienne connexion au nouvel hôte.
3. Un mode natif de restauration, encore absent, recharge Apollo comme monde
   autoritaire et attend ses classes/niveaux nécessaires. Il suspend le lancement
   normal de l'échauffement, du loot, des bots et des spawners jusqu'à la fin de la
   restauration.
4. Le moteur réconcilie les objets statiques et recrée les acteurs dynamiques en
   deux passes : création avec identifiants logiques, puis résolution des liens,
   propriété, inventaires, équipes, sièges, supports et cibles. Il restaure les
   gestionnaires et les horaires à partir du temps logique du checkpoint.
5. Le candidat confirme `restored` seulement après contrôles du monde, de la zone,
   des comptes attendus et des compteurs. Il ne suffit pas de réutiliser `ready`
   ou `running`, qui décrivent aujourd'hui le démarrage d'une nouvelle partie.
6. Le VPS confirme la nouvelle génération et délivre des tickets de reconnexion
   et de nouveaux relais aux participants. Un chemin natif de reconnexion,
   encore absent, fait voyager chaque client vers son port de relais local et
   rattache sa nouvelle connexion à son personnage réservé.
7. Une barrière bornée attend les joueurs, puis reprend les horloges et les
   décisions natives. Les absents sont traités selon une règle définie, sans
   ressusciter les éliminés ni redonner l'équipement de départ aux reconnectés.
8. Si le candidat échoue ou dépasse son délai, il est clôturé avant de choisir le
   suivant et d'incrémenter à nouveau la génération. Si aucun candidat ou
   checkpoint compatible ne reste, la partie se termine avec une erreur explicite.

Les points d'entrée réutilisables sont `GetTrackedPlayers()`, les getters/setters
de `AFortPlayerPawnAthena`, les opérations de `FFortInventory`, les méthodes de
spawn de `UWorld` et la logique de `FFortServerGameplay::CreateBuildingActor()`.
Il faut ajouter de vraies opérations de restauration aux gestionnaires ; écrire
seulement quelques propriétés du GameState ne restaure pas leurs états privés.
En particulier, sur Mac la zone est native : la classe `FFortSafeZoneDirector`
seule ne décrit pas son état effectif.

## Compteurs et paiements

Le `matchId` demeure stable pendant les tentatives. Les registres persistants par
partie et compte font autorité pour les récompenses déjà payées. L'ancien hôte
ne doit plus pouvoir envoyer un résultat accepté après perte de son bail.

Avant de permettre les récompenses après migration, il faut définir des événements
ou compteurs par joueur associés à la génération autorisée, ainsi que leurs clés
d'idempotence. Un événement retransmis ou présent dans plusieurs checkpoints ne
paie qu'une fois. Une victoire ne peut être validée qu'une fois par résultat de
partie. Le nouveau joueur hôte ne reçoit pas les kills cumulés de l'ancien hôte.

Le retour à un ancien checkpoint peut rejouer une élimination déjà payée. Le
protocole doit alors reconnaître l'événement durable ou réconcilier les progrès
validés avant de reprendre. Remettre le compteur local à zéro puis additionner
ses nouvelles valeurs ne résout pas ce problème. Aujourd'hui, les récompenses
sont rapportées pour le joueur local hôte ; la migration n'élargit pas à elle
seule cette couverture aux invités.

## Étapes et critères d'acceptation

1. **Préparation** : terminer les tests de réélection existants, dont rapports
   tardifs, révocation des relais, plusieurs échecs de candidats et exclusion de
   la réélection après `running`. Vérifier ensuite ce parcours avec deux Macs.
2. **Capture** : implémenter un schéma versionné, des fixtures et des tests de
   validation, puis capturer une partie réelle sans restaurer. Comparer les
   snapshots au monde observé et mesurer cohérence, taille et temps de capture.
3. **Restauration locale** : charger un checkpoint dans un nouveau monde avec un
   seul Mac ; comparer les domaines du tableau, y compris modifications de carte,
   niveaux chargés plus tard et absence de duplication de loot/PNJ.
4. **Reconnexion liée au compte** : faire retrouver à un invité son joueur, son
   inventaire, son équipe et son état d'élimination sur le monde restauré. Vérifier
   le refus d'un ticket réutilisé ou d'un autre compte.
5. **Transfert complet** : relier génération d'autorité, checkpoint confirmé,
   restauration native, relais et barrière de reprise. Garder la fonction
   indisponible pour les clients/builds non compatibles.
6. **Validation réelle et publication** : exécuter la matrice suivante, conserver
   logs horodatés, générations, séquences de snapshots et comparaisons d'état,
   puis seulement déployer et annoncer les limites mesurées.

| Essai avec de vrais clients | Résultat exigé |
|---|---|
| Deux Macs : l'hôte quitte depuis le menu en échauffement, puis au sol | Le départ est intercepté avant destruction, le snapshot final gelé est confirmé, puis l'invité reprend le même `matchId` et cet état précis ; aucune nouvelle manche. |
| Deux Macs : extinction forcée du jeu ou coupure réseau de l'hôte | Le successeur utilise uniquement le dernier checkpoint confirmé ; aucune attente sans limite et aucun démarrage silencieux d'une nouvelle manche. |
| Trois Macs de capacités/latences différentes | Le candidat compatible le mieux classé au moment du transfert est choisi ; le troisième joueur se reconnecte à lui. |
| Trois Macs : le premier successeur échoue pendant la restauration | Ses droits sont révoqués avant la tentative suivante ; le dernier candidat reprend le checkpoint convenu ou la session se termine proprement. |
| Ancien hôte de retour, rapports et paquets retardés | Ils ne changent ni l'hôte courant, ni l'état restauré, ni les paiements ; aucun second monde autoritaire accepté par les participants. |
| Joueur éliminé, DBNO, inventaire avec munitions partielles, construction éditée | Ces états sont conservés ; pas de résurrection, duplication, réapprovisionnement ou changement d'équipe. |
| Zone en maintien puis en rétrécissement, loot ramassé, coffre ouvert, objet détruit | Centre/rayon/délais/dégâts cohérents ; aucun loot ou décor détruit ne réapparaît lors d'un chargement de niveau. |
| Joueur dans un véhicule, bots/PNJ vivants et éliminés, bus/ravitaillement | Occupation et états restaurés ; aucun double spawn ni redémarrage de la population. |
| Kill confirmé avant panne, kill après checkpoint, victoire et retransmissions | Le registre n'accorde jamais deux paiements pour le même résultat ; le rollback et les compteurs sont réconciliés. |
| Snapshot tronqué, incompatible, périmé ou au-delà des bornes | Rejet explicite ; aucune restauration partielle présentée comme réussie. |
| Dernier joueur quitte ou aucun candidat ne peut reprendre | Session, tickets, relais et fichiers temporaires sont nettoyés ; aucune boucle de réélection. |

Les tests unitaires et les paquets UDP simulés peuvent valider l'orchestration.
Ils ne démontrent pas que le client Fortnite accepte une restauration ou une
reconnexion. Au moment du diagnostic, le PID de jeu enregistré n'était plus actif
et les logs disponibles ne contenaient aucun checkpoint complet : aucun essai
de continuité native n'a donc été effectué pour cette étape.
