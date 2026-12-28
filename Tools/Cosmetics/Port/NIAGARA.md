# Effets Niagara d'origine — portage 17.40 → 13.40

Les Niagara livrés aujourd'hui sont des clones renommés de la pioche native **Celestial** (`effects.mode: native-13-adapter` dans `configs/leviathan.json`), d'où l'effet violet « galaxie ». Ce document suit le portage des vrais effets de la hache Léviathan.

## Ce que contient l'original (17.40)

`/Game/Weapons/FORT_Melee/Pickaxe_HistorianMale/FX/` :

| Asset | Contenu |
| --- | --- |
| `NS_…_Frontend_V2` (casier) | 9 émetteurs : Frost, Frost_Blade, Glow, Glow_Blade, Spark, Spark_Blade, Spark_Drop (sprites), Ice_Mesh (mesh), Ice_Light (lumière) |
| `NS_…_Idle` | mêmes 9 émetteurs, version en main |
| `NS_…_Swing`, `NS_…_AnimTrail` | rubans attachés au mesh squelettique |
| `NS_…_Impact` | 5 émetteurs : éclats, flash, fumée, gouttes |
| `M_Pickaxe_HistorianMale_Ice`, `MI_…_Ice`, `MI_…_Glow` | matériaux des particules (à porter avec le pont de shaders) |
| `SM_Pickaxe_HistorianMale_Ice` | mesh statique de la coque de glace |

Tous les émetteurs sont en **simulation CPU** (`ENiagaraSimTarget::CPUSim`) : aucun compute shader. La VM Niagara a les mêmes 96 opcodes `EVectorVMOp`, dans le même ordre, et le même encodage. En revanche, **les offsets de constantes du bytecode doivent être remappés**, parce que les tables de constantes moteur ont changé de taille (voir « Tables de constantes de la VM »).

## Format, mesuré sur `Frontend_V2`

- `lib/unversioned.js` lit les 99 exports sans reste. Les structs natives propres au 17.40 sont :
  - `NiagaraVariableBase` = `FName Name` + `NiagaraTypeDefinition` (struct sans version : `ClassStructOrEnum`, `UnderlyingType`), le `TypeDefHandle` du registre global étant sérialisé comme la définition complète ;
  - `NiagaraVariableWithOffset` = base + `int32 Offset` ;
  - `NiagaraVariable` = base + `TArray<uint8> VarData`.
- Après les propriétés : les 4 octets du drapeau GUID d'objet partout. `NiagaraSpriteRendererProperties` a 4 octets de plus (à identifier). `NiagaraSystem` ajoute `int32 N` + N × `FNiagaraEmitterCompiledData` (struct sans version). Les `NiagaraScript` n'ont **pas** de shader map.
- Le 13.40 écrit ces mêmes structs en **propriétés balisées imbriquées** (`Offset`, `Name`, `TypeDef{ClassStructOrEnum, UnderlyingType}`, `VarData`).
- `lib/zen-imports.js` résout les 49 imports : classes et types `/Script`, plus les assets via le `GlobalImportIndex` (octet +56 de chaque export) des paquets candidats. Les ids `0xFFFF…` sont des imports retirés.

## Différences de schéma utilisées (17.40 → 13.40)

Schéma 13.40 obtenu depuis le jeu en cours d'exécution : `MacReflectProbe <pid> --with-host struct:/Script/<Module>.<Nom>` (enregistré dans `Saved/Cosmetics/leviathan/fx/schema13.json`).

| 17.40 | 13.40 | Règle |
| --- | --- | --- |
| `NiagaraVMExecutableData.UnoptimizedByteCode` (les seuls octets présents) | `ByteCode` | renommer |
| `NiagaraVMExecutableData.CompileTags`, struct `NiagaraCompilerTag` | absents | ignorer |
| `NiagaraMeshRendererProperties.Meshes[]` (`NiagaraMeshRendererMeshProperties`) | `ParticleMesh` unique | `Meshes[0].Mesh` → `ParticleMesh` |
| `NiagaraEmitterCompiledData.EmitterInstanceSeedVar` | absent | ignorer |
| `NiagaraVariableAttributeBinding.bBindingExistsOnSource` | absent (13.40 : `BoundVariable`, `DataSetVariable`, `DefaultValueIfNonExistent`) | ignorer ; les bindings cuits ne portent que des valeurs par défaut |

Le format sans version omet les propriétés égales au CDO : les champs absents prennent donc les valeurs par défaut des classes 13.40.

## Assets référencés absents du 13.40

`MI_Pickaxe_HistorianMale_Glow`, `MI_Pickaxe_HistorianMale_Ice`, `SM_Pickaxe_HistorianMale_Ice` (à porter), `FXType_Pickaxe_Looping` (`NiagaraEffectType`, peut rester nul), `FortniteNPC` (`NiagaraParameterCollection`, à vérifier). Présents : `DefaultSpriteMaterial`, `MI_IceTrail_FrostyMystery`, `TilingCurl32`. Pour `Impact`, `MI_SparkRound_01_BasicWhite` manque aussi.

## Convertisseur

`lib/niagara-convert.js` → `convertNiagaraSystem({ source, template, mappings, schema13 })` :

- `lib/tagged-writer.js` écrit les propriétés balisées depuis l'arbre typé : règles `RULES` (bytecode, mesh), champs absents du schéma 13.40 écartés et comptés, références remappées ;
- `lib/legacy-writer.js` produit un paquet neuf (en-tête copié de `NS_Celestial_F_Idle`, tables générées, `uexp` terminé par `C1832A9E`) ;
- dépendances EDL selon le motif natif : CBS = objets référencés, SBC = classe + `Default__`, CBC = outer.

Sur `Frontend_V2` : 99/99 exports relus par `lib/tagged.js`, mêmes tailles de données natives qu'un paquet natif, 49 imports au format 13.40. Seuls les champs prévus sont écartés (`bBindingExistsOnSource` ×76, `CompileTags` ×18, `EmitterInstanceSeedVar` ×9). Sortie : `Saved/Cosmetics/leviathan/fx/converted/`, pak de test `Saved/Cosmetics/leviathan/shaders/experiments/niagara-v1/` (hache corrigée + `Frontend_V2` converti).

Premier essai en jeu (29 octobre) interrompu : le client a reçu une demande de fermeture (« Closing by request ») avant l'écran de mode, donc le système n'a pas été chargé. Le pak fonctionnel (`experiments/prepass`) a été réinstallé.

## Essais en jeu (29 octobre)

- **`Frontend_V2` converti se charge** (`MacReflectProbe load:`) : 9 emitter handles, scripts système, données compilées et paramètres exposés présents. Seules erreurs : les 5 paquets absents (`SM_…_Ice`, `MI_…_Ice`, `MI_…_Glow`, `FXType_Pickaxe_Looping`, `FortniteNPC`). Le casier 13.40 ne l'utilise pas : il joue **`NS_Pickaxe_HistorianMale_Idle`**.
- **`Idle` converti** (`experiments/niagara-v2`, 96/96 relus) : le client **plante** à l'arrivée dans le lobby, dès que l'effet est instancié. C'est un `SIGSEGV` à l'adresse `0x98` (pointeur nul), juste après les erreurs d'imports manquants (log : `Saved/Cosmetics/leviathan/fx/crash-idle-v2.log`). Suspects : une référence restée nulle à cause d'un asset absent, comme la collection `FortniteNPC` (`CachedParameterCollectionReferences`), `ParticleMesh` nul du renderer `Ice_Mesh` ou les matériaux. Le pak fonctionnel `experiments/prepass` est réinstallé.

## Cause du crash de `Idle` (pile décodée, 29 octobre)

Le crash vient de la collection **`FortniteNPC`** absente. Le mesh et les matériaux absents n'y sont pour rien.

- Décalage ASLR de ce lancement : `0x2eec000`, donc RVA = adresse affichée − `0x2eec000`. Il a été trouvé en exigeant que chaque adresse de retour suive un `call` : 21 frames sur 21 concordent.
- Frame 0, RVA `0x12a45f8` dans la fonction `0x12a45e0`, `FNiagaraParameterStore::Bind(DestStore, …)` : bindings de 0x38 octets à `this+0x50`, `DestStore->SourceStores.AddUnique(this)` à `+0x60`. Ici `this = 0x40`, d'où la lecture à `0x98`.
- Frame 1, fonction `0x12e38e0`, initialisation de l'émetteur : elle parcourt `UNiagaraScript+0x290` (`CachedParameterCollectionReferences`) des scripts spawn et update. Pour chaque collection, elle appelle le world manager (`0x1012ea340`) puis `GetParameterCollection(Collection)` (`0x1012eea30`), prend `+0x40` (`ParameterStorage` de l'instance) et appelle `Bind`. **Le résultat n'est pas testé** : une collection nulle donne une instance nulle, soit `this = 0x40`.
- Tout script dont `CachedParameterCollectionReferences` contient une entrée nulle (paquet absent) fait donc planter le 13.40 à l'instanciation.

Correction : `dropMissingCollections` retire ces collections si leur paquet n'est fourni ni par le 13.40 ni par notre pak. `FortniteNPC` est maintenant portée (voir plus bas), la règle ne sert donc plus que de garde-fou.

## Deuxième crash : tables de constantes de la VM (29 octobre)

Une fois `FortniteNPC` retirée, `Idle` a planté dans l'interpréteur VectorVM : `SIGSEGV` à `0x20`, RVA `0x7827c1a` dans la fonction `0x7822580`, sur un thread de tâches (log `fx/crash-idle-v3.log`). L'instruction `outputdata_half` lisait une constante : la boucle `GetConstant` parcourt `ConstantTableSizes` (`ctx+0x20`) **sans borne** et a lu une table nulle, parce que l'offset dépassait toutes les tables.

`lib/vectorvm.js` décode le bytecode (vérifié sur les 20 scripts 17.40 et les natifs 13.40, chaque programme se termine exactement sur `done`). Particularités de l'encodage :

- chaque opérande est un u16 : un registre, ou un offset en octets dans les tables de constantes ;
- le bit *i* de l'octet de types marque la source *i* comme constante, **sauf** pour `outputdata_*` (bit 0 = la valeur) ;
- pour `external_func_call`, l'index de fonction tient sur un u8 ; le nombre d'entrées vient de `InputParamLocations` et le bit 15 marque une entrée **registre** ;
- l'opérande de `enter_stat_scope` est une constante (un littéral).

### Tables de constantes de la VM

Disposition par script : particules `[Global, System, Owner, Emitter, External]` (deux fois, image courante puis précédente, pour `ParticleSpawnScriptInterpolated`), puis les littéraux ; scripts système `[Global, External]` puis les littéraux. `External` = `ScriptExecutionParamStore.ParameterSize` (non paddé).

| Table | 17.40 | 13.40 |
| --- | --- | --- |
| Global | 32 | 16 |
| System | 48 | 32 |
| Owner | 496 | 496 |
| Emitter | 32 | 32 (pas d'`EmitterInstanceSeed`) |

Mesures : par exemple `addi(c580, exec_index)` en 17.40 (`Emitter+4`, `TotalSpawnedParticles`) correspond à `addi(c548, …)` dans le natif Celestial. Les littéraux commencent à 608 en 17.40 et à 576 en 13.40 ; Owner+400 (`Position`) est à 480 en 17.40 et à 448 en 13.40.

`lib/niagara-constants.js` (`remapConstants`) déplace chaque opérande constant. Il remplace `EmitterInstanceSeed` (+20) par `EmitterRandomSeed` (+16) et refuse les champs sans équivalent : `EngineRealTime`/`QualityLevel` (Global ≥ 16) et tout System, dont l'ordre n'est pas vérifié puisqu'aucun script porté ne le lit.

## Assets portés avec le même convertisseur

`convertPackage` (alias `convertNiagaraSystem`) convertit toute classe dont le schéma 13.40 est connu. `schema13.js <pid> <schema13.json> /Script/…` ajoute des schémas depuis le jeu en cours (`struct:` du probe).

- `FortniteNPC` (`NiagaraParameterCollection` + `Default Instance`) : l'archétype `Default__NiagaraParameterCollection.Default Instance` est un sous-objet de CDO, dont la classe vient de l'export qui l'utilise. Le 13.40 n'a pas `SourceMaterialCollection` : les valeurs restent celles de l'instance par défaut. Un seul paramètre est lu par `Idle` (`FortniteActiveTimeOfDay`).
- `MI_Pickaxe_HistorianMale_Glow` : MIC de `M_Cratebot_ReviveEyeGlow` (présent en 13.40, translucide, `bUsedWithNiagaraSprites`). Converti seul, il perd sa permutation statique 17.40 (shader maps inline, 31 Ko), avec `bHasStaticPermutationResource` et `BasePropertyOverrides`, et rend avec les shaders du parent, en translucide. Depuis le 31 octobre, cette permutation additive est portée par le pont de shaders (voir « Glow additif d'origine ») : la conversion ci-dessous ne sert plus qu'à produire `Idle`.

Commande (les dépendances d'abord, car un paquet déjà présent dans la racine du pak compte comme disponible) :

```
node Tools/Cosmetics/Port/niagara.js Saved/Cosmetics/leviathan/shaders/experiments/niagara-v3/out \
  /Game/Weapons/FORT_Melee/Pickaxe_HistorianMale/FX/MI_Pickaxe_HistorianMale_Glow=/Game/Characters/Player/Male/Medium/Bodies/M_MED_Ice_King/FX/MI_IceTrail_FrostyMystery \
  /Game/Effects/Niagara/ParameterCollections/FortniteNPC /Game/Weapons/FORT_Melee/Pickaxe_HistorianMale/FX/NS_Pickaxe_HistorianMale_Idle \
  --source-build "/Volumes/ExampleDrive/builds/Fortnite_17_40_CL-17269705" --target-build "/Volumes/ExampleDrive/13.40-CL-14190742-Mac" \
  --source-keys Saved/Port/work/keys17.json --target-keys Saved/Lobby/keys.json --mappings Saved/Port/work/research17/mappings17.usmap \
  --schema13 Saved/Cosmetics/leviathan/fx/schema13.json --template /Game/Weapons/FORT_Melee/Pickaxe_Celestial_Female_1h/FX/NS_Celestial_F_Idle --work Saved/Cosmetics/leviathan
```

## Mesh statique (coque de glace)

`lib/static-mesh.js` (`convertStaticMeshTail`, utilisé par `TAILS.StaticMesh`) réécrit les données natives d'un `UStaticMesh` 17.40. La disposition a été mesurée sur `SM_Cratebot_ReviveBeam` (13.40, 3 LODs, lu jusqu'au dernier octet) et sur `SM_Pickaxe_HistorianMale_Ice` (17.40).

Les deux versions ont en commun :

- l'en-tête : strip flags, `bCooked`, `BodySetup`, `NavCollision`, `LightingGuid`, sockets ;
- chaque LOD : sections, buffers de positions, tangentes et UV, couleurs, 4 index buffers (`b32Bit`, octets, `bShouldExpandTo32Bit`), échantillonneurs par section et pour le mesh, puis 3 tailles ;
- après les LODs : `NumInlinedLODs`, champ de distance par LOD, `Bounds`, `bLODsShareStaticLighting`, 8 `ScreenSize`, SpeedTree, puis `StaticMaterials` natifs (référence et FName remappées).

Ce que la cuisson 17.40 Windows ajoute, et que le convertisseur retire :

- un `int32` après les sockets (0) ;
- un 4ᵉ booléen par section ;
- les données de ray tracing (13.40 Mac : drapeau de classe 8 = strippé) ;
- un champ de distance vide, écrit comme absent.

Les exports `BodySetup` sont retirés (`DROPPED_CLASSES`) : leur physique cuite 17.40 n'est pas lisible en 13.40, et la référence devient nulle. Le résolveur d'imports accepte aussi `/Engine/` (slot de matériau `WorldGridMaterial`).

`M_Pickaxe_HistorianMale_Ice` est un matériau complet, translucide et éclairé, porté par le pont de shaders depuis le 30 octobre (voir « Matériau de glace d'origine »). Avant ce portage, `--substitute` le remplaçait par le natif `M_IceShardParticleColor` (`bUsedWithNiagaraMeshParticles`, Masked/Subsurface, double face) :

```
--substitute /Game/Weapons/FORT_Melee/Pickaxe_HistorianMale/FX/M_Pickaxe_HistorianMale_Ice.M_Pickaxe_HistorianMale_Ice=/Game/Effects/Fort_Effects/Materials/Ice/M_IceShardParticleColor.M_IceShardParticleColor
```

Ordre de conversion : `MI_…_Glow` (modèle `MI_IceTrail_FrostyMystery`), `FortniteNPC`, `SM_…_Ice` (modèle `/Game/Characters/NPCs/Cratebot/Effects/SM_Cratebot_ReviveBeam`), le matériau de glace (pont de shaders), puis `NS_…_Idle`, désormais sans substitution.

## Résultat au casier (29 octobre, `experiments/niagara-v3`)

**L'effet `Idle` d'origine tourne sans crash, avec la coque de glace** (pak de test `2015ee3a…`). Avec ce pak, le seul paquet absent est `FXType_Pickaxe_Looping`.

| Capture | Contenu |
| --- | --- |
| `fx/idle-v3-locker.png` | sans matériau Glow : damier gris |
| `fx/idle-v3b-locker.png` | étincelles seules |
| `fx/idle-v3c-ice-locker.png`, `fx/idle-v3d-ice-locker.png` | coque de glace et étincelles |

Ce qui se voit :

- le mesh de glace d'origine recouvre la lame et le haut du manche, et reste stable entre deux captures ;
- les étincelles de givre (Spark, Spark_Blade, Spark_Drop) tombent de la lame ;
- les sprites Glow sont translucides au lieu d'additifs, et à peine visibles.

Le pak fonctionnel `e749ef0e` a été réinstallé après chaque test.

## Matériau de glace d'origine (30 octobre, `experiments/ice-v1`)

**`M_Pickaxe_HistorianMale_Ice` d'origine rend au casier, translucide et émissif, sans crash** (pak de test `4206df90…`, captures `fx/idle-ice-v1-locker.png` et `fx/idle-ice-v1b-locker.png`, stables). Par rapport à `fx/idle-v3b-locker.png` (sans coque), un voile givré cyan recouvre la tête, la lame et le haut du manche. Il est marbré par `T_Smoke_Puff_Tile_Up`, et la gravure de la lame reste visible au travers. Le substitut opaque n'est plus utilisé : `Idle` est converti sans `--substitute` et importe `M_Pickaxe_HistorianMale_Ice<Material>`. Le pak fonctionnel `e749ef0e` a été réinstallé ensuite.

### Ce qui est porté

- **Un vrai export `Material`, au chemin d'origine.** `metal-candidate.js` avec `outputClass: "Material"` convertit les propriétés 17.40 par `convertPackage` :
  - `BLEND_Translucent`, écrit en octet nommé comme le 13.40 natif ;
  - `bUsedWithNiagaraMeshParticles` ;
  - `CachedExpressionData`, avec `RuntimeEntries` → `Entries`, et ses références à `T_Smoke_Puff_Tile_Up` et `SmoothStep`, présents en 13.40.

  Les entrées du graphe (`EmissiveColor`…) sont retirées. La queue native est remplacée par les shader maps traduits (`nativeTails`). `lib/unversioned.js` lit maintenant les entrées de matériau, qui ont un sérialiseur natif : c'était la cause du « Invalid container size » sur `DefaultLayers`.
- **3 programmes sur 29.** Le shader map source `dc0a327a…` (SM5, Chunk10) contient 29 programmes. On ne porte (`shaderTypes`) que les 3 types que le rendu 13.40 demande pour ce matériau :
  - `TBasePassVSFNoLightMapPolicy` (`eaa8f92d…`) ;
  - `TBasePassPSFNoLightMapPolicy` (`f267f3d5…`) ;
  - `TBasePassPSFNoLightMapPolicySkylight` (`b65f117a…`).

  Seule la vertex factory `FNiagaraMeshVertexFactory` est portée : le modèle 13.40 n'a pas la variante `Ex`. Les politiques `Simple*` (rendu forward simple), `SelfShadowedTranslucency` et `TranslucencyShadowDepth` ne servent qu'avec `bCastVolumetricTranslucentShadow`, absent d'un composant Niagara.
- **Modèle natif `M_Sprite_Master`.** `/Game/Effects/Niagara/MasterMaterials/Sprite/M_Sprite_Master` est translucide, DefaultLit, en qualité 1 seule, avec les mêmes types pour Niagara mesh. Ses objets shader CPU sont gardés tels quels. Les SRT produites doivent être identiques aux siennes, ce que le script vérifie.

### Liaisons (`experiments/ice-v1/research/build-bound.js`)

| Buffer | 17.40 → 13.40 |
| --- | --- |
| View | Offsets par nom (même table que la hache). Ressources 56–59 → 55–58 (`DistantSkyLightLut`, `CameraAerialPerspectiveVolume`). SkyIrradiance : SRV → `float4[7]` inline à 2896, lecture `float3` du 7ᵉ coefficient acceptée. |
| Primitive | Identique. |
| TranslucentBasePass | `Shared` (octets 0–2047 : Forward, Reflection, PlanarReflection, Fog) identique. Ressources aplaties par offset : Fog 26–28 identiques, `TranslucencyLightingVolumeAmbientInner/Outer` 56/58 → 75/77 (`SceneTextures` passe de 13 à 36 ressources). |
| NiagaraMeshVF | Par nom, offsets décalés, `RotationDataOffset` → `TransformDataOffset`. Membres 17.40 sans équivalent → constantes : `PivotOffset` 0 et `MeshScale` 1 (valeurs du renderer `Ice_Mesh`), `Default*` (couleur 1, rotation identité, échelle 1, vitesse 0, paramètre dynamique 1). |
| Material | Identique : expressions uniformes d'origine, hash de layout `0x05d808f7`. |
| `$Globals` | `SortedIndicesOffset` 16 → 0 (tableau `h`, slot 7). |

Deux membres View 17.40 absents du 13.40 deviennent des constantes :

- `RealTimeReflectionCapture` = 0, car cette fonction n'existe pas en 13.40 ;
- `SkyAtmosphereCameraAerialPerspectiveVolumeSizeAndInvSize`, lu seulement sur ce chemin mort.

Layouts mesurés :

- 17.40 : `uniform-layout.js source` sur l'exe Windows. Le lecteur PE accepte maintenant un offset nul écrit depuis `eax` (`FFogUniformParameters`).
- 13.40 : `MacReflectProbe <pid> uniform-layout:<struct>:104`. Avec l'offset explicite du tableau de membres, les structs imbriquées se lisent aussi.

### Commandes

`E=Saved/Cosmetics/leviathan/shaders/experiments/ice-v1`, avec les options de builds et de clés habituelles :

```
node Tools/Cosmetics/Port/shader-bridge.js extract $E/ice-descriptor.json … --work $E/work --no-setup --shader-map dc0a327ad021660ed6f1ead1f1a43436928ccca5
node Tools/Cosmetics/Port/shader-bridge.js translate $E/work/shaders/extract-report.json --tools Saved/Cosmetics/Tools/translators --output $E/translated
node $E/research/build-bound.js
node Tools/Cosmetics/Port/shader-candidate.js $E/candidate-job.json
```

Ensuite :

1. copier `niagara-v3/out` dans `$E/out` ;
2. y superposer `$E/candidate/FortniteGame` (matériau + metalmap, qui contient déjà les programmes de la hache) ;
3. relancer la commande `niagara.js` ci-dessus, sans `--substitute` ;
4. écrire le pak avec `writePak($E/out, $E/z_SaturnPickaxes_P.pak)`.

## Glow additif d'origine (31 octobre, `experiments/glow-v1`)

**Les sprites Glow et Glow_Blade de `Idle` rendent en additif au casier, avec la permutation statique d'origine de `MI_Pickaxe_HistorianMale_Glow`, sans crash.** Pak de test `9bb3bf5c…`, captures `fx/idle-glow-v1-locker.png` et `fx/idle-glow-v1b-locker.png`, stables. On y voit un léger halo bleu autour de la tête : c'est l'intensité voulue (voir « Diagnostic »). Le pak fonctionnel `e749ef0e` a été réinstallé ensuite.

### Ce qui est porté

- **La vraie instance, avec sa propre permutation statique.** `metal-candidate.js` avec `outputClass: "MaterialInstanceConstant"` lit les shader maps traduits dans le MIC 17.40 lui-même. Ses propriétés sont converties par `convertPackage` :
  - parent `M_Cratebot_ReviveEyeGlow` ;
  - paramètres et `CachedReferencedTextures` (`AthenaCurveAtlas01`, `T_Vert_Gradient_Soft`) ;
  - `bHasStaticPermutationResource` ;
  - `BasePropertyOverrides` avec `BLEND_Additive` et `MSM_Unlit`, écrits en octets nommés comme en 13.40.

  `convertPackage` ne garde ces trois propriétés que si le MIC reçoit un `nativeTails`. Le parent 17.40 ne fournit que les hashes de noms de paramètres, sauf `SelectionColor` et `RefractionDepthBias`, qui viennent du modèle natif.
- **2 programmes sur 36.** Le shader map `29b02e0e…` (SM5, qualité « toutes ») couvre 6 vertex factories. Seule `FNiagaraSpriteVertexFactory` (`b6bf0016cf23675c`) est portée, avec les 2 types qu'un matériau Unlit translucide demande :
  - `TBasePassVSFNoLightMapPolicy` (programme `2e736920…`) ;
  - `TBasePassPSFNoLightMapPolicy` (`6e39af0c…`).

  En 17.40, les 4 variantes PS du base pass partagent ce même programme, et les 2 VS aussi. Les types propres au 17.40 (ray tracing, compute) sont exclus.
- **Modèle natif : le parent 13.40.** `M_Cratebot_ReviveEyeGlow` est translucide, Unlit, en qualité 1. Il a la vertex factory sprite et lit la même collection de paramètres. Ses objets shader CPU, y compris le slot de `MaterialCollection0` (3 dans le PS), sont réutilisés tels quels.
- **La collection de paramètres « Time of Day ».** C'est `/Game/Packages/Fortress_SharedMaterials/GlobalMaterialParameters/FortniteMaterialParameters`, dont le `StateId` diffère entre les builds : `9a8242d8…` en 17.40, `3a05e21b…` en 13.40.
  - `decodeUniformExpressions` lit maintenant la liste `parameterCollections` (des `FGuid` à l'offset 320) ;
  - `writeUniformExpressions13` l'écrit au lieu de la refuser ;
  - `transplantMaterial13` remplace chaque `StateId` 17.40 par le 13.40 (option de job `parameterCollections`). Il exige que le modèle lise les mêmes collections dans le même ordre, puisque ses objets shader lient le buffer de la N-ième collection.
- **Préshader.** La seule lecture de taille de texture vise l'atlas de courbes, figé à `[256, 256, 1]`. En 13.40, la ligne `TOD_Curve` = 194 de cet atlas est bien `Curve_TimeOfDay`, la même que celle du parent 13.40.

### Liaisons (`experiments/glow-v1/research/build-bound.js`)

| Buffer | 17.40 → 13.40 |
| --- | --- |
| View, Primitive | Comme pour la glace. VS : `CameraAerialPerspectiveVolume` + échantillonneur 58/59 → 57/58 ; `RealTimeReflectionCapture` = 0. |
| TranslucentBasePass | `Shared` identique (brouillard, octets < 2048). Ressources : `Fog.IntegratedLightScattering` 28 → 28, `SceneDepthTexture` 36 → 37, `PointClampSampler` 47 → `SceneDepthTextureSampler` 38. Le 13.40 donne à chaque scene texture son propre échantillonneur (point clamp). |
| NiagaraSpriteVF | Par nom (544 → 224 octets), `DefaultPivotOffset` → `PivotOffset`. Membres 17.40 sans équivalent → constantes : `PivotOffsetDataOffset` = -1, `Default*` aux valeurs du renderer 17.40 pour un attribut non lié (taille 50, échelle UV 1, couleur 1, facing (1,0,0), alignement (0,0,1), le reste 0). |
| NiagaraSpriteVFLooseParameters | Identique : mêmes membres, même hash de layout. |
| MaterialCollection0 | Par nom de paramètre. Les scalaires sont tassés par 4, puis viennent les vecteurs (17.40 : 94 + 61, 13.40 : 83 + 58). `TimeOfDay_0-1` 0 → 0, `FortniteActiveTimeOfDay` float4 24 → 21. |
| Material | Identique : expressions uniformes d'origine, hash de layout `0x044808f7`. |

Les PS et VS additifs lisent moins de ressources de passe que le modèle translucide, qui a par exemple le cubemap de brouillard dans le VS. Le script exige donc que les tables de ressources soient un **sous-ensemble** de celles du modèle, au lieu d'une égalité stricte.

Layouts mesurés : `uniform-layout.js source` pour `FNiagaraSpriteUniformParameters` et `FNiagaraSpriteVFLooseParameters` sur l'exe Windows, puis `MacReflectProbe <pid> uniform-layout:<struct>:104` pour le 13.40. La collection est lue dans les paquets des deux builds (`research/collection*-FortniteMaterialParameters.json`).

### Diagnostic : la faible intensité est d'origine

Deux variantes de diagnostic du PS (`research/debug-variant.js`, captures `fx/idle-glow-v1-debug-quadrants.png` et `fx/idle-glow-v1-debug-gauge.png`) affichent les facteurs de la couleur finale.

- **Les sprites sont dessinés en additif.** Le PS écrit un alpha de sortie nul, et le rouge de diagnostic s'ajoute pourtant au fond bleu (rose). En translucide, ces sprites seraient invisibles.
- **Brouillard ≈ 1, fondu de profondeur ≈ 1, luminance de la couleur entre 0,3 et 1, alpha des particules ≤ 0,05.**
- **Le script de spawn 17.40 de l'émetteur Glow l'explique** (désassemblé avec `lib/vectorvm.js`) :
  - couleur = Σ poids horaire × couleur, soit (0,05 ; 0,335 ; 1) le jour et (0,35 ; 0,5667 ; 1) aux autres moments ;
  - **alpha = 0,05 × courbe(âge)**, les poids horaires étant `FortniteActiveTimeOfDay` de la collection `FortniteNPC`.

  Chaque sprite ajoute donc au plus environ 5 % de sa couleur : `Idle` (la version en main) donne une lueur discrète par conception.

### Commandes

`E=Saved/Cosmetics/leviathan/shaders/experiments/glow-v1`, avec les options de builds et de clés habituelles :

```
node Tools/Cosmetics/Port/shader-bridge.js extract $E/glow-descriptor.json … --work $E/work --no-setup --shader-map 29b02e0e973df9116f69aa6d3327648aa616f241
node Tools/Cosmetics/Port/shader-bridge.js translate $E/work/shaders/extract-report.json --tools Saved/Cosmetics/Tools/translators --output $E/translated
node $E/research/template-bindings.js /Game/Characters/NPCs/Cratebot/Effects/M_Cratebot_ReviveEyeGlow $E/research/revive-eye-glow-bindings.json
node $E/research/build-bound.js
node Tools/Cosmetics/Port/shader-candidate.js $E/candidate-job.json
```

`glow-descriptor.json` a pour `sourceMaster` le MIC lui-même. Le job ajoute ses programmes au metalmap de `experiments/ice-v1/candidate`, qui contient déjà la hache et la glace. Ensuite :

1. copier `ice-v1/out` dans `$E/out` ;
2. y superposer `$E/candidate/FortniteGame` (MIC + metalmap) ;
3. écrire le pak avec `writePak($E/out, $E/z_SaturnPickaxes_P.pak)`.

`Idle` n'est pas reconverti : il importe déjà `MI_Pickaxe_HistorianMale_Glow<MaterialInstanceConstant>`.

## Effets de coup d'origine (31 octobre, `experiments/fx-v1`)

`Swing` (traînée du coup), `AnimTrail` (rubans de l'animation) et `Impact` (éclats, flash, fumée, gouttes) sont convertis depuis le 17.40 avec le même convertisseur. Ils se chargent sans erreur dans le client ; seuls les `FXType_*` (types d'effet) restent absents, comme pour `Idle`. Le test de frappe en partie a été interrompu à la demande de l'utilisateur, qui a validé l'envoi tel quel.

Ce qu'il a fallu ajouter :

- **Schémas 13.40** lus sur le client lancé (`schema13.js`) : `NiagaraRibbonRendererProperties`, les interfaces de courbes (`ColorCurve`, `VectorCurve`, `Vector2DCurve`, `Vector4Curve`), `NiagaraID`, `Quat`, `RichCurve`, `RichCurveKey`.
- **UV des rubans** (`RULES.NiagaraRibbonRendererProperties`) : le 17.40 regroupe chaque canal dans `UV<N>Settings`, le 13.40 a des champs plats `UV<N>TilingDistance/Scale/Offset`. Un UV étiré est le défaut 13.40 ; les modes répétés gardent leur `TilingLength` (100 par défaut). Ici, seul l'UV1 de `AnimTrail` est répété (100).
- **`System+12` de la VM** (âge du système), lu par le module d'`Impact` : les impacts natifs 13.40 (`NS_SpaceWanderer_Impact_*`) exécutent le même module, `add(Emitter+12)` puis `mad(System+12, -5)`, donc l'offset ne bouge pas. Les autres champs System restent refusés.
- **4 matériaux postérieurs au 13.40**, convertis comme MIC sur leur parent 13.40, qui existe, avec des textures toutes présentes :
  - `MI_SparkRound_01_BasicWhite`, `MI_Particle_Flare_HotCenter_Flicker_TarMale` et `MI_Pickaxe_HighTower_Mango_Trail` n'ont pas de permutation statique ;
  - `MI_Emote_Keeper_Dream_Hook_Trail` (traînée du `Swing`) en a une. Elle met `Use a fixed color` à faux, donc dégradé `Base Color A/B/C` blanc, alors que son parent 13.40 `M_Contrail_LuckOfTheIrish`, plus ancien, compile la couleur fixe `Main color`, violette dans ce MIC. **La traînée du coup sort donc violette au lieu de blanche.** Pour la rendre fidèle, il faudrait passer cette permutation par le pont de shaders (vertex factory des rubans), comme le Glow.

Commande, dans l'ordre (matériaux puis systèmes), avec les options habituelles et `T=/Game/Characters/Player/Male/Medium/Bodies/M_MED_Ice_King/FX/MI_IceTrail_FrostyMystery` :

```
node Tools/Cosmetics/Port/niagara.js $F/out \
  /Game/Effects/Fort_Effects/Emotes/Keeper_Dream_Hook/MI_Emote_Keeper_Dream_Hook_Trail=$T \
  /Game/Weapons/FORT_Melee/Pickaxe_HighTower_Mango_Blue_1h/FX/MI_Pickaxe_HighTower_Mango_Trail=$T \
  /Game/Weapons/FORT_Melee/Pickaxe_Tar_Male/FX/MI_Particle_Flare_HotCenter_Flicker_TarMale=$T \
  /Game/Effects/Niagara/MasterMaterials/Sprite/MI_SparkRound_01_BasicWhite=$T \
  /Game/Weapons/FORT_Melee/Pickaxe_HistorianMale/FX/NS_Pickaxe_HistorianMale_Swing \
  /Game/Weapons/FORT_Melee/Pickaxe_HistorianMale/FX/NS_Pickaxe_HistorianMale_AnimTrail \
  /Game/Weapons/FORT_Melee/Pickaxe_HistorianMale/FX/NS_Pickaxe_HistorianMale_Impact … \
  --template /Game/Weapons/FORT_Melee/Pickaxe_Celestial_Female_1h/FX/NS_Celestial_F_Idle
```

## Livré aux joueurs

**Depuis le launcher 1.3.0-arena.18, le pak de la hache est servi par le VPS** et n'est plus inclus dans le launcher. Le manifeste des releases le décrit dans `cosmetics` (nom, URL, taille, SHA-256). À chaque lancement du jeu, le launcher le télécharge, vérifie son empreinte et l'installe dans le dossier `Runtime/…/Paks`. Il le supprime dès que Fortnite est fermé, ou au démarrage suivant du launcher (`Launcher/src/main/cosmetic-paks.ts`). Le jeu doit lire le pak sur le disque pendant la partie : il n'y a de copie que pendant la session.

Pak publié (31 octobre) : `8485e9d7…`, 169 fichiers, dans `experiments/fx-v1`. Il contient :
- la série SaturnFN ;
- le matériau d'origine de la hache ;
- l'`Idle` d'origine : étincelles, coque de glace, Glow additif ;
- les effets de coup d'origine décrits ci-dessus.

Ce pak **n'est pas produit par la recette**. C'est un assemblage :
1. `Saved/Cosmetics/leviathan-saturnfn/out` (sortie de `cli.js build`, avec la série) ;
2. plus 13 fichiers d'`experiments/glow-v1/out` (`Idle`, `M_HistorianMale_Inst`, `FortniteNPC`, Glow, glace, `HistorianCurveAtlas`, metalmap), d'où `Saved/Cosmetics/leviathan-original-fx/` (pak `3483422b`, celui qu'embarquait le launcher 1.3.0-arena.17) ;
3. plus les conversions de la section précédente.

Pour changer le pak, il n'y a plus besoin de release du launcher :

```
cd Launcher && node scripts/publish-release.mjs --target deploy@192.0.2.71 --base-url https://saturnfn.invalid/releases --sudo --cosmetic <chemin>/z_SaturnPickaxes_P.pak
```

`cli.js build --update-launcher` est refusé : un nouveau build de la recette remettrait les clones Celestial et le matériau adapté.

### Logo du 2 novembre 2026

`Saved/Cosmetics/saturnfn-logo-20261102/z_SaturnPickaxes_P.pak` remplace le fond de la Série SaturnFN par le nouveau logo, sans reconstruire la recette de la hache. Taille : **49 965 238 octets** ; SHA-256 : `1d11e98568c373ace876a9dbaa338edbf8f4e7a11e85c05b7edad9e73f5f4623`.

La source est le pak distribué `8485e9d7cafbb40f5bc2c4a76225ba746753def4de225eb644115f52124c1c02`. Le contrôle de reconstruction reproduit d'abord ce pak à l'identique, puis encode le PNG 512×512 en DXT1 avec `series.backgroundTexture`. Seuls les pixels du fichier `FortniteGame/Content/Athena/UI/Series/Art/SaturnFN/T_UI_SaturnFNSeries_Bg.uexp` changent. Les **168 autres fichiers**, le `.uasset`, les offsets et les métadonnées de la texture sont identiques. Le script de reconstruction et son rapport sont conservés avec le nouveau pak dans le dossier de travail. Les 12 tests de série, pak et sérialisation de paquets passent ; l'affichage de ce nouveau fond reste à vérifier en jeu après distribution.

`fix-leviathan-effect-types.js` remplace les imports `FXType_Pickaxe_Looping` et `FXType_Pickaxe_Burst` des quatre
effets livrés par le type natif `FN_DefaultEffectType`. La recette de la collection applique la même correction
à sa base historique. Le script permet aussi de corriger directement le pak de données publié avec sa clé existante.

## Reste à faire

1. Traînée du coup fidèle : permutation statique de `MI_Emote_Keeper_Dream_Hook_Trail` par le pont de shaders (vertex factory des rubans).
2. Intégration au build (`effects.mode` de `configs/leviathan.json`, aujourd'hui `native-13-adapter`), à la place de l'assemblage manuel. Les matériaux de glace et de Glow passeront alors par `shader-candidate.js`. Test en partie avant le prochain pak.
