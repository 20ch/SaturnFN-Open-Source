# Service SaturnFN

Le service central qui tourne sur le VPS : comptes, sessions et codes d'invitation
([architecture](../../docs/architecture-multijoueur-mac-vps.md) §3.1 et §5.1), et depuis le 17/10/2026 **tout le lobby du jeu** :
le client Fortnite de chaque Mac lui parle directement (`LocalServiceRedirect.dylib` envoie ses adresses Epic ici). Aucun lobby
ne tourne plus sur les Macs des joueurs. Node.js 24, modules intégrés uniquement (`node:sqlite`, `node:http`, `node:tls`, `node:crypto`).

Depuis le 19/10/2026, le service prépare aussi les configurations natives des parties à partir du profil du compte et des
métadonnées du build. **Étape déployée sur le VPS, moteur allégé et launcher 1.2.4 publiés.** La simulation
et l'hôte natif tournent encore dans le client Fortnite du Mac ; une partie à plusieurs reste à valider sur de vrais Macs.

| Fichier | Rôle |
|---|---|
| `server.js` | API HTTP sur `127.0.0.1:3560`, derrière Caddy (HTTPS) ; démarre aussi le XMPP et le QoS du jeu |
| `store.js` | Base SQLite : comptes, sessions, invitations, objets possédés, amitiés, profils de jeu, fichiers du jeu, parties jouées |
| `game.js` | Les routes Epic que le client 13.40 appelle : connexion par code d'échange, profils, contenu du lobby, hotfix, keychain, fichiers du jeu, matchmaking |
| `game-profiles.js` | Le profil de jeu de chaque compte (`Tools/Lobby/profiles.js`, gardé dans la base), refait quand l'admin donne ou reprend un objet ; cadeaux full locker signés SaturnFN et notification XMPP des joueurs connectés |
| `matchmaking.js` | File de 30 secondes par mode/build/région, choix de l’hôte par latence/stabilité/capacité, session commune et barrière de préparation ; un seul Mac simule la partie |
| `relay.js` | Relais WebSocket authentifié des paquets UDP entre les launchers ; capacités par participant, révocation, limites de débit et de buffers |
| `websocket.js` | Poignée de main, refus et trames serveur RFC 6455 communs au matchmaking et au relais ; chacun garde sa lecture des trames |
| `match-config.js` | Configuration native versionnée : choix aléatoires parmi les objets possédés, chemins et styles équipés, assets nécessaires aux bots ; aucune commande exécutable transmise |
| `xmpp.js` | XMPP du jeu (TCP, STARTTLS obligatoire avec le certificat du domaine) et écho QoS (UDP) |
| `social.js` | Amis, présence, groupes, notifications au format Epic |
| `cosmetics.js` | Noms des objets : types, noms courts (`CID_…`), recherche dans la liste du build (`cosmetics.json`, copiée par `deploy.sh`) |
| `profile.js` | L'ancien document de casier des launchers d'avant le 17/10/2026 ; il sert encore de point de départ au premier profil de jeu |
| `passwords.js` | Empreintes `scrypt` |
| `admin.js` | La commande `saturnfn-admin` |
| `deploy/deploy.sh` | Depuis le Mac : copie le service, le contenu du lobby (`Tools/Lobby/profiles.js`, `season.js`, `Season13/`, `CloudStorage/`) et les données du build (`cosmetics.json`, `cosmetic-metadata.json`, `keys.json`) sur le VPS, puis l'installe |
| `deploy/install.sh` | Sur le VPS : Node, Caddy, systemd, pare-feu (SSH, 80, 443, 5222/tcp, 3552/udp), copie du certificat pour le XMPP, sauvegardes |

La nouvelle file collective est **déployée sur le VPS ; sa distribution 1.2.5 et le moteur `2026.10.19.190838-6115688` sont publiés**.
Les 12 tests de file collective ont réussi sur le VPS Linux avant l'installation ; le service est actif et son état HTTPS
annonce `game: true` et `protocolVersion: 2`. Le manifeste HTTPS a été vérifié le **20 octobre 2026** ; téléchargements :
[DMG universel 1.2.5](https://saturnfn.invalid/releases/SaturnFN-1.2.5-95640ca7c684c953.dmg) et
[ZIP universel 1.2.5](https://saturnfn.invalid/releases/SaturnFN-1.2.5-801bc0ae7d03bf82.zip). Le ZIP a passé l'extraction
et les contrôles de ressources, identité, version, signature et deux architectures dans Electron 44.8.0.
La file collective nécessite un launcher annonçant
`X-SaturnFN-Multiplayer: 1` et le moteur mis à jour ; les anciens launchers gardent leurs parties individuelles. La première
connexion de jeu ouvre une fenêtre de 30 secondes, puis le VPS répartit les joueurs compatibles en groupes de 16 maximum,
évalue les mesures récentes reçues sur `POST /v1/launcher/network`, et attribue un seul hôte par groupe. Les invités passent par
`/v1/matchmaking/relay` (WebSocket TLS sortant), avec une destination UDP locale propre à chacun. Caddy transmet déjà ces
WebSockets ; aucun nouveau port public n'est nécessaire. Le VPS relaie les paquets, la simulation reste sur le Mac élu.
La connexion de vrais clients Fortnite à cette nouvelle chaîne reste à vérifier ; les groupes d'amis ne sont pas encore
réservés ensemble ni affectés explicitement aux équipes. Voir le suivi ci-dessous pour les limites et le score d'élection.

Le dépôt ajoute la **réélection pendant la préparation**, avant le signal natif `running` : si l'hôte part ou échoue,
le VPS révoque les anciens relais et réattribue l'hébergement au meilleur participant restant compatible. Le launcher doit
annoncer `X-SaturnFN-Host-Reassignment: 1` ; les anciennes affectations ne peuvent pas terminer la nouvelle tentative.
Le service et le launcher **1.2.6 sont publiés le 20 octobre 2026** ; les 88 tests backend ont réussi sur le VPS Linux
avant installation. Le moteur `2026.10.19.190838-6115688` est conservé. Téléchargements :
[DMG universel 1.2.6](https://saturnfn.invalid/releases/SaturnFN-1.2.6-8b350f97618fd243.dmg) et
[ZIP universel 1.2.6](https://saturnfn.invalid/releases/SaturnFN-1.2.6-757b5673df2d933a.zip).
**La migration d'une partie déjà commencée reste à implémenter** : elle nécessite
un checkpoint natif complet, sa restauration et la reconnexion des joueurs. Elle ne sera pas remplacée par une nouvelle
manche. Voir [le diagnostic et le contrat de reprise](../../docs/migration-hote.md).

Installation pas à pas : [docs/vps-installation.md](../../docs/vps-installation.md). Avancement :
[docs/multijoueur-avancement.md](../../docs/multijoueur-avancement.md). Tests : `make -f Makefile.mac test-multiplayer`.

Le moteur distribué garde **7 scripts JavaScript et 2 binaires** : lancement, dossier d'exécution du jeu, validation de la
configuration reçue et démarrage de l'hôte natif. Son `prepare.js` est un pont de compatibilité venant de `client-prepare.js`,
pour les anciens launchers ; il ne contient pas l'extracteur du dépôt. `pak.js`, `cosmetic-variants.js`, `arguments.js`, les clés
et les catalogues complets ne sont plus inclus dans le moteur. Les anciennes copies de `keys.json`, `cosmetics.json`,
`cosmetic-metadata.json` et `build-report.json` sont nettoyées et ne sont plus régénérées chez les joueurs. L'hôte reçoit les
seuls chemins de l'équipement et des assets bots nécessaires à la partie ; la liste des bots est écrite temporairement sur son
Mac puis supprimée à la fin de la partie, après annulation ou échec du lancement.

Les nouveaux launchers annoncent `X-SaturnFN-Match-Config: 1` sur leur flux d'événements : `match.start` leur fournit uniquement
`nativeConfig`. Les anciens reçoivent le format historique avec `loadout.nativeConfig`, que leur relais conserve. Le service
doit être mis à jour avant de distribuer le nouveau moteur. La keychain exige désormais une **session de jeu valide** et
refuse les appels anonymes et les jetons de launcher ; un jeu connecté reçoit les clés nécessaires à ses assets.

Le code réservé au VPS ne fait plus partie du téléchargement des joueurs. Les binaires et les données utilisés sur le Mac
restent inspectables : cette séparation réduit ce qui est distribué sans garantir l'impossibilité d'analyser le client.
Validation locale de l’allègement précédent : **62 tests backend réussis**, ainsi que la suite launcher et la syntaxe des scripts de
déploiement. Le service HTTPS, le refus de la keychain anonyme et la génération d'une configuration avec les données du VPS
ont été vérifiés après déploiement. Les anciennes archives sont conservées hors du dossier public ; la connexion et une partie
avec les nouveaux artefacts distribués restent à vérifier avec le vrai client Fortnite.

Les parties créditent **50 V-Bucks par élimination finale** et **100 V-Bucks supplémentaires par victoire** au compte de
l'hôte. Le moteur envoie les compteurs cumulés du joueur local (`state: "rewards"`, `kills`, `victory`) par le même relais que les
étapes de partie. Le service calcule le crédit et le sauvegarde avec un registre par partie : une retransmission ne paie pas deux
fois. Les mises à terre, suicides, éliminations alliées et victoires forcées par la console ne donnent pas de récompense.
Le solde est relu par le jeu au retour au lobby. Cette fonction demande le service, le moteur et le launcher mis à jour ; les
invités du mode expérimental « essai à deux Macs » ne transmettent pas encore leurs résultats.

Le passe de combat est achetable dans le jeu pour **950 V-Bucks**, puis les niveaux pour **150 V-Bucks chacun**, jusqu’au
niveau 100. Les récompenses gratuites et payantes, ainsi que les prix, se configurent dans
[`Tools/Lobby/Season13/battlepass.json`](../../Tools/Lobby/Season13/battlepass.json).
Voir [le fonctionnement, la configuration et la migration des anciens comptes](../../docs/passe-de-combat.md).

L'hôte est le Mac d'un joueur, qui peut le modifier : `fair-play.js` ne paie que ce qu'une vraie partie peut rapporter (pas plus
de kills que d'adversaires possibles, aucun kill la première minute puis au plus un toutes les 8 s, aucune victoire avant 5 min).
Les gains de V-Bucks sont sans plafond quotidien. Les rapports et leurs réductions sont gardés 90 jours
(`saturnfn-admin rewards`). Pendant la file, le service chronomètre lui-même des pings WebSocket vers le jeu pour choisir l'hôte,
sans croire seulement la latence et le matériel annoncés par le launcher ; `saturnfn-admin hosting <compte> off` retire un compte
de l'hébergement.

**Signalements depuis le jeu**. Le bouton *Report Player* de Fortnite 13.40 transmet le motif et le commentaire facultatif
à la route `POST /fortnite/api/game/v2/toxicity/account/{accountId}/report/{offenderAccountId}`. Le service vérifie le jeton
du jeu et la participation des deux comptes à la même partie. Un seul dossier est ouvert par paire de joueurs et par partie.
Le bot envoie le dossier dans le salon privé `#reports` (`9000000000010252487`, configurable par `SATURNFN_DISCORD_REPORT_CHANNEL`).
Il utilise la clé interne existante `SATURNFN_DISCORD_INVITE_KEY` et doit pouvoir voir le salon, écrire, intégrer des liens
et joindre des fichiers. Seuls les membres avec la permission de bannir ou d’administrer peuvent choisir **Ban**
(compte SaturnFN, durée `SATURNFN_ANTICHEAT_BAN_DAYS`, 30 jours par défaut) ou **Laisser**. La première décision fait foi.

À partir du launcher 1.3.0-arena.44, le joueur peut autoriser la vidéo pour un lancement de Fortnite sur macOS 12.3 ou plus récent.
Le launcher attend le début de partie confirmé par le serveur et enregistre uniquement la fenêtre de ce client avec ScreenCaptureKit
(H.264, 854 × 480, 15 images/s, sans audio, une heure maximum). Il efface les vidéos locales à la partie suivante ou deux minutes
après la fin, une fois les transferts en cours terminés. Au redémarrage, il efface les fichiers laissés par une fermeture brutale.
Seul un signalement valide demande au launcher du joueur visé de transmettre la vidéo depuis le début de partie jusqu’au signalement.
Le VPS accepte les fragments pendant 15 minutes avec la session launcher du joueur visé, dans le répertoire privé `replays` à côté
de la base. Il supprime les transferts incomplets après 15 minutes d’inactivité et les vidéos après 48 heures.
À chaque clic sur **Vidéo**, le modérateur voit en privé le pourcentage d’octets reçus. Le bot indique si le serveur n’a encore
rien reçu, si le transfert est interrompu (une minute sans progression) ou si le délai d’envoi est dépassé. Une fois le MP4 validé,
il fournit un lien privé valable dix minutes, à ne pas partager. Si la capture est refusée, le launcher fermé ou le transfert
interrompu, la modération conserve les relevés de l’hôte. Une vidéo provenant du client peut être incomplète ou modifiée.

Le moteur de l’hôte échantillonne la partie dès le départ du bus ou du LateGame. Chaque partie a son propre historique en mémoire
(jusqu’à 14 400 mesures par joueur). L’écran de fin permet de signaler pendant deux minutes au maximum, jusqu’à la partie suivante.
Seule la piste du joueur signalé est copiée dans la file SQLite et cette copie est effacée dès confirmation de l’envoi sur Discord.
Le fichier HTML se lit hors ligne et reste joint au message. Il reconstitue en 2D les déplacements, la visée, les tirs observés,
les PV, le bouclier, les éliminations et la position relative de l’adversaire humain le plus proche. Les mesures d’un hôte joueur
peuvent être incomplètes ou modifiées. Aucun signalement manuel ne déclenche de ban automatique.

Mettre à jour le service et le bot ensemble (schéma SQLite 18), puis le moteur et l’agent des serveurs dédiés ainsi que
le moteur et le launcher des Mac hôtes. Si un ancien hôte ne fournit aucune mesure, le bot indique l’absence de replay.

**Anti-triche en jeu** (`anti-cheat.js`, moteur `Source/FortniteGame/Public/Gameplay/FortAntiCheat.h`). L'hôte conserve la correction
de vitesse du moteur Unreal (`bMovementTimeDiscrepancyDetection`, positions du client refusées). Chaque Mac observe indépendamment
les joueurs humains présents dans son monde : les invités démarrent le moteur en mode `--anticheat-observer`, sans héberger ni
modifier les autres joueurs. Les constats (`state: "anticheat"`, compte, détection, `cheat` ou `suspect`, mesures) remontent par
leur propre launcher. La vitesse est vérifiée au sol ; véhicules, propulsion en l'air, planeur, eau et tyroliennes ne sont pas
comparés à la vitesse de marche. Les changements de mode et les interruptions de mesures réinitialisent les fenêtres de détection.
Un invité ne peut confirmer un vol que si l'horodatage des déplacements répliqués avance : une position figée par une coupure
réseau ne constitue pas une preuve de vol.
Le service exige **deux signalements `cheat` de comptes distincts autres que l'accusé**, pour la même détection dans une fenêtre
de **30 secondes**, avant un **ban automatique de 30 jours**. Les témoins doivent appartenir à la même partie en cours ; leurs
doublons et les suspicions ne constituent pas des confirmations. Les comptes privés d'hébergement ou ayant atteint leur quota
ne contribuent pas à la confirmation. Avec seulement deux joueurs, aucun n'a deux témoins indépendants : les signalements
restent à vérifier par l'admin. La visée reste également soumise à l'admin par défaut. Aucun constat isolé ne remet un joueur
au sol ni ne l'expulse. Le joueur banni quitte aussitôt sa partie (son relais est coupé, ou la partie se termine si c'était l'hôte), ne peut plus
chercher de partie et voit **l'écran de ban du jeu** : `ban_status` de son `common_core` (`McpBanInfo` du client 13.40, raison
`Exploiting`, durée et texte). Un ban définitif refuse aussi la connexion (`lightswitch` `banned`, message « You are currently
banned » du client). Chaque signalement, ban et déban part en embed sur le webhook Discord (`SATURNFN_DISCORD_WEBHOOK`, sans
mention possible) ; sans webhook, tout reste dans la base.

```bash
saturnfn-admin ban Nova                  # 30 jours, raison « triche »
saturnfn-admin ban Nova 7 insultes       # 7 jours
saturnfn-admin ban Nova perm aimbot      # définitif
saturnfn-admin unban Nova
saturnfn-admin bans [all]
saturnfn-admin cheats [jours]            # signalements de l'anti-triche
```

**Bot Discord** (`discord-bot.js`, sans dépendance) : son statut affiche les joueurs en jeu, et il tient à jour une catégorie
`📊 • STATS` de salons vocaux verrouillés (serveur, en ligne, lobby, en partie, parties, comptes) à partir de `GET /v1/stats`
(compté au plus toutes les 10 s). Discord ne renomme un salon que deux fois par 10 minutes : les compteurs suivent à 5 minutes
près, le statut à 30 s. Il ne reste que sur le serveur `9000000000030621040` et quitte tout autre. Son jeton (`DISCORD_TOKEN=…`)
vit dans `Saved/discord-bot.env` (hors git) ; `deploy.sh` l'envoie dans `/etc/saturnfn/discord.env` et `saturnfn-discord.service`
le lance (sans ce fichier, le bot reste éteint). En local : `set -a; . Saved/discord-bot.env; node Server/Multiplayer/discord-bot.js`.

Il publie aussi les arrêts, redémarrages, crashs détectés et rétablissements dans le salon
`9000000000049326150` (`SATURNFN_DISCORD_STATUS_CHANNEL`). Toutes les 10 s, il vérifie
`GET /v1/health` en HTTPS (`SATURNFN_STATUS_URL`) et lit l'état systemd de `saturnfn.service` sans le modifier ;
les messages incluent les derniers compteurs locaux connus (actualisés toutes les 30 s).
Les changements d'`InvocationID` et de `NRestarts` permettent de détecter les redémarrages rapides entre deux sondages.
Une indisponibilité HTTP doit être confirmée par deux échecs consécutifs, sauf si systemd confirme déjà un arrêt ou un
échec ; le retour en ligne attend deux contrôles réussis. Pendant une panne, le message est actualisé chaque minute avec
les heures, la durée, l'état observé et les vérifications automatiques. Le bot ne prétend pas qu'une équipe enquête :
« investigation » désigne ses diagnostics automatiques, et le délai de rétablissement reste inconnu tant qu'il ne peut
pas être établi. Les messages utilisent les emojis disponibles du serveur, sans mention ni notification `@everyone`.
Le bot doit disposer de **Voir le salon**, **Envoyer des messages** et **Intégrer des liens** dans ce salon ;
**Gérer les salons** reste nécessaire pour les compteurs vocaux.

**Suivi des deux serveurs** (`discord-servers.js`) : un embed simple est conservé dans le salon
`9000000000097972766` (`SATURNFN_DISCORD_SERVERS_CHANNEL`) et actualisé toutes les 30 s, sans mentions.
**Matchmaking** vérifie la réponse HTTPS de `/v1/health?servers=1`. **Game** vérifie la connexion TCP au serveur
`192.0.2.72:22` (`SATURNFN_GAME_MONITOR_HOST`, `SATURNFN_GAME_MONITOR_PORT`) : « Host reachable » confirme
la joignabilité de la machine. Si la réponse de santé contient les créneaux dédiés, l'embed affiche également
leur disponibilité réelle (prêts, occupés ou en démarrage). Le simple accès SSH ne prouve pas qu'une partie est prête.
L'identifiant du message est conservé dans `servers.json`, à côté de `SATURNFN_DISCORD_STATE` ; le bot retrouve aussi
son propre embed dans l'historique si ce fichier est absent. Un message supprimé est recréé.
Le bot doit pouvoir **Voir le salon**, **Voir l'historique des messages**, **Envoyer des messages** et **Intégrer des liens**.

Les statuts, compteurs, annonces et le tutoriel sont en anglais ; le journal du bot reste en français.

**Tutoriel Mac** (`discord-tutorial.js`) : un guide complet en Components V2 est publié une seule fois dans
`9000000000002801795` (`SATURNFN_DISCORD_TUTORIAL_CHANNEL`). Il explique le DMG, les invitations, Rosetta, la build
13.40 Mac, la préparation, `chmod +x`, la quarantaine et le lancement du jeu. Les boutons de commandes détaillées et de
dépannage ouvrent des réponses privées ; les autres boutons renvoient au téléchargement, aux invitations et aux bugs.
Les commandes utilisent `$HOME`, sans nom d'utilisateur imposé, et ne modifient que les chemins de SaturnFN.
Le bot conserve l'identifiant dans `tutorial.json`, à côté de `SATURNFN_DISCORD_STATE` (donc
`/var/lib/saturnfn-discord/tutorial.json` sur le VPS), pour ne pas republier après un redémarrage. Une évolution du texte
modifie le message existant ; sa suppression ne déclenche pas de nouvel envoi. Si l'état local manque, l'historique permet
de retrouver le guide du bot avant tout envoi. Autoriser **Voir le salon**, **Voir l'historique des messages** et
**Envoyer des messages** ; aucun intent Message Content n'est nécessaire pour le guide et ses boutons.

**Community Shop** — Après la publication de la boutique du jour dans `9000000000039609500`
(`SATURNFN_DISCORD_DAILY_SHOP_CHANNEL`), le bot propose quatre tenues, deux emotes, une pioche, un planeur,
un revêtement et un accessoire de dos. Le tirage privilégie les favoris, exclut les objets en vente et évite
les propositions des quatorze derniers jours tant que le catalogue le permet.

Chaque membre choisit un ou deux objets. Un nouveau bulletin remplace le précédent jusqu’à minuit UTC.
Les deux objets les plus votés remplacent des objets de même catégorie dans la boutique automatique ou validée
par le staff. Une égalité est départagée par un tirage stable pour la journée. Seuls les objets ayant reçu une voix
peuvent gagner. Le bot enregistre les gagnants provisoires à chaque vote, donc la rotation fonctionne même si le bot
est hors ligne à minuit. Il annonce les résultats à la clôture et retire les bulletins individuels.

**Boutique du lendemain** (`discord-shop.js`) : chaque jour, le bot publie un panneau dans le salon
`9000000000074227089` (`SATURNFN_DISCORD_SHOP_CHANNEL`). Tout membre ayant accès à ce salon peut choisir un emplacement,
chercher un objet par son nom français ou anglais ou par son identifiant, puis sélectionner le résultat. Le brouillon est
commun au salon et conserve les catégories, le nombre d'objets et les prix habituels. Une modification annule sa validation
précédente : il faut cliquer sur **Approve shop** pour programmer la boutique. **Use random** retire la programmation et remet
le tirage automatique. Sans boutique validée, le tirage aléatoire quotidien continue comme avant.

La sélection s'applique à **00:00 UTC le lendemain**, dans le jeu et le launcher, y compris pour vérifier les achats.
Les panneaux d'un ancien jour ne permettent plus de modifier la boutique. Le brouillon, la validation et l'identifiant du
panneau sont persistants : un redémarrage du bot ne perd pas le choix et ne republie pas le panneau du jour.
Le panneau est un message Components V2 : une grille d'images par section (icônes publiques de fortnite-api.com, seul
l'identifiant du cosmétique en sort ; le logo SaturnFN remplace une icône qui n'existe pas), la rareté, le type et le prix de
chaque objet, puis le menu et les boutons. Un panneau plus ancien est converti à sa prochaine mise à jour.
Les boutons fonctionnent sans l'intent privilégié Message Content. Le bot doit avoir **Voir le salon**, **Envoyer des
messages** et **Intégrer des liens** dans ce salon ; aucun rôle d'administration n'est exigé des membres.

Le fichier `SATURNFN_SHOP_SELECTION` est partagé entre le bot et le serveur : `/var/lib/saturnfn-shop/shop.json` sur le VPS,
`Saved/Discord/shop.json` en local par défaut. L'installation donne au bot l'écriture dans ce dossier et au service du jeu
la lecture via le groupe `saturnfn-shop`. Ce fichier reste en place lors d'un déploiement ; le serveur le relit pour chaque
boutique et conserve le tirage automatique si une sélection est devenue invalide après un changement du catalogue.

**Codes d'invitation** (`discord-invites.js`) : le bot tient un panneau épinglé dans #🎫・invitation-codes (`9000000000047593572`,
`SATURNFN_DISCORD_INVITE_CHANNEL`). Le bouton **Request an invite code** vérifie d'abord le compte Discord : refusé s'il a
moins de 30 jours (`SATURNFN_INVITE_MIN_ACCOUNT_DAYS`), s'il n'a pas accepté les règles, si Discord le marque comme spammeur ou si AutoMod a
bloqué son nom. Il ouvre ensuite un formulaire de 5 questions (Mac, comment il a connu SaturnFN, pourquoi, seul compte, règles).
Un membre n'a jamais qu'**un code** : redemander renvoie le même code tant qu'il est inutilisé ; une fois le compte créé, ou si
ce compte est banni ou bloqué, il n'en reçoit plus. Le code part en MP (DM fermés : affiché en privé dans le salon). Au plus
20 codes par heure pour tout le monde (`SATURNFN_DISCORD_INVITES_PER_HOUR`, côté service).

Chaque étape est journalisée dans `9000000000085932908` (`SATURNFN_DISCORD_INVITE_LOG_CHANNEL`) : membre, âge du compte,
arrivée sur le serveur, signaux d'alerte (pas d'avatar, compte de moins de 90 jours, revenu sur le serveur, pseudo finissant par un long nombre), réponses, code et livraison. Le bouton **Revoke code** d'une entrée
(membres qui voient ce salon) rend un code inutilisé invalide et empêche le membre de redemander ; `saturnfn-admin
discord-invites` liste les codes donnés et `saturnfn-admin discord-reset <id Discord>` lui permet de redemander.

Les codes viennent du service (`POST /internal/discord/*`, boucle locale seulement, refusé par Caddy) avec la clé
`SATURNFN_DISCORD_INVITE_KEY`, créée une fois par `install.sh` dans `/etc/saturnfn/discord-invite.env` (root, 600) et lue par
les deux services. Sans cette clé, le bot n'affiche pas le panneau. Le bot doit avoir **Voir le salon**, **Envoyer des
messages**, **Intégrer des liens** et **Épingler des messages** dans #🎫・invitation-codes, et **Envoyer des messages** et **Intégrer des
liens** dans #moderator-logs.

**Filtre d’invitations Discord.** Le bot supprime les messages des membres qui contiennent une invitation `discord.gg`,
`discord.com/invite` ou `discordapp.com/invite`, y compris si le lien a été ajouté après publication. Il lui faut
**Voir le salon** et **Gérer les messages** dans les salons à modérer, ainsi que l’intent **Message Content**.

**Filtre de mots** (`discord-wordfilter.js`) : le bot supprime aussi les messages des membres qui contiennent une insulte
raciste, homophobe ou transphobe, une incitation au suicide (« kys », « suicide-toi »), un slogan nazi, une menace de viol
ou une insulte sur la famille (« ntm », « fdp », « nique ta mère »), en français ou en anglais, y compris après une
modification ou dans un message transféré. Les gros mots ordinaires (putain, merde, con, fuck) restent. Le texte est lu sans
accents ni majuscules, avec les lettres cyrilliques ou grecques qui imitent les latines, les chiffres à la place des lettres
(n1gg3r), les lettres répétées, les caractères invisibles et les lettres espacées (n i g g e r). Chaque suppression est notée
dans #moderator-logs avec la raison et le message sous spoiler ; ce salon-là n'est pas filtré. Pour ajouter un mot, modifier
`RULES` et `Tests/DiscordWordFilterTests.js`. Mêmes droits que le filtre d’invitations, plus **Envoyer des messages** et
**Intégrer des liens** dans #moderator-logs.

**Salon des bugs** (`discord-bugs.js`) : toutes les 5 h, le bot republie dans #📁・bug-reports un rappel (bugs uniquement, capture et étapes pour reproduire, tout troll = ban) et supprime le précédent. Chaque signalement d’un membre est copié avec ses fichiers (8 Mo max, au-delà un lien) dans le salon d’archive du staff (`SATURNFN_DISCORD_BUG_ARCHIVE_CHANNEL`, par défaut 9000000000017957334), sans mention. Il faut au bot Voir le salon, Envoyer et Gérer les messages dans le salon des bugs, et Envoyer, Intégrer des liens et Joindre des fichiers dans l’archive.

**Réponses automatiques** (`discord-faq.js`) : dans #💬・general et #🎫・invitation-codes (`SATURNFN_DISCORD_FAQ_CHANNELS`, identifiants
séparés par des virgules), le bot répond en anglais aux 13 questions fréquentes (gratuit, Windows, amis, bots, compte et code
d'invitation, casier, tricheurs, launcher ouvert, Epic, téléchargement, blocage macOS, build 13.40, chargement long), posées
en anglais ou en français. Il ne répond que s'il est sûr : un message de 2 à 40 mots avec « ? » ou un mot de question au début,
qui désigne exactement un sujet, ni réponse à quelqu'un, ni mention d'un autre membre, d'un rôle ou de `@everyone`. Un sujet
n'est pas redonné dans le même salon avant 15 minutes, et un membre reçoit au plus une réponse par minute. La réponse est un
« reply » qui ne notifie pas l'auteur. Pour ajouter ou changer une réponse, modifier `TOPICS` et `Tests/DiscordFaqTests.js`.
Lire les questions exige l'intent privilégié **Message Content** (portail développeur Discord, onglet Bot) et, dans ces
salons, **Envoyer des messages** et **Voir l'historique des messages**. Si Discord refuse l'intent (code 4014), le bot se
reconnecte sans lire les messages : compteurs et annonces continuent, et le journal le signale.

L'état des incidents et les identifiants des messages sont conservés dans
`/var/lib/saturnfn-discord/status.json` (`SATURNFN_DISCORD_STATE`, dossier systemd privé), pour reprendre le suivi après
un redémarrage du bot. L'installation crée une identité système dédiée `saturnfn-discord`, nécessaire pour que D-Bus
autorise la lecture de l'état du service, sans droit de le redémarrer. Le bot tourne sur le même VPS : pendant une coupure complète de cette machine ou de son réseau,
il ne peut joindre Discord ; il annonce ce qu'il peut constater après son retour. Les alertes ne fournissent pas un
diagnostic certain de toutes les causes possibles ni une surveillance extérieure indépendante du VPS.

Le solde initial est de **3 000 V-Bucks**. Pour ajouter des V-Bucks à un joueur depuis le VPS :

```bash
saturnfn-admin vbucks Nova 1000
```

La commande accepte l'identifiant de connexion, le pseudo ou l'identifiant du compte. Le crédit est gardé en base et appliqué
une seule fois à la prochaine lecture du profil, même si le joueur est hors ligne. Les anciens soldes issus du don automatique
de 10 millions sont migrés vers la nouvelle base en conservant les récompenses et les achats connus ; les soldes personnalisés
qui ne correspondent pas à cet ancien calcul sont conservés.

Pour le lancer sur le Mac (essais avec `SATURN_SERVER_URL=http://127.0.0.1:3560`). Il lit le contenu du lobby dans `Tools/Lobby` et les
données du build dans `Saved/Lobby` ; sans adresse publique ni certificat, son XMPP (5222) et son QoS (3552) restent sur `127.0.0.1` :

```bash
SATURNFN_DATA=Saved/ServerTest node --disable-warning=ExperimentalWarning Server/Multiplayer/server.js
```

| Variable | Rôle |
|---|---|
| `SATURNFN_PUBLIC_URL` | `https://<domaine>` : adresse du WebSocket de matchmaking, hôte XMPP et QoS donnés au jeu, écoute publique du XMPP et du QoS |
| `SATURNFN_TLS_CERT`, `SATURNFN_TLS_KEY` | Certificat du domaine pour le STARTTLS du XMPP (copie de celui de Caddy, faite par `saturnfn-tls-sync`) |
| `SATURNFN_XMPP_PORT`, `SATURNFN_QOS_PORT` | 5222 et 3552 par défaut ; 0 les désactive |
| `SATURNFN_QOS_ADDRESS` | Adresse IPv4 donnée au jeu pour son QoS (par défaut, celle du domaine) |
| `SATURNFN_DISCORD_WEBHOOK` | Webhook Discord des signalements et bans (`https://discord.com/api/webhooks/…`) ; secret, dans `/etc/saturnfn/anticheat.env` sur le VPS |
| `SATURNFN_ANTICHEAT_BAN_DAYS` | Durée d'un ban automatique (30 jours par défaut) |
| `SATURNFN_ANTICHEAT_HOST_BANS` | Quota quotidien de sanctions attribuées à un témoin (3 par défaut) ; au-delà, ses rapports restent à vérifier |
| `SATURNFN_ANTICHEAT_AIM_BANS` | `1` : permet aussi un ban de visée après confirmation indépendante (par défaut, l'admin décide sur Discord) |
| `SATURNFN_GAME_DATA` | Dossier de `cosmetics.json`, `cosmetic-metadata.json` et `keys.json` (par défaut à côté du service, ou `Saved/Lobby` dans le repo) |
