#!/bin/zsh
set -eu
PROJECT_ROOT="${0:A:h}"
exec /bin/zsh "$PROJECT_ROOT/Tools/Lobby/run.command" --backend-only "$@"
