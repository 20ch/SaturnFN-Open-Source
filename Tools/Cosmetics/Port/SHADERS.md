# Shaders originaux — outil expérimental

Le pont expérimental traduit les programmes originaux Historian en Metal et assemble un matériau de test 13.40. Le 29 octobre, ce candidat a été rendu correctement dans l'aperçu du casier Mac : lame d'acier gravée, gemmes, manche et lanières. Le rendu en partie n'est pas encore vérifié. Les effets Niagara et l'AnimBP réactif utilisent encore les adaptations décrites dans la recette de portage.

## Résultats réels sur Léviathan

- Master `M_HistorianMale` original : 19 988 octets, SHA-256 `48a2a0b226c13c96f7126f147a01252400bdd4d86dadb03a0f4b504a7494c42b`. Une export `Material`, aucune export de nœud éditable `MaterialExpression`. Les noms de paramètres et les références de textures sont conservés ; le graphe n'est pas reconstitué.
- Archives source : `PCD3D_SM5` et `PCD3D_ES31`, aucune archive Metal. Chunk10 SM5 : 1 346 755 117 octets, 16 682 shader maps, 424 268 programmes.
- Le lecteur de ressources natives établit l'association du master avec la map `5204e0354ff77603cfb6f3eaf2d9d522fba949b0` : ressource SM5 entre les offsets 4074 et 16009, hash de ressource à 15989. Ses 21 conteneurs ont été extraits : 18 programmes SM5 raster/compute et 3 programmes DXIL de ray tracing, exclus de ce port Mac.
- Les identifiants de compilation ne sont pas toujours le SHA-1 du code seul : 1/21 correspond ici. L'outil conserve séparément le hash de l'archive et le hash calculé, sans annoncer les 20 autres comme vérifiés. La structure DXBC ne prouve pas l'authenticité d'un graphe reconstruit.
- Les traducteurs locaux vkd3d 2.0 et SPIRV-Cross ont produit 18 programmes MSL 2.1 qui compilent réellement sur Apple M1. Après adaptation de l'interface 13.40, les 7 programmes distincts du GPU Skin Default compilent et les 5 couples vertex/pixel se lient en pipelines triangles. Les deux qualités Low/High contiennent chacune 8 objets shader natifs. Le contrôle de pipeline utilise un descripteur synthétique et ne prouve pas encore le rendu du client.

## Extraire les originaux et préparer le travail

Utiliser les mêmes options de builds, clés et `.usmap` que la recette de portage. Les clés et les données extraites restent dans `Saved/`, jamais dans Git.

```sh
node Tools/Cosmetics/Port/shader-bridge.js inspect Tools/Cosmetics/Port/configs/leviathan.json \
  --source-build "$COSMETIC_SOURCE_BUILD" --target-build "$COSMETIC_TARGET_BUILD" \
  --source-keys Saved/Port/work/keys17.json --target-keys Saved/Lobby/keys.json \
  --mappings Saved/Port/work/research17/mappings17.usmap --work Saved/Cosmetics/leviathan
```

Le rapport `Saved/Cosmetics/leviathan/shaders/inspect-report.json` contient l'inventaire, les preuves sur les matériaux et les maps candidates. `original/` contient les paquets originaux, `compile-job.json` les étapes encore nécessaires et `bundle-template.json` le contrat d'import. Le CLI ne télécharge aucun traducteur de shaders.

La commande `extract` accepte les mêmes options, plus `--shader-map <hash>` choisi explicitement dans le rapport. Elle écrit des `.uecode` intacts, des `.code` sans pièces jointes facultatives et des `.dxbc` débarrassés de leur en-tête de ressources Unreal. `--archive <chemin du catalogue>` sélectionne une autre archive ; `--archive-file <fichier extrait>` utilise une archive locale. Les lectures se font par plages, y compris pour une archive de plus de 1 Go ; les codecs raw, zlib et LZ4 sont pris en charge.

La traduction utilise DXBC → SPIR-V avec `vkd3d-compiler`, puis SPIR-V → MSL avec `spirv-cross`. Fournir les exécutables locaux et leur fichier de provenance `versions.json` ; aucun téléchargement global n'est fait par le CLI. Les originaux et les binaires tiers restent dans `Saved/`. Pour reconstruire la traduction :

```sh
node Tools/Cosmetics/Port/shader-bridge.js translate Saved/Cosmetics/leviathan/shaders/extract-report.json \
  --tools Saved/Cosmetics/Tools/translators --output Saved/Cosmetics/leviathan/shaders/translated-new
```

Le lecteur reconstruit les signatures DXBC, renomme les attributs et les varyings Metal selon leurs sémantiques d'origine et utilise de vrais `texture_buffer`. Un MSL obtenu peut être testé avec :

```sh
node Tools/Cosmetics/Port/shader-bridge.js metal-check chemin/du/shader.metal
```

Le helper utilise Clang, Foundation et Metal, sans exiger l'exécutable Xcode `metal`. Il nécessite l'accès au GPU. Même si le MSL compile, il reste les liaisons de ressources, expressions uniformes, permutations de vertex factory, shader maps et différences de rendu entre les deux builds à résoudre. Le chemin expérimental sérialise ces métadonnées à partir des structures natives mesurées et ajoute du MSL compilable à l'exécution dans la bibliothèque Metal existante. Il exige un test dans le client.


## Adapter et assembler le candidat

`shader-bridge.js bind <shader.metal> --plan <plan.json> --output <nouveau dossier Saved/Cosmetics>` applique un plan explicite de bindings, vérifie les masques de ressources et encode un vrai `FMetalCodeHeader` 13.40 avec source MSL compilable à l'exécution. Il ne déduit pas les offsets manquants. Les plans Historian vérifiés couvrent :

- les offsets exacts View/Primitive, les slots des uniforms et les globals du skinning ;
- les coefficients d'éclairage SkyIrradiance, stockés en tableau dans View 13.40 et en SRV dans le 17.40 ;
- les déformations pré/post skinning nulles pour ce mesh, et le paramètre moteur `ForceDrawAllVelocities` absent du 13.40, fixé à faux ;
- la suppression de la sortie point-size ajoutée par le traducteur, inutile pour ce mesh en triangles.

Deux adaptations au runtime Mac 13.40 sont indispensables. Sans elles, la hache s'affiche entièrement noire :

- **Textures linéaires.** Le 13.40 cuit des shaders Metal 2.0 (en-têtes version 3) et désactive donc les `texture_buffer` (`EMetalFeaturesTextureBuffers`). Un SRV de buffer, comme `BoneMatrices`, est lié en texture 2D linéaire : largeur = nombre d'éléments, repliée en lignes au-delà de la largeur maximale. `bind` convertit chaque `texture_buffer` en `texture2d<T, access::read>` et lit l'élément `i` en `(i % largeur, i / largeur)`. Lus comme `texture_buffer`, les os valent zéro : tous les sommets se confondent et le base pass ne produit aucun pixel. Il ne reste que la silhouette du prepass.
- **Prepass profondeur natif.** Avec `r.EarlyZPass 2`, le prepass d'un matériau opaque sans WPO utilise le vertex shader natif du matériau par défaut. Notre VS traduit calcule la même position avec d'autres instructions et sort parfois un ULP derrière : le test `CF_DepthNearOrEqual` du base pass rejette alors des plaques hachurées, non éclairées. Un plan VS avec `"nativeDepthPrepass": true` multiplie le z clip par `1 + 2^-16` (reversed Z), soit environ 128 ULP de marge, très en dessous de la distance d'un vrai occulteur.

Pour diagnostiquer un rendu, modifier le MSL traduit avant `bind`, sans toucher aux plans. Couleur fixe dans SceneColor : le pixel shader tourne-t-il ? Positions locales posées en clip space : le draw a-t-il lieu ? Puis comparer des captures `console:Shot` prises par `MacReflectProbe` (dans `~/Library/Application Support/Epic/FortniteGame/Saved/Screenshots/MacClient/`).

Les textures restent dans l'ordre original `[N, S, D, E, Atlas, FX]`. Les quatre lectures de dimensions de l'atlas sont remplacées exactement par ses dimensions vérifiées `64 × 64 × 1`, sans changer les autres calculs des preshaders.

Voir [METAL-CANDIDATE.md](METAL-CANDIDATE.md) pour l'assemblage en une commande à partir d'un job JSON dont chaque entrée porte son SHA-256. Voir [UNIFORM-LAYOUTS.md](UNIFORM-LAYOUTS.md) pour extraire les métadonnées du client Windows source sans adresses codées en dur. L'assembleur produit un nouveau staging, jamais une installation ou une publication implicite.

## Importer un résultat recompilé

Fournir les `.uasset/.uexp` du vrai master et de son instance aux chemins d'origine, ainsi que les bibliothèques `SF_METAL_SM5` et leurs `.metalmap`. Renseigner `bundle-template.json` : chaque entrée de `files` a un `path` relatif au dossier du manifeste et un `sha256`. Les chemins de matériaux autorisés sont par défaut le master et son suffixe `_Inst`. Les bibliothèques doivent utiliser un même préfixe natif, par exemple `Historian_SF_METAL_SM5.metalmap` et `Historian_SF_METAL_SM5.0.metallib`, sous `FortniteGame/Content/`.

```sh
node Tools/Cosmetics/Port/shader-bridge.js import chemin/bundle.json \
  --source-sha256 48a2a0b226c13c96f7126f147a01252400bdd4d86dadb03a0f4b504a7494c42b \
  --output Saved/Cosmetics/leviathan-metal-candidate
```

L'importeur vérifie les hashes, chemins, paquets legacy Material/MI, en-têtes `MTLB`, en-têtes et comptes de bibliothèques `.metalmap`. Il copie uniquement les fichiers déclarés dans un **nouveau dossier de staging**, puis produit `shader-import-report.json` avec `validation: structural-only`. Cela n'atteste ni les graphes d'origine ni la compatibilité des shader maps. Il n'installe rien dans le client ou le launcher et ne publie rien. Un paquet Windows, un résultat incomplet ou un manifeste de compilation vide sont refusés.

Le chemin de traduction binaire ne reconstitue pas le graphe éditable. Il conserve les calculs des programmes extraits et adapte leur interface au moteur cible. Les Niagara, le matériau de coque de glace et l'AnimBP réactif ont leur propre portage à effectuer.

Références : [compilation et shader maps Unreal](https://dev.epicgames.com/documentation/unreal-engine/shader-development-in-unreal-engine), [limites du contenu cuit dans l'éditeur](https://dev.epicgames.com/documentation/unreal-engine/working-with-cooked-content-in-the-unreal-engine), [format d'archive lu](https://github.com/FabianFG/CUE4Parse/blob/master/CUE4Parse/UE4/Shaders/FSerializedShaderArchive.cs), [traducteur MSL SPIRV-Cross](https://github.com/KhronosGroup/SPIRV-Cross).
