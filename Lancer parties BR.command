#!/bin/zsh
cd -- "$(dirname -- "$0")" || exit 1
exec node Tools/Match/start.js "${1:-solo}" "${@:2}"
