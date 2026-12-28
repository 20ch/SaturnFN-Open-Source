# SaturnFN Beta Tide

Nouvelle apparence du launcher SaturnFN, dans l’esprit de Liner et aux couleurs du chapitre 2, saison 3 :

- un rail d’icônes compact à gauche et un fond flouté teinté par l’image de chaque page (l’océan sur l’accueil, le coucher de soleil dans la boutique, le badge Chapter 2 dans la bibliothèque, Saturne dans les paramètres) ;
- une barre de jeu flottante en bas : la tenue équipée avec l’état de Fortnite, puis les options de Fortnite et les quatre réglages (mode Performance, bubble wrap, sans pré-édition, Reset on Release) là où Liner met aléatoire et répétition ; le bouton Jouer est sur l’accueil ;
- les amis dans un panneau latéral, la boutique en grille de pochettes, les paramètres en listes.

L’interface est propre à ce dossier (`src/renderer/src`). La logique (compte, amis, boutique, téléchargement, lancement) et le pont Electron viennent de `Launcher/`, qui n’est pas modifié. Les icônes sont celles de Liner : [Solar](https://github.com/saoudi-h/solar-icons) (CC BY 4.0, 480 Design) et [MingCute](https://www.mingcute.com) (Apache 2.0), avec la police Inter (OFL). Ces trois paquets sont installés dans `.deps/`.

Depuis la racine du dépôt, avec la version de Node indiquée dans `package.json` :

```sh
npm --prefix Launcher ci
npm --prefix LauncherBetaTide/.deps ci
cd LauncherBetaTide
ln -s ../Launcher/node_modules node_modules
npm run dev:web
```

L’aperçu sur http://localhost:5201/ se recharge pendant les modifications. Il utilise les données de démonstration de SaturnFN, avec une boutique fictive (`src/renderer/src/preview.ts`). Options d’URL : `?mock=new` affiche l’écran de connexion d’un nouveau compte, `?updates` une mise à jour du launcher prête, `?partial` un téléchargement à reprendre, `?lang=en` l’anglais, `?connexion` l’aperçu sans données.

`npm run dev` ouvre la version Electron avec le pont natif du launcher. `npm run build` compile l’app Electron et `npm run build:web` l’interface web. `npm run typecheck` vérifie les types.
