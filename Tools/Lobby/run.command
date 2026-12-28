#!/bin/zsh
set -eu
PROJECT_ROOT="${0:A:h:h:h}"
NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
    for candidate in /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/*/bin/node(N); do
        if [[ -x "$candidate" ]]; then NODE_BIN="$candidate"; break; fi
    done
fi
if [[ -z "$NODE_BIN" ]]; then
    print -u2 'Node.js 18 ou supérieur est nécessaire pour le service de lobby.'
    exit 1
fi
cd "$PROJECT_ROOT"
exec "$NODE_BIN" "$PROJECT_ROOT/Tools/Lobby/launch.js" "$@"
