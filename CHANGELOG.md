# Changelog SaturnFN

## 20 décembre 2026 — on a ajouté de la lag compensation (en l'enlevant)

un joueur LateGame nous a demandé d'ajouter de la lag compensation. petit souci : fortnite en a déjà. beaucoup. trop, même 💀

**🧠 le truc que personne savait**
- dans fortnite c'est TON jeu qui décide si ta balle touche. le serveur dit « ok chef » et applique.
- donc un joueur à 400 ms qui te voit encore à découvert peut te toucher alors que t'es derrière ton mur depuis une demi-seconde. le fameux « je me suis fait tuer derrière un mur », c'est ça.
- conclusion : la lag compensation était déjà là, juste sans aucune limite. open bar 🍻

**🔄 donc on a fait l'inverse**
- au lieu d'en rajouter, on la plafonne. le serveur se souvient maintenant d'où était chaque joueur pendant la dernière seconde.
- à chaque tir, il vérifie que la cible était vraiment là quand le tireur l'a vue (son ping + le petit délai d'affichage du jeu).
- jusqu'à ~200 ms de ping : rien ne change, ta balle compte. au-delà : tu tirais sur un fantôme 👻
- avec une connexion normale tu ne verras aucune différence. le but, c'est que le mec en 4G dans le train arrête de te one-pump à travers ton mur.

**🕵️ phase espion**
- pour l'instant le serveur se contente de noter les tirs « trop tard », il ne les annule pas encore. on regarde les chiffres, et si tout est propre on active pour de vrai.
- bonus : toutes les minutes, le serveur note le ping de tout le monde, qui passe en UDP direct ou par le relais du VPS, et combien de temps il met à poser tes murs et tes edits. on saura enfin si c'est le serveur ou ta box 📡

**📢 en résumé**
on nous a demandé de la lag compensation, on a livré de la lag compensation avec un permis de conduire. le tireur reste favorisé, mais il doit arriver un minimum à l'heure ⏰

gg, on se voit en jeu 🫡

## 30 novembre 2026 — Battle Royale et Motion

- Les Hunting Rifles et les armes à lunette récupèrent leurs projectiles et leur visée à l’équipement.
- Le pilote local peut commander le Choppa et en sortir. L’entrée gère les composants de commande manquants.
- Les établis utilisent les recettes et les coûts d’origine pour les upgrades et les sidegrades.
- SaturnFN Motion ajoute une bande-annonce verticale de Late Game Arena en français et en anglais.

## 28 novembre 2026 — le serveur s'ennuie

Petit récap dev de la semaine. Spoiler : j'ai tout optimisé 🔧

**🖥️ Serveur LateGame**
- il tient ses 30 images/s pendant tout le match et bosse ~1 ms par image. le reste du temps il fixe le plafond.
- le saut est étalé : avant, tout le lobby sautait dans la même image (à 50 joueurs ça aurait figé le jeu ~1 s). maintenant chacun saute à son tour, comme à la cantine.
- pareil pour les arrivées : si 10 potes rejoignent en même temps, il les fait entrer un par un au lieu de s'étouffer.

**🎮 En partie**
- la partie attend vraiment tout le monde avant de commencer. RIP le 3e joueur bloqué dans le bus pour l'éternité 🚌
- fini les spawns à mains nues, ta pioche est bien équipée.
- le matchmaking ne reste plus planté sur une vieille session fantôme, il réessaie tout seul 👻

**🎟️ Passe de combat**
- nouvelles récompenses : Midas, Banane, Poiscaille, Cristal, Floss, Never Gonna, Electro Shuffle, le parapluie perso et d'autres.
- t'avais déjà dépassé ces paliers ? les nouveaux objets arrivent quand même dans ton casier.

**📢 Bon. le vrai problème maintenant**
j'ai optimisé tout ce qui pouvait l'être. le serveur est prêt… mais on est 3 par partie 💀
👉 ramenez vos potes et lancez des LateGame, plus on est nombreux plus c'est drôle
👉 balancez vos idées : modes, armes, skins, bugs, n'importe quoi. je lis tout 👀

gg, on se voit en jeu 🫡

## Nov 25, 2026 — EU LateGame is cooking

🇪🇺 **EU LateGame is ultra smooth now. 0 rollbacks.** if you whiff a pump now that's on you 💀

- less freezing mid-fight. we made the server do less work on loot and ammo, and your game can connect straight to it now.
- the server loads the map before you get there and can run another match without restarting fortnite. bro was ready before you queued.
- results from those matches actually count now. also fixed an empty locker slot somehow breaking the whole match start lmao.
- launcher got a new skin. smaller sidebar, shop grid, friends got their own little panel.
- made a 64-second setup video in english and french so you can get to your first game.

## 15 novembre 2026

**Lancement**
- Le jeu démarre beaucoup plus vite : environ 40 s au lieu de 1 min 40 sur un Mac M1.
- Le tout premier lancement après la mise à jour prend un peu plus de temps, une seule fois. C'est normal : le jeu se prépare. Si ton jeu est sur un disque externe, il copie aussi ses shaders (environ 3 Go) sur ton Mac.

**En partie**
- Les pièges (launch pad, feu de camp…) s'affichent de nouveau en aperçu quand tu les sélectionnes et peuvent être posés.

**Tournois**
- Les affiches utilisent les nouveaux visuels : Platform Cash Cup le mercredi (rouge), Contender’s Cash Cup le jeudi (rose), Friday Nite Fortnite le vendredi (jaune) et Hype Nite le samedi (violet).
- Le calendrier renouvelle chaque tournoi toutes les semaines au jour annoncé.

**Serveur**
- Le serveur répond plus vite : il ne recompile plus ses requêtes à chaque appel, et le relais des parties copie moins de données par paquet.

## 14 novembre 2026

**Sélecteur de modes**
- Les Squads, c'est fini pour l'instant : le mode est retiré du sélecteur.
- En haut, deux grosses tuiles : **LateGame Arena Solo** et **LateGame Arena Trio**.
- En bas : **Solo**, **Duo** et **Arène Solo**.
- Nouvelles images Drift pour les tuiles Solo et Duo.

**En partie**
- Le serveur décide maintenant du déroulé de chaque partie BR (bus, cercles, bots), plus le Mac de l'hôte.
- Les autres joueurs ne bougent plus au ralenti chez l'hôte (emotes et animations à la bonne vitesse).
- Plus possible de poser deux constructions au même endroit.

**Progression**
- Défis du jour : 3 défis à la fois (31 000 XP chacun), un nouveau chaque jour, et un changement de défi par jour.
- Les défis avancent en partie (éliminations, coffres, caisses de munitions, récolte, cercles de tempête) et « défi terminé » s'affiche quand tu en finis un. Ça marche pour le joueur qui héberge la partie.
- Niveaux de saison de 1 à 100 et Passe de combat, l'XP compte pour tout le monde, pas juste l'hôte.
- Bannière LateGame Solo en jeu.
- Les modes classés s'appellent ARENA, LATEGAME ARENA SOLO et LATEGAME ARENA TRIO.

**Casier**
- Les tenues de super-héros gardent enfin leurs couleurs.

**Launcher**
- La bibliothèque a été refaite et télécharge la version Mac 13.40 directement.
- La page Téléchargements et le bouton Gérer le compte ont disparu.
