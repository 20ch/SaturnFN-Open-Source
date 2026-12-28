# Préproduction isolée SaturnFN (VPS dédié + Mac M1 hôte)

Un backend de test complet, **séparé de la production** : son propre VPS, son propre domaine HTTPS, sa propre base,
ses propres secrets. Il sert à essayer une version avant de la mettre en production, avec un Mac M1 qui héberge les
parties LateGame Arena comme hôte dédié.

```
Mac de dev ──build-package.js──▶ saturnfn-staging.tar.gz ──(copie manuelle)──▶ VPS de préproduction
                                                                                 ├─ Caddy  https://<domaine-preprod>
                                                                                 ├─ saturnfn-staging (127.0.0.1:3560)
                                                                                 ├─ XMPP 5222/tcp, QoS 3552/udp
Mac M1 dédié ──connexions sortantes seulement (HTTPS + relais WebSocket)──────────┘
```

## Ce que le paquet contient, et ce qu'il refuse

| Contenu | Dans le paquet |
|---|---|
| Service des comptes (`Server/Multiplayer`, liste fixe de `package-rules.js`) | ✓ |
| Code et contenu du lobby (`Tools/Lobby`), données du build (`Saved/Lobby` : cosmétiques, clés pak) | ✓ |
| Outils de préproduction (`deploy/` : installation, sauvegarde, restauration, vérification) | ✓ |
| Bot Discord (`discord-*.js`), son jeton, ses salons | — |
| Fichiers `.env`, bases SQLite, certificats, clés SSH | — |
| Clés Stripe, webhooks, clé des résultats arène, empreinte admin | — |
| Adresses IP publiques (dont celles de production), identifiants Discord | — |
| Dépendances npm | — |

Le générateur prend **uniquement** les fichiers de la liste blanche, refuse les liens symboliques, vérifie que chaque
`require('./…')` se résout dans le paquet et que tout le reste est un module intégré de Node, puis écrit un
`MANIFEST.json` avec le sha256 de chaque fichier. `verify-package.js` refait tous ces contrôles sur le VPS avant
l'installation : un fichier en trop, en moins ou modifié bloque tout.

## 1. Construire le paquet (Mac, hors ligne)

```bash
node Tools/StagingVPS/build-package.js --out /tmp/saturnfn-staging-$(date +%Y%m%d)
node /tmp/saturnfn-staging-*/saturnfn-staging/deploy/verify-package.js /tmp/saturnfn-staging-*/saturnfn-staging
```

Les données du build viennent de `Saved/Lobby` (préparées par `node Tools/Lobby/prepare.js`), ou de `--game-data <dossier>`.
Le résultat indique le commit source et les fichiers sources qui diffèrent de ce commit.

## 2. Configurer

Copie `staging.env.example` en `staging.env` **hors du dépôt**, renseigne le domaine, puis :

```bash
node Tools/StagingVPS/staging-config.js validate staging.env
```

Sont refusés : le domaine de production et ses sous-domaines, toute variable Discord, Stripe, de surveillance de la
production, l'admin web, les réglages que l'installateur fixe lui-même, et toute adresse IP de production.

Pour voir exactement ce qui sera installé (unités systemd, Caddyfile, pare-feu) sans rien installer :

```bash
bash /tmp/…/saturnfn-staging/deploy/install-staging.sh --render /tmp/rendu staging.env
```

## 3. Installer sur le VPS de préproduction (plus tard, avec accord humain)

Sur un VPS **vierge** Ubuntu 24.04 ou Debian 12, après avoir fait pointer le domaine vers lui (enregistrement A, sans proxy) :

```bash
tar -xzf saturnfn-staging.tar.gz && cd saturnfn-staging
sudo bash deploy/install-staging.sh /root/staging.env
```

L'installateur refuse, **avant toute modification** :
- une machine qui porte la production (`saturnfn.service`, le bot, `/etc/saturnfn`, `/opt/saturnfn`, un hôte de parties Linux…) ;
- une machine dont une adresse IP est celle de la production ;
- un paquet modifié, une configuration refusée, un domaine qui ne mène pas à ce VPS.

Noms séparés de la production, pour qu'aucune commande de production ne s'y applique par erreur :

| Élément | Préproduction |
|---|---|
| Service | `saturnfn-staging` (pas de `saturnfn-discord`) |
| Code | `/opt/saturnfn-staging` |
| Base | `/var/lib/saturnfn-staging/saturnfn.db` |
| Configuration | `/etc/saturnfn-staging/staging.env` (root, 600) |
| Sauvegardes | `/var/backups/saturnfn-staging/` |
| Admin | `saturnfn-staging-admin` |

Pare-feu : SSH, 80, 443 (HTTPS et relais), 5222/tcp (XMPP), 3552/udp (QoS). **Aucun port de jeu direct.**

## 4. Le Mac M1 comme hôte dédié (`SATURNFN_DEDICATED_HOSTS`)

1. Crée un code : `saturnfn-staging-admin invite`, puis un compte dédié avec le launcher de test pointé sur `https://<domaine-preprod>`.
2. Relève son ID : `saturnfn-staging-admin accounts` (`id=<32 caractères>`).
3. Déclare-le, puis applique :
   ```bash
   sudo node /opt/saturnfn-staging/deploy/staging-config.js set-dedicated /etc/saturnfn-staging/staging.env <id>:solo
   sudo bash /opt/saturnfn-staging/deploy/install-staging.sh --apply-config
   ```
Dès qu'un hôte dédié est déclaré, LateGame Arena n'est hébergé que par lui ; s'il est hors ligne, le mode affiche « hors ligne ».

**Relais seul** : le Mac M1 n'ouvre aucun port entrant. Il joint le VPS en sortie (HTTPS et WebSocket du relais) ;
les joueurs passent tous par le relais du VPS. Côté Mac, l'agent hôte doit tourner avec `SATURN_DIRECT=0` (pas d'offre
UDP directe) et un compte dédié à la préproduction. Ce dossier ne contient pas l'agent hôte du Mac.

## 5. Sauvegarde et restauration

- Automatique : chaque jour vers 04:30 (`saturnfn-staging-backup.timer`), 14 archives gardées.
- À la main, avant un test risqué : `sudo saturnfn-staging-backup`.
- Contenu : base SQLite cohérente (`VACUUM INTO`, `integrity_check`), `staging.env`, `MANIFEST.json` du paquet installé,
  `BACKUP.json` (marque `saturnfn-staging` et sha256), plus `staging-<date>.tar.gz.sha256` à côté.
- Restaurer :
  ```bash
  sudo bash /opt/saturnfn-staging/deploy/restore.sh /var/backups/saturnfn-staging/staging-<date>.tar.gz [--with-config]
  ```
  Vérifie sha256, contenu, marque et intégrité **avant** d'arrêter le service, garde la base actuelle dans
  `before-restore-<date>/`, et la remet automatiquement si le service ne répond plus.
- Une base de production est **refusée** : la préproduction démarre avec une base neuve et des comptes de test.
- Copier une archive hors du VPS : `scp` depuis le Mac (elle contient `staging.env` et donc la clé arène de préproduction).

## Limites connues

- Le launcher et l'admin web visent le domaine de production : il faut un launcher de test réglé sur le domaine de
  préproduction ; l'admin web ne répond qu'à l'origine de production (on utilise `saturnfn-staging-admin`).
- Quelques messages du service citent encore le site de production (texte affiché seulement, aucune connexion).
- Pas de durcissement système complet (SSH par clé seule, fail2ban, mises à jour automatiques) : `configure-system.sh`
  de la production vise le service `saturnfn` ; à faire à la main ou dans une version suivante.
- Pas de site `/releases` ni de boutique Discord ; la boutique tourne sur sa rotation par défaut.
- Les vidéos de rediffusion (`/var/lib/saturnfn-staging/replays`) ne sont pas sauvegardées.
