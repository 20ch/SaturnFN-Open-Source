# SaturnFN sur Mac mini • préproduction

Une seule instance LateGame par compte Mac dédié, hors production. Le VPS coordonne la file, les comptes et le relais. Le client Intel tourne sous Rosetta. Le Mac initie les connexions. Aucun port à rediriger sur la box. Ne pas utiliser le compte personnel du launcher.

## Préparation

Sur Apple Silicon, installer Rosetta par la méthode Apple, Node 24 dans un emplacement permanent et le jeu Mac 13.40 CL 14190742 depuis une installation autorisée. Le paquet ne contient pas le jeu. Vérifier que Runtime contient Engine et FortniteGame et que ses ressources restent disponibles. Utiliser un compte standard distinct, Ethernet et une session graphique ouverte. Ne désactiver aucune protection macOS. Si le jeu ou les outils Mac sont bloqués, arrêter et relever le message.

Préparer un VPS de test HTTPS avec certificat valide, un nouveau compte serveur réservé dans SATURNFN_DEDICATED_HOSTS, deux comptes joueurs distincts et un launcher de test. Ne pas réutiliser de domaine, mot de passe, base, bot ou jeton de production. Le contrôle refuse saturnfn.invalid et ses sous-domaines. Vérifier aussi la destination DNS avant toute activation.

Extraire dans un dossier privé permanent et versionné du compte dédié, hors iCloud. Depuis le dossier contenant SHA256SUMS, comparer d'abord le condensat de l'archive avec celui transmis séparément. Puis lancer les contrôles suivants.

```bash
shasum -a 256 -c SHA256SUMS
bash Tools/MacServer/configure.command
node Tools/MacServer/control.js check
node Tools/MacServer/control.js install
```

La configuration demande une origine telle que https://staging.example.org sans barre finale, le nom du compte dédié, le chemin absolu du dossier Runtime et le mot de passe masqué. Les réglages sont stockés en clair dans un fichier privé 0600 sous ~/Library/Application Support/SaturnHost. Ne jamais le joindre aux rapports. Les journaux de jeu dans Saved/MacServer peuvent contenir des données de session. Restreindre leur accès et surveiller la place disponible.

## Activation et administration

Après validation de la cible de test, lancer une seule fois dans la session Mac ouverte.

```bash
node Tools/MacServer/control.js start
node Tools/MacServer/control.js status
```

Le LaunchAgent démarre à l'ouverture de session et relance le superviseur après sortie. Il ne démarre pas avant la connexion macOS. La fermeture de session et la veille interrompent le service. Après coupure électrique, une intervention peut être nécessaire pour déverrouiller le Mac.

Pour administrer depuis le M6, utiliser la session à distance macOS limitée au compte dédié sur le réseau privé. Vérifier l'identité du Mac avant connexion, ne pas exposer SSH ou le partage d'écran à Internet. Utiliser le même compte et le même Node 24. Depuis le dossier courant du service, status affiche le dernier événement observé, la charge CPU, la mémoire cumulée des processus en Mio, le swap et les octets cumulés des interfaces en du Mac. Échantillon toutes les 30 secondes. Un état périmé ou agent-running seul ne confirme pas une partie disponible. Vérifier la file sur le VPS. Les octets incluent les autres applications et la mémoire peut compter des pages partagées plusieurs fois.

## Arrêt, sauvegarde et mise à jour

Attendre la fin de la partie. Conserver l’ancienne archive et son empreinte ainsi qu'une sauvegarde chiffrée des réglages séparée du paquet. La base du VPS nécessite sa propre sauvegarde. Arrêter le service avant de changer de dossier.

```bash
node Tools/MacServer/control.js stop
```

Extraire la nouvelle version dans un autre dossier. Depuis celui-ci, vérifier SHA256SUMS puis exécuter check, install et start. En cas d'échec, arrêter le service s'il est actif, exécuter rollback puis start. Le retour change uniquement le dossier actif. Conserver les deux dossiers intacts. Le rollback ne restaure ni la base ni les réglages. Ne pas lancer plusieurs copies du service.

## Recette avant ouverture

1. Vérifier le certificat et l'absence d'appels à la production, le chargement du jeu sans affichage, l'attachement du serveur et le passage en file.
2. Contrôler sur le M1 que les ports du jeu et du proxy restent locaux. Vérifier avec un second réseau que les joueurs passent par le relais et ne reçoivent aucune adresse résidentielle. Arrêter si la vérification échoue.
3. Jouer deux parties successives avec deux clients de test. Vérifier arrivée, fin, résultats, retour en file et disparition des anciens processus.
4. Simuler une perte du relais et un arrêt du jeu en préproduction. Vérifier la reprise, puis tester arrêt volontaire, nouvelle session et retour de version.
5. Mesurer pression mémoire, swap, temps par tick et latence pendant les combats. Ne pas augmenter la capacité avant mesure sur les 8 Go réels.
