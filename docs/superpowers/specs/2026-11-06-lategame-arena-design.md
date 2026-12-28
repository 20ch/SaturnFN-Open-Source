# LateGame Arena — conception

Statut : publié le 2026-11-06 (launcher 1.3.0-arena.21), testé en jeu sur un seul Mac.

## But

Un mode compétitif qui saute le début de partie : pas de bus, pas de loot de départ,
inventaire tiré au sort, tempête déjà serrée et mobile, même barème de points que l'Arène.
Formats : **Solo** et **Trio**. Le sélecteur normal reste Solo, Duo, Squads, Arène.

## Décisions de l'utilisateur

| Sujet | Décision |
| --- | --- |
| Hébergement | Le Mac du joueur élu exécute la partie ; le VPS décide tout le reste |
| Points | Même barème que l'Arène, classement **séparé** |
| Peu de joueurs | Aucun bot, minimum 2 joueurs (Solo) ou 2 équipes (Trio) |
| Équipes Trio | Les groupes du lobby restent ensemble, le VPS complète avec des joueurs seuls |

## Ce qui est vérifié dans le jeu

- Le VPS ne peut pas simuler : le seul serveur de jeu est le client Mac. « Contrôlé par le VPS »
  veut donc dire : le VPS écrit le plan et vérifie le résultat, le Mac l'exécute.
- Les points d'Arène ne sont pas crédités en production : `/internal/arena/results` n'a aucun
  appelant hors tests. LateGame construit sa propre autorité de résultats (croisement des rapports).
- Plafond 16 joueurs dans `matchmaking.js`, `match-config.js`, `native-config.js`, `host.js` et
  `FortSessionAdmission.h`, et jamais plus de 2 vrais joueurs testés.
- Loot pool 13.40 lu dans `AthenaLootPackages_Client` / `AthenaLootTierData_Client` :
  le pompe (`WID_Shotgun_Standard_*`) a un poids 0 partout. Ses assets sont présents,
  mais il ne tombe pas dans le loot naturel de la saison. Le LateGame l'accorde explicitement.

## Armes et noms réels

| Identifiant | Nom source | Dans le pool 13.40 |
| --- | --- | --- |
| `WID_Shotgun_Charge_Athena_*` | Charge Shotgun | oui |
| `WID_Shotgun_SemiAuto_Athena_*` | Tactical Shotgun | oui |
| `WID_Shotgun_HighSemiAuto_Athena_VR/SR` | Tactical Shotgun (modèle TrickedOut) | oui |
| `WID_Shotgun_Standard_Athena_SR_Ore_T03` | **Pump Shotgun légendaire (SPAS-12)**, modèle `SK_Shotgun_Combat` | non, présente dans les fichiers |
| `WID_Shotgun_SlugFire_Athena_VR/SR` | Heavy Shotgun, modèle `SK_Shotgun_04_Heavy` | non, retirée, présente dans les fichiers |
| `WID_Assault_AutoHigh_Athena_VR/SR` | Assault Rifle | oui |
| `WID_Assault_SemiAuto_Athena_*` | Burst Assault Rifle | oui |
| `WID_Athena_SMG_VR/SR` | Submachine Gun | oui |
| `WID_Sniper_BoltAction_Scope_Athena_*` | Bolt-Action Sniper | oui |
| `WID_Sniper_NoScope_Athena_*` | Hunting Rifle | oui |
| `WID_Launcher_Rocket_Athena_VR_Ore_T03` | Rocket Launcher | oui, seulement via les requins |

Le SPAS-12 légendaire porte le tag `Item.Weapon.Ranged.Shotgun.Pump.HighTier` et la rareté
`EFortRarity::Legendary`. Il est autorisé dans les loadouts « Équilibré » et « Pression »
à la demande explicite de l'utilisateur (`vaulted: true`). Le troisième utilise le pompe à charge légendaire.

## Architecture

Le VPS écrit un **plan** en données pures. Le host natif l'applique sans rien tirer au sort.

```
Server/Multiplayer/
  lategame-manager.js      construit et hache le plan d'une partie
  lategame-matchmaking.js  capacité, minimum, découpe de la file en parties
  lategame-teams.js        équipes Trio : groupes gardés, complément
  lategame-loadouts.js     charge et valide la config, tire les inventaires
  lategame-storm.js        centre aléatoire, cercles, half-in-half-out, zones mobiles
  lategame-spawns.js       position de largage dans la zone, coéquipiers proches
  lategame-scoring.js      croise les rapports, calcule les points
  lategame-loadouts.json   les loadouts (config indépendante)
  lategame-settings.json   tempête, capacité, siphon, Storm Surge, largage
  lategame-catalog.json    objets vérifiés dans les paks 13.40 (généré)
Tools/Lobby/lategame.js    règles partagées avec le lobby : playlists, événements, tuiles
Tools/Lobby/lategame-catalog.js  régénère le catalogue depuis les paks
Source/FortniteGame/Public/Gameplay/FortLateGamePlan.h  lecture du plan, règles pures testées
Source/FortniteGame/Public/Gameplay/FortLateGame.h      exécutant natif
```

Le dépôt range ses modules à plat (`SERVICE_FILES` dans `install.sh`) : les composants suivent cette
convention avec le préfixe `lategame-` plutôt qu'un sous-dossier.

### Déroulé

1. Le jeu demande un ticket pour `Playlist_Showdown_Solo` ou `Playlist_Showdown_Trios`.
2. Le VPS collecte la file pendant 30 s, attend au moins 2 joueurs ou équipes, forme la partie.
3. `LateGameManager` construit le plan et son empreinte SHA-256.
4. Le host reçoit le plan complet ; chaque invité reçoit l'empreinte et son propre inventaire.
5. Les joueurs chargent sur l'île d'attente, sans bus.
6. Dès que tout le monde est là : inventaires, matériaux, largage, tempête.
7. Chaque launcher rapporte au VPS ce que sa machine a observé.
8. Le VPS croise les rapports et crédite la Hype LateGame si tout concorde.

### Isolation

- Modes `lategame_solo` et `lategame_trio` ; nouvelles branches `isLateGame`, sans changer les règles
  des autres modes. `arena.js`, `fair-play.js` et `anti-cheat.js` ne changent pas.
- Schéma SQLite 12 : tables nouvelles seulement.
- En-tête `X-SaturnFN-LateGame: 1` du launcher : un launcher ancien reçoit « Mets à jour le launcher ».
- Natif : `Settings.bLateGame`, faux pour tous les autres modes. Les limites à 16 joueurs des autres
  modes restent à 16.

## Loadouts

Fichier `lategame-loadouts.json`, indépendant du code. Chaque loadout a un identifiant, un rôle, une
rareté par arme et des quantités précises. 5 emplacements au maximum, comme le jeu. Les munitions et les
999 de chaque matériau sont hors emplacements.

Depuis le 16 novembre 2026, trois loadouts remplacent les dix précédents :

| Loadout | Armes | Soins et utilitaires |
| --- | --- | --- |
| `balanced` — Équilibré | SCAR épique, SPAS-12 légendaire | 6 minis, 3 grosses potions, 4 poissons |
| `pressure` — Pression | SCAR épique, SPAS-12 légendaire, PM épique | 6 minis, 4 poissons |
| `rotation` — Rotation | SCAR épique, pompe à charge légendaire | 3 grenades répulsives épiques, 6 minis, 4 poissons |

Munitions communes : 30 cartouches, 180 balles moyennes et 200 balles légères.
Les poissons sont `WID_Athena_Flopper` (pile maximale de 4), ajoutés au catalogue extrait des paks.
Les grenades répulsives sont `Athena_ShockGrenade` : rareté épique et pile maximale de 6 dans leur définition 13.40.
Absentes du loot naturel de cette saison, elles sont autorisées explicitement dans « Rotation » (`vaulted: true`).
Le tirage exige au moins trois loadouts pour conserver trois inventaires différents en Trio.
Le host accorde les matériaux du plan directement à l'inventaire vidé, puis vérifie les quantités reçues :
la limite native de ramassage des playlists de tournoi (500) ne réduit pas l'allocation initiale de 999.

Tirage par le VPS, jamais par le joueur ni le host :

- paquet mélangé, retiré sans remise pour éviter les doublons, remélangé une fois épuisé ;
- en Trio, trois loadouts différents par équipe, au plus un rôle `long` et un rôle `explosive`,
  et au moins un rôle `close` ;
- la config est validée au démarrage : objet inconnu, objet retiré sans `vaulted`, plus de 5 emplacements
  ou doublon désactivent le mode LateGame avec une erreur claire, sans toucher aux autres modes.

## Tempête

`lategame-settings.json`. Rayons repris de la table du jeu (uu : 100 uu = 1 m).

| Phase | Rayon | Attente | Fermeture | Dégâts | Type |
| --- | --- | --- | --- | --- | --- |
| 4 | 14 750 | 30 s | 45 s | 5 | Déjà avancée, centre aléatoire |
| 5 | 7 375 | 20 s | 40 s | 8 | Half-in-half-out |
| 6 | 3 687 | 15 s | 40 s | 10 | Mobile |
| 7 | 1 843 | 10 s | 35 s | 10 | Mobile |
| 8 | 921 | 10 s | 30 s | 10 | Mobile |
| 9 | 0 | 5 s | 30 s | 10 | Mobile finale |

- Half-in-half-out : le prochain centre est à environ `R` du centre courant, donc le prochain cercle
  chevauche le bord.
- Mobile : le prochain cercle peut sortir partiellement du cercle courant, dans une direction qui
  tourne au fil des phases.
- Les centres restent sur des points de terre (`landPoints`) pour que la fin de partie ne tombe pas dans
  l'eau.
- Sécurité d'atterrissage : aucun dégât de tempête pendant `graceSeconds` après le largage, et tous les
  spawns sont dans la première zone.

## Largage

- Position tirée par le VPS dans 90 % du rayon de la première zone ; coéquipiers à moins de 30 m.
- Planeur ouvert automatiquement par le jeu. Il descend à 5 m/s : 100 m donnent 25 s de vol (mesuré).
- Priorité à environ 10 s de vol : `heightCm` vaut 5 000 (50 m), et s'ajuste dans la config.

## Siphon et Storm Surge

- Siphon : à chaque élimination, +50 de vie puis le surplus en bouclier pour le tueur.
- Storm Surge : toutes les 15 s, si plus de joueurs vivants que le seuil de la phase, ceux qui ont infligé le
  moins de dégâts perdent 50 (bouclier d'abord). Le host l'implémente : le jeu n'a que le compteur HUD et les tags.

## Points et résultats

- Barème repris d'`arena.js` : 20 par élimination, paliers top 25 (+60), 15 (+30), 5 (+30), 1 (+60)
  seulement si plus d'entrants que le palier ; frais d'entrée et divisions identiques.
- Classements séparés : Solo et Trio ont chacun leur Hype LateGame.
- Trio : éliminations et placement de l'équipe, comptés pour chaque membre.
- Pas de V-Bucks ni de rapport `rewards`, comme l'Arène.

### Autorité

Le host envoie le tableau final ; chaque invité envoie celui que son client a reçu par réplication.

- Un résultat n'est crédité que si au moins un participant autre que le bénéficiaire le confirme.
- Désaccord : aucun point, partie marquée `disputed`, ligne de journal et file de modération.
- Un host qui quitte avant la fin : partie annulée, aucun point, aucun frais.
- Plausibilité : éliminations ≤ participants − 1, durée minimale, plafond de parties par roster identique
  sur 24 h contre le boosting.
- Inventaire : chaque invité compare ce qu'il a reçu à son plan. Écart signalé à la modération.

**Limite assumée :** un host modifié peut encore tricher pendant la partie. Le VPS refuse alors les points
et retire l'hébergement, mais il ne peut pas empêcher la triche elle-même.

## Capacité

`maxPlayers` dans la config : 16 en Solo et 15 en Trio au départ, la limite déjà éprouvée par le code.
Le code accepte 60 pour LateGame seulement. Monter à 60 demande un test de charge : Mac host, relais VPS
(8 000 paquets/s par défaut) et une vraie partie à plusieurs.

## Tests

- Unitaires Node : `Tests/LateGameTests.js` (loadouts, tirage, équipes, tempête, spawns, points).
- Natifs purs : `Tests/MacRuntimeTests.cpp` (lecture du plan, règles de siphon et de Surge).
- Suites existantes inchangées et vertes.
- En jeu sur ce Mac : largage, planeur, inventaire, tempête, siphon, fin de partie.

**Non vérifiable ici :** une vraie partie à plusieurs Mac.
