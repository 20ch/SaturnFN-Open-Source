# Parties BR expérimentales sur Mac 13.40

Build ciblé : `13.40-CL-14190742-Mac`, Unreal 4.26, UUID
`7eb9b4be95d73ac4b0b46715ec0145ad`. Solo, duo et squad en local ; arène via le service multijoueur.

## Lancement depuis le lobby

1. Ferme un client ouvert avec l'ancienne bibliothèque.
2. Lance `Lancer Fortnite.command` à la racine du projet.
3. Choisis **Solo**, **Duo** ou **Squads** dans le lobby puis clique **Jouer**.

Le lanceur met à jour le backend local, compile le host et charge le remplacement
Listen. Le backend crée le host au clic Jouer, transmet le mode et les sélections
actuelles du casier, puis attend le signal natif `ready` avant la remise de session.
La destination locale du matchmaking est transformée dans `UEngine::Browse` en
`/Game/Athena/Apollo/Maps/Apollo_Terrain?listen`. Cela conserve le parcours du
client et son monde d'autorité. Aucune ouverture automatique d'un deuxième client.

Une seule partie peut posséder le client. Un verrou natif par PID empêche aussi
un lanceur de diagnostic de poser ses hooks sur un host déjà actif. L'annulation
de la recherche arrête le host avec SIGTERM et attend la restauration des hooks
avant d'accepter une nouvelle recherche. La fermeture normale du WebSocket après
la remise de session conserve le host. La sortie d'Apollo arrête le host.

En mode lobby, le seuil local est d'un joueur et l'échauffement de 15 secondes.
Le host restaure les spawners de véhicules et les spawners MANG placés dans Apollo,
avec leurs définitions, leurs patrouilles, leurs boss et leurs équipements. Il ajoute
15 bots joueurs Phoebe par défaut, répartis sur les points de départ de la carte et
regroupés par équipe en duo/squad. Les gardes/boss ne comptent pas comme adversaires
BR dans le compteur de joueurs ou la victoire. L'échauffement attend la préparation
de la population avant de commencer, dans la limite de l'attente de chargement.

Le parcours Solo Jouer → remise de session → Browse → Apollo a été observé dans
le vrai client, jusqu'au bus et à sa sortie. Les tests couvrent aussi les échanges,
l'annulation, les échecs et la conversion du FURL avec conservation des allocations
Unreal. Une partie complète et plusieurs clients restent à valider.

## Essai à deux Macs

`Saved/Lobby/multiplayer-test.json` (réglé dans SaturnFN, *Paramètres* → *Essai à deux Macs*) change le clic sur
**Jouer** : `{"role":"host","guests":1}` lance le host avec `--expect-humans 2`, et l'échauffement attend alors
l'invité jusqu'à 180 s même si les bots remplissent le minimum. `{"role":"guest","host":"192.168.1.42"}` ne lance
aucun host : la session donne l'adresse de l'hôte et le client y voyage en vrai client réseau, donc sans la
conversion locale de `UEngine::Browse`. Le code serveur natif d'accueil (`UWorld::NotifyControlMessage`, 10 Ko) et
de réplication est présent dans le binaire, mais un invité n'a jamais été accueilli. Procédure :
[docs/test-deux-macs.md](../../docs/test-deux-macs.md).

## Lanceur direct de diagnostic

```sh
node Tools/Match/start.js solo
node Tools/Match/start.js duo
node Tools/Match/start.js squad
```

La commande accepte `--build-root "/chemin/13.40-CL-14190742-Mac"` et `--dry-run`.
`Lancer parties BR.command` reste un raccourci de diagnostic pour le solo direct.
Un client déjà ouvert avec une ancienne bibliothèque doit être fermé puis relancé.

Dans le terminal du serveur, `S` affiche l'état, `P` les joueurs, `B` force le
démarrage depuis l'échauffement même avec un seul joueur, et `Q` arrête le serveur.
Le client reste ouvert. `--bots 0` désactive seulement les bots joueurs ; les
véhicules, gardes et boss d'origine restent restaurés. Le nombre maximal est 99,
réduit au nombre de places libres dans la partie.

Pour inspecter la configuration sans lancer ni attacher le jeu :

```sh
node Tools/Match/start.js solo --dry-run
node Tools/Match/start.js solo --bots 32 --dry-run
```

## Ce qui a été observé dans le vrai client

- Le remplacement de `UWorld::Listen` a chargé Apollo et créé un vrai
  `IpNetDriver` écoutant sur UDP 7777, avec un GameMode Athena d'autorité.
- Le pawn blueprint `PlayerPawn_Athena_C` a été créé par les fonctions Unreal
  de création différée, puis possédé par le contrôleur local.
- Le chargement a fini après correction du flag `bIsDisconnecting`. Le HUD BR
  affiche la vie à 100, les matériaux, l'inventaire et le compteur de joueurs.
- Les déplacements au clavier ont été observés dans Apollo.
- L'appel natif `StartMatch` a atteint l'état `InProgress`.
- La réparation du NetDriver dans les collections de niveaux a conservé
  `World.NetDriver` après le changement de collection.

Ces observations proviennent des probes, des essais manuels et de parties Solo
lancées depuis le lobby. Elles ne valident pas encore tout le cycle d'une partie.

## Corrections intégrées et limites restantes

La bibliothèque remplace le stub Listen avant sa traduction par Rosetta et
refuse les UUID, octets d'origine et cartes non reconnus. Elle conserve le driver
sur les collections DynamicSource et Static. Le host utilise la vtable du tick
Mac et les fonctions réseau natives du client, sans signatures Windows.

Dans le monde Apollo d'autorité du client Mac, les proxies de fondation
`FortHLODSMActor` restaient visibles au-dessus des bâtiments détaillés, donnant
un aspect flou même à proximité. Le host attend que tous les niveaux demandés
soient effectivement visibles, puis masque ces proxies. Il vérifie les nouveaux
proxies une fois par seconde et conserve les `LODActor` normaux du moteur.
Le correctif a été essayé dans Apollo : 616 proxies masqués, façades et escaliers
détaillés retrouvés avec les réglages graphiques d'origine. Le lancement Solo
via Jouer a aussi masqué 616 proxies automatiquement, avec des maisons détaillées
visibles pendant le vol. Un deuxième passage
sans modification a pris 3 ms. Les fonctions du bus restent inchangées.

`ABuildingFoundation::SetDynamicFoundationEnabled` et
`SetDynamicFoundationTransform` sont des stubs serveur vides dans ce client. Le
Blueprint d'inondation `Apollo_WaterSetup_Foundations` les appelle pour placer et
activer les POI du niveau d'eau : Pleasant Park, Sweaty Sands, Frenzy Farm, la
Fortilla, les trois Rickety Rigs, le Yacht, Siren Island et les bâtiments de l'île
d'échauffement restaient absents (53 fondations désactivées). La bibliothèque
redirige les deux stubs vers une écriture de l'état répliqué suivie de
`OnRep_DynamicFoundationRepData` ; le moteur charge alors lui-même ces niveaux.
Essai Solo du 23 octobre : 571 fondations, une seule île d'échauffement avec ses
bâtiments, 616 proxies masqués, 16 niveaux sans nom non chargés comme avant.
Le Blueprint `Apollo_WaterSetup` lit le niveau d'eau dans les événements de
calendrier `WL0` à `WL7` ; sans événement, il garde l'inondation du début de
saison (7, Pleasant Park sous l'eau). Le timeline des deux backends
(`season.calendarEvents()`) envoie `WL0`, l'eau basse de fin de saison : essai du
23 octobre, niveau 0, Pleasant Park sec, Coral Castle et le Lumberyard présents,
837 niveaux chargés. Le niveau des gardes de la Fortilla
(`Fortilla_Foundation_MANG`) est activé mais pas chargé.

Ces niveaux de fondation contiennent leurs propres `LODActor`. Au chargement,
`ABuildingFoundation::OnLevelStreamedIn` les met en pause (`MinDrawDistance` 0,
drapeau `bNeedsDrawDistanceReset`) pour que le HLOD couvre le niveau jusqu'à son
affichage ; `OnLevelShown` ne relance la transition que hors autorité. Sur l'hôte
Mac, l'île d'échauffement et les POI d'inondation restaient donc dessinés par
leur HLOD flou à toute distance, ponton et escaliers masqués. Une fois leur
niveau visible, le host relance le tick de chaque `LODActor` en pause ; ce tick
remet la distance de `r.HLOD.DistanceOverride` puis s'arrête. Essai Solo du
24 octobre : 143 HLOD relancés, île et scierie nettes, aucun HLOD en pause au
passage suivant (`sync-map-rendering`).

La carte ouverte avec M pouvait être construite avant la disponibilité du monde,
de la playlist ou du gestionnaire de carte. Le widget interne restait alors absent
et le tick natif plantait à l'adresse `0x3a0` lors d'un changement de zoom.
Le module natif vérifie les octets du build Mac, relance la construction tant que
le widget manque et applique le zoom seulement après sa création. Relancer le
client pour charger ce correctif.
Vérification du 14 octobre 2026 : cinq ticks natifs sans monde ni carte interne,
puis ouvertures/fermetures répétées avec M et zoom dans une partie Solo lancée
depuis le lobby ; carte visible et client toujours actif.

Les capacités natives Athena sont attribuées avec leur véritable identifiant
d'entrée. Le saut au sol et le sprint ont été essayés au clavier : activation du
saut et vitesse maximale passant de 290 à 550 avec Maj.

Les emotes de déplacement libèrent leur vitesse et leurs restrictions à l'arrêt,
avec conservation de la configuration pendant le chargement de l'animation et
entre deux emotes successives. Le module Mac supprime aussi la couche de mesh
au matériau `Translucent_hitEffects` qui noircissait les structures dès le
premier coup. Les matériaux habituels de dégâts restent actifs.
Vérification du 14 octobre 2026 : Conga et Billy Bounce à 120 cm/s, marche furtive
à 85 cm/s, puis retour à la vitesse initiale après chaque interruption ; mur
temporaire endommagé de 150 à 75 PV avec son mesh visible et sans couche de dégâts
supplémentaire. Relancer le client pour charger le module corrigé.

Un coup sur un bâtiment le fait trembler, ainsi que ses voisins, pendant
environ 2 s : le tick de dégâts écrit une amplitude dans les données primitives
23 à 25 des meshes. En qualité de matériaux basse (ombrage bas), les shaders Mac
rendent ce décalage noir et tramé sur toute la zone. Le module Mac garde ce
tremblement à zéro dans ce seul cas ; les qualités moyenne et haute le gardent.
Vérification du 16 octobre 2026 : mur de grange 300 → 200 PV sans zone noire,
décalage 0 sur 36 meshes en qualité basse et jusqu'à 23,9 en qualité moyenne.

La barre de niveau du HUD (« NIV. 100 » en bas à gauche) restait masquée. Sa
construction (`UAthenaXPBarWidget`) n'écoute le composant XP du contrôleur que
si la playlist donne de l'XP et si le contrôleur n'est pas l'autorité. Sur
l'hôte Mac, le HUD est construit avant que l'hôte ne règle la playlist, et le
contrôleur du joueur local est l'autorité. Le module Mac retire ces deux
conditions de la construction. L'hôte marque ensuite le composant XP comme
enregistré auprès du gestionnaire de quêtes, comme un serveur dédié, seulement
si la playlist autorise la progression d'XP, et copie le niveau dans
`SeasonLevelUIDisplay`. Vérification du 24 octobre 2026 : partie Solo, barre
visible au niveau 100 (9 258 / 50 000 XP) sans action manuelle. Les gains d'XP
en partie (« +XP », médailles, écran d'XP de fin de partie) ne sont pas encore
produits par l'hôte. Relancer le client pour charger ce correctif.

Les recherches de bâtiments et de conteneurs lisent leurs vtables en bloc sur le
thread du jeu, puis sont relancées seulement lorsque la liste des niveaux actifs
change. Les classes et objets natifs sont conservés en cache ; les classes absentes
sont recherchées à nouveau lorsqu'elles arrivent avec le streaming. Les vérifications
du bus cessent après la sortie des joueurs. Les PV sont lus par réflexion dans
`GameplayAttributeData.CurrentValue`, avec repli sur le getter natif si nécessaire.
Le host journalise toutes les 30 secondes la moyenne, le p95 et le maximum de son
temps de tick. Cela mesure le temps ajouté par le host, pas le temps de rendu GPU.

Les recherches de loot et de contrôleurs IA se font maintenant par classe, puis
par lots de 128 objets au maximum avec un budget de 3 ms entre les objets. Les
références conservées entre les ticks incluent le numéro de série, et les bots
gardent la dernière liste de loot complète pendant sa mise à jour. Les positions
des adversaires sont lues une fois par tick pour tous les bots ; les contrôles de
PV/équipe et les traces ne concernent que les candidats proches. Les actions IA
gardent leur ordre de passage avec un budget de 6 ms entre les agents. Une requête
native ou une action individuelle peut dépasser ces budgets ; ceux-ci répartissent
le travail, sans interrompre un appel en cours. Le correctif compile et les tests
de reprise des lots et d'ordre de passage réussissent. Le gain de FPS reste à
mesurer dans une nouvelle partie.

Essais du 12 octobre 2026 : 495 véhicules créés depuis les spawners présents,
20 IA MANG comprenant Kit et Jules, équipement et carte d'accès de Kit, 32 bots Phoebe
avec quatre objets chacun, entrée dans une voiture et carburant initial restauré. Les
53 lectures de PV du dernier probe étaient identiques au getter natif. Les inventaires IA
manquants sont créés puis remplis depuis `StartupInventory`, sans copier les
allocations possédées par les assets. Les voitures reçoivent leur carburant depuis
les plages natives et la capacité de leur réservoir.
Les compteurs natifs distinguent humains et bots : le HUD a été vérifié avec
1 humain et 31 bots vivants, soit 32 joueurs restants après une élimination.

La navigation Recast n'est pas présente dans le monde client inspecté. Le host utilise
alors un comportement de secours : patrouilles d'origine, détection avec champ de vision
et traces de collision, poursuite du dernier endroit vu, déplacements latéraux, tir par
rafales et rechargement depuis les réserves. Les gardes restent près de leur POI et ont
une équipe distincte des joueurs. Les mises à jour sont réparties entre les ticks.
Les collisions empêchent de traverser les murs ; cette solution ne fournit pas encore
une recherche de chemin complète dans les bâtiments.

Les bots joueurs cherchent en priorité une arme utilisable et ses munitions, y compris
quand un adversaire est visible. Les destinations d'atterrissage excluent les boîtes
de munitions et les conteneurs verrouillés ou déjà ouverts. Le choix du loot utilise
des métadonnées mises en cache, puis vérifie au maximum 12 candidats par décision.
Les réservations de coffres couvrent une petite zone ; une route sans progrès pendant
huit secondes est abandonnée. Un inventaire plein peut remplacer un doublon ou un
objet peu utile pour garder des armes complémentaires et des soins.

Leur vitesse horizontale accélère et ralentit progressivement ; la visée et la
rotation du personnage tournent progressivement aussi. Le pilotage des joueurs dispose
d'une boucle distincte, répartie avec un budget de 3 ms entre les agents, pendant que
les décisions coûteuses gardent leur budget de 6 ms. Les détours essaient plusieurs
angles et conservent brièvement le côté choisi. Les collisions et la gravité restent
gérées par le mouvement natif. Ces budgets ne peuvent pas interrompre un appel natif.

En combat, les joueurs gardent leur cible, changent de côté, se placent à la distance
adaptée à leur arme et attendent d'avoir aligné la visée avant de tirer. Entre deux
contrôles de visibilité, ils visent la dernière position observée. Les bots joueurs,
les acolytes et les boss marquent un temps de réaction quand leur cible réapparaît
et tirent par courtes rafales. Une arme chargée de secours peut remplacer une arme
vide à courte portée ; les rechargements hors combat complètent le chargeur depuis
les réserves réelles. Les retraits sont courts et un adversaire affaibli peut être
poursuivi. Sans cible ni loot utile, ils explorent la zone au lieu de rester sur une
petite patrouille autour du point d'atterrissage.

Les bots joueurs peuvent ouvrir à la pioche un passage dans une construction
ennemie qui les oblige à reculer. En poursuite, les acolytes alertés et les boss
peuvent aussi casser le mur qui les sépare du dernier endroit où ils ont vu leur
cible. Ils reprennent ensuite leur arme. Les constructions alliées sont épargnées.

Vérification du 14 octobre 2026 : compilation Mac et tests de sélection d'armes,
retrait/poursuite, alignement de visée, consommation des réserves et lissage des
vitesses réussis. La fluidité visuelle, le temps de tick avec toute la population et
le nombre de bots armés après l'atterrissage restent à mesurer dans une nouvelle partie.

Les PV/boucliers MANG laissés à zéro par les effets serveur du client sont initialisés
une fois au spawn : 100/100 pour les gardes, 400/400 pour les boss. Les chargeurs utilisent
`GetBulletsPerClip` sur l'arme équipée, avec des réserves réelles dans l'inventaire.
Les réparations d'équipement ordinaires ne réinitialisent pas les PV. Pendant les dix
premières secondes du bus, les populations supprimées par le nettoyage natif de
l'échauffement sont restaurées une fois depuis leurs spawners.

Les bots Phoebe reçoivent un personnage et un planeur, choisissent une destination près
du loot et sautent pendant la fenêtre native du bus. Leur descente utilise les états
visuels natifs et des déplacements avec collision ; elle continue après la disparition
du bus. Un contact bloqué contre un rebord revient au mouvement de chute natif.
Les références des bots sont vérifiées par index et numéro de série avant les appels.

Vérifications du 12 octobre 2026 : entrée via `ServerAttemptInteract` dans une voiture,
un bateau et un hélicoptère ; Kit déplacé de 2 185 cm pendant une patrouille ; déplacement
et tirs de Kit avec un chargeur passant de 5 à 1 ; deux bots visibles ayant quitté le
bus, déployé leur planeur puis atteint le sol. Une partie avec le host corrigé a aussi
montré quatre sauts vers des destinations distinctes, deux atterrissages journalisés et
les deux boss et des gardes toujours présents après le bus. Cela ne valide pas encore une partie
complète, tous les chemins de la carte ni la conduite prolongée.
Les chargements initiaux de classes et de shaders peuvent encore produire des pauses.

L'attribution native des ressources de pioche est vide dans ce client Mac. Le
host remplace uniquement ce stub vérifié, sur les vtables des bâtiments chargés,
et retire ses hooks à l'arrêt. L'appel reçoit le pawn ; son contrôleur fournit
l'inventaire. La quantité dépend des dégâts et de la courbe de ressources native,
avec un plafond par objet et la limite de pile du jeu. Les entrées modifiées sont
marquées sales pour que l'actualisation native notifie le HUD.

Les impacts de pioche ont donné du bois, de la pierre et du métal dans Apollo.
Les totaux lus dans l'inventaire et affichés sur le HUD étaient identiques :
53 bois, 49 pierre, 2 métal. Un ajout limité à 999 bois a crédité seulement les
946 unités restantes ; l'ajout suivant a été refusé avec zéro unité créditée.
Ces essais utilisent le même correctif que le host, dans le monde de diagnostic.
Une nouvelle partie Solo lancée depuis Jouer a aussi installé les hooks
automatiquement et attribué de la pierre et du métal après l'atterrissage,
pendant la phase des zones, avec la pioche sélectionnée dans le casier.

Le host attend le contrôleur Athena, son PlayerState, le vrai blueprint du pawn
et la playlist avant de préparer la partie. Le pawn local existe avant l'appel
natif StartMatch. Les paramètres FTransform sont alignés à 16 octets ; les tailles
FProperty et les masques des booléens suivent les structures Mac observées.

Les cosmétiques sont transmis comme références d'objets dans FortAthenaLoadout,
avec filtrage par classe. Les FString et TArray ne sont pas copiés entre objets.
La pioche sélectionnée utilise sa WeaponDefinition si elle est disponible.
Un joueur à terre est conservé parmi les joueurs vivants ; la sortie d’Apollo
arrête le host avant toute nouvelle initialisation dans le lobby.
Les paramètres des fonctions d'inventaire sont obtenus par réflexion et une
attribution n'est annoncée comme réussie que si les quantités ont augmenté.
Les retours des hooks sont libérés à l'arrêt, et leur arène reste mappée dans le
client jusqu'à sa fermeture pour éviter de retirer du code encore en cours d'exécution.

**Restent à valider dans le jeu :** autres objets et cosmétiques, construction,
zones, éliminations, duo/squad avec d'autres clients et cycle complet jusqu'au
retour au lobby. Le skin sélectionné, la pioche, les déplacements et la récolte
décrits ci-dessus ont été observés dans Apollo.

Les diagnostics du parcours lobby sont `Saved/Lobby/match-state.json` et
`Saved/Lobby/match-host.log`. Le backend exige le jeton local sur les tickets et
les sessions ; un ticket ne peut être consommé que par un seul WebSocket.
Le format des états et des sessions suit les échanges du
[backend LawinServerV2](https://github.com/Lawin0129/LawinServerV2/blob/main/matchmaker/matchmaker.js).
Le code du host utilise uniquement le profil Mac de ce build.

## Vérifications et diagnostics

```sh
make -f Makefile.mac -j4 all Binaries/Mac/LocalServiceRedirect.dylib
make -f Makefile.mac test-match
make -f Makefile.mac test
make -f Makefile.mac test-lobby
```

Les tests de runtime utilisent leur propre processus. Ils ne prouvent pas le
fonctionnement d'une partie complète. Les probes nécessitent l'accès de débogage
au client et doivent être exécutés séparément du host :

```sh
make -f Makefile.mac -j4 Binaries/Mac/MacProbe Binaries/Mac/MacEngineProbe Binaries/Mac/MacReflectProbe
Binaries/Mac/MacEngineProbe <PID>
Binaries/Mac/MacEngineProbe <PID> --inspect-world
Binaries/Mac/MacReflectProbe <PID> netmode foundations:8 levels:Agency
Binaries/Mac/MacReflectProbe <PID> sync-map-rendering
# Lecture seule, aussi pendant une partie :
Binaries/Mac/MacReflectProbe <PID> --with-host foundation-audit:6
# Monde de diagnostic uniquement, sans host actif :
Binaries/Mac/MacReflectProbe <PID> populate-map test-native-vehicle:FortDagwoodVehicle
Binaries/Mac/MacReflectProbe <PID> test-native-vehicle:MeatballVehicle_L_C test-native-vehicle:HoagieVehicle_C
Binaries/Mac/MacReflectProbe <PID> test-ai-behavior:combat
Binaries/Mac/MacReflectProbe <PID> test-ai-flight
Binaries/Mac/MacEngineProbe <PID> --console "r.Streaming.PoolSize"
```

`--travel-solo`, `--spawn-player` et `--prepare-solo` modifient l'état du client.
`--console` exécute les commandes Unreal données ; une requête de CVar écrit sa
valeur dans le journal du client. Les commandes `netmode` et `foundations` du
probe de réflexion lisent le mode réseau et les niveaux proches du joueur.
`levels:<texte>` et `levelactors:<texte>:<limite>` inspectent la visibilité et les
composants des niveaux dont le nom contient le texte. `sync-map-rendering`
modifie la visibilité des proxies avec le même correctif que le host.
`foundation-audit[:<limite>]` regroupe toutes les fondations par état
(activée, type dynamique, niveau choisi, streaming) avec leurs `AdditionalWorlds`,
compte les proxies masqués et liste les niveaux non chargés.
`FORT_MAC_MATCH_CHARACTER=<CID du casier>` permet au probe de demander un
personnage déjà chargé, sans skin codé en dur.

`harvest-fixture:<0|1|2>[:filtre]` téléporte le pawn près d'un objet donnant du
bois, de la pierre ou du métal. `test-harvesting` installe temporairement le
correctif, donne des coups de pioche pendant cinq secondes et affiche les piles.
Le pawn est protégé des dégâts uniquement pendant ces cinq secondes.
`test-resource-limit:<0|1|2>` remplit une pile et vérifie un ajout excédentaire.
Ces commandes modifient le monde de diagnostic et doivent être utilisées sans
host actif. Elles ne sont pas nécessaires pour jouer normalement.

| Élément | RVA / slot Mac vérifié |
| --- | --- |
| TUObjectArray | `0xc3d3df0` |
| FName construction / conversion | `0x4c9b6d0` / `0x4c9c6d0` |
| StaticFindObject | `0x4eb5480` |
| UObject::ProcessEvent | `0x4e98b60`, slot 67 |
| FMemory::Realloc | `0x4aee1a0` |
| GEngine | `0xc44b780` |
| FortEngine::Tick | `0x3148ad0`, slot 86 |
| Attribution des ressources (stub remplacé) | `0x2cec230`, slot 400 |
| Quantité native de ressources d'un bâtiment | `0x2cebab0`, retour float dans XMM0 |
| UWorld::Listen (stub remplacé) | `0x70ca1f0` |
| UEngine::Browse (Solo essayé depuis Jouer) | `0x7046c20`, slot 137 |

Les adresses StaticLoadObject et du SpawnActor direct restent des candidats
issus du binaire. Le parcours Mac utilise les objets chargés et la création
réfléchie différée dont les appels ont réellement été essayés.

## Arène chapitre 2 saison 3

Le mode `arena` utilise `Playlist_ShowdownAlt_Solo`, présent dans les paks 13.40.
Le VPS prépare ce mode avec `arena: { season: 13, minHumans: 2, bots: 0 }`
et une liste `botCosmetics` vide. L’adaptateur refuse toute autre configuration.
Le lancement de diagnostic est `node Tools/Match/start.js arena`; un seul client
reste en attente jusqu’à la connexion d’un deuxième joueur.

Le host interdit les bots joueurs et les boss, bloque les fonctions réfléchies
`SpawnAndConfigureAI` et `TrySpawnAI`, désactive les spawners de
gardes et supprime les contrôleurs IA créés par les niveaux. Le
`StartMatch` natif et le départ du bus attendent au moins deux contrôleurs humains
initialisés, avec des PlayerStates et connexions distincts. Une déconnexion
pendant le décompte remet l’attente à zéro. Ni le temps écoulé ni une commande de
démarrage forcé ne peuvent contourner cette condition. La console native est
désactivée pour ce mode.

Le host émet `listening` après la préparation du monde et du NetDriver, afin que
le VPS puisse faire rejoindre les invités, puis `running` après le départ réel.
Les modes BR conservent leur protocole et leur configuration de bots.

Le HUD des points (`ArenaScoringHUD`) vient d’AthenaHUD lui-même : il l’ajoute quand
l’événement actif du client est une arène. L’hôte envoie `ClientNotifyMatchEntered`
(avant la playlist pour son propre joueur, à l’arrivée pour un invité) et la
bibliothèque du client aligne cet événement sur la playlist juste avant que le HUD le
lise, puis l’efface en quittant la partie. Chaque élimination crédite aussi l’équipe
(`TeamKillScore`, `ClientReportTeamKill`) : c’est ce que le HUD compte. Les notifications de placement
suivent les règles configurées pour ce projet : top 25 +60, top 15 +30, top 5 +30,
victoire +60. Un palier exige un nombre initial de participants supérieur à son
rang : une partie à deux ne rapporte pas les paliers top 25/15/5. La progression persistante est
calculée par l’autorité de résultats du VPS; les événements du launcher ne sont
pas des preuves permettant d’attribuer des points classés.

La compilation et les tests locaux ne valident pas une partie jouable à deux
clients, le rendu effectif du HUD ou l’identité de compte d’un contrôleur natif.
Les points d’entrée natifs C++ inconnus peuvent contourner les fonctions
réfléchies bloquées : la purge périodique et le refus de démarrer tant qu’une
IA reste présente ne prouvent pas l’absence de toute IA transitoire entre deux
scans. La connexion des invités avec la readiness native maintenue en attente
demande également un essai réel. Le transport actuel reste un listen server
sur un Mac. La validation de ces
points nécessite deux clients 13.40 et une autorité de résultats indépendante
avant d’ouvrir un classement public.
