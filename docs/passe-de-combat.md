# Passe de combat saison 13

Le passe coûte **950 V-Bucks**. Les niveaux se gagnent uniquement par l’XP. Le catalogue ne propose plus de niveaux et le serveur refuse les anciennes offres sans débit. Le champ de prix `level` reste pour la compatibilité du fichier.

La progression par XP reste disponible sans le passe et donne uniquement les récompenses `free`. Acheter le passe débloque immédiatement les récompenses `paid` de tous les niveaux déjà atteints. Chaque rangée possède son propre suivi : reconnexion, redémarrage et nouvelle lecture du profil ne donnent pas deux fois les récompenses. L’achat du passe reste non remboursable.

Jusqu’au niveau 100, quatre points d’XP brute donnent un point de progression, avec ou sans passe. Les fractions sont conservées entre les parties. La progression acquise reste intacte. Tout excédent au-delà du niveau 100 compte au taux normal.

## Modifier les prix et les objets par niveau

Les 100 paliers et leurs deux rangées sont configurés dans [Tools/Lobby/Season13/battlepass.json](../Tools/Lobby/Season13/battlepass.json). Voici un extrait du format.

```json
{
  "prices": { "pass": 950, "level": 150 },
  "tiers": {
    "1": {
      "free": { "cosmetics": [], "vbucks": 0 },
      "paid": {
        "cosmetics": ["AthenaCharacter:CID_161_Athena_Commando_M_Drift", "AthenaCharacter:CID_286_Athena_Commando_F_NeonCat"],
        "vbucks": 0
      }
    },
    "2": {
      "free": { "cosmetics": ["AthenaDance:EID_Fresh"], "vbucks": 0 },
      "paid": { "cosmetics": [], "vbucks": 0 }
    }
  }
}
```

Cet extrait illustre le format : conserver `maxLevel` et `xpToNextLevel` dans le fichier complet. Chaque rangée accepte plusieurs objets et un montant de V-Bucks positif ou nul. Une liste vide permet de laisser un niveau sans objet. Les noms d’assets seuls sont également acceptés, par exemple `CID_161_Athena_Commando_M_Drift`. Préférer les identifiants complets ; les objets doivent être présents dans `Saved/Lobby/cosmetics.json` et dans les fichiers du client. Un objet absent du build ou déjà possédé est ignoré, sans remplacement en V-Bucks.

Le serveur valide les prix et le schéma des récompenses au chargement. Le passe distribue 300 V-Bucks sur la rangée gratuite et 1 200 V-Bucks sur la rangée payante. Incrémenter `cosmeticRevision` pour rattraper les nouveaux cosmétiques aux paliers déjà atteints. Le serveur applique chaque révision une fois par rangée admissible et laisse les objets déjà acquis dans le casier. Seule la progression normale crédite les V-Bucks.

Le passe actuel (`cosmeticRevision` 2) remplace toutes les récompenses de la saison 13. Chaque niveau donne un objet ou des V-Bucks, et le niveau 100 donne Lucyna Kushinada (Série SaturnFN). `Season13/shop.json` l’exclut de la boutique : elle reste exclusive à ce niveau.

Le serveur attribue les récompenses définies dans ce JSON. Le générateur du pak client reprend la même configuration pour synchroniser les aperçus de l’écran natif via l’asset `AthenaSeason13`. Les bannières, styles et jetons de parapluie visibles du passe natif sont retirés ; les récompenses cachées restent. Les objets portés sont résolus depuis `Saved/Lobby/cosmetic-ports.json` et leurs paks doivent être publiés. Régénérer le pak après chaque changement de récompenses.

Le déploiement habituel copie ce JSON avec le contenu du lobby vers `/opt/saturnfn/lobby/Season13/battlepass.json`. Publier le nouveau pak client avec la mise à jour du serveur.

## Comptes existants

L’ancien serveur forçait le passe acheté pour tout le monde. La migration rend le passe achetable sans réinitialiser l’XP, les niveaux, le solde ou les objets acquis. Les récompenses précédemment attribuées sont marquées comme reçues pour éviter de créditer une seconde fois leurs V-Bucks. Les achats effectués avec cette version restent acquis après redémarrage.

## Protocole du jeu

Le catalogue expose `BRSeason13` avec les identifiants d’offres lus dans l’asset 13.40 :

| Achat | `offerId` | Quantité |
| --- | --- | --- |
| Passe | `3C1777684B7D65BECE90F28BB05CB4AF` | 1 |


Le client utilise `PurchaseCatalogEntry` sur `common_core`, avec `purchaseQuantity`, `currency: "MtxCurrency"` et `expectedTotalPrice`. La réponse met à jour le portefeuille et le profil `athena`, avec la notification des récompenses. Sur le serveur multijoueur, portefeuille, historique et propriété des objets sont enregistrés dans une seule transaction SQLite.

Les réponses d’achat utilisent des changements ciblés (`statModified`, `itemAdded`, `itemQuantityChanged`) : remplacer tout le profil reconstruit l’écran spatial pendant son callback d’achat. Le client 13.40 peut alors envoyer immédiatement une deuxième demande ; un passe déjà acheté reçoit désormais une confirmation sans nouveau débit, récompense ni modification de révision.

L’achat ajoute une boîte de présentation `GiftBox:GB_BattlePassPurchased` sur `common_core`. Une demande répétée ne crée aucune nouvelle boîte.

## Images des défis et vidéo sur macOS

`Tools/Lobby/build-lobby-ui-pak.js` génère `z_SaturnLobbyUI_P.pak` depuis le build 13.40. La carte utilise `Objectives[].HudIcon` et les tags `Quest.ChallengeIcon.*`, distincts des aperçus d’objets : compléter uniquement `SmallPreviewImage` ne suffit pas. Le générateur renseigne les icônes manquantes avec les textures natives correspondant au type d’objectif, conserve les icônes et tags existants, et vérifie que chaque texture existe dans le build. Les textes, compteurs, conditions et récompenses restent ceux des assets d’origine.

Les anciens `Quest_S12_Daily_*` sont retirés à `ClientQuestLogin`. Le serveur distribue cinq `Quest_S13_Repeatable_*` extraits du dossier `RepeatableQuests`, parmi ceux que l’hôte sait compter. Les cinq premières récompenses journalières valent 14 000 XP ; leurs remplacements valent 1 400 XP jusqu’au jour UTC suivant. Les objectifs actifs gardent leur progression. Le hotfix ne mélange plus les défis rapides à la carte « tous les défis », conformément au tag natif `Quest.Metadata.HideInAllChallengesMap`.

Le même pak fournit des sources MP4 HTTPS pour les deux actions vidéo du passe. Le hotfix `CloudStorage/DefaultGame.ini` sélectionne le lecteur natif macOS : Electra dans le binaire 13.40 peut rester bloqué au préchargement sur les macOS récents. Le MP4 utilisé est la [bande-annonce officielle du passe saison 3](https://www.youtube.com/watch?v=qRqYyLTsa5M), H.264/AAC. La vidéo reste hors du dépôt et doit être publiée en HTTPS avec les requêtes `Range` actives.

```sh
node Tools/Lobby/build-lobby-ui-pak.js \
  '/Volumes/ExampleDrive/13.40-CL-14190742-Mac/FortniteGame/Content/Paks' \
  Saved/Lobby/z_SaturnLobbyUI_P.pak \
  https://saturnfn.invalid/releases/season13-battlepass-65c404553066ea44.mp4
```

Remplacer l’entrée `z_SaturnLobbyUI_P.pak` dans la liste `cosmetics` du manifeste de distribution avec l’URL et la somme SHA-256 du pak régénéré. Le launcher le télécharge et l’installe dans le dossier d’exécution à son prochain lancement du jeu. Publier le MP4 et le pak avant d’activer le hotfix.
