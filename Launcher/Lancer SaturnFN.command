#!/bin/zsh
set -eu
cd -- "$(dirname -- "$0")"

launcher_node=''
for candidate in /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/v*/bin/node(N) "$(command -v node || true)"; do
  if [[ -x "$candidate" ]] && "$candidate" -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit((major===20&&minor>=19)||(major===22&&minor>=12)||major>22?0:1)'; then
    launcher_node="$candidate"
    break
  fi
done
if [[ -z "$launcher_node" ]]; then
  print 'Installe Node 22.12+ ou 24, puis relance SaturnFN.'
  read -r '?Appuie sur Entrée pour fermer.'
  exit 1
fi
export PATH="$(dirname -- "$launcher_node"):$PATH"
if [[ ! -d node_modules ]]; then
  print 'Les dépendances sont absentes. Dans Launcher, lance npm ci avec Node 22.12+ ou 24.'
  read -r '?Appuie sur Entrée pour fermer.'
  exit 1
fi
exec npm run dev
