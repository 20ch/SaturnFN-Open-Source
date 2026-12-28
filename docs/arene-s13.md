# Arène — chapitre 2 saison 3

## Mise à jour du 21 octobre 2026

Le canal officiel distribue désormais le launcher universel **1.3.0-arena.3** et
le moteur `2026.10.21.114851-079f6f4`. Le VPS applique le
[correctif des clés de connexion des invités](correctifs-matchmaking.md).
Les 142 tests multijoueurs passent sur Linux ; le ZIP du launcher est vérifié
dans Electron 44.8.0, avec ses dépendances, sa signature et les deux architectures.
Les liens de téléchargement actuels figurent dans le [README du launcher](../Launcher/README.md#publier).
La validation d’une partie complète sur deux vrais Macs reste nécessaire.

## État du 20 octobre 2026

Le service arène est déployé sur `https://saturnfn.invalid`. La base a été
migrée de la version 8 à la version 9 après sauvegarde SQLite et copie de l'ancien
code. Les comptes, profils, fichiers utilisateur et objets accordés ont conservé
leurs nombres d'enregistrements ; la sauvegarde a passé `PRAGMA quick_check`.

Les contrôles après déploiement confirment HTTPS et XMPP/STARTTLS fonctionnels,
la tuile `ArenaSoloS13`, le refus public de `/internal/arena/results` en `404`,
le secret `600 root root` et les limites systemd actives. Les empreintes SHA-256
des modules déployés correspondent aux fichiers locaux.

Le moteur `2026.10.20.170721-8b64316` et le launcher universel
`1.3.0-arena.1` ont été construits et signés. L'extraction du ZIP de mise à jour,
les permissions, les ressources, l'identité et les architectures Intel et Apple
Silicon ont été vérifiées dans le véritable processus Electron. Les archives sont
publiées, leurs réponses HTTPS `Range` sont vérifiées, et le manifeste a été
remplacé atomiquement puis relu avec vérification d'empreinte. Le manifeste exact
est conservé dans `Launcher/dist/release-published-1.3.0-arena.1.json`.

Téléchargements : [DMG universel](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.1-06c65ca4254812bf.dmg)
et [ZIP de mise à jour](https://saturnfn.invalid/releases/SaturnFN-1.3.0-arena.1-7ab3a9a9423abad5.zip).

Les essais réels à deux Macs sont reportés à la demande de l'utilisateur.
La progression classée automatique reste suspendue à une autorité de résultats
indépendante du Mac des joueurs ; publier les binaires ne remplace pas cette
autorité et ne valide pas le gameplay distant.

Cette intégration vise le client Mac `13.40-CL-14190742` et la playlist
`Playlist_ShowdownAlt_Solo`. Les identifiants des événements, divisions et scores
utilisent la saison 13. Les snippets fournis sur le disque externe servent de
référence de protocole ; leur saison, leurs modes supplémentaires, leurs images
distantes et leurs réglages personnalisés ne définissent pas ce projet.

## Règles de lancement

- L'arène est une file Solo classée distincte des files Solo, Duo et Sections ordinaires.
- Elle exige au minimum deux comptes authentifiés distincts, des connexions de jeu
  vivantes et des launchers compatibles. Le launcher doit annoncer sa prise en
  charge de l'arène ; les anciennes distributions ne sont pas acceptées dans cette file.
- Un joueur seul attend un adversaire. Il ne reçoit pas de partie de remplacement.
- Les connexions de relais et la préparation de tous les participants sont vérifiées
  avant le voyage. Le moteur attend également les joueurs humains dans le monde.
- Les bots et la population IA sont désactivés en arène. Une demande d'activation
  de bots ou d'un minimum humain inférieur à deux est refusée.
- Une perte de participant avant le début invalide la barrière de démarrage. Une
  session annulée ne doit attribuer ni points de classement ni victoire.

Deux comptes ne prouvent pas deux personnes différentes : un même utilisateur peut
posséder plusieurs comptes. Cette intégration vérifie les comptes et les connexions,
sans prétendre établir l'identité physique des joueurs.

## Classement et autorité

Le VPS conserve la progression de saison, prépare les divisions et les données
d'événement du client. Les commandes de profil venant du joueur ne peuvent pas
choisir directement ses points. Les résultats sont validés par compte et partie,
avec des placements uniques, des bornes de score et une protection contre les doublons.

L'ingestion des résultats utilise `/internal/arena/results`, accessible directement
sur l'API en boucle locale uniquement. Caddy répond `404` aux accès publics
`/internal` et `/internal/*`. Le secret `SATURNFN_ARENA_RESULT_KEY` est généré dans
`/etc/saturnfn/arena.env`, lisible par root et transmis au service par systemd.
Il reste absent du launcher et du moteur des joueurs.

**Limite déterminante : la simulation actuelle tourne sur le Mac d'un participant.**
Un propriétaire de ce Mac peut modifier son processus. Ses messages de score ne
suffisent donc pas à établir un résultat de classement digne de confiance.
L'intégration refuse d'accorder des points à partir d'une simple déclaration du
launcher. Aucun producteur indépendant de résultats n'est actuellement validé.
La liaison à une simulation placée sous le contrôle de l'exploitant reste nécessaire
pour automatiser des résultats classés avec une véritable autorité serveur.

## VPS et déploiement

Audit en lecture seule effectué le 20 octobre 2026 sur le VPS existant : Node.js
`24.22.0`, Caddy `2.6.2`, services actifs, API sur `127.0.0.1:3560`, pare-feu actif,
timers de sauvegarde et de copie TLS actifs. La connexion SSH par clé a été vérifiée
explicitement. Cet audit précède l'activation des modifications arène et ne constitue
pas une preuve de leur déploiement.

Les scripts de déploiement préparent :

- un dossier temporaire distant unique, privé et supprimé après le transfert ;
- une vérification stricte de la clé SSH connue ;
- une sauvegarde SQLite cohérente et une copie de l'ancien code avant mise à jour ;
- la conservation des sites Caddy existants, avec validation puis restauration
  de la configuration précédente si le rechargement échoue ;
- les en-têtes HTTPS et le blocage public de l'ingestion privée ;
- les limites du service : mémoire maximale 512 Mio, 128 tâches et 16 384 fichiers ouverts ;
- la conservation des ports SSH détectés et des règles réseau existantes.

Pour préparer uniquement les protections sur un VPS déjà installé :

```bash
scp Server/Multiplayer/deploy/configure-security.sh deploy@192.0.2.71:/tmp/saturnfn-configure-security.sh
ssh -o BatchMode=yes -o PreferredAuthentications=publickey -o PasswordAuthentication=no deploy@192.0.2.71 'sudo bash /tmp/saturnfn-configure-security.sh saturnfn.invalid'
```

Cette commande recharge Caddy et prépare le fichier secret et le complément systemd.
Elle ne redémarre pas le service de jeu. Les limites et l'environnement seront
chargés lors de son prochain redémarrage. Elle ne modifie pas SSH.

Le déploiement complet, après tests et en dehors d'une partie active, utilise :

```bash
bash Server/Multiplayer/deploy/deploy.sh deploy@192.0.2.71 saturnfn.invalid
```

Le moteur et le launcher compatibles doivent être construits et distribués ensemble
avec le service. Une simple copie de JavaScript sur le VPS ne met pas à jour les
binaires déjà installés chez les joueurs. Les distributions précédentes restent
incompatibles avec la nouvelle capacité arène tant qu'elles n'ont pas été remplacées.

Vérifications après installation :

```bash
curl -fsS https://saturnfn.invalid/v1/health
curl -o /dev/null -sS -w '%{http_code}\n' https://saturnfn.invalid/internal/arena/results
ssh deploy@192.0.2.71 'sudo systemctl show saturnfn -p MemoryMax -p TasksMax -p LimitNOFILE; sudo stat -c "%a %U %G" /etc/saturnfn/arena.env; sudo ufw status'
```

La route interne publique doit répondre `404`, et le secret doit être `600 root root`.
Ne jamais afficher le contenu du fichier secret dans un journal, une capture ou une
description de changement. Les sauvegardes de la base doivent être conservées avant
toute migration ; revenir à une ancienne version du code peut exiger la restauration
de la base correspondante.

## Validation réelle et estimation

Les tests automatisés et la compilation valident les garde-fous et les formats.
Ils ne démontrent pas la réussite d'une partie Fortnite avec deux clients distants.
Les tests de déploiement couvrent la conservation des sites, le retour à la configuration
précédente si Caddy refuse, la confidentialité du secret et le refus d'une installation
pendant une partie récente encore ouverte. Les tests XMPP et QoS couvrent les limites
de connexions et de buffers, le délai d'authentification, le plafond des adresses UDP
et le refus d'une authentification en clair ajoutée dans le paquet de demande STARTTLS.
Il faut deux Macs, deux comptes et deux clients `13.40` simultanément disponibles
pour vérifier au minimum : attente seul, arrivée du second joueur, départ pendant
la préparation, bus, absence d'IA, élimination, victoire, retour au lobby et reconnexion.

Estimation de travail restante pour une livraison validée, hors attente du matériel :

| Travail | Temps actif estimé | Condition |
|---|---:|---|
| Implémentation et revue du code arène, tests et compilation | 4 à 8 h | Outils de compilation disponibles ; cette ligne ne couvre pas la livraison complète |
| Intégration, empaquetage conjoint et validation réelle de bout en bout | 3 à 5 jours | Deux Macs et leurs opérateurs disponibles ; inclut les corrections ordinaires |
| Essai complet avec deux Macs et contrôles VPS après déploiement | 4 à 8 h | Deux clients réels disponibles simultanément |
| Livraison si les essais révèlent des défauts de connexion ou de réplication | 1 à 2 semaines au total | Dépend du premier échec natif observé |
| Résultats classés automatisés avec une autorité indépendante | Estimation après choix d'un hôte de simulation de confiance | Le VPS Linux n'exécute pas l'hôte Mac actuel |

Les lignes d'essai et d'implémentation détaillent le travail inclus dans l'estimation
de livraison ; elles ne sont pas des délais à additionner ni une promesse de date.
Une arène entièrement validée ne peut pas être annoncée sur la seule base des tests
unitaires. L'estimation provisoire de livraison est de trois à cinq jours, ou une à
deux semaines si les essais exposent des défauts natifs. La garantie de résultats
classés automatiques demande en plus l'architecture d'autorité décrite ci-dessus.
