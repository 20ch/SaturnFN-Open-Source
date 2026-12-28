# SaturnFN Beta — Chapitre 2, Saison 3

> **Promotion en version officielle :** depuis **SaturnFN 1.2.0**, cette interface est intégrée dans
> [`../Launcher/`](../Launcher/README.md). Ce dossier conserve le prototype ; les nouvelles distributions et
> mises à jour passent par `Launcher/` et le canal officiel du VPS. Le raccourci **Lancer SaturnFN Beta.command**
> ouvre désormais le launcher officiel. La documentation ci-dessous décrit le prototype avant sa promotion.

Ce prototype était un launcher Electron indépendant dans `launcherbeta/`, inspiré des captures fournies et adapté à SaturnFN 13.40 Mac. Les deux scènes de la saison fournies servaient de fonds locaux. Il a ensuite été intégré au launcher officiel dans `Launcher/`.

## Lancer la beta

Sur ce Mac, double-cliquer sur **Lancer SaturnFN Beta.command** : le raccourci choisit automatiquement une version compatible de Node déjà installée. Les dépendances sont déjà accessibles localement.

Utiliser Node **20.19+ dans la branche 20**, ou **22.12+**. Node 21 n’est pas compatible avec les versions de Vite utilisées. Sur ce Mac, `/opt/homebrew/bin/node` fournit Node 24.

Depuis la racine du dépôt :

```sh
cd launcherbeta
```

Un lien local `node_modules` vers les dépendances déjà installées dans `Launcher/` peut être présent pour éviter un téléchargement initial. Avant de réinstaller les dépendances, supprimer uniquement ce lien pour conserver les dépendances du launcher original :

```sh
if [ -L node_modules ]; then unlink node_modules; fi
npm ci
npm run dev
```

Si npm n’a pas installé le binaire Electron :

```sh
node node_modules/electron/install.js
```

Autres commandes :

```sh
npm run dev:web       # aperçu de l’interface sur http://localhost:5200
npm run dev:repo      # Electron avec le moteur du dépôt, pour le développement
npm run typecheck
npm test
npm run build         # sorties main/preload/renderer dans out/
npm run build:web     # interface seule dans out-web/
npm run dist          # DMG/ZIP universels macOS, distincts de la production
```

L’aperçu navigateur affiche uniquement l’écran de connexion : il ne dispose pas des accès natifs et ne simule pas de compte connecté. L’accès au launcher principal nécessite une session SaturnFN vérifiée dans Electron.

## Intégration réelle

La beta importe en lecture seule les modules existants de `Launcher/src/main/` et le contrat `Launcher/src/shared/`. Elle réutilise le contrôleur, le téléchargement avec reprise HTTP Range, la vérification SHA256, l’extraction, la validation du build, Rosetta, la préparation, le lancement, les comptes et l’agent de matchmaking. Elle conserve le contrat `window.saturn` et ajoute un petit pont `window.beta` pour les contrôles de fenêtre.

L’icône macOS fournie est conservée dans `build/icon.icns` et référencée par `electron-builder.yml`. Le lecteur ZIP et ses dépendances JavaScript sont intégrés au bundle principal pour que l’application distribuée fonctionne aussi lorsque les dépendances de développement sont partagées par un lien local.

Les données de la beta sont distinctes :

- Préférences, session chiffrée, journaux et moteur : `~/Library/Application Support/SaturnFNBeta/`.
- Dossier d’installation proposé : `~/SaturnFNBeta/`.
- Application distribuée : **SaturnFN Beta**, identifiant `fn.saturn.launcher.beta`.
- Préférences visuelles : stockage local de cette interface, clé `saturnfn.beta.preferences.v1`.

En développement normal, le moteur embarqué disponible dans `Launcher/resources/engine.zip` est réutilisé comme source, sans le modifier. L’application distribuée emporte ce ZIP comme ressource. Le moteur distant peut ensuite être mis à jour par le contrôleur existant. La commande explicite `dev:repo` exécute, comme celle du launcher original, les outils du dépôt et utilise leur dossier de travail `Saved/Lobby` ; elle est réservée au développement.

## Fonctionnalités

- Connexion obligatoire avant de monter les pages du launcher. Une session enregistrée est vérifiée auprès du serveur ; une session absente, expirée ou hors ligne laisse l’écran de connexion affiché, avec une nouvelle tentative si nécessaire. La déconnexion masque les pages et les fenêtres de réglages ouvertes.
- Accueil, bibliothèque, téléchargements, boutique et paramètres avec navigation persistante. Les icônes du bas reposent directement sur le fond, sans bandeau ni encadrement.
- Avatar du compte et du profil basé sur la tenue équipée, avec la même source d’icônes que le launcher original. Le profil se recharge au retour sur la fenêtre et au démarrage ou à l’arrêt du jeu.
- Import et validation du véritable build **13.40-CL-14190742-Mac** ; préparation et lancement via le moteur existant.
- Téléchargement, espace disponible, vitesse, octets transférés, reprise/pause, extraction, vérification et erreurs, lorsque le manifeste publie une archive du jeu. **Arrêter** interrompt l’opération et conserve les fichiers partiels pour la reprise ; il ne supprime pas un build installé.
- Connexion, création de compte avec invitation et déconnexion via le serveur SaturnFN. Les mots de passe et jetons ne sont pas enregistrés dans le renderer ; le jeton de session reste chiffré par le trousseau macOS dans le processus principal. Le contrôleur réutilisé sait aussi renommer un compte, mais la beta n’expose pas encore cette action dans son interface.
- Français/anglais, intensité du verre, contours Fade/Grow, mode léger et préférences d’animation persistants. Le réglage d’animation limite les effets de la beta ; il ne limite pas les FPS de Fortnite.
- Après lancement : garder la fenêtre, la réduire, ou la masquer. Le choix **Fermer** masque la fenêtre pendant le jeu et laisse le processus actif, car l’agent de matchmaking doit lancer les hôtes de partie. La fenêtre revient quand le jeu et la partie se terminent. Le contrôle de fermeture et Cmd+W effectuent la même vérification ; **Quitter** reste une action explicite de l’utilisateur.
- Recherche des mises à jour réelles du moteur et des annonces du launcher de production. L’installation d’une mise à jour du launcher de production est bloquée dans la beta afin de préserver son identité. Les versions beta s’installent séparément.

## Services nécessaires et limites visibles

`saturnfn.config.json` configure le serveur et le manifeste existants. Pour viser un serveur de développement sans modifier le fichier :

```sh
SATURN_SERVER_URL=https://exemple.test npm run dev
```

Le service des comptes doit fournir `/v1/auth/login`, `/v1/auth/register`, `/v1/me`, `/v1/me/summary` et les routes de session associées. Le jeu dépend aussi du code de connexion à usage unique et du flux `/v1/launcher/events`. Un serveur indisponible ne permet pas de jouer en ligne. L’interface expose les erreurs et les états non vérifiés.

Le manifeste doit fournir `engine` et peut fournir `build`. **Sans `build`, aucun téléchargement de Fortnite n’est annoncé disponible** : il faut importer un dossier 13.40 existant. Les tailles et versions affichées viennent du manifeste, lorsqu’elles sont disponibles. Le moteur ne prend en charge qu’un build Mac 13.40 ; la beta ne prétend pas en gérer plusieurs.

Le contrat du launcher existant n’expose pas de boutique avec achats, de liste d’amis, de compteur de joueurs connectés, de notifications sociales, de date de création du compte ou de rôle de membre. Ces informations ne sont pas inventées. Les interfaces correspondantes expliquent leur disponibilité ; les fonctions sociales du jeu restent gérées par le jeu et son serveur.

Les mises à jour de la beta nécessiteront un canal de publication séparé avant de permettre une installation automatique. Les indicateurs visibles sont fondés sur la session connue et la connexion réelle de l’agent de jeu, sans prétendre constituer un diagnostic complet de tous les services du VPS.

## Vérifications

Les tests propres à la beta couvrent les préférences, la vérification réelle de la session, les erreurs d’extraction et la politique native : isolation des chemins, validation des valeurs IPC, fermeture pendant un jeu/une préparation de lancement/une partie, conservation de l’agent et retour de la fenêtre après la fin du jeu. Le lancement de Fortnite et le téléchargement de plusieurs dizaines de Go n’ont pas été exécutés pendant ces vérifications ; ils dépendent du build et des services réels. Un build macOS universel (application contenue dans le DMG et le ZIP) a été produit avec l’icône fournie ; la signature ad hoc, les architectures Intel/Apple Silicon et les ressources embarquées ont été vérifiées. La lecture de `engine.zip` a aussi été testée avec le lecteur ZIP extrait du paquet final.

Vérification de cette mise à jour : **38 tests beta réussis**, dont 17 cas de rendu pour la connexion obligatoire ; contrôle TypeScript et compilations Electron/web réussis. Écran de connexion vérifié dans Electron et dans le navigateur, y compris un accès direct à une catégorie et le formulaire d’invitation. La validation complète avec un compte connecté dépend d’identifiants réels. Aucun script de lint n’est configuré. Les captures précédentes sont dans `preview/`.

Tous les nouveaux fichiers sont dans ce dossier : `src/main/` et `src/preload/` contiennent l’adaptation native, `src/shared/` son contrat, `src/renderer/src/components/` les composants réutilisables, `pages/` les cinq pages, `lib/` les intégrations et préférences, `styles.css` les styles, `src/renderer/public/assets/` les visuels locaux et `tests/` les vérifications. Les fichiers de configuration et de packaging sont à la racine de `launcherbeta/`.


## Distribution macOS depuis ce dossier iCloud

Les métadonnées ajoutées par iCloud peuvent bloquer la signature macOS. L’assemblage peut être effectué dans un dossier temporaire local, puis les archives `.dmg` et `.zip` copiées dans `dist/` :

```sh
npm run build
beta_dist_tmp="$(mktemp -d /private/tmp/saturnfn-beta-dist.XXXXXX)"
node node_modules/electron-builder/cli.js --mac --universal --config.directories.output="$beta_dist_tmp"
```

Le build du 18 octobre 2026 est disponible dans `dist/SaturnFN-Beta-1.1.1-beta.1-universal.dmg` et `dist/SaturnFN-Beta-1.1.1-beta.1-universal.zip`. Ces archives contiennent `SaturnFN Beta.app` et préservent sa signature lors du stockage dans iCloud. Le build utilise une signature ad hoc et n’est pas notarié par Apple.
