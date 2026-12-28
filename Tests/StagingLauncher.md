# Variante launcher de test (préprod isolée)

Le mode test est **opt-in** : sans `SATURN_STAGING=1`, le lanceur garde exactement son comportement de production
(`Launcher/saturnfn.config.json`, `~/Library/Application Support/SaturnFN`, mise à jour et téléchargements actifs).

## Fichiers modifiés

- `Launcher/src/main/staging.ts` : validation de l’origine HTTPS, stockage séparé, fetch limité à la préprod,
  garde-fous « aucune mise à jour / aucun téléchargement / jeu désactivé par défaut ».
- `Launcher/src/main/index.ts` : câblage du mode test avant la lecture de `window.json`, filtre réseau du renderer,
  serveur et site remplacés par la préprod, updater/replay/Discord désactivés, FortForge et manifeste non interrogés.
- `Launcher/tests/staging.test.ts` : tests locaux du mode test, sans réseau ni Electron.
- `Tests/StagingLauncher.md` : cette procédure.

## Procédure locale

Depuis le dossier `Launcher` du dépôt, avec Node 24 et les dépendances installées localement, exécuter les vérifications suivantes.

```sh
node node_modules/vitest/vitest.mjs run tests/staging.test.ts
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.node.json
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.web.json
```

Ouverture manuelle optionnelle du lanceur de test (ne lance **pas** le jeu ; le bouton Jouer est bloqué par défaut) :

```sh
export SATURN_STAGING=1
export SATURN_STAGING_ORIGIN='https://preprod.example'   # origine HTTPS, sans chemin ni identifiant
export SATURN_STAGING_USER_DATA="$HOME/Library/Application Support/SaturnFN-staging"  # facultatif, absolu
# Facultatif : recette locale à deux joueurs avec le jeu déjà installé (jamais de téléchargement) :
unset SATURN_STAGING_ALLOW_LOCAL_GAME
# export SATURN_STAGING_ALLOW_LOCAL_GAME=1
# Facultatif : adresses déjà résolues par le DNS (séparées par des virgules), pour le point DNS final :
# export SATURN_STAGING_RESOLVED_IPS='203.0.113.10'
node node_modules/electron-vite/bin/electron-vite.js dev
```

`SATURN_STAGING_USER_DATA` par défaut : `~/Library/Application Support/SaturnFN-staging`. Les réglages, la session
chiffrée, les journaux et les téléchargements du lanceur normal ne sont pas lus ni écrits.

`SATURN_STAGING_ALLOW_LOCAL_GAME=1` est le seul moyen d’autoriser `prepare()`/`launch()` avec un build déjà présent ;
sans cette variable (ou avec toute autre valeur), le lanceur de test refuse le jeu. Même avec cette option, le manifeste,
FortForge, les mises à jour et tous les téléchargements restent désactivés : les connexions du jeu restent à contrôler lors de l’essai réel.

## Garanties du mode test

- Origine : HTTPS obligatoire, origine nue (pas de chemin, query, hash ni identifiant) ; `saturnfn.invalid`, ses sous-domaines
  et ses adresses VPS/M1 connues (empreintes SHA-256, tous ports), ainsi que `legacy.saturnfn.invalid`, `fortforge.co.uk`,
  `fortnite-api.com` (sous-domaines compris) et les origines du fichier de config sont refusés. Les adresses transmises dans
  `SATURN_STAGING_RESOLVED_IPS` sont comparées aux mêmes empreintes : un domaine préprod qui pointe encore vers la production est refusé.
- Réseau : les requêtes du processus principal passent par un fetch qui n’autorise que l’origine préprod et refuse les
  redirections ; le renderer ne peut charger que cette origine (plus `http://localhost:<port>` si `ELECTRON_RENDERER_URL`
  est défini). Les images cosmétiques externes sont bloquées.
- Stockage : `app.setPath('userData', …)` est appliqué avant toute lecture de `window.json` ; un chemin égal ou imbriqué
  dans le stockage normal est refusé.
- Mises à jour : updater remplacé par un objet inerte (aucun polling, aucun `check`, aucun téléchargement, aucune
  auto-installation), et `confirmLauncherUpdate` n’est pas appelé.
- Téléchargements : le `download` injecté dans le contrôleur refuse tout appel (manifeste, moteur, cosmétiques, build, Lite).
- Jeu : le `launcher` injecté refuse `prepare()` et `launch()` par défaut ; seul `SATURN_STAGING_ALLOW_LOCAL_GAME=1`
  laisse le contrôleur utiliser le launcher local pour un build déjà installé. Replay et présence Discord restent désactivés.
- Anciennes sessions : aucune URL serveur précédente n’est chargée en mode test.

## Limites

- Aucun serveur de préprod réel n’a été contacté : l’origine est paramétrable mais la validation et les tests sont locaux.
- Le mode test n’a pas été empaqueté, signé ni installé ; seul le mode source `electron-vite dev` est couvert.
- Le jeu n’a pas été lancé ; les tests n’ouvrent pas Electron et n’appellent pas `npm run dev`. L’option
  `SATURN_STAGING_ALLOW_LOCAL_GAME` est couverte par test d’injection, pas par une recette réelle à deux joueurs.
- Aucune résolution DNS n’est faite par le lanceur (ce serait un accès réseau) : le contrôle du « point DNS final » dépend
  de la valeur renseignée par l’opérateur dans `SATURN_STAGING_RESOLVED_IPS`, après vérification sur le VPS/M1. Sans cette
  valeur, seul le domaine (sous-domaines et ports compris) et une origine IP littérale sont vérifiés hors ligne.
- Aucun commit, publication, déploiement, délégation ni accès réseau externe n’a été effectué.
- Les changements préexistants hors de `Launcher/` et `Tests/StagingLauncher*` n’ont pas été touchés.
