# SaturnFN

Le launcher de SaturnFN : il installe le build Fortnite 13.40 Mac et le moteur de ce repo chez un ami, lance le jeu,
et relie le joueur à son compte SaturnFN sur le VPS (pseudo, casier, niveau, XP, V-Bucks et parties jouées).

Depuis la version **1.2.0**, l’interface développée dans `launcherbeta/` est celle du launcher officiel dans
`Launcher/`. L’application conserve le nom **SaturnFN**, l’identifiant `fn.saturn.launcher`, les comptes,
les préférences et le moteur dans `~/Library/Application Support/SaturnFN`, ainsi que les installations
existantes. Le canal officiel du VPS distribue cette version aux launchers déjà installés. Les mises à jour
restent accessibles sur l’écran de connexion et dans les paramètres ; une version prête propose
**Redémarrer et installer**. Les versions **1.1.x et 1.2.0** nécessitent l’installation manuelle de la **1.2.1**
une fois : leur extracteur échoue à écrire `app.asar` dans le processus Electron. La 1.2.1 utilise les accès
disque natifs d’Electron pour extraire les paquets ; les mises à jour suivantes utilisent ce correctif.

Depuis la version **1.3.0-arena.34**, l’interface est celle de la bêta « Tide », dans l’esprit de Liner et aux couleurs
du chapitre 2, saison 3 : un rail d’icônes à gauche, un fond flouté teinté par l’image de chaque page, une barre de jeu
flottante en bas (tenue équipée et état de Fortnite à gauche ; options de Fortnite, mode Performance, bubble wrap, sans
pré-édition, Reset on Release et amis à droite), les amis dans un panneau latéral et la boutique en grille de pochettes.
Le bouton **Jouer** est sur l’accueil et dans la bibliothèque. Les icônes sont [Solar](https://github.com/saoudi-h/solar-icons)
(CC BY 4.0, 480 Design) et [MingCute](https://www.mingcute.com) (Apache 2.0), avec la police Inter (OFL). Le code est dans
`src/renderer/src` (`App.tsx`, `components/`, `pages/`, `styles.css`) ; `lib/` garde la logique partagée (compte, amis,
boutique, téléchargement, lancement).

Double-clique sur **Lancer SaturnFN.command** pour ouvrir le launcher de développement avec une version
compatible de Node déjà installée. La fenêtre peut rester ouverte, se réduire ou se masquer pendant le jeu ;
le processus conserve l’agent de matchmaking et réaffiche la fenêtre à la fin de la partie.

Le launcher affiche une présence Discord via l’application `9000000000081714725` (logo du site `/assets/saturn-logo.png`), dans sa langue :
la page du launcher ou le téléchargement en cours, le lancement de Fortnite, le lobby (mode choisi, taille du groupe,
recherche de partie), la partie (étapes, joueurs restants) et l’Arène (division, ligue, hype). Le lobby et la partie
viennent du serveur SaturnFN (`GET /v1/me/presence`, `GET /v1/me/arena`) tant que Fortnite est ouvert
(`src/main/launcher-activity.ts`). Ses boutons : **Lancer SaturnFN** (`https://saturnfn.invalid/?lancer`, page du site
qui ouvre `saturnfn://launch`, protocole déclaré par le launcher installé) et **Télécharger SaturnFN** (le site, avec le
Discord https://discord.invalid/invite/example). Discord doit être ouvert sur l’ordinateur ; s’il démarre plus tard ou redémarre,
le launcher se reconnecte. La présence reste active lorsque la fenêtre est masquée et se retire à la fermeture du processus.

## Développement

```sh
npm install
node node_modules/electron/install.js   # si npm n'a pas téléchargé Electron
npm run dev:repo   # l'app avec le moteur de ce repo (Saved/Lobby du repo)
npm run dev:web    # aperçu navigateur avec des données de démonstration
npm test
npm run test:electron # extraction et vérification d’une app ASAR dans le vrai processus Electron
npm run typecheck
```

Node 20.19+ (branche 20), ou 22.12+ est requis. L’aperçu web (http://localhost:5199/) utilise les données de
démonstration de `src/renderer/src/lib/mock.ts`, avec une boutique fictive (`src/renderer/src/preview.ts`). Options d’URL :
`?mock=new` affiche l’écran de connexion d’un nouveau compte, `?updates` une mise à jour du launcher prête, `?partial` un
téléchargement à reprendre, `?lang=en` l’anglais, `?connexion` l’écran de connexion sans données. Les comptes et les
opérations natives nécessitent Electron. `npm run build:web` compile l’interface dans `out-web/`.
Les tests d’intégration de la boutique démarrent aussi le backend et nécessitent Node 24, comme le VPS
(`DatabaseSync.isTransaction` n’est pas disponible sous Node 22.14).

Pour remplacer le logo, lance `node scripts/make-icon.cjs "/chemin/logo.png"` sur macOS. Le script copie
l’image à l’identique dans le launcher, la bêta et le site, adapte le fond de la Série SaturnFN à 512×512, puis génère `build/icon.png` et les deux
`build/icon.icns` avec toutes les résolutions macOS. Sans argument, il reprend le PNG du launcher.
Publie le site avant le launcher pour que les aperçus de liens et la présence Discord reçoivent aussi le nouveau logo.

En `dev:repo`, le moteur est le repo lui-même : `launch.js` recompile le host comme `Lancer Fortnite.command`.
L'app installée utilise `~/Library/Application Support/SaturnFN/engine` et ses binaires précompilés (`FORT_PREBUILT=1`).

Le launcher est disponible en français et en anglais. Au premier lancement de cette interface, il reprend la
langue connue du launcher ou celle de macOS. Le choix FR / EN est ensuite mémorisé. Les paramètres permettent
aussi de régler les effets visuels, le comportement de la fenêtre pendant le jeu, l’installation et les mises
à jour. Le réglage d’animation limite les effets de l’interface, pas les FPS de Fortnite.

Dans **Paramètres → Fortnite → Graphismes**, le **mode Potato** remplace le mode Performance et conserve
le choix déjà mémorisé. Active-le ou désactive-le quand Fortnite est fermé. Il s’applique au prochain
lancement, dès le lobby, y compris pour les invités.

Sur Mac, le jeu utilise Metal. Le launcher reproduit l’effet des textures grossières des profils NVIDIA
dans Unreal, sans toucher au pilote. Il réduit le niveau de détail demandé au chargement des textures
(`r.Streaming.Boost` à 0,125 et `r.Streaming.MaxEffectiveScreenSize` à 256). Le plafond de 256 sert
uniquement au calcul des textures. Les objets passent aux modèles simplifiés à un huitième de la distance habituelle
(`r.StaticMeshLODDistanceScale` à 8) et les personnages utilisent un biais de trois niveaux
(`r.SkeletalMeshLODBias` à 3), selon les modèles disponibles.

Le jeu démarre avec les groupes graphiques au minimum, la résolution 3D choisie dans le jeu, la V-Sync coupée,
les FPS déplafonnés et les replays automatiques désactivés. Les FPS dépendent du Mac et de la scène.
Quand Fortnite recharge les valeurs du niveau Bas, le client rétablit uniquement les détails réduits
des modèles et des textures. Pour les relever séparément en jeu, augmente **Distance d’affichage**
ou **Textures**. Le launcher ne modifie aucun fichier de préférences graphiques de Fortnite.

Dans **Paramètres → Installation du jeu**, **Utiliser les bubble wrap builds** mémorise le style des constructions
pour le prochain lancement. L’option est désactivée par défaut et se règle lorsque Fortnite est fermé.
Les fichiers `z_BubbleBuilds_P.pak` et `.sig` sont embarqués dans le launcher et copiés uniquement dans
`Saved/Lobby/Runtime/FortniteGame/Content/Paks`. Désactiver l’option retire cette paire au prochain lancement
ou à la prochaine préparation ; le dossier Fortnite importé et ses 44 paks d’origine restent intacts.
Un fichier manquant, altéré ou en conflit bloque le lancement avec une erreur visible.
Le `.sig` fourni ne correspond pas à la clé de 13.40 : le module natif du moteur fait lire tous les paks comme
non signés (`InstallUnsignedPaks`), et le rendu bubble wrap a été vérifié en partie.

Les cosmétiques SaturnFN sont installés pour tous les joueurs, sans réglage : `resources/cosmetics/z_SaturnPickaxes_P.pak`
est copié au même endroit à chaque préparation et lancement. Il remplace l’apparence de la pioche Préhistorique
(Toothpick, `Pickaxe_ID_021_Megalodon`) par la hache Historian, portée depuis le build 17.40 : modèle à trois niveaux de
détail, textures et icônes. L’objet, son nom et ses sons restent ceux de 13.40, donc un joueur sans ce pak voit la pioche
d’origine et les parties restent compatibles. Ce pak n’a pas de `.sig`. Quand il change, l’ancienne empreinte passe dans
`previous` (`src/main/cosmetic-paks.ts`) pour que les copies installées soient remplacées ; tout autre fichier du même
nom bloque le lancement avec une erreur visible.

Les pages Accueil, Bibliothèque, Téléchargements, Boutique et Paramètres nécessitent une session vérifiée sur
le VPS. Les comptes, le casier et les actualités proviennent des services réels ; l’interface explique les
fonctions non disponibles. La connexion et la déconnexion restent accessibles depuis le compte. Sans archive
du jeu dans le manifeste, le joueur importe son dossier Fortnite 13.40 existant.

La section **Boutique** affiche les V-Bucks du compte et les offres actuelles du jeu, avec les objets déjà
possédés et la prochaine rotation. Un achat se confirme dans le launcher, sans installer ni lancer Fortnite.
Le VPS vérifie l’offre, son prix et le solde, puis enregistre ensemble le débit et les objets dans le même compte
que celui utilisé en jeu. Le solde et la boutique se rechargent après l’achat et au retour dans la fenêtre.
Les icônes utilisent la même source que les avatars du launcher ; leur absence ne bloque pas l’achat.
Chaque objet porte son vrai nom en jeu, en français ou en anglais selon la langue du launcher : `Tools/Lobby/prepare.js`
le lit dans le build (le `DisplayName` de l’objet et les tables `Fortnite*.locres`) et le VPS l’envoie avec l’offre.
Si le VPS n’a pas encore ces noms (données du build préparées avant), le launcher en déduit un de l’identifiant.

Cette fonction nécessite le service VPS à jour : `GET /v1/shop` et `POST /v1/shop/purchase`, avec une session
launcher authentifiée. Déployer d’abord `Server/Multiplayer` avec le script existant, puis distribuer le launcher
recompilé. Un ancien serveur laisse une erreur visible dans la boutique ; aucun solde ni achat n’est simulé.

## Moteur du 12 novembre 2026 — inventaire des invités

Moteur `2026.11.12.194236-21274e7` publié sur le canal officiel. Rétablit la maintenance native des
tables d'inventaire des invités et des bots, omise depuis `495b495`. Les callbacks explicites d'interface
restent réservés au joueur local. Fermer Fortnite puis le relancer depuis le launcher pour charger ce moteur.

Validation : compilation Mac, tests du runtime et 25 tests de lancement réussis ; publication atomique,
HTTPS, `Range` et SHA256 du ZIP téléchargé vérifiés. Le service `saturnfn` a été redémarré à 20 h 43
(Europe/Zurich) et `/v1/health` répond normalement. Le changement d'arme en invité reste à confirmer en partie.
Launcher et cosmétiques conservés. Sauvegarde : `/var/backups/saturnfn/inventory-20261112T194240Z`.
SHA256 moteur : `4c56dbb6d522b9c7d81f7ba0d0aa65a35a2968f1c8f9190b28acefc07d3e9e83`.

## Publier

Le VPS sert les fichiers à `https://saturnfn.invalid/releases/` via Caddy, depuis
`/srv/saturnfn/releases` ([installation](../docs/vps-installation.md#10-héberger-les-mises-à-jour)).
Le manifeste utilise toujours `schema: 1` : `engine` est requis, `build` et `launcher` sont facultatifs.
Sans `build`, le joueur importe son dossier Fortnite existant ; aucun téléchargement du jeu n’est proposé.

Dans `Launcher/` :

```sh
npm run engine:pack
node scripts/publish-release.mjs \
  --target deploy@192.0.2.71 --base-url https://saturnfn.invalid/releases --sudo \
  --engine dist-engine/engine-<version>.zip --dry-run
```

Retire `--dry-run` pour publier. Le script lit la version dans `engine.json`, calcule le SHA256 et la taille,
conserve les entrées existantes du manifeste, transfère les archives par SSH/SCP puis remplace `manifest.json`
atomiquement en dernier. Les noms contiennent la version et l’empreinte ; les anciennes archives restent
accessibles aux téléchargements déjà en cours. Il refuse une archive modifiée pendant le transfert ou un manifeste
publié entre-temps. Il vérifie ensuite le manifeste HTTPS et les requêtes `Range` (`206`) des archives.

`npm run dist` produit le DMG et le ZIP universels (Apple Silicon et Intel). Pour publier aussi le launcher :

```sh
npm run test:electron -- \
  --launcher-zip dist/SaturnFN-<version>-universal.zip --launcher-version <version>
node scripts/publish-release.mjs \
  --target deploy@192.0.2.71 --base-url https://saturnfn.invalid/releases --sudo \
  --engine dist-engine/engine-<version>.zip \
  --launcher dist/SaturnFN-<version>-universal.zip \
  --dmg dist/SaturnFN-<version>-universal.dmg
```

Ce test utilise le véritable processus Electron, avec sa virtualisation ASAR active. Il extrait le ZIP complet
et vérifie les ressources physiques, la signature et les architectures de l’app. Il charge aussi le lecteur ZIP
depuis l’application empaquetée pour détecter ses éventuelles dépendances manquantes. Les tests exécutés en Node
seul ne couvrent pas ce comportement. Pour vérifier aussi la cible installée sans la modifier, ajoute
`--installed-app /Applications/SaturnFN.app --installed-version <version-actuelle>`.

Le ZIP doit contenir `SaturnFN.app` directement à la racine, avec les deux architectures et la version correcte dans
`Info.plist` ; le DMG est facultatif. Incrémente la version du launcher avant sa construction : une version identique
à celle installée ne déclenche pas d’alerte. `--launcher` peut aussi être publié seul et conserve alors le moteur.

Le script utilise une clé ou un agent SSH. Pour un serveur avec mot de passe, ouvre d’abord une connexion partagée
interactive puis passe son socket (le mot de passe n’est jamais enregistré) :

```sh
ssh -M -S /tmp/saturnfn-release-control -o ControlPersist=10m -fN deploy@192.0.2.71
SATURN_SSH_CONTROL=/tmp/saturnfn-release-control node scripts/publish-release.mjs --help
```

Ajoute `--ssh-control /tmp/saturnfn-release-control` à la publication, ou définis `SATURN_SSH_CONTROL` pour cette
commande. Ferme ensuite le tunnel avec `ssh -S /tmp/saturnfn-release-control -O exit deploy@192.0.2.71`.
`--port` et `--identity` permettent aussi de choisir le port et la clé. `--sudo` utilise `sudo -n` sur le VPS.

Pour préparer hors ligne ou démarrer avec un manifeste existant, fournis `--manifest /chemin/manifest.json`.
`--output /chemin/manifest.json` écrit le résultat localement, même en simulation. Une première publication sans
build peut utiliser une base locale `{ "schema": 1 }` avec `--engine`. Pour publier le build Fortnite ultérieurement :

```sh
node scripts/publish-release.mjs \
  --target deploy@192.0.2.71 --base-url https://saturnfn.invalid/releases --sudo \
  --build-file /chemin/13.40-CL-14190742-Mac.zip --build-version 13.40-CL-14190742-Mac
```

Un build déjà hébergé peut être référencé avec `--build-url https://…/build.zip`, `--build-version`, `--build-size`
et `--build-sha256`. L’URL doit accepter `Range` et les métadonnées doivent décrire exactement cette archive.
`node scripts/publish-release.mjs --help` détaille toutes les options. Les tests du script se lancent avec
`node --test scripts/publish-release.test.mjs`.

Exemple de manifeste sans archive du jeu :

```json
{
  "schema": 1,
  "engine": {
    "version": "2026.10.18.123456-abcdef0",
    "url": "https://saturnfn.invalid/releases/engine-2026.10.18.123456-abcdef0-0123456789abcdef.zip",
    "size": 552353,
    "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  },
  "launcher": {
    "version": "1.0.1",
    "url": "https://saturnfn.invalid/releases/SaturnFN-1.0.1-0123456789abcdef.zip",
    "size": 230000000,
    "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "dmgUrl": "https://saturnfn.invalid/releases/SaturnFN-1.0.1-0123456789abcdef.dmg"
  }
}
```

Ces valeurs illustrent le format : le script calcule les valeurs réelles. Le lien du manifeste est intégré dans
`saturnfn.config.json` avant la construction du launcher.

`npm run dist` obfusque localement le JavaScript du moteur et du launcher avant de créer le DMG. Le moteur ne
contient que les fichiers nécessaires à son exécution : les sources C++/Objective-C++, scripts de développement
et source maps sont exclus. Les copies distribuées des binaires sont dépourvues d’informations de débogage et
signées à nouveau ; les fichiers de travail du dépôt restent intacts. La création du DMG est bloquée si le code
n’a pas été protégé (`npm run release:check` permet de vérifier les fichiers préparés). Aucun code n’est envoyé
à un service d’obfuscation. Cette protection complique la lecture et la réutilisation du code ; elle ne rend pas
impossible l’analyse d’un programme exécuté sur le Mac du destinataire. Depuis le 19 octobre 2026, les extracteurs
de paquets, `keys.json`, les catalogues complets et la sélection des cosmétiques de partie restent dans les outils
privés et sur le VPS. Le jeu connecté reçoit encore les clés dynamiques indispensables à ses assets.

Les versions empaquetées désactivent les DevTools, ignorent `ELECTRON_RENDERER_URL` et ferment les entrées de
débogage Node (`NODE_OPTIONS`, `--inspect`) au niveau des fuses Electron. Le mode Node reste actif pour les petits
adaptateurs du moteur. Ces réglages limitent l'inspection immédiate ; ils ne chiffrent pas les sources et ne rendent
pas le client inviolable. Le dépôt GitHub doit rester privé pour que les sources originales ne soient pas accessibles
aux joueurs ; le commit et le push ne publient pas une nouvelle distribution du launcher.

La publication contrôle aussi le ZIP final : JavaScript du launcher dans `app.asar`, absence de sources et de source
maps, puis contenu du `engine.zip` embarqué. Une ancienne archive contenant du code en clair ou une référence de
source map est refusée avant tout transfert, même si elle contourne la construction habituelle du DMG.

Le moteur distribué contient huit petits scripts et deux binaires. Le VPS prépare une configuration de partie avec
les objets équipés, leurs styles et les assets des bots ; le Mac la valide et lance son hôte natif. L'ancien nom
`Tools/Lobby/prepare.js` est conservé uniquement comme pont pour les launchers déjà installés, sans extracteur.
La mise à jour élimine les anciennes copies des clés et catalogues générés sans effacer les profils du joueur.
La liste d'assets des bots écrite pour le natif est retirée à la fin de la partie.

La version **1.2.4** et le moteur `2026.10.19.170629-af36c4c` ont été publiés sur le canal officiel le 19 octobre 2026.
Les anciennes distributions contenant les outils retirés sont archivées dans un dossier privé du VPS, hors de `/releases/`.

La distribution **1.2.5 est publiée sur le canal officiel**, avec le moteur `2026.10.19.190838-6115688` et le service VPS
mis à jour : file collective de 30 secondes, choix de l'hôte par le VPS et relais réseau entre les joueurs. Le manifeste HTTPS
a été vérifié le **20 octobre 2026**. Téléchargements : [DMG universel 1.2.5](https://saturnfn.invalid/releases/SaturnFN-1.2.5-95640ca7c684c953.dmg)
et [ZIP universel 1.2.5](https://saturnfn.invalid/releases/SaturnFN-1.2.5-801bc0ae7d03bf82.zip).
Solo, Duo et Sections restent séparés ; la limite expérimentale est de **16 humains par partie**. Les anciens launchers
conservent leurs files individuelles. Une partie complète avec plusieurs vrais clients Fortnite sur des Macs différents
reste à valider ; les groupes d'amis ne sont pas encore réservés ensemble ni affectés explicitement à une équipe.

Le ZIP final a passé le test réel dans Electron 44.8.0 : extraction ASAR, ressources, version, signature et architectures Intel
et Apple Silicon. La signature de l'application, le checksum du DMG, les sept scripts protégés du moteur et les fuses Electron des deux
architectures ont aussi été contrôlés. Ces contrôles de distribution ne remplacent pas l'essai multijoueur dans Fortnite.

La version **1.2.6 est publiée le 20 octobre 2026**, avec le service VPS mis à jour et le même moteur
`2026.10.19.190838-6115688`. Elle annonce `X-SaturnFN-Host-Reassignment: 1`, sérialise l'arrêt et le démarrage des
adaptateurs de partie et ignore les anciens rapports après une réaffectation. Le VPS peut ainsi choisir un nouvel hôte
si le précédent disparaît **pendant la préparation, avant son signal natif `running`**. La reprise de la même partie
déjà commencée reste à implémenter ([diagnostic](../docs/migration-hote.md)).
Téléchargements : [DMG universel 1.2.6](https://saturnfn.invalid/releases/SaturnFN-1.2.6-8b350f97618fd243.dmg) et
[ZIP universel 1.2.6](https://saturnfn.invalid/releases/SaturnFN-1.2.6-757b5673df2d933a.zip).
Validation : 18 tests ciblés launcher, typecheck, protection et extraction du ZIP dans le vrai processus Electron 44.8.0
(ressources, identité 1.2.6, signature et deux architectures). Le manifeste HTTPS et les réponses `Range` ont été vérifiés.

Pour une mise à jour du moteur seulement : `npm run engine:pack`, puis publie avec `--engine`. Les launchers compatibles
la téléchargent automatiquement au démarrage et avant *Jouer*, avec contrôle du SHA256. Une nouvelle version du
launcher annoncée par le manifeste affiche une alerte et permet de télécharger puis installer son ZIP universel.

La distribution **1.3.0-arena.3 est publiée le 21 octobre 2026**, avec le moteur `2026.10.21.114851-079f6f4`.
Elle accompagne le [correctif VPS de connexion des invités](../docs/correctifs-matchmaking.md)
du 21 octobre 2026 : vérification de la clé de l’invité par l’hôte de la même partie et clés AES de 32 octets.
Elle inclut la présence Discord au démarrage et renforce la vérification du lecteur ZIP dans l’application empaquetée.
Validation des sources : 272 tests launcher, contrôle TypeScript, 14 tests de publication et 142 tests multijoueurs sur le VPS.
Le ZIP final a passé l’extraction réelle dans Electron 44.8.0, le chargement du lecteur ZIP empaqueté, les contrôles
de version, de signature et des architectures Intel et Apple Silicon. Le checksum du DMG est valide.
Téléchargements : [DMG universel 1.3.0-arena.3](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.3-2f343a06545b8450.dmg)
et [ZIP universel 1.3.0-arena.3](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.3-e9c76bfce9cd14f5.zip).
Une partie complète sur deux vrais Macs reste à confirmer après le correctif.

La distribution **1.3.0-arena.4 est publiée le 21 octobre 2026**, avec le moteur `2026.10.21.123657-476f25e`.
Elle ajoute l’option **Utiliser les bubble wrap builds**, mémorisée sur ce Mac et appliquée au runtime au prochain
lancement ou à la prochaine préparation. Les deux fichiers fournis sont embarqués ; les paks Fortnite d’origine
restent intacts et désactiver l’option retire le pack du runtime.
Validation : contrôle TypeScript, compilation, 66 tests ciblés launcher et 14 tests de publication réussis.
La suite complète compte 290 réussites et trois échecs boutique reproduits avec le contrôleur précédent sous
Node 22.14.0 ; les 142 tests backend réussissent sur le VPS sous Node 24.22.0, dont les achats en boutique.
Les 17 fichiers JavaScript du service et du lobby correspondent au dépôt ; les services SaturnFN et Caddy sont actifs.
Le ZIP final a passé l’extraction réelle dans Electron 44.8.0, les contrôles d’identité, de signature et des deux
architectures. Les SHA256 des fichiers bubble wrap dans le ZIP et le moteur embarqué ont été vérifiés ; le checksum
du DMG est valide. Le manifeste HTTPS et les réponses `Range` des archives ont été vérifiés après publication.
Téléchargements : [DMG universel 1.3.0-arena.4](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.4-ae760a4d69608a70.dmg)
et [ZIP universel 1.3.0-arena.4](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.4-746ea0bcc33aa702.zip).
Le chargement et le rendu bubble wrap restent à confirmer dans Fortnite, compte tenu du `.sig` fourni décrit plus haut.

Le launcher recherche sa propre mise à jour au démarrage puis toutes les quatre heures,
et télécharge automatiquement le ZIP en arrière-plan. L’alerte propose **Redémarrer et installer** lorsque le ZIP,
le SHA256, la signature ad hoc, l’identité et la version de l’app ont été vérifiés. Le jeu, un hôte ou une opération
de préparation doivent être terminés avant ce redémarrage. Un assistant attend la fermeture du launcher, copie
la nouvelle app sur le même volume, remplace l’ancienne et la relance. L’ancienne app est conservée jusqu’à
l’affichage de la nouvelle fenêtre ; un échec de lancement provoque sa restauration.

Installe l’app dans un dossier Applications accessible en écriture, puis lance-la depuis ce dossier : la mise à
jour refuse une app ouverte depuis le DMG ou App Translocation. Les protections macOS restent actives, et macOS
peut encore demander d’autoriser une nouvelle version non signée par Apple. Les anciennes versions sans cette
fonction doivent installer la version officielle actuelle manuellement une fois ; les suivantes utiliseront ce mécanisme.

Le moteur **2026.10.21.170226-a01014a** est publié le 21 octobre à 19 h 05
(Europe/Zurich), avec le correctif de l’expulsion « Aucune réservation dans le jeu ».
Le service VPS reçoit aussi les opérations natives d’enregistrement, de démarrage,
de maintien et d’arrêt de session. Le launcher reste en version 1.3.0-arena.4 :
quitte Fortnite et relance SaturnFN sur les deux Macs pour télécharger le moteur
avant *Jouer*. Compilation, tests backend et natifs réussis ; le nouvel essai
Fortnite avec deux vrais clients reste à effectuer.

La distribution **1.3.0-arena.5 est publiée le 21 octobre 2026 à 19 h 14
(Europe/Zurich)**. Elle embarque exactement le moteur corrigé
`2026.10.21.170226-a01014a`, avec le correctif des réservations des joueurs.
Validation : 293 tests launcher et 14 tests de publication réussis, contrôle
TypeScript, construction universelle Intel/Apple Silicon, extraction du ZIP final
dans Electron 44.8.0, identité et signature de l’app, chargement du lecteur ZIP
empaqueté et checksum du DMG vérifiés. Le SHA256 du moteur embarqué correspond
à celui du moteur déjà publié.
Téléchargements : [DMG universel 1.3.0-arena.5](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.5-4f3f805b26755d5b.dmg)
et [ZIP universel 1.3.0-arena.5](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.5-ee35fe8ad8bd899d.zip).
Le numéro de version distinct permet aux launchers précédents de proposer
l’installation de cette nouvelle app. Le manifeste HTTPS, les tailles des deux
archives et leurs réponses `Range` HTTP 206 sont vérifiés après publication.

La distribution **1.3.0-arena.6 est publiée le 22 octobre 2026 à 04 h 18
(Europe/Zurich)** avec le moteur `2026.10.22.021607-a01014a`
(SHA256 `85f33ea754d1a0a5d3996230139747210703c889c35337aa9346841acc115457`).
Le moteur précédent arrêtait le host dès son démarrage, dans tous les modes
(« Installing listen server hooks », voir
[le correctif](../docs/correctifs-matchmaking.md#host-arrêté-au-démarrage--installing-listen-server-hooks-)).
Validation : 293 tests launcher, 14 tests de publication, contrôle TypeScript,
extraction du ZIP final dans Electron 44.8.0, et host Duo réservé lancé dans un
vrai client Fortnite sur ce Mac. Après publication, le manifeste HTTPS, le SHA256
du moteur téléchargé et les réponses `Range` HTTP 206 du ZIP et du DMG sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/admission-routing-20261022T021831Z`.
Téléchargements : [DMG universel 1.3.0-arena.6](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.6-f2a7bd76fffcfac9.dmg)
et [ZIP universel 1.3.0-arena.6](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.6-222943e7f0cea34f.zip).

La distribution **1.3.0-arena.7 est publiée le 22 octobre 2026 à 05 h 22
(Europe/Zurich)** avec le moteur `2026.10.22.031630-e2a667d`
(SHA256 `e753d39f6a815d4873727078cc1cedbf4a8e34f02d0dde0af4bea796cdb87e39`).
Elle apporte la nouvelle boutique (tuiles comme en jeu, vraie pièce V-Bucks,
montant manquant affiché), les écrans de connexion et de création de compte
refaits, et les vrais noms des objets envoyés par le VPS depuis 05 h 15.
Validation : 293 tests launcher, contrôle TypeScript, extraction du ZIP final
dans Electron 44.8.0. Après publication, le manifeste HTTPS, le SHA256 du moteur
téléchargé et les réponses `Range` HTTP 206 du ZIP et du DMG sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena7-20261022T031831Z`.
Téléchargements : [DMG universel 1.3.0-arena.7](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.7-045268b1f0abbef9.dmg)
et [ZIP universel 1.3.0-arena.7](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.7-b7c90585f08b012b.zip).

La distribution **1.3.0-arena.8 est publiée le 22 octobre 2026** avec le moteur
`2026.10.22.152042-67a3a7c`
(SHA256 `68ea7644c0be50c6dae8c71ad3b9c6cdcad4e1d2d032caa1bd40260ef8c07cf6`).
Elle distribue l’anti-triche en jeu et le relais des signalements vers le service VPS :
contrôles de déplacement, suspicions de visée, bans de 30 jours et alertes Discord.
Les 17 modules du backend déjà déployé correspondent aux sources ; sa base est en schéma 11.
Validation : 297 tests launcher et 176 tests backend sous Node 24, 41 tests de partie,
tests natifs, 14 tests de publication et contrôle TypeScript. Le ZIP final a passé
l’extraction dans Electron 44.8.0 (identité, ressources, signature et deux architectures),
et le DMG a passé la vérification de son checksum. Après publication, le manifeste HTTPS,
les SHA256 distants et les réponses `Range` HTTP 206 des archives sont vérifiés.
Les détections et l’écran de ban restent à essayer dans une vraie partie.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena8-20261022T152351Z`.
Téléchargements : [DMG universel 1.3.0-arena.8](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.8-4511c6ea60f85788.dmg)
et [ZIP universel 1.3.0-arena.8](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.8-fe0f6c2b581b27c3.zip).

La distribution **1.3.0-arena.9 est publiée le 22 octobre 2026** avec le moteur
`2026.10.22.180015-a21a1c7`
(SHA256 `e41fb5e54823e230a68fbeee2141a933e6c81eb6c77b79a573cc445c24cdf4ec`), dont le code est celui de 1.3.0-arena.8.
Elle distribue la nouvelle apparence du launcher : capsule de navigation en verre, accueil sur la ligne d’eau,
nouvelles pages bibliothèque, téléchargements, paramètres et connexion. La boutique est inchangée.
Validation : 297 tests launcher sous Node 24, contrôle TypeScript, 14 tests de publication et vérification
de la protection du code. Le ZIP final a passé l’extraction dans Electron 44.8.0 (identité, ressources, signature
et deux architectures), et le DMG a passé la vérification de son checksum. Après publication, le manifeste HTTPS
et les réponses `Range` HTTP 206 des archives sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena9-20261022T180231Z`.
Téléchargements : [DMG universel 1.3.0-arena.9](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.9-cc3e600ed3450c48.dmg)
et [ZIP universel 1.3.0-arena.9](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.9-e5b1ceee1284424a.zip).

La version **1.3.0-arena.10** embarque les amis et leur présence dans le launcher,
ainsi que le correctif des fondations dynamiques de la carte. Le backend envoie
le calendrier `WL0` pour l'eau basse de fin de saison 13 : les POI concernés
retrouvent leurs bâtiments et l'île d'échauffement utilise son niveau natif.
Le bot Discord et ses compteurs de joueurs accompagnent cette mise à jour du service.
Le moteur Mac et le launcher universel se construisent sur macOS, puis leurs
archives sont publiées sur le VPS par le script de publication ci-dessus.

La distribution **1.3.0-arena.11 est publiée le 24 octobre 2026** avec le moteur
`2026.10.23.231243-037760b`
(SHA256 `5aaf2f73fc386f5a19e6cccea812a76a04fe5beef54da0316d69dac30c1dff75`).
Le launcher est celui de 1.3.0-arena.10 ; il embarque le moteur qui réplique le monde vers les invités et qui
affiche l'île d'échauffement et les POI d'inondation en détail chez l'hôte (HLOD de fondation relancés).
Le service du VPS et le site étaient déjà à jour (mêmes SHA256 que les sources).
Validation : 299 tests launcher sous Node 24, contrôle TypeScript et 14 tests de publication. Le ZIP final a passé
l'extraction dans Electron 44.8.0 (identité, ressources, signature et deux architectures), et le DMG a passé la
vérification de son checksum. Après publication, le manifeste HTTPS, les SHA256 des trois archives et leurs
réponses `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena10-20261023T231431Z`.
Téléchargements : [DMG universel 1.3.0-arena.11](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.11-1281d3cb446ea1f6.dmg)
et [ZIP universel 1.3.0-arena.11](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.11-7e3c5c086d1e4808.zip).

La distribution **1.3.0-arena.13 est publiée le 25 octobre 2026** avec le moteur
`2026.10.25.191635-df19879`
(SHA256 `f8842c21da1061ddc48bc1f57da8afed42b7f5634a56ee351bae75b17afea0a5`).
Le mode performance devient « graphismes patate » sans limite de FPS, et le jeu accepte les paks non signés (option
papier bulle). Service du VPS inchangé.
Validation : 314 tests launcher et contrôle TypeScript sous Node 24, tests du service, lobby, match et runtime natif.
Le ZIP final a passé l'extraction dans Electron 44.8.0 et le DMG la vérification de son checksum. Après publication,
le manifeste HTTPS, les SHA256 des trois archives et leurs réponses `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena12-20261025T191818Z`.
Téléchargements : [DMG universel 1.3.0-arena.13](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.13-62ee60f24dad8876.dmg)
et [ZIP universel 1.3.0-arena.13](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.13-0900eafd2c42ba19.zip).

La distribution **1.3.0-arena.12 est publiée le 25 octobre 2026** avec le moteur
`2026.10.25.154616-2350672`
(SHA256 `4e43abf1b9ba831da0a0d929683d54733f07a24c6269d1fba5203bb575c11d7a`).
Elle ajoute le mode performance des Réglages (variables du jeu appliquées par l'hôte en console), la barre de niveau
du HUD et les gains d'XP en partie chez l'hôte. Le service du VPS a été déployé juste avant (récompenses d'XP plafonnées
par `fair-play.js`) ; le site était déjà à jour.
Validation : 314 tests launcher et contrôle TypeScript sous Node 24, 185 tests du service, tests lobby, match et
runtime natif. Le ZIP final a passé l'extraction dans Electron 44.8.0 (identité, ressources, signature et deux
architectures), et le DMG a passé la vérification de son checksum. Après publication, le manifeste HTTPS, les SHA256
des trois archives et leurs réponses `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena11-20261025T154734Z`.
Téléchargements : [DMG universel 1.3.0-arena.12](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.12-07ee8a11a36ae321.dmg)
et [ZIP universel 1.3.0-arena.12](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.12-3220a6db2ff428b4.zip).

## Paks du 5 décembre 2026 — fond de lobby de Noël

Le lobby Fortnite affiche le fond d’hiver (`eb52845`) : `z_SaturnLobbyWinter_P.pak` (2 Mo) remplace la texture
`T_BP13_Lobby` du client 13.40. Le pak reconstruit avec `Tools/Lobby/build-lobby-background-pak.js` est identique, octet
pour octet, à celui vérifié en jeu le 4 décembre (SHA256 `60fb372b…`). Le fond d’origine reste dans
`Saved/Lobby/lobby-background-original/`.

C’est le 9e pak du manifeste, publié avec `--ignore-old-launchers` à la demande de l’utilisateur : un launcher resté en
arena.36 affiche désormais « Le manifeste est invalide » et doit être réinstallé à la main depuis le DMG (les versions
arena.35 et antérieures le devaient déjà). Les 8 autres paks ont été retéléchargés, vérifiés par SHA256 et republiés
sans changement ; moteur `2026.12.05.223020-ca0caaa` et launcher `1.3.0-arena.39` inchangés. Publication simulée, puis
publiée ; le manifeste en ligne est identique à la simulation, le SHA256 et le `Range` 206 du nouveau pak sont vérifiés,
et `parseManifest` du launcher arena.39 lit le manifeste (9 paks). Sauvegarde du manifeste précédent :
`/var/backups/saturnfn/cosmetics-lobby-winter-20261205T224021Z/manifest.json`.

## Paks du 6 décembre 2026 — Lucyna Kushinada

La tenue Lucyna Kushinada (`Character_FaithPerch`, source 43.11) sort dans la Série SaturnFN (rareté Épique au
catalogue), avec ses deux styles (avec et sans la veste de David). `z_SaturnCosmetics_P.pak` (`94867c7e…`, construit
sur le pak clair publié `c1f9f977…`) ajoute son registre et ses traductions. `z_SaturnLucynaKushinadaData_P.pak`
(12 Mo, `a619737f…`, clé `A468F730…`) est le 10e pak. Il contient ses 52 paquets, vérifiés en partie sur le client Mac :
morphs de chaussures, rigs physiques des cheveux et de la veste. Le rendu utilise des matériaux 13.40 compatibles.

Les 8 autres paks ont été retéléchargés, vérifiés par SHA256 et republiés sans changement. Moteur `f0b1b7c` et launcher
`1.3.0-arena.39` inchangés. Sur le VPS, la clé est ajoutée à `keys.json` et la fiche à `cosmetic-ports.json`
(sauvegarde `/var/backups/saturnfn/lucyna-20261206T124221Z`). Le service redémarre par `saturnfn-idle-restart`
quand personne ne joue. Publication simulée, puis publiée. SHA256 et `Range` 206 des deux nouveaux paks vérifiés.
Sauvegarde du manifeste : `/var/backups/saturnfn/cosmetics-lucyna-20261206T124234Z/manifest.json`.

## Pak du 7 décembre 2026 — fond de lobby de nuit

Le fond du lobby Fortnite devient la nuit d’hiver avec le sapin doré et le bonhomme de neige. Seul
`z_SaturnLobbyWinter_P.pak` change (`46bc5541…`, avant `60fb372b…`) ; moteur, launcher et 9 autres paks inchangés.
L’image est en 2:1 : `build-lobby-background-pak.js` garde ses proportions et ses côtés débordent hors du cadre 16:9.

Texture décodée depuis le pak et cadrage 16:9 contrôlés ; pas encore vu en jeu. Manifeste HTTPS, SHA256 et `Range` 206
vérifiés. Sauvegarde du manifeste : `/var/backups/saturnfn/cosmetics-lobby-night-20261207T224945Z/manifest.json`.

## Moteur du 14 décembre 2026 — balles de sniper de l’hôte

Moteur `2026.12.14.171622-6a3ae25` (`992fa076…`), construit depuis `main`. Les balles de sniper du joueur qui héberge
une partie Solo/Duo touchent de nouveau joueurs, bots et constructions (`6a3ae25`). L’hôte ne relit plus en boucle les
objets au sol éloignés, les contrôleurs déjà connus et les lunettes déjà réglées (`d2da939`). Le moteur contient aussi
la restauration des réglages Potato avant le saut LateGame (`54c56b1`) et `6c89e8a`. Launcher `1.3.0-arena.46` et
11 paks inchangés. Les serveurs LateGame hosting provider tournaient déjà sur `6a3ae25` depuis 07:47.

Vérifications : `make all player test test-lobby test-multiplayer test-match` et `MatchHostTests` (31) passent. Le tir
au sniper sur un bot et sur un mur a été vérifié en jeu sur un Solo local. Les tirs des invités en Duo et ceux des bots
n’ont pas été testés. Publication simulée puis publiée. Le manifeste, le SHA256 et le `Range` 206 du ZIP en ligne
sont vérifiés. Sauvegarde du manifeste : `/var/backups/saturnfn/engine-d06ad78-20261214T171642Z/manifest.json`.

## Moteur du 14 décembre 2026 (soir) — constructions qui cassent les petits objets

Moteur `2026.12.14.183119-8c3e2c7` (`15589a6d…`), construit depuis `main`. Comme dans le Fortnite d’origine, une
construction posée par un joueur casse les petits objets qu’elle chevauche : bidons de Slurp, tonneaux, et tout objet
marqué `bDestroyOnPlayerBuildingPlacement` (`8c3e2c7`). Les grandes cuves de Slurp, les coffres, les constructions des
joueurs et les objets qui en portent d’autres restent intacts. Le moteur contient aussi les prises de la canne à pêche
(`b15e70a`) et le préchargement des cinq nouveaux équipements LateGame (`e82a92c`, en ligne avant cette version).
Launcher `1.3.0-arena.46` et 11 paks inchangés.

Serveurs LateGame hosting provider : `FortExternalServer` (`24790a4a…`) et la bibliothèque Darling (`7002d868…`, avec le
préchargement de `e82a92c`) installés à 18:32 UTC sans partie en cours, les deux slots redémarrés et de nouveau prêts.
Sauvegarde : `/var/backups/saturnfn/prop-break-8c3e2c7-20261214T1832Z`.

Vérifications : `make all player test test-lobby test-multiplayer test-match` et `MatchHostTests` (31) passent. Pas
testé en jeu. Publication simulée puis publiée. Le manifeste, le SHA256 et le `Range` 206 du ZIP en ligne sont
vérifiés. Sauvegarde du manifeste : `/var/backups/saturnfn/engine-e82a92c-20261214T183124Z/manifest.json`.

## Version 1.3.0-arena.46 — 14 décembre 2026

La mise à jour du launcher et des fichiers du jeu devient obligatoire. Le launcher envoie sa version au serveur
(`X-SaturnFN-Launcher`) et, quand on clique sur Jouer, celle de ses fichiers (`X-SaturnFN-Engine`). Le serveur lit les
versions du manifeste en ligne (`Server/Multiplayer/client-version.js`). Il refuse avec un 426 la connexion, la création
de compte et le lancement de Fortnite à un launcher ou à des fichiers plus anciens. Un launcher qui n’envoie pas sa version
compte comme `1.3.0-arena.45`, donc tous les arena.45 doivent passer en arena.46. Chaque publication suivante bloque
automatiquement la précédente. Les comptes des serveurs de match Linux (`SATURNFN_DEDICATED_HOSTS`) ne sont jamais refusés.
Un Fortnite déjà ouvert n’est pas expulsé.

Build du launcher seul (`build-replay.sh`, `electron-vite build`, `protect`, `electron-builder --mac --universal`, sans
`engine:pack`). `resources/engine.zip` contient le moteur en ligne `2026.12.13.231656-d06ad78` (`65050c23…`), qui n’a pas
changé, de même que les 11 paks. Commits `c745cf9` (fonction) et `4d28a73` (version). Vérifications passées : typecheck,
383 tests vitest, 17 tests de publication, extraction Electron, `hdiutil verify`, fusibles asar, 37 tests serveur. Le
manifeste, le SHA256 et le `Range` 206 du ZIP en ligne ont aussi été vérifiés. Le serveur hosting provider a reçu `server.js` et
`client-version.js` (sauvegarde `/var/backups/saturnfn/version-gate-20261214T000802Z`). Il redémarre quand personne ne
joue. Sauvegarde du manifeste : `/var/backups/saturnfn/launcher-arena45-20261214T001743Z/manifest.json`.

[DMG universel 1.3.0-arena.46](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.46-c96acc2b568f4377.dmg)
et [ZIP universel 1.3.0-arena.46](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.46-cd054c8727ccf336.zip).

## Version 1.3.0-arena.44 — 13 décembre 2026

Le mode spectateur synchronise les PV et le bouclier du joueur suivi. Dans le jeu, **Report Player** transmet le motif sélectionné
et le commentaire facultatif au salon privé de modération. La relecture 2D fournie par l’hôte reste disponible indépendamment de la vidéo.

À chaque lancement, le joueur peut choisir **Autoriser cette session** ou **Jouer sans vidéo**. Sur macOS 12.3 ou plus récent,
l’autorisation macOS d’enregistrer l’écran est aussi nécessaire. Si macOS demande un redémarrage, il faut quitter puis rouvrir le
launcher. Le module universel `GameReplay` utilise ScreenCaptureKit uniquement pour la fenêtre Fortnite liée au processus lancé.
Le serveur déclenche la capture à l’entrée en partie. Elle reste locale et sans son tant que personne ne signale le joueur.
Les fichiers temporaires sont effacés à la prochaine partie ou deux minutes après la fin, une fois les transferts terminés.
Le bouton **Vidéo** dans Discord donne accès à la copie signalée pendant 48 heures. Le lien individuel expire après dix minutes.

Le moteur `2026.12.13.140322-2aae28b` reprend la version joueur `b295b65` avec les changements de spectateur et de télémétrie
du replay. Le serveur utilise le schéma SQLite 18. Le module vidéo est compilé par `npm run dist` avec le SDK macOS et Swift.
Vérifications effectuées sur des images synthétiques, y compris la réunion de deux séquences MP4 et le transfert. La capture
de la fenêtre et la restitution des PV pendant une partie réelle restent à vérifier.

[DMG universel 1.3.0-arena.44](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.44-79a7dac93f506d56.dmg)
et [ZIP universel 1.3.0-arena.44](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.44-30aba4da28fafe43.zip).

## Version 1.3.0-arena.43 — 13 décembre 2026

- LateGame Arena se joue en Solo et en Duo. Le Duo (`Playlist_Showdown_Duos`, équipes de deux) remplace le Trio. Le classement du launcher a un onglet Duo.
- Le launcher annonce `X-SaturnFN-LateGame-Duo`. Les launchers plus anciens qui choisissent Duo reçoivent « Mets à jour le launcher ».
- Moteur 2026.12.13.004346-b295b65, construit sur la branche `release/2026-12-13-lategame-duo` (moteur en ligne 20eda8d + 8bcd04e). Les changements moteur de main encore non testés en jeu (d505721, c7f54e8, d43438f, 4333c71, 3ab9283) n'y sont pas.

Le VPS (schéma 16) et les deux serveurs hosting provider ont été mis à jour avant : ExampleHost1 n'héberge que le Solo et ExampleHost2 que le Duo. Les dix paks sont inchangés. Ont été vérifiés : la typecheck, 379 tests vitest, les 4 cibles make, MatchHostTests, les 17 tests de publication, l'extraction Electron et `hdiutil verify`. Les réponses 206 du manifeste et le SHA-256 du moteur ont aussi été contrôlés. Le premier build avait des `node_modules` en lien symbolique et il manquait le module `pend` dans l'asar. Ce build a été refait avec une vraie copie. Sauvegarde du manifeste : `/var/backups/saturnfn/launcher-arena42-20261213T004713Z/manifest.json`.

[DMG universel 1.3.0-arena.43](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.43-5302a462d03803e3.dmg)
et [ZIP universel 1.3.0-arena.43](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.43-c70c1bfaa64dc2df.zip).

## Moteur 2026.12.12.225501-20eda8d — 12 décembre 2026

Le moteur accepte les liens Lite que le launcher a résolus vers le volume de données lors d’une mise à jour. La destination doit correspondre exactement à celle du lien de la build. Cela corrige le blocage sur `libEOSSDK-Mac-Shipping.dylib` au prochain clic sur *Jouer*. La prochaine compilation du launcher conservera aussi les liens d’origine lors de la copie.

Seul le moteur a changé sur le canal officiel. Le launcher reste en `1.3.0-arena.42`. Le ZIP publié a passé deux préparations consécutives sur une copie reproduisant l’erreur avec les volumes Lite montés. Téléchargement complet, SHA-256 et réponse HTTP 206 vérifiés. Sauvegarde du manifeste dans `/var/backups/saturnfn/lite-20eda8d-20261212T225501Z/manifest.json`.

[ZIP du moteur 2026.12.12.225501-20eda8d](https://saturnfn.invalid/releases/engine-2026.12.12.225501-20eda8d-7958996e467da015.zip), SHA-256 `7958996e467da015827d5bd45a40bfff596b43f334f727a5136028fd6ca35bc7`.

## Moteur 2026.12.12.224302-afc8fe1 — 12 décembre 2026

- Les bots joueurs, les acolytes et les boss tirent par rafales plus courtes et réagissent moins vite. Les bots joueurs visent la dernière position visible. En poursuite, les bots peuvent ouvrir un passage à la pioche dans un mur ennemi.
- Cette version inclut aussi les requins, les pompes à essence, les revêtements d’armes, les correctifs de déplacement avec certaines tenues, la carte, les marqueurs et les matériaux infinis en solo.
- Les hôtes dédiés LateGame passent à une cadence cible de 60 Hz en partie. Le service de matchmaking charge la prise en charge des revêtements à son prochain redémarrage sans joueurs.

Seule la section `engine` du manifeste a changé. Le launcher reste en `1.3.0-arena.42` avec les dix mêmes paks. Sauvegarde du manifeste et des fichiers remplacés sur le serveur dans `/var/backups/saturnfn/game-afc8fe1-20261212T224302Z/`.

Tests Mac, lobby, parties, serveurs Linux et publication réussis. Le launcher compte 378 tests réussis et deux ignorés. Téléchargement HTTPS complet et réponse `Range` 206 vérifiés. L’équilibrage de l’IA reste à valider en partie.

[ZIP du moteur 2026.12.12.224302-afc8fe1](https://saturnfn.invalid/releases/engine-2026.12.12.224302-afc8fe1-eb88d4cf0dddc557.zip), SHA256 `eb88d4cf0dddc55763dfba47ca23fd3ec760185db64152c24ba11ca7ba2750ed`.

## Version 1.3.0-arena.42 — 12 décembre 2026

- La bibliothèque propose l’édition Lite de la 13.40 : sept images disque LZFSE de 46,8 Go au lieu de 104 Go. Le launcher les télécharge depuis `https://saturnfn.invalid/lite/13.40-r2/` avec la session du joueur, ou les importe depuis un dossier, vérifie le SHA-256 de chaque image, les monte en lecture seule pour jouer et peut revenir au build standard.

Version construite depuis `9c07603` sans réemballer le moteur : `resources/engine.zip` reste le moteur en ligne `2026.12.10.212928-f43a98f`. Les dix paks sont inchangés. Le même jour, tout SaturnFN a quitté hosting provider et hosting provider pour un seul serveur hosting provider (`192.0.2.73`) : service des comptes, site, mises à jour, bot Discord, les deux emplacements LateGame et l’origine Lite (`127.0.0.1:8446`, derrière Caddy). Les sept images r2 ont été vérifiées sur le serveur avec les empreintes de `lite-files.ts`. Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena41-20261212T172313Z/manifest.json`.

Contrôle TypeScript, 378 tests du launcher et 17 de publication réussis. Extraction du ZIP, signature et architectures vérifiées dans Electron 44.8.0. Somme de contrôle du DMG vérifiée. Seule la section `launcher` du manifeste a changé. Les deux téléchargements HTTPS ont passé les contrôles SHA256 et `Range` (206). Lite : 401 sans session, 206 avec session, image Compact complète identique via le site.

[DMG universel 1.3.0-arena.42](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.42-8828975b8cd0ebb3.dmg)
et [ZIP universel 1.3.0-arena.42](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.42-5989cd4c30cfa1b7.zip).

## Version 1.3.0-arena.41 — 11 décembre 2026

- Le classement LateGame Arena Solo et Trio affiche le podium, les 100 premiers joueurs et le rang du joueur connecté, même au-delà de la 100e place. Les pseudos et tenues des autres joueurs restent masqués par défaut, sauf s’ils ont activé leur affichage public.
- L’accueil et la bibliothèque s’adaptent à la taille de la fenêtre. Les transitions, les effets de Noël et le défilement ont été revus pour fluidifier le redimensionnement.

Version construite depuis `ade4796`. Sur le VPS, seuls `server.js` et `store.js` du service des comptes ont changé pour ajouter `GET /v1/leaderboard`. Sauvegarde de ces fichiers et du manifeste précédent dans `/var/backups/saturnfn/launcher-arena40-20261211T204938Z/`. Le moteur `2026.12.10.212928-f43a98f`, les dix paks et le serveur de jeu restent inchangés.

Contrôle TypeScript, 372 tests du launcher, 34 du service des comptes et 17 de publication réussis. Extraction du ZIP, signature et architectures vérifiées dans Electron 44.8.0. Somme de contrôle du DMG vérifiée. Le lecteur du launcher arena.40 accepte le manifeste public. Les deux téléchargements HTTPS ont passé les contrôles SHA256 et `Range` (206).

[DMG universel 1.3.0-arena.41](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.41-cfaad3096f361127.dmg)
et [ZIP universel 1.3.0-arena.41](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.41-9679996d05754fa4.zip).

## Version 1.3.0-arena.40 et moteur 2026.12.10.174431-38b7452 — 10 décembre 2026

- Solo et Duo : les véhicules de l’île ne figent plus le jeu pendant le warmup (`37157d5`). `SpawnVehicle` chargeait la
  définition puis le Blueprint de chaque nouveau type de véhicule en bloquant le jeu (0,4 à 2,4 s). L’hôte les fait
  charger en arrière-plan (`LoadAsset`/`LoadAssetClass` de Kismet) et attend qu’ils soient en mémoire, 30 s au plus,
  avant le premier véhicule. Pas encore vu dans une partie : chercher dans `match-host.log` « vehicle definitions on the
  map » puis « streamed in before the first vehicle ».
- Ménage sur le Mac des joueurs (`bea06a4`). Le launcher supprime à son démarrage les ZIP, les launchers extraits et les
  plans laissés par les mises à jour précédentes (environ 750 Mo depuis la 1.2.x), sauf pendant une installation. Le
  moteur supprime les fichiers de l’ancien lobby local (`profiles.json`, `stats.json`, `accounts/`, `cloudstorage/`,
  journal et PID du backend). Il plafonne `client-output.log`, `backend-output.log` et `match-host.log` à 20 Mo (le
  précédent devient `.old`) et ne garde que les 10 dernières sauvegardes de log de Fortnite.

Construit depuis `main` (`38b7452`). Tests : `make test test-lobby test-match test-multiplayer`, `MatchHostTests.js`,
`LobbyLaunchTests.js`, `DedicatedLateGameTests.js`, `LinuxMatchServerTests.js`, contrôle TypeScript, tests du launcher
et de publication. Le ZIP a passé l’extraction dans Electron 44.8.0 et le DMG la vérification de son checksum.
Manifeste HTTPS, SHA256 du moteur et du ZIP téléchargés et `Range` 206 des trois fichiers vérifiés. 10 paks inchangés.
Sauvegarde du manifeste : `/var/backups/saturnfn/launcher-arena39-20261210T174615Z/manifest.json`. Pour décoder un
plantage, utiliser `Binaries/MacPlayer/FortExternalServer` du commit `38b7452`.

Moteur : [ZIP 2026.12.10.174431-38b7452](https://saturnfn.invalid/releases/engine-2026.12.10.174431-38b7452-de025b59f75cb4a0.zip),
SHA256 `de025b59f75cb4a0f477469af16c6ca405718736df3aebef03691912e8fd7648`.
[DMG universel 1.3.0-arena.40](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.40-fc03acb812ccf907.dmg)
et [ZIP universel 1.3.0-arena.40](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.40-fb90059a0fddbeca.zip).

## Moteur 2026.12.06.235327-5b28aa2 — 7 décembre 2026

Construit depuis `main` : le moteur `3f8709e` ci-dessous, plus deux changements laissés de côté jusqu’ici.

- Réanimation des coéquipiers et vans de redéploiement en Duo hébergé sur un Mac (`734563e`).
- Pas et nage des bots entendus selon la distance chez l’hôte (`9f17b45`).

Vérifié avec le paquet exact dans un Duo local avec 6 bots, du warmup à la tempête : 14/14 fonctions serveur, accroche des
vans posée, correctif audio appliqué, aucun plantage. Réanimer un joueur, utiliser un van et le rendu des sons n’ont pas été
essayés. Le serveur Linux LateGame reste sur `3f8709e`, sans `734563e` : un joueur redéployé pourrait être éliminé deux fois,
ce que le calcul des points LateGame refuse.

Tests : `make test test-lobby test-match test-multiplayer`, `DedicatedLateGameTests.js`, `LinuxMatchServerTests.js` et
`MatchHostTests.js`. Manifeste HTTPS, SHA256 du ZIP téléchargé et `Range` 206 vérifiés. Launcher et 10 paks inchangés
(`1.3.0-arena.39`). Sauvegarde du manifeste : `/var/backups/saturnfn/engine-3f8709e-20261207T000044Z`.

Moteur : [ZIP 2026.12.06.235327-5b28aa2](https://saturnfn.invalid/releases/engine-2026.12.06.235327-5b28aa2-60903a46ea16e493.zip),
SHA256 `60903a46ea16e493380e2e9fe0835bdc98a010397f654b4dfba7404424ec85b3`.

## Moteur 2026.12.06.233427-3f8709e — 7 décembre 2026

- Les shaders rencontrés pendant une partie sont sauvegardés au retour au menu, puis préparés au lancement suivant
  (`Tools/Match/MacShaderRecord.h`). Vérifié dans le jeu : le déclencheur, et la relecture du fichier au lancement.
- La carte de l’île se recharge quand la grande carte l’a perdue (`618dfdf`, hôte sur Mac). Non testé en partie.

Déployés en même temps, VPS et serveur Linux (`e4865c1`) : 15 s de warmup LateGame pendant lesquelles de nouveaux joueurs
peuvent rejoindre, attente du dernier joueur qui charge, et nettoyage mémoire repoussé après le largage. Pas encore vus
dans une vraie partie.

Construit depuis la branche `release/2026-12-07-late-joins` : `c34a0e4` + les deux commits ci-dessus. Il ne contient toujours
pas `734563e` ni `9f17b45`. Pour décoder un plantage, utiliser `Binaries/MacPlayer/FortExternalServer` du commit `3f8709e`.

Tests : `make test test-lobby test-match test-multiplayer`, `DedicatedLateGameTests.js`, `LinuxMatchServerTests.js` et
`MatchHostTests.js` sur la branche de release. Manifeste HTTPS, SHA256 du ZIP téléchargé et `Range` 206 vérifiés. Launcher et
10 paks inchangés (`1.3.0-arena.39`). Sauvegardes : `/var/backups/saturnfn/engine-c34a0e4-20261206T234016Z` (manifeste),
`/var/backups/saturnfn/late-joins-20261206T233232Z` (VPS), `~saturn/host-backup-20261207-before-3f8709e` (serveur Linux).

Moteur : [ZIP 2026.12.06.233427-3f8709e](https://saturnfn.invalid/releases/engine-2026.12.06.233427-3f8709e-1d41ca4a2bd77a07.zip),
SHA256 `1d41ca4a2bd77a07c983480aa72fd155ee1962889e81613f3095cb7aee293eff`.

## Moteur 2026.12.06.122925-f0b1b7c — 6 décembre 2026

Les voitures ne roulent plus toutes seules quand le joueur qui héberge en sort en avançant (`25f97b6`). Sur l’hôte, la
voiture est l’autorité : l’accesseur d’entrée du siège (`0x27fc580`) donnait au siège conducteur vide l’état « voiture
vide », celui que la physique applique à une voiture sans conducteur. Sortir avec W enfoncé y écrivait l’accélération à 1,
puis les contrôles étaient retirés et plus rien ne la remettait à 0. La dylib remplace l’accesseur : siège occupé inchangé,
siège vide d’une voiture autorité sans entrée. Non testé en partie (analyse statique du binaire).

Construit depuis la branche `release/2026-12-06-vehicle-exit` : `ca0caaa` + `f0b1b7c` (cherry-pick de `25f97b6`). Il ne
contient toujours pas `734563e` ni les autres changements moteur de `main`. Pour décoder un plantage de ce moteur,
utiliser `Binaries/MacPlayer/FortExternalServer` du commit `f0b1b7c`. Serveur Linux LateGame inchangé (pas de véhicules).

Tests : sur la branche de release, `make test-multiplayer test-lobby test test-match` et les 30 tests de
`MatchHostTests.js`. Publication simulée, puis publiée ; manifeste HTTPS, SHA256 du ZIP téléchargé et `Range` 206
vérifiés. Launcher et 9 paks inchangés (`1.3.0-arena.39`). Sauvegarde du manifeste :
`/var/backups/saturnfn/engine-ca0caaa-20261206T122934Z`.

Moteur : [ZIP 2026.12.06.122925-f0b1b7c](https://saturnfn.invalid/releases/engine-2026.12.06.122925-f0b1b7c-8384a9fcf51ec2e3.zip),
SHA256 `8384a9fcf51ec2e36920182de456ef97b078591c569beb56692b1d829962e579`. Fermer Fortnite puis le relancer depuis le
launcher pour charger ce moteur.

## Moteur 2026.12.05.223020-ca0caaa — 5 décembre 2026

Les lieux de la carte affichent leur nom au lieu de « ??? » (`d47c6f2`). Les comptes SaturnFN n’ont pas d’historique de
découverte et la détection de visite de l’hôte ne se déclenchait jamais : l’hôte marque désormais tous les lieux comme
découverts pour chaque joueur, et efface lui-même les « ??? » de la carte du joueur qui héberge (le client d’un invité le
fait seul à partir des entrées répliquées). Vérifié en partie : 93 lieux révélés, 18 noms affichés sur la carte de l’hôte.

Construit depuis la branche `release/2026-12-05-map-names` : `d1ab50d` + `ca0caaa` (cherry-pick de `d47c6f2`). Il ne
contient pas `734563e` (réanimation en duo et vans de Reboot), jamais lancé en partie. Pour décoder un plantage de ce
moteur, utiliser `Binaries/MacPlayer/FortExternalServer` du commit `ca0caaa`.

Le serveur Linux LateGame a reçu la même release (hôte complet, dylib Darling, `match-server.js`, `host.js`,
`native-config.js`, `lategame-config.js`). Il tournait encore l’hôte du 1er décembre, la dylib du 30 novembre et l’agent du
25 novembre : il reçoit aussi les échanges aux établis (`9fc5711`), `71f6ce8` et la séparation de `lategame-config.js`
(`adb6111`). Préchargement de la carte réussi en 23 s après redémarrage. Sauvegarde :
`~saturn/host-backup-20261205-before-ca0caaa`.

Tests : sur `main`, `make test-multiplayer test-lobby test test-match` et les 30 tests de `MatchHostTests.js` ; sur la
branche de release, `make test test-match`. Publication simulée (seul le moteur change dans le manifeste), puis publiée ;
manifeste HTTPS, SHA256 du ZIP téléchargé et `Range` 206 vérifiés. Launcher et paks inchangés (`1.3.0-arena.39`).
Sauvegarde du manifeste : `/var/backups/saturnfn/engine-adb6111-20261205T223040Z/manifest.json`.

Moteur : [ZIP 2026.12.05.223020-ca0caaa](https://saturnfn.invalid/releases/engine-2026.12.05.223020-ca0caaa-915c78498ca508ed.zip),
SHA256 `915c78498ca508edd37b5f764fdab96edcb528badc293d44a25617df44f168b9`. Fermer Fortnite puis le relancer depuis le
launcher pour charger ce moteur.

## Moteur 2026.12.05.121136-adb6111 — 5 décembre 2026

LateGame Arena se joue uniquement sur les serveurs Linux de SaturnFN : le moteur des joueurs n’en contient plus l’hôte.
`pack-engine.mjs` compile la cible `player` de `Makefile.mac` (sans `FortLateGame.cpp`, sans mode serveur dédié ni
préchargement, sans RTTI, visibilité cachée), la place sous `Binaries/Mac/FortExternalServer` et la strippe entièrement :
il ne reste plus les noms C++ des fonctions de l’hôte (1 069 symboles avant, 31 types `std::` sur la copie mesurée avant
l’ajout de `-fno-rtti`). Le plan et le tableau LateGame (`Tools/Match/lategame-config.js`) restent sur les serveurs. Un
moteur joueur à qui l’on demande d’héberger ou d’observer une LateGame s’arrête avec « LateGame Arena se joue uniquement
sur les serveurs SaturnFN. » ; Solo, Duo, Squads et Arène restent hébergés par le Mac du joueur, avec l’anti-cheat.
Pour décoder un plantage de ce moteur, utiliser `Binaries/MacPlayer/FortExternalServer` du commit `adb6111`.

Ce moteur publie aussi `71f6ce8` : un invité d’un serveur LateGame n’attache plus d’observateur à son jeu (plus de mot de
passe macOS) et la dylib règle sa cadence de mouvements et son ramasse-miettes. La partie VPS était déjà déployée.

Tests : 26 tests de match (dont le binaire joueurs), 118 tests de l’hôte, de LateGame, du serveur Linux et du plan BR, les
tests natifs Mac et les 368 tests du launcher. Publication simulée (seul le moteur change dans le manifeste), puis publiée ;
manifeste HTTPS, SHA256 du ZIP téléchargé et `Range` 206 vérifiés. Launcher et paks inchangés (`1.3.0-arena.39`).
À vérifier dans une vraie LateGame : pas de mot de passe demandé, mouvements fluides, points comptés.

Moteur : [ZIP 2026.12.05.121136-adb6111](https://saturnfn.invalid/releases/engine-2026.12.05.121136-adb6111-b845bc39f9da1b84.zip),
SHA256 `b845bc39f9da1b84e4223126aecd482f7c6a1bcf83d39ccc776b8ded936df847`. Fermer Fortnite puis le relancer depuis le
launcher pour charger ce moteur.

## Version 1.3.0-arena.39 — 4 décembre 2026

SaturnFN passe à son nouveau domaine, `saturnfn.invalid` : le launcher y lit le manifeste, s’y connecte et y renvoie la
présence Discord. Le joueur reste connecté : une session enregistrée sous l’ancienne adresse (`previousServerUrls` dans
`saturnfn.config.json`) est reprise et réenregistrée sous la nouvelle. L’ancien domaine `legacy.saturnfn.invalid` reste
servi à l’identique par le VPS (même site Caddy) pour les launchers jusqu’à arena.38, qui l’ont dans leur configuration ;
ils trouvent cette mise à jour par lui.

Publiée avec le moteur déjà en ligne `2026.12.04.184346-b96c74c`, téléchargé depuis le manifeste et vérifié
(SHA256 `31c4854d…`), et les 8 paks inchangés. Code source `80a21ea` + `1aa5c6f`. Le contrôle TypeScript, les 368 tests
du launcher et les 17 tests de publication ont réussi. Le ZIP a passé l’extraction dans Electron 44.8.0 et le DMG la
vérification de son checksum. Après publication, les liens du moteur et des paks du manifeste ont été passés sur
`saturnfn.invalid` (mêmes fichiers, mêmes SHA256 ; le cache du launcher est indexé par SHA256, rien n’est retéléchargé). Le
manifeste HTTPS (identique sur les deux domaines), les SHA256 de tous les fichiers et leurs réponses `Range` 206 ont été
vérifiés. Sauvegardes : `/var/backups/saturnfn/launcher-arena38-20261204T224440Z/manifest.json` (avant publication) et
`/var/backups/saturnfn/manifest-arena39-avant-liens-cc.json` (avant le changement des liens).

[DMG universel 1.3.0-arena.39](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.39-a4d03e8f6298dbf3.dmg)
et [ZIP universel 1.3.0-arena.39](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.39-b1c578258468df3b.zip).

## Version 1.3.0-arena.38 — 4 décembre 2026

Le launcher prend un air de Noël du 1er décembre au 6 janvier : une guirlande d’ampoules qui scintillent le long du
haut de la fenêtre, de la neige qui tombe derrière le verre et qui se pose sur la barre de jeu et l’image de la saison,
un bonnet sur le logo, des titres en Fraunces, l’or pour la page active et un bouton « Jouer » rouge canneberge. La
neige s’arrête quand la fenêtre est en arrière-plan, disparaît en mode léger et reste immobile si macOS demande de
réduire les animations. « Décor de Noël » (Paramètres › Apparence) coupe tout ; le décor s’en va seul après le 6 janvier.

Publiée avec le moteur déjà en ligne `2026.12.01.193338-2aeea4d` (non reconstruit : aucun fichier hors `Launcher/` n’a
changé depuis arena.37) et les 8 paks inchangés. Code source `efdfe9e` + `f652c6c`. Le contrôle TypeScript, les 367
tests du launcher et les 17 tests de publication ont réussi. Le ZIP a passé l’extraction dans Electron 44.8.0 et le DMG
la vérification de son checksum. Après publication, le manifeste HTTPS, les SHA256 des deux archives et leurs réponses
`Range` 206 ont été vérifiés. Le manifeste précédent est sauvegardé dans
`/var/backups/saturnfn/launcher-arena37-20261203T225856Z/manifest.json`.

[DMG universel 1.3.0-arena.38](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.38-edf18752edda3868.dmg)
et [ZIP universel 1.3.0-arena.38](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.38-a0c344f8318440c3.zip).

## Version 1.3.0-arena.37 — 3 décembre 2026

La mise à jour automatique ne lit plus que l’entrée `launcher` du manifeste (`parseLauncherUpdate`). Jusqu’à arena.36,
le launcher vérifiait tout le manifeste avant de se mettre à jour. Le pak `z_SaturnModernEmotesData_1_P.pak` a donc
bloqué les versions arena.35 et antérieures, qui affichent « Le manifeste est invalide : cosmetics.name » sans pouvoir
ni jouer ni se mettre à jour. Ces joueurs doivent installer le DMG à la main une fois. Désormais, les sections moteur,
build et cosmétiques peuvent changer, et le numéro de schéma augmenter, sans empêcher une mise à jour.

Le manifeste peut lister jusqu’à 64 paks cosmétiques (8 auparavant). arena.36 vérifie encore tout le manifeste :
`publish-release.mjs` refuse donc de dépasser 8 paks sans `--ignore-old-launchers`. Il faut attendre que les joueurs
soient passés en arena.37.

Publiée avec le moteur déjà en ligne `2026.12.01.193338-2aeea4d` (non reconstruit : aucun fichier du moteur n’a changé)
et les 8 paks inchangés. Code source `6089b32` + `1ede362`. Le contrôle TypeScript, les 365 tests du launcher, les
tests de publication, `make test-multiplayer test-lobby test test-match` et MatchHostTests (28/28) ont réussi. Le ZIP a
passé l’extraction dans Electron 44.8.0 et le DMG la vérification de son checksum. Après publication, le manifeste
HTTPS, les SHA256 des deux archives et leurs réponses `Range` 206 ont été vérifiés. L’analyseur d’arena.36 lit le
nouveau manifeste et y voit arena.37. Le manifeste précédent est sauvegardé dans
`/var/backups/saturnfn/launcher-arena36-20261203T222618Z/manifest.json`.

[DMG universel 1.3.0-arena.37](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.37-2d605173990f1f5f.dmg)
et [ZIP universel 1.3.0-arena.37](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.37-07e5c7683aeb14af.zip).

## Version 1.3.0-arena.35 — 23 novembre 2026

La barre latérale regroupe le logo et les quatre boutons en haut à gauche. La page active est indiquée en bleu et les
infobulles sont visibles au clavier. La version est publiée sur le canal officiel avec le moteur
`2026.11.22.224114-457214f`. Le code source est sur `main` (`b8d996d`).

Le contrôle TypeScript, les 361 tests du launcher, l’extraction du ZIP dans Electron 44.8.0 et la vérification du DMG
ont réussi. Le manifeste HTTPS, les empreintes SHA256 des deux archives et les réponses `Range` 206 ont été vérifiés.
Le manifeste précédent est sauvegardé dans `/var/backups/saturnfn/launcher-arena34-20261123T183922Z.gj9JhX/manifest.json`.

[DMG universel 1.3.0-arena.35](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.35-841d2faad5918553.dmg)
et [ZIP universel 1.3.0-arena.35](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.35-7c5e5c7e138f9585.zip).

## Version 1.3.0-arena.34 — 22 novembre 2026

Distribution publiée avec le moteur `2026.11.22.224114-457214f` ; code source `32fb76f` + `457214f` poussé sur `main`.
**Nouvelle interface « Tide »**, développée dans `LauncherBetaTide/` : rail d’icônes, fond teinté par l’image de chaque
page, barre de jeu flottante (tenue et état de Fortnite ; options de Fortnite, les quatre réglages du prochain lancement
et amis), amis dans un panneau latéral, boutique en grille de pochettes. **Jouer** est sur l’accueil et dans la
bibliothèque ; la barre n’a plus de bouton Jouer ni d’écran de lancement. L’ancienne interface est retirée, la logique
(`lib/`) et le processus principal sont inchangés. Le moteur reprend aussi `ed80c77` (retrait d’un détour de code sans
threads suspendus, pensé pour le serveur Linux) et la documentation `98a2fe5`.

Validation : `make -f Makefile.mac test-multiplayer test-lobby test test-match`, `Tests/MatchHostTests.js` (28/28),
typecheck et les 361 tests du launcher réussis, dont les tests d’interface portés sur les nouveaux écrans (verrou de
connexion, carte de mise à jour, noms de la boutique). Fenêtre Electron réelle ouverte avec des données vierges : écran de
connexion, police, icônes et boutons de fenêtre vérifiés ; pages connectées vérifiées dans l’aperçu de démonstration.
Le ZIP universel passe l’extraction dans Electron 44.8.0, le DMG passe `hdiutil verify`, les fusibles ASAR sont actifs.
Manifeste publié atomiquement, empreintes du launcher et du moteur et réponses `Range` 206 vérifiées ; paks cosmétiques
inchangés. Pas encore vérifié avec un compte connecté dans l’app installée. Sauvegarde du manifeste précédent :
`/var/backups/saturnfn/launcher-arena33-20261122T224320Z`.
Téléchargements : [DMG universel 1.3.0-arena.34](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.34-22529f0431cd0149.dmg)
et [ZIP universel 1.3.0-arena.34](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.34-4002ede6a8486504.zip).

## Version 1.3.0-arena.33 — 22 novembre 2026

Distribution publiée avec le moteur `2026.11.22.182642-be5caa7` ; code source `21571ad` + `47b4940` + `be5caa7` poussé
sur `main`. **UDP direct vers le serveur Linux** : dans une partie LateGame Arena, le launcher d'un invité envoie les
paquets du jeu directement au serveur, en UDP, au lieu de les faire passer deux fois par TCP via le VPS. Le relais du VPS
reste ouvert comme secours : sans réponse du serveur depuis 5 s, ou sur un réseau qui bloque l'UDP, le launcher repasse
par lui. Contient aussi la limite de 100 invités par relais (`4deb25d`).

Le VPS (`matchmaking.js`, marque `relay.direct` des invités d'un serveur Linux) et l'agent du serveur Linux (port UDP 7790
ouvert) ont été déployés juste avant ; sauvegarde du service : `/var/backups/saturnfn/direct-udp-20261122-182053`.

Validation : `make -f Makefile.mac test-multiplayer test-lobby test test-match`, `Tests/MatchHostTests.js`, typecheck et
les 363 tests du launcher réussis, dont deux tests de bout en bout launcher invité + agent Linux + relais du VPS. Un test
UDP depuis un Mac en France vers le port 7790 du serveur donne 300 paquets sur 300 reçus, médiane 16 ms. Le ZIP
universel passe l'extraction dans Electron 44.8.0 et le DMG passe `hdiutil verify`. Manifeste publié atomiquement,
empreinte du moteur et réponse `Range` 206 vérifiées ; paks cosmétiques inchangés. Pas encore vérifié dans une vraie
partie. Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena32-20261122T183002Z`.
Téléchargements : [DMG universel 1.3.0-arena.33](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.33-28afa7b5592c8300.dmg)
et [ZIP universel 1.3.0-arena.33](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.33-b80db16b8c2a4068.zip).

## Moteur 2026.11.16.181514-41b1b15 — 16 novembre 2026

Les connexions à l’hôte sont durcies : écoute du jeu limitée à la boucle locale en ligne, destinations des invités
limitées à leur relais local, refus du démarrage si la protection native manque, vérification des sessions révoquées,
limites des trames WebSocket et du trafic agrégé reçu par l’hôte, et traitement des requêtes malformées.

Les trois modules modifiés du service sont déployés sur le VPS. Les 357 tests serveur/relais ont réussi sur le VPS
avant installation, ainsi que les 62 tests de lancement, 29 tests du launcher, 15 tests de publication et les tests
natifs Mac en local. Les empreintes installées, les refus d’accès anonymes, le manifeste HTTPS, le SHA256 du moteur
téléchargé et les réponses `Range` HTTP 206 sont vérifiés. Le launcher reste en `1.3.0-arena.31`.

Moteur : [ZIP 2026.11.16.181514-41b1b15](https://saturnfn.invalid/releases/engine-2026.11.16.181514-41b1b15-1fde6cb9031499a5.zip),
SHA256 `1fde6cb9031499a5972b22b9b748d8d48f228abce6d07212ec52e3c7b9edc6c8`.
Sauvegarde de la base, de l’ancien code et du manifeste :
`/var/backups/saturnfn/host-security-20261116T181848Z-41b1b15`.
Fermer Fortnite, mettre à jour le moteur puis relancer le jeu. Une vraie partie entre deux Macs reste à valider ;
voir [l’audit et ses limites](../docs/securite-connexion-hote.md).

## Moteur 2026.11.15.141257-4754b62 — 15 novembre 2026

Les quatre tournois hebdomadaires et leurs affiches sont déployés sur le VPS : Platform Cash Cup le mercredi,
Contender’s Cash Cup le jeudi, Friday Nite Fortnite le vendredi et Hype Nite le samedi. Les sessions restent à
17 h–20 h UTC et passent à la semaine suivante à leur fin. Chaque tournoi possède sa propre adresse d'image
pour remplacer l'ancienne affiche dans le cache du jeu.

Le moteur transmet aussi les mises à jour des objectifs au gestionnaire des quêtes du joueur hôte et lui demande
de rafraîchir la liste du HUD. L'affichage des quêtes reste à vérifier visuellement dans une partie.

Validation : compilation et signatures Mac, tests natifs, 338 tests du service et 43 tests du lobby réussis.
Service redémarré sans joueur connecté ni partie active ; noms, jours et SHA256 des quatre images vérifiés en
HTTPS. Publication atomique du moteur, manifeste HTTPS, réponse `Range` HTTP 206 et SHA256 du ZIP téléchargé
vérifiés. Le launcher reste en 1.3.0-arena.31 et les paks cosmétiques sont conservés.
Sauvegarde du lobby, de la base et du manifeste précédent :
`/var/backups/saturnfn/tournaments-20261115T141426Z-4754b62`.
SHA256 moteur : `d91b6803a0fd17622d2cd0bf4112782aa3835177332d1dfc83bc9976d0d30eb6`.
Fermer Fortnite puis le relancer depuis SaturnFN pour charger ce moteur.

## Moteur 2026.11.15.131343-6dd6813 — 15 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.31 et les paks cosmétiques ne changent pas.
**Démarrage plus rapide** : Metal lisait les 38 bibliothèques de shaders (3 Go) fonction par fonction, parce que le
client 13.40 se déclare compilé avec le SDK macOS 10.15. Ça prenait 55 à 60 s à chaque lancement. La copie d'exécution
du client se déclare maintenant SDK 13 : même code, même UUID, signée ad hoc hors du bundle. Le `_CodeSignature`
de la build n'est jamais réécrit. Si la signature échoue, ou avec `SATURNFN_ORIGINAL_EXECUTABLE=1`, le client
d'origine est utilisé. Une build posée sur un autre disque que le dossier utilisateur (disque USB, ExFAT) voit ses
`.metallib` copiés une fois dans `~/Library/Caches/SaturnFN/MetalLibraries` ; `SATURNFN_METAL_IN_PLACE=1` les laisse
sur la build (`6dd6813`).

Testé : tous les tests d'avant publication passent. Sur un M1 8 Go, du lancement à l'écran de choix du mode :
97 s → 40 s. Une partie solo avec 4 bots démarre et s'affiche normalement (114 FPS à l'échauffement). Pas encore
vérifié en duo, en LateGame ni en Arène.
SHA256 `c92d5f6f3bae56be70fb51b984730b760ef229c933e9a041fb16cf99bc75f312`. Manifeste HTTPS, SHA256 et réponse
`Range` HTTP 206 vérifiés. Sauvegarde du manifeste : `/var/backups/saturnfn/engine-7d47b5a-20261115T131352Z`.

## Moteur 2026.11.14.172618-2b79cdc — 14 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.30 et les paks cosmétiques ne changent pas.
**Le VPS décide du hasard des parties Solo, Duo et Squads** : graine du loot et des bots (apparence, atterrissage,
comportement), nombre de bots, centres des 10 cercles de tempête et trajet du bus. L'hôte applique ce plan
(`br-plan.txt`) au bus et à la tempête du jeu ; un centre trop loin est ramené dans le vrai cercle (`2b79cdc`). Le
service du VPS a été déployé juste avant (`br-plan.js`, `matchmaking.js`, `fair-play.js` ; anciens fichiers dans
`/var/backups/saturnfn/br-plan-20261114T172600Z`, service redémarré sans joueur en partie).

Testé : tous les tests d'avant publication passent ; deux parties Solo sur ce Mac (bus replacé sur la ligne du plan,
phases 1 et 2 de la tempête sur les centres du plan). Pas encore vérifié : phases suivantes, partie lancée par le VPS,
plusieurs Macs. SHA256 `d53eeb9a373160d44957d51970bdc5c48de66850d55acd028054478dedabcb56`. Manifeste HTTPS, SHA256
et réponse `Range` HTTP 206 vérifiés. Sauvegarde du manifeste : `/var/backups/saturnfn/engine-29b8062-20261114T172643Z`.

## Version 1.3.0-arena.31 — 14 novembre 2026

Distribution publiée avec le moteur `2026.11.14.200656-a0c6350` ; code source `8c7c6f0` + `a0c6350` poussé sur `main`.
**Défis du jour et défis en partie** : le lobby donne trois défis du jour (un nouveau par jour UTC, un changement par
jour) et le hotfix affiche leur liste ; l’hôte reçoit les défis actifs de son joueur (`--player-quests`), les compte en
partie (éliminations par arme, rareté et distance, coffres, caisses de munitions, récolte, cercles de tempête), affiche
« défi terminé » par un événement d’XP de défi et envoie ses compteurs (`FORT_LOBBY_EVENT quests`), que ce launcher
relaie au VPS. Le VPS plafonne les compteurs (`fair-play.js`), fait avancer les défis et donne leur XP.
Le VPS a été mis à jour juste avant (fair-play, matchmaking, lobby profiles/season/quests, quest-rules.json, hotfix ;
sauvegarde `/var/backups/saturnfn/daily-quests-20261114T200626Z`), service redémarré sans partie en cours.

Validation : `make -f Makefile.mac test-multiplayer test-lobby test test-match`, `Tests/MatchHostTests.js`,
typecheck et les 361 tests du launcher réussis ; aucun test en jeu (à la demande). Le ZIP universel passe
l’extraction dans Electron 44.8.0 et le DMG passe `hdiutil verify`. Manifeste publié atomiquement, empreinte du
moteur et réponse `Range` 206 vérifiées. Paks cosmétiques inchangés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena30-20261114T200911Z`.
Téléchargements : [DMG universel 1.3.0-arena.31](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.31-f37dfd60d2509211.dmg)
et [ZIP universel 1.3.0-arena.31](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.31-86b3987bbb335cba.zip).

## Version 1.3.0-arena.30 — 14 novembre 2026

Distribution publiée avec le moteur `2026.11.14.114807-29b8062` (même code de jeu que `c374b12`) ; code source
`2487b40` + `29b8062` poussé sur `main`. La page **Téléchargements** disparaît : la **Bibliothèque** gère déjà
la progression, la pause, l’arrêt et la reprise. Le bouton **Installer** de l’accueil ouvre la Bibliothèque, et le
point de téléchargement en cours s’affiche sur son icône. Le menu du profil perd **Gérer mon compte** et garde le
nom, l’identifiant et **Se déconnecter**.

Validation : `make -f Makefile.mac test-multiplayer test-lobby test test-match`, `Tests/MatchHostTests.js` (27),
typecheck et les 360 tests du launcher réussis ; interface vérifiée dans l’aperçu connecté. Le ZIP universel passe
l’extraction dans Electron 44.8.0 et le DMG passe `hdiutil verify`. Manifeste publié atomiquement, empreinte du
moteur et réponses `Range` 206 vérifiées. Paks cosmétiques inchangés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena29-20261114T114947Z`.
Téléchargements : [DMG universel 1.3.0-arena.30](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.30-880c69ac8e87db95.dmg)
et [ZIP universel 1.3.0-arena.30](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.30-9be4557eee2adb08.zip).

## Moteur 2026.11.14.113914-c374b12 — 14 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.29 et les paks cosmétiques ne changent pas.
**Invités fluides chez l'hôte** : l'hôte voyait les emotes des invités au ralenti et leur marche par à-coups. Il
n'avance l'animation d'un invité qu'au rythme de ses mouvements, et le budget d'animation de Fortnite en jetait une
partie ; les invités en sont maintenant retirés chez l'hôte. **Mode Performance** : le budget d'animation reste celui
de Fortnite (1,5 ms au lieu de 1,0 ms), les autres joueurs sautent moins d'images. **Départ LateGame** : plus de scan
des spawners d'IA, et le journal de l'hôte détaille le gel du départ (`c374b12`).

Testé : tous les tests d'avant publication passent ; une partie LateGame solo sur ce Mac (budget 1,5 ms dans le log
client, départ mesuré : `StartMatch` natif 337 ms, largage 288 ms). Pas encore vérifié avec de vrais invités.
SHA256 `0f7fb6cb516ba4b0b96e41bc8b1a6ade17ac87091e9cba1fa24d579d6a862815`. Manifeste HTTPS, SHA256 et réponse
`Range` HTTP 206 vérifiés. Sauvegarde du manifeste : `/var/backups/saturnfn/engine-b16b2f7-20261114T113928Z`.

## Cosmétiques et serveur du 13 novembre 2026 — couleurs des super-héros

Les super-héros de la saison 14 s’enregistrent dans le casier et leurs couleurs se changent (`8463529`). Le client
13.40 refusait de sauvegarder une tenue dont un canal de style n’avait pas d’entrée lisible dans le profil : le lobby
envoie maintenant chaque canal de couleur sous la forme `RichColor.<couleur>`, et le port retire le canal autocollant
caché qu’aucun profil ne peut valider. En partie, les couleurs choisies ne sont pas encore appliquées par l’hôte
(couleurs par défaut). Le bot Discord répond aussi aux questions sur les modes, les nouvelles tenues, leurs
couleurs, les manettes et les FPS.

Pak chiffré republié : `z_SaturnCosmeticsData_P.pak` 532 624 352 octets (`6c978532…`), soit environ 530 Mo à
retélécharger une fois par joueur ; `z_SaturnCosmetics_P.pak` inchangé (`6f3a86f9…`). Manifeste, empreinte et
réponses `Range` vérifiés en HTTPS ; sauvegarde du manifeste `/var/backups/saturnfn/cosmetic-09e8d056-20261113T185836Z`.
Service déployé (lobby, catalogue `cosmetic-ports.json` des 10 super-héros, config de match, FAQ du bot), sauvegarde
`/var/backups/saturnfn/superhero-colors-20261113T185955Z` ; `saturnfn` et `saturnfn-discord` redémarrés à la
demande de l’utilisateur pendant une partie. Non vérifié en jeu.

## Moteur 2026.11.14.001357-804b6f4 et service — 14 novembre 2026

Mise à jour du moteur et du service, le launcher reste en 1.3.0-arena.28 et les paks cosmétiques ne changent pas.
**Niveaux et passe de combat** : les niveaux suivent la vraie courbe de la saison 13 (niveau 1 à 100, 7 570 000 XP)
et chaque palier donne ses récompenses gratuites et payantes (73 cosmétiques, 1 500 V-Bucks au total). Tout le
monde repart au niveau 1 avec le palier 1. **L'XP ne se perd plus** : le VPS crédite chaque joueur en quittant sa
partie (3 000 XP par minute jouée jusqu'à 25 min, 7 500 par élimination, 40 000 par victoire, XP des médailles),
dans tous les modes, hôte comme invité ; avant, seul l'hôte d'une partie normale gagnait de l'XP.
**Bannière LateGame Arène Solo** « Thanks for playing Project Saturn » au début de chaque partie, dessinée par le
moteur (widgets UMG créés à la volée). Les modes s'appellent ARÈNE, LATEGAME ARÈNE SOLO et LATEGAME ARÈNE TRIO, et la
tuile de l'Arène a un nouveau fond (`804b6f4`).

Testé : tous les tests d'avant publication passent ; la bannière vue dans une vraie partie LateGame sur ce Mac ;
chargement des 16 profils réels sur une copie de la base du VPS avant installation. Le passe de combat et la barre
de niveau ne sont pas encore vérifiés après une vraie partie en ligne.
SHA256 `ec60485d37b609280b113ad94110619c5f8ead399bdb345d806d23f4d07ca9ab`. Manifeste HTTPS, SHA256 et réponse
`Range` HTTP 206 vérifiés. Sauvegarde du manifeste : `/var/backups/saturnfn/engine-ac3bf56-20261114T001540Z`.
Service installé à la main (fichiers changés seulement, aucun joueur connecté) ; sauvegarde des anciens fichiers et
de la base `/var/backups/saturnfn/levels-battlepass-20261114T001515Z`.

## Moteur 2026.11.13.185405-ac3bf56 — 13 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.28 et les paks cosmétiques ne changent pas.
**Les constructions ne se superposent plus** (signalé en LateGame Arena : deux pièces au même endroit). Le jeu Mac
n'a pas la vérification serveur de la grille de construction : l'hôte posait chaque pièce demandée, et seul l'aperçu
du joueur vérifiait la case, dans sa propre copie du monde. Un invité qui n'avait pas encore reçu une pièce, ou deux
joueurs construisant au même moment, posaient donc une seconde pièce sur la même case. L'hôte demande maintenant à la
grille du jeu (`CanAddBuildingActorClassToGrid`) si la case est occupée et refuse alors la pièce (`ac3bf56`).

Testé : tous les tests d'avant publication passent ; dans une vraie partie, le probe `test-building-overlap` posait
deux murs au même endroit avant le correctif et un seul après. Pas encore vérifié dans une partie à deux Macs.
SHA256 `de3a89d9d4c48dd9a4f56f75c184dd26070c0a9d01a69cf00798f7ac6ef7df2f`. Après publication, le manifeste HTTPS,
le SHA256 de l'archive et sa réponse `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/engine-f160777-20261113T185418Z`.

## Version 1.3.0-arena.29 — 14 novembre 2026

Distribution publiée avec le moteur `2026.11.14.004100-b16b2f7` ; code source `b16b2f7` poussé sur `main`.
L’onglet **Bibliothèque** est refait : une grande carte du jeu (état, bouton Jouer, progression de l’installation),
puis, si le jeu manque, deux choix clairs — **Télécharger le jeu** (taille et place libre affichées) ou **J’ai déjà
le jeu** — et les informations du build. **Télécharger** fonctionne désormais sans archive dans le manifeste : le
launcher récupère `13.40-CL-14190742-Mac.zip` (52 Go) depuis l’API publique FortForge (`src/main/fortforge.ts`,
liens limités à `fortforge.co.uk` en HTTPS). FortForge ne publie pas d’empreinte : la taille est contrôlée et le
dossier extrait passe la vérification habituelle (44 paks, UUID de l’exécutable).

Validation : `make -f Makefile.mac test-multiplayer test-lobby test test-match`, `Tests/MatchHostTests.js` (27) et
les 361 tests du launcher réussis (le test de partie serveur attend maintenant les 100 V-Bucks du passe de combat).
Le ZIP universel passe l’extraction dans Electron 44.8.0 et le DMG passe `hdiutil verify` ; API FortForge vérifiée
en direct, téléchargement complet de 52 Go non testé. Manifeste publié atomiquement, empreinte du moteur et réponses
`Range` vérifiées. Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena28-20261114T004253Z`.
Téléchargements : [DMG universel 1.3.0-arena.29](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.29-739f144870e76354.dmg)
et [ZIP universel 1.3.0-arena.29](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.29-cc1ee306a67d3a7f.zip).

## Version 1.3.0-arena.28 — 13 novembre 2026

Distribution publiée avec le moteur `2026.11.12.235237-f160777` ; code source `f160777` poussé sur `main`.
Le launcher garde les paks cosmétiques du serveur entre les sessions (`cosmetic-cache`, par empreinte SHA-256) : il
ne les retélécharge que s'ils manquent ou sont abîmés. Le moteur apporte les correctifs de performance LateGame
(`7eeee49`, `docs/lategame-performance.md`) : objets du loadout préchargés, passage en spectateur sans attente, mises à
jour de session MCP acceptées par le VPS (service déployé avant, sauvegarde
`/var/backups/saturnfn/perf-sessions-20261112T235116Z`).

Nouveaux cosmétiques publiés le même soir : 47 tenues portées du 17.40 (dont Lara Croft, T-800 et les dix superhéros
de la saison 14, en version de base) en deux paks, `z_SaturnCosmetics_P.pak` (30 388 656 octets, `6f3a86f9…`) et le
contenu chiffré `z_SaturnCosmeticsData_P.pak` (532 624 368 octets, `09e8d056…`), soit 563 Mo téléchargés une fois
par joueur. La clé du second est servie par le keychain du VPS (`/opt/saturnfn/keys.json`, sauvegarde
`/var/backups/saturnfn/keys-*.json`) ; le catalogue `cosmetic-ports.json` compte 59 entrées (sauvegarde
`/var/backups/saturnfn/skins-catalog-20261113T002323Z`).

Validation : `make -f Makefile.mac test-multiplayer test-lobby test test-match`, `Tests/MatchHostTests.js` (27),
les 355 tests du launcher et les 166 de l'outil de portage réussis ; Lara Croft vérifiée en partie. Manifeste publié
atomiquement, réponses `Range` vérifiées. Sauvegardes du manifeste : `/var/backups/saturnfn/engine-21274e7-20261112T235135Z`,
`/var/backups/saturnfn/launcher-arena27-20261112T235503Z`, `/var/backups/saturnfn/cosmetic-feb834a5-20261113T001830Z`.
Téléchargements : [DMG universel 1.3.0-arena.28](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.28-3e12ed0d6b8c80a7.dmg)
et [ZIP universel 1.3.0-arena.28](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.28-aa36521f3ded9c87.zip).

## Version 1.3.0-arena.27 — 11 novembre 2026

Distribution publiée avec le moteur `2026.11.11.003321-781e18e` ; code source `781e18e` poussé sur `main`.
L’onglet **Paramètres** est refait : une carte du compte et quatre onglets (Fortnite, Launcher, Apparence,
Installation), un seul affiché à la fois, chaque titre posé sur la ligne d’eau. Les réglages qui agissent sur le jeu
sont regroupés dans **Fortnite** (Construction, Graphismes, Inventaire) ; un bandeau indique quand Fortnite est ouvert
et que ces réglages sont verrouillés. **Bubble wrap builds** passe d’Installation à Construction.

Nouvelle option **Désactiver la pré-édition** (Paramètres → Fortnite → Construction), désactivée par défaut,
mémorisée et appliquée au prochain lancement de Fortnite : en mode construction, la touche Éditer ne modifie plus
l’aperçu avant de le poser ; les constructions déjà posées s’éditent normalement. Le module natif refuse le début
d’édition du contrôleur (`0x39bf9d0`) quand sa cible est l’aperçu de construction. Aucun test ni validation en jeu
n’a été effectué pour ce changement.

La boutique du launcher ne propose plus l’ancienne vitrine `BRSeasonStorefront` (Renegade Raider, Aerial Assault
Trooper, Raider’s Revenge, Aerial Assault One) que le jeu n’affiche pas ; ces offres ne sont plus achetables. Correctif
serveur déployé sur le VPS le 11 novembre (sauvegarde `/var/backups/saturnfn/shop-storefronts-20261111T003141Z`).

Validation : compilations native et TypeScript, `make -f Makefile.mac test-multiplayer test-lobby test test-match`,
`Tests/MatchHostTests.js` et les 353 tests du launcher réussis. Le ZIP universel passe l’extraction dans Electron 44.8.0
(ressources, identité, signature et architectures) et le DMG passe `hdiutil verify`. Manifeste publié atomiquement ;
HTTPS, empreinte du moteur et réponses `Range` vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena26-20261111T003524Z`.
Téléchargements : [DMG universel 1.3.0-arena.27](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.27-70caff5048af8259.dmg)
et [ZIP universel 1.3.0-arena.27](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.27-a44b916d6c07b1c8.zip).

## Version 1.3.0-arena.26 — 10 novembre 2026

Simplifie les emplacements préférés dans **Paramètres → Fortnite** : ils utilisent le même groupe, la même
présentation et les mêmes contrôles que les autres réglages. Le slogan, les illustrations et le pied de page
répétitif sont supprimés. Les cinq catégories restent configurables dans une grille adaptée à la largeur disponible.
Le moteur embarqué reste `2026.11.10.163455-cb63425`.

Validation : TypeScript et build réussis, interactions et affichage FR/EN vérifiés dans l’aperçu de test,
15 tests de publication réussis. Le ZIP universel passe l’extraction dans Electron 44.8.0 (ressources,
identité, signature et architectures Intel/Apple Silicon) et le DMG passe `hdiutil verify`.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena26-VZFFnxPO`.
Téléchargements : [DMG universel 1.3.0-arena.26](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.26-1252c6cc0851c985.dmg)
et [ZIP universel 1.3.0-arena.26](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.26-f21602e5bca52c4f.zip).

## Version 1.3.0-arena.25 — 10 novembre 2026

Distribution publiée avec le moteur `2026.11.10.163455-cb63425` ; code source `cb63425` poussé sur `main`.
Dans **Paramètres → Fortnite**, les **emplacements d’inventaire préférés** permettent de choisir une catégorie pour
chacune des cinq cases : libre, fusil d’assaut, pompe, PM, précision, pistolet, explosifs, soins/boucliers ou utilitaires.
Le tri est désactivé par défaut ; la disposition proposée est **AR, pompe, PM, utilitaires, soins**. L’activation et
les cinq choix sont mémorisés entre les redémarrages et s’appliquent au prochain lancement de Fortnite.

Le module natif range l’équipement de départ et les objets ramassés, chez l’hôte comme chez les invités selon leurs
propres préférences. Les déplacements manuels restent conservés entre deux ramassages. Une catégorie peut être
attribuée à plusieurs cases ; « Libre » laisse la case non réservée. Si un objet occupe plusieurs cases, la barre
conserve son rangement d’origine. Aucun test ni validation en jeu n’a été effectué pour ce changement.

Compilations native et TypeScript et génération des ZIP/DMG universels réussies. Le manifeste a été publié
atomiquement ; les accès HTTPS et les réponses `Range` des archives ont été vérifiés.
Téléchargements : [DMG universel 1.3.0-arena.25](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.25-11a3eaf27429c052.dmg)
et [ZIP universel 1.3.0-arena.25](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.25-9ee906611b094aa6.zip).

## Version 1.3.0-arena.24 — 10 novembre 2026

Distribution publiée avec le moteur `2026.11.09.233511-e1d9394` ; code source `e1d9394` poussé sur `main`.
Dans **Paramètres → Fortnite**, **Reset on Release** est désactivé par défaut et son choix est mémorisé entre les
redémarrages du launcher. Il se règle lorsque Fortnite est fermé et s’applique au prochain lancement du jeu.
Le module natif confirme uniquement les resets au relâchement de leur commande, pour les murs, sols, escaliers et
toits. Les éditions normales et le réglage Edit on Release d’origine conservent leur comportement. Désactiver
l’option rétablit le reset de Fortnite 13.40. Aucun test ni validation en jeu n’a été effectué pour ce changement.

Compilation native et génération des ZIP/DMG universels réussies. Le manifeste a été publié atomiquement ;
les accès HTTPS et les réponses `Range` des archives ont été vérifiés.
Les services SaturnFN, bot et Caddy ont été redémarrés et sont opérationnels.
Téléchargements : [DMG universel 1.3.0-arena.24](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.24-77bf8569b2e43c0a.dmg)
et [ZIP universel 1.3.0-arena.24](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.24-56674aa8c8dd6b03.zip).

## Moteur 2026.11.08.230046-e58523c — 9 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.23. **Moins de chutes de FPS en LateGame Arena**, d'après
les parties du 8 novembre au soir :

- Fortnite effaçait à chaque lancement le cache des shaders Metal compilés par macOS : chaque partie recompilait ses
  shaders en plein jeu (gels de 0,5 à 1,1 s). Le jeu démarre maintenant avec `-skippsoclear` et garde ce cache.
- LateGame ne fait plus apparaître les 637 véhicules de la carte : pendant tout le warmup, ils causaient des gels de
  0,3 à 3 s, et le départ les attendait (environ 90 s sur l'île).
- Arène et LateGame n'ont aucun bot : le comportement des bots ne tourne plus (70 à 180 ms bloqués chaque minute).
- En LateGame, le jeu ne ramasse plus ses objets inutiles (GC) qu'une fois toutes les 10 minutes, chez l'hôte et chez
  les invités : le GC en plein combat gelait l'hôte de 0,9 à 3,8 s. Les autres modes gardent leur intervalle.

Ce moteur publie aussi les correctifs déjà poussés depuis le précédent : l'hôte peut sauter d'une tyrolienne, les
traceurs ne partent plus en arrière en tir automatique, les pièges ne prennent plus une des cinq places du sac, et les
binaires tournent sur macOS 12 et plus (recompilés de zéro pour cette publication).

Testé : tous les tests d'avant publication passent. Dans le jeu, seul le cache Metal a été vérifié (gardé au
relancement, précompilation au démarrage de 7 s à 2 s) ; le reste est à confirmer dans une vraie partie : le journal de
l'hôte écrit `Garbage collection every 600 s in this match` et plus aucun `Processed original spawners`.
SHA256 `8db48f70092d770b3ac69ac11cbf49835bfb658e5e2ebcdef9168286fa20c1b8`. Après publication, le manifeste HTTPS,
le SHA256 de l'archive et sa réponse `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/engine-919d959-20261108T230137Z`.

## Moteur 2026.11.08.170340-919d959 — 8 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.23. **Un joueur qui a hébergé une partie peut de nouveau
rejoindre la partie d'un autre** sans relancer Fortnite. Avant, Fortnite gardait le branchement de chiffrement de la
partie qu'il avait hébergée : à la partie suivante en invité, ce vieux branchement cherchait la clé de l'ancienne
session et coupait la connexion (« Encryption failure », écran de chargement puis retour au lobby). Le 8 novembre, ça a
fait croire que les parties à 3 ne marchaient pas : le joueur expulsé venait d'héberger la partie à 2.

Testé : tous les tests d'avant publication passent, dont un test du nettoyage sur une fausse liste de branchements. Dans
le jeu, la garde de connexion tourne sur une vraie connexion sans erreur. Le cas complet (héberger puis rejoindre dans
le même Fortnite) reste à confirmer dans une vraie partie : le jeu écrit alors `Removed 1 stale join handler(s)`.
SHA256 `6c637080f18c382be929c8c7399709d68858bf178feff41e50c4db37b3e94b46`. Après publication, le manifeste HTTPS,
le SHA256 de l'archive et sa réponse `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/engine-778750f-20261108T170400Z`.

## Version 1.3.0-arena.23 — 8 novembre 2026

Dans le panneau Amis et sur la ligne « … sont en ligne » de l'accueil, l'icône de chaque ami est maintenant le skin
équipé dans son jeu. Elle change dès qu'il en équipe un autre. Les amis hors ligne ont leur skin grisé sous la ligne
d'eau. Un ami qui n'a jamais ouvert Fortnite, ou dont l'image ne charge pas, garde son initiale. Les demandes d'ami
montrent seulement l'initiale. Moteur `2026.11.08.140719-778750f` (pas de changement natif depuis `ba60f03`).
Le VPS a été mis à jour juste avant (store.js, social.js, game.js ; sauvegarde de la base
`saturnfn-20261108-141040.db`, anciens fichiers dans `/var/backups/saturnfn/friends-outfit-20261108T141040Z`).

Validation : 342 tests launcher et contrôle TypeScript sous Node 24, 311 tests du service, tests lobby, moteur, match
et hôte (27). Le ZIP final a passé l'extraction dans Electron 44.8.0, et le DMG la vérification de son checksum. Après
publication, le manifeste HTTPS, les SHA256 et les réponses `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/launcher-arena22-20261108T141130Z`.

Téléchargements : [DMG universel 1.3.0-arena.23](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.23-142197ed345c5082.dmg)
et [ZIP universel 1.3.0-arena.23](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.23-271db9e65e1c528d.zip).

## Moteur 2026.11.08.005933-ba60f03 — 8 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.22. Deux changements :
- **Cmd+Q ne ferme plus le jeu du premier coup.** Au clavier, le premier Cmd+Q fait un bip, et il faut le refaire dans
  les 2 s pour quitter. Le menu, le Dock et l'extinction du Mac quittent toujours tout de suite. Le 8 novembre, un hôte
  de LateGame a appuyé sur Cmd+Q en plein combat, et la partie s'est arrêtée pour tous les joueurs.
- **L'hôte voit les invités aussi fluides que les invités le voient** : l'hôte lisse maintenant leurs mouvements sur
  0,1 s, comme les invités, et non plus 0,04 s.

Testé : tous les tests d'avant publication passent. Le Cmd+Q est testé avec de vrais événements clavier AppKit (les
deux chemins de fermeture, le Dock, un appui trop ancien), pas encore dans le jeu. La fluidité est à revoir dans une
vraie partie Duo ou LateGame.
SHA256 `13c94f27316492d0ed200867d1dec16ae8d4f8e0863cfc559de14863d28db8d6`. Après publication, le manifeste HTTPS,
le SHA256 de l'archive et sa réponse `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/engine-4f676b9-20261108T005957Z`.

## Moteur 2026.11.07.193330-4f676b9 — 7 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.22. Un hôte ne peut plus voir l'IP d'un invité :
- les parties passaient déjà par le relais du VPS, donc l'hôte ne voit chaque invité que comme `127.0.0.1` ;
- le jeu refuse désormais toute connexion de partie hors du Mac. Un hôte modifié ne peut plus renvoyer un invité vers sa
  propre adresse (`ClientTravel`) : l'invité reçoit une erreur réseau et revient au lobby.

Testé en jeu sur ce Mac : une connexion vers `203.0.113.9` est refusée sans ouvrir de socket, `127.0.0.1:7777` passe.
Un vrai `ClientTravel` envoyé par un hôte à deux Macs reste à voir. L'essai deux Macs en direct demande
`SATURNFN_DIRECT_JOIN=1` ([docs/test-deux-macs.md](../docs/test-deux-macs.md)).
SHA256 `969f85e24f0e8da42cf98edc145d5f820121df556793375150e975ccc61a84ee`. Après publication, le manifeste HTTPS,
le SHA256 de l'archive et sa réponse `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/engine-c9c5059-20261107T193359Z`.

## Moteur 2026.11.07.173114-c9c5059 — 7 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.22. Les éliminations comptent enfin en LateGame Arena :
- l'hôte voit mourir ses invités : le tueur est crédité (+20), la victoire arrive dès la dernière élimination au lieu
  d'attendre que l'adversaire quitte ;
- l'hôte qui meurt crédite aussi son tueur ;
- un joueur qui quitte reçoit sa place, et l'hôte envoie son tableau à chaque changement : le VPS peut régler une
  partie même si l'hôte quitte avant la fin.

Côté VPS (déjà déployé, schéma 13) : un kill n'est payé que si la victime le confirme, un départ est un abandon et non
un kill, les abandons répétés et les kills avant l'atterrissage sont refusés, l'hébergement est retiré après des
contestations répétées. Détails : [docs/lategame-arena.md](../docs/lategame-arena.md#points-et-anti-triche-des-résultats).

Testé en jeu sur un seul Mac (mort de l'hôte détectée, tableau final envoyé). La mort d'un invité dans une vraie partie
à deux Macs reste à vérifier.
SHA256 `14b4847bb7130bb7ebe8b0a51776c39117ff0573fa7b55a1caa4056071b1361d`. Après publication, le manifeste HTTPS,
le SHA256 de l'archive et sa réponse `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/engine-5f262d7-20261107T173126Z`.

## Moteur 2026.11.07.113040-5f262d7 — 7 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.22. LateGame Arena retrouve l'interface de l'Arène :
- l'écran de chargement montre la carte de ligue (« Ligue ouverte », division) au lieu de l'affiche de tournoi ;
- le HUD des points d'Arène s'affiche en partie, en LateGame comme en Arène Solo : +60/+30 au placement,
  +20 par élimination ;
- une partie normale jouée ensuite ne garde plus rien de l'Arène.

Testé en jeu sur un seul Mac (placement réel, élimination simulée). Une vraie partie à deux Macs reste à faire.
SHA256 `10f0e9051e9635dcfdae1895bdb4bf62f3eaf7e9225523f01631f87658aba20a`. Après publication, le manifeste HTTPS,
le SHA256 de l'archive et sa réponse `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/engine-f3905cb-20261107T113057Z`.

## Moteur 2026.11.07.094301-f3905cb — 7 novembre 2026

Mise à jour du moteur seul, le launcher reste en 1.3.0-arena.22. Corrige le PvP du joueur hôte en LateGame :
- ses balles touchent les invités ;
- chaque pièce appartient à l'équipe de celui qui la pose, et seule cette équipe peut l'éditer ;
- l'animation de reconstruction après une édition est revenue ;
- un mur édité puis cassé disparaît.

Testé en jeu sur un seul Mac. Les balles de l'hôte sur un vrai invité ne sont pas encore vérifiées.
SHA256 `167d7f15f5cd6c4f21faf2b8117f23f557d3584aec955f7861ae99d7d763523d`. Après publication, le manifeste HTTPS,
le SHA256 de l'archive et sa réponse `Range` HTTP 206 sont vérifiés.
Sauvegarde du manifeste précédent : `/var/backups/saturnfn/engine-fa34296-20261107T094318Z`.

## Version 1.3.0-arena.22 — 6 novembre 2026

La présence Discord affiche LateGame Arena : mode, division et hype propres à chaque format, Trio en groupe de trois.
Moteur `2026.11.06.183507-fa34296`.

Téléchargements : [DMG universel 1.3.0-arena.22](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.22-1adabe7c0e5c5056.dmg)
et [ZIP universel 1.3.0-arena.22](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.22-aa201242e3985cb5.zip).

## Version 1.3.0-arena.21 — 6 novembre 2026

Ajoute le mode LateGame Arena, Solo et Trio ([documentation](../docs/lategame-arena.md)), avec le moteur `2026.11.06.181651-3585a8f`.
Le VPS est passé au schéma 12 le même jour. Testé en jeu sur un seul Mac : une vraie partie à plusieurs reste à faire.

Téléchargements : [DMG universel 1.3.0-arena.21](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.21-7f0e9d74b451a39e.dmg)
et [ZIP universel 1.3.0-arena.21](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.21-f1ef9dab32a7842e.zip).

## Version 1.3.0-arena.20 — 2 novembre 2026

Le nouveau logo SaturnFN est publié dans l’application (icône macOS, Dock, connexion et navigation), sur le site
(favicon, installation, aperçus de liens) et dans la présence Discord. Le lobby du VPS affiche uniquement Solo,
Duo, Sections et Arène Solo.

Le moteur `2026.11.02.201759-7cc89a3` (SHA256 `369457301f6c12d661ae6fd78541fa25767a2f7a677134524938901ecda2f020`)
embarque les correctifs natifs de la cible d’édition et de la confirmation de possession des invités. Leur
comportement dans une nouvelle partie, notamment sur deux Macs, reste à vérifier en jeu.
Le pak `z_SaturnPickaxes_P.pak` (`1d11e98568c373ace876a9dbaa338edbf8f4e7a11e85c05b7edad9e73f5f4623`)
remplace uniquement les pixels du fond de la Série SaturnFN : les 168 autres fichiers sont conservés à l’identique.

Validation : 339 tests launcher, 155 tests serveur/lobby, 15 tests de publication et 12 tests de série/pak réussis ;
contrôles TypeScript launcher/bêta/site et build du site réussis. Le ZIP universel passe l’extraction dans Electron
44.8.0 (identité, ressources, lecteur ZIP, signature et deux architectures), le DMG passe `hdiutil verify` et les
logos PNG/ICNS inclus correspondent aux sources. Les tailles et SHA256 sont vérifiés sur le VPS avant bascule
atomique du manifeste, puis les téléchargements HTTPS acceptent les requêtes `Range` (206).

Le site et le lobby ont été publiés avant les archives, sans partie active. Sauvegarde SQLite, ancien lobby,
manifeste et cible du site : `/var/backups/saturnfn/arena20-7cc89a3-20261102T201735Z`.
Téléchargements : [DMG universel 1.3.0-arena.20](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.20-ae8262885e615bba.dmg)
et [ZIP universel 1.3.0-arena.20](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.20-f3edd9683684c90c.zip).

## Version 1.3.0-arena.21 — 4 novembre 2026

Le sélecteur du lobby remplace la liste de modes du client 13.40 par **Solo, Duo, Squads et Arène Solo**.
Le Créatif, le Terrain de jeu et les autres modes ne sont plus activés par la configuration d'origine.
La dernière partie du compte affiche aussi le nom de l'Arène Solo.

## Serveur SaturnFN (comptes et lobby)

`serverUrl` dans `saturnfn.config.json` relie le launcher au service du VPS (`Server/Multiplayer`, installation :
[docs/vps-installation.md](../docs/vps-installation.md)). Une adresse HTTPS est obligatoire pour créer un DMG destiné aux
joueurs. Le launcher demande de se connecter ou de créer un compte avec un code d'invitation et garde la session chiffrée par le
trousseau macOS. Le lobby tourne sur le VPS : à chaque *Jouer*, le launcher demande un code de connexion à usage unique et lance
Fortnite avec (`SATURNFN_SERVICE_URL` dirige ses requêtes vers le serveur). Tant que le compte est connecté, il écoute le serveur
(`/v1/launcher/events`) et démarre l'hôte de partie (`Tools/Match/host.js`) quand le jeu cherche une partie. *Mon compte* et les
actualités viennent aussi du serveur. En développement, `SATURN_SERVER_URL=https://… npm run dev:repo` remplace l'adresse sans
toucher au fichier.

## Chez un ami

L'app n'est pas signée par Apple : la première fois, clic droit sur SaturnFN > Ouvrir (ou Réglages Système >
Confidentialité et sécurité > Ouvrir quand même). Ensuite : connexion ou création de compte avec invitation,
import du dossier Fortnite 13.40 dans la bibliothèque (ou téléchargement si une archive est publiée),
Rosetta si nécessaire depuis les paramètres, puis Jouer. Le moteur prépare seulement le dossier d'exécution
avant le lancement ; il n'extrait plus les paquets du jeu sur le Mac d'un joueur.

`keys.json` ne doit jamais être commité ni publié dans une archive du moteur. Sa copie de travail sert à préparer
les données du build dans ce dépôt, puis à les installer sur le VPS avec `deploy.sh`.
