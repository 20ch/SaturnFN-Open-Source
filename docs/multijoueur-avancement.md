# Multijoueur SaturnFN : avancement

Suivi de la mise en œuvre de [architecture-multijoueur-mac-vps.md](architecture-multijoueur-mac-vps.md). Les numéros `§` renvoient à ce document. À mettre à jour à chaque étape.

Dernière mise à jour : 14 novembre 2026 (décisions des parties BR tirées par le VPS).

## Où on en est en une phrase

**Tout le lobby tourne sur le VPS** : le jeu de chaque Mac s'y connecte directement (connexion, casier, contenu, amis, groupes, XMPP, matchmaking). La préparation de l'équipement des parties passe aussi sur le serveur ; le moteur distribué n'embarque plus l'extracteur de paquets, les clés ni les catalogues complets. **La simulation des parties tourne sur le Mac élu parmi les joueurs**. La file collective, le relais automatique, la réélection avant `running` et le service anti-triche sont déployés sur le VPS ; le launcher **1.3.0-arena.9 est publié sur le canal officiel**, vérifié le 22 octobre 2026. Une partie complète avec plusieurs vrais clients Fortnite sur des Macs différents et la reprise d'une partie déjà commencée restent à valider ou développer selon les points ci-dessous.

## Décisions des parties Solo, Duo et Squads sur le VPS, 14/11/2026

Demande : « met tout ce que tu peux sur le vps au lieu du mac des joueurs ». Le VPS est un Linux sans GPU : il ne peut pas faire
tourner Fortnite Mac, donc la simulation, le rendu, les bots et le loot restent sur le Mac élu (aucun gain de FPS possible par cette
voie ; seul un Mac serveur dédié retirerait la partie des Macs des joueurs). Choix de l'admin : faire décider par le VPS tout ce que
l'hôte tirait au hasard dans les parties BR normales, comme le fait déjà LateGame.

- [x] **Plan BR tiré par le VPS** (`Server/Multiplayer/br-plan.js`) : graine de 64 bits, nombre de bots (15, moins s'il manque de
  place), centres des 10 phases de tempête (sur la terre, chaque cercle dans le précédent), cap et décalage du bus. Même graine et même
  partie = même plan (rejouable par l'admin). Envoyé **à l'hôte seulement** (`nativeConfig.br` + `brPlanHash`), aussi lors d'une
  réélection avant `running` ; un invité n'en reçoit rien.
- [x] **Adaptateur Mac** (`Tools/Match/native-config.js`) : vérifie le plan, écrit `br-plan.txt`, passe `--br-plan` et `--bots`.
  Un ancien moteur ignore le champ `br` et garde son hasard local. `start.js` (essais locaux) utilise le même code de tirage.
- [x] **Hôte natif** (`FortBattleRoyalePlan.h`, `FortAthenaMatch.cpp`) : la graine alimente le loot, les bots (apparence, atterrissage,
  comportement), et les secours tempête/bus ; le bus natif est replacé sur la ligne du plan (longueur, vitesse et altitude du jeu) ;
  chaque centre de tempête est écrit dans l'indicateur natif dès que la phase commence, ramené dans le cercle réel si besoin, et
  rétabli si le jeu remet le sien. Tout plan illisible refuse de lancer la partie.
- [x] **Récompenses** (`fair-play.js`) : le plafond d'éliminations utilise le nombre exact de bots du plan.
- [x] **Vérifié en jeu (deux parties Solo locales, 14/11)** : plan lu (4 bots, 10 centres) ; bus natif replacé deux fois (caps 109° et
  198° au lieu de -23° et -133°, joueur éjecté exactement sur la ligne du plan) ; tempête 185 000 → 80 000 → 40 000 → 20 000 uu ; la
  phase 2 part bien du centre 1 du plan et prend exactement son centre 2 ; le jeu n'a jamais remis son propre centre.
- [ ] **Pas encore vérifié** : les phases 3 à 10 (rayons au-delà de 20 000 estimés par moitiés, centres toujours ramenés dans le cercle
  réel), une partie lancée par le VPS publié, une partie à plusieurs Macs.
- [x] **Déployé le 14/11** : service du VPS (`br-plan.js`, `matchmaking.js`, `fair-play.js`, sauvegarde `/var/backups/saturnfn/br-plan-20261114T172600Z`)
  et moteur `2026.11.14.172618-2b79cdc` publié.
- Déjà sur le VPS avant : lobby, matchmaking, élection de l'hôte, plans LateGame, XP de saison (temps, éliminations, victoire),
  jugement anti-triche. Restent sur le Mac par nature : simulation, rendu, IA des bots, loot au sol, détection anti-triche.

## Inventaire des invités après la mise à jour du 10/11, 12/11/2026

**Publié le 12 novembre à 20 h 43 (Europe/Zurich), moteur `2026.11.12.194236-21274e7`.
Service `saturnfn` redémarré ; essai du changement d'arme en invité à faire après relance de Fortnite.**

Les logs de `saturnfn-crash.zip` montrent que le joueur reçoit son équipement LateGame en invité
(`FortniteGame.log`, 19:29:39), alors qu'il utilise des soins et un sniper lorsqu'il est hôte
(`match-host.log`, 19:25:35–45). Les messages `ActionPlayerChangeEquipment` apparaissent seulement
pendant la sortie du bus, y compris dans la session hôte qui fonctionne ensuite : ils ne prouvent
pas un verrouillage durable.

Le commit `495b495` réservait `HandleInventoryLocalUpdate` aux contrôleurs avec un `LocalPlayer`.
Or, dans le binaire Mac CL 14190742, cette fonction (`0x341ea90`) appelle d'abord `0x341ec20`,
qui reconstruit les tables GUID → entrée et GUID → instance. Les invités et les bots ont aussi
besoin de cette maintenance native après les ajouts et retraits. `FFortInventory::Update` la
rétablit avant la réplication ; les callbacks explicites d'interface restent réservés au joueur local.

Compilation et `make -f Makefile.mac test test-match` réussis (25 tests de lancement).
Le ZIP publié a été téléchargé par HTTPS et son SHA256 vérifié ; le manifeste conserve les entrées
du launcher et des cosmétiques. Le service redémarré répond normalement à `/v1/health`.
Manifeste précédent : `/var/backups/saturnfn/inventory-20261112T194240Z/manifest.json`.
Cela corrige une régression démontrée du code ; les logs seuls ne prouvent pas qu'elle explique
tous les refus d'équipement. Vérifier après relance : changement entre les cinq emplacements,
pioche, soin, ramassage et abandon d'arme depuis un Mac invité, puis après échange des rôles d'hôte.

## L'hôte ne voit jamais l'IP des invités, 07/11/2026

- [x] **Vérifié dans le code** : toute partie à plusieurs passe par le relais du VPS ; le Mac hôte ne voit chaque invité que comme
  `127.0.0.1:<port>`, et un invité ne peut annoncer au VPS que `127.0.0.1`. L'hôte ne reçoit que les ID de compte, pseudos,
  cosmétiques et le plan LateGame, jamais d'adresse, d'identifiant de connexion ni d'e-mail. Test :
  `Tests/MultiplayerQueueTests.js` (« the elected host never receives a guest network address… »).
- [x] **Redirection par un hôte modifié bloquée** : un hôte pouvait envoyer `ClientTravel` vers sa propre IP pour que le jeu de
  l'invité s'y connecte en direct. La dylib remplace `UIpNetDriver::InitConnect` (emplacement 81 des deux tables IpNetDriver,
  RVA 0x968450) et refuse toute connexion de partie hors de `127.0.0.0/8` (`Tools/Match/MacJoinGuard.h`), à chaque lancement.
  Vérifié dans le jeu sur ce Mac : `open 203.0.113.9` → « error initializing the network stack », aucune socket, retour au menu ;
  `open 127.0.0.1:7777` → connexion normale. L'essai deux Macs en direct exige `SATURNFN_DIRECT_JOIN=1`. À publier dans un moteur.

## Invité qui ne casse rien, absent de la carte, mouvements et danses saccadés, essai Duo du 04/11/2026

**État : corrigé dans les sources le 5 novembre 2026 (moteur et `LocalServiceRedirect.dylib`), pas encore publié.
Vérifié sur ce Mac dans une vraie partie Duo locale (activation par la RPC serveur, refus renvoyé au client,
changement d'équipe natif, bot placé dans l'équipe de l'hôte) ; à confirmer à deux Macs.**

L'essai du 4 novembre (cet hôte, invité `ally_baba12`) est le premier où l'invité joue toute la partie : pion
reconnu, mouvements acquittés, saut du bus. Restaient quatre problèmes, chacun prouvé dans les journaux et le binaire.

- [x] **L'invité ne cassait rien** : `UAbilitySystemComponent::InternalServerTryActiveAbility` (slot 275,
  `0x5e0240`) est un corps vide dans ce client (`WITH_SERVER_CODE`). `ServerTryActivateAbility`, sa variante avec
  événement et le lot d'RPC de Fortnite y aboutissent tous : le jeu de l'invité prédisait ses coups de pioche, tirs,
  soins et sprints, l'hôte ne les lançait jamais (journal de l'hôte : `GAB_Melee_ImpactCombo_Athena is overriding
  pending replicated target data` à chaque coup). `Tools/Match/MacAbilityActivation.h` porte le corps du moteur
  (spec du client, refus des capacités réservées au serveur, `InternalTryActivateAbility` `0x5da3c0` avec la clé de
  prédiction du client, `ClientActivateAbilityFailed` sinon) ; la dylib remplace le stub au chargement. Vérifié en
  partie : la pioche s'active par la RPC serveur (`ActiveCount` 0 → 1) et un refus arrive au client avec sa clé.
- [x] **L'hôte ne voyait pas son coéquipier sur la carte** : `PickTeam` met chaque joueur qui rejoint dans sa propre
  équipe (« Adding ally_baba12 to team 4 »), puis l'hôte ne changeait que `TeamIndex`/`SquadId`. `PlayerTeam` et
  `PlayerTeamPrivate` restaient ceux de l'équipe 4 : l'équipe de l'hôte ne listait pas l'invité. Le roster passe
  maintenant par `AFortGameModeAthena::AttemptChangeTeam` (slot 357), qui déplace aussi les acteurs d'équipe.
  Ensuite, la carte place un coéquipier à `LatentRepPlayerData.CurrentLocation` (`GetLocation` `0x29be930`), que
  seuls les clients calculent (porte `Role > AutonomousProxy` dans le tick du GameState, `0x28d9004`) : l'hôte le
  dessinait à l'origine. La dylib lève la porte et, sur l'hôte seulement, remplit position et orientation depuis les
  pions sans toucher `LastRepLocation`, que la mise à jour serveur compare pour répliquer (`MacTeamMap.h`).
- [x] **Mouvements et danses saccadés vus de l'hôte** : `DefaultGame.ini` fait envoyer les mouvements à 20 par
  seconde (15 au-delà de 24 joueurs, 12 à l'arrêt). Sur un serveur listen, `ACharacter::PossessedBy` laisse les
  mouvements de l'invité animer son pion : l'hôte le voyait marcher à 20 images par seconde et danser à 12.
  L'observateur de chaque invité règle sa cadence sur les valeurs du moteur (60, 45 en partie pleine, 60 à l'arrêt ;
  `FortMoveCadence.h`). Le relais du VPS accepte 8 000 paquets par seconde et par participant.
- [x] Les corrections de position côté invité venaient en grande partie des capacités jamais lancées sur l'hôte
  (sprint, ralentissement pendant les coups de pioche). Les pics « ServerMove: TimeStamp expired » restants
  coïncident avec les gels de l'hôte pendant l'apparition des bots en fin d'échauffement (360–840 ms).
- [ ] Publier le moteur et refaire un Duo à deux Macs : casser, tirer et se soigner en invité, se voir sur la carte
  (minicarte et carte M des deux côtés), regarder l'invité marcher et danser depuis l'hôte.

## Joueurs distants immobiles sur l'hôte, 01/11/2026

**État : publié le 2 novembre 2026 dans le moteur `2026.11.02.201759-7cc89a3` (launcher 1.3.0-arena.20).
La validation dans une nouvelle partie à deux Macs reste à faire.**

Les essais du 1er novembre dans le `match-host.log` du moteur installé montrent des invités habillés, visibles et
à 1–2 m de l'hôte, mais immobiles et toujours « pawn not acknowledged », malgré les renvois de `ClientRestart`.
Le journal du jeu invité montre des mouvements en attente qui dépassent la limite de 96, avec 0 % de perte réseau.

- [x] **Confirmation de possession ignorée** (cause prouvée dans le binaire Mac CL 14190742) : l'exec de
  `ServerAcknowledgePossession` (`0x72e23e0`) valide le pawn puis appelle le slot virtuel 277. L'override Athena
  (`0x22c8340`) est vide. `NativeMacMatch.cpp` redirige ce slot vers l'implémentation conservée d'`APlayerController`
  (`0x6de4670`), qui écrit `AcknowledgedPawn` et garde la remise à zéro native de la prédiction. Le contrôle du UUID,
  des octets attendus et du pointeur d'origine empêche d'appliquer ce routage à un autre build. La confirmation
  vient toujours du RPC de l'invité ; l'hôte ne l'invente pas à l'apparition du pawn.
- [x] **Accusés de mouvement** : le graphe de réplication appelle déjà le slot 445 du contrôleur
  (`0x6de57d0`), qui exige `Pawn == AcknowledgedPawn` avant d'appeler le composant de mouvement. Son contrôle du
  mode réseau utilise bien le NetDriver serveur. Aucun second envoi d'accusés n'est ajouté.
- [x] **Test de régression** : routage du RPC vers la méthode conservée, aucune confirmation avant le RPC,
  isolation de deux contrôleurs, validation conservée, pawn nul, réinstallation et rejet d'un pointeur inattendu.
  Compilation et signature de la dylib, `make -f Makefile.mac test test-lobby` et les 19 tests de
  `Tests/MatchHostTests.js` validés localement (Node 24 pour le lobby).
- [x] Moteur publié avec le launcher 1.3.0-arena.20 ; manifeste, SHA256 transférés et téléchargements HTTPS vérifiés.
- [ ] Refaire une partie à deux Macs : `[Guests]` doit passer à « pawn acknowledged »,
  les positions doivent changer et les derniers mouvements/accusés devenir récents. Vérifier que les joueurs se
  voient bouger et que l'invité n'accumule plus les avertissements des 96 mouvements en attente.

## Manettes, 01/11/2026

**État : commit 41662ee, moteur `2026.11.01.005350-41662ee` publié le 1er novembre 2026 (launcher 1.3.0-arena.18 et
pak de la hache inchangés), manifeste sauvegardé dans `/var/backups/saturnfn/engine-11d4af6-20261101T005406Z` ;
manifeste, SHA256 et requêtes `Range` vérifiés en HTTPS. Tests d'avant publication verts
(`make -f Makefile.mac test-multiplayer test-lobby test test-match`, `Tests/MatchHostTests.js`). Essayé avec une
DualSense en USB sur l'écran des modes ; pas encore en partie, ni avec une manette Xbox ou une DualSense en Bluetooth.**

La dylib bloquait toutes les manettes pour écarter la collection joystick d'un clavier Keychron HE. Les manettes que
connaît le framework GameController d'Apple (DualSense, DualShock 4, Xbox, Switch Pro, MFi) passent maintenant par lui
et arrivent au moteur comme ses propres manettes HID (`Tools/Lobby/MacGameControllers.mm`) ; le chemin HID du moteur
garde les autres manettes, sans les claviers et souris. `FORT_LOBBY_DISABLE_GAMEPAD=1` remet le clavier/souris seul.
Les joueurs relancent SaturnFN pour télécharger le moteur ; la manette ne répond que quand Fortnite est au premier plan.

## Synchronisation, escouade et apparition en Duo, essai du 31/10/2026 (soir, 2)

**État : commit 11d4af6, moteur `2026.10.31.224907-11d4af6` publié le 31 octobre 2026 (launcher 1.3.0-arena.18 et
pak de la hache inchangés), manifeste sauvegardé dans `/var/backups/saturnfn/engine-d1100f2-20261031T224924Z` ;
manifeste, SHA256 et requêtes `Range` vérifiés en HTTPS. Tests d'avant publication verts
(`make -f Makefile.mac test-multiplayer test-lobby test test-match`, `Tests/MatchHostTests.js`). Pas encore essayé en
partie : les deux joueurs relancent SaturnFN pour télécharger le moteur.**

Retour de l'essai (ce Mac invité, hôte : le testeur, 18:17–18:20 UTC) : l'hôte voit l'invité « laguer », il ne le
voit pas au début, l'invité est sous l'île d'échauffement, il n'y a pas l'équipe en haut à gauche et l'invité ne
peut rien casser.

- **Réseau sain** (journal de l'invité) : ping 29 à 36 ms, 0 % de perte, gigue inférieure à 5 ms. Le relais WebSocket
  du VPS n'est pas en cause.
- **L'hôte n'accuse jamais les mouvements de l'invité** (prouvé côté invité) : 19 fois
  `CreateSavedMove: Hit limit of 96 saved moves` en une minute, et une seule correction (11,55 m) pendant toute la
  partie. Sans accusés ni corrections, le jeu de l'invité prédit seul. Il tombe sous l'île encore en chargement,
  l'hôte le voit ailleurs, et l'hôte refuse ses coups, jugés depuis sa propre position. La cause exacte côté hôte
  n'est pas prouvée : elle demande le journal de l'hôte (voir plus bas).
- [x] **Poignée de main de possession** (défaut prouvé) : à l'arrivée, le `ClientRestart` de l'invité échoue deux fois
  (`Quickbars are invalid`), le jeu attend alors ses quickbars et demande au serveur de le renvoyer
  (`ServerCheckClientPossessionReliable`). Or l'hôte écrivait lui-même `AcknowledgedPawn` pour l'invité : le serveur
  croyait la possession déjà confirmée et ne renvoyait jamais rien. Désormais seul le joueur de l'hôte est confirmé
  d'office. Le moteur renvoie le `ClientRestart` à l'invité jusqu'à sa confirmation, et l'hôte le renvoie aussi
  toutes les 5 s si l'invité reste muet (6 fois au plus). Le second `ClientRestart` envoyé en double à l'invité est
  supprimé (`FortPlayerBootstrap.cpp`).
- [x] **Équipe en haut à gauche** (cause prouvée dans le binaire) : le panneau lit les escouades du GameState, remplies
  par `AFortGameStateAthena::NotifyGameMemberAdded` (RVA 0x28bb040) pour chaque entrée répliquée de
  `GameMemberInfoArray`. Le mode de jeu d'un serveur y inscrit chaque joueur, mais ce code est retiré du client Mac, et
  `OnRep_SquadId` n'inscrit rien hors `NM_Client`. L'hôte inscrit maintenant chaque humain (`FortGameMembers.h`) :
  l'entrée part aux invités, et l'hôte appelle lui-même `NotifyGameMemberAdded` pour son propre jeu.
- [x] **Coéquipiers ensemble au départ** : le deuxième joueur d'une équipe apparaît à 1,3 m du premier, sur le même
  point de départ de l'échauffement, au lieu d'un point tiré au hasard (l'invité de l'essai du 31/10 était à 182 m).
- [x] **Relevé `[Guests]` enrichi** : possession confirmée ou non, et, côté serveur, quand l'hôte a accepté le dernier
  mouvement de l'invité, envoyé le dernier accusé et la dernière correction.
- [x] Publier le moteur.
- [ ] Refaire l'essai Duo et récupérer **les journaux des deux Macs** : chez l'hôte,
  `~/Library/Application Support/SaturnFN/engine/Saved/Lobby/match-host.log` (lignes `[Guests]`) et
  `~/Library/Logs/FortniteGame/FortniteGame.log` ; chez l'invité, `FortniteGame.log`. Si `[Guests]` montre « last move
  0.0 s ago » mais « ack never », l'hôte reçoit les mouvements sans les accuser. Si « pawn not acknowledged » reste
  affiché, l'invité ne termine pas son `ClientRestart`.
- [ ] « L'invité ne peut rien casser » : probablement une conséquence de la désynchronisation, pas prouvé.

## Crash de l'invité et inventaire jamais envoyé, essai Duo du 31/10/2026 (soir)

**État : correctif de l'inventaire (d1100f2) publié le 31 octobre 2026 dans le moteur `2026.10.31.175636-d1100f2`
(launcher 1.3.0-arena.18 et pak de la hache inchangés), manifeste sauvegardé dans
`/var/backups/saturnfn/engine-77983dd-20261031T175704Z` ; manifeste, SHA256 et requêtes `Range` vérifiés en HTTPS.
Tests d'avant publication verts. Pas encore essayé en partie. Cause du crash de l'invité pas encore prouvée.**

Essai Duo par le VPS (hôte : ce Mac, invité : `46ae33c9…`). L'invité est arrivé (`Join succeeded` à 17:27:41 UTC,
son propre casier `CID_245` appliqué), son groupe est passé « InGame » à 17:27:42.9, puis son Fortnite s'est fermé
avant 17:27:45 (`Match duo: role=guest event=ended` sur le VPS). L'hôte a gardé la connexion jusqu'au délai de 90 s
(263 canaux ouverts : la réplication du monde vers l'invité marchait). Le relevé `[Guests]` montre son pawn immobile.

- [x] **Inventaire de l'invité jamais envoyé** (prouvé) : dès l'arrivée de l'invité, le jeu de l'hôte répète
  `LogNetFastTArray: OldMap size (0) does not match item count (6)`, soit les 6 objets de départ de l'invité. Le
  serveur ne réécrit un `FFastArraySerializer` que si son `ArrayReplicationKey` (+0x54, comparé à l'état de la
  connexion) a bougé. Or `MarkItemDirty`/`MarkArrayDirty` sont inlinés dans le client, et l'appel
  `InvokeFunction("MarkArrayDirty")` de `FFortInventory::Update` ne faisait rien (ce n'est pas une UFunction : le nom
  n'existe pas dans le binaire). Correctif : `MarkFastArrayDirty` (`FortInventory.h`) avance la clé de la liste après
  un ajout ou un retrait, et aussi celle de l'entrée (+0x4) après un changement de quantité ou de munitions
  chargées. Une nouvelle entrée garde `ReplicationID` -1 : le writer du serveur lui donne son ID (vérifié dans le
  désassemblage). Offsets lus par réflexion (`ArrayReplicationKey` 0x54, `ReplicationKey` 0x4, confirmés dans les
  tables de réflexion du binaire). Le même avertissement apparaissait déjà avec le replay (`DemoNetDriver`).
- [ ] **Crash de l'invité** : pas de pile d'appel côté hôte ni VPS. Différences depuis l'essai du 27/10 où l'invité
  (ce Mac) avait tenu une minute : la hache Léviathan de l'hôte avec ses shaders Metal et effets Niagara d'origine
  (arena.17-18), le casier propre de l'invité, et le matériel de l'invité. Le dylib injecté chez l'invité n'a pas
  changé depuis. Il faut le journal de l'invité : les trois `~/Library/Logs/FortniteGame/FortniteGame*.log` les plus
  récents et un éventuel `~/Library/Logs/DiagnosticReports/FortniteClient*`.
- [x] Publier un moteur avec le correctif de l'inventaire.
- [ ] Refaire l'essai Duo (les deux joueurs relancent SaturnFN pour télécharger le moteur) et récupérer le journal
  de l'invité s'il plante encore.

## Casier de chaque joueur et relevé des invités du 31/10/2026

**État : déployé le 31 octobre 2026. `matchmaking.js` installé seul sur le VPS (les données du build du Mac
diffèrent de celles du VPS, donc pas de `deploy.sh` complet), ancien fichier dans
`/var/backups/saturnfn/guest-lockers-20261031T132239Z`, service redémarré sans partie ni joueur en jeu. Moteur
`2026.10.31.132323-77983dd` publié (launcher 1.3.0-arena.18 inchangé), manifeste sauvegardé dans
`/var/backups/saturnfn/engine-4f08065-20261031T132416Z` ; manifeste, SHA256 et requêtes `Range` vérifiés en HTTPS.
Pas encore essayé avec deux Macs.**

Retour de l'essai à deux : l'invité avait le skin de l'hôte, n'avait pas la carte et buguait, et l'hôte ne le voyait pas.

- [x] **Skin de l'hôte sur l'invité** : le VPS n'envoyait à l'hôte que son propre casier, et l'hôte l'appliquait à
  chaque joueur humain (le journal de l'hôte du 23/10 montre l'invité habillé en `CID_434`, le skin de l'hôte).
  Désormais la configuration de l'hôte élu contient `players` (compte et casier de chaque participant), `host.js`
  l'écrit dans `player-cosmetics.txt` (une directive par ligne : `<compte> item|path|style <Membre> …`) et l'hôte
  natif (`FortPlayerCosmetics.h`, `FFortPlayerBootstrap::CosmeticsFor`) habille chaque pawn avec le casier de son
  compte : skin, sac, pioche (y compris l'arme de récolte), planeur, traînée, emotes et styles. Les anciens
  moteurs ignorent ce champ ; un nouveau moteur sans ce champ garde l'ancien comportement.
- [x] **Relevé des invités** dans `match-host.log`, toutes les 5 s (`[Guests]`) : pawn, position, distance parcourue,
  mode de déplacement, nombre de parties de tenue chargées, visible ou caché, distance au pawn de l'hôte. Les
  arrivées nomment le compte et précisent « joined from another Mac ».
- [ ] **Hôte qui ne voit pas l'invité, invité qui bugue, carte absente chez l'invité** : causes pas encore prouvées.
  Le prochain essai à deux Macs avec ce moteur doit fournir le `match-host.log` de l'hôte et le `FortniteGame.log`
  de l'invité (`~/Library/Logs/FortniteGame/`).
- [x] Déployer `matchmaking.js` sur le VPS et publier le moteur.
- [x] Refaire l'essai à deux Macs (31/10 au soir : l'invité porte bien son casier, puis son jeu plante ; voir la
  section précédente).

## Graphismes patate du 25/10/2026

**État : launcher 1.3.0-arena.13 et moteur `2026.10.25.191635-df19879` publiés le 25 octobre 2026 (avec le papier
bulle, paks non signés acceptés). Service du VPS inchangé. Manifeste, SHA256 et requêtes `Range` vérifiés en HTTPS.
Vérifié avant publication dans une vraie partie Solo sans bots sur un M1 8 Go.**

- [x] Le mode Performance devient « graphismes patate » (`Tools/Lobby/performance.js`, 29 variables) : tous les
  groupes au minimum, effets et ombrage compris, résolution 3D du jeu conservée, occlusion HZB, distance et niveaux de détail
  au minimum, ni végétation, ni bloom, ni brouillard, ni reflets, pas de replay automatique, et **aucune limite de
  FPS** (`t.MaxFPS` 0, V-Sync coupée). L'hôte applique le profil au lobby puis une seconde fois dans la carte
  (Fortnite remet `r.SkeletalMeshLODBias` en quittant le lobby, ce qui annulait l'ancien réglage).
- [x] Mesures (profils CSV, même vue de l'île de départ) : environ 68 FPS en réglages Bas habituels, 70 avec l'ancien
  mode Performance, 79 en graphismes patate (médiane 73 → 85), 6 à 7 % des images au-delà de 100 FPS.
- [x] Publier le moteur et le launcher (1.3.0-arena.13).
- [ ] Relancer SaturnFN pour installer 1.3.0-arena.13, puis vérifier une partie lancée depuis le launcher.

## Mode performance, barre de niveau et XP en partie du 25/10/2026

**État : launcher 1.3.0-arena.12 et moteur `2026.10.25.154616-2350672` publiés le 25 octobre 2026, service du VPS
déployé juste avant (fichiers identiques aux sources). Manifeste, SHA256 et requêtes `Range` vérifiés en HTTPS.**

- [x] **Mode performance** dans les Réglages du launcher : l'hôte règle les variables du jeu par la console avant le
  départ en partie (le client Mac ignore les fichiers ini passés en ligne de commande).
- [x] **Barre de niveau du HUD et gains d'XP en partie** chez l'hôte ; le VPS crédite cette XP à la saison, plafonnée
  par minute de partie (`fair-play.js`), sans V-Bucks.
- [ ] Relancer SaturnFN pour installer 1.3.0-arena.12, puis vérifier en partie le mode performance et l'XP gagnée.

## Île d'échauffement et POI flous sur l'hôte du 24/10/2026

**État : launcher 1.3.0-arena.11 et moteur `2026.10.23.231243-037760b` publiés le 24 octobre 2026 (le moteur
`2026.10.23.230750-8c03676`, même code, l'avait précédé). Manifeste, SHA256 et requêtes `Range` vérifiés en HTTPS ;
service du VPS et site déjà identiques aux sources.**

- [x] **Île d'échauffement et POI d'inondation « en 140p » chez l'hôte** : le HLOD (version basse définition) de
  chaque fondation restait affiché à toute distance par-dessus le niveau détaillé. Le jeu ne relance la transition
  vers le niveau détaillé que chez les clients ; l'hôte le fait maintenant lui-même. Essai Solo : 143 HLOD relancés,
  île et scierie nettes. Détails : [Tools/Match/README.md](../Tools/Match/README.md).
- [ ] Relancer SaturnFN pour télécharger le moteur, puis vérifier en partie depuis le launcher.

## Réplication vers les invités du 23/10/2026

**État : moteur `2026.10.23.213833-81ec11a` publié le 23 octobre 2026 (launcher 1.3.0-arena.10 inchangé), manifeste
et SHA256 vérifiés en HTTPS.**

- [x] **Invité bloqué sur l'écran de chargement en Duo** : l'hôte n'avait jamais répliqué le monde. Le `TickFlush` du
  client Mac a perdu son appel à `ServerReplicateActors` (code serveur retiré à la compilation) ; l'invité ne recevait
  que son contrôleur et son pawn, jamais les fondations que son écran de chargement attend. L'hôte lance maintenant
  le ReplicationGraph à chaque image dès qu'un invité est connecté. Détails :
  [correctifs-matchmaking.md](correctifs-matchmaking.md#invité-bloqué-sur-lécran-de-chargement-23-octobre-2026).
- [ ] **À confirmer en Duo sur deux Macs** : l'invité quitte l'écran de chargement, voit les autres joueurs et la carte.
  Les deux joueurs doivent relancer SaturnFN pour télécharger le moteur.

## Correctif anticheat du 04/11/2026

Correctif dans les sources locales ; le déploiement du service et la publication du moteur restent à faire, dans cet ordre.

- Chaque invité lance `FortExternalServer --anticheat-observer` pour contrôler les déplacements des joueurs humains répliqués,
  y compris ceux de l'hôte. Tous les participants reçoivent la liste des comptes réservés. L'observateur ne lance pas de
  serveur, ne voyage pas à la place du jeu et ne modifie aucun joueur.
- Les fenêtres de vitesse concernent uniquement la marche au sol. La propulsion d'un bounce pad ne compte plus comme une
  vitesse de marche impossible ; les transitions depuis un véhicule, un planeur, l'eau ou une tyrolienne réinitialisent les
  mesures et accordent une grâce. Les interruptions d'échantillonnage ne deviennent pas des téléportations. Chez les invités,
  une preuve de vol exige des déplacements répliqués dont l'horodatage avance ; les positions réseau figées sont ignorées.
- Le VPS exige deux témoins distincts, autres que le joueur accusé, ayant signalé la même détection avec le verdict `cheat`
  dans les 30 dernières secondes. Il vérifie leur partie, leur connexion et leur éligibilité. Une répétition par le même
  compte ou un verdict `suspect` ne confirme rien. À deux joueurs, les rapports restent soumis à l'admin.
- Les détections seules ne remettent plus le joueur au sol et ne l'expulsent plus localement. Le VPS applique une sanction
  seulement après confirmation ; la visée reste soumise à l'admin par défaut.
- À vérifier en partie réelle : véhicule rapide avec entrée/sortie, bounce pad et atterrissage, puis trois Macs pour
  confirmer les signalements indépendants, y compris lorsque le joueur accusé héberge.

## Version initiale : anti-triche en jeu, bans et Discord du 22/10/2026

Le fonctionnement ci-dessous décrit la version publiée le 22 octobre ; le correctif du 4 novembre ci-dessus remplace
les sanctions sur le seul constat de l'hôte et les contrôles de déplacement concernés.

**État : service déployé (schéma 11), moteur `2026.10.22.152042-67a3a7c` et launcher 1.3.0-arena.8 publiés le
22 octobre 2026. Validation : 176 tests du service, 41 tests de partie dont 17 du script d'hôte, 297 tests du launcher
sous Node 24 et tests natifs des règles. Les 17 modules du service ont les mêmes SHA256 que les sources.
Le ZIP universel a passé l'extraction et les contrôles de signature dans Electron ; le manifeste et les archives HTTPS
sont vérifiés. Pas encore essayé dans une vraie partie.**

- [x] **Moteur de l'hôte** (`FortAntiCheat.h`, règles pures dans `FortAntiCheatRules.h`) : au départ du bus, active la correction
  de vitesse du moteur Unreal (`bMovementTimeDiscrepancyDetection`/`Resolution`, `ClientAuthorativePosition` à faux, sur l'objet
  par défaut et celui du monde) ; puis 10 fois par seconde, pour chaque joueur humain, lit la position et le mode de déplacement
  calculés par la simulation de l'hôte (un cheat client ne compte que si l'hôte l'a accepté). Bus, véhicule, tyrolienne, chute
  libre, planeur, eau et mort sont exemptés, avec 2 s de grâce à la sortie.
  - **Vol** : en l'air 3 s sans tomber alors que la gravité ferait descendre d'au moins 20 % de g·(1,5 s)², et rien sous les pieds
    à moins de 4 m (un joueur coincé n'est pas un tricheur) : remis au sol ; 6 s ou une 3ᵉ remise au sol : triche.
  - **Vitesse** : moyenne au sol sur 2 s au-delà de 1,6 × `MaxWalkSpeed` + 1,5 m/s, 3 fenêtres de suite (6 s) : triche. Un pic de
    lag remplit une seule fenêtre.
  - **Téléportation** : 30 m en un pas de moins de 500 ms alors que le joueur bougeait normalement juste avant (après un arrêt
    réseau, le rattrapage est légitime) : remis à sa place, triche.
  - **Visée** : grands mouvements (≥ 25° en ≤ 70 ms) qui s'arrêtent net sur une cible visible à 8–120 m (6 dont 40 % des grands
    mouvements : suspicion ; 15 et 60 % : triche), et suivis d'une cible qui traverse à ≥ 40°/s sans écart de plus de 0,3° (4 :
    suspicion, 10 : triche). La caméra à l'épaule est prise en compte (marge de 70 cm).
  - Un invité pris en triche de déplacement est renvoyé au lobby avec « SaturnFN Anti-Cheat : triche détectée (…) ». Le joueur de
    l'hôte reste (le VPS termine la partie s'il le bannit). Chaque constat part une fois par niveau (`FORT_LOBBY_EVENT` `anticheat`).
- [x] **Relais** : `Tools/Match/host.js` puis le launcher (`match-agent.ts`) vérifient la forme (compte, nom de détection, mesures
  numériques) et transmettent ; le VPS juge.
- [x] **VPS** (`anti-cheat.js`, schéma 11 : `bans`, `cheat_reports`, `moderation_outbox`) : seul l'hôte d'une partie en cours peut
  signaler, et seulement ses propres joueurs. Ban automatique de **30 jours** pour vol, vitesse et téléportation ; un hôte fait
  bannir au plus 3 autres joueurs par jour (puis l'admin décide), son propre joueur sans limite ; la visée et les suspicions vont
  seulement sur Discord. Le banni quitte sa partie dans la seconde (relais coupé ; partie terminée si c'était l'hôte), ne peut plus
  chercher de partie (message avec la date de fin) et ne gagne plus de V-Bucks.
- [x] **Écran de ban du jeu** : le client 13.40 a un `PlayerBannedScreen` alimenté par l'attribut `ban_status` de `common_core`
  (`McpBanInfo` : `bBanHasStarted`, `bRequiresUserAck`, `banReasons`, `banStartTimeUtc`, `banDurationDays`, `additionalInfo`,
  `exploitProgramName` ; journal `[UAthenaUIStateWidget_Frontend::DisplayBanScreen] IsBanned: …`). Le VPS le remplit (raison
  `Exploiting`, 30 jours, texte français) et prévient le jeu connecté de relire son profil. Un ban définitif refuse aussi la
  connexion par `lightswitch` (« You are currently banned from Fortnite »).
- [x] **Discord** : embed pour chaque tricheur banni (rouge), suspicion à vérifier (orange), ban de l'admin (violet) et déban
  (vert), sans mention possible, envoyé par le service avec respect des limites de Discord ; le lien reste dans
  `/etc/saturnfn/anticheat.env` sur le VPS, jamais dans le repo.
- [x] **Admin** : `saturnfn-admin ban <compte> [jours|perm] [raison]`, `unban`, `bans [all]`, `cheats [jours]`.
- [ ] **Pas vérifié en vrai** : l'affichage de l'écran de ban par le client (attendu d'après le binaire et ses chaînes), le
  comportement des détections dans une partie réelle (seuils réglés sur la physique, pas encore sur des parties jouées), et que
  la correction de vitesse du moteur est active dans ce build client. Prochaine étape : une partie de test avec un invité qui
  « vole » via `ClientAuthorativePosition`, puis regarder `saturnfn-admin cheats` et le Discord.
- [ ] **Limites** : un hôte qui modifie son moteur peut couper sa propre surveillance (le ban d'autres joueurs reste plafonné). Le
  wallhack/ESP ne se voit pas depuis le serveur, et la visée est une suspicion statistique.

## Anti-triche côté VPS du 22/10/2026

**État : déployé sur le VPS, vérifié le 22 octobre 2026 avec les 17 modules du service identiques aux sources et la base en schéma 11.
La suite actuelle compte 176 tests du service et 297 du launcher réussis sous Node 24. Ces contrôles côté VPS ne nécessitaient
pas de mise à jour du launcher ni du moteur ; l'anti-triche en jeu distribuée en 1.3.0-arena.8 est décrite ci-dessus.**

L'hôte élu contrôle sa machine et la simulation : le VPS ne voit pas la partie et ne peut pas empêcher un hôte modifié de tricher en jeu (dégâts, positions, inventaire). Il contrôle maintenant les deux leviers qui rapportaient quelque chose à un tricheur : les récompenses déclarées par l'hôte et le choix de l'hôte.

- [x] **Récompenses plausibles** (`Server/Multiplayer/fair-play.js`) : le rapport de l'hôte (kills cumulés, victoire) est ramené à ce que sa partie peut produire : pas plus de kills que d'adversaires possibles (joueurs réservés + 15 bots − 1), aucun kill la première minute après `running` (échauffement et bus) puis au plus un toutes les 8 s, aucune victoire avant 5 min. Un vrai joueur ne perd rien : les rapports sont cumulés, un kill retenu trop tôt est payé au rapport suivant.
- [x] Les gains de Hype et de V-Bucks en partie sont sans plafond quotidien.
- [x] **Trace pour l'admin** : chaque partie garde 90 jours ce que l'hôte a déclaré, ce qui a été payé et pourquoi c'était moins (table `match_rewards`, schéma 10). `saturnfn-admin rewards [jours]` liste les comptes, rapports réduits d'abord. Le journal du service note `event=rewards-reduced reasons=…` sans nommer le compte.
- [x] **Élection d'hôte non falsifiable** : un launcher modifié pouvait annoncer 0 ms et 1 024 cœurs pour être toujours hôte. Pendant la file, le VPS envoie toutes les 2 s un ping WebSocket à contenu aléatoire sur la connexion de matchmaking du jeu et chronomètre la réponse ; la latence (médiane) et la variation retenues sont le maximum entre sa mesure et celle du launcher. Le matériel déclaré compte au plus pour 24 cœurs et 64 Gio.
- [x] **Retrait de l'hébergement** : `saturnfn-admin hosting <compte> off` : le compte n'est plus élu hôte d'une partie avec d'autres joueurs (sauf si personne d'autre ne peut l'être) et ses rapports ne rapportent plus rien ; seul, il joue encore contre des bots. `disable` reste la sanction complète.
- [x] **Déjà en place avant** : les invités passent par le relais du VPS (l'hôte ne voit pas leur adresse IP), l'hôte ne peut que lire les profils des autres et ne crédite que son propre compte, et l'arène refuse tout résultat venant d'un hôte.
- [x] **Déploiement** : `install.sh` n'installait pas `websocket.js` (le VPS en avait une copie identique posée à part) ; un test vérifie maintenant que chaque module chargé par le service et par `saturnfn-admin` est envoyé et installé.
- [ ] **Pas vérifié avec le vrai jeu** : que le client Fortnite 13.40 répond aux pings WebSocket à travers Caddy. Sans réponse, rien ne change : l'élection garde les mesures du launcher.
- [ ] **Limites** : un tricheur prudent peut encore déclarer un score plausible et tricher en jeu contre ses invités. Pistes suivantes : signalement de l'hôte par les invités depuis le launcher, et recoupement avec ce que les jeux des invités constatent (qui les a éliminés).

## Protection du VPS du 22/10/2026

**État : déployé et vérifié depuis Internet le 22 octobre 2026, aucune partie en cours pendant le déploiement.**

- [x] **SSH par clé uniquement** : le VPS acceptait encore les mots de passe (`50-cloud-init.conf`) et subissait environ 13 500 essais par jour depuis 108 adresses ; aucune connexion réussie ne venait d'ailleurs que de l'admin. `root` interdit, 3 essais par connexion. **fail2ban** bloque les adresses qui insistent (3 bloquées dès son démarrage).
- [x] **Service de jeu** : une requête sans session de jeu ne fait plus garder au serveur que 64 Kio (avant : jusqu'à 4 Mio, assez pour dépasser la limite mémoire de 512 Mio et couper toutes les parties) ; la télémétrie n'est plus gardée en mémoire. XMPP : quotas séparés pour les connexions pas encore identifiées (64 en tout, 8 par adresse, 16 Kio chacune), sans relecture quadratique du tampon. Écho QoS : ports sources réservés ignorés, 1 000 réponses par seconde au plus. Par compte : 8 flux d'événements et 16 codes de connexion inutilisés au plus.
- [x] **Mises à jour sans couper de partie** : les mises à jour de sécurité restent automatiques, mais le redémarrage du service, de Caddy ou du VPS attend `saturnfn-maintenance` (3 h–6 h, personne connecté, aucune partie). Node.js passe à la dernière version 24 à chaque déploiement (24.22.0 → 24.22.1).
- [x] **Validation** : 153 tests backend ; sondes depuis le Mac contre la production (envoi anonyme de 100 Kio → 413, 9ᵉ connexion XMPP anonyme refusée, 20 Kio avant connexion → coupé, STARTTLS, écho QoS, connexion du jeu et hotfix → 200, mot de passe SSH → refusé).
- [ ] Le redémarrage pour le noyau 6.8.0-147 et la libc en attente se fera la première nuit sans joueur.

## Réélection pendant la préparation du 20/10/2026

**État : service déployé et launcher 1.2.6 publié ; moteur `2026.10.19.190838-6115688` conservé.**

- [x] Si l'hôte quitte ou échoue avant `running`, le VPS retire sa réservation et choisit le meilleur participant restant compatible selon ses mesures récentes. Les identifiants de travail et capacités de relais sont renouvelés ; les anciens rapports sont rejetés. La nouvelle tentative attend toutes les confirmations de préparation et de relais.
- [x] Les launchers 1.2.6 annoncent `X-SaturnFN-Host-Reassignment: 1` et sérialisent arrêt, réaffectation et reconnexion du flux d'événements. Les anciens launchers ne sont pas promus lors d'une reprise de préparation.
- [x] **Validation** : 88 tests backend réussis sur le VPS Linux, dont 23 tests de file/réélection ; 18 tests ciblés launcher et contrôle TypeScript réussis. Le ZIP universel 1.2.6 a passé l'extraction dans Electron 44.8.0, avec vérification des ressources, de la version, de la signature et des deux architectures.
- [x] **Déploiement ciblé** de `server.js` et `matchmaking.js`, avec sauvegarde SQLite vérifiée et ancien code/manifeste dans `/var/backups/saturnfn/host-reassignment-20261020T121942Z`. Les autres dépendances JavaScript ont été comparées à la production. Service et Caddy actifs, `game: true`, `protocolVersion: 2`, certificat XMPP valide et QoS à l'écoute après redémarrage.
- [x] **Publication atomique** du launcher [DMG 1.2.6](https://saturnfn.invalid/releases/SaturnFN-1.2.6-8b350f97618fd243.dmg) et [ZIP 1.2.6](https://saturnfn.invalid/releases/SaturnFN-1.2.6-757b5673df2d933a.zip), avec SHA256, tailles, manifeste HTTPS et réponses `Range` vérifiés. Les archives 1.2.5 sont conservées pour les téléchargements déjà en cours.
- [ ] **Essai réel sur deux Macs** de la réélection pendant la préparation.
- [ ] **Reprise exacte en pleine partie** : capture d'un checkpoint autoritaire complet, restauration du monde et reconnexion liée au compte encore absentes. Après `running`, la perte de l'hôte termine toujours la session. Aucun redémarrage de manche n'est présenté comme une migration. Voir [le diagnostic et le contrat de reprise](migration-hote.md).

## File collective et choix du meilleur hôte du 19/10/2026

**État : service déployé sur le VPS et distribution 1.2.5 publiée ; manifeste HTTPS vérifié le 20 octobre 2026.** Les 12 tests de file collective ont réussi directement sur le VPS Linux avant l'installation. Le service est actif, `/v1/health` annonce `game: true` et `protocolVersion: 2`, et les 13 fichiers serveur vérifiés correspondent à ceux du dépôt. Les notes 1.2.4 citées plus bas correspondent à l'étape précédente.

- [x] **Fenêtre de regroupement de 30 secondes sur le VPS**, ouverte par le premier WebSocket du jeu. Les suivants rejoignent la même fenêtre jusqu'à son échéance. Solo, Duo et Sections, région, build et révision du bucket sont isolés ; un ticket sans WebSocket ne réserve aucune place dans la file. Une fenêtre vide est supprimée, les annulations et déconnexions sont retirées avant le lancement. Maximum expérimental : **16 humains par partie**, puis un autre groupe.
- [x] **Meilleur hôte estimé parmi les participants** : les nouveaux launchers annoncent `X-SaturnFN-Multiplayer: 1`, mesurent trois allers-retours HTTPS vers le VPS et transmettent latence moyenne, variation, nombre de cœurs et mémoire toutes les 60 secondes. Le VPS classe les mesures récentes (90 secondes) avec `latence + 2 × variation + 80 / cœurs + 32768 / mémoire_Mio`. Les mesures absentes ou périmées passent après les récentes ; si aucune mesure récente n'est disponible, le premier joueur en file sert de repli. Ce score ne mesure pas encore le débit montant, les pertes ou la charge réelle en jeu.
- [x] **Une session commune et un seul moteur natif** : le VPS donne les mêmes identifiants de session et de partie à tous, attribue explicitement `host` ou `guest`, et prépare la configuration de chacun. Seul l'hôte lance `FortExternalServer`, avec `--expect-humans` égal au nombre de participants. Les anciens launchers restent dans des files individuelles et gardent leur protocole historique, y compris l'essai manuel à deux Macs.
- [x] **Relais réseau sortant authentifié via HTTPS/WebSocket** : `Server/Multiplayer/relay.js` et `Launcher/src/main/match-relay.ts` transportent les paquets UDP du jeu sans port à ouvrir sur les box. Une capacité aléatoire à usage unique est liée à chaque participant ; le serveur impose les destinations de sa partie, limite les débits et les buffers, et révoque le transport au départ. L'hôte utilise une socket UDP locale distincte par invité pour préserver les connexions du NetDriver. Ce prototype utilise TCP/TLS : ses latences et blocages possibles sous perte réseau restent à mesurer.
- [x] **Barrière de lancement** : aucun `Play` avant que tous les launchers aient confirmé leur préparation et ouvert leur relais. Le premier `Play` fait voyager l'hôte vers `127.0.0.1:7777` ; son signal natif `running` confirme ensuite le NetDriver prêt et libère les invités. Chaque invité reçoit son propre port de relais local, différent de 7777, et ne charge aucun monde serveur. Le moteur attend ensuite les humains au plus 180 secondes dans l'échauffement. Les places et équipes humaines attendues sont réservées avant l'attribution des bots.
- [x] **Cycle partagé** : la perte de l'hôte après `running` termine la session de tous ; avant ce signal, la réélection décrite ci-dessus peut reprendre la préparation. Un invité peut quitter sans arrêter l'hôte. Chaque compte conserve son historique sous un identifiant d'enregistrement propre. Les invités restent réservés jusqu'à la fin de leur participation. Les récompenses sont toujours celles du joueur hôte ; aucun invité ne peut créditer son compte en se déclarant hôte.
- [x] **Validation locale** : 77 tests backend, 259 tests launcher (dont les échanges UDP réels à deux invités, révocation et récupération après indisponibilité du port natif), 13 tests adaptateur de partie, typecheck TypeScript, compilation/signature du moteur et tests natifs réussis. Les tests de file utilisent une horloge simulée pour vérifier exactement 29 999 ms puis 30 000 ms.
- [x] **Déploiement conjoint** du service, du moteur `2026.10.19.190838-6115688` et du launcher **1.2.5** contenant le relais. Le manifeste HTTPS référence les nouvelles archives : [DMG universel](https://saturnfn.invalid/releases/SaturnFN-1.2.5-95640ca7c684c953.dmg) et [ZIP universel](https://saturnfn.invalid/releases/SaturnFN-1.2.5-801bc0ae7d03bf82.zip). Les anciens launchers ne rejoignent pas automatiquement les parties collectives.
- [x] **Contrôles des distributions** : signature de l'app universelle et checksum du DMG ; extraction du ZIP final dans Electron 44.8.0 avec contrôle ASAR, ressources, version 1.2.5, signature et deux architectures. Les sept scripts protégés du moteur, le parcours hôte/invité empaqueté et les fuses Electron des deux architectures ont été contrôlés ; la porte de publication a validé l'ASAR final et le moteur embarqué. Moteur : 530 051 octets, SHA256 `bc07e629b84863f82b34c34967522018f9772bc6915c2e38844a3716de3f5f0d`.
- [x] **Sauvegardes et contrôles serveur** : ancien service et manifeste sauvegardés dans `/var/backups/saturnfn/before-1.2.5-tdhkbx3X`, base dans `/var/backups/saturnfn/saturnfn-20261019-190826.db`. Le certificat XMPP STARTTLS est valide ; les accès anonymes aux mesures réseau et au relais sans ticket valide sont refusés (401 et 403). Les chemins publics de code serveur et de verrou de publication testés renvoient 404.
- [ ] **Essai avec deux vrais Macs, puis plusieurs** : connexion distante native, équipement des invités, réplication, bus, élimination, retour au lobby et qualité du relais sous perte réseau. Les équipes natives se remplissent par ordre d'arrivée (Solo 1, Duo 2, Sections 4) ; la réservation atomique d'un groupe d'amis et son affectation explicite à une équipe restent à développer.

## Allègement du client du 19/10/2026

**État : service déployé sur le VPS et distribution 1.2.4 publiée le 19 octobre 2026.** Le service a été installé avant la diffusion du moteur allégé. L'essai avec un vrai client Fortnite reste à faire.

- [x] **Configuration de partie préparée par le VPS** (`Server/Multiplayer/match-config.js`) : le serveur résout les choix aléatoires parmi les objets possédés, les chemins des objets équipés, leurs styles actifs et les assets des bots. Le Mac reçoit une configuration de données versionnée (`schema: 1`) ; il la valide et la convertit en arguments pour l'hôte natif, en ajoutant seulement son PID et ses chemins locaux.
- [x] **Moteur distribué limité à 7 scripts et 2 binaires** : `Tools/Lobby/{paths,launch,launch-lock,runtime,prepare}.js`, `Tools/Match/{native-config,host}.js`, `FortExternalServer` et `LocalServiceRedirect.dylib`. Le fichier distribué sous le nom `prepare.js` est un **pont de compatibilité** issu de `client-prepare.js` : il prépare le dossier d'exécution du jeu, sans lire les paquets ni extraire de catalogue. Le véritable extracteur `Tools/Lobby/prepare.js`, `pak.js`, `cosmetic-variants.js` et `Tools/Match/arguments.js` restent des outils du dépôt et ne sont plus publiés dans le moteur.
- [x] **Données du build conservées sur le serveur** : `keys.json`, `cosmetics.json`, `cosmetic-metadata.json` et `build-report.json` ne sont plus distribués ni régénérés sur les Macs des joueurs. La mise à jour et le lancement nettoient les copies issues d'anciens moteurs. Les seuls chemins cosmétiques transmis pour une partie sont ceux de l'équipement et des bots que l'hôte doit charger ; la liste des bots écrite temporairement pour le moteur natif est supprimée après la partie, son annulation ou un échec de lancement.
- [x] **Transition sans casser les anciens launchers** : un nouveau launcher annonce `X-SaturnFN-Match-Config: 1` sur `/v1/launcher/events` et reçoit `match.start.nativeConfig`. Le serveur garde l'enveloppe historique des autres launchers, avec la configuration dans `loadout.nativeConfig` ; leur relais existant la conserve. Le pont `prepare.js` accepte aussi leur ancienne étape de préparation.
- [x] **Keychain authentifié** : `/fortnite/api/storefront/v2/keychain` exige désormais une session de jeu valide ; un appel anonyme, un jeton de launcher ou un jeton invalide reçoit 401. Le jeu connecté reçoit toujours les clés dont il a besoin pour ses assets.
- [x] **Déploiement** : `deploy.sh` et `install.sh` installent `match-config.js`. Le dossier de transfert SSH contenant les données du build est privé (`umask 077`, mode 700) et supprimé après une installation réussie.
- [x] **Validation locale** : 62 tests backend réussis, suite launcher réussie, contrôles de syntaxe des scripts de déploiement. Les tests couvrent les deux enveloppes de launcher, l'absence de duplication du catalogue bots, les objets et styles autorisés, les limites de la configuration et le refus de la keychain sans session de jeu.
- [x] **Publication et contrôles du VPS** : service actif, `/v1/health` en HTTPS, keychain anonyme refusée en 401, configuration réelle de partie générée depuis les données installées (2 107 assets bots). Moteur `2026.10.19.170629-af36c4c` et launcher **1.2.4** publiés sur le canal existant ; SHA256, tailles et téléchargement `Range` vérifiés. Le ZIP universel a passé le test dans Electron 44.8.0 (extraction ASAR, ressources, identité, signature et deux architectures).
- [x] **Anciennes archives retirées du web** : 15 moteurs et distributions déplacés dans `/var/backups/saturnfn/releases-20261019-HCegBv` (dossier privé, mode 700), avec l'ancien dossier de transfert ; les anciennes URL testées renvoient 404. Le manifeste public ne référence que les nouveaux fichiers. Sauvegardes du service et de la base effectuées avant le déploiement ; les copies déjà téléchargées par des joueurs ne peuvent pas être révoquées.
- [ ] **Essai avec le jeu** : vérifier la connexion puis une partie depuis le launcher 1.2.4 avec le vrai client Fortnite. La réplication et l'accueil d'un deuxième joueur restent un essai distinct à réaliser.

Ce déplacement protège le code et les données qui restent exclusivement sur le VPS. Les binaires natifs et les données nécessaires au jeu s'exécutent encore sur le Mac et restent inspectables par son propriétaire ; cette étape ne rend pas le client impossible à analyser. Le VPS Linux ne peut pas exécuter tel quel l'hôte actuel, qui dépend du client Fortnite Mac actif.

## Récompenses de partie du 18/10/2026

- Le solde de départ est de **3 000 V-Bucks**. Les anciens soldes automatiques de 10 millions sont ajustés une seule fois en conservant les gains de parties et les achats connus. L'admin peut ajouter un montant avec `saturnfn-admin vbucks <compte> <montant>` ; les dons attendent en base si le joueur est hors ligne.
- Le moteur suit les éliminations finales créditées au joueur local : **50 V-Bucks par kill**, puis **100 V-Bucks en plus pour une victoire** naturelle. Un coéquipier éliminé encore connecté partage la victoire de son équipe.
- Le launcher relaie les compteurs cumulés au service pendant la partie. Le solde, les révisions de profil et un registre par identifiant de partie sont sauvegardés ensemble ; les doublons et les événements plus anciens ne recréditent pas le compte. Le lobby hors ligne du repo applique le même calcul.
- Portée actuelle : le compte qui héberge la partie. Les invités du mode expérimental à deux Macs ne transmettent pas encore leurs résultats. Activation sur le VPS : redéployer le service et fournir le launcher et le moteur mis à jour.
- Validation : compilation du moteur, tests du profil et des deux backends, relais du host et du launcher. L'affichage et l'attribution native du tueur restent à confirmer dans une vraie partie.

## Changement de cap du 17/10/2026 : le lobby passe du Mac au VPS

Demande de l'admin : « même si l'app du launcher est obfuscate, il reste dedans plein de scripts locaux : lobby, games ; fais que chaque truc du lobby passe par le VPS ; les games on verra après ; on ne veut plus de local quasiment ; et Fortnite dit toujours LOCAL ». Le §3.2 (« adaptateur local ») est donc abandonné pour le lobby : le client Fortnite parle au VPS sans intermédiaire sur le Mac.

### Ce qui tourne où maintenant

| | Avant | Maintenant |
|---|---|---|
| Connexion du jeu | Lobby local, identifiant fixe `local` | VPS : le launcher demande un **code d'échange à usage unique** (`POST /v1/auth/exchange`, 30 min) et lance Fortnite avec `-AUTH_TYPE=exchangecode` ; jetons de jeu de 12 h, renouvelables, révoqués à la déconnexion du launcher |
| Casier, profils (MCP), XP | `Saved/Lobby/accounts/<id>/profiles.json` + synchronisation par le launcher | VPS : profil complet de chaque compte dans la base (table `game_profiles`), objets possédés **vérifiés par le serveur** ; un don ou une reprise de l'admin s'applique à la requête suivante, sans rien relancer |
| Contenu du lobby (actualités, boutique, défis, cups, hotfix, keychain, images) | Scripts et fichiers dans le moteur | VPS (`Tools/Lobby/season.js`, `Season13/`, `CloudStorage/` copiés par `deploy.sh`) |
| Fichiers du jeu (`ClientSettings.Sav`), confidentialité | Disque du Mac | VPS (tables `cloud_files`, `account_settings`) |
| Amis, présence, groupes | Lobby local relayé vers le VPS | VPS directement, XMPP compris (TCP 5222, **STARTTLS obligatoire** avec le certificat Let's Encrypt du domaine) |
| Région de matchmaking (QoS) | « LOCAL », écho sur `127.0.0.1:3552` | **« Europe »**, écho UDP sur le VPS (3552) : la latence affichée est la vraie |
| Matchmaking | Lobby local, qui lançait l'hôte | VPS : ticket et WebSocket (`wss://<domaine>/v1/matchmaking`) ; le VPS envoie `match.start` au launcher (`GET /v1/launcher/events`), qui lance `Tools/Match/host.js` et renvoie ses étapes (`POST /v1/launcher/match`) |
| Historique des parties, page *Mon compte*, actualités du launcher | Fichiers locaux | VPS (`GET /v1/me/summary`, `GET /v1/news`, images `/images/<nom>`) |

Depuis le 19/10/2026, le Mac distribué garde les 7 scripts et 2 binaires décrits plus haut : lancement du client, dossier d'exécution et adaptation de la configuration native reçue du serveur. La lecture des paquets, les clés et les catalogues complets ont quitté ce moteur ; l'hôte natif et la simulation restent sur le Mac.

### Fait

- [x] **VPS, service de jeu** (`Server/Multiplayer/game.js`, `game-profiles.js`, `matchmaking.js`, `xmpp.js`) : toutes les routes que le client 13.40 appelait sur le lobby local (relevées dans `backend-output.log`), par compte ; base en version 5 (profils de jeu, fichiers du jeu, réglages, parties jouées), migration automatique ; le premier profil d'un compte reprend le casier qu'un ancien launcher avait envoyé.
- [x] **Hotfix** rendu par le serveur avec son XMPP (`ServerAddr`, port, `bUseSSL=true`, domaine) et son QoS ; région renommée **« Europe »** (`DisplayName="Europe"`, centre `EU`), délai de ping porté à 1 s pour une vraie connexion Internet ; plus de `LOCAL` ni de `PLAYER-LOCAL` dans les sessions de partie.
- [x] **Certificats** : le client Fortnite vérifie les WebSockets avec son propre `cacert.pem` (Mozilla, janvier 2018, dans `pakchunk0-MacClient.pak`). Vérifié hors ligne avec OpenSSL : la chaîne actuelle de `saturnfn.invalid` (YE2 → Root YE → ISRG Root X2 croisé par **ISRG Root X1**) est acceptée par ce fichier. Les requêtes HTTP passent par le système de macOS.
- [x] **Redirection native** (`LocalServiceRedirect.mm`) : lit `SATURNFN_SERVICE_URL` (https obligatoire, http seulement pour `127.0.0.1`) ; sans elle, l'ancien lobby hors ligne du repo sur `127.0.0.1:3551`.
- [x] **Launcher** : plus de lobby à démarrer, plus de `account.json` ni de synchronisation de casier (`profile-sync.ts`, `game-session.ts` supprimés) ; *Jouer* exige le serveur (il n'y a plus de jeu sans lui) ; agent de partie (`match-agent.ts`) ouvert tant que le compte est connecté ; *Mon compte* et les actualités viennent du serveur ; au démarrage, il arrête le lobby qu'un ancien moteur aurait laissé tourner.
- [x] **Moteur empaqueté au 17/10** (`Launcher/scripts/engine-files.mjs`) : 8 scripts au lieu de 18, aucun dossier `Season13` ni `CloudStorage` ; la porte de publication refuse tout script ou contenu de lobby. Remplacé le 19/10 par la liste de 7 scripts sans extracteur ni clés décrite plus haut.
- [x] **Déploiement** : `deploy.sh` copie aussi le contenu du lobby et les données du build (`cosmetics.json`, `cosmetic-metadata.json`, `keys.json` en `640`, lisible par le seul service) ; `install.sh` ouvre 5222/tcp et 3552/udp, copie le certificat de Caddy pour le XMPP (`saturnfn-tls-sync`, deux fois par jour) et vérifie le STARTTLS à la fin.
- [x] **Tests** : `Tests/MultiplayerGameTests.js` (11 : connexion du jeu, profils et objets décidés par l'admin, contenu et fichiers, partie complète, annulation, launcher fermé, XMPP en clair et en STARTTLS), `Tests/MatchHostTests.js` (4), `Launcher/tests/online.test.ts` réécrit contre le vrai service (partie complète passée par l'agent), `Launcher/tests/match-agent.test.ts`, redirection native avec et sans serveur.
- [x] **Essai avec le vrai client Fortnite 13.40** (17/10/2026, 19 h 30), contre ce service lancé sur ce Mac (`http://127.0.0.1:3560`, XMPP en **STARTTLS avec un certificat auto-signé**), un compte d'essai et un agent qui fait ce que fait le launcher : connexion par code d'échange, profils et casier du serveur, hotfix, keychain, boutique, contenu, amis, groupe (notifications reçues par XMPP), fichiers du jeu, **région « Europe » choisie automatiquement (19 ms)**, écran Battle Royale, puis ***Jouer*** : ticket, WebSocket, `match.start` à l'agent, `host.js`, hôte natif prêt, le jeu voyage et la partie tourne ; XP (139) et historique écrits par le serveur, partie arrêtée par l'agent (« completed »), retour au lobby. **104 requêtes, aucune erreur 4xx/5xx.** Le STARTTLS accepté avec un certificat auto-signé montre que le XMPP du client chiffre sans rien refuser ; avec le vrai certificat du domaine, il passera aussi.

- [x] **Déployé sur le vrai VPS et essayé avec le nouveau DMG** (17/10/2026, 19 h 55, par l'admin) : `/v1/health` en version 2 avec le jeu, connexion du jeu, casier, keychain, boutique, **QoS « Europe » à 23 ms à travers Internet** (3552/udp passe), **XMPP connecté en STARTTLS avec le certificat Let's Encrypt** du domaine (vérifié aussi de l'extérieur avec `openssl s_client -starttls xmpp`), lobby Battle Royale. Une recherche d'ami sur un pseudo inconnu répond bien « Aucun compte SaturnFN avec ce pseudo ».
- [x] Corrigé après cet essai : le compteur d'invitations manquées (`/party/api/v1/Fortnite/user/<id>/notifications/undelivered/count`) répond `{ pings, invites }` comme Epic, au lieu de `{ count }` qui faisait échouer `GetNumMissedPings` (à redéployer).

### Pas encore vérifié (lobby sur le VPS)

- [ ] Une **partie lancée par *Jouer* à travers le vrai VPS** : WebSocket `wss://saturnfn.invalid/v1/matchmaking` (chaîne acceptée hors ligne par le `cacert.pem` du jeu), agent du launcher empaqueté, `host.js` du moteur installé.
- [x] Le launcher empaqueté (`npm run dist`, 17/10/2026) : connexion, lobby et XMPP vérifiés ci-dessus ; la partie reste à essayer.

## Fait avant le changement de cap

### Service central sur le VPS — `Server/Multiplayer/` (§3.1, §5.1, §12.2, §17)

- [x] Comptes : `accountId` aléatoire de 32 caractères hexadécimaux, identifiant de connexion fixe (`^[A-Za-z0-9_-]{3,16}$`) et **pseudo séparé**, unique sans tenir compte des majuscules (§5.1 : identifiant stable, indépendant du pseudo).
- [x] Inscription uniquement avec un code d'invitation à usage unique (bêta fermée, §5.1).
- [x] Mots de passe en empreintes `scrypt` salées (N=16384, r=8, p=1), comparaison à temps constant, même durée pour un identifiant inconnu.
- [x] Sessions : jeton aléatoire de 32 octets, seule son empreinte SHA-256 est stockée, durée de 30 jours, révocation à la déconnexion, au blocage du compte et au changement de mot de passe.
- [x] Base **SQLite** unique et transactionnelle (§5.2), `node:sqlite` intégré à Node 24, sans dépendance npm. Le service et la commande d'administration l'ouvrent ensemble sans s'écraser.
- [x] Routes : `GET /v1/health`, `POST /v1/auth/register`, `POST /v1/auth/login`, `POST /v1/auth/logout`, `GET /v1/me`, `PATCH /v1/me` (pseudo). Erreurs `{ error, message }` en français.
- [x] Protections : 5 échecs par minute bloquent l'adresse et l'identifiant pendant une minute, corps limité à 16 Ko, JSON obligatoire, journaux sans corps, sans en-têtes ni requête (§5.1 : aucun secret dans les journaux).
- [x] Administration : `saturnfn-admin invite | invites | accounts | reset-password | disable | enable | backup`.
- [x] Tests : `Tests/MultiplayerServerTests.js`, 16 tests (`make -f Makefile.mac test-multiplayer`).

### Casier et progression sur le VPS (§5.2, §11, §12.1)

- [x] Table `profiles` (un document JSON par compte, `revision`, `imported_at`, `updated_at`) ; la base passe en version 2 toute seule au démarrage, les comptes existants sont conservés.
- [x] Le serveur ne garde que ce qui lui revient (`Server/Multiplayer/profile.js`) : emplacements du casier (type d'objet vérifié par emplacement), bannière, nom du casier, favoris, styles actifs et XP. **Ni objets, ni victoires, ni historique** dans ce document : les objets possédés sont gérés à part par l'admin (voir plus bas) et le lobby n'accorde jamais de victoire. Les autres champs envoyés sont ignorés.
- [x] Règle explicite pour l'XP (§11, « Limite de confiance ») : elle ne baisse jamais, et une écriture ajoute au plus 1 000 XP par minute écoulée depuis la précédente (le lobby donne 100 à 999 XP par partie). Au-delà, le serveur garde sa valeur et le launcher la recopie sur le Mac.
- [x] Routes `GET /v1/me/profile` (avec `ETag`), `PUT /v1/me/profile` avec `If-Match` obligatoire (428 sans, **409 `revision_conflict`** sur une révision dépassée, avec la révision actuelle) . Corps limité à 512 Ko pour ces seules routes (mesure du 17/10/2026 : un `profiles.json` de 1,06 Mo, 3 518 cosmétiques dont 475 à styles, donne un document de 51 Ko ; tout en favoris, environ 200 Ko). Un corps trop gros reçoit une vraie réponse 413, pas une connexion coupée.
- [x] Launcher (`Launcher/src/main/profile-sync.ts`) : avant *Jouer*, à la connexion et au démarrage, le casier du serveur est **récupéré** dans `Saved/Lobby/accounts/<id>/profiles.json` si sa révision est plus récente ; le lobby est arrêté **avant** l'écriture pour ne pas réécrire son ancienne copie. Quand Fortnite et sa partie se ferment, ou au lancement suivant, les changements faits sur ce Mac sont **envoyés** avec la révision d'origine (`profile-sync.json` garde révision et empreinte).
- [x] Serveur muet : rien n'est écrit ni inventé, le casier reste sur le Mac et part la fois suivante (§5.3). Conflit (un autre Mac a écrit entre-temps) : la version du serveur gagne et le journal du launcher le dit.
- [x] Un Mac qui n'a jamais joué avec ce compte reçoit seulement le profil `athena` ; le vrai lobby (`Tools/Lobby/profiles.js`) le complète au démarrage (vérifié dans les tests avec la vraie classe `Profiles`).
- [x] Tests : nouveaux tests serveur et launcher de bout en bout (deux Macs, panne, conflit, règle d'XP), contre le vrai service et le vrai lobby.
- L'import du profil local, ajouté puis **retiré le 17/10/2026** à la demande de l'admin : ce que possède un compte se décide sur le serveur. La colonne `imported_at` reste dans la base, inutilisée.

### Objets possédés, décidés par l'admin (§5.2, §11)

- [x] Base en version 3 : colonne `accounts.full_locker` et table `granted_items` (compte, objet, date). Migration automatique, comptes conservés.
- [x] Par défaut, un compte n'a que les **objets de base** (`BASE_ITEMS` dans `Tools/Lobby/profiles.js` : 8 skins par défaut du Chapitre 2, pioche, planeur, traînée, écran de chargement, musique et emote par défaut).
- [x] Commandes : `saturnfn-admin locker <compte> [full|base]`, `give <compte> <objet>...`, `take <compte> <objet>...`, `search <texte>`. Les noms courts (`CID_…`, `Pickaxe_…`) sont complétés et vérifiés avec la liste des objets du build, que `deploy.sh` copie sur le VPS (`Server/Multiplayer/cosmetics.js`).
- [x] Route `GET /v1/me/locker` → `{ fullLocker, items }`. Le launcher l'écrit dans `Saved/Lobby/accounts/<id>/locker.json` avant chaque synchronisation, et redémarre le lobby si elle a changé.
- [x] Lobby : il n'accorde que les objets possédés, retire du casier équipé un objet repris, refuse d'équiper un objet non débloqué et **ferme la boutique** sur ces comptes. Le compte local (launcher sans serveur) garde tout le build.
- [x] *Mon compte* n'a plus de bouton d'import ; route `POST /v1/me/profile/import` supprimée (404).
- [x] Tests : serveur (propriété, migration, route, commandes admin), lobby (objets de base, donnés, repris, casier complet, boutique) et launcher de bout en bout (don puis reprise puis casier complet, avec le vrai lobby).

### Exploitation du VPS — `Server/Multiplayer/deploy/` (§18)

- [x] Installation reproductible et relançable : `deploy.sh` (depuis le Mac) puis `install.sh` (sur le VPS, Ubuntu 24.04 ou Debian 12).
- [x] TLS automatique par Caddy ; le service n'écoute que sur `127.0.0.1:3560` et refuse toute autre adresse.
- [x] Service systemd durci (utilisateur dédié, système en lecture seule sauf la base), pare-feu ufw (SSH, 80, 443).
- [x] Sauvegarde quotidienne avec rotation sur 14 jours, procédure de restauration écrite.
- [x] Guide pas à pas : [vps-installation.md](vps-installation.md).

### Launcher — `Launcher/` (§4.1, §5.1, §17)

- [x] `serverUrl` dans `saturnfn.config.json` : vide = mode local inchangé (§5.3 : mode local séparé), sinon mode en ligne. HTTPS obligatoire, sauf `127.0.0.1` en développement.
- [x] Étape « Ton compte SaturnFN » dans l'assistant (connexion ou création avec code), écran de reconnexion après une expiration, bouton *Se déconnecter* dans *Mon compte*.
- [x] Session chiffrée par `safeStorage`, avec sa clé dans le trousseau macOS (§5.1) ; le mot de passe n'est jamais enregistré. Les appels réseau sont faits par le processus principal, jamais par la fenêtre (§17).
- [x] Avant *Jouer*, la session est revérifiée auprès du VPS (§4.1 étape 2). Session fermée : retour à la connexion. Serveur muet : lancement avec le compte enregistré, en le signalant.
- [x] Changement de pseudo par le serveur en mode en ligne ; changement de compte refusé tant que Fortnite est ouvert.
- [x] Tests : `Launcher/tests/online.test.ts`, 12 tests, dont 8 de bout en bout contre le vrai service lancé en local.

### Lobby local = adaptateur — `Tools/Lobby/` (§3.2, §16 étape 2)

- [x] La constante de compte est remplacée par l'identité de `Saved/Lobby/account.json` (`{ displayName, accountId, server }`, écrit par le launcher) dans la connexion du jeu, les profils, les jetons locaux, XMPP, la matchmaking locale et le host (`Tools/Match/start.js`).
- [x] Chaque compte SaturnFN a son propre dossier `Saved/Lobby/accounts/<accountId>/` (casier, stats, confidentialité) : pas de partage involontaire de profil (§5.2), le profil local historique reste intact.
- [x] Un jeton local émis pour un autre compte n'ouvre pas la session du compte courant.
- [x] Test ajouté dans `Tests/LobbyTests.js` ; les 61 tests existants du lobby passent toujours.

### Premier verrou : l'essai à deux Macs est prêt à faire (§2, §9, §15 palier A)

- [x] **Analyse du binaire Mac 13.40** (lecture seule, 17/10/2026) : le code serveur nécessaire à un invité **existe**, contrairement à `UWorld::Listen` qui est vide.
  - `UWorld::NotifyControlMessage` côté serveur : fonction de 10 Ko à l'adresse relative `0x70c73b0`, qui journalise « Login request », « Join request » et « Join succeeded ».
  - La réplication des acteurs : `ReplicateActor` (7 Ko, `0x69b50b0`), appelée par une fonction de 8,7 Ko (`0x6c78e80`).
  - Sur Mac, l'hôte n'installe aucun crochet réseau (`EngineRuntime::ResolveFunctions` refuse les signatures Windows) : l'essai dira si le code natif suffit seul.
- [x] §9.3 : la conversion de `127.0.0.1:7777` en partie locale n'a lieu que dans le programme hôte (crochet `UEngine::Browse`). Un Mac invité ne lance plus ce programme, donc son jeu voyage vraiment vers l'hôte.
- [x] Hôte : option `--expect-humans N` (1 à 16). L'échauffement attend ce nombre de joueurs humains, l'hôte compris, au plus 180 s, même si les bots remplissent déjà le minimum. L'attente est notée dans `match-host.log`.
- [x] Lobby : `Saved/Lobby/multiplayer-test.json` donne le rôle (`host` ou `guest` avec l'adresse de l'hôte). En invité, Jouer attribue la session avec l'adresse de l'hôte sans lancer d'hôte local, et la partie est libérée au `join` (dernière requête avant le voyage, d'après `backend-output.log` des essais réels). Le lobby de l'hôte répond aux demandes de profil `dedicated_server` ou `public` d'un compte d'un autre Mac avec les objets de base, en mémoire seulement.
- [x] Launcher : *Paramètres* → **Essai à deux Macs** (Désactivé, Héberger avec l'adresse de ce Mac à donner, ou Rejoindre avec l'adresse de l'hôte).
- [x] Tests : lobby (rôle, invité sans hôte, libération, profil visiteur) et launcher (adresses, lecture de ce qu'écrit le launcher par le lobby).
- [ ] **L'essai lui-même**, sur deux vrais Macs : procédure exacte dans [test-deux-macs.md](test-deux-macs.md).

### Launcher

- [x] *Paramètres* → **Compte SaturnFN** : serveur, connexion vérifiable (« Réessayer la connexion » quand le serveur ne répond pas) et déconnexion ; plus aucun texte « serveur local » (17/10/2026).

### Amis, présence et groupes via le VPS (§6, §12.2)

- [x] Ce que le vrai client 13.40 appelle a été relevé dans `backend-output.log` (amis v1, présence REST, groupes v1) et les noms de notifications dans le binaire (`com.epicgames.social.party.notification.v0.*`, `com.epicgames.friends.core.apiobjects.Friend/FriendRemoval`, expéditeur `xmpp-admin`).
- [x] VPS (`Server/Multiplayer/social.js`) : amitiés en base (version 4, table `friendships`), demandes, acceptation, refus, suppression ; recherche de comptes par pseudo et par identifiants ; présence relayée aux amis ; groupes en mémoire (création, invitation, ping, rejoindre, quitter, expulser, nommer chef, mises à jour du groupe et des membres avec révisions) ; notifications au format Epic ; un joueur absent plus d'une minute quitte son groupe.
- [x] Flux d'événements `GET /v1/events` (SSE, battement toutes les 25 s) ; routes Epic sous `/epic/...` ; `POST /v1/presence` et `POST /v1/messages`.
- [x] Jeton de jeu (§5.1) : `POST /v1/auth/game-token`, 12 heures, valable seulement pour le social ; le launcher le donne au lobby dans `accounts/<id>/game-session.json` (droits 600) ; renouvelé par le lobby toutes les 6 heures ; la déconnexion du launcher le révoque.
- [x] Lobby (`Tools/Lobby/social.js`, `xmpp.js`) : les routes amis, groupes et comptes des autres joueurs du jeu partent vers le VPS ; les événements reviennent au jeu en XMPP (messages de `xmpp-admin`, présence des amis, messages directs) ; la présence du joueur part vers le VPS ; le roster contient les amis. Sans jeton de jeu, le lobby répond seul comme avant.
- [x] Tests : 5 tests du VPS social et un test de bout en bout avec deux lobbys, deux faux clients XMPP et le vrai service (ami par pseudo, présence, invitation, entrée dans le groupe, messages).
- [x] **Présence à sens unique corrigée** (22/10/2026, déployée) : le joueur qui se connectait en second ne voyait pas l'ami déjà en ligne tant que celui-ci ne changeait pas de statut. Le serveur envoyait sa présence juste après le *bind*, avant la réponse à la *session* : libstrophe jette tout ce qui arrive avant, et le vrai client 13.40 ne demande jamais le roster. Désormais le flux s'abonne à la session et la présence des amis répond à la première présence du jeu, comme un serveur XMPP standard (vérifié avec le vrai client contre le service local : présence reçue, absente avant le correctif). Un jeu qui quitte ferme son flux sans présence « indisponible » : ses amis le voient hors ligne tout de suite (au lieu d'une minute), le groupe garde sa place une minute. Une connexion muette (le jeu envoie un ping par minute) est coupée après 3 minutes au lieu de 10.
- [x] **Amis dans le launcher** (23/10/2026 ; serveur déployé sur le VPS à 16 h 30 UTC, launcher pas encore publié) : le bouton Amis de la capsule ouvre la liste (ajout par pseudo, demandes reçues et envoyées, retrait avec confirmation) ; l'accueil dit qui est en ligne à côté de *Jouer*. Quatre états : en partie (`bIsPlaying` de la présence du jeu), dans Fortnite (avec la ligne de statut du jeu), sur le launcher (flux `GET /v1/launcher/events` ouvert), hors ligne. Routes `GET /v1/friends`, `POST /v1/friends` (`{ displayName }` ou `{ accountId }` pour accepter), `POST /v1/friends/remove` ; mêmes amitiés et mêmes notifications que le jeu. Le VPS envoie `{ type: 'friends' }` sur le flux du launcher quand ce qu'il affiche d'un ami change (pas pour le reste de la présence). Testé contre le vrai service en local avec deux launchers ; pas encore avec le vrai client Fortnite (format exact du statut de présence à confirmer). **Déployer le VPS avant de publier le launcher** : un launcher récent face à un ancien serveur affiche « Route inconnue. » dans la liste.
- [ ] **Essai dans le vrai jeu** avec deux comptes sur deux Macs (n'importe où : tout passe par le VPS) : ajouter un ami par son pseudo, le voir en ligne, l'inviter, rejoindre son lobby.
- [x] **Présence Discord complète du launcher** (30/10/2026 ; VPS et site déployés à 23 h 40, launcher publié en 1.3.0-arena.16, moteur 2026.10.30.224050-6cc4408) : la carte Discord suit la page du launcher (accueil, boutique, paramètres, connexion, installation, téléchargement en %), le lancement de Fortnite, le lobby (mode choisi, taille du groupe « 2 sur 4 », recherche de partie), la partie (étapes, joueurs restants, joueurs réels) et l'Arène (division, ligue, points de hype par `GET /v1/me/arena`). Nouvelle route `GET /v1/me/presence` (`social.js selfActivity`) : groupe et mode lus dans les métadonnées que le jeu écrit (`Default:PlaylistData_j`, et en partie `Default:Location_s=InGame`, `Default:NumAthenaPlayersLeft_U`, `Default:UtcTimeStartedMatchAthena_s`, clés relevées dans les journaux 13.40) ; Discord ne reçoit qu'un condensé de l'identifiant du groupe. Boutons « Lancer SaturnFN » (`https://saturnfn.invalid/?lancer`, page du site qui ouvre `saturnfn://launch`, protocole déclaré par `electron-builder.yml`) et « Télécharger SaturnFN ». Vérifié avec Discord ouvert et le vrai client : launcher, lancement, lobby (« Dans le lobby · Duo », groupe 1 sur 2) ; la partie elle-même seulement par les tests. Le bouton Lancer n'ouvre le launcher qu'à partir de l'arena.16 (c'est elle qui déclare `saturnfn://`) ; avant, la page propose le téléchargement.

## Pas encore vérifié (avant le changement de cap)

Les points sur la synchronisation du casier par le launcher et `locker.json` ne s'appliquent plus : ces fichiers n'existent plus, le serveur garde et vérifie tout.

- [ ] `install.sh` sur un **vrai VPS** : la syntaxe et les arguments sont contrôlés, mais le script n'a pas été exécuté sur une machine Linux.
- [ ] Le launcher **empaqueté** (`npm run dist`) connecté au VPS : le trousseau macOS (`safeStorage`) n'a été testé qu'avec un remplaçant dans les tests.
- [ ] Le **client Fortnite réel** connecté au lobby avec un compte SaturnFN (identifiant non local) : les routes HTTP sont testées, pas une session de jeu complète ni une partie lancée depuis le lobby.
- [ ] Le casier synchronisé **vu dans le vrai jeu** : le lobby relit bien le fichier récupéré (tests), mais personne n'a encore ouvert le casier de Fortnite après une récupération, ni vérifié les styles des objets à variantes numérotées.
- [ ] La synchronisation **à la fermeture de Fortnite** dans le vrai launcher : testée avec un état simulé du client ; le passage réel `running` → `stopped` de `readGameStatus` et l'arrêt du lobby qui suit n'ont pas été observés.
- [ ] Les **objets possédés vus dans le vrai jeu** (casier réduit aux objets de base, objet donné qui apparaît, boutique qui refuse) et la mise à jour de la base en version 3 sur le VPS : testés en local seulement.
- [ ] Les objets possédés ne sont vérifiés que sur le Mac du joueur : un joueur qui modifie `locker.json` s'affiche des objets en local. Sans conséquence tant que les parties sont locales ; à revoir avec les parties à plusieurs (§11).
- [ ] Un conflit entre deux Macs perd les changements non envoyés du Mac en retard : pas de fusion champ par champ. Une restauration de sauvegarde ramène aussi les casiers en arrière.

## Ce qui manque, dans l'ordre proposé

0. **Essayer la distribution 1.2.6 publiée avec le vrai jeu** : vérifier connexion, casier, préparation, réélection avant `running` et partie depuis *Jouer*, ainsi que la transition d'un ancien launcher vers le nouveau moteur. L'extracteur, les clés et les catalogues complets ont quitté le moteur ; déplacer la simulation native elle-même nécessite une autre implémentation compatible avec l'environnement serveur (§2, §8).
1. **Premier verrou (§2, §16 étape 1) : faire l'essai à deux Macs**, sur le même réseau ([test-deux-macs.md](test-deux-macs.md)), et corriger ce qu'il révèle (accueil de l'invité, réplication, casier de l'invité sur l'hôte). Ensuite essayer le relais automatique via le VPS pour le palier B (deux accès Internet différents).
2. **Amis et groupes dans le vrai jeu** : faire l'essai, puis corriger les écarts de format qu'il montrera. Ensuite : blocage, alias, chat de groupe (salons XMPP), lancement d'une partie par le chef pour tout le groupe.
3. **Compléter la file collective** (§7, §8) : la fenêtre de 30 secondes, le choix par score, la barrière et la réélection pendant la préparation sont implémentés. Restent la réservation atomique des groupes d'amis, les baux persistants, la reprise exacte après `running`, les mesures de débit/charge, et l'admission native vérifiée avant attribution d'XP (§5.2).
4. **Transport et admission** (§10, §11) : le relais WebSocket authentifié est implémenté et testé avec des paquets UDP. Restent sa validation en jeu sur plusieurs réseaux, l'admission native liée au compte et la mesure de sa qualité à plusieurs joueurs.
5. **Service** : canal d'événements `/v1/events` (§12.2), renouvellement de session, changement de mot de passe par le joueur, clés d'idempotence, surveillance et alertes, test de restauration régulier, limitation des essais conservée après un redémarrage.
6. **Launcher** : fusion champ par champ du casier en cas de conflit entre deux Macs, si le besoin apparaît.

## Décisions prises dans cette étape

| Sujet | Choix | Pourquoi |
|---|---|---|
| Base | SQLite via `node:sqlite` | Proposé au §5.2, transactions sans dépendance. Le module affiche un avertissement « expérimental », masqué dans le service. |
| HTTPS | Caddy, certificat Let's Encrypt automatique | §5.1 exige TLS ; une seule ligne de configuration. |
| Domaine gratuit | DuckDNS, pas sslip.io ni nip.io | Ces deux-là sont absents de la Public Suffix List, donc leur limite de certificats est partagée par tous leurs utilisateurs (vérifié le 16/10/2026). |
| Identifiant et pseudo | Séparés ; au départ, le pseudo vaut l'identifiant | §5.1 : `accountId` stable et indépendant du pseudo, connexion stable même après un changement de pseudo. |
| Serveur muet au lancement | La partie se lance avec le compte enregistré | Les parties sont encore toutes locales ; le §5.3 interdit seulement d'inventer des données en ligne (amis, réservations) pendant une panne. |
| Adaptateur local | Garde `127.0.0.1:3551` et lit l'identité dans `account.json` | §3.2 : adaptateur local conservé et étendu ; le jeu n'envoie rien au VPS directement. |
| Contenu du casier sur le VPS | Un petit document (emplacements, bannière, favoris, styles, XP), pas le `profiles.json` entier | Le fichier fait 1 Mo, dont 4 000 objets ; le serveur garde à part la liste courte des objets donnés. |
| Qui synchronise | Le launcher, avant *Jouer* et à la fermeture de Fortnite | Le lobby garde le profil en mémoire : il faut l'arrêter avant d'écrire, ce que seul le launcher sait faire. Aucun changement du lobby. |
| Conflit entre deux Macs | La version du serveur gagne | §5.2 : le VPS est l'autorité ; cas rare (il faut un envoi raté puis une écriture d'un autre Mac), signalé dans le journal. |
| XP | Jamais en baisse, au plus 1 000 XP par minute depuis la dernière écriture | Seule règle vérifiable par le serveur tant qu'il ne reçoit pas les résultats de parties (§11). |
| Objets possédés | Objets de base + objets donnés par l'admin, ou casier complet ; boutique fermée ; pas d'import | Demande de l'admin (17/10/2026) : c'est lui qui décide de ce que chaque compte possède ; un achat ou un import aurait contourné sa décision. |
| Lobby (17/10/2026, après-midi) | Sur le VPS, appelé directement par le jeu ; plus d'adaptateur local | Demande de l'admin : plus de scripts de lobby dans l'app. Remplace les lignes « Adaptateur local », « Contenu du casier » et « Qui synchronise » ci-dessus. |
| Connexion du jeu | Code d'échange à usage unique, demandé par le launcher à chaque *Jouer* | Le mot de passe et la session du launcher ne quittent jamais le trousseau ; c'est le mode que le client 13.40 connaît (`-AUTH_TYPE=exchangecode`). |
| XMPP | TCP 5222, STARTTLS obligatoire, certificat de Caddy copié | Le client Mac utilise libstrophe en TCP ; le jeton du jeu sert de mot de passe XMPP et ne doit jamais circuler en clair. |
| Serveur muet à *Jouer* | Refus avec un message clair | Le lobby, le casier et le matchmaking sont sur le serveur : sans lui, il n'y a rien à lancer. Remplace la ligne « Serveur muet au lancement ». |
| Parties | Encore sur le Mac du joueur ; le VPS les commande à travers le launcher | « Les games on verra après » ; si le launcher est fermé, le jeu affiche un message au lieu de chercher une partie. |
| Préparation des parties (19/10/2026) | Configuration versionnée produite par le VPS ; adaptation native minimale sur le Mac | Retirer du moteur distribué l'extracteur, les clés et les catalogues complets tout en gardant la compatibilité avec les anciens launchers. La simulation dépend toujours du client Mac. |
| Nom de région | « Europe » | Ce que le jeu affiche à la place de « LOCAL » ; le VPS est en Europe et la région du matchmaking est `EU`. |

## Vérifier soi-même

```bash
make -f Makefile.mac test-multiplayer
```

```bash
node --test Tests/LobbyTests.js Tests/LobbyMatchTests.js Tests/LobbyLaunchTests.js Tests/LobbyMatchNetworkTests.js Tests/LobbySocialTests.js Tests/MatchHostTests.js
```

```bash
make -f Makefile.mac test-lobby
```

```bash
npm --prefix Launcher test
```

```bash
npm --prefix Launcher run typecheck
```
