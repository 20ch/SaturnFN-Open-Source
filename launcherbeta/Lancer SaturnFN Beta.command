#!/bin/zsh
set -eu
# The former beta interface is now the official launcher.
exec "$(dirname -- "$0")/../Launcher/Lancer SaturnFN.command"
