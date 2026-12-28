# Assembler un matériau Metal expérimental

```sh
node Tools/Cosmetics/Port/shader-candidate.js Saved/Cosmetics/leviathan/shaders/candidate-job.json
```

Le job JSON décrit des entrées locales, toutes sous `Saved/`. Chaque entrée contient `file` et son `sha256` : `sourceMaster`, `sourceInstance`, `sourceMappings`, `nativeTemplate.uasset`, `nativeTemplate.uexp`, `nativeMetalMap`, `boundPrograms`, `referencedTextures`. `runtime` fournit les chemins des deux builds, `sourceKeys` et `targetKeys`. Le rapport ne recopie aucune clé.

Les autres champs obligatoires sont `schemaVersion: 1`, `outputDirectory` (nouveau dossier sous `Saved/Cosmetics/`), `packagePath`, `vertexFactoryTypes` et `targetQualityLevels`. Le fichier `boundPrograms` est le rapport des programmes Metal adaptés : chaque code doit avoir compilé et correspondre à ses hashes SHA-1/SHA-256. Les plans de bindings conservent les adaptations explicites ; une compilation isolée ne remplace pas les contrôles de liaison des pipelines et le test en jeu.

`referencedTextures` conserve l'ordre et les IDs d'import originaux. `convertedFiles` permet d'ajouter des textures déjà converties ; chaque entrée ajoute `relativePath` au contrat `file`/`sha256`. `preshaderTextureSizes` fournit uniquement les dimensions fixes prouvées des textures utilisées par `TextureSize`/`TexelSize`. Pour l'atlas Historian original, l'entrée d'index 4 vaut `[64, 64, 1]`. Ces opérations deviennent des constantes équivalentes pour éviter de copier les opérandes de noms entre versions.

Par défaut, le résultat est une instance de matériau native 13.40 autour des shader maps traduits. Avec `outputClass: "Material"`, il devient le vrai `Material` d'origine, à son chemin d'origine. Les propriétés sont alors converties par `niagara-convert.js` : mode de fusion, usages, `CachedExpressionData` avec ses textures. Ce mode remplace `sourceInstance` et `referencedTextures` par `schema13` (fichier de schémas 13.40 épinglé), et le modèle natif doit lui-même être un `Material`. `shaderTypes` (hashes de types) limite le portage aux types que le rendu 13.40 demande vraiment ; exemple dans NIAGARA.md, « Matériau de glace d'origine ».

Avec `outputClass: "MaterialInstanceConstant"`, le résultat est la vraie instance d'origine, avec **sa propre permutation statique** : les shader maps traduits viennent de `sourceInstance` (le MIC 17.40), et ses propriétés sont converties comme pour un matériau (parent, paramètres, `BasePropertyOverrides`, `CachedReferencedTextures`). `sourceMaster` est alors le parent 17.40 du MIC : il ne sert qu'aux hashes de noms de paramètres. Le modèle natif reste un `Material` (en pratique le parent 13.40). Exemple : le Glow additif dans NIAGARA.md.

`parameterCollections` associe le `StateId` 17.40 de chaque collection de paramètres lue par les shaders au `StateId` 13.40 de la même collection (`{ "<guid 17.40>": "<guid 13.40>" }`, en hex sur 32 caractères). Les objets shader natifs lient le buffer de la N-ième collection (`MaterialCollection<N>`) : le modèle natif doit donc lire les mêmes collections, dans le même ordre, ce que l'outil vérifie. Les offsets lus dans chaque collection se remappent dans les plans de liaisons, par nom de paramètre.

Les hashes de noms de paramètres viennent des `CachedExpressionData` d'origine. Un nom absent peut seulement utiliser un hash natif vérifié si `allowedNativeParameterHashFallbacks` le permet explicitement ; Historian utilise cette règle pour `SelectionColor`.

L'outil lit les vrais paquets source et les deux qualités du modèle natif, réécrit les expressions uniformes et les indices de code, ajoute les programmes MSL à la bibliothèque Metal native et vérifie la relecture. Il préserve tous les anciens programmes de cette bibliothèque. Le résultat contient les fichiers à tester et `candidate-report.json`, avec `experimental: true`, `installed: false`, `runtimeCompatible: false` et les empreintes des entrées/sorties. Il ne construit ni n'installe un pak et ne met pas à jour le launcher.

Après validation du candidat, superposer ses fichiers `FortniteGame/` à la sortie de portage, reconstruire le pak avec l'outil habituel, puis contrôler chargement, aperçu et rendu dans le client. Garder le dernier pak fonctionnel pour le retour arrière. Les autres vertex factories, les effets Niagara et l'AnimBP réactif restent des portages distincts.
