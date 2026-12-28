# Distribution privée de Lite 13.40-r2

Le launcher connaît la révision (`LITE_REVISION`), les sept noms, tailles et SHA-256 dans [lite-files.ts](../../../../Launcher/src/main/lite-files.ts). Le client utilise uniquement `https://saturnfn.invalid/lite/<révision>/` avec la session SaturnFN. Les redirections sont refusées. Ne jamais placer les images dans le dossier public des mises à jour.

## Origine sur le serveur de jeu

- Le service `saturnfn-lite` utilise le binaire Caddy extrait du paquet Ubuntu signé dans `/opt/saturnfn-lite/dist`, sans installation du service Caddy par défaut. Lors des mises à jour de sécurité, renouveler aussi ce binaire. L’utilisateur système dédié `saturn-lite` n’a aucun accès en écriture au jeu ou aux fichiers publiés.
- Le dossier servi est `/srv/saturnfn-lite/public/lite/<révision>/` (actuellement `13.40-r2`). Préparer les sept DMG hors de cette arborescence, comparer chaque SHA-256 au fichier épinglé par le launcher, puis publier les fichiers en lecture seule. Conserver le nom de chaque volume et l’ordre de montage. Pour une nouvelle révision, utiliser un nouveau chemin, actualiser les deux filtres Caddy et les empreintes dans le launcher.
- Depuis le 12 décembre 2026, le frontal et l’origine tournent sur le même serveur (hosting provider, 192.0.2.73) : l’origine n’écoute que sur `127.0.0.1:8446` et son filtre n’accepte que `127.0.0.1`. Le port 8446 reste fermé au pare-feu. Le certificat TLS pour `lite-origin.saturnfn.invalid` est directement approuvé par le frontal. La clé reste sur le serveur de jeu, dans `/opt/saturnfn-lite/origin.key`, en mode 640 pour root et le groupe saturn-lite.
- Vérifier l’expiration avec `openssl x509 -enddate -noout -in /opt/saturnfn-lite/origin.crt`. Pour la rotation, faire d’abord approuver les deux certificats publics par le frontal et recharger Caddy. Remplacer la paire sur l’origine et redémarrer uniquement saturnfn-lite. Après contrôle, retirer l’ancien certificat public du frontal. Le certificat initial a une durée de 825 jours.

## Frontal sur le VPS du site

Le certificat public de l’origine est copié dans `/etc/caddy/saturnfn-lite.crt`. Exécuter `sudo bash install-front.sh "$PWD/front.caddy"` depuis le dossier de déploiement du frontal. Le script valide la configuration et recharge Caddy. Pour annuler, restaurer le Caddyfile sauvegardé dans le dossier indiqué par le script, le valider et recharger Caddy.

Le frontal valide chaque requête auprès de `/v1/me` avant de retirer les en-têtes Authorization et Cookie. Une requête sans session doit recevoir 401. Un client authentifié doit recevoir 206 avec Content-Range pour une plage valide. Les téléchargements sont privés et doivent rester hors des caches partagés.

## Vérification du launcher

`npm test` dans Launcher couvre la reprise, l’intégrité, l’espace libre et les refus pendant le jeu. Sur un Mac de test sans jeu ouvert, `SATURN_TEST_LITE_IMAGES` active le contrôle du montage réel en indiquant le dossier des sept images. Pour un import complet, `SATURN_TEST_LITE_IMPORT` désigne le dossier parent de images, avec un sous-dossier tmp et la version standard à côté du dossier Lite. Utiliser une variable à la fois avec `npm test -- tests/lite-volumes.test.ts`. Les réglages de cet essai sont isolés.
