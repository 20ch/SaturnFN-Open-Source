#!/bin/bash
set -eu
set +x
cd "$(dirname "$0")/../.."
read -r -p "Origine HTTPS de préproduction sans barre finale : " origin
read -r -p "Compte serveur de test : " username
read -r -p "Dossier Runtime (chemin absolu) : " runtime
read -r -s -p "Mot de passe du compte de test : " secret
printf '\n'
printf '%s' "$secret" | node Tools/MacServer/control.js configure "$origin" "$username" "$runtime"
unset secret
echo 'Configuration validée. Service non démarré.'
