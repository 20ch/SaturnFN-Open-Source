# Vérification des régressions de gameplay sur Mac 13.40

Ces essais utilisent le client de test local et le serveur déjà démarré. Ils
modifient son inventaire, ses points de vie et sa position. Attendre que le
personnage soit visible avant de lancer le probe. Exécuter les commandes
séquentiellement : deux probes simultanés ne doivent pas partager le tick.

Compiler le serveur, le module natif et le probe :

```sh
make -f Makefile.mac -j4 all Binaries/Mac/LocalServiceRedirect.dylib Binaries/Mac/MacReflectProbe
make -f Makefile.mac test test-match
```

Relancer le client si le module natif a changé. Prendre son PID dans
`Saved/Lobby/client-pid.json`, puis lancer sur une partie neuve :

```sh
Binaries/Mac/MacReflectProbe <PID> --with-host \
  gameplay-fixture set-vitals:100:0 \
  test-consumable:Athena_ShieldSmall:25:100 \
  test-consumable:Athena_ShieldSmall:50:100 \
  test-consumable:Athena_ShieldSmall:50:100 \
  test-consumable:Athena_Shields:100:100 \
  set-vitals:100:0 test-consumable:Athena_Shields:0:100:12000:cancel \
  set-vitals:40:100 test-consumable:Athena_Medkit:100:100:30000

Binaries/Mac/MacReflectProbe <PID> --with-host test-edits:native
Binaries/Mac/MacReflectProbe <PID> --with-host test-edits:native:rapid
Binaries/Mac/MacReflectProbe <PID> --with-host test-zipline
Binaries/Mac/MacReflectProbe <PID> --with-host test-splash
Binaries/Mac/MacReflectProbe <PID> --with-host test-splash:build test-splash:pawn test-splash:pawn-overlap
Binaries/Mac/MacReflectProbe <PID> --with-host test-pickup-world discovery-state
Binaries/Mac/MacReflectProbe <PID> --with-host test-map-startup
Binaries/Mac/MacReflectProbe <PID> --with-host test-special-loot
Binaries/Mac/MacReflectProbe <PID> --with-host test-booth-native
Binaries/Mac/MacReflectProbe <PID> --with-host test-booth-native:scan
Binaries/Mac/MacReflectProbe <PID> --with-host test-booth-native:dedupe
Binaries/Mac/MacReflectProbe <PID> --with-host test-building-visuals
Binaries/Mac/MacReflectProbe <PID> --with-host test-building-overlap
Binaries/Mac/MacReflectProbe <PID> --with-host test-damage-overlay
Binaries/Mac/MacReflectProbe <PID> --with-host goto:163840.9:-179300:-650 view:-25:-90 test-hit-wobble
Binaries/Mac/MacReflectProbe <PID> --with-host test-crash-pad
Binaries/Mac/MacReflectProbe <PID> --with-host test-launch-pad
Binaries/Mac/MacReflectProbe <PID> --with-host test-quality-settings
Binaries/Mac/MacReflectProbe <PID> --with-host test-sniper
Binaries/Mac/MacReflectProbe <PID> --with-host test-sniper-pawn
Binaries/Mac/MacReflectProbe <PID> --with-host test-reload-fire test-reload-fire:WID_Shotgun_Standard_Athena_C_Ore_T03
Binaries/Mac/MacReflectProbe <PID> --with-host test-emote-movement
Binaries/Mac/MacReflectProbe <PID> --with-host test-emote-movement:EID_BillyBounce
Binaries/Mac/MacReflectProbe <PID> --with-host test-emote-movement:EID_SneakingTraversal
Binaries/Mac/MacReflectProbe <PID> --with-host bot-visuals:40
Binaries/Mac/MacReflectProbe <PID> --with-host test-ai-presentation
Binaries/Mac/MacReflectProbe <PID> --with-host test-ai-player-actions
Binaries/Mac/MacReflectProbe <PID> --with-host test-ai-player-scenario
Binaries/Mac/MacReflectProbe <PID> --with-host test-ai-bot-combat
Binaries/Mac/MacReflectProbe <PID> --with-host test-ai-bot-combat:rotating
Binaries/Mac/MacReflectProbe <PID> --with-host test-ai-bot-combat:teams
Binaries/Mac/MacReflectProbe <PID> --with-host test-ai-bot-combat:measure
Binaries/Mac/MacReflectProbe <PID> --with-host test-ai-ramp
Binaries/Mac/MacReflectProbe <PID> --with-host bot-state
Binaries/Mac/MacReflectProbe <PID> --with-host bot-motion:4
Binaries/Mac/MacReflectProbe <PID> --with-host weapon-trace
```

Résultats attendus :

- Tremplin : `test-launch-pad` vérifie une pose sur un plancher existant puis une pose avec création automatique
  du plancher. Chaque pose doit créer un piège et consommer un tremplin ; le plancher automatique coûte 10 matériaux.
  L'inventaire, les matériaux et les acteurs temporaires sont restaurés à la fin.
- Qualité : `test-quality-settings` appelle les mêmes réglages natifs que le menu et vérifie les huit variables
  `sg.*` réellement utilisées par le rendu, puis restaure les valeurs sans les enregistrer. Il fonctionne aussi
  dans le lobby, sans `--with-host`. En mode Performance, vérifier en plus qu'un choix fait dans le lobby reste
  actif après le lancement d'une partie.

- Tyrolienne : `test-zipline` entre sur la plus proche, vérifie le déplacement,
  puis appelle le gestionnaire natif de la touche de saut du joueur. La sortie doit afficher `exit=0 jumped=1
  movement=3` (chute). Un appel direct à la routine de sortie ne couvre pas les
  contrôles de rôle du chemin d'entrée clavier/manette ; le `Jump` réfléchi
  d'`ACharacter` contourne aussi ce chemin. Vérifier en jeu
  que la touche de saut quitte la tyrolienne après sa brève temporisation native.

- Sniper : `test-sniper` équipe le fusil à verrou rare et vérifie que sa lunette
  appartient à une arme à visée et reste autorisée pour le joueur humain. Un
  vrai tir natif doit consommer une balle et réduire les PV d’un mur temporaire
  sur un plancher isolé. La position, la vue, le mouvement, les munitions du
  sniper et l’arme initiale sont restaurés ; le mur et le plancher sont supprimés.
  `test-sniper:<WID>` essaie un autre sniper. Le zoom et le réticule en visée
  restent à vérifier manuellement avec le clic droit.

- Sniper sur un joueur : `test-sniper-pawn` pose un plancher privé très haut,
  rend le joueur invulnérable et fige le Phoebe vivant le plus proche à 15 m.
  Un fusil d'assaut (hitscan) doit lui retirer des PV, puis des tirs du sniper
  à verrou rare en visée (jusqu'à 5) doivent le toucher. Pour chaque projectile,
  le test affiche ses drapeaux d'impact (0x904 : 0x20 `bProcessLocalHits`,
  0x01 tireur local), sa trajectoire et son passage au plus près du bot. Échec
  si aucun tir ne touche, ou si un tir traverse la capsule sans dégâts. Avant
  le correctif (`MacProjectileHits.h`), les projectiles de l'hôte traversaient
  joueurs, bots et murs sans dégâts. `test-sniper-pawn:<WID>[:<cm>]` change
  d'arme ou de distance. L'arme tenue avant le test est rendue.

- Combat entre IA joueurs : `test-ai-bot-combat` exige deux Phoebe vivants et au
  sol, sur des équipes différentes, pendant la phase de combat du host. Il
  vérifie d'abord que l'équipe native du pawn (`GetActorTeam`) correspond à
  `PlayerState.TeamIndex`, puis
  place les deux bots sur un plancher temporaire avec un fusil chargé et un
  bouclier élevé. Les deux doivent consommer des munitions et recevoir de vrais
  dégâts en vingt secondes. `LastHitBy` est affiché pour diagnostic, car le
  client ne le renseigne pas toujours pour les tirs des IA. Le mode `:rotating`
  annonce un prochain cercle éloigné dans trente secondes, tout en gardant le
  cercle actuel sûr : les bots doivent tirer pendant leur rotation et les
  dégâts mesurés ne doivent pas provenir de la tempête.
  La position, les points de vie, le maximum de
  bouclier, les inventaires et la visibilité sont restaurés ; le plancher et
  les murs créés par les deux bots sont supprimés. Sans host attaché, omettre
  `--with-host` pour piloter le même comportement IA depuis le probe ; préfixer
  alors la commande par `enable-native-gameplay`. `:teams` inspecte seulement
  les équipes natives, y compris avant l'atterrissage.
  Le suffixe `:teams` affiche uniquement les deux équipes natives et celles des
  PlayerStates, sans créer de fixture ni modifier les bots.
  Le suffixe `:measure` garde les deux bots en combat pendant quinze secondes,
  leur donne 120 bois et affiche le délai avant le premier tir, les balles
  tirées par seconde et les dégâts reçus ; les murs et rampes posés sont
  supprimés ensuite. Attendu : premier tir en moins de deux secondes et un
  chargeur vidé sur l'adversaire. La sonde vérifie aussi que le bouclier lu en
  mémoire (`CurrentShield`) est égal au `GetShield` natif. Les bots qui nagent
  sont exclus : téléportés, ils gardent l'interdiction de tirer de l'eau.
- Rampe : `test-ai-ramp` pose une rampe en bois
  d'un bot avec `RampRiseYaw` sur un plancher temporaire et mesure les hauteurs
  autour. Attendu : la rampe monte vers +X jusqu'à son pivot (le milieu de son
  bord haut) et le plancher reprend au-delà.
- Statut IA : toutes les trente secondes, le host écrit `Decisions: fighting N
  (… ms mean, … late mean)` en plus de `Status:`. En combat, le retard moyen
  doit rester sous 0,2 s ; `builds` donne le coût d'une pièce posée.

- Carte : `test-map-startup` appelle cinq fois le vrai tick corrigé avec un widget
  sans monde ni carte interne ; le client reste ouvert et le zoom en attente est
  conservé. Le test refuse de démarrer sans le hook courant. Ouvrir aussi M dès
  l'arrivée dans Apollo, fermer et rouvrir plusieurs fois, puis zoomer : la carte
  doit apparaître et le client doit rester actif. Les tests runtime couvrent la
  construction retardée, sa reprise et les changements de zoom après création.

- Conteneurs spéciaux : une caisse de largage bleue, un coffre métallique de
  coffre-fort et un lama produisent leur propre groupe de loot. Une deuxième
  ouverture ne produit aucun objet supplémentaire. Le hook `SpawnLoot` des
  classes de largages couvre aussi les rappels natifs et la destruction du lama.
- Cabine : entrée, sortie automatique, joueur à nouveau visible et gadget
  `AGID_Disguise_*` dans son inventaire. Le client doit avoir chargé la dernière
  version du module natif. Les factions des cabines/coffres proviennent de leur
  composant de sélection ; le verrou du scanner doit refuser une ouverture
  directe avant validation du déguisement. `:scan` contrôle ensuite le scan
  natif, le déverrouillage, le coffre marqué ouvert et son loot. `:dedupe`
  vérifie que deux attributions successives laissent un seul déguisement.
  Les effets de faction disparaissent avec l'objet ou le changement de pawn,
  y compris les effets natifs qui subsistaient sur le PlayerState après le bus.
  Le test de scan branche temporairement le callback de loot à jour sur le
  coffre testé ; les pointeurs et flags d'autorité sont restaurés à la sortie.
- Lamas : au début des zones, la classe et les quantités viennent de
  `FortAthenaMapInfo.LlamaClass/LlamaQuantityMin/LlamaQuantityMax`. Les acteurs
  existants sont conservés et la génération de secours s'arrête au compte prévu.

- Loot : après un scan déjà effectué, le premier objet de coffre doit se déplacer
  horizontalement en moins de 600 ms, avant le prochain scan à une seconde ;
  trois armes finissent dispersées avec au moins 75 cm d'écart. Un objet lâché
  par le joueur sans destination commence dans l'état posé, tombe d'au moins
  20 cm sans sauter vers le haut ; le loot de mort avec destination conserve
  sa dispersion.
  +7 matériaux et +7 munitions sont ramassés automatiquement, l'arme reste au sol.
  Une arme soulevée retombe, puis reste sur un plancher de test avant de tomber
  après sa suppression. Les objets et le plancher temporaires sont supprimés,
  y compris si une vérification s'interrompt.
  `discovery-state` doit afficher les lieux découverts au lieu des « ??? ».

- Minis : 0 → 25 → 50 ; à 50, la potion restante n'est pas consommée.
- Splash : au sol, `test-splash` lance un vrai aspergeur en visant les pieds.
  Au sol et sur plancher, il doit exploser à moins de 150 cm du joueur dès le premier impact, rendre 20 PV
  (40 → 60, bouclier 50 conservé) et consommer exactement un objet.
  `:build` vise un plancher temporaire isolé ; `:pawn` vise un Pawn temporaire
  muni d'une sphère de collision bloquante. Le premier acteur touché doit être
  celui du scénario. Le journal donne cet acteur, son composant, le rôle réseau
  du projectile et `bShouldBounce` pour diagnostiquer un rebond.
  `:pawn-overlap` utilise la même sphère en chevauchement et exige aussi un
  contact réel, une explosion proche et aucun rappel de rebond manuel du parent.
  Le probe observe les rappels natifs sans appliquer de soin lui-même ; il
  restaure la position, les points de vie, la visée, l'inventaire et l'arme
  initiale, puis supprime les acteurs temporaires.
- Grosse potion : 50 → 100. Une utilisation interrompue laisse le bouclier et
  le nombre de potions inchangés.
- Kit médical : 40 → 100 points de vie, bouclier conservé, un kit consommé.
- Édition : mur plein → porte → mur plein par le relâchement natif, sans
  hooks de traçage sur les fonctions d’édition. `test-edits:native:rapid`
  enchaîne douze remplacements sans la pause de 250 ms du test de base. Chaque
  remplacement doit activer `EBA_Placement` (4) immédiatement, conserver l’équipe
  du mur et ne dépenser aucun bois. Le remplacement natif ne garde pas les PV :
  mur à 75 ou 150 PV, la porte repart de 84/140 avec 56 PV de construction
  (`replace-health`). L’ancien acteur
  est détruit ; l’éditeur, l’outil et le contrôleur sont libérés. Une fin d’édition
  tardive pour l’ancien mur ne doit pas interrompre l’édition suivante. Les murs
  temporaires sont supprimés, y compris après un échec. Vérifier aussi au clavier
  que des appuis rapides sur la touche d’édition ciblent la nouvelle pièce.
  État au 7 novembre 2026 : le 2ᵉ passage de `test-edits:native` (`editor=0`) et le
  `context=0` du mode `rapid` échouent, à l’identique sur le moteur publié avant ces
  corrections. Les éditions réelles enchaînées passent : voir `test-building-life`.
- Vie d’une pièce : `test-building-life` pose, édite et casse de vraies pièces par
  le code du host, à lancer pendant l’échauffement (joueur au sol, sinon l’édition
  est annulée). La pièce posée porte l’équipe du joueur. La pièce éditée a le
  matériau animé (`Wood_lvl1_Wall`, pas `Wood_lvl1_Static`) et ses morceaux montent.
  Cassée ensuite, elle joue sa mort (animation 3) puis se cache, comme une pièce jamais
  éditée. La pièce d’une autre équipe est refusée, la sienne acceptée.
  `test-building-life:shots` enregistre des captures de la pose et de l’édition dans
  `~/Library/Application Support/Epic/FortniteGame/Saved/Screenshots/MacClient` : on
  doit voir l’hologramme bleu dans les deux cas.
- SCAR en tir continu (hôte local) : vider un chargeur en terrain dégagé, puis
  en visant près du bord d’un mur, en avançant/reculant et en tournant la caméra.
  Une traînée ne doit pas repartir derrière le canon lorsque l’impact du tracé
  caméra se trouve entre la caméra et le canon. Seul ce traceur est omis ;
  l’impact, les dégâts, le bloom et les munitions restent ceux du tir natif.
  Le journal de démarrage doit contenir `Backward local hitscan tracers suppressed`.
  Vérifier aussi les traînées des autres joueurs et les armes à projectile.
  Le correctif est limité aux hitscans du joueur local autoritaire. Les tests
  natifs couvrent la géométrie et une série de 30 directions ; l’essai visuel en
  jeu reste nécessaire pour confirmer le symptôme intermittent signalé.
- Tirs du host : `spawn-player-bot weapon-trace:clear weapon-trace:fix`. Un pion créé par
  le host n’est pas touché sans collision de requête (`no hit`), il l’est avec
  (`CharacterMesh0`). Pour un invité, le journal `[Guests]` signale `weapon hits restored`
  s’il l’a perdue après son apparition.
- Tyrolienne : mode de déplacement personnalisé 8, déplacement effectif sur
  le câble, puis sortie par saut.
- Visuels des constructions : pose avec `EBA_Placement` (4), montée des PV,
  puis `EBA_Destruction` (3) après la mort native. Le rappel local est testé
  après les dégâts autoritaires. Les remplacements d'édition restent exclus.
- Premier coup : `test-damage-overlay` endommage un mur temporaire et appelle
  le créateur natif de la couche de dégâts. Les PV diminuent, le mesh principal
  reste visible et `DamageOverlayComponent` reste absent. Le module Mac supprime
  ce mesh supplémentaire au matériau `Translucent_hitEffects`, qui assombrissait
  la structure dès le premier coup ; ses matériaux de dégâts habituels restent
  actifs. Le mur temporaire est supprimé à la fin du test.
- Tremblement après un coup : `test-hit-wobble` donne un coup de pioche au
  bâtiment visé (ici un mur de la grange de l'île d'échauffement, 300 PV). Le
  coup tremble la pièce et ses voisines par les données primitives 23 à 25
  (décalage de position des matériaux). En qualité de matériaux basse
  (`r.MaterialQualityLevel 0`, ombrage bas), les shaders Mac dessinent ce
  décalage en noir tramé pendant environ 2 s. Le test exige les PV en baisse,
  l'état `DamageVisualsState` animé (1) et un décalage nul sur toutes les
  pièces à moins de 20 m en qualité basse, non nul en qualité moyenne/haute.
- Matelas de chute : `test-crash-pad` s'exécute au sol, avec la pioche. Trois
  matelas ajoutés donnent la capacité passive `GA_Athena_AppleSun_Passive`
  (ensemble `AS_Athena_AppleSun`), qui propose « utiliser le matelas de chute »
  pendant une chute de 15 m. Le vrai `ServerAttemptInventoryDrop` doit retirer
  l'objet et la capacité : plus d'invite pendant la chute suivante. Trois
  nouveaux matelas sont ensuite lancés un par un : le host retire la pile vide
  (l'objet persiste à 0 pour finir le lancer), remet la pioche en main et la
  capacité disparaît. Le test supprime le matelas jeté au sol.
- Rechargement : `test-reload-fire` tire une rafale, recharge, puis tire de
  nouveau sans changer d'arme. Après le rechargement, `ActiveAbility` est vide,
  `IsReloading=0`, le chargeur est plein, la réserve a payé exactement les
  munitions chargées, et la deuxième rafale consomme des munitions. Avec le
  fusil à pompe, une seule cartouche est rechargée.
- Emotes lentes : exécuter au sol avec le joueur vivant et sans emote en cours.
  Conga/Billy Bounce (120 cm/s) et la marche furtive (85 cm/s) doivent démarrer, puis être interrompues par
  un coup de pioche natif. Le test vérifie le retour de `MaxWalkSpeed` à sa valeur
  initiale, `EmoteWalkSpeed=0` et les trois restrictions de déplacement libérées.
  Le host conserve le rappel natif de fin d'emote avant de nettoyer ces champs.
  Une capacité active qui charge encore son animation conserve sa configuration ;
  l'enchaînement des emotes réapplique celle de la nouvelle après l'activation.
- Lunettes : les `ScopeMesh1P` des armes des NPCs ont `bOnlyOwnerSee` activé,
  y compris sur les armes sans visée à lunette, ainsi que sur les armes des
  invités dans le processus hôte. Ce drapeau reste désactivé sur les armes du
  joueur local : son Blueprint gère la visibilité en visée.
  Vérifier sur l'île de départ que la pioche seule n'affiche aucune lunette,
  qu'un sniper local affiche sa lunette en visée, puis la masque en relâchant
  la visée et après un changement d'arme. Répéter avec un joueur invité.
- Corps des bots : chaque bot Phoebe et chaque garde/boss MANG a ses
  `CharacterPartSkelMesh_*` (tête, corps…) avec un mesh, comme le joueur.
  Sans eux, seuls l'arme et la pioche du bot sont visibles.

Le probe retourne un code non nul si une assertion échoue. Les durées sont
des délais de test en temps réel ; le kit dispose de 30 secondes pour supporter
un client ralenti. Elles ne changent pas les durées de consommation en jeu.

Les patches natifs vérifient l'UUID et les instructions du build
`13.40-CL-14190742-Mac`. La correction de `IsServer` concerne les objets
`GameplayAbility` ; le chemin de streaming client de la carte est conservé.

Le test du bridge couvre aussi une confirmation émise pendant l’équipement
d’un objet : les RPC d’édition et de fin d’édition, dont les paramètres sont
capturés dans les registres, sont traités après ce changement d’objet au lieu
d’être perdus dans leur corps serveur vide. Les autres appels suspendus
conservent leur comportement natif pour éviter de relire une pile expirée.

## IA : costumes, détection et poses

Les bots joueurs sans navigation choisissent des atterrissages espacés, puis
réservent leur coffre et les coffres voisins pendant leur trajet. Une ligne de
vue bloquée par un mur destructible n'exclut plus le loot : ils sortent la pioche,
frappent, vérifient les PV et reprennent le trajet après destruction. Les dégâts
de secours passent par `ForceBuildingHealth` et la mort native uniquement sur le
build Mac vérifié ; ils partagent le plafond de ressources avec les coups natifs.

Ils lisent le centre/rayon natifs du `SafeZoneIndicator`. La rotation commence
avec un temps de trajet majoré pour les détours, une vitesse prudente adaptée
au déplacement observé (plus basse en nage) et 35 secondes de réserve. Elle
prend aussi en compte les cercles qui se déplacent sans changer de rayon.
La zone passe avant le loot, les combats,
les constructions de défense et les soins immobiles. Un objectif intérieur
reste actif jusqu'à l'arrivée, pour éviter les demi-tours à la frontière.
Un bot blessé, désarmé ou dépassé par plusieurs adversaires fuit ; avec des
matériaux, il pose un mur entre lui et la menace. Chaque mur coûte 10 matériaux
réels et appartient à son équipe. Les gardes conservent leurs patrouilles et leur
détection progressive. La nage prend aussi en charge le mode Fortnite
`EFortCustomMovement::SurfaceSwimming` (10), qui bloquait leurs décisions dès
l'entrée dans l'eau. Les déplacements vérifient la largeur du corps avec des
balayages sphériques et des points de sol espacés de 160 cm au maximum, en
suivant la hauteur des pentes. Un détour conserve son côté jusqu'au passage
de l'obstacle ; les positions récentes permettent de détecter
une boucle et de changer de route. Les petites descentes et sauts conservent
leur élan et leur gravité. Un segment validé est réutilisé au maximum 0,5 seconde
avec une nouvelle vérification d'obstacle. Le sol est revérifié si une décision
tarde, dans les budgets de travail existants ;
le client Mac ne fournit toujours pas de maillage Recast pour des itinéraires
complets à travers tous les bâtiments.

Lancer `test-ai-player-actions` avec un bot joueur vivant : un coffre produit du
loot, un mur coûte 10 bois et sa destruction réduit réellement ses PV à zéro.
`test-ai-player-scenario` nécessite le host à jour, la phase SafeZones, son
indicateur de tempête déjà créé, un joueur local vivant et un bot
joueur au sol. Il laisse le host décider : ouverture d'un coffre proche, retraite
avec mur de défense devant un joueur, puis rapprochement vers une zone de test.
Il remet les flags, PV, positions, équipe et paramètres de zone après le contrôle.
Le coffre ouvert et les matériaux dépensés restent consommés. Les tests runtime
couvrent aussi les seuils de retraite, les dernières petites zones et l'attribution
de destinations distinctes.

`test-ai-navigation` nécessite la phase SafeZones, un indicateur natif et un bot
joueur au sol. Il crée un sol temporaire et trois murs indestructibles. Le cercle
actuel reste sûr, mais le prochain cercle est annoncé à 40 secondes : le bot doit
partir avant les dégâts, contourner les murs et atteindre l'intérieur de ce cercle.
Le test mesure le déplacement après 3 secondes, le détour latéral et l'arrivée.
Il restaure positions, PV, flags et paramètres de zone, puis détruit les objets
temporaires. Les tests runtime parcourent un mur large, des obstacles décalés,
une falaise, une impasse et une cible de déplacement mobile avec accélération
et collision simulées.

`test-ai-presentation` contrôle les personnages PNJ des gardes, conserve les PV
et le bouclier existants, vérifie les états Alerted/Threatened et les composants
animés. Il remet les indicateurs de détection à zéro après le contrôle. Lancer
ce test peu après la préparation d’une partie, avec au moins un bot joueur vivant.
`bot-state` affiche la vitesse de déplacement, la vitesse lue par l’animation,
le personnage et les flags de dégâts. Une vitesse positive du déplacement doit
se retrouver dans l’animation d’un bot visible.

Les gardes MANG héritent eux aussi de Phoebe : leur identification utilise le
pawn MANG. Les costumes des gardes en mode bibliothèque sont choisis dans les
ensembles natifs correspondant au tag de faction de leur spawner. Le personnage
de secours de `CustomizationLoadout` n’est plus utilisé pour ces gardes. Les
boss conservent leur personnalisation explicite.

Le comportement sans navigation attend une suspicion complète avant les tirs :
deux à quatre secondes de visibilité continue selon la distance, perte de
suspicion derrière un obstacle et recherche limitée après perte de vue. Le « ? »
utilise le compteur natif et passe au « ! » rouge à la détection complète. La
visée des gardes et boss comporte une erreur persistante et un suivi limité à
90 degrés par seconde. Vérifier sur un garde visible que le compteur se remplit
avant sa première rafale.

Pour tester la poursuite, se montrer à un bot joueur ou à un boss alerté, puis
poser un mur entre les deux personnages et se décaler derrière ce mur. Le bot
doit cesser de suivre le déplacement caché, se rapprocher du mur et sortir sa
pioche. Vérifier qu’il reprend son arme si le mur disparaît ou si la cible
ressort, avec un délai avant de tirer. Répéter avec un mur de son équipe pour
vérifier qu’il cherche un passage sans le frapper.

Au spawn, tous les PNJ reçoivent des minimums PV/bouclier nuls et leurs flags de
protection sont retirés même si leurs PV étaient déjà valides. Les poses du
squelette principal et des pièces de costume sont actualisées.

Tirs : sur le listen server, le mesh des PNJ (autorité) est en `NoCollision`.
Le tracé d’arme (`FCC_Trace_Weapon`) les traversait. Le host passe ce mesh en
`QueryOnly`. `weapon-trace` doit afficher `<pawn>/CharacterMesh0` pour les PNJ
proches, et non `no hit`.

Marche : la machine d’état de locomotion quitte l’idle sur l’accélération, pas
sur la vitesse. Une entrée de déplacement ponctuelle est consommée dès la frame
suivante ; la capsule glissait donc en pose idle. Le host active
`bForceMaxAccel` pendant chaque déplacement et le retire à l’arrêt, au soin, en
chute et en chute libre. Les attributs de vitesse des PNJ sont vides
(`GetMaxSpeed` natif = 0) : le moteur conserve alors la vitesse du host sans
accélérer. Dans `bot-visuals`, un PNJ en marche doit avoir `bIsAccelerating2D`
et `bIsMoving2D` à 1. `bot-motion` mesure aussi la fréquence des mises à jour de
la capsule et des poses. Vérifier visuellement la marche et une élimination par
balle sur une partie neuve.
