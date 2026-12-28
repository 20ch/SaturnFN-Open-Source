# Portage de cosmétiques 17.40 / 22.40 → 13.40 Mac

Le descripteur `configs/leviathan.json` construit la Hache Léviathan avec son propre ID. Aucun fichier de Toothpick n'est inclus dans le pak. Les originaux 13.40 servent uniquement de modèles de sérialisation. Les clés, builds, extractions, dépendances natives et journaux restent hors Git, dans `Saved/` ou sur le disque du build.

## Reconstruire

Utiliser Node 24, Clang, `oggdec` et `opusenc`. Les deux fichiers de clés sont fournis explicitement ; ne jamais les copier dans ce dossier. Le `.usmap` doit correspondre au build source. Les décodeurs Oodle et ACL sont compilés automatiquement ; les archives ACL 2.1.0 et RTM 2.2.0 sont vérifiées par SHA-256 avant utilisation. Oodle charge la bibliothèque du build Mac, qui n'est pas redistribuée.

```sh
node Tools/Cosmetics/Port/cli.js build Tools/Cosmetics/Port/configs/leviathan.json \
  --source-build "$COSMETIC_SOURCE_BUILD" \
  --target-build "$COSMETIC_TARGET_BUILD" \
  --source-keys Saved/Port/work/keys17.json \
  --target-keys Saved/Lobby/keys.json \
  --mappings Saved/Port/work/research17/mappings17.usmap \
  --work Saved/Cosmetics/leviathan
```

Cette commande repart des archives d'origine : extraction IoStore/pak, décompression Oodle, mesh et sockets, mips D/N/S/E/FX et icônes, conversion OGG→OPUS, décodage ACL, réencodage natif, montages, acteur/WID/capacité, définition/série, locres, registre et pak v3. Les rapports et le manifeste backend sont produits dans le dossier de travail. La compression zlib du registre conserve les 209 196 entrées natives et évite un pak de plus de 100 Mo.

Les actions sont séparées pour permettre la vérification en jeu :

- `--install` remplace le pak de test local, uniquement si son empreinte est reconnue.
- `--register --prepare` inscrit le nouvel ID dans le catalogue et les métadonnées du backend local. Le casier complet l'accorde automatiquement ; le prochain lancement détecte la révision du catalogue.
- `--update-launcher` copie le pak dans les ressources et met à jour taille/SHA-256 en conservant toutes les anciennes empreintes dans `previous`.
- `--no-download` exige que les archives des dépendances soient déjà disponibles ; `--no-setup` réutilise les outils compilés.

Ajouter ces options à la même commande constitue la reconstruction et l'installation complètes. Aucune commande de ce dossier ne publie de release ni ne déploie le VPS.

```sh
node Tools/Cosmetics/Port/cli.js test
node Tools/Cosmetics/Port/cli.js inspect Saved/Cosmetics/leviathan/z_SaturnPickaxes_P.pak
node Tools/Cosmetics/Port/verify-game.js Saved/Cosmetics/leviathan
```

## Paks publiés : compressés et chiffrés

Avec `"pakCompression": "zlib"` et `"encryption"` (`configs/cosmetics.json`), une release produit deux paks :

- `z_SaturnCosmetics_P.pak`, en clair : les seuls fichiers que le client ouvre avant la connexion (`AssetRegistry.bin`, les locres, la carte de shaders Metal). Sans les meshes, textures et matériaux, ils ne servent à rien d'autre.
- `z_SaturnCosmeticsData_P.pak`, chiffré : tout le reste. C'est un pak v8 (`lib/pak.js`) dont l'index et chaque bloc sont chiffrés en AES-256 (ECB, comme tous les paks Unreal). Son pied de page porte le GUID de la clé.

Le client 13.40 reporte le montage de ce pak (« Deferring mount … until encryption key '<GUID>' becomes available »). Il le monte au login, quand la keychain du serveur lui donne la clé (« Registered encryption key … 1 pak files mounted »), exactement comme les chunks chiffrés du jeu. La keychain n'est servie qu'à une session de jeu valide. Copié dans un autre projet, le pak de contenu reste illisible sans compte SaturnFN.

La clé est créée au premier build dans `Saved/Cosmetics/keys/z_SaturnCosmeticsData_P.json` (mode 600, jamais committée, jamais écrite dans un rapport). `--install` l'ajoute à `Saved/Lobby/keys.json`, la keychain du lobby local. Le VPS la reçoit dans son `keys.json` (entrée `dynamic`) lors du déploiement.

Mesure du 12 novembre 2026, sur les 29 tenues, 11 emotes et la Léviathan :

| Pak | Contenu | Taille |
|---|---|---|
| clair | 4 fichiers | 29,7 Mo |
| chiffré | 2 400 fichiers | 270 Mo |
| total | | 300 Mo, contre 891 Mo non compressé |

Vérifié en partie : Ripley et Harley Quinn Rebirth, le casier et ses icônes. Le launcher garde chaque version téléchargée dans `downloads/cosmetic-cache/<sha256>.pak` et ne la retélécharge pas. Publier les deux paks ensemble avec `publish-release.mjs --cosmetic clair.pak,chiffré.pak`.

Le client demande au démarrage, avant la clé, les icônes et définitions de héros des tenues portées. Ces chargements anticipés échouent sans conséquence : tout se charge normalement une fois le pak monté.

## Ajouter le suivant

### Couronne astrale, pioche de la Série SaturnFN

`AthenaPickaxe:Pickaxe_SaturnFN_StarCrown` associe le modèle et les sons de la Hache des champions
au matériau et aux effets de la pioche Galaxy de la 13.40. Le client charge le matériau depuis
`WeaponMaterialOverrides` dans le groupe `EquippedCosmetic`. Les deux pioches d’origine gardent leurs définitions.

La recette étend le registre de Skeleton dans `Saved/Cosmetics/Skeleton` et vérifie la présence de la série
dans le pak de données du lobby local. Elle génère deux icônes, les textes français et anglais et le pak
`z_SaturnStarCrownData_P.pak`. Conserver les paks de données précédents.

```sh
node Tools/Cosmetics/Port/cli.js build Tools/Cosmetics/Port/configs/star-crown.json \
  --target-build "$COSMETIC_TARGET_BUILD" --target-keys Saved/Lobby/keys.json \
  --work Saved/Cosmetics/StarCrown --install --register
STAR_CROWN_WORK=Saved/Cosmetics/StarCrown node --test Tools/Cosmetics/Port/tests/star-crown.test.js
```

### Skeleton, tenue originale de la Série SaturnFN

La tenue `AthenaCharacter:CID_SaturnFN_Skeleton` utilise le personnage masculin moyen de la 13.40.
`skeleton/model.py` construit la géométrie en centimètres à partir des articulations de sa pose de référence.
Les quatre niveaux de détail gardent les doigts séparés. Les animations, les points d’attache, les paramètres
de déplacement et les collisions restent ceux du jeu. Les espaces entre les os sont purement visuels.

Installer `uv` pour exécuter le générateur Python. Les dépendances sont indiquées en tête du script.
Le descripteur fixe les empreintes du registre Madison Beer et du pak qui contient la série.
Le build ne demande ni archive source supplémentaire ni fichier de correspondance `.usmap`.

```sh
node Tools/Cosmetics/Port/cli.js build Tools/Cosmetics/Port/configs/skeleton.json \
  --target-build "$COSMETIC_TARGET_BUILD" --target-keys Saved/Lobby/keys.json \
  --work Saved/Cosmetics/Skeleton --install --register
SKELETON_WORK=Saved/Cosmetics/Skeleton node --test Tools/Cosmetics/Port/tests/skeleton-outfit.test.js
```

L’installation locale actualise `z_SaturnCosmetics_P.pak` et ajoute `z_SaturnSkeletonData_P.pak`.
Conserver les autres paks de contenu. Le compte hors ligne reçoit la tenue dans son casier au prochain lancement.

### Polo Prodigy, source 22.40

`configs/polo-prodigy.json` utilise la recette `outfit22.js` pour `Character_StallionAviator`, avec les styles
Polo Prodigy et Iconic. La lecture 22.40 couvre les tables de hachage IoStore v4/v5, les partitions `_sN.ucas`,
les noms et exports Zen UE5, les objets script globaux et les imports par magasin de paquets et hashes publics.
Les formats de référence sont ceux de [CUE4Parse](https://github.com/FabianFG/CUE4Parse/tree/e479b8ed34d2c2248f4427a4748f5b5e37dd0bdd/CUE4Parse/UE4/IO).

Placer les deux paks de la release de base dans `Saved/Cosmetics/polo-prodigy/base/` (un lien vers le disque
externe convient). Leurs empreintes sont fixées dans le descripteur. La clé de cette base reste dans
`Saved/Cosmetics/keys/z_SaturnCosmeticsData_P.json`. Le mapping `.usmap` et les clés 22.40 doivent correspondre
au build source ; ils restent hors Git.

```sh
node --max-old-space-size=10000 Tools/Cosmetics/Port/cli.js build Tools/Cosmetics/Port/configs/polo-prodigy.json \
  --source-build "$COSMETIC_SOURCE_BUILD" --target-build "$COSMETIC_TARGET_BUILD" \
  --source-keys Saved/Cosmetics/polo-prodigy/keys22.json --target-keys Saved/Lobby/keys.json \
  --mappings Saved/Cosmetics/polo-prodigy/mappings22.usmap \
  --work "/Volumes/ExampleDrive/saturnfn-work/polo-prodigy" --install --register
```

La sélection explicite `source.containers` inclut les archives optionnelles des mips haute résolution, et évite
les chunks sans rapport avec la tenue. `lib/tails/ue5.js` convertit les bornes et poses double précision vers les
floats 13.40, les sections et buffers des quatre LOD, les profils de poids alternatifs et les en-têtes des mips.
La géométrie, les poids, les mips originaux, les paramètres de matériaux et les deux styles sont conservés.
Les sections du corps à 92 os sont découpées pour respecter la limite Mac de 75 os par section ; les sommets
partagés sont dupliqués et les palettes de poids, y compris le profil alternatif, sont remappées sans réduction.

Le rendu utilise explicitement les shaders du parent natif `CharacterShader_Female` du 13.40. Cette adaptation
ne reproduit pas les permutations de shaders UE5. Les graphes natifs `CopyPoseFromMesh` sont clonés puis liés aux
squelettes originaux convertis pour le corps et l'accessoire. Le salon utilise sa pose standard ; les rigs de
déformation UE5 et la simulation Chaos ne sont pas portés. Le rapport décrit ces adaptations. Seuls les IDs
ShotGrid marketing et deux réglages de réduction de maillage réservés au cook peuvent être omis ; une autre
propriété renseignée non représentable arrête la construction. Les conversions UE5 restent activées uniquement
par cette recette, sans modifier les convertisseurs 17.40.

La release remplace `z_SaturnCosmetics_P.pak` par son registre et ses traductions étendus, conserve le pak de
contenu de base intact et ajoute `z_SaturnPoloProdigyData_P.pak` (contenu chiffré). Un seul pak contient le
registre partagé. Publier **les trois paks ensemble**, car `publish-release.mjs --cosmetic` remplace la liste
complète. Ajouter seulement la nouvelle clé au porte-clés de production. `SATURNFN_GAME_DATA` permet à
`Server/Multiplayer/deploy/deploy.sh` de déployer un catalogue préparé depuis les données du VPS et enrichi du
nouveau manifeste, sans écraser les autres ports par un ancien catalogue local.

Après une connexion complète du client local, lancer la partie de test puis vérifier les 41 paquets et chaque style :

```sh
node Tools/Cosmetics/Port/verify-game.js "$POLO_WORK" <PID>
Binaries/Mac/MacReflectProbe <PID> --with-host \
  dress-and-equip:Character_StallionAviator:Material:Mat1 bot-visuals:1
Binaries/Mac/MacReflectProbe <PID> --with-host \
  dress-and-equip:Character_StallionAviator:Material:Mat2 bot-visuals:1
```

`analyze` reste disponible pour extraire les originaux sous `--work/source` et écrire `outfit-analysis.json`
(dépendances, tailles, SHA-256, obstacles), sans installer de pak ni inscrire d'objet au backend.

Validation du 15 novembre 2026 : 188 tests du convertisseur et 22 tests backend/déploiement réussis ; les
41 paquets se chargent dans le client Mac. Les deux styles ont été équipés et capturés en partie. Une comparaison
des vrais fichiers avant/après découpage confirme, sur les quatre LOD, les mêmes triangles, normales, UV et
poids des profils standard et alternatif. Le probe `load-asset` charge le chemin complet sans afficher les
membres : cela distingue le matériau et le mesh `F_MED_StallionAviator_FaceAcc`, qui portent le même nom court.

### Doki Doki Literature Club

`configs/doki-doki.json` porte Monika, Sayori, Natsuki et Yuri du build Windows 43.11 CL-60803671 vers la 13.40 Mac.
La recette conserve la couche de registre de Polo Prodigy et ajoute le contenu chiffré `z_SaturnDokiDokiData_P.pak`.
Les contours utilisent les maillages et les couleurs de trait de la 43.11. La 13.40 les dessine avec une seconde
section de maillage d’épaisseur fixe et le matériau cartoon natif.

Les quatre montages de lobby reprennent les pistes ACL décodées de la 43.11, remappées sur les os de la 13.40.
Les trois montages secondaires de visage et de cheveux sont convertis et référencés par les parties correspondantes.
Le déclenchement synchronisé de ces montages secondaires reste à porter.
`MacReflectProbe <PID> --with-host bot-visuals:5:montages` affiche le montage actif et sa position sur les composants visibles.

### Emotes 43.11 : Lucy's Float, Luh Dumptruck, Aura Transfer

`configs/modern-emotes.json` et la recette `emote43.js` portent `EID_FaithPerch`, `EID_RadarDigitGloom` et
`EID_RadarDigitOrtho` (avec ses deux moitiés synchronisées `_Leader` et `_Joiner`) du build 43.11 vers la 13.40 Mac.
La couche s’appuie sur le pak DDLC et ajoute le contenu chiffré `z_SaturnModernEmotesData_1_P.pak`.
Le numéro de patch donne la priorité aux définitions de casier actualisées sur celles des couches précédentes.
Les tenues et les danses de la Série SaturnFN partagent une rareté de tri dans le casier. Les tenues affichent
le libellé localisé « Tenue » à côté du nom de la série. Les prix de boutique restent basés sur les raretés d’origine.

- Montages, sections en boucle et séquences ACL d’origine, remappées sur le squelette 13.40. Les notifies sans classe
  13.40 (métadonnées de rythme, `OnetimeSyncWithOffset`, `SyncedEmoteAlign`) sont retirés avec leurs événements.
- Les sources MetaSound deviennent des `SoundCue` natifs de la même forme (boucle, intro puis boucle, son joué une fois).
  Les ondes RAD Audio sont décodées au préalable en WAV dans `source.decodedAudio` (`lib/audio.js rada43` extrait le flux).
  La recette vérifie leur durée.
- Accessoire de Luh Dumptruck : maillage, squelette, textures et matériau sur `M_FN_Character_MASTER`. Le camion
  joue son montage avec le lecteur natif de la 13.40, comme dans le lobby. `singleNodeProps` omet le contrôleur qui
  plantait en partie et sa bascule `DefaultSlot`/`InMotion`. L’os `attach_emote_01` est remplacé par la racine après
  vérification de l’offset constant sur chaque image.
- Effets d’origine (`effects43.js`) : une entrée `{ "original": true }` joue le système Niagara 43.11 lui-même, avec
  ses scripts VM spécialisés pour `originalEffects.quality`, ses courbes, interfaces et rendus. Ses maillages, textures,
  collections et types d’effet suivent sous la racine du port. `originalEffects.materials` remplace un matériau que la
  13.40 ne sait pas afficher : l’instance d’origine sur un parent natif (`parent`, `parameters`, `"*"` garde tous les
  paramètres quand le parent est son propre maître) ou un matériau natif (`native`, `subImageSize` pour une planche).
  `placements` remplace la lecture d’un os ou d’un socket par un point fixe du repère du système (l’interface de
  squelette 13.40 lit le maillage du personnage au lieu de l’accessoire). `frontEnd` crée sous `FrontEnd/` une copie
  aux paramètres utilisateur du lobby (`User.bIsFrontEnd`, que la 43.11 renseigne et pas la 13.40), jouée par les
  montages `FrontEndAnimation*`. Luh Dumptruck (billets), la boucle d’Aura Transfer et ses rafales de début et de
  fin reprennent les systèmes d’origine. `convertStateless` convertit aussi les émetteurs légers des rafales en
  émetteurs CPU 13.40. Leurs scripts reprennent les nombres de particules, les courbes, le mouvement et la rotation.
  La poussière utilise sa texture 2×2 sur un matériau Mac, avec une image sélectionnée selon l’âge de la particule.
  Les deux effets de vent gardent leurs maillages et utilisent un matériau Mac compatible. L’aurore de Lucy’s Float
  utilise un effet natif choisi dans `effects`.
  Un remplacement natif d’une autre classe (instance pour un maître) garde sa propre classe d’import
  (`substituteClasses`), sinon le chargeur 13.40 s’arrête sur « class mismatch ».
- Conversion VM 43.11 → 13.40 : la table globale 13.40 commence par EngineDeltaTime (la 43.11 ajoute WorldDeltaTime
  devant), les lectures de tableaux `Length`/`Get` deviennent `GetNum`/`GetValue` sans le pointeur d’instance UE5.
  Diagnostic en lobby : `MacReflectProbe <PID> lobby-emote:<EID>:F:<s>:dump` écrit les particules et les données du
  système dans le journal du jeu (`fx.DumpParticleData`, `fx.DumpSystemData`).
- Emote à deux : la 43.11 fige l’orientation du meneur (`bLockGroupEmoteLeaderRotation`) et place le partenaire 130 unités
  derrière lui. La 13.40 tourne toujours le meneur vers le partenaire. La recette écrit donc
  `GroupEmoteLeaderRotationYawOffset` (180° pour Aura Transfer) : le meneur lui tourne le dos.
- Non porté : l’acteur `BP_Emote_FaithPerch_CameraLensPost` (effet de caméra), les montages des corps larges et
  `bEmoteLeaderOnly` (la musique d’Aura Transfer joue chez les deux participants).

```sh
W="/Volumes/ExampleDrive/saturnfn-work/modern-emotes"
node --max-old-space-size=10000 Tools/Cosmetics/Port/cli.js build Tools/Cosmetics/Port/configs/modern-emotes.json \
  --source-build "/Volumes/ExampleDrive/43.11-CL-60803671" --target-build "$COSMETIC_TARGET_BUILD" \
  --source-keys "$W/source/keys43.json" --target-keys Saved/Lobby/keys.json \
  --mappings "$W/source/mappings43.usmap" --work "$W/build" --install --register
```

Le client n’a pas de pion dans le lobby : `MacReflectProbe <PID> lobby-emote:<EID>[:F|M[:<s>[:shot]]]` joue le montage
de lobby sur le héros du lobby. Il vérifie la boucle, liste les sons, les effets et l’accessoire, puis arrête le montage.
En partie, `--with-host test-emote-loop:<EID>` vérifie la boucle jusqu’à l’arrêt par un coup de pioche.

### Madison Beer : Satin Angel et Make You Mine, source 43.11

`configs/madison-beer.json` porte `Character_MistTycoonLife` (Satin Angel Madison) et `Character_MistTycoonHike`
(Make You Mine Madison) avec la recette `outfit43`, sur le pak clair publié de Lucyna (`94867c7e…`). Le contenu va
dans `z_SaturnMadisonBeerData_P.pak`. Les deux tenues partagent la tête 3L de Make You Mine, et leurs matériaux
héritent l’un de l’autre (`inheritMaterials`). Les cheveux reprennent les corps et contraintes d’origine
(`FaceAcc_Physics`, 37 et 46 corps) avec les paramètres `OnGround_Standing` de `F_MED_F_MistTycoon*_Params`.
Le corps garde ses morphs. Les os `deform_*` et `dyn_torso_*` du Control Rig et d’AnimDynamics restent à leur pose
de référence. Les deux montages de lobby d’origine sont convertis.

Le réglage `compatibility.eyelashMaterial` sert à Madison et à Iconic Kim Kardashian. Le matériau
`Eye_Parent_2023` regroupe les globes oculaires et les cils. Le vert des sommets distingue les triangles
des cils (255) de ceux des yeux (0). Quand `UseEyelashes` est actif, le convertisseur crée un emplacement
supplémentaire en fin de liste pour garder les indices de remplacement des tenues. Il y applique le masque
`EyelashMask` d'origine via `SkinFX_Mask` sur une instance Mac masquée double face. Les UV des cils
utilisent la répétition de la texture. Le dernier niveau de détail des deux têtes ne contient plus de cils.
Le rapport indique `eyelashTriangles` pour chaque niveau. La 13.40 utilise une normale neutre sur le globe
oculaire et des cils noirs. La réfraction de la cornée et le relief de l'iris du shader 43.11 restent approximatifs.

Deux autres options de compatibilité servent ici :
- `partMaterialOverrides` garde les `MaterialOverrides` d’une partie (la tête de Satin Angel remplace le matériau
  de la tête partagée) ;
- `particleStyleChannels: "materials"` garde un canal de particules pour ses seuls changements de matériaux. Le
  canal Réactivité (On/Off) reste au casier, mais les flammes des bottes (`IdleEffectNiagara`, qui lit 8 sockets
  par le `NiagaraDataInterfaceSocketReader` UE5) et la réactivité à la musique (part modifier 43.11) ne sont pas
  portées : la 13.40 n’a ni l’un ni l’autre sur une partie de personnage.

Les héros synthétisés recopient de `HID_001_Athena_Commando_F` le palier, le niveau maximum et les tables de stats,
d’XP et de note. Avec la seule clé `AttributeInitKey` (ajoutée le 7 décembre), l’enregistrement des attributs
n’appliquait rien : vitesse de marche nulle, comme Yeat. Les correctifs du moteur ne remplissent que les héros
sans clé. Vérifié le 13 décembre 2026 dans une partie solo locale, tenue équipée au casier : `walk:0:2000` mesure
MaxWalkSpeed 328 ; les deux tenues et les deux styles appliquent leurs 3 parties ; les 71 paquets se chargent.

Copier un descripteur, changer ID, packages source, modèles natifs de même classe, correspondances de textures/sons, matériau et réglages d'aperçu. La recette choisit les conversions ; les chemins d'assets et les réglages vivent dans le JSON. Le CLI reconnaît les familles pioche, tenue, sac, planeur, emote et revêtement ; **les recettes livrées ici traitent les pioches Historian compatibles et toutes les emotes (voir « Emotes : portage universel »)**. Une autre famille nécessite une recette et des modèles adaptés à ses classes et son squelette, plutôt que de changer simplement `type` et produire un fichier invalide.

Les modules réutilisables sont dans `lib/` : lecture des archives, paquets tagués/Zen, clonage avec déplacement des tables et des offsets de bulk, audio, textures, mesh, ACL/montages et pak. `asset-registry.js` ajoute des entrées et dépendances ; `item-definition.js` conserve les identités FText et traduit les locres 17.40 vers le format Mac. Les tests utilisent de petites données synthétiques, sans build privé ni clé.

Une pioche nécessite les entrées primaires `AthenaPickaxe:<ID>` et `Weapon:<WID>`. Les sept bundles de préchargement du WID sont générés depuis les références du paquet converti, avec validation des chemins. Une définition chargeable directement par probe ne prouve pas que ces préchargements natifs fonctionnent : vérifier le casier après un démarrage sans chargement forcé préalable.

Pour chaque nouveau port : vérifier les dépendances, charger définition/WID/assets via `MacReflectProbe`, vérifier la résolution de l'ID dans le casier et l'acteur réellement équipé en partie. Demander au joueur de regarder le casier et les coups ; aucune capture plein écran n'est nécessaire.

Pour une pioche, conserver aussi les overrides du composant de l'acteur : `actor.mesh` et `actor.componentTags` affectent le vrai mesh à `WeaponMesh0` et son marqueur `PickaxeOwned`. Le WID seul ne suffit pas à initialiser l'aperçu natif. `MacReflectProbe <PID> --with-host pickaxe-preview` affiche les acteurs actifs et leurs composants sans capturer l'écran.

## Emotes : portage universel

`configs/emotes.json` liste seulement des identifiants d'emotes 17.40. La recette `emote.js` lit tout le reste dans le build source en suivant les références de chaque définition :

| Source 17.40 | Devient en 13.40 | Modèle natif (`TEMPLATES`) |
|---|---|---|
| `AthenaDanceItemDefinition` | même chemin, champs convertis un par un (`DANCE_FIELDS`), Série SaturnFN | `EID_JulyBooks` (« Out West ») |
| Montages homme, femme, lobby (`Animation*`, `FrontEndAnimation*`) | sections, pistes, notifies et courbes d'origine | le premier qui convient parmi `Emote_JulyBooks_CM?_M`, `ArtGiant_CM?_M` (sans notify de reciblage), `Emote_Luchador_CM?_M` (un seul son pour 1P et 3P) |
| Séquences ACL, correction additive féminine | poses décodées puis réencodées, os et courbes du visage vérifiés | `Emote_JulyBooks_CMM` / `_CMF` |
| `EmoteMusic` / `EmoteMusic3P` en boucle (interrupteur « musique sous licence ») | `SoundCue` 1P/3P natif sur la même boucle ; le mode streamer reste géré par `CopyrightedAudio` | `Emote_July_Books_Music_Cue` / `_3P_Cue` |
| Musique « intro puis boucle » (mixeur + délai fixe) | même intro, même délai, même boucle | `Emote_Triple_Scoop_Music_Cue` / `_3p_Cue` |
| `EmoteFoley` (son joué une fois, atténué) | `SoundCue` natif joué une fois, durée de son onde | `Emote_Switch_The_Witch_Good_3P_Cue` |
| Ondes OGG | OPUS 13.40 en flux, blocs de 256 Kio (`music.js`) | `Emote_July_Books_Loop` |
| Icônes petite et grande | mêmes mips DXT5 | `T-Icon-Emotes-E-JulyBooks(-L)` |

Les emotes de déplacement gardent `bMovingEmote`, `bMoveForwardOnly`/`bMoveFollowingOnly` et `WalkForwardSpeed`, et leurs deux pistes `FullBody`/`FullBodyInMotion`. Une emote synchronisée (`bGroupEmote`, `GroupEmoteToStart*`) emmène les définitions qu'elle démarre chez le partenaire. Ce qui n'existe pas en 13.40 est signalé dans `conversion-report.json` (`notIn13`, tags absents, textes non traduits par 17.40 lui-même) ; ce que l'outil ne sait pas encore convertir (accessoire `SpawnProp`, capacité de danse, montages par corps) arrête le portage avec son nom, sans jamais produire un paquet incomplet. Un montage prend le premier modèle de sa liste dont il a tous les notifies et qui n'importe pas plus de séquences ni de sons qu'il n'en référence : aucune référence ne reste pointée vers les assets du modèle. Un son d'une autre forme (délai aléatoire, plusieurs boucles) arrête le portage avec le nom du son. Aucun paquet natif 13.40 n'est remplacé.

Le pak produit, `z_SaturnCosmetics_P.pak`, est une **couche** au-dessus du pak déjà publié (`base`, vérifié par SHA-256) : ses fichiers sont repris à l'octet près, et le registre d'assets et les `Fortnite.locres` FR/EN partagés sont étendus depuis lui. Un seul pak SaturnFN reste installé chez les joueurs, la Hache Léviathan comprise.

```sh
node Tools/Cosmetics/Port/cli.js build Tools/Cosmetics/Port/configs/emotes.json \
  --source-build "$COSMETIC_SOURCE_BUILD" --target-build "$COSMETIC_TARGET_BUILD" \
  --source-keys Saved/Port/work/keys17.json --target-keys Saved/Lobby/keys.json \
  --mappings Saved/Port/work/research17/mappings17.usmap --work Saved/Cosmetics/emotes
```

Ajouter une emote = une ligne `{ "id": "EID_…" }` dans `emotes`, puis la reconstruction. Vérifier en partie, joueur vivant au sol : `MacReflectProbe <PID> --with-host test-emote:EID_…` (montage joué, musique 1P/3P, déplacement, arrêt par un coup de pioche) et `test-emote-movement:EID_…` pour une emote de déplacement.

**Boutique.** Une emote portée enregistrée dans `cosmetic-ports.json` est un objet de boutique ordinaire : elle entre dans la rotation aléatoire et dans la sélection du bot Discord, se vend au prix de sa rareté (`shop.json`), et le casier complet la donne. Un compte de base l'obtient en l'achetant ou par `saturnfn-admin give`. Pour l'exclure de la vente, comme la Hache Léviathan, ajouter son ID à `exclude` dans `shop.json`.

## Tenues : portage universel

`skin.js` porte des tenues (`AthenaCharacterItemDefinition`) à partir de leurs seuls identifiants. Il suit toutes les références de chaque définition dans le build 17.40 : héros, spécialisations, parties et leurs données, chaque style (`ItemVariants`) et ce qu'il échange, jusqu'aux maillages, squelettes, physique, AnimBlueprints, matériaux et textures. Les imports sont résolus par leur identifiant IoStore (`lib/cityhash.js` : CityHash64 du chemin en minuscules), les chemins souples par la table de noms, en tenant compte des FName numérotés (`/Game/X/A_1` est stocké `/Game/X/A` avec un numéro) et de la casse. Un paquet que le 13.40 possède est utilisé tel quel, jamais remplacé.

Chaque paquet est converti par `lib/package-convert.js` : les propriétés non versionnées 17.40 sont réécrites en propriétés taguées 13.40, avec le schéma réel du client (`Saved/Cosmetics/schema13/schema13-full.jsonl`, produit par `MacReflectProbe <PID> --with-host schema-dump:<fichier>` : classes, structures et énumérations). Les types qui ont changé de nom sont suivis (`TextureGroup`, `Charm`/`MiscOrTail`…), de même que les étiquettes de type (une classe souple s'écrit `SoftObjectProperty`). Les données natives passent par un convertisseur par classe :

| Classe 17.40 | Conversion |
|---|---|
| Définition, héros, spécialisation, parties, nuanciers, courbes, matériaux physiques | propriétés seules ; la tenue rejoint la Série SaturnFN, les tags inconnus du 13.40 (saison, set) sont retirés |
| `Texture2D`, `CurveLinearColorAtlas` | `lib/tails/texture.js` : mips en ligne gardés, mips `.ubulk`/`.uptnl` réécrits dans le `.ubulk` 13.40 |
| `SkeletalMesh` | `lib/tails/skeletal-mesh.js` : LOD en flux recopiés en ligne (mêmes octets), section sans l'octet de masque des tangentes ; les profils de poids alternatifs (`SkinWeightProfiles`) gardent leurs données, leur clé passe de chaîne (flux 17.40) à FName. Un maillage posé sur un squelette natif doit y trouver chacun de ses os (le squelette de visage 13.40 en a 191, celui du 17.40 217) |
| `Skeleton` | `lib/tails/skeleton.js` : même structure, noms remappés |
| `PhysicsAsset`, `SkeletalBodySetup`, contraintes | données identiques ; un corps avec des données PhysX cuites est refusé |
| `AnimBlueprintGeneratedClass`, `BlueprintGeneratedClass`, `Function` | `lib/blueprint.js` + `lib/kismet.js` : propriétés FField, bytecode (noms, objets, chemins de propriétés remappés), objet par défaut lu avec le schéma de sa classe ; les copies PropertyAccess 17.40 deviennent des `ExposedValueCopyRecord` 13.40. Un appel natif suit la signature 13.40 de sa fonction (`adaptNativeCalls`, signatures tirées du client par `schema-dump`, `Saved/Cosmetics/schema13/schema13-functions.jsonl`) : arguments retrouvés par nom (`CallFunc_<Fn>_<Param>`), argument propre au 17.40 retiré et remplacé par des `EX_Nothing` après l'instruction pour garder les décalages mémoire. Une fonction native absente du 13.40 arrête la tenue, sauf si `lib/native-shims.js` la réécrit en bytecode sur les fonctions du 13.40 (le vent de Fortnite, `GetRandomWindVector`/`Rotator` et `ReorientWindVector`, relus dans le client Windows 17.40). Un nœud Control Rig devient un nœud racine qui laisse passer sa pose (`lib/anim-passthrough.js`) : les rigs 17.40 (RigVM) ne sont pas portés, leurs os d'aide (twist, volumes, correctifs « sculpt ») suivent leur parent en pose de référence |
| `MaterialInstanceConstant` | sans permutation statique : parent natif ou porté ; avec : shaders Mac d'une instance 13.40 de même permutation (`lib/material-donors.js`, index mis en cache), et sa liste `CachedReferencedTextures`, que ces shaders indexent. Sinon, une instance 13.40 ou le parent lui-même dont la version 17.40 compile **exactement les mêmes shaders** (`shaderSignature` : hash du code SM5 et expressions uniformes, valeurs par défaut comprises) : les commutateurs posés ne changent rien au code. Avec le parent, l'instance perd sa permutation et utilise les shaders du parent |
| `UserDefinedStruct` | `convertUserStructTail` : UStruct, drapeaux, instance par défaut réécrite en propriétés taguées avec les champs de la structure ; les structures d'autres paquets et les classes parentes blueprint sont lues avec leurs propres champs (`dependencySchemas`), et une classe parente native 13.40 avec ses champs 13.40 |
| `AnimSequence`, `AnimMontage` | chaîne d'animation des emotes (ACL décodé puis réencodé) : séquences du squelette joueur sur les modèles des emotes, montages d'attente sur « Storm Tracker » ; sur un autre squelette natif (visage), une séquence 13.40 de ce squelette sert de modèle |
| `PoseAsset` | propriétés et GUID de squelette |

Une tenue est livrée entière ou pas du tout. Une classe sans convertisseur, une référence absente du build, une propriété que le 13.40 ne sait pas exprimer ou un tag de gameplay inconnu l'arrêtent. Le rapport `conversion-report.json` donne la raison exacte dans `skipped`. Les seules propriétés tolérées sont listées dans `NOT_IN_13`, chacune avec sa justification et, si besoin, les valeurs sans effet (`RetargetingSettings` d'AnimDynamics seulement désactivé) ; les tags dans `TAGS_NOT_IN_13`, retirés de tous les conteneurs. La pose de référence 4.26 d'un PoseAsset ou d'une séquence (`RetargetSourceAssetReferencePose`) n'est retirée que si aucun os du squelette ne retargete depuis la pose source (`readsSourcePose`). Les types déplacés de module (`PhysicsCore.PhysicalMaterial` → `Engine`) sont importés là où le 13.40 les a. Les bundles du registre (menu, avatar, détails) suivent les règles du registre 13.40, vérifiées sur ses 819 tenues natives.

```sh
node Tools/Cosmetics/Port/cli.js build Tools/Cosmetics/Port/configs/cosmetics.json \
  --source-build "$COSMETIC_SOURCE_BUILD" --target-build "$COSMETIC_TARGET_BUILD" \
  --source-keys Saved/Port/work/keys17.json --target-keys Saved/Lobby/keys.json \
  --mappings Saved/Port/work/research17/mappings17.usmap --work "/Volumes/ExampleDrive/saturnfn-work/collection"
```

Le dossier `--work` doit être hors d'iCloud Drive (par exemple sur le disque des builds) : iCloud garde une copie « nom 2.ext » d'un fichier réécrit pendant sa synchronisation, et la CLI refuse alors d'écrire le pak. Les caches `material-donors.json` et `shader-signatures.json` du dossier de travail évitent de réindexer les instances 13.40 et de relire les shaders 17.40 (plus de 20 minutes la première fois).

`configs/cosmetics.json` (recette `cosmetics.js`) reconstruit tout le pak SaturnFN en une passe : la base Léviathan, toutes les emotes et toutes les tenues. Ajouter une tenue revient à ajouter une ligne `{ "id": "CID_…" }` dans `skins`. Vérifier en partie que l'hôte écrit `CID_…: N character parts, applied` dans `Saved/Logs/FortExternalServer.log`, puis contrôler les pièces avec `MacReflectProbe <PID> --with-host bot-visuals:1` (maillages et AnimBP) et le rendu avec `console:Shot`.

### Résultat du 12 novembre 2026

Sur les 350 tenues joueur absentes du 13.40, **29 sont portées entières** : Green Arrow, The Flash, Rebirth Harley Quinn, Ellen Ripley, Daryl Dixon, Fair Play (cinq variantes), Beach Brutus, Centurion, D'ugh, Grimoire, Dread Fate, Dread Omen, Indigo Kuno, Guernsey, The Champion, Tess, Cozy Jonesy, Heart-Stopper, Bone Ravage, Bone Boss, Fishskull, Nightsurf Bomber, GHOST et SHADOW Enforcer, Recruit. Chacune a été équipée puis appliquée par l'hôte dans une partie solo, avec une capture en jeu. Le pak (`z_SaturnCosmetics_P.pak`, Léviathan + 11 emotes + 29 tenues) fait 890 855 075 octets non compressé. Ses 400 fichiers publiés dans `feb834a5` restent identiques, seuls le registre et les locres FR/EN changent.

Deux tenues converties sans erreur ont été retirées : Boardwalk Ruby (SIGBUS quelques secondes après l'application en partie) et Janky (SIGSEGV dès que le salon charge l'avatar). Les deux plantages lisent la même adresse corrompue (`…141642484c`) ; la cause n'est pas encore trouvée.

Les autres tenues restent bloquées par ce que la recette ne sait pas encore produire : shaders d'une permutation ou d'un matériau maître jamais compilés pour Mac (la grande majorité), Control Rig, Niagara 17.40, tissu Chaos, ensembles d'os `BoneSets`, emotes, sacs ou pioches liés à la tenue. `conversion-report.json` donne la raison exacte de chacune.

## Série SaturnFN

Chaque objet porté appartient à la **Série SaturnFN** (« SaturnFN Series » en anglais) au lieu de sa série d'origine : le descripteur indique `"item": { "series": "saturnfn" }`, et la recette remplace aussi la série du WID. La série est décrite une seule fois dans `series/saturnfn.json` ; le prochain port la reprend tel quel.

| Fichier du pak | Rôle | Cloné depuis (13.40 natif) |
|---|---|---|
| `Athena/Items/Cosmetics/Series/SaturnFNSeries` | Nom, couleurs (`Color1` à `Color5`) et trois références ci-dessous | `CreatorCollabSeries` |
| `Athena/UI/Series/Art/SaturnFN/T_UI_SaturnFNSeries_Bg` | Fond 512×512 DXT1, encodé depuis `series/saturnfn-background.png` | `T_Ui_CreatorsCollab_Bg` |
| `.../CosmeticItemCard/Materials/M_UI_ItemCard_V2_SaturnFNSeries` | Carte du casier et de la boutique : paramètre `SeriesTexture` sur le fond, couleurs `RGB 1/2` | `M_UI_ItemCard_V2_DCUSeries` |
| `Athena/UI/Series/Art/SaturnFN/M_UI_SaturnFNSeries_Inst` | Fond de la boutique et du détail : `SeriesTexture` sur le même fond | `M_DC_Series_Store_Inst` |

Les shaders Mac de ces matériaux existent déjà dans le build : seuls les chemins, les paramètres et les pixels changent. Le nom vient d'un FText `SaturnFN` / `SaturnFNSeries_DisplayName` ajouté aux `Fortnite.locres` FR et EN ; le jeu n'affiche la traduction que si le texte anglais du FText correspond à l'empreinte de l'entrée, donc changer `name.en` régénère les deux ensemble.

Pour changer le fond, remplacer `series/saturnfn-background.png` par une autre image 512×512 RVB(A) 8 bits, puis reconstruire. Le script `node Launcher/scripts/make-icon.cjs "/chemin/logo.png"`, depuis la racine du dépôt, le synchronise aussi avec le logo des applications et du site.

Le pak du nouveau logo du 2 novembre 2026 (`1d11e985…`, 49 965 238 octets), préparé dans `Saved/Cosmetics/saturnfn-logo-20261102/`, est publié dans le manifeste avec le launcher 1.3.0-arena.20. Il reprend le pak distribué `8485e9d7…` et remplace uniquement les pixels DXT1 du fond : les 168 autres fichiers, la définition de texture et ses métadonnées restent identiques. Les effets originaux de la hache sont conservés ; ne pas repartir de la recette de base pour cette mise à jour. Voir [NIAGARA.md](NIAGARA.md#logo-du-2-novembre-2026).

Vérifié en jeu le 30 octobre 2026, avec l’ancien fond : carte bleue SaturnFN et « SÉRIE SATURNFN | OUTIL DE COLLECTE » au casier ; la série, le fond et le matériau de boutique se chargent dans le client. La hache n'était pas dans la boutique locale du jour : la tuile et le fond de boutique n'ont pas encore été vus à l'écran.

## Rendu et compatibilité

Un [outil expérimental pour les shaders originaux](SHADERS.md) extrait les programmes Direct3D, inspecte les shader maps, teste du MSL sur le GPU et prépare l'import de paquets recompilés Mac. Le shader original n'est pas encore utilisable en jeu : voir les résultats et limites vérifiés dans cette recette.

Le mesh, ses sockets, les textures, les sons et les mouvements proviennent des assets 17.40. Le matériau utilise une permutation **déjà compilée pour Mac 13.40** avec émissif et masque FX activés, en conservant les couleurs des runes source. Les Niagara disponibles dans le pak sont des adaptations natives 13.40 explicitement indiquées dans le descripteur : ils ne reproduisent pas la simulation originale 17.40.

Un portage exact de `M_HistorianMale`, de sa progression de glace réactive et du Niagara 17.40 demanderait les graphes éditables et une compilation sous un éditeur UE4 compatible avec le build Mac : shaders Metal, maps de shaders/permutations, bytecode VM Niagara et, si nécessaire, AnimBP de l'arme. Copier des shaders Windows cuits n'effectue pas cette conversion. L'émote intégrée et la métadonnée de fondu absente de la 13.40 sont omises ; le cadrage/rotation/échelle du casier sont repris des propriétés originales.

## VPS : préparer sans déployer

Le manifeste généré `Saved/Cosmetics/leviathan/cosmetic-manifest.json` contient ID, chemins, noms FR/EN, descriptions, rareté, série (`SaturnFNSeries`) et icônes. Le module `Tools/Lobby/cosmetic-ports.js` le fusionne avec les données natives en refusant d'écraser un ID existant. Il peut être enregistré dans le dossier de données VPS avec `registerCosmeticPorts(savedDir, manifest)` avant de redémarrer le service.

Les scripts `Server/Multiplayer/deploy/deploy.sh` et `install.sh` savent transporter le helper et le manifeste optionnel. **Aucun déploiement n'est effectué par la reconstruction**. Avant un déploiement ultérieur, utiliser la procédure du serveur et renseigner son hôte/dossier de données ; le pak doit également être distribué par le launcher pour que les clients puissent charger le nouvel objet. Voir la documentation de déploiement existante pour les paramètres de connexion.

Après accord explicite, la commande existante de déploiement est :

```sh
bash Server/Multiplayer/deploy/deploy.sh "$SATURN_VPS_SSH_TARGET" "$SATURN_VPS_DOMAIN"
```

Elle prend `utilisateur@hôte` et le domaine du service, copie le catalogue préparé ainsi que le manifeste, puis installe et redémarre le service. Pour la boutique, le chargement du manifeste fournit les métadonnées et l'ID au générateur de catalogue ; une entrée de vente/rotation ne doit être ajoutée que si ce cosmétique doit effectivement être vendu. Les comptes soumis à la politique de casier complet obtiennent le nouvel ID par la même logique que les autres cosmétiques. Pour l'offrir à un compte : `saturnfn-admin give <compte> "Hache Léviathan"` (ou `saturnfn` pour toute la série, `saturnfn-admin saturnfn` pour la liste) ; voir `docs/vps-installation.md`.
