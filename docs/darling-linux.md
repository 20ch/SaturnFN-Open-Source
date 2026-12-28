# Essai de Fortnite Mac 13.40 sous Darling

## Corrections expérimentales

La bibliothèque [Compatibility.m](../Tools/Darling/Compatibility.m) fournit les constantes manquantes avec les valeurs vérifiées sur macOS x86-64. Elle charge aussi CoreBluetooth depuis Darling pour résoudre les classes et les constantes que Chromium importait via IOBluetooth. `dyld` passe les erreurs de symboles et arrive à l'initialisation du client. Les constantes ajoutées ne fournissent pas le comportement complet de leurs frameworks. [Source de Darling](https://github.com/darlinghq/darling) · [Dictionnaires de Disk Arbitration](https://developer.apple.com/library/archive/documentation/DriversKernelHardware/Conceptual/DiskArbitrationProgGuide/ArbitrationBasics/ArbitrationBasics.html)

Lors de l'initialisation mémoire, le client plantait en demandant les statistiques `HOST_VM_INFO`. Le correctif borne la requête à la taille du type `vm_statistics_data_t` et délègue la lecture à Darling. Le client passe cette étape avec le correctif. [ABI Mach de HOST_VM_INFO](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/mach/host_info.h)

AppKit tente d'ouvrir une connexion X11 même avec `-nullrhi`. Le test avec Xvfb avance après avoir transmis `DISPLAY` et le chemin Linux de son fichier `XAUTHORITY`. La connexion au serveur X11 utilise le cookie généré par Xvfb. [Backend X11 de Cocotron](https://github.com/darlinghq/darling-cocotron/blob/bbf988f/AppKit/X11.backend/X11Display.m)

Le Vulkan logiciel de Mesa est visible depuis Linux. Le Metal de cette publication requiert en plus `libLLVM-18.so` pour Iridium. Après installation de `libllvm18`, `MTLCreateSystemDefaultDevice` crée un périphérique. La version de Metal livrée omet le sélecteur `name`. [MetalDeviceName.mm](../Tools/Darling/MetalDeviceName.mm) le relie au vrai nom remonté par Indium. Le test témoin dans Darling affiche `llvmpipe (LLVM 20.1.2, 256 bits)`. [Initialisation d'Iridium](https://github.com/darlinghq/indium/blob/8423a7d2f053167030d2bc4a227f96243c740667/src/iridium/dynamic-llvm.cpp)

La VM a accédé au contenu du jeu via un montage QEMU 9p en lecture seule, avec une vue BindFS qui remappe le propriétaire macOS vers l'utilisateur Linux. La lecture de `pakchunk0-MacClient.pak` a été vérifiée depuis cet utilisateur. Avec LLVM 18, la bibliothèque de compatibilité et Xvfb, le client a atteint l'initialisation graphique. Au bout de 130 secondes, Xvfb n'avait toujours aucune fenêtre Fortnite et le journal n'indiquait aucun chargement d'Apollo ou du lobby.

Une sonde indépendante a créé une fenêtre AppKit et obtenu un périphérique Metal logiciel. Elle a également soumis un tampon de commandes vide et attendu sa fin. La demande de statut qui suit déclenche une exception, car `MTLCommandBufferInternal` ne fournit pas le sélecteur `status` dans cette publication. [Metal de la publication testée](https://github.com/darlinghq/darling-metal/tree/ae20248dc144beab899e38752f5a530f28a0ea56)

## Initialisation du lobby

Le délégué AppKit de Fortnite appelait `-[NSProcessInfo disableSuddenTermination]` avant de lancer le thread du jeu. AppKit absorbait l'exception du sélecteur manquant et restait dans sa boucle d'événements. La bibliothèque de compatibilité définit les deux indications de terminaison uniquement si Darling les omet et conserve la terminaison normale par défaut. L'instrumentation confirme ensuite l'entrée du thread Unreal dans `runGameThread:`. [Documentation de NSProcessInfo](https://developer.apple.com/documentation/foundation/processinfo/disablesuddentermination)

Le journal `private/var/log/dserver.log` du préfixe Darling enregistre ensuite `stub (unsafe): _mach_make_memory_entry` pour ce thread. Le serveur Darling s'arrête et le client perd sa connexion à celui-ci. Le service de lobby local répond à `GET /health`, puis son journal ne reçoit aucune requête de Fortnite.

L'essai suivant utilise le serveur de la publication, `89751e6`, avec l'implémentation amont de `mach_make_memory_entry`, le mappage des entrées mémoire et le correctif de comparaison des régions voisines. Le binaire est remplacé uniquement dans l'espace de noms de montage de l'essai. La sonde [mach-memory-entry-check.c](../Tools/Darling/mach-memory-entry-check.c) vérifie qu'un deuxième mappage lit la valeur initiale et qu'une écriture dans celui-ci modifie aussi le premier. Avec ce serveur, Fortnite passe l'appel Mach et commence à monter les archives du jeu. [Entrées mémoire](https://github.com/darlinghq/darlingserver/commit/915084a41ab744a348b022a26106326970aede68) · [Mappage mémoire](https://github.com/darlinghq/darlingserver/commit/eca3e29020c42180be2dfc53720d6947905bf82b) · [Régions voisines](https://github.com/darlinghq/darlingserver/commit/3d5b08c600df)

```bash
clang -arch x86_64 -mmacosx-version-min=10.15 -Wall -Wextra -Werror \
    Tools/Darling/mach-memory-entry-check.c -o mach-memory-entry-check
```

Copier la sonde dans la VM et lancer `darling shell ./mach-memory-entry-check` depuis le dossier où elle se trouve.

Le montage 9p du disque macOS exposait 44 archives de jeu et 44 fichiers AppleDouble `._*`. Fortnite traitait aussi ces fichiers de métadonnées comme des archives. Une vue en lecture seule a masqué les fichiers AppleDouble et a permis de suivre les 44 archives du jeu.

Après l'ouverture des archives, le client plantait dans `CFArrayGetValueAtIndex` pendant l'initialisation de la localisation. Il lisait le premier résultat de `CFLocaleCopyPreferredLanguages` dans un préfixe où la liste est vide. Le script de diagnostic initialise `AppleLanguages` à `en-US` dans le préfixe de test si aucune langue n'est déjà définie. Une sonde CoreFoundation y confirme une liste contenant `en-US`. [Code de CoreFoundation dans la version testée](https://github.com/darlinghq/darling-corefoundation/blob/a3640a77410cf1825f7855172b1551ae7917c461/CFLocale.c#L739)

Le client atteint ensuite le chargement asynchrone après l'ajout de `-[NSScreen backingScaleFactor]` à 1× pour Xvfb lorsque le sélecteur est absent. Le test suivant reproduit avec une sonde AppKit autonome une erreur de fenêtre sur un second thread. Darling renvoie un échec à `-[NSBundle load]` pour le module X11 déjà chargé. La bibliothèque rétablit le retour documenté pour ce module. La sonde obtient ensuite un `X11Display` sur les deux threads. [Documentation de NSBundle](https://developer.apple.com/documentation/foundation/bundle/load%28%29?language=objc) · [Chargement du module dans AppKit](https://github.com/darlinghq/darling-cocotron/blob/c8d38d16a9f613d300157bebbab2b9501bc0c274/AppKit/NSDisplay.m#L56)

Darling omet également les méthodes de déclaration d'activité de `NSProcessInfo`. Le correctif fournit un jeton pour la paire `beginActivityWithOptions:reason:` et `endActivity:` dans ce runtime. L'essai atteint ensuite les journaux d'initialisation de Fortnite et Xvfb voit une fenêtre du client. Ces indications d'activité n'agissent pas sur la gestion d'énergie de Linux. [Activités de NSProcessInfo](https://developer.apple.com/documentation/foundation/processinfo/beginactivity%28options%3Areason%3A%29)

L'ouverture de la fenêtre atteint enfin une demande de surveillance des événements destinés aux autres applications. Le sélecteur manque dans cette publication. Le repli renvoie une absence de moniteur global dans la session isolée et le client continue au-delà de cet appel. [Moniteurs d'événements AppKit](https://developer.apple.com/documentation/appkit/nsevent/addglobalmonitorforevents%28matching%3Ahandler%3A%29)

L'autre sélecteur absent à cette étape est `-[NSWorkspace isVoiceOverEnabled]`. Le repli indique que VoiceOver est désactivé dans la session expérimentale. Le client ouvre sa fenêtre et reste en attente après des erreurs X11. Au bout de 145 secondes, le seul trafic reçu par le lobby est celui des sondes de santé. Les piles montrent les threads principal et Unreal en attente sur des verrous dans des appels CoreFoundation à la boucle d'événements. [Statut VoiceOver dans NSWorkspace](https://developer.apple.com/documentation/appkit/nsworkspace/isvoiceoverenabled)

Les essais avec le rendu activé, une connexion X11 partagée et le report du correctif amont de réveil des threads sont aussi restés avant la première requête du jeu. Les variantes ont été testées dans la VM isolée. L'origine exacte de l'attente, après l'initialisation AppKit, reste ouverte. [Correction amont des réveils de threads](https://github.com/darlinghq/darlingserver/commit/7df0da2fb1e44ffe693d1ba9d9faa868a9fe401d)

La bibliothèque Mac complète de redirection dépend de GameController, absent du runtime testé. Pour l'essai local, compiler son fichier de redirection seul. Le correctif initialise le port 3551 au chargement et préserve le chemin, la requête et le fragment de l'URL lorsque Foundation ne fournit pas la fabrique `NSURLComponents`. Sur macOS, les tests passent avec l'URL locale par défaut, un serveur HTTPS configuré et une URL HTTP externe refusée. Dans Darling, une sonde construite avec Foundation confirme la destination locale, la conservation des caractères encodés et la conversion de WSS vers WS en local. Elle ouvre ensuite une connexion et lit une réponse HTTP 200 avec `ready: true`.

```bash
clang++ -std=c++17 -arch x86_64 -mmacosx-version-min=10.15 -O2 \
    -dynamiclib -fobjc-arc -framework Foundation Tools/Lobby/LocalServiceRedirect.mm \
    -o DarlingLobbyRedirect.dylib
```

## Client sans affichage jusqu'au menu (19 novembre 2026)

L'attente « dans la boucle d'événements » était une alerte modale. Une bibliothèque qui journalise `-[NSAlert runModal]` a affiché « Metal Not Supported » suivi de `RequestExit(1)`. Le test vient de `PlatformCreateDynamicRHI` (RVA `0x52b21e0`), qui croise les GPU d'IOKit et les périphériques Metal. Darling n'expose aucun GPU dans IOKit. `-nullrhi` aurait dû éviter cet appel. Sous Darling, la statique `bHasNullRHIOnCommandline` de `FApp::CanEverRender()` (RVA `0xbf22080`, garde `0xbf5d130`) reste fausse. La statique `nosound && !enablesound` (RVA `0xbf63c10`, garde `0xbf5cb80`) a le même défaut. Le client charge alors CoreAudio, dont l'AudioToolbox de Darling ne fournit pas `NewAUGraph`.

[HeadlessHost.c](../Tools/Darling/HeadlessHost.c) marque ces deux statiques comme initialisées et vraies au chargement, si leurs octets valent encore 0. Le moteur prend alors le RHI nul (« Dummy Dynamic RHI detected ») et n'ouvre aucun périphérique audio. [Compatibility.m](../Tools/Darling/Compatibility.m) répond désormais à toute alerte par le bouton par défaut et écrit son texte sur la sortie d'erreur.

Darling perd aussi des réveils Mach du thread principal. Le thread du jeu reste alors dans `dispatch_semaphore_wait` (`MainThreadCall`), pendant que le thread principal dort dans `__CFRunLoopServiceMachPort`. La boucle peut aussi rester endormie au-delà de son délai, car le minuteur de CoreFoundation passe lui aussi par un message Mach. La bibliothèque remplace `CFRunLoopRunInMode` sur le thread principal par un passage sans attente, suivi d'une pause d'au plus 5 ms. Cette interception exige `DYLD_FORCE_FLAT_NAMESPACE=1`.

Avec ces trois bibliothèques et la bibliothèque native du mode match, le client 13.40 atteint le menu sous Linux (Xvfb, `darlingserver` corrigé pour `thread_info`) :

| Étape | Mesure dans la VM émulée (QEMU TCG, 4 vCPU, 4 Gio) |
| --- | --- |
| Tâches de démarrage de Fortnite | 264 à 920 s |
| `LoadMap(/Game/Maps/Frontend)` | 143 à 190 s |
| Lobby local | OAuth, versioncheck, cloudstorage, QueryProfile, keychain |
| Bibliothèque native (`LocalServiceRedirect.dylib`) | Remplacement de `Listen`, garde de connexion et paks optionnels installés |

L'hôte vérifie que le saut de `Listen` vise un module nommé `LocalServiceRedirect.dylib`. La bibliothèque native compilée sans `MacGameControllers.mm` (GameController est absent de Darling) doit garder ce nom.

```bash
clang -arch x86_64 -mmacosx-version-min=10.15 -Wall -Wextra -Werror -dynamiclib \
    Tools/Darling/HeadlessHost.c -o SaturnHeadlessHost.dylib
clang++ -std=c++17 -arch x86_64 -mmacosx-version-min=10.15 -O2 -dynamiclib -fobjc-arc \
    -framework Foundation -framework AppKit -framework IOKit \
    Tools/Lobby/LocalServiceRedirect.mm Tools/Lobby/MacQuitGuard.mm \
    Tools/Match/NativeMacMatch.cpp Tools/Match/MacSaturnBanners.cpp Tools/Darling/PreparedArena.cpp \
    -o darling-native/LocalServiceRedirect.dylib
```

Le client est lancé avec `FORT_MAC_MATCH_EXPERIMENTAL=1`, `DYLD_FORCE_FLAT_NAMESPACE=1` et `DYLD_INSERT_LIBRARIES` contenant, dans cet ordre, `SaturnHeadlessHost.dylib`, `SaturnDarlingCompatibility.dylib` et `LocalServiceRedirect.dylib`. Ses arguments restent ceux de `probe.sh` (`-nullrhi -nosound -unattended`, connexion au lobby local).

Sur une cible simple, une sonde vérifie sous Darling les opérations Mach de l'hôte : `mach_vm_region`, `mach_vm_allocate` à une adresse fixe, `mach_vm_protect` RWX, `mach_vm_write`, `task_threads`, `thread_suspend`, `thread_get_state` et `thread_resume`. Contre Fortnite, l'hôte s'attache et lit l'image. Il bloque ensuite pendant la réservation de sa zone de code, avant le message « Reserved remote code arena ». Pour une autre tâche, `darlingserver` exécute `mmap` dans un thread de la cible en lui envoyant le signal `SIGRTMIN+1` (`Process::_pickS2CThread`).

## Partie hébergée sur un VPS Linux (20 novembre 2026)

Sur un VPS hosting provider (6 vCPU AMD EPYC partagés, 12 Gio, Ubuntu 24.04, noyau 6.8, KVM), le client atteint le menu en environ 60 s. L'hôte s'attache ensuite, charge `Apollo_Terrain` en 3,5 s et ouvre l'écoute UDP 7777. La partie passe en `InProgress`, puis en phase d'échauffement, avec le message « Server is running ». Le processus du jeu utilise environ 3,2 Gio de mémoire résidente.

Chaque blocage ci-dessous a été observé sur ce VPS, puis corrigé :

| Symptôme | Cause | Correctif |
| --- | --- | --- |
| L'hôte bloque avant « Reserved remote code arena » | `mach_vm_allocate` et `mach_vm_protect` vers Fortnite ne reviennent pas (appel S2C de `darlingserver`) | [PreparedArena.cpp](../Tools/Darling/PreparedArena.cpp) réserve depuis le jeu une zone RWX annoncée par un en-tête, que l'hôte adopte (`FRemoteAllocation::Reserve`). Le code du jeu y est rendu inscriptible. |
| L'hôte bloque dans `SuspendOtherThreads` | `thread_suspend` vers une autre tâche ne revient pas | Avec `SATURN_NO_REMOTE_THREAD_SUSPEND=1`, l'hôte ne suspend plus les threads. Il pose les sauts derrière une boucle `EB FE` de 2 octets, puis publie les 2 premiers octets en dernier (`FRemoteDetour::Activate`). |
| Le chargement asynchrone tourne en boucle, le jeu ne fait plus d'images | « psync_cvwait; invalid sequence numbers » : réveils perdus des variables de condition | [FutexCondition.c](../Tools/Darling/FutexCondition.c) remplace `pthread_cond_*` par un compteur et l'appel système `futex` Linux |
| Démarrage figé dans `MainThreadCall` (`dispatch_semaphore_wait`) | `semaphore_signal` Mach perdu | [FutexSemaphore.c](../Tools/Darling/FutexSemaphore.c) gère par `futex` les sémaphores créés après son chargement |
| Thread du jeu bloqué dans Vivox, puis plantage d'un thread Vivox | Vivox démarre mal sous Darling (`vxa_initialize`, PowerManager) | `vx_initialize3` renvoie une erreur ([HeadlessHost.c](../Tools/Darling/HeadlessHost.c)). Le jeu considère alors le chat vocal indisponible. |
| Jeu figé dans le gestionnaire de PLCrashReporter | Le détecteur d'à-coups capture la pile par un signal, et ce code appelle `thread_suspend` | [CrashTrap.c](../Tools/Darling/CrashTrap.c) fait échouer `thread_suspend` dans le jeu. Il garde aussi ses propres gestionnaires de signaux fatals, qui écrivent `[Saturn crash]` et une pile, puis quittent. |
| Hôte lent (105 à 145 ms par image), `darlingserver` à 90 % d'un cœur | Chaque accès mémoire de l'hôte passait par `darlingserver`. L'accès direct ne servait jamais : l'hôte tourne dans l'espace de PID du conteneur, où le PID Linux du jeu n'existe pas. | L'hôte utilise `process_vm_readv` et `process_vm_writev` Linux. `SATURN_LINUX_TARGET_PID` reçoit le PID Darwin du jeu (son PID dans le conteneur). Le jeu autorise cet accès (`PR_SET_PTRACER`). |
| Hôte figé dans `mach_vm_protect` en posant un crochet, partie gelée 180 s | Une écriture directe ratée retombait sur le chemin Mach, qui changeait la protection de la page | Sous Darling (`SATURN_LINUX_TARGET_PID`), l'hôte refuse tout changement de protection et l'écrit dans son journal. Les premiers échecs d'accès direct sont aussi journalisés. |
| Durées négatives dans « Tick held the game thread », attentes chronométrées trop longues | `CLOCK_MONOTONIC` de Darling recule de 999 ms à chaque changement de seconde (65 fois sur 20 millions de lectures) | L'hôte lit `CLOCK_MONOTONIC_RAW`, et [FutexSemaphore.c](../Tools/Darling/FutexSemaphore.c) lit l'horloge monotone Linux directement. `CLOCK_REALTIME` et `mach_absolute_time` restent fiables. |

Avec ces correctifs, l'hôte arrive en échauffement environ 100 s après le lancement. L'arrivée du joueur de l'hôte bloque le jeu 0,4 s, contre 19,7 s auparavant. Le travail de l'hôte prend en moyenne 11 à 19 ms par image (p95 de 14 à 29 ms). Une partie de 6 h a tenu sans plantage avant ces correctifs.

Le serveur ne fait qu'environ 9 images par seconde : c'est le thread principal du jeu qui est saturé (90 % d'un cœur), pas l'hôte. D'après un profil `perf` de 15 s, environ 28 % de ce temps attend l'hôte dans la pompe du pont, 46 % est passé dans le code de Fortnite, réparti sans point chaud, et 11 % dans le noyau. Le processeur du VPS est aussi rapide que celui d'un Mac M1 sur une boucle Python. Il faut un mode dédié, sans joueur local, sans interface et sans animations d'affichage, pour gagner davantage.

[setup-linux-host.sh](../Tools/Darling/setup-linux-host.sh) prépare une machine Ubuntu 24.04 x86-64 (en root) : il installe Darling et le `darlingserver` corrigé après vérification de son empreinte, Xvfb et les pilotes Mesa, puis crée l'utilisateur `saturn` avec `~/fortnite`, `~/host` et `~/logs`. [run-headless-client.sh](../Tools/Darling/run-headless-client.sh) lance le client et, avec `SATURN_HOST_ARGS`, l'hôte. Il écrit aussi la configuration utilisateur du client (`Engine.ini`) et arrête un conteneur Darling resté actif sur le même préfixe. [harden-linux-host.sh](../Tools/Darling/harden-linux-host.sh) configure SSH par clé uniquement, `ufw` (SSH seulement), fail2ban, les mises à jour sans redémarrage et 8 Gio de swap.

```bash
SATURN_HOST_ARGS="--attach --playlist solo --bots 0" ~/host/run-headless-client.sh
```

Pour l'essai avec un invité, en remplaçant `<compte-hôte>` et `<compte-invité>` par les identifiants de 32 caractères hexadécimaux :

```bash
SATURN_HOST_ARGS="--attach --playlist solo --bots 0 --expect-humans 2 --reserved-player <compte-hôte> --reserved-player <compte-invité>" ~/host/run-headless-client.sh
```

La bibliothèque de compatibilité regroupe désormais plusieurs fichiers :

```bash
for f in FutexCondition FutexSemaphore CrashTrap DirectCalls; do
    clang -arch x86_64 -mmacosx-version-min=10.15 -Wall -Wextra -Werror -O2 -c Tools/Darling/$f.c -o $f.o
done
clang -arch x86_64 -mmacosx-version-min=10.15 -Wall -Wextra -Werror -dynamiclib \
    -framework Foundation -framework DiskArbitration -Wl,-needed_framework,CoreBluetooth \
    Tools/Darling/Compatibility.m FutexCondition.o FutexSemaphore.o CrashTrap.o DirectCalls.o \
    -o SaturnDarlingCompatibility.dylib
```

## Un Mac rejoint la partie Linux (20 novembre 2026)

Un Mac invité a rejoint une partie Solo hébergée sur le VPS, puis a suivi l'échauffement, le bus, le saut, le planeur et l'atterrissage, sans perte de connexion. Le jeu de l'invité tournait à 120 FPS. L'hôte rapporte « joined from another Mac, team 4, 2 connected », et la position de l'invité côté serveur suit celle qu'il simule.

Conditions de cet essai :

- L'hôte reçoit `--expect-humans 2` et un `--reserved-player` par compte : le sien et celui de l'invité. Sans réservation, Fortnite expulse l'arrivant (« No reservation in game »).
- Les deux comptes doivent être différents. Avec le même identifiant, l'expulsion du doublon a aussi renvoyé le joueur de l'hôte au menu, et la partie s'est terminée. Le lobby de test du VPS a son propre compte (`Saved/Lobby/account.json`).
- L'invité est entré par la console avec `open 192.0.2.72:7777`, en mode direct (`SATURNFN_DIRECT_JOIN=1`). Le port UDP 7777 n'était ouvert que pour son adresse, puis la règle a été retirée.

Ce qui manque avant de vrais joueurs :

1. **Chiffrement de session.** Par le matchmaking, l'invité ajoute `?EncryptionToken=` à sa connexion. L'hôte Linux, entré dans la partie sans passer par le lobby, n'a ni compte ni session en ligne. Il refuse donc l'invité : « ReceivedNetworkEncryptionToken: Unable to get user or session ». Sur Mac, l'hôte obtient cette session en lançant lui-même la partie depuis le lobby (`--lobby-managed`). Le client Linux doit faire de même, avec un compte serveur.
2. **Relais du VPS.** Les vrais joueurs passent par le relais WebSocket (`Server/Multiplayer/relay.js`) et ne voient jamais l'adresse de l'hôte. Il faut un agent Linux qui ouvre ce relais comme hôte, comme `Launcher/src/main/match-relay.ts`.
3. **Matchmaking.** Le VPS doit désigner ce serveur comme hôte des parties LateGame Arena seulement, une à la fois, sans en faire un joueur.
4. **Mode dédié.** Le joueur de l'hôte occupe encore une place et coûte des images.
5. **Première image de la partie.** Juste après l'échauffement, une image de l'hôte peut bloquer le jeu plusieurs secondes : 62 s avant les correctifs, dont 46 s dans `LootHooks`. Un invité qui arrive à ce moment dépasse son délai de 20 s. L'hôte ne devrait annoncer la partie qu'après cette image.

## Serveur de parties LateGame Arena (21 novembre 2026)

Le serveur Linux héberge seul toutes les parties LateGame Arena. Les autres modes restent hébergés par le Mac d'un joueur.

**Côté VPS** ([matchmaking.js](../Server/Multiplayer/matchmaking.js)). `SATURNFN_DEDICATED_HOSTS` liste les comptes des serveurs de parties, un compte par emplacement. Dès qu'un compte y figure :

- Le jeu d'un serveur lance une recherche, et le VPS la met en attente (`role=server event=parked`). Le mode qu'il a choisi n'a pas d'importance.
- Une partie LateGame se forme quand il y a au moins 2 joueurs, en plus du serveur. Le minimum monte avec le nombre de connectés : 20 connectés donnent au moins 5 joueurs. Personne n'attend plus de 90 s après le premier arrivé (`lategame-settings.json`, bloc `queue`).
- Une partie occupe un emplacement. Quand tous les emplacements sont pris, les joueurs attendent. L'estimation affichée part de la durée réelle des dernières parties, plus le redémarrage du serveur et le voyage vers la carte. Une recherche peut attendre jusqu'à 30 min.
- Sans serveur connecté, LateGame refuse la recherche : « Le serveur LateGame Arena est hors ligne ».
- Le plan, les casiers et les résultats ne comptent que les joueurs. Le serveur est réservé pour regarder. Il n'est jamais sanctionné, et son tableau final fait foi comme celui d'un hôte.
- La limite est de 100 joueurs par partie, 99 tant qu'un des joueurs a un launcher plus ancien (en-tête `X-SaturnFN-Relay-Peers`). Le relais accepte 101 participants, et ses plafonds de débit côté hôte grandissent par tranche de 16 invités.

**Côté hôte** (`FortExternalServer --dedicated --lobby-managed --listen-port N`) :

- Le joueur du serveur se connecte avec `SpectatorOnly=1`, ce qui donne le contrôleur `BP_ReplayPC_Athena`. Son ticket de spectateur est accepté pour les comptes réservés. Son éventuel pion ne peut pas prendre de dégâts.
- Le code de partie ne traite jamais ce contrôleur comme un participant (`HostController()`). Ce qui ne sert qu'à un joueur local (HUD, rendu de la carte, minimap, diagnostics) ne tourne pas.
- La tâche d'entretien d'une seconde est répartie sur quatre images, à 250 ms d'écart.
- Le serveur dédié accepte la position d'un joueur dans la marge de correction d'Unreal (`ClientAuthorativePosition`). Il conserve ses contrôles de vol, de vitesse et de téléportation.
- Après la fin de la partie, l'hôte s'arrête dès que tous les joueurs sont partis, ou au bout de 60 s au plus tard.

**Agent** ([match-server.js](../Tools/Darling/match-server.js), un service [saturn-match-server@N](../Tools/Darling/saturn-match-server@.service) par emplacement) :

- Il se connecte avec le compte du serveur, puis lance Fortnite sans affichage avec un code d'échange. Il répond « non » à « Find Best Settings? », choisit Battle Royale, puis Jouer.
- Il ouvre le relais en hôte et lance l'hôte. Après chaque partie, il redémarre Fortnite.
- Le Secure Transport de Darling ne sait pas ouvrir de TLS vers le VPS (`SSL error -9836`, puis la connexion reste bloquée sur l'écran de connexion). L'agent sert donc au jeu un relais local en clair sur `127.0.0.1:3570+N` (`startServiceProxy`) et le transmet au VPS en HTTPS, WebSockets compris. Le XMPP du jeu passe par sa propre pile TLS et va directement au VPS.
- Le port de partie est 7776+N. Darling ne fait pas tourner le jeu avec `-MULTIHOME`, donc le pare-feu doit garder ces ports fermés.
- Réglages appliqués au démarrage du jeu (`SATURN_PERFORMANCE_CVARS`) : 30 images par seconde, pas d'enregistrement de replay, pas d'herbe, et un ramasse-miettes toutes les 10 min.
- Installation : `sudo SLOTS=1 NODE=/home/saturn/node-v24.22.3-linux-x64 bash Tools/Darling/install-match-server.sh`, lancé depuis une copie de `Tools/Darling`, `Tools/Match` et `Tools/Lobby`. Le compte de production est `ExampleHost1`, sur le serveur hosting provider, avec `/etc/saturnfn/match-server-<N>.env` (`SATURN_SERVER_URL`, `SATURN_SERVER_USERNAME`, `SATURN_SERVER_PASSWORD`).

Corrections Darling trouvées en route :

| Symptôme | Cause | Correctif |
| --- | --- | --- |
| `Failed to create socket` au démarrage | Node remonte la limite souple de fichiers ouverts, et `mldr` ne crée plus sa socket vers `darlingserver` | `ulimit -Sn 1024` pour chaque processus Darling |
| Le jeu s'arrête avec `-MULTIHOME` | Même message, au montage des paks | Un port par emplacement (`--listen-port`) au lieu d'une adresse |
| Plantage en entrant en partie | `+[NSEvent setMouseCoalescingEnabled:]` absent de Darling | Méthode ajoutée dans la bibliothèque de compatibilité. Les exceptions Objective-C y sont aussi journalisées (`[Saturn exception]`). |
| La sonde ne s'attache pas | La recherche du processus par nom n'existe pas sous Darling | `AttachToRunning` avec le PID |
| L'hôte attend 1 ms par crochet bloquant | Il ne consulte les canaux que toutes les millisecondes, et `thread_switch` est un appel Mach | Sous Darling, consultation toutes les 100 µs et `sched_yield` Linux |
| Appels vers le thread principal lents | Le thread principal dormait jusqu'à 5 ms entre deux passages | Attente sur un futex réveillé par `CFRunLoopWakeUp` |

Mesures : avec 2 joueurs, le serveur fait environ 14 images par seconde en LateGame. Ce coût vient surtout de Darling (AppKit, X11 et appels Mach à chaque image), pas de l'hôte, qui travaille 12 à 18 ms par passage. Les 33,3 ms par image restent l'objectif, et c'est la prochaine piste de performance.

### Rollbacks et retards en partie (22 novembre 2026)

Partie à 2 joueurs du 21 novembre : le serveur tournait à 8 à 12 images par seconde (rapport `[MacMatch][Perf] Native network`, 120 à 190 images par 15 s). Côté joueur, le jeu bloquait ses mouvements trois fois pendant 2 à 4 s (« Client timing out (no movement ack) », 96 mouvements en attente), et le serveur refusait des sauts et des tirs (`ClientActivateAbilityFailed`). Le détecteur d'à-coups du serveur montrait des images de 0,5 à 1,7 s, souvent dans `STAT_IpNetDriver_RecvFromSocket`.

Le thread de jeu n'était sur le processeur que 32 % du temps (`perf`, `/proc/<tid>/schedstat`). Le reste, il attendait `darlingserver`, qui répond seul à tous les appels Mach du conteneur : environ 1 500 par seconde, dont 1 300 pour les attentes des threads au repos. Un appel du thread de jeu attendait 1 à 99 ms dans cette file.

| Source | Appels `darlingserver` | Correctif |
| --- | --- | --- |
| `usleep`, `nanosleep` (threads au repos, toutes les 10 ms) | 2 par attente : `pthread_canceled` puis `semaphore_timedwait` | [DirectCalls.c](../Tools/Darling/DirectCalls.c) : `nanosleep` Linux. Aussi `sched_yield` et `mach_wait_until`. |
| `read`, `write`, `recv`, `recvfrom`, `send`, `sendto`, `select`, `poll`, `close` | 1 contrôle d'annulation par appel, lectures de paquets du jeu comprises | Les variantes `$NOCANCEL` de libSystem. Unreal n'annule jamais un thread. |
| Statistiques mémoire du jeu (`mach_host_self`, `host_statistics`, `task_info`), environ 70 fois par seconde | 3 par lecture | Lues au plus toutes les 500 ms, seulement pour les appels du jeu |
| Boucle du thread principal, un passage toutes les 5 ms | 3 par passage | Réveil aussi par la file principale de `libdispatch` ([Compatibility.m](../Tools/Darling/Compatibility.m)). La pause reste à 5 ms : à 20 ms, les appels au thread principal du démarrage bloquaient l'image 0 pendant 19 s et la connexion expirait. |
| `localtime_r` sans `TZ` (environ 20 fois par seconde) | Relecture de `/etc/localtime`, 40 `lstat` | `TZ=UTC0` ([run-headless-client.sh](../Tools/Darling/run-headless-client.sh)) |
| `-FORCELOGFLUSH` | Chaque ligne de journal attend le thread d'écriture, qui se réveille toutes les 10 ms | Option retirée |

Lors d'un essai avec les appels directs actifs dès le démarrage, le jeu est passé d'environ 1 500 à 310 appels par seconde au menu, et `darlingserver` de 48–65 % à 34 % d'un cœur. Le thread de jeu est passé de 268 à 59 appels par seconde. Douze requêtes HTTP ont pris 1,54 s au lieu de 2,19 s.

Le relais HTTP local garde ses connexions ouvertes (`keepAliveTimeout = 0`), parce que la pile HTTP de Darling ne voit pas qu'une connexion a été fermée. Des requêtes échouent encore parfois avec `POSIX error 60`, avant et après ce changement, puis passent à la reprise.

Ces remplacements ne valent que pour les appels du code de Fortnite (adresse de retour dans son `__TEXT`). Les bibliothèques de Darling (CoreFoundation, Foundation, sa pile HTTP) gardent les vraies fonctions.

**Connexion au démarrage.** Le jeu bloque son image 0 environ 8 s au démarrage avec les deux bibliothèques. Ses premières requêtes (`datarouter`, `oauth/token`) peuvent expirer (`POSIX error 60`). Si le jeu affiche « Could not auto-login », l'agent relance Fortnite avec un nouveau code. La connexion a échoué lors de 4 démarrages sur 8 avec les appels directs actifs dès le lancement, contre 0 sur 2 avec l'ancienne bibliothèque (sauvegardée dans `~saturn/host-backup-20261121`).

L'agent efface désormais `~/slot<N>/direct-calls` avant chaque lancement et le crée après avoir déclenché la recherche de partie. Le lanceur transmet le chemin vu dans Darling via `SATURN_DIRECT_CALLS_FLAG`. La bibliothèque vérifie le fichier une fois par seconde sur un thread détaché, puis active les appels directs jusqu'à la fin du processus et écrit `[Saturn Darling] Direct calls enabled.` dans `client.log`. Pendant la connexion, les appels gardent leur comportement d'origine, y compris le correctif de taille de tampon de `host_statistics`. Les lancements sans cette variable gardent les appels d'origine.

Deux requêtes de l'agent vers le VPS ont aussi expiré avant le lancement de Fortnite, l'authentification du compte serveur et la demande de code d'échange. L'agent les retente jusqu'à trois fois en cas d'échec de transport, à une seconde d'intervalle, et journalise le code d'erreur réseau. Une demande de code a notamment réussi à la reprise après `UND_ERR_CONNECT_TIMEOUT`.

Un démarrage a refusé la connexion automatique alors que le drapeau était encore absent. Sur un autre lancement, tracé avec la bibliothèque de sauvegarde, le corps de la première requête OAuth est arrivé au relais local en 5 ms. La connexion TCP vers le VPS a pris 6,26 s, et le relais a fini de renvoyer la réponse HTTP 200 au bout de 6,33 s. Une connexion de télémétrie ouverte en parallèle a pris 15,42 s. Sur la connexion TLS réutilisée, la demande OAuth suivante a pris 27 ms. Le relais réserve désormais une connexion HTTPS à OAuth et au contrôle de version. Il obtient une réponse de `/v1/health` sur cette connexion avant de lancer Fortnite et la maintient ouverte avec une requête de santé toutes les 10 s pendant le chargement.

**Validation sur hosting provider.** Les six redémarrages consécutifs du slot 1 avec la connexion HTTPS préparée ont atteint « Recherche lancée » puis confirmé l'activation dans `client.log`. Les délais entre la demande de redémarrage et la confirmation ont été de 253, 231, 206, 198, 198 et 206 s. Le premier démarrage a récupéré un délai réseau sur la demande de code et un autre sur la préparation de la connexion OAuth avant de lancer Fortnite.

Avec `perf record -e syscalls:sys_enter_sendmsg -p <pid> -- sleep 5`, la bibliothèque de sauvegarde donnait 1 452 appels/s au menu. Sur le processus du sixième démarrage, la mesure avant le drapeau était de 1 498 appels/s. Après le drapeau, les huit fenêtres de 5 s au menu ont donné 307 à 601 appels/s. Une capture de 30 s a donné 513 appels/s (15 401 appels, soit une baisse de 66 % par rapport à la mesure avant le drapeau). Le repère de 310 appels/s correspond à une fenêtre courte. Aucune partie avec des joueurs n'a démarré pendant cette validation. Les images par seconde en combat restent à mesurer.

**Plusieurs cœurs.** En combat, le thread de jeu est à 100 % d'un cœur, et les 5 autres attendent. Le serveur reçoit donc ses paquets sur leur propre thread (`net.IpNetDriverUseReceiveThread 1`). Animations et effets passent sur les 12 threads de travail du graphe de tâches (`a.ParallelAnim*`, `a.ForceParallelAnimUpdate`, `fx.Parallel*`, `FX.AllowAsyncTick`). Les particules sont coupées (`r.EmitterSpawnRateScale 0`, `fx.SuppressNiagaraSystems 1`). Les animations restent : la détection des tirs et les fins de rechargement en dépendent. Ces réglages sont dans `SERVER_CVARS` ([match-server.js](../Tools/Darling/match-server.js)).

**Mesure par partie.** L'hôte dédié lance le profileur CSV d'Unreal une fois la carte chargée (`CsvProfile Start`) et l'arrête à la fin de la partie. Le fichier est dans `Users/saturn/Library/Application Support/Epic/FortniteGame/Saved/Profiling/CSV` du préfixe Darling.

**Mouvements et éditions.** La dernière partie à deux joueurs a précédé le déploiement des appels directs différés. Ses fenêtres réseau sont descendues à 117 images en 15 s. Le host a bloqué le thread de jeu jusqu'à 1 927 ms pendant cette partie. Parmi ses sections les plus coûteuses, le contrôle de mouvement a atteint 977 ms, la recherche des acteurs IA 471 ms, les apparitions de butin au sol 313 ms et le traitement des objets ramassables 293 ms. Les lignes « Host ticks » comptent les passages du host, dont la cadence est limitée à 10/s. Les lignes « Native network » comptent les images réseau.

Le host dédié réutilise désormais la liste des joueurs déjà suivis pour les objets au sol et partage les lectures de position et de santé entre les contrôles de mouvement et de visée. Il reprend le traitement des objets ramassables au lot suivant après un budget de 5 ms, entre deux objets. Les objets créés par le host restent suivis dès leur apparition. Le scan de secours des IA en LateGame passe à cinq secondes en cours de partie et est relancé après le chargement d'un niveau.

Les journaux montraient également des demandes d'édition sur des pièces déjà détruites, dont une 30 ms après une édition de la même pièce. Le host rejette ces demandes avant l'appel de remplacement et réserve le suivi de la cible d'édition locale à son propre joueur. Pour réduire les petites corrections de mouvement, le seuil du serveur dédié passe de 3 à 400 cm², soit de 1,7 à 20 cm de distance. Les contrôles de déplacement et les corrections au-delà de la marge restent actifs. [Documentation Unreal Engine 4.27](https://dev.epicgames.com/documentation/it-it/unreal-engine/character-movement-component?application_version=4.27)

Le nouveau binaire a été installé sur hosting provider pendant que le slot attendait une partie. Le test de chargement sous Darling et les suites de tests locales ont réussi. La cadence et le délai d'édition restent à mesurer lors d'une partie avec des joueurs.

**Éditions (22 novembre 2026).** Dans la partie de 11 h 22 (25 à 36 images par seconde), le joueur a reçu « Server rejected edit request » 180 ms après que le serveur avait édité la même pièce : sa nouvelle édition visait encore l'ancienne pièce, pas encore remplacée chez lui. Le host n'accélérait aucun envoi pendant une édition : l'outil d'édition, le pion et la nouvelle pièce partaient à leur propre cadence de réplication. Ils sont désormais envoyés à la prochaine mise à jour réseau (`ForceNetUpdate`, [FortServerGameplay.cpp](../Source/FortniteGame/Private/Gameplay/FortServerGameplay.cpp)).

**Latence du serveur Linux.** Depuis le VPS, les routeurs du trajet répondent en 6 ms. La machine hosting provider elle-même répond entre 6 et 420 ms, même sans partie. Sa carte réseau envoyait ses interruptions au CPU de `darlingserver`. [pin-network-irqs.sh](../Tools/Darling/pin-network-irqs.sh) les met sur le CPU 0 à chaque démarrage (`saturn-pin-network-irqs.service`, installé par install-match-server.sh). Les pics restent : la machine virtuelle s'arrête parfois elle-même, jusqu'à 211 ms vu depuis un seul CPU. Seul un serveur à cœurs dédiés les supprimerait. Limiter le serveur de parties à 5 cœurs a fait perdre environ un tiers des images en combat : il garde les 6.

**Profil des combats (22 novembre 2026).** Sur 2 081 et 2 967 images de combat, l'image médiane du serveur dure 19 à 24 ms, mais 5 % dépassent 100 à 150 ms. Temps exclusifs moyens du thread de jeu : host et ses crochets 10 à 23 ms (hors catégories Unreal), RPC traités par le host 4,2 ms (pointes à 555 ms), interface 2,3 à 2,7 ms, physique 1,4 à 2,4 ms plus 1,3 à 2,4 ms d'attente, réseau environ 1,6 ms, profileur CSV 0,5 à 1 ms (pointes à 210 ms). Le serveur dédié retire donc l'interface de son spectateur toutes les 10 s (`RemoveAllWidgets`), et le profileur ne tourne plus que sur demande (`SATURN_CSV_PROFILE=1` pour l'agent, `--csv-profile` pour l'hôte).

**Pauses de la machine hosting provider.** Deux sondes temps réel (`chrt -f 50`), sur les CPU 0 et 5, se réveillent toutes les millisecondes. En 45 s, chacune voit environ 135 réveils en retard de plus de 15 ms, jusqu'à 197 ms, souvent au même instant sur les deux CPU. Serveur de parties arrêté, elles en voient encore 38 à 77 en 40 s, jusqu'à 408 ms. L'hyperviseur suspend donc toute la machine virtuelle plusieurs fois par seconde, quelle que soit sa charge. Ces pauses expliquent les pics restants : images de plus de 100 ms, ping de 6 à 420 ms, éditions lentes. Seule une machine aux cœurs dédiés les supprime.

**Économies en attente et en combat.** En attente d'une partie, le menu tourne à 10 images par seconde au lieu de 30 (`t.MaxFPS 10` par la sonde, l'hôte remet 30 avec `--client-cvar t.MaxFPS=30` dès qu'il s'attache). Le serveur consomme environ 12 % de processeur en moins. Au repos, les plus gros consommateurs restent le thread principal (33 %) et le thread de jeu (32 %). Le contrôle anti-triche lit les mouvements toutes les 250 ms au lieu de 100 ms sur un serveur dédié : une téléportation exige 30 m en moins de 500 ms, et un sprint en parcourt 1,7 m en 250 ms. Le rythme de la visée ne change pas.

**Paks SaturnFN sur le serveur.** Le serveur Linux affiche les cosmétiques SaturnFN (skins portés, emotes, constructions bulle) seulement s'il a les mêmes paks que les joueurs : `z_SaturnCosmeticsData_P.pak`, `z_SaturnCosmetics_P.pak`, `z_SaturnPoloProdigyData_P.pak`, `z_BubbleBuilds_P.pak` et `.sig`, dans `~saturn/fortnite/FortniteGame/Content/Paks`. Ils manquaient jusqu'au 22 novembre 2026 : les skins SaturnFN des joueurs n'apparaissaient pas. Ils ont été copiés depuis l'installation du launcher, et les paks chiffrés se montent après la connexion, une fois les clés reçues du VPS. Il faut les recopier à chaque nouvelle version des paks, puis redémarrer le serveur hors partie.

**Chargement de la carte.** Entre l'attribution d'une partie et l'arrivée des joueurs, il faut environ 3,5 min. Le voyage vers Apollo prend 15 s. Ensuite, l'attente de l'île du lobby et des fondations dynamiques prend environ 2,5 min, et le thread de jeu y est bloqué jusqu'à 75 s d'affilée. Le détecteur d'à-coups d'Unreal ne journalise rien pendant les chargements. Des échantillons de pile pris avec gdb montrent le thread de jeu dans une récursion profonde de Fortnite (RVA 0x4ff4c45) et dans des attentes de tâches. Le vrai gain serait de charger la carte pendant que le serveur attend des joueurs, ce qui demande de revoir le VPS, l'agent et l'hôte.

**Carte préchargée (22 novembre 2026).** Les joueurs utilisent la session du serveur (son `sessionId` et son `matchId`), et son jeu la rejoint quand le VPS lui envoie `Play`. Avec un agent qui annonce `X-SaturnFN-Preload: 1`, le VPS ne compte plus un serveur garé comme libre tout de suite :

1. À la mise en attente, le VPS passe la tâche en `preloading` et envoie à l'agent `match.preload`, avec le compte du serveur à réserver.
2. L'agent attache l'hôte avec la playlist Solo, `--reserved-player` (son compte) et `--preload <slot>/match-arguments.txt`. L'hôte installe son crochet de voyage et annonce `ready`.
3. Le VPS envoie `Play` au jeu du serveur : il rejoint sa session, et l'hôte change ce voyage en chargement local d'Apollo.
4. L'hôte charge la carte et l'île, annonce `preloaded`, et le VPS compte alors le serveur libre. Son ticket est fermé : la connexion de son agent suffit.
5. À l'attribution, l'agent ouvre le relais de l'hôte et écrit les arguments de la partie d'un bloc (fichier temporaire, puis renommage). L'hôte les applique (`ApplyLateArguments`, `Settings.Resolve`, `Match.Initialize`, `UpdateReservedPlayers`), finit `PrepareMatch` et annonce `listening`. Le VPS ne renvoie pas de `Play` à un hôte préchargé.

Un préchargement qui n'aboutit pas en 10 min est annulé, et le jeu redémarre. Un agent sans cet en-tête garde l'ancien déroulement. La limite de réservations LateGame de l'agent passe de 60 à 101 (100 joueurs et le serveur).

**Échecs au lancement (24 novembre 2026).** Lors d'une attribution à deux joueurs, la résolution DNS sur hosting provider a dépassé le délai d'ouverture du relais. Sur `eth0`, le résolveur qui ne répondait plus a été retiré via `/etc/systemd/network/10-netplan-eth0.network.d/50-saturnfn-dns.conf`. Après vidage du cache, les vérifications HTTPS ont répondu en moins de 80 ms. La requête WebSocket de contrôle, envoyée sans ticket, a reçu le refus HTTP 403 attendu en 65 ms.

Un autre lancement échouait après l'ouverture du relais avec `Invalid locker item identifier`. Le fichier de la partie contient un argument par ligne, y compris les valeurs vides des emplacements de casier. Le lecteur natif conserve désormais ces lignes pour que chaque option reçoive sa valeur.

L'hôte préchargé peut annoncer `listening` avant que tous les launchers aient signalé `ready`. Le VPS retient cette annonce et envoie `Play` dès que tous les participants et leurs relais sont prêts. Lors de l'essai de 19 h 00 (Europe/Zurich), la perte de cette annonce laissait les deux joueurs en attente alors que l'hôte écoutait déjà.

Premiers essais en production (22 novembre) :

- **`Queued` avant `Play` (7595a46).** Le jeu refuse une attribution de session tant qu'il est en `WaitingForParty` (`HandleSessionAssignmentStatusUpdate - Invalid state: 'WaitingForParty'`, puis l'erreur `MMSCommunicationIssue`). L'hôte attendait alors le `Play` pendant 2 min, puis s'arrêtait. Le VPS envoie désormais `Queued` à tout serveur mis en attente, avant même le préchargement.
- **Durée du préchargement.** La carte et l'île étaient chargées 4 min 50 s après le `Play`, 10 s avant la limite de 5 min de l'hôte. Le troisième essai, avec les fichiers déjà en cache, a pris 1 min. Sans joueur qui attend, le préchargement a maintenant 9 min, sous les 10 min du VPS. Les « Remote call to 0x104EB5480 timed out » de ces chargements sont des appels hors maintien (`FindObject` de la vérification `PlayerReady`) : le pont ne les exécute qu'au passage du thread de jeu dans sa pompe, et ce thread reste bloqué jusqu'à 75 s dans les vidages de streaming. Ils traduisent ces blocages et n'en ajoutent pas.
- **Attente garée (1151308).** Une fois préchargé, l'hôte ne journalise plus « Athena world is live » deux fois par seconde. Il ne prend le thread de jeu que quand le fichier de la partie existe. Il passe le monde à 10 images/s (la partie retrouve ses 30 images/s avec les réglages client de l'hôte). Le jeu prenait 1,7 cœur pour attendre. Toutes les 30 s, l'hôte vérifie aussi que le monde n'a pas lancé seul une partie (`InProgress`) : dans ce cas il s'arrête et l'agent recharge.

**Anti-flood du VPS.** Juste après un redémarrage, les premières requêtes du serveur Linux vers le VPS échouaient (« fetch failed »), sans arriver au VPS. Les adresses de `/etc/saturnfn/guard-trusted` (une par ligne, ici 192.0.2.72) sont maintenant exemptées comme celle de l'administrateur ([configure-system.sh](../Server/Multiplayer/deploy/configure-system.sh)).

**UDP direct (22 novembre 2026, 21571ad).** Avant, chaque paquet entre un joueur et le serveur Linux traversait deux fois TCP en passant par le VPS d'hosting provider. Un seul paquet perdu bloquait tous les suivants pendant au moins 200 ms (rollbacks en rafale), et le VPS ajoutait un aller-retour. Désormais :

1. Le VPS marque les invités d'un serveur Linux (`relay.direct: true`). Un hôte Mac ne reçoit jamais ces demandes.
2. Le launcher de l'invité envoie une demande toutes les 2 s par le relais (`SaturnFN-direct\0` + 1). L'agent répond par une offre (adresse publique, port 7789 + emplacement, jeton de 32 octets propre à l'invité).
3. Le launcher envoie `HELLO` (jeton) en UDP. Dès l'`ACK`, les paquets du jeu partent en UDP direct, préfixés d'un octet. L'agent répond par le même chemin.
4. Le relais reste ouvert, comme secours et comme autorité. Une route directe ne vaut que tant que les demandes de l'invité par le VPS ont moins de 6 s : un invité que le VPS retire perd sa route. Sans `ACK` depuis 5 s, le launcher repasse par le VPS. Un réseau qui bloque l'UDP reste donc sur le relais.

Le jeu du serveur voit toujours ses invités en `127.0.0.1`, et ses propres ports restent fermés. Seul le port de l'agent est ouvert (`ufw allow 7790/udp`, ajouté par `install-match-server.sh`). Nécessite le launcher 1.3.0-arena.33 ; les anciens launchers restent sur le relais. Le journal de l'agent écrit « UDP direct : joueur N » à la première route de chaque joueur. Mesure depuis un Mac en France vers le port 7790 : 300 paquets sur 300, médiane 16 ms (p95 120 ms à cause des pauses de la VM hosting provider).

**Même jeu pour la partie suivante (22 novembre 2026, fbaa52c + ed80c77).** Avant, après chaque partie ou préchargement, l'agent tuait Fortnite et en relançait un : 3 min, une connexion qui échouait parfois, puis un chargement de carte à froid. Deux parties à la suite attendaient ainsi environ 7 min un serveur. Désormais, quand l'hôte a quitté le jeu proprement (code 0, ou arrêté par l'agent), l'agent :

1. attend 2 s, puis renvoie le jeu au menu avec la sonde (`return-to-menu`, c'est-à-dire `ClientReturnToMainMenu` de Fortnite ; `console:disconnect` en second choix, trois essais) ;
2. attend le chargement du front-end puis le lobby Battle Royale, dans la partie du journal écrite après la partie (90 s puis 120 s) ;
3. relance la recherche (`search()`).

Un refus, un délai dépassé, une 4e partie sur le même jeu, plus de 7 Go résidents ou un hôte planté donnent un jeu neuf, comme avant. `kill -USR2 <PID de l'agent>` termine la partie ou le préchargement du serveur comme une annulation du VPS.

Le piège trouvé en route : l'agent arrêtait l'hôte par un SIGTERM à sa session `script`, qui tuait aussitôt le shell Darling (« Session terminated, killing shell... ...killed. »). L'hôte ne remettait jamais les crochets du jeu, le jeu continuait d'appeler les stubs d'un hôte mort, et la sonde suivante, en adoptant l'arène de code, les remettait à zéro sous lui. On obtenait un moteur nul dans le tick (`cmpq $0, 0x788(%r15)`), ou une glissade jusqu'à la fin de l'arène (`rip 0x10ca70000`). L'hôte porte maintenant `SATURN_HOST_JOB=<tâche>` dans son environnement, lisible dans `/proc` depuis Linux, et l'agent lui envoie SIGTERM directement ; la session reste le secours après 60 s. Le retrait d'un détour de code sans suspension des threads reprend aussi la technique de l'installation (saut sur soi-même de 2 octets).

Mesure sur le serveur : recherche relancée 65 s après la fin d'un préchargement, serveur de nouveau préchargé 3 min 23 s après, dans le même jeu (3,37 Go résidents après deux préchargements). Pas encore vu après une vraie partie, mais la sortie normale de l'hôte (code 0) est le cas le plus simple.

**Surveillance des crochets (26 novembre 2026).** Les 13 parties à 2 joueurs du 25 novembre ont tenu les 30 images/s du serveur (450 images par 15 s), et un passage de l'hôte coûtait environ 1 ms. Le serveur dépensait pourtant ses ressources à attendre. Garé, l'hôte prenait 26 % d'un cœur et `darlingserver` 32 %, dont environ 85 % pour l'hôte. Les mesures viennent de `perf stat -e syscalls:sys_enter_*` (sans `strace`, qui fausse les durées) et d'un banc d'essai lancé dans le conteneur :

| Opération (sous Darling) | Avant | Après |
| --- | --- | --- |
| Regarder 52 canaux de crochets | 52 lectures, 98 µs avec leur chronométrage | 1 lecture contiguë, 1,5 µs |
| Lire les arguments d'un appel | 11 lectures, 12,5 µs | 1 lecture, 1,1 µs |
| Pause de 100 µs entre deux passages | `nanosleep` de Darwin : 175 µs, 2 requêtes à `darlingserver` | `nanosleep` de Linux, marge de minuterie de 10 µs : 117 µs, aucune requête |
| Chronométrage de chaque accès mémoire | 2 `clock_gettime` (0,3 µs chacun, de vrais appels système) | supprimé (les accès restent comptés) |

[GameThreadBridge.cpp](../Source/Runtime/RemoteProcess/Private/GameThreadBridge.cpp) lit d'un bloc tous les canaux utilisés. Un canal qui a changé est relu seul avant ses arguments : ceux-ci ne sont donc jamais plus anciens que la demande, comme avant. Le verdict et la valeur de retour partent en une écriture, avant l'accusé de réception. [MacPlatformMisc.cpp](../Source/Runtime/Core/Private/HAL/MacPlatformMisc.cpp) fait ses pauses par l'appel Linux, et [RemoteMemory.cpp](../Source/Runtime/RemoteProcess/Private/RemoteMemory.cpp) ne chronomètre plus les accès sous Darling. Un serveur garé ne regarde ses canaux que toutes les millisecondes (`WaitForIdleHooks`).

Sur hosting provider, avec le même serveur garé et les mêmes compteurs : hôte 26 % → 1 % d'un cœur, `darlingserver` 32 % → 3,6 %. Les requêtes de l'hôte à `darlingserver` passent de 4 100/s à 0, ses lectures du jeu de 98 000/s à 1 000/s, ses lectures d'horloge de 200 000/s à 1 000/s. Le préchargement suivant a pris 20 s, comme avant. En partie, un crochet bloquant du jeu devrait attendre environ 62 µs au lieu de 157 µs, et `darlingserver` ne traite plus que les appels du jeu. Ces deux effets restent à mesurer pendant une vraie partie (lignes `Native network` du client.log, CPU de `darlingserver`). L'ancien hôte est sauvegardé dans `~saturn/host-backup-20261126/FortExternalServer.before-hook-snapshot`.

Premières parties avec cet hôte (26 novembre, 2 parties à 2 joueurs, contre 13 la veille) : le serveur reste à 30 images/s. Par joueur, le saut LateGame bloque le jeu 29 ms au lieu de 42 (apparition 10 ms, sortie du bus 9 ms, inventaire 10 ms), et une arrivée 96 ms au lieu de 114.

**Arrivées, saut et crochets (26 novembre 2026, soir).**

- **Saut LateGame.** Les nouveaux pions de tous les joueurs apparaissent toujours dans le même maintien : aucun passage ne voit un joueur entre deux pions, donc aucune fausse élimination (remplacé le 27 novembre par le saut étalé, plus bas). L'inventaire prévu, environ un tiers du coût par joueur, part sur les images suivantes (`TickFrameWork`, appelé par `TickFlush` entre deux passages de l'hôte) : au moins un joueur par image, puis d'autres tant que 10 ms ne sont pas écoulées. Extrapolé des parties à 2 joueurs, le gel du saut à 50 joueurs passe d'environ 2,3 s (45 ms par joueur) à environ 1,1 s (21 ms). Les inventaires suivent à raison d'un par image, sur environ 1,7 s, pendant que les joueurs sont encore en l'air.
- **Arrivées.** Au plus une arrivée par passage de l'hôte (100 ms d'écart) : vingt joueurs qui finissent de charger ensemble ne s'additionnent plus en un seul gel. Ceux qui attendent gardent leur état de chargement. Sur un serveur dédié, l'équipement de départ (environ 40 ms) part à l'image suivante. Un équipement de départ encore en attente au moment du saut est abandonné, parce que le saut remplace l'inventaire.
- **Crochets « pass-through ».** Ils n'étaient suspendus que pour laisser le jeu exécuter nativement les appels faits par un gestionnaire. La suspension a lieu désormais au premier appel du gestionnaire (`CallFunction`), et non plus autour de chaque gestionnaire. Le crochet `TickFlush`, appelé à chaque image et qui n'appelle rien deux fois sur trois, n'écrit plus sur une quinzaine de canaux à chaque image. La cible et les arguments d'un appel distant partent en une écriture au lieu de neuf.

**Requêtes du jeu à `darlingserver` en partie (point mesuré le 26 novembre, partie de 20 h 08).** Capture automatique 60 s après le début ([capture-match-profile.sh](../Tools/Darling/capture-match-profile.sh), résultats dans `/root/match-profile-*` ; `perf record -e syscalls:sys_enter_sendmsg -g`, symboles de `/usr/libexec/darling` avec `atos` ; décalage de la tranche x86_64 : CoreFoundation 0x2cb000, libsystem_pthread 0x1000). Résultats :

| Thread | Requêtes/s | Origine | CPU |
| --- | --- | --- | --- |
| Thread principal | 650 | Passages de la boucle d'événements toutes les 5 ms (`__CFRunLoopServiceMachPort`, ajout et retrait du port de la file principale) | 2,3 % |
| Thread de jeu | 150 | Mutex disputés avec les threads de tâches (`pthread_mutex_lock`/`unlock`, chemins lents), une passe de sa propre boucle par image | 22 % |
| Thread de tâches | 117 | Les mêmes mutex | 1,2 % |
| CFSocket | 68 | Réseau HTTP/XMPP | 0,3 % |

`darlingserver` ne prend plus que 6 % d'un cœur et l'hôte 10 %. Les requêtes du thread de jeu lui coûtent environ 1 % de son temps : aucune source ne vaut un remplacement risqué. Allonger la pause du thread principal ferait gagner environ 450 requêtes/s, mais à 20 ms, elle bloquait déjà le démarrage 19 s.

**Saut LateGame étalé (27 novembre 2026).** Dans les parties à 2 et 3 joueurs du 26 novembre, l'image du départ tenait le thread de jeu 123 à 148 ms : lancement de la partie 30 à 64 ms, tempête 30 à 34 ms, puis 15 à 22 ms par joueur (nouveau pion, sortie du bus, planeur). À 50 joueurs, cela ferait environ 1,2 s de gel pour tout le monde.

- L'image du départ ne fait plus que lancer la partie et la tempête (`StartLateGameDrop`). Les deux restent ensemble : entre les deux, le mode de jeu, déjà `InProgress`, pourrait lancer son propre bus.
- Le lancement natif de la tempête (`StartAircraftPhase`) retire les pions d'échauffement de tous les joueurs. Chaque image suivante fait sauter au moins un joueur, puis d'autres tant que 15 ms ne sont pas écoulées (`ContinueLateGameDrop`, appelé par le passage de l'hôte et par `TickFrameWork` entre deux passages). À environ 20 ms par joueur, une image du serveur reste sous ses 33 ms : un joueur par image, 50 joueurs en environ 1,7 s, sans baisse d'images par seconde.
- Un joueur qui attend son tour n'a pas de pion, comme dans un bus. Il est marqué `bAwaitingLateGameDrop` : aucune élimination, pas de pion de remplacement, pas de ramassage au sol, et son ancien pion n'est plus suivi. L'anti-triche ne juge personne avant la fin du saut (phase encore `Warmup`).
- Les zones (`SafeZones`) commencent après le dernier joueur. Les inventaires prévus partent ensuite, un par image au moins, pendant la chute.
- Un joueur parti pendant le saut est sauté. Une partie terminée pendant le saut arrête la file sans passer aux zones.
- Le journal de l'hôte écrit `Dropped N players over F frames in T ms (longest frame L ms)` à la fin du saut. Pas encore vu en partie réelle.

**Anti-DDoS** :

- Le serveur Linux n'ouvre que SSH et le port UDP direct de son agent. Celui-ci ignore tout paquet sans route valide (jeton reçu par le VPS) ; les joueurs qui utilisent l'UDP direct connaissent l'adresse du serveur, jamais celle des autres joueurs.
- Sur le VPS, [configure-system.sh](../Server/Multiplayer/deploy/configure-system.sh) installe la table nftables `saturnfn_guard`, chargée par `saturn-flood-guard.service`. Par adresse : 30 nouvelles connexions par seconde (rafale de 120), 256 connexions ouvertes, 20 paquets QoS par seconde. L'administrateur en est exempté.
- En production depuis le 21 novembre 2026. Une adresse d'administrateur IPv4 laissait une accolade en trop dans le jeu IPv6 vide (`${VAR:+…}` s'arrête à la première `}`), et `nft -c` refusait alors tout le fichier. Les éléments sont maintenant construits avant le fichier.
- `server.js` donne à chaque adresse un budget de 50 requêtes par seconde (rafale de 400), au-delà duquel il répond 429.
- Le volume massif est absorbé en amont par l'anti-DDoS réseau d'hosting provider.

## Attachement de l'hôte SaturnFN

Le premier essai avec le vrai hôte s'arrête sur une variante de `thread_info` que Darling ne prend pas en charge. Le retour d'erreur de la version amont laisse ensuite le serveur d'émulation actif. La version expérimentale de `darlingserver` et son patch sont disponibles localement dans `Binaries/DarlingLab`. [Correction amont de thread_info](https://github.com/darlinghq/darlingserver/commit/97aac0f3bd4daf364ad056476e34a1caf6c1d53d)

La libc++ du runtime omet les symboles `std::filesystem` utilisés par l'hôte. Le code Mac utilise des appels POSIX pour vérifier et créer les chemins, et ouvre les rapports par leur chemin UTF-8. Quand l'option `--expected-pid` est fournie, le chemin retourné par `proc_pidpath` doit confirmer le nom de l'exécutable avant l'attachement. Ce chemin fonctionne dans Darling, où `proc_listpids` échoue.

L'hôte reconstruit s'attache au processus de Fortnite 13.40 dans Darling et lit entièrement son image Mach-O. Il s'arrête ensuite au contrôle du composant `Listen` du mode match, absent de ce lancement de diagnostic. L'essai ne valide encore ni le démarrage d'une partie ni la connexion d'un joueur Mac.

## Compiler la bibliothèque de compatibilité

Pour reproduire ces essais, compiler la bibliothèque sur macOS, puis la copier dans la VM avec `FortExternalServer`.

```bash
clang -arch x86_64 -mmacosx-version-min=10.15 -Wall -Wextra -Werror -dynamiclib \
    -framework Foundation -framework DiskArbitration -Wl,-needed_framework,CoreBluetooth \
    Tools/Darling/Compatibility.m -o SaturnDarlingCompatibility.dylib
```

```bash
SATURN_DARLING_COMPAT_DYLIB=./SaturnDarlingCompatibility.dylib \
    Tools/Darling/probe.sh /chemin/Fortnite-13.40 /chemin/Binaries/Mac
```

Cette configuration est destinée à la version Darling `0.1.20260609~noble`. Le probe applique le chargement en espace de noms plat au seul processus Fortnite lorsque la bibliothèque expérimentale est activée.

Pour inclure le correctif Metal dans la même bibliothèque, installer `libllvm18` dans la VM et compiler sur macOS en utilisant les en-têtes d'Indium livrés avec la version Darling testée.

```bash
git clone https://github.com/darlinghq/indium.git
git -C indium checkout --detach 8423a7d2f053167030d2bc4a227f96243c740667
clang -arch x86_64 -mmacosx-version-min=10.15 -Wall -Wextra -Werror \
    -c Tools/Darling/Compatibility.m -o Compatibility.o
clang++ -std=c++17 -arch x86_64 -mmacosx-version-min=10.15 -Wall -Wextra -Werror \
    -dynamiclib -I indium/include Compatibility.o Tools/Darling/MetalDeviceName.mm \
    -framework Foundation -framework DiskArbitration -Wl,-needed_framework,CoreBluetooth \
    -o SaturnDarlingCompatibility.dylib
```

## Essai initial du 18 novembre 2026

Fortnite 13.40 s'arrête dans le chargeur dynamique avec la version publiée de Darling testée. Le client échoue avant le lobby, avec et sans écran virtuel. La VM a permis de vérifier la compatibilité des binaires. Elle ne donne aucune mesure de capacité sur un VPS.

| Élément | Version ou configuration |
| --- | --- |
| Invité | Ubuntu 24.04.5 LTS x86-64, noyau `6.8.0-147-generic` |
| Machine | QEMU 11.1.3 sous macOS sur Apple Silicon, TCG, 4 vCPU, 4 Gio de RAM |
| Darling | Publication `v0.1.20260608`, paquets `0.1.20260609~noble`, binaire `e947f0d5` |
| Fortnite | `13.40-CL-14190742-Mac`, Mach-O x86-64 |
| SHA-256 de l'exécutable du jeu | `2a79b7347228dcb7a57846a03cef194add6cb4895f28caea5223be236d28ab95` |

Le même SHA-256 a été obtenu sur le Mac et dans la VM. L'essai a copié `Engine/` et `FortniteGame/Binaries/Mac/` pour couvrir le binaire et ses dépendances. Le chargement des archives de la carte, le matchmaking et la simulation n'ont donc pas été essayés. [Publication de Darling](https://github.com/darlinghq/darling/releases/tag/v0.1.20260608)

| Essai | Résultat |
| --- | --- |
| `darling shell sw_vers` | Code 0. Le runtime rapporte macOS 11.7.4. |
| `FortExternalServer --help` | Code 0. Le binaire SaturnFN atteint son point d'entrée. |
| Sonde Mach parent-enfant | Code 0. `task_for_pid` réussit et `mach_vm_read_overwrite` récupère les quatre octets attendus. |
| Fortnite sans écran avec `-nullrhi -unattended -nosound` | Code 1. AppKit ne fournit pas `_NSViewDidUpdateTrackingAreasNotification`, demandé par le framework Chromium livré avec le jeu. |
| Fortnite avec Xvfb, fenêtre 640×360 et Mesa logiciel | Code 1. Même symbole absent. |
| Fortnite avec la bibliothèque SaturnFN `LocalServiceRedirect.dylib` | Code 1. Même symbole absent. |
| Fortnite avec une bibliothèque de diagnostic fournissant la notification AppKit | Code 1. Le chargeur passe cette notification et s'arrête sur `_kLSItemQuarantineProperties`, importé de CoreServices par Chromium. |

La sonde Mach essaie la lecture documentée sur son propre processus enfant. L'attachement de `FortExternalServer` au vrai processus Fortnite reste à vérifier après un démarrage réussi. [Implémentation Mac de l'hôte](../Source/Runtime/RemoteProcess/Private/Mac/MacProcessAttachment.cpp#L173)

L'essai de la notification a contrôlé séparément `DYLD_FORCE_FLAT_NAMESPACE=1`, avec lequel la notification manquait encore. La bibliothèque de diagnostic exportait uniquement cette constante, dont la valeur a été vérifiée sur macOS. Une comparaison statique a aussi trouvé dix imports forts de Chromium et un de l'exécutable Fortnite absents des exports directs de l'AppKit installé. Le code AppKit référencé par Darling master le jour de l'essai ne contenait pas la notification. [AppKit référencé par Darling master](https://github.com/darlinghq/darling-cocotron/tree/e17273d3fdcc998a1b27fcf3ced1464aae6c1703/AppKit) · [Notification Apple](https://developer.apple.com/documentation/appkit/nsview/didupdatetrackingareasnotification)

Dans cet essai initial, le premier échec se produit dans `dyld`, avant le choix du moteur de rendu.

## Reproduire le diagnostic

Dans un environnement Ubuntu 24.04 x86-64, décompresser l'archive officielle `debs_20260608.zip`. Depuis le dossier contenant les paquets, installer Darling avec Xvfb et Mesa.

```bash
sudo apt-get update
sudo apt-get install --no-install-recommends ./*.deb xvfb xauth mesa-vulkan-drivers libgl1-mesa-dri python3
```

Mettre à disposition le dossier du build Mac avec ses sous-dossiers `Engine` et `FortniteGame/Binaries/Mac`, ainsi que l'exécutable `FortExternalServer` compilé sur Mac. Depuis le dossier SaturnFN sous Linux, lancer le diagnostic.

```bash
Tools/Darling/probe.sh /chemin/Fortnite-13.40 /chemin/Binaries/Mac
```

Pour inclure la sonde Mach, la compiler sur macOS et copier son exécutable dans l'environnement Linux.

```bash
clang -arch x86_64 -mmacosx-version-min=10.15 -Wall -Wextra -Werror \
    Tools/Darling/mach-attach-check.c -o mach-attach-check
```

```bash
Tools/Darling/probe.sh /chemin/Fortnite-13.40 /chemin/Binaries/Mac ./mach-attach-check
```

Le script crée un préfixe Darling, affiche le chemin de ses journaux et ferme le conteneur à la sortie. Un code de sortie 1 indique l'échec d'au moins un essai. Le code 124 affiché pour un essai indique que sa durée d'observation est écoulée. Le test de démarrage ne mesure ni le rendu des images de jeu ni la jouabilité.
