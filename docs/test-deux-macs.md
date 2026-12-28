# Essai à deux Macs (palier A)

But : vérifier qu'un deuxième Mac rejoint la partie hébergée par le premier ([architecture](architecture-multijoueur-mac-vps.md), §15, palier A). **Personne ne l'a encore fait** : cet essai dira ce qui marche et ce qui bloque. Il faut le réussir avant les amis, les groupes ou la file d'attente.

> **Depuis le 07/11/2026, le jeu refuse toute connexion de partie hors du Mac** : un invité ne rejoint que le relais du VPS sur `127.0.0.1`, pour qu'un hôte ne puisse jamais voir son IP (`Tools/Match/MacJoinGuard.h`). Cet essai en connexion directe ne marche donc que si le Mac invité lance Fortnite avec `SATURNFN_DIRECT_JOIN=1 node Tools/Lobby/launch.js`. Les vrais joueurs passent toujours par le relais.

> **Durcissement du 16/11/2026 :** cet ancien essai direct est réservé au développement hors ligne du dépôt, sans `SATURNFN_SERVICE_URL`. En ligne, `SATURNFN_DIRECT_JOIN` est ignoré, le jeu est lancé avec `-MULTIHOME=127.0.0.1` et une affectation automatique refuse toute destination autre que son relais local. Un client déjà ouvert doit être relancé pour appliquer cette protection. Les étapes historiques ci-dessous ne décrivent pas le matchmaking public actuel.

## Ce qu'il faut

- **Deux Macs** avec la même version de SaturnFN et le build 13.40 installé.
- **Le même réseau** : même box, Wi-Fi ou câble. Par Internet, ce sera le palier B (WireGuard via le VPS), pas encore installé.
- **Deux comptes SaturnFN différents**, un par Mac. Le même compte sur les deux Macs masquerait un vrai problème.
- Facultatif : donne le casier complet aux deux comptes, sur le VPS, pour équiper ce que vous voulez.

```bash
saturnfn-admin locker <compte> full
```

## Étapes

### Sur le Mac hôte (A)

1. SaturnFN → **Paramètres** → **Essai à deux Macs** → **Héberger**.
2. Note l'adresse affichée (par exemple `192.168.1.42`) et donne-la à l'invité.
3. **Lancer Fortnite**, choisis **Solo** dans le lobby, puis **Jouer**.
4. La première fois, macOS peut demander d'autoriser les connexions entrantes pour Fortnite : clique **Autoriser**. Si tu as raté la fenêtre : Réglages Système → Réseau → Coupe-feu → Options, et autorise `FortniteClient-Mac-Shipping`.
5. La partie se charge, puis l'échauffement **attend l'invité jusqu'à 3 minutes**, bots compris. Si personne n'arrive, le bus part quand même.

### Sur le Mac invité (B)

6. SaturnFN → **Paramètres** → **Essai à deux Macs** → **Rejoindre**, écris l'adresse de A, puis **Enregistrer**.
7. **Lancer Fortnite**, choisis **le même mode que A**, puis **Jouer**, pendant que A est dans l'échauffement.
8. B ne lance pas de partie chez lui : son jeu part vers le Mac A.

## Ce qu'il faut regarder

Si B arrive dans la partie de A, coche ce qui marche (liste du palier A, §15) :

- [ ] Les deux joueurs se voient bouger, sauter et changer d'arme.
- [ ] Tirs, boucliers, dégâts et éliminations sont cohérents des deux côtés.
- [ ] Constructions, modifications, destructions, ressources et objets ramassés sont partagés.
- [ ] L'invité a son inventaire et contrôle bien son personnage.
- [ ] Le bus, la tempête et la fin de partie sont les mêmes pour les deux.
- [ ] L'invité peut quitter sans arrêter la partie de A ; si A ferme le jeu, la partie s'arrête.

Si B reste bloqué au chargement puis revient au lobby, la connexion n'a pas abouti. Causes possibles : pare-feu de A, mauvaise adresse, ou A qui a refusé le joueur.

## Les journaux à m'envoyer

Dans SaturnFN : **Paramètres** → **Données & expérience** → **Ouvrir le dossier** (`~/Library/Application Support/SaturnFN/engine/Saved/Lobby`), ou **Paramètres** → **Diagnostic**.

| Mac | Fichier | Ce qu'on y cherche |
|---|---|---|
| A (hôte) | `match-host.log` | `ExpectedHumans 2`, `Waiting for human players`, puis `<nom> joined` pour l'invité |
| A (hôte) | `client-output.log` | `Login request`, `Join request`, `Join succeeded` : le moteur accepte l'invité |
| B (invité) | `client-output.log` | La connexion vers l'adresse de A, `Welcomed by server`, ou l'erreur de voyage |
| A et B | `backend-output.log` | Les requêtes de matchmaking et de profil autour du clic sur Jouer |

## Revenir au solo

Sur les deux Macs : **Paramètres** → **Essai à deux Macs** → **Désactivé**.

## Limites connues

- En partie lancée par le VPS, l'hôte habille chaque invité avec son propre casier (31/10/2026). Dans cet essai manuel
  sans VPS, l'invité porte encore le casier de l'hôte.
- Pas de reconnexion. Si le Mac hôte quitte, la partie s'arrête (§13).
- Une seule partie par hôte, et l'invité doit arriver pendant l'échauffement (pas d'arrivée en cours de partie).
- Ce qui se passe dans le moteur quand un invité arrive n'a jamais été observé. L'analyse du binaire Mac montre seulement que le code serveur nécessaire existe (voir [multijoueur-avancement.md](multijoueur-avancement.md)).
