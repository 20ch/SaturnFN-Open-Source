# SaturnFN — Multijoueur sur Mac avec VPS central et hôte choisi parmi les joueurs

Date : 16 octobre 2026.

**Statut : document de conception et feuille de route.** L'architecture demandée est décrite ici ; elle n'est pas encore implémentée ni validée à 100 joueurs. Les seuils, délais et noms d'API proposés sont des points de départ à ajuster avec les essais.

Ce qui est déjà fait et ce qui manque : [multijoueur-avancement.md](multijoueur-avancement.md).

## 1. Ce que l'on veut construire

Créer un service permettant de jouer à Fortnite Chapitre 2 Saison 3 avec le client Mac `13.40-CL-14190742-Mac`, en visant à terme **100 joueurs humains dans une même partie**.

Le principe choisi est le suivant :

1. Un VPS reste allumé et gère les comptes, profils, amis, groupes et files d'attente.
2. Les joueurs lancent SaturnFN, se connectent, rejoignent éventuellement leurs amis et cliquent sur Jouer.
3. Le VPS rassemble des joueurs compatibles pendant 30 secondes et choisit le meilleur hôte estimé parmi les participants capables d'héberger (latence, stabilité, capacités du Mac).
4. Le Mac de cet hôte fait tourner la partie et son propre joueur en même temps.
5. Les autres Macs rejoignent cette partie comme clients.
6. Le VPS conserve les données persistantes et coordonne le cycle de la session.

L'objectif est un parcours simple pour le joueur : **ouvrir le launcher → se connecter → rejoindre son groupe → Jouer**. Cette simplicité demande du travail dans le launcher, le backend et le moteur de partie.

Le nombre de joueurs annoncé dans le service doit toujours correspondre à une capacité réellement validée. La cible est 100 ; les premières versions de test auront une limite plus basse.

L'expression « premier serveur Fortnite jouable sur Mac » reste une ambition de communication. Aucune priorité historique n'est établie par ce document.

## 2. Ce qui existe réellement aujourd'hui

Cette section décrit le dépôt examiné le 16 octobre 2026. Les observations de gameplay mentionnées proviennent de la documentation du projet ; cette rédaction n'a pas lancé de nouvelle partie.

| Élément | État constaté | Conséquence |
|---|---|---|
| Client Mac 13.40 | Build ciblé précisément, exécutable Intel ; Rosetta sur Apple Silicon | Tous les participants doivent utiliser le build compatible |
| Connexion et lobby locaux | Backend HTTP, XMPP et profils locaux présents | Base réutilisable pour l'adaptation au service central |
| Identité | Identifiant de compte fixe dans `profiles.js` | Une vraie identité par compte reste à intégrer |
| Authentification | Le login local ne vérifie pas un véritable mot de passe de compte | Le backend actuel ne doit pas devenir tel quel un service public |
| Amis et groupes | Réponses minimales, listes d'amis vides et groupe local | Le fonctionnement entre plusieurs comptes reste à développer |
| Matchmaking | Un client local possède un host local ; une seule préparation active | Aucune file collective ni élection d'hôte actuellement |
| Hébergement Mac | Remplacement expérimental de `UWorld::Listen`, création d'un `IpNetDriver` UDP 7777 | Point de départ concret pour héberger depuis un Mac |
| Gameplay local | Apollo, déplacements et plusieurs fonctions de gameplay observés | Cela ne démontre pas leur synchronisation entre deux machines |
| Connexions distantes | Un scan de connexions existe dans le moteur de partie | Admission, réplication et cycle complet à plusieurs restent à prouver |
| Limite 100 | Champ de session et réglage de capacité présents | Ce sont des paramètres, pas un résultat de test |
| Bots | Joueurs IA locaux disponibles | 99 bots ne représentent pas 99 connexions humaines |
| Tests réseau du lobby | HTTP/WebSocket sur loopback avec processus host simulé | Ils ne prouvent pas que deux clients Fortnite jouent ensemble |

Fichiers utiles pour retrouver ces constats :

- [`README.md`](../README.md), notamment les limites sur les clients supplémentaires.
- [`Tools/Match/README.md`](../Tools/Match/README.md), observations et restrictions du host Mac.
- [`Tools/Match/NativeMacMatch.cpp`](../Tools/Match/NativeMacMatch.cpp), remplacement de Listen.
- [`Tools/Lobby/profiles.js`](../Tools/Lobby/profiles.js), identité et profils locaux.
- [`Tools/Lobby/server.js`](../Tools/Lobby/server.js), comptes, amis et groupes actuels.
- [`Tools/Lobby/xmpp.js`](../Tools/Lobby/xmpp.js), transport social actuellement minimal.
- [`Tools/Lobby/matchmaking.js`](../Tools/Lobby/matchmaking.js), lancement local et adresse de session.
- [`Source/Runtime/Engine/Public/Engine/MacLobbyURL.h`](../Source/Runtime/Engine/Public/Engine/MacLobbyURL.h), conversion de la destination locale en Apollo avec `listen`.
- [`Source/FortniteGame/Private/Athena/FortAthenaMatch.cpp`](../Source/FortniteGame/Private/Athena/FortAthenaMatch.cpp), joueur local et scan des connexions.
- [`Tests/LobbyMatchNetworkTests.js`](../Tests/LobbyMatchNetworkTests.js), portée réelle des tests HTTP/WebSocket.

**Premier verrou : faire jouer deux vrais Macs ensemble.** Aucun développement de comptes ou de launcher ne permet de sauter cette validation.

## 3. Architecture cible

```text
                              VPS central
                    ┌──────────────────────────────┐
                    │ Comptes, profils et sessions │
                    │ Amis, présence et groupes    │
                    │ Files et choix de l'hôte     │
                    │ Base de données et journaux  │
                    │ Relais réseau si nécessaire  │
                    └──────────────────────────────┘
                        ▲         ▲         ▲
                   contrôle et transport réseau
                        │         │         │
                 ┌──────┴───┐ ┌───┴────┐ ┌──┴─────┐
                 │ Mac hôte │ │ Mac B  │ │ Mac C  │ ...
                 │ Partie + │ │ Client │ │ Client │
                 │ joueur A │ │ joueur │ │ joueur │
                 └──────────┘ └────────┘ └────────┘
```

Le réseau de jeu suit une topologie en étoile : chaque invité communique avec le Mac hôte, directement ou via un relais. Les invités ne simulent pas collectivement le serveur et ne se répartissent pas sa charge.

Ce fonctionnement correspond au modèle *listen server* décrit dans la [documentation réseau d'Epic](https://dev.epicgames.com/documentation/en-us/unreal-engine/networking-overview?application_version=4.27).

### 3.1. Sur le VPS

- Authentifier les comptes propres au projet.
- Stocker les profils et les relations d'amitié.
- Maintenir la présence et les groupes.
- Former les sessions, réserver les places et attribuer les équipes.
- Choisir l'hôte et lui accorder une autorisation d'hébergement temporaire.
- Distribuer les informations de connexion et autorisations d'entrée.
- Suivre les états et erreurs des parties.
- Relayer les datagrammes de jeu lorsque le transport retenu le demande.

Le VPS Linux envisagé ne fait pas tourner le client Mac ni la simulation de la partie. Avec le host actuel, la simulation dépend d'un client Fortnite Mac actif.

### 3.2. Sur chaque Mac

- SaturnFN affiche la connexion et supervise le jeu.
- Un adaptateur local conserve la compatibilité avec les services attendus par le vieux client.
- Un agent local communique avec le VPS, gère le transport et remonte l'état du client.
- Le client Fortnite affiche le lobby puis la partie.
- **Uniquement sur le Mac élu**, le host expérimental pilote le client pour héberger Apollo.

L'adaptateur local peut rester sur `127.0.0.1`. Cela n'empêche pas les comptes, groupes et décisions de matchmaking d'être réellement centralisés : il transmet les opérations au VPS et traduit les réponses pour le jeu.

### 3.3. Décisions d'architecture

| Sujet | Direction retenue |
|---|---|
| Autorité sur la partie | Un seul Mac hôte, participant à cette partie |
| Choix de l'hôte | Meilleur score récent de latence, stabilité et capacités parmi les participants (demande du 19/10/2026) |
| Comptes et groupes | Autorité centrale sur le VPS |
| Intégration du client ancien | Adaptateur local conservé et étendu |
| Transport des premiers essais | Réseau privé WireGuard via VPS |
| Transport de la première version publique | Relais authentifié intégré au parcours du launcher, à valider avant publication |
| Connexion directe optimisée | Évolution ultérieure, après fonctionnement du relais |
| Migration de partie après perte de l'hôte | Hors première version |
| Classement compétitif fiable | Hors première version avec hôtes joueurs non fiables |

WireGuard est le moyen proposé pour isoler d'abord le problème du gameplay réseau. Il ne constitue pas, à lui seul, un parcours public automatique déjà prêt.

## 4. Parcours utilisateur

### 4.1. Connexion et lobby

1. Le joueur ouvre SaturnFN et utilise son compte du projet.
2. Le launcher vérifie le build, la version du moteur et l'accès au service central.
3. Le jeu est lancé avec une session locale liée à ce compte.
4. Le joueur retrouve son pseudo, son équipement, ses amis et son groupe.
5. Les changements de groupe et de présence sont propagés aux autres membres.

Les identifiants demandés sont ceux du projet. Le launcher ne demande pas le mot de passe Epic.

### 4.2. Recherche d'une partie

1. Le capitaine choisit Solo, Duo ou Sections.
2. Les membres requis passent prêts.
3. Le groupe entre dans une file compatible avec son mode, sa région et ses versions.
4. Le service réserve un ensemble de joueurs et cherche un hôte admissible dans cet ensemble.
5. L'élu accepte automatiquement la mission si son réglage d'hébergement l'autorise encore.
6. Le launcher prépare le transport ; seul le Mac élu démarre le host.
7. Le VPS attend une preuve de disponibilité native et réseau.
8. Chaque joueur reçoit sa destination, son équipe et son autorisation d'entrée.
9. La partie commence selon le minimum de joueurs et le délai d'attente configurés.

L'hébergement est expliqué une fois dans les réglages : « Ton Mac peut héberger les parties auxquelles tu participes. Garde le jeu ouvert jusqu'à leur fin. » Le joueur peut désactiver cette possibilité avant de chercher. S'il n'existe aucun candidat, la file attend et affiche la raison.

Le capitaine du groupe et l'hôte de la partie sont deux rôles différents. Un invité du groupe peut être élu hôte ; les droits du groupe restent ceux de son capitaine.

### 4.3. Pendant et après la partie

- L'hôte joue normalement et reste en spectateur après son élimination.
- Les invités peuvent quitter sans arrêter la partie des autres.
- L'hôte garde le jeu ouvert jusqu'à la fin ; une demande de fermeture affiche clairement son effet sur la partie.
- À la fin, les réservations et accès réseau sont libérés et la présence revient au lobby.
- Le groupe social est conservé lorsque ses membres reviennent.
- Les résultats éventuellement affichés sont identifiés selon leur niveau de fiabilité.

## 5. Comptes, profils et données persistantes

### 5.1. Comptes

Chaque compte possède un `accountId` stable et unique, indépendant du pseudo. L'identité fixe actuelle doit être remplacée dans les profils, sessions, routes HTTP, XMPP et requêtes de matchmaking.

Le service central gère inscription, connexion, déconnexion, expiration et révocation des sessions. Une bêta peut utiliser des invitations pour limiter les inscriptions.

Les mots de passe sont conservés sous forme d'empreintes salées avec une fonction adaptée, par exemple `scrypt`, déjà disponible dans Node.js. La connexion publique et les échanges de contrôle utilisent TLS. Les sessions ont une durée limitée ; les secrets persistants du launcher utilisent le trousseau macOS. Aucun mot de passe ni jeton complet ne doit apparaître dans les journaux.

Le jeton court fourni au client Fortnite est distinct de la session durable du launcher et reste limité aux besoins de l'adaptateur local.

### 5.2. Répartition des données

| Donnée | Source d'autorité cible |
|---|---|
| Identifiant, pseudo et sessions | VPS |
| Amis et invitations | VPS |
| Groupes, membres, capitaine, état prêt | VPS |
| Casier et équipement persistants | VPS ; cache local possible |
| Réglages de touches et graphiques | Locaux, avec synchronisation facultative |
| Places réservées et équipes | VPS |
| Positions, inventaire temporaire, dégâts, tempête | Mac hôte pendant la partie |
| État d'hébergement et transport | Agent local, contrôlé par le coordinateur |
| Résultat déclaré d'une partie | Stocké sur VPS avec provenance et statut de confiance |

Une seule base transactionnelle sur le VPS suffit pour commencer. SQLite est un choix proposé pour un premier service à processus unique ; si le backend devient multi-instance, le stockage et la coordination devront être adaptés avant ce changement. Les écritures critiques doivent rester atomiques et les sauvegardes restaurables.

Les profils actuels ne doivent pas être partagés entre comptes par simple réutilisation d'un même fichier `profiles.json`. L'import d'un profil local doit être explicite et ne doit pas créer artificiellement un historique de victoires ou de résultats vérifiés.

### 5.3. Disponibilité du service

- Sans connexion au VPS, aucune nouvelle partie en ligne ne peut être créée.
- Un mode local peut rester disponible avec une identité locale clairement séparée.
- Un cache local ne peut pas inventer de nouveaux amis, membres ou réservations pendant une panne.
- Un redémarrage du service ne doit pas attribuer à nouveau les places d'une partie encore active sans réconciliation.

## 6. Amis, présence et groupes

Le service doit supporter les demandes d'amitié, acceptations, refus et suppressions, les invitations de groupe et les départs. Les membres d'un groupe reçoivent les changements de composition, d'équipement visible et d'état prêt.

Le protocole social attendu par le client Mac doit être observé et implémenté. Le XMPP actuel authentifie et associe une ressource, mais ne fournit pas encore ce routage social complet. Deux possibilités d'implémentation restent compatibles avec cette architecture : traduction des événements centraux par le pont XMPP local, ou connexion à un service XMPP central adapté. Le pont local est le premier choix proposé pour conserver les adaptations déjà présentes.

Règles à respecter :

- Une invitation possède un destinataire, une expiration et une consommation unique.
- Chaque modification de groupe incrémente une révision ; une écriture fondée sur une ancienne révision est refusée ou réconciliée.
- Un changement de mode ou de composition invalide les validations prêt concernées.
- Un groupe réservé ne peut pas modifier silencieusement sa composition pendant l'attribution.
- Le départ du capitaine entraîne un transfert déterministe du rôle.
- Les membres restent ensemble pendant la recherche ; les équipes respectent la taille de la playlist.
- Le capitaine peut annuler la recherche du groupe avant le démarrage ; les détails sont synchronisés chez tous les membres.

Les identifiants et révisions sont transmis par le serveur. Le client ne peut pas se déclarer membre d'un autre groupe en envoyant simplement son identifiant.

## 7. File d'attente et réservation des joueurs

### 7.1. Compatibilité

Une file est séparée au minimum par :

- mode : Solo, Duo ou Sections ;
- région réseau ;
- build exact du client ;
- version compatible du moteur et du protocole multijoueur ;
- niveau d'accès, par exemple bêta fermée ou service public.

L'objectif de capacité et le minimum de démarrage sont des réglages distincts. Une file visant 100 peut autoriser un départ à moins de joueurs après un délai annoncé. Les limites dépendent du palier validé. Les bots éventuels sont comptés séparément des humains ; humains + bots ne doivent pas dépasser la capacité autorisée.

### 7.2. Réservation atomique

Le coordinateur réserve les comptes et groupes dans une transaction avant de choisir l'hôte. Un compte ne peut pas être simultanément réservé dans deux parties ni cumuler une partie active et une nouvelle recherche incompatible.

Chaque réservation possède un identifiant, une expiration et une version. Les opérations répétées avec la même clé d'idempotence ne créent ni seconde place ni second host.

Si un candidat hôte échoue avant le démarrage, la réservation peut être conservée pour essayer un autre participant. Le nombre de tentatives est borné. Après échec final, les groupes encore disponibles reviennent en file avec leur ancienneté conservée autant que possible.

### 7.3. États proposés

```text
LOBBY → QUEUED → RESERVED → HOST_STARTING → CONNECTING → WARMUP → IN_PROGRESS
                                                                  │
                                                     FINISHED ou FAILED
```

`CANCELLED` est possible pendant la recherche et la préparation. Les événements répétés ou tardifs ne doivent pas faire reculer la session vers un état déjà quitté.

Le VPS fait autorité sur l'état de réservation ; le host fournit les observations natives. Le simple fait qu'un processus existe ou qu'un WebSocket soit ouvert ne signifie pas que la partie est prête.

### 7.4. Barrière de démarrage

Le passage de `HOST_STARTING` à `CONNECTING` exige un monde hôte prêt et une joignabilité vérifiée. Le passage à `WARMUP` exige l'admission native des participants requis et le chargement nécessaire à leur entrée en jeu. L'échéance de chargement permet d'exclure proprement les absents ; le minimum de joueurs réellement admis doit alors rester satisfait, sinon la session est annulée.

Le host ne passe à `IN_PROGRESS` qu'après cette barrière et le compte à rebours convenu. Les participants déjà comptés localement, les places réservées et les connexions effectivement prêtes sont trois nombres différents. Le minimum local actuel d'un joueur et l'échauffement de 15 secondes ne doivent pas démarrer le bus pendant que les invités attendus chargent encore. Le coordinateur et le moteur natif doivent partager cette décision, sans simples compteurs d'interface.

## 8. Choix du Mac hôte

### 8.1. Éligibilité

Depuis la demande du 19/10/2026, le choix utilise un score plutôt qu’un tirage aléatoire. Le premier classement est décrit dans [le suivi](multijoueur-avancement.md) ; les critères de validation visés ci-dessous restent à compléter. Un candidat doit :

- faire partie des joueurs réservés pour cette session ;
- avoir autorisé l'hébergement ;
- exécuter le build et le moteur compatibles ;
- ne pas héberger ou rejoindre une autre partie ;
- avoir un client et un agent local en état de fonctionner ;
- disposer d'une liaison réseau vérifiée pour les autres participants ;
- avoir une puissance et un débit d'envoi compatibles avec le palier demandé ;
- ne pas présenter de pertes, de latence ou d'instabilité excessives.

La mémoire, le processeur et l'état thermique sont des indices. La capacité réelle dépend surtout des mesures du serveur en situation de jeu. La connexion secteur peut améliorer le score ou être demandée pour certains paliers, sans prétendre remplacer ces mesures.

### 8.2. Algorithme proposé

1. Mesurer ou récupérer des mesures récentes, avec une durée de validité limitée.
2. Vérifier la connectivité à travers le transport utilisé.
3. Retirer les candidats incapables de tenir le palier.
4. Former un ensemble offrant une latence acceptable pour le groupe réservé.
5. Choisir le candidat au meilleur score récent de latence, stabilité et capacité ; départager les scores égaux par ancienneté en file.
6. Lui envoyer une offre liée à cette session et attendre son acquittement.
7. En cas de refus ou de délai dépassé, choisir un autre candidat admissible.

Le classement doit rester explicable et distinguer les mesures déclarées de la joignabilité vérifiée. Une rotation évitant de solliciter toujours les mêmes Macs peut être ajoutée ensuite à qualité comparable.

Les mesures déclarées par un launcher ne sont pas des preuves absolues : le VPS doit au moins vérifier le chemin réseau et enregistrer les performances réellement observées. Un test de débit court et borné évite de saturer toutes les connexions pendant la recherche.

**Aucun candidat admissible : la session attend ou est annulée proprement.** Le système ne confie pas automatiquement 100 joueurs à un Mac non validé.

### 8.3. Autorisation d'héberger

Le VPS émet un bail d'hébergement contenant `matchId`, `hostAccountId`, `epoch` et une échéance. L'hôte confirme régulièrement son état. Une réattribution incrémente `epoch` et invalide les anciens accès.

L'agent refuse une offre expirée ou un second host concurrent. Le transport et les autorisations d'entrée doivent vérifier l'époque courante. Une ancienne instance ne doit pas pouvoir rejoindre à nouveau la session après sa réattribution.

## 9. Deux parcours impérativement distincts dans le client

### 9.1. Joueur élu hôte

- Reçoit une autorisation d'hébergement valide.
- Prépare le transport de cette session.
- Lance le host local sur son propre client.
- Charge Apollo en monde d'autorité avec `listen`.
- Attend le NetDriver, le GameMode et l'initialisation requise.
- Acquitte sa disponibilité ; un contrôle extérieur vérifie la joignabilité.
- Accepte uniquement les participants réservés pour cette session.

### 9.2. Joueur invité

- Reçoit une autorisation d'entrée et une destination de session.
- Prépare uniquement son transport client.
- Ne lance pas `FortExternalServer` pour créer sa propre partie.
- Effectue un voyage réseau vers le serveur élu.
- Attend l'admission, le chargement et la possession de son personnage distant.

### 9.3. Piège actuel à corriger

Le code actuel reconnaît `127.0.0.1:7777` dans `ConvertMacLobbyURL` et transforme cette destination en chargement local d'Apollo avec `listen`. C'est utile pour le solo expérimental ; appliqué à tous les joueurs, cela créerait une partie séparée sur chaque Mac.

Le rôle doit donc être explicite dans le contexte de lancement. La conversion en monde local n'est autorisée que pour l'hôte de la bonne session. Une destination de relais local utilisée par un invité ne doit pas déclencher cette conversion, même si elle utilise loopback.

Les règles ne doivent pas dépendre uniquement d'une chaîne d'adresse. Elles doivent être associées à la session, au rôle et à une autorisation courante. Le chemin solo local doit continuer à fonctionner séparément.

## 10. Transport réseau : rendre les Macs joignables

### 10.1. Premier prototype : WireGuard via le VPS

La conception précédente prévoit déjà un réseau privé entre les Macs via le VPS. Cette approche est adaptée au premier essai à deux machines :

- chaque Mac possède une adresse privée distincte ;
- les invités joignent l'adresse privée de l'hôte sur UDP 7777 ;
- le VPS route les paquets entre les participants ;
- le jeu conserve un transport IP/UDP normal ;
- aucun raccordement automatique à EOS n'est supposé.

Le routage, les règles de pare-feu, les routes de retour et la taille des paquets doivent être testés. Seul le trafic prévu doit entrer dans ce réseau. Pour les premiers essais privés, l'installation et l'activation de WireGuard peuvent être manuelles.

Un réseau privé partagé entre tous les testeurs simplifie le prototype. Pour une diffusion plus large, les accès doivent être limités aux sessions et destinations autorisées ; une adhésion au réseau ne doit pas donner accès aux autres services des Macs.

### 10.2. Première version publique : relais géré par le launcher

Le parcours public doit éviter de demander aux joueurs d'ouvrir un port sur leur box. La direction proposée est un relais auquel les agents locaux se connectent vers l'extérieur, avec une association authentifiée par session.

Le VPS transfère alors les données de jeu vers le Mac hôte. Il ne calcule toujours pas le gameplay, mais consomme de la bande passante et ajoute un trajet réseau. Le débit d'envoi nécessaire sur le Mac hôte reste présent.

Le choix de la bibliothèque ou de la technologie de tunnel reste à valider par un prototype. Réutiliser un transport établi avec chiffrement et authentification ; ne pas concevoir de protocole cryptographique maison. Le trafic temps réel doit conserver les propriétés d'un transport datagramme ; un simple tunnel de tous les paquets dans un WebSocket TCP n'est pas la solution par défaut.

Le relais doit assurer :

- une association vérifiée entre compte, appareil, session et époque ;
- un chemin retour correct pour chaque invité ;
- la conservation des frontières des datagrammes et la gestion du MTU ;
- des limites de débit et des accès qui expirent à la fin de la session ;
- la détection des participants partis et le nettoyage des ressources ;
- des destinations limitées au jeu de cette session, sans relais arbitraire vers Internet.

**Attention au multiplexage :** si tous les paquets invités arrivent dans le NetDriver depuis un seul endpoint UDP local, ils peuvent ne plus représenter des clients distincts. Avec un relais en espace utilisateur, il faut préserver une identité de transport distincte par invité, par exemple par des sockets de traduction séparées et une table de routage bidirectionnelle. Le comportement réel du NetDriver doit être essayé avec plusieurs clients avant d'étendre cette solution.

Une interface IP virtuelle peut fournir naturellement des adresses distinctes, mais son intégration et les autorisations macOS nécessaires sont un chantier à part. Le choix entre interface virtuelle et traduction de sockets est un résultat attendu du prototype de transport.

### 10.3. Connexions directes ultérieures

Une fois le relais fiable, la connexion directe peut réduire le trafic central et parfois la latence. Elle doit être testée depuis l'extérieur ; publier une adresse privée ou l'adresse publique supposée de l'hôte ne suffit pas.

La traversée NAT peut échouer. Le relais reste donc disponible lorsque le mode direct n'aboutit pas. Les solutions EOS ou Steam ne s'ajoutent pas automatiquement au client Fortnite 13.40 : elles exigeraient une intégration et une vérification spécifiques.

Le principe de connexion directe avec repli vers un relais est notamment décrit dans la [documentation de l'architecture hôte de Unity](https://docs-multiplayer.unity3d.com/netcode/2.3.2/learn/listen-server-host-architecture/) ; cette référence explique le mécanisme général, sans fournir d'intégration pour le client du projet.

## 11. Admission des joueurs et confiance

Le fait de connaître l'adresse du serveur ne doit pas suffire à entrer dans une partie réservée.

Le VPS émet une autorisation courte contenant au minimum : compte, partie, époque, rôle, équipe, expiration et identifiant unique. Sa signature ou son équivalent serveur est vérifié, et son utilisation est liée à la connexion concernée. Un simple paramètre `accountId` dans une URL n'est pas une preuve d'identité.

Le mécanisme exact pour associer cette autorisation à la connexion native Fortnite reste à développer et à vérifier. Deux couches peuvent coopérer :

1. L'agent et le relais n'ouvrent le chemin qu'aux appareils réservés.
2. Le host associe le contrôleur distant à l'identité et à l'équipe attribuées, puis refuse les doublons et arrivées non autorisées.

Il faut établir que le client Mac peut transmettre les données requises et que le host peut vérifier la liaison entre compte et connexion **avant la création ou la possession de son personnage et avant l'acceptation de commandes de gameplay**. La consommation du ticket est atomique : une seconde tentative avec le même ticket est refusée. En l'absence de validation complète, l'admission est refusée par défaut. Si le transport fournit une adresse virtuelle par compte, cette correspondance doit être imposée par le serveur et ne pas être librement déclarée par l'invité.

L'absence de point fiable pour contrôler l'admission et associer l'identité distante est un blocage de la version publique, même si les essais privés de connexion fonctionnent.

L'autorisation d'un nouveau raccordement après une coupure doit être explicite : invalidation du précédent accès, fenêtre de reconnexion bornée et refus des deux connexions actives pour un même compte.

### Limite de confiance de l'hôte

Le joueur qui héberge contrôle sa machine et la simulation. Des comptes centraux, des tickets signés ou un résultat signé par cet hôte ne rendent pas son gameplay ni ses statistiques inviolables. L'hôte dispose aussi d'un avantage de latence locale.

La première version convient à des parties communautaires avec suivi et modération. Elle ne doit pas présenter ses résultats comme un classement compétitif garanti. Les récompenses persistantes et les compteurs doivent avoir des règles explicites ; une déclaration d'hôte n'autorise pas une écriture arbitraire dans les profils des autres.

## 12. Modèle de données et interfaces proposés

Les noms suivants sont des contrats à implémenter, pas des routes déjà disponibles.

### 12.1. Objets centraux

| Objet | Champs essentiels |
|---|---|
| Account | `accountId`, pseudo, empreinte de mot de passe, statut, dates |
| AuthSession | compte, appareil, empreinte du jeton, expiration, révocation |
| Profile | compte, équipement, progression autorisée, révision |
| Friendship | comptes concernés, état de demande, dates |
| Party | identifiant, capitaine, mode, région, membres, révision |
| QueueTicket | groupe ou compte, compatibilité, date d'entrée, état |
| Reservation | session, comptes, équipes, échéance, version |
| HostLease | session, compte hôte, époque, échéance, état |
| Match | identifiant, capacité, participants, état, version moteur, horodatages |
| Admission | session, compte, époque, identifiant unique, expiration, consommation |
| MatchReport | session, déclarant, événements/résultat, provenance, état de validation |

### 12.2. API de contrôle

| Famille | Exemples de routes et opérations |
|---|---|
| Authentification | `POST /v1/auth/register`, `/login`, `/refresh`, `/logout` |
| Profil | `GET /v1/me`, lecture et mutation du profil avec révision |
| Amis | demandes, acceptations, suppressions et liste |
| Groupes | création, invitation, entrée, départ, prêt, choix du mode |
| Recherche | `POST /v1/queue`, `DELETE /v1/queue/{ticketId}` |
| Événements | canal authentifié `/v1/events` avec reprise après reconnexion |
| Hébergement | acceptation d'offre, état prêt, heartbeat, échec et fin |
| Admission | récupération et consommation d'une autorisation pour sa session |
| Diagnostic | santé du service, métriques d'exploitation sans secrets |

Les opérations critiques ont une clé d'idempotence. Les messages portent un numéro de séquence ou une révision ; après reconnexion, un instantané permet de réparer les événements manqués.

### 12.3. Attribution reçue par l'agent local

Exemple illustratif, distinct du format historique envoyé au client Fortnite :

```json
{
  "protocolVersion": 1,
  "matchId": "match-example",
  "epoch": 1,
  "role": "guest",
  "hostAccountId": "host-account-id",
  "teamIndex": 3,
  "transport": {
    "mode": "relay",
    "allocationId": "allocation-example"
  },
  "capacity": 8,
  "admissionExpiresAt": "2026-10-16T18:02:00Z"
}
```

Les secrets d'admission sont remis séparément par le canal authentifié et ne sont pas journalisés. L'adaptateur traduit l'attribution vers les routes de session et le voyage réseau attendus par le jeu. L'exemple à capacité 8 ne constitue pas une validation de ce palier.

## 13. Délais, pannes et fin de partie

Valeurs initiales proposées, à confirmer avec les temps de chargement du vrai client :

| Événement | Comportement proposé |
|---|---|
| Offre d'hôte sans acquittement sous 15 s | Essayer un autre candidat |
| Chargement de l'hôte | Échéance longue configurable, jusqu'à 10 min pour les premiers essais |
| Heartbeat de l'agent | Toutes les 5 s ; suspicion après 20 s, diagnostic avant décision finale |
| Invité qui ne charge pas | Libérer sa réservation après le délai prévu, sans bloquer indéfiniment le bus |
| Double clic sur Jouer | Réutiliser la demande en cours |
| Retrait d'un groupe invité pendant la préparation | Libérer ses places ; poursuivre seulement si le minimum et la composition restent valides |
| Retrait du groupe contenant l'hôte avant démarrage | Révoquer son bail et ses accès, arrêter son host et élire un autre participant admissible |
| Annulation complète de la session | Libérer toutes les réservations et arrêter proprement le host |
| Échec avant démarrage | Réessayer un hôte, puis remettre les groupes disponibles en file |
| Déconnexion d'un invité en partie | Conserver la partie des autres ; reconnexion uniquement si elle a été validée |
| Perte définitive de l'hôte en partie | Marquer la partie échouée et prévenir les joueurs |
| Résultat envoyé deux fois | Une seule prise en compte |

Un timeout du contrôle ne doit pas produire deux hôtes actifs. L'hôte et le relais doivent respecter leur bail, avec une tolérance de panne explicitement bornée. Une perte transitoire du contrôle peut laisser la partie fonctionner dans cette fenêtre si le transport reste actif ; passé l'expiration du bail, la session doit être arrêtée proprement. Si le même VPS assure le relais et tombe complètement, le trafic de jeu est lui aussi interrompu.

Après redémarrage du coordinateur, les parties persistées sont réconciliées avec leurs baux et agents avant toute nouvelle attribution. Les accès expirés restent expirés. Une réattribution avant démarrage ne doit pas envoyer des invités vers un ancien monde resté ouvert.

### Pas de migration transparente dans la première version

Choisir un autre joueur au milieu d'une partie demanderait de transférer le monde complet, les inventaires, constructions, véhicules, IA, cercle, connexions et états des joueurs. Cette capacité n'est pas acquise par l'élection initiale et représente un autre chantier important.

Le contrat initial est donc clair : **si le Mac hôte disparaît définitivement, la partie en cours est perdue**. On peut reformer une nouvelle partie, sans prétendre reprendre automatiquement celle qui vient de s'arrêter.

## 14. Performance et objectif de 100 joueurs

### 14.1. Les charges à mesurer

- Simulation sur le Mac hôte : déplacements, dégâts, constructions, inventaires, véhicules, IA et tempête.
- Réplication : données choisies, préparées et envoyées à chaque connexion distante.
- Jeu local de l'hôte : rendu, mémoire et concurrence avec les tâches serveur.
- Réseau : débit d'envoi de l'hôte, débit du relais, latence, gigue et pertes.
- Adaptations du projet : coût du tick ajouté, appels natifs, synchronisation et recherches d'objets.

La mesure du tick ajouté par le host ne représente pas à elle seule le temps serveur complet ni les FPS. Les métriques doivent distinguer ces éléments.

La [documentation Replication Graph d'Epic](https://dev.epicgames.com/documentation/en-us/unreal-engine/replication-graph?application_version=4.27) décrit les optimisations de réplication nécessaires à de grands nombres de joueurs et d'objets. Il reste à vérifier quelles fonctions sont réellement utilisables dans le binaire Mac et son mode d'autorité modifié.

### 14.2. Débit : exemple de calcul, pas exigence mesurée

Avec 100 joueurs, il y a typiquement un joueur local et 99 clients distants. Si le débit moyen émis par l'hôte était de **200 kbit/s par invité**, son émission utile serait :

```text
99 × 200 kbit/s = 19,8 Mbit/s
```

À **1 Mbit/s par invité**, elle serait de **99 Mbit/s**. Ces deux valeurs sont des hypothèses pédagogiques, pas des mesures de Fortnite 13.40. Il faut ajouter les en-têtes, le tunnel et une marge pour les pointes.

Avec un relais, celui-ci reçoit puis réémet les données. Pour une même quantité relayée, il faut compter l'entrée et la sortie selon les limites et la facturation de l'hébergeur. Le trafic des invités vers l'hôte s'ajoute également. Une partie de 30 minutes à 20 Mbit/s continus dans un sens représente environ 4,5 Go décimaux de données utiles, avant surcoûts.

Pour plusieurs parties, additionner les consommations des sessions actives. Un petit VPS peu chargé en CPU peut tout de même atteindre sa limite de débit ou son quota mensuel de transfert.

### 14.3. Budget de simulation

Une cadence serveur cible de 30 mises à jour par seconde correspond à un budget d'environ 33,3 ms par mise à jour. C'est un objectif initial à discuter, pas une cadence actuellement garantie dans le client Mac.

L'éligibilité au palier 100 doit dépendre de mesures de temps complet, notamment p95/p99, et d'une marge suffisante pour les pics de combat. Une moyenne correcte ne suffit pas si les ralentissements sont fréquents. Réduire artificiellement la fréquence sans vérifier la jouabilité ne valide pas le palier.

## 15. Validation progressive

Chaque palier possède un compte rendu : versions exactes, machines, réseau, transport, nombre de clients, durée, métriques et anomalies. Une réussite avec des bots ou des connexions simulées ne remplace pas les essais de gameplay distant.

### Palier A — Deux Macs, réseau maîtrisé

- Un seul host démarre ; le second Mac rejoint comme invité.
- Les deux comptes, noms et équipes restent distincts.
- Les joueurs se voient se déplacer, sauter et changer d'arme.
- Les tirs, boucliers, dégâts et éliminations sont cohérents des deux côtés.
- Les constructions, modifications, destructions, ressources et objets ramassés sont partagés.
- L'inventaire et la possession du personnage fonctionnent pour l'invité.
- Le bus, le cercle et la fin de partie sont cohérents.
- La sortie d'un invité et la fermeture de l'hôte donnent les résultats attendus.

**Critère de sortie : au moins trois parties de test complètes consécutives sans divergence bloquante, avec hôte inversé entre les machines.**

### Palier B — Deux Macs sur des accès Internet distincts

Reprendre les essais à travers le VPS. Vérifier des routeurs et réseaux différents, les reconnexions du contrôle, le MTU et la perte de paquets. Un test sur le même Wi-Fi ne valide pas ce palier.

**Critère de sortie : mêmes fonctions jouables via le transport retenu, sans ouverture manuelle de port sur la box pour le parcours destiné au public.**

### Palier C — Huit joueurs

Valider une vraie file, plusieurs groupes, le choix aléatoire, l'échec d'un premier hôte, les équipes et les révisions de groupe. Mesurer CPU, mémoire, temps serveur et réseau.

**Critère de sortie : plusieurs parties complètes et attribution correcte des huit comptes, sans double réservation ni second host.**

### Palier D — Seize puis trente-deux joueurs

Mesurer des combats concentrés, des constructions nombreuses, les véhicules et le chargement simultané. Vérifier que le serveur ne reste pas bloqué lors des phases de bus, de déplacement du cercle ou de fin de partie.

**Critère de sortie : respect des budgets fixés avant l'essai et absence de dégradation bloquante pour les invités et l'hôte.**

### Palier E — Soixante-quatre puis cent joueurs

Effectuer une campagne dédiée avec 100 vrais clients connectés pour le dernier palier, dont 99 distants. Des agents de charge peuvent aider à diagnostiquer, mais ne suffisent pas à annoncer 100 joueurs jouables.

Tester les conditions défavorables : joueurs réunis au même endroit, combat et constructions simultanés, nombreuses connexions initiales, véhicules et durée complète d'une partie. Répéter sur plusieurs configurations d'hôtes et plusieurs sessions indépendantes.

**Critère de sortie : parties complètes répétées à 100 clients, capacités minimales de l'hôte documentées, métriques satisfaisant les seuils annoncés et anomalies bloquantes résolues.**

### Tests automatiques complémentaires

Ils doivent couvrir les règles qui ne nécessitent pas le jeu : comptes distincts, droits de groupe, révisions, réservations atomiques, élections, expirations, rejouement de tickets, annulations, idempotence, baux et redémarrage du coordinateur.

Le transport nécessite aussi des essais d'intégration avec plusieurs endpoints UDP distincts et une panne du relais. Les tests existants de lobby restent utiles, mais leur succès ne doit pas être décrit comme une validation du multijoueur Fortnite.

## 16. Plan d'implémentation

### Étape 1 — Démontrer le gameplay entre deux Macs

Préserver le solo existant, séparer hôte et invité, établir la connexion distante et corriger l'admission native ou la réplication si nécessaire. Utiliser un réseau maîtrisé puis WireGuard pour ne pas confondre les problèmes de jeu et de box Internet.

Ces premiers essais peuvent employer des identités de test distinctes, attribuées explicitement à chaque machine. Ils ne nécessitent pas encore le service complet de comptes ; conserver le même identifiant fixe pour les deux clients masquerait un problème essentiel.

Livrable : preuve reproductible des paliers A et B, avec limites documentées. Si cette étape révèle des fonctions serveur absentes ou inopérantes dans le binaire Mac, les travaux natifs correspondants passent avant le lancement public.

### Étape 2 — Comptes centraux et adaptateur local

Créer le service de comptes, la base, les sessions, puis remplacer les constantes de compte dans les routes et profils. Relier SaturnFN et le client à la même identité. Prévoir la migration explicite des profils locaux et le mode local séparé.

Livrable : deux utilisateurs distincts connectés au même service, sans partage involontaire de profil ni de session.

### Étape 3 — Amis et groupes

Développer les invitations, membres, états prêt, révisions et notifications compatibles avec le client Mac. Préserver les groupes au retour de partie.

Livrable : plusieurs comptes peuvent créer, rejoindre et quitter un groupe, recevoir ses modifications et gérer leur état prêt. L'entrée et la sortie d'une véritable recherche collective seront validées avec l'étape 4.

### Étape 4 — File collective et élection

Implémenter les réservations, offres d'hébergement, mesures, tirage aléatoire parmi les admissibles, baux et événements de cycle de partie. Supprimer la supposition qu'un clic Jouer démarre toujours un host local.

Livrable : une session multi-comptes ne crée qu'un seul host et oriente tous les invités vers lui ; les groupes peuvent entrer et sortir de la recherche de façon cohérente, avec la barrière de démarrage décrite au §7.4.

### Étape 5 — Transport public et admission

Choisir puis intégrer le tunnel/relais, automatiser son cycle dans le launcher et lier chaque accès à la session et à son époque. Valider les endpoints distincts vus par le NetDriver et l'identité des contrôleurs distants.

Livrable : connexion depuis des réseaux distincts avec un parcours utilisateur simple et sans configuration de box.

### Étape 6 — Bêta à huit joueurs

Ajouter les diagnostics compréhensibles, les limites de capacité, le traitement des pannes et les sauvegardes. Faire tester plusieurs configurations de Macs hôtes.

Livrable : palier C validé et procédure de dépannage reproductible.

### Étape 7 — Montée en charge

Optimiser à partir des mesures et franchir successivement les paliers 16, 32, 64 et 100. Actualiser le filtre d'hôtes et les limites publiques à chaque palier validé.

Livrable final : 100 joueurs humains jouables dans les conditions publiées, ou maintien de la limite au dernier palier réellement fiable.

Les étapes peuvent partager certains travaux préparatoires, mais leur ordre de validation évite de considérer un lobby fonctionnel comme une preuve de partie multijoueur. Aucune estimation de délai fiable ne peut être donnée avant les premiers essais à deux Macs.

## 17. Organisation du code proposée

Ce découpage indique les responsabilités ; les dossiers nouveaux ci-dessous n'existent pas nécessairement aujourd'hui.

```text
Server/Multiplayer/
  auth/              comptes, sessions et droits
  profiles/          profils persistants et révisions
  social/            amis, présence et groupes
  matchmaking/       files, réservations, sélection et baux
  matches/           états de session et rapports
  transport/         allocations et accès au relais
  storage/           schéma, migrations et sauvegardes
  deploy/            service et configuration du VPS

Tools/Multiplayer/
  client/            connexion de l'agent au service central
  identity/          lien compte central et session locale du jeu
  transport/         préparation et arrêt de la liaison de jeu
  diagnostics/       mesures de capacité et rapports bornés

Tools/Lobby/         adaptation des routes Fortnite et événements sociaux
Tools/Match/         lancement explicite hôte ou invité
Source/...          admission native, joueurs distants et réplication
Launcher/           connexion, réglages, état de recherche et diagnostics
```

Les formats de messages et les versions doivent être partagés et validés entre le service, l'agent et le launcher. L'interface graphique ne détient pas les secrets ni l'accès direct aux processus natifs ; ces opérations restent dans le processus principal et les services locaux appropriés.

## 18. Exploitation du VPS et coûts

Commencer avec un backend modulaire unique et une seule base, puis séparer les services uniquement si les mesures le justifient. Le service de contrôle et le relais doivent néanmoins exposer des métriques distinctes afin de repérer leur limite respective.

À prévoir :

- domaine, TLS, déploiement reproductible et configuration par environnement ;
- stockage persistant, migrations et sauvegardes avec test de restauration ;
- surveillance de la disponibilité, des erreurs et du nombre de sessions ;
- métriques de débit du relais et du coût par partie ;
- nettoyage des parties, allocations et invitations expirées ;
- procédure de mise à jour compatible avec les parties actives ;
- conservation bornée des journaux et absence de secrets dans les diagnostics.

Aucun prix ou modèle de VPS précis n'est garanti ici. Le choix dépendra du nombre de parties simultanées, du trafic réellement mesuré, de la région et des limites du fournisseur. Déporter le gameplay sur les Macs réduit les besoins de calcul central sans supprimer les coûts de transport, de stockage et d'exploitation.

## 19. Relation avec les documents précédents

- La [conception multijoueur du 11 octobre](superpowers/specs/2026-10-11-multijoueur-vps-comptes-design.md) décrit une première étape de comptes et réseau privé. Ce document étend la cible aux groupes, à la file collective, à l'élection et aux parties publiques. Les fichiers décrits dans cette ancienne conception ne doivent pas être présumés implémentés.
- La [conception SaturnFN du 16 octobre](superpowers/specs/2026-10-16-saturnfn-launcher-design.md) exclut le multijoueur de son premier périmètre. Le présent document définit une évolution multijoueur supplémentaire ; il ne prouve pas que le launcher la prend déjà en charge.
- Les [instructions de parties Mac](../Tools/Match/README.md) restent la référence pour ce qui a été observé dans le client et pour les restrictions natives actuelles.

En cas de différence, distinguer l'état observé du code, le périmètre d'une version existante et l'architecture future demandée. Les limites connues ne doivent pas disparaître de la documentation avant leur validation réelle.

## 20. Conditions pour annoncer la fonctionnalité

La première bêta multijoueur peut être annoncée lorsque plusieurs vrais comptes rejoignent une même partie depuis des Macs distincts, avec un seul hôte choisi automatiquement, un cycle complet testé et des erreurs compréhensibles.

La mention **« jusqu'à 100 joueurs par partie »** nécessite les essais répétés du palier 100. Le nombre de places configuré et le nombre de bots disponibles ne suffisent pas.

La première version n'a pas pour promesse une migration transparente de l'hôte ni une intégrité compétitive garantie. Sa promesse est : **les comptes et groupes restent sur le VPS ; une partie commune est hébergée par le Mac d'un participant élu parmi les candidats capables de la faire tourner.**

## Références techniques externes

- [Epic — Networking Overview, Unreal Engine 4.27](https://dev.epicgames.com/documentation/en-us/unreal-engine/networking-overview?application_version=4.27) : modèle client/serveur, listen server, charge et avantage de l'hôte.
- [Epic — Replication Graph, Unreal Engine 4.27](https://dev.epicgames.com/documentation/en-us/unreal-engine/replication-graph?application_version=4.27) : réplication à grande échelle, exemple Fortnite à 100 connexions et nombreux acteurs.
- [Epic — Setting Up Dedicated Servers, Unreal Engine 4.27](https://dev.epicgames.com/documentation/en-us/unreal-engine/setting-up-dedicated-servers?application_version=4.27) : distinction entre serveur dédié et serveur joué localement.
- [Unity — Listen server and host architecture](https://docs-multiplayer.unity3d.com/netcode/2.3.2/learn/listen-server-host-architecture/) : connectivité des hôtes joueurs, traversée NAT et relais ; principes réseau généraux, sans présumer de compatibilité avec ce client Fortnite.

Ces documents décrivent des mécanismes et contraintes. Ils ne démontrent pas leur fonctionnement dans le build Mac modifié du projet.
