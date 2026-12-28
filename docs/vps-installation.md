# Installer le serveur SaturnFN sur ton VPS

Ce guide installe le service central SaturnFN ([architecture](architecture-multijoueur-mac-vps.md), §3.1 et §5.1).
Le launcher et le jeu s'y connectent pour les comptes, le lobby et la préparation des parties.

Ce que le VPS fait **aujourd'hui** :

- inscription avec un code d'invitation à usage unique, connexion, déconnexion ;
- pseudo unique entre tous les joueurs, modifiable depuis le launcher ;
- sessions de 30 jours, mots de passe en empreintes `scrypt`, HTTPS automatique.
- profils, casiers, boutique et contenu du lobby ;
- matchmaking et configuration native des objets et styles équipés, préparés sur le serveur.

Il gère aussi **les amis, leur présence et les groupes** du jeu : ajouter un ami par son pseudo, le voir en ligne, l'inviter et rejoindre son lobby, depuis n'importe quel Mac relié au VPS.

La simulation des parties tourne sur le Mac élu parmi les joueurs, pilotée par l'hôte natif. La file collective,
le choix d'un hôte commun et le relais WebSocket passent par le VPS. Leur validation avec plusieurs vrais
clients Fortnite reste nécessaire. L'avancement est suivi dans
[multijoueur-avancement.md](multijoueur-avancement.md).
L'arène Solo du chapitre 2 saison 3 et ses limites sont détaillées dans [arene-s13.md](arene-s13.md).

## 1. Ce qu'il te faut

| Quoi | Exactement |
|---|---|
| VPS | **Ubuntu 24.04 LTS** (ou Debian 12), 1 vCPU, 1 Go de RAM et 10 Go de disque suffisent. Accès SSH en `root` (ou un utilisateur avec `sudo`). |
| Nom de domaine | Un nom qui pointe vers l'adresse IP du VPS (voir ci-dessous). |
| Ports ouverts chez l'hébergeur | **22/tcp** (SSH), **80/tcp**, **443/tcp**, et pour le jeu **5222/tcp** (XMPP : amis, groupes) et **3552/udp** (mesure de latence de la région). Si ton hébergeur a un pare-feu dans son panneau (Hetzner Cloud Firewall, Oracle Security List, AWS Security Group…), ouvre-les là aussi. Le pare-feu du VPS lui-même est configuré par le script. |

### Le nom de domaine

Le launcher refuse d'envoyer un mot de passe sans HTTPS, et le certificat HTTPS gratuit (Let's Encrypt, obtenu automatiquement par Caddy) demande un nom, pas une adresse IP. Choisis une option :

- **A. Ton propre domaine.** Chez ton registrar, crée un enregistrement DNS :
  - type `A`, nom `saturnfn` (ou `@` pour le domaine lui-même), valeur `l'IP de ton VPS` → ton domaine sera `saturnfn.tondomaine.fr`.
  - Pas d'enregistrement `AAAA` : le XMPP et le QoS du jeu n'écoutent qu'en IPv4.
  - Chez **Cloudflare**, mets l'enregistrement en **« DNS only »** (nuage gris), jamais « Proxied » (nuage orange) : le proxy de Cloudflare ne transmet ni le XMPP (5222/tcp) ni le QoS (3552/udp), et Caddy doit obtenir lui-même son certificat. `install.sh` refuse un domaine qui ne mène pas directement au VPS, avant de toucher à quoi que ce soit.
- **B. Gratuit avec DuckDNS.** Va sur [duckdns.org](https://www.duckdns.org), connecte-toi, crée un sous-domaine (par exemple `saturnfn`), mets l'IP du VPS dans *current ip* puis clique *update ip*. Ton domaine sera `demo.saturnfn.invalid`.

N'utilise pas `sslip.io` ni `nip.io` : ces services ne sont pas dans la *Public Suffix List* (vérifié le 16 octobre 2026), donc tous leurs utilisateurs se partagent la même limite de certificats Let's Encrypt et l'obtention peut échouer. `duckdns.org` y est.

Vérifie depuis ton Mac que le nom pointe bien vers le VPS (la commande doit afficher son IP) :

```bash
dig +short demo.saturnfn.invalid
```

Dans toute la suite, remplace `demo.saturnfn.invalid` par ton domaine et `203.0.113.10` par l'IP de ton VPS.

## 2. Première connexion SSH

Depuis le Terminal du Mac :

```bash
ssh root@203.0.113.10
```

Compare l'empreinte SSH affichée avec celle de la console de ton hébergeur avant de l'accepter la première fois,
puis tape `exit` pour revenir sur le Mac. Le déploiement exige ensuite cette empreinte connue ; il refuse une
clé inconnue ou modifiée. Si ton hébergeur te donne un utilisateur comme `ubuntu` au lieu de `root`, utilise
`deploy@203.0.113.10` partout : le script passera par `sudo`.

Mets ensuite ta clé SSH sur le VPS (tu tapes le mot de passe une dernière fois) :

```bash
ssh-copy-id root@203.0.113.10
```

L'installation refuse ensuite les mots de passe SSH : seule une clé ouvre une session. Sans clé sur le compte qui
déploie, elle laisse les mots de passe ouverts et l'écrit en « ATTENTION ».

## 3. Installer (une commande depuis le Mac)

Va dans le dossier du projet :

```bash
cd "$HOME/Library/Mobile Documents/com~apple~CloudDocs/Projets/FortExternalServer-season-13"
```

Puis lance l'installation :

```bash
bash Server/Multiplayer/deploy/deploy.sh root@203.0.113.10 demo.saturnfn.invalid
```

Le script copie sur le VPS par SSH le service, le contenu du lobby (`Tools/Lobby` : actualités, boutique, défis, hotfix, images) et les données du build que ce Mac a préparées (`Saved/Lobby/cosmetics.json`, `cosmetic-metadata.json`, `keys.json` ; il refuse de partir sans elles), puis lance [`install.sh`](../Server/Multiplayer/deploy/install.sh) là-bas, qui :

1. installe `curl`, `ufw`, **Caddy** (serveur HTTPS) et **Node.js 24** (dépôt officiel NodeSource) ;
2. crée l'utilisateur système `saturnfn`, sans shell ni mot de passe ;
3. sauvegarde la base SQLite et l'ancien code avant une mise à jour, puis installe le service dans `/opt/saturnfn` ;
4. configure Caddy pour ton domaine, conserve les autres sites, sert `/releases/*` et bloque `/internal/*` ;
5. autorise SSH, 80, 443, 5222/tcp et 3552/udp puis active le pare-feu ; les autres règles déjà présentes sont conservées ;
6. copie le certificat de Caddy pour le XMPP du jeu (`saturnfn-tls-sync`, puis deux fois par jour) ;
7. programme une sauvegarde quotidienne de la base ;
8. prépare les limites systemd et le secret privé d'autorité arène, redémarre le service puis vérifie HTTP et XMPP chiffré ;
9. durcit le système ([`configure-system.sh`](../Server/Multiplayer/deploy/configure-system.sh)) : SSH par clé uniquement,
   **fail2ban** contre les essais de mots de passe (ton adresse n'est jamais bloquée), réglages réseau du noyau, et des
   mises à jour qui ne coupent jamais une partie (voir « Entretien »). Le déploiement vérifie à la fin que ta clé ouvre
   toujours une session.

Il faut 2 à 5 minutes. La fin doit ressembler à ça :

```text
HTTPS OK : {"service":"saturnfn","protocolVersion":2,"game":true}
XMPP du jeu OK (STARTTLS, certificat de demo.saturnfn.invalid).

Installé.
  Adresse du serveur à mettre dans le launcher : https://demo.saturnfn.invalid
  Créer un code d'invitation                  : saturnfn-admin invite
```

Si tu vois « HTTPS pas encore prêt », le service tourne mais le certificat n'est pas encore obtenu : vérifie le DNS (étape 1) et les ports 80/443 chez l'hébergeur. Caddy réessaie tout seul.

### Ce qui est installé sur le VPS, exactement

| Chemin | Contenu |
|---|---|
| `/opt/saturnfn/*.js` | Le service (copie de [`Server/Multiplayer`](../Server/Multiplayer)), propriété de root, lecture seule pour le service |
| `/opt/saturnfn/lobby/` | Le contenu du lobby (`profiles.js`, `season.js`, `Season13/`, `CloudStorage/`), copié depuis `Tools/Lobby` |
| `/var/lib/saturnfn/saturnfn.db` | La base SQLite : comptes, sessions, invitations, objets possédés, amis, **profils de jeu complets**, fichiers du jeu, parties jouées (droits `600`, utilisateur `saturnfn`) |
| `/opt/saturnfn/cosmetics.json`, `cosmetic-metadata.json` | Les objets du build, leurs styles, leur rareté et leur nom en jeu (français et anglais), copiés depuis ton Mac (casiers, boutique du jeu et du launcher, `saturnfn-admin search` et `give`) |
| `/opt/saturnfn/keys.json` | Les clés des paks du build, que le jeu demande au serveur avec sa session de jeu valide (droits `640`, lisible par le seul service) |
| `/var/lib/saturnfn/tls/` | Copie du certificat de Caddy pour le XMPP du jeu (`/usr/local/sbin/saturnfn-tls-sync`, timer `saturnfn-tls-sync.timer`) |
| `/var/backups/saturnfn/saturnfn-AAAAMMJJ-HHMMSS.db` | Sauvegardes quotidiennes, les 14 dernières |
| `/etc/systemd/system/saturnfn.service` | Le service : HTTP sur `127.0.0.1:3560` seulement (derrière Caddy), XMPP du jeu sur 5222 (STARTTLS obligatoire), écho QoS sur 3552/udp |
| `/etc/systemd/system/saturnfn-backup.service` et `.timer` | La sauvegarde, chaque jour vers 4 h |
| `/srv/saturnfn/releases/` | Archives versionnées du moteur et du launcher, et `manifest.json`, servis directement par Caddy avec reprise `Range` |
| `/etc/caddy/saturnfn-releases.caddy` | Route `/releases/*`, sans listing, fichiers cachés exclus, manifeste sans cache |
| `/etc/caddy/saturnfn-security.caddy` | Refus public des routes `/internal/*`, en-têtes HTTPS et limite globale des corps de requête à 4 Mio |
| `/etc/saturnfn/arena.env` | Secret de l'autorité des résultats arène, généré sur le VPS, propriétaire root et droits `600` ; jamais distribué aux joueurs |
| `/etc/saturnfn/anticheat.env` | Optionnel, écrit par toi : le webhook Discord de l'anti-triche (`SATURNFN_DISCORD_WEBHOOK=…`), root et droits `600` |
| `/etc/systemd/system/saturnfn.service.d/security.conf` | Limites mémoire, processus et fichiers ouverts ; protections supplémentaires du service |
| `/etc/caddy/Caddyfile` | `ton domaine → 127.0.0.1:3560`, sans journal d'accès (les en-têtes contiennent les jetons). Un ancien Caddyfile est sauvegardé à côté. |
| `/usr/local/bin/saturnfn-admin` | La commande d'administration |
| Règles `ufw` | SSH, 80/tcp, 443/tcp, 5222/tcp, 3552/udp |
| `/etc/ssh/sshd_config.d/00-saturnfn.conf` | SSH : clés seulement, pas de `root` (sauf si tu déploies en `root`), 3 essais par connexion |
| `/etc/fail2ban/jail.d/saturnfn.local` | 5 échecs SSH en 10 minutes : adresse bloquée 1 h, jusqu'à 1 semaine en récidive (table nftables `f2b-table`) |
| `/etc/sysctl.d/90-saturnfn.conf` | Pas de redirections ICMP, file SYN agrandie (cookies SYN actifs) |
| `/etc/needrestart/conf.d/saturnfn.conf`, `/etc/apt/apt.conf.d/52saturnfn-unattended-upgrades` | Les mises à jour automatiques ne redémarrent ni le service ni Caddy, et laissent la mise à jour de Caddy à la maintenance |
| `/usr/local/sbin/saturnfn-maintenance` et `saturnfn-maintenance.timer` | Chaque heure, entre 3 h et 6 h (Paris) et seulement si personne ne joue : mise à jour de Caddy, redémarrages après une mise à jour, redémarrage du VPS pour un nouveau noyau |

Le port 3560 n'est jamais exposé à Internet : seul Caddy, en HTTPS, y accède. Le service refuse même de démarrer sur une autre adresse que `127.0.0.1`.

Les extracteurs de paquets et `keys.json` sont exclus des nouvelles archives du moteur. Les catalogues restent
sur le VPS ; `match-config.js` en déduit la configuration nécessaire à chaque partie. Le jeu doit néanmoins
recevoir certaines données et clés pour fonctionner : ces réponses et le code natif exécuté sur le Mac restent
inspectables. Conserver les anciennes distributions hors de `/srv/saturnfn/releases` évite de continuer à
publier leurs anciennes copies, sans pouvoir révoquer les fichiers déjà téléchargés.

## 4. Vérifier depuis le Mac

```bash
curl https://demo.saturnfn.invalid/v1/health
```

Réponse attendue :

```json
{"service":"saturnfn","protocolVersion":2,"game":true}
```

## 5. Créer les codes d'invitation

Sur le VPS (`ssh root@203.0.113.10`) :

```bash
saturnfn-admin invite 5
```

Chaque ligne affichée est un code du type `K7QM-2XRP-9DTA-H4WC`, utilisable une seule fois. Donne un code par ami, en privé.

| Commande sur le VPS | Effet |
|---|---|
| `saturnfn-admin invite 3` | Crée 3 codes (1 à 50) |
| `saturnfn-admin invites` | Liste les codes et qui les a utilisés |
| `saturnfn-admin discord-invites` | Liste les codes donnés par le bot Discord (membre, code, compte créé) |
| `saturnfn-admin discord-reset <id>` | Laisse un membre Discord redemander un code (son code inutilisé est supprimé) |
| `saturnfn-admin accounts` | Liste les comptes (identifiant, pseudo, état, date) |
| `saturnfn-admin reset-password Nova` | Donne un mot de passe temporaire à `Nova` et ferme ses sessions |
| `saturnfn-admin disable Nova` | Bloque le compte et ferme ses sessions |
| `saturnfn-admin enable Nova` | Débloque le compte |
| `saturnfn-admin backup` | Sauvegarde immédiate |
| `saturnfn-admin vbucks Nova 1000` | Ajoute 1 000 V-Bucks au compte `Nova`, même hors ligne |
| `saturnfn-admin rewards` | Récompenses des parties hébergées sur 7 jours (`rewards 30` pour 30), rapports réduits par l'anti-triche d'abord |
| `saturnfn-admin hosting Nova off` | `Nova` n'est plus élu hôte et ses rapports de partie ne rapportent plus rien (`on` pour annuler, sans argument pour voir) |
| `journalctl -u saturnfn -f` | Journal du service en direct (sans mots de passe ni jetons) |

Il n'y a pas encore de « mot de passe oublié » dans le launcher : utilise `reset-password` et transmets le mot de passe temporaire.

Les comptes commencent avec **3 000 V-Bucks**. La commande `vbucks <compte> <montant>` accepte un identifiant de connexion,
un pseudo ou un identifiant de compte, puis un entier strictement positif. Les crédits sont conservés en base jusqu'à leur
application au profil ; ils apparaissent à sa prochaine lecture, y compris après un redémarrage du service. Le jeu peut attendre
le retour au lobby pour actualiser le solde affiché. Les parties ajoutent aussi 50 V-Bucks par kill et 100 V-Bucks par victoire.

### Ce que chaque compte possède

C'est toi qui décides. Un nouveau compte n'a que les **objets de base** : les 8 skins par défaut du Chapitre 2, la pioche, le planeur, la traînée, l'écran de chargement, la musique et l'emote par défaut. Le reste, tu le donnes sur le VPS :

| Commande sur le VPS | Effet |
|---|---|
| `saturnfn-admin locker Nova full` | Offre le casier complet en cadeau de SaturnFN, même si le jeu est déjà ouvert |
| `saturnfn-admin locker Nova base` | Retire le casier complet : objets de base + objets donnés |
| `saturnfn-admin locker Nova reset` | Retire le full locker, tous les objets donnés et les cadeaux de casier ; remet uniquement les objets de base |
| `saturnfn-admin give Nova CID_434_Athena_Commando_F_StealthHonor Pickaxe_ID_138_Gnome` | Donne un skin et une pioche (un ou plusieurs objets) |
| `saturnfn-admin give Nova "Hache Léviathan"` | Donne un objet par son nom en jeu, en français ou en anglais, entre guillemets |
| `saturnfn-admin give Nova saturnfn` | Donne tous les objets de la **Série SaturnFN** (les cosmétiques portés depuis d'autres saisons) |
| `saturnfn-admin saturnfn` | Liste les objets de la Série SaturnFN avec leurs noms |
| `saturnfn-admin take Nova Pickaxe_ID_138_Gnome` | Reprend la pioche ; elle quitte aussi le casier équipé |
| `saturnfn-admin locker Nova` | Montre ce que `Nova` possède |
| `saturnfn-admin search léviathan` | Trouve un objet par son nom en jeu ou son nom de code (plusieurs mots possibles : `search glider umbrella`) |

Les noms sont ceux du build : `CID_…` skins, `BID_…` sacs à dos, `Pickaxe_…` pioches, `Glider_…` planeurs, `EID_…` emotes, `SPID_…` tags, `Emoji_…`, `TOY_…`, `Wrap_…` revêtements, `Trails_…` traînées, `LSID_…` écrans de chargement, `MusicPack_…` musiques. Les majuscules et les accents ne comptent pas, et le nom affiché en jeu marche aussi (« Colora », « Wonder », « hache leviathan ») s'il désigne un seul objet. `search` et la vérification des noms utilisent les fichiers que `deploy.sh` copie depuis ton Mac : `Saved/Lobby/cosmetics.json` (créé au premier lancement du jeu), `cosmetic-metadata.json` pour les noms et `cosmetic-ports.json` pour les objets portés, qui restent donnables même si la liste des objets est plus ancienne.

- Le changement s'applique **tout de suite** : le lobby tourne sur le serveur, la prochaine requête du jeu voit les nouveaux objets (au plus tard en revenant au lobby).
- `locker Nova full` envoie aussi une notification au jeu connecté (vérification chaque seconde) et une boîte cadeau signée **SaturnFN**, avec le message « SaturnFN t’offre le full locker. Amuse-toi bien ! ». Le cadeau présente les objets que le compte ne possédait pas encore. Pendant une partie, l’écran cadeau peut attendre le retour au lobby ; aucune relance n’est nécessaire.
- Si le joueur est hors ligne, le cadeau attend dans la base jusqu’à sa prochaine connexion. Une commande `full` répétée ne crée pas de doublon, et un cadeau ouvert ne revient pas au redémarrage. `base` retire aussi le cadeau non ouvert ; un nouveau `full` remplace l’ancien cadeau éventuel.
- Pour retirer **tout ce qui a été ajouté** à un compte, utilise `saturnfn-admin locker Nova reset`. Le joueur retrouve uniquement les objets de base ; ses statistiques, sa progression et ses V-Bucks sont conservés. Les objets retirés quittent aussi son équipement à la prochaine requête du jeu (au plus tard au retour au lobby).
- La **boutique du launcher** affiche les V-Bucks et les offres actuelles du jeu. Les joueurs peuvent confirmer
  leurs achats sans lancer Fortnite ; le VPS vérifie le prix et le solde avant d’enregistrer le débit et les objets.
  Les achats sont aussi disponibles depuis le jeu. Déploie la nouvelle version du service avant de distribuer le launcher recompilé.
- Le serveur vérifie tout : un objet non possédé ne peut pas être équipé, quoi qu'on modifie sur un Mac.

## 6. Brancher le launcher

Mets l'adresse du serveur dans [`Launcher/saturnfn.config.json`](../Launcher/saturnfn.config.json) :

```json
{ "manifestUrl": "https://demo.saturnfn.invalid/releases/manifest.json", "serverUrl": "https://demo.saturnfn.invalid" }
```

(Garde ton `manifestUrl` s'il est déjà rempli.) Avec `serverUrl` vide, le launcher reste en mode local, comme avant.

Pour essayer sans modifier le fichier, depuis le dossier `Launcher` :

```bash
SATURN_SERVER_URL=https://demo.saturnfn.invalid npm run dev:repo
```

`SATURN_SERVER_URL` ne marche qu'en développement ; une app installée utilise seulement `saturnfn.config.json`.

Pour publier, depuis le dossier `Launcher` :

```bash
npm run dist
```

Le `.dmg` produit contient l'adresse du serveur **et** le nouveau moteur, qui n'a plus de lobby : il faut donc que le serveur soit à jour (`deploy.sh`) avant de donner ce `.dmg` à tes amis.

### Ce que voit le joueur

- **Nouveau joueur** : après l'intro, l'étape « Ton compte SaturnFN » propose *Se connecter* ou *Créer un compte* (identifiant, mot de passe d'au moins 8 caractères, code d'invitation).
- **Joueur déjà installé** : au prochain lancement, un écran « Connecte-toi à SaturnFN » s'affiche avant la page Jouer.
- **Mon compte** : affiche `Compte <identifiant> sur <ton domaine>` et un bouton *Se déconnecter*. Le changement de pseudo passe par le serveur (pseudo unique).
- **Jouer** : le launcher revérifie la session, demande au serveur un code de connexion à usage unique et lance Fortnite avec. Le jeu parle ensuite directement au serveur (lobby, casier, amis, groupes, matchmaking). Si le serveur ne répond pas, il n'y a rien à lancer : le launcher le dit. Si la session est fermée ou le compte bloqué, il redemande la connexion.
- **Pendant le jeu**, garde le launcher ouvert : quand tu cliques sur *Jouer* dans Fortnite, c'est le serveur qui demande au launcher de démarrer la partie sur ton Mac. Launcher fermé, Fortnite affiche un message au lieu de chercher.
- La session est gardée chiffrée par le trousseau macOS ; le mot de passe n'est jamais enregistré.
- **Casier** : il est sur le serveur, rien n'est gardé sur le Mac. Le joueur le retrouve tel quel sur n'importe quel Mac. Un compte qui avait déjà envoyé son casier avec un ancien launcher le retrouve à sa première connexion du jeu.
- Dans Fortnite, la région de matchmaking s'appelle maintenant **« Europe »** (plus « LOCAL ») et affiche la vraie latence vers le serveur.

## 7. Mettre à jour le serveur

Relance la même commande depuis le Mac. Les comptes et la base sont conservés.

```bash
bash Server/Multiplayer/deploy/deploy.sh deploy@192.0.2.71 saturnfn.invalid
```

### Changer de domaine

Le service est passé de `legacy.saturnfn.invalid` à `saturnfn.invalid` le 4 décembre 2026. Pour changer encore :

1. Fais pointer le nouveau domaine vers le VPS (enregistrement `A`, « DNS only », voir plus haut) et, si tu veux, `www` aussi.
2. Relance `deploy.sh` avec le nouveau domaine. Le script refuse tant que le DNS ne mène pas au VPS. Ensuite il met le nouveau domaine en tête du site Caddy (`nouveau.domaine, ancien.domaine {`) : l'ancien reste servi à l'identique (API, `/releases`, site), car les launchers déjà installés l'ont dans leur configuration. `www.<domaine>` renvoie vers le domaine dès que son DNS mène au VPS. Le service donne désormais le nouveau nom au jeu (XMPP, matchmaking) et copie son certificat pour le XMPP.
3. Dans `Launcher/saturnfn.config.json`, mets les nouvelles adresses et garde l'ancienne dans `previousServerUrls` : la session enregistrée sous l'ancienne adresse reste connectée. Publie ensuite le launcher.
4. Sur chaque serveur de parties Linux, change `SATURN_SERVER_URL` dans `/etc/saturnfn/match-server-<n>.env`, puis redémarre `saturn-match-server@<n>` hors partie.
5. Ne supprime l'ancien domaine (DNS et ligne Caddy) qu'une fois tous les joueurs passés sur un launcher qui a la nouvelle adresse.

Au premier démarrage d'une nouvelle version, le service met la base à jour tout seul (la version 2 ajoute les casiers, la version 3 les objets possédés, la version 4 les amis, la version 5 les profils du jeu et la version 6 les cadeaux de casier). L'inverse est refusé : une ancienne version du service ne démarre pas sur une base plus récente (« mets le service à jour »). Fais donc une sauvegarde (`saturnfn-admin backup`) avant une mise à jour. Les launchers plus anciens continuent de fonctionner, sans synchroniser le casier.

## 8. Sauvegardes et restauration

Copier les sauvegardes sur ton Mac :

```bash
scp 'root@203.0.113.10:/var/backups/saturnfn/saturnfn-*.db' ~/Desktop/
```

Restaurer une sauvegarde, sur le VPS (remplace le nom du fichier) :

```bash
systemctl stop saturnfn
cp /var/backups/saturnfn/saturnfn-20261017-040000.db /var/lib/saturnfn/saturnfn.db
rm -f /var/lib/saturnfn/saturnfn.db-wal /var/lib/saturnfn/saturnfn.db-shm
chown saturnfn:saturnfn /var/lib/saturnfn/saturnfn.db && chmod 600 /var/lib/saturnfn/saturnfn.db
systemctl start saturnfn
```

Après une restauration, chaque Mac reprend le casier de la sauvegarde à son prochain lancement : les changements faits depuis sont perdus.

## 9. Entretien et dépannage

Les mises à jour de sécurité d'Ubuntu s'installent seules chaque jour. Ce qui couperait une partie attend la nuit :
`saturnfn-maintenance` redémarre le service, Caddy ou le VPS entre 3 h et 6 h, seulement quand aucune partie ne tourne
et qu'aucun jeu n'est connecté. Node.js se met à jour à chaque déploiement. Pour tout appliquer tout de suite, quand
personne ne joue :

```bash
sudo saturnfn-maintenance --now
```

Journal de la maintenance : `journalctl -u saturnfn-maintenance -n 30 --no-pager`. Adresses bloquées par fail2ban :
`sudo fail2ban-client status sshd`.

| Problème | À regarder |
|---|---|
| Le launcher dit « serveur injoignable » | `curl https://demo.saturnfn.invalid/v1/health` depuis le Mac, puis `systemctl status saturnfn` sur le VPS |
| Le service ne démarre pas | `journalctl -u saturnfn -n 50 --no-pager` |
| Pas de HTTPS | `journalctl -u caddy -n 50 --no-pager` : DNS, ports 80/443 chez l'hébergeur |
| « Trop d'essais » | 5 échecs en une minute bloquent l'adresse et l'identifiant pendant une minute |
| Tu utilises SSH sur un autre port que 22 | Le script détecte le port de `sshd` et l'autorise avant d'activer le pare-feu. En cas de doute, garde la console de secours de ton hébergeur sous la main pendant la première installation. |
| SSH refuse ton mot de passe (« Permission denied (publickey) ») | Normal : seule ta clé est acceptée. Depuis un autre ordinateur, ajoute d'abord sa clé publique à `~/.ssh/authorized_keys` sur le VPS (depuis ce Mac, ou par la console de secours de l'hébergeur, qui accepte toujours le mot de passe). |
| Ton adresse est bloquée par fail2ban | Depuis la console de secours de l'hébergeur : `sudo fail2ban-client set sshd unbanip <ton-ip>` |


### Anti-triche : webhook Discord et bans

Le service envoie chaque tricheur banni, chaque suspicion et chaque ban ou déban de l'admin en embed sur un salon Discord. Le
lien du webhook est un secret (quiconque l'a peut écrire dans le salon) : il ne va jamais dans le repo, seulement sur le VPS.

```bash
sudo install -o root -g root -m 600 /dev/null /etc/saturnfn/anticheat.env
sudo nano /etc/saturnfn/anticheat.env      # une ligne : SATURNFN_DISCORD_WEBHOOK=https://discord.com/api/webhooks/…
sudo saturnfn-maintenance --now            # ou attendre la nuit : le service relit le fichier à son redémarrage
```

Le journal confirme la prise en compte (`journalctl -u saturnfn -n 20`) : sans webhook, il écrit « SATURNFN_DISCORD_WEBHOOK
absent ». Les bans se gèrent avec `saturnfn-admin ban|unban|bans|cheats` (voir `saturnfn-admin help`).

## 10. Héberger les mises à jour

La nouvelle installation configure `/releases/*` avant le service HTTP des comptes, à l’aide d’un import Caddy.
Sur un VPS déjà installé, copie et lance seulement ce script (les comptes et le service de jeu restent en place) :

```sh
scp Server/Multiplayer/deploy/configure-releases.sh deploy@192.0.2.71:/tmp/saturnfn-configure-releases.sh
ssh deploy@192.0.2.71 'sudo bash /tmp/saturnfn-configure-releases.sh saturnfn.invalid'
```

Il crée `/srv/saturnfn/releases` en lecture pour Caddy, ajoute son import au site demandé, valide la configuration
et recharge Caddy. Il conserve les autres sites et sauvegarde les fichiers modifiés sous `.avant-releases.<date>`.
En cas d’échec du rechargement, il restaure la configuration précédente. Le script est réexécutable.

Caddy sert les ZIP/DMG avec `Range` et un cache long (leurs noms changent avec leur empreinte), les fichiers JSON
avec `Cache-Control: no-store, no-cache, must-revalidate`. Le listing des dossiers est désactivé et les fichiers
cachés, dont les dossiers de publication, sont exclus. Les archives sont publiques : ne publie aucun secret du VPS.

Publie le moteur et le manifeste depuis le Mac avec le [script de publication du launcher](../Launcher/README.md#publier).
Une première publication exige seulement le moteur : le build Fortnite est facultatif, et les joueurs peuvent importer
leur dossier déjà installé. Le VPS n’a donc pas besoin de stocker les 52 Go de l’archive du jeu.

```sh
cd Launcher
npm run engine:pack
node scripts/publish-release.mjs \
  --target deploy@192.0.2.71 --base-url https://saturnfn.invalid/releases --sudo \
  --engine dist-engine/engine-<version>.zip --dry-run
```

Retire `--dry-run` pour publier. Les tailles et SHA256 sont calculés automatiquement. Le script conserve tout build ou
launcher déjà publié, téléverse les fichiers sous des noms immuables puis publie le manifeste en dernier par renommage
atomique. Un verrou empêche deux publications simultanées et une modification concurrente du manifeste provoque un refus.
Pour les mises à jour du launcher, ajoute le ZIP universel `--launcher` et éventuellement le DMG `--dmg` ; le ZIP sert à
l’installation automatique et le DMG reste disponible pour une installation manuelle.

Vérification après publication (remplace l’URL d’archive par celle du manifeste) :

```sh
curl -i https://saturnfn.invalid/releases/manifest.json
curl -I https://saturnfn.invalid/releases/
curl -i -H 'Range: bytes=0-0' https://saturnfn.invalid/releases/engine-<version>-<empreinte>.zip
```

Attendu : manifeste `200` sans cache ; dossier `403` ou `404` sans listing ; archive `206` avec `Content-Range` et un
seul octet. Tant que la première publication n’a pas été faite, le manifeste répond `404`.

Pour corriger une régression, reconstruis les sources de la version précédente avec un nouveau numéro de version,
puis publie cette nouvelle archive : les clients installent uniquement les versions plus récentes. Les archives historiques
sont conservées. Retirer manuellement des archives n’est utile qu’après avoir laissé terminer les téléchargements existants.
Ne remplace jamais le contenu d’un nom d’archive déjà publié.
