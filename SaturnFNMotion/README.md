# SaturnFN — Drop back in.

Film de présentation de **31,5 secondes**, animé en React avec Remotion. Format **1920 × 1080, 60 images/s** (1 890 images). Direction inspirée des films produit d’Apple : typographie qui s’écrit mot à mot en sortant d’un flou, caméra toujours en mouvement, transformations d’un objet en scène suivante plutôt que des fondus, une seule couleur d’accent par plan.

Le fil conducteur vient de l’identité du launcher : la saison 13 a inondé l’île, donc la marque vit sur une **ligne d’eau**. Le texte se noie, le titre sort de la mer, le logo final se pose sur l’eau avec son reflet. Palette du launcher : abysse, écume, vert d’eau, et l’orange bouée réservé au bouton JOUER.

Les images sont **réelles** : captures du launcher (rendu 2× avec son compte de démonstration), art de la saison fourni avec le launcher, captures et clips enregistrés sur ce Mac pendant une partie LateGame Arena. La musique est synthétisée en JavaScript, sans échantillon.

## Voir l’animation

```sh
cd SaturnFNMotion
npm install
npm run dev
```

Ouvrir [http://localhost:3000/SaturnFN](http://localhost:3000/SaturnFN). **Espace** lance ou met en pause. Sur Mac, **Lancer la vidéo.command** démarre aussi le Studio. Chaque plan est aussi disponible seul dans le dossier **Film-scenes**.

## Déroulé

| Temps         | Plan                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| 0–4,5 s       | « The summer the island flooded. » s’écrit dans le noir ; l’eau monte, coupe les mots en deux, puis tout l’écran passe sous l’eau. |
| 4,5–8,5 s     | On refait surface sur l’île inondée ; « SEASON 13 » sort de la mer et se pose sur la ligne d’eau, comme sur le launcher.        |
| 8–13 s        | Plongée dans un mur incliné de vraies images ; « Everything you loved. » et une capsule de verre qui fait défiler les lieux, puis s’ouvre en lumière. |
| 13–18,6 s     | « Now on your Mac. » ; le launcher monte comme un produit, poussée caméra jusqu’à JOUER, clic, le bouton orange inonde l’image. |
| 18,6–23,75 s  | Sur l’orange : « Bring your friends. » (vraie liste d’amis), puis « Pick your mode. » Solo → Duo → Arena → LateGame.            |
| 23,15–27,65 s | Le jeu s’ouvre à travers la dernière capsule : trois coupes de gameplay réel sur le temps, puis « Drop back in. ».           |
| 27,65–31,5 s  | Le logo SaturnFN sort de l’eau, son reflet tremble dessous ; adresse du site et mention de projet indépendant.              |

## Modifier

- `src/film/Film.tsx` : montage et durées de chaque plan (`TIMELINE`).
- `src/film/scenes/*.tsx` : les sept plans, un fichier chacun.
- `src/film/primitives.tsx` : ligne cinétique, capsule déroulante, ligne d’eau, filtres (flou directionnel, réfraction), grain, curseur.
- `src/film/theme.ts` : palette, polices, courbes d’accélération, géométrie des vagues.
- `scripts/generate-film-score.mjs` : musique (120 BPM, la majeur) calée sur les événements du film.
- `public/film/` : captures, clips (`clips/`), images du mur (`wall/`), musique.

Le film précédent (20 s) reste dans **Previous-campaign**, les versions plus anciennes dans **Previous**.

## Vérifier et exporter

```sh
npm run lint     # ESLint + TypeScript
npm run score    # Régénérer la musique
npm run render   # Export MP4 H.264 1080p60 + AAC → out/SaturnFN.mp4
```

Le bouton **Render** du Studio permet aussi de choisir les options d’export. Le dossier `out/` est ignoré par Git.
