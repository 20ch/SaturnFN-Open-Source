#!/usr/bin/env bash
# From the Mac: copies the SaturnFN service (accounts, lobby, game services) to the VPS over SSH, then installs or updates it there.
#   bash Server/Multiplayer/deploy/deploy.sh root@203.0.113.10 demo.saturnfn.invalid
set -euo pipefail

TARGET="${1:-}"
DOMAIN="${2:-}"
[[ "$TARGET" =~ ^[A-Za-z_][A-Za-z0-9_-]*@[A-Za-z0-9][A-Za-z0-9.-]*$ && "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] || {
  echo "Usage : bash Server/Multiplayer/deploy/deploy.sh <utilisateur@ip-du-vps> <domaine>" >&2; exit 1; }
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$ROOT/../.." && pwd)"
REMOTE=""
SSH=(ssh -o StrictHostKeyChecking=yes -o ConnectTimeout=15)
# The lobby runs on the VPS: its code and content (Tools/Lobby), and the build's data a Mac wrote when it prepared the build
# (Tools/Lobby/prepare.js: the cosmetics, their styles) with the build's pak keys, which the game asks the server for.
GAME_DATA="${SATURNFN_GAME_DATA:-$REPO/Saved/Lobby}"
for file in cosmetics.json cosmetic-metadata.json keys.json; do
  [[ -f "$GAME_DATA/$file" ]] || { echo "$GAME_DATA/$file absent : prépare le build une fois sur ce Mac (assistant du launcher ou node Tools/Lobby/prepare.js) avant de déployer." >&2; exit 1; }
done
STAGE="$(mktemp -d)"
cleanup() {
  rm -rf "$STAGE"
  if [[ "$REMOTE" =~ ^/tmp/saturnfn-install\.[A-Za-z0-9]+$ ]]; then "${SSH[@]}" "$TARGET" "rm -rf -- '$REMOTE'" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
mkdir -p "$STAGE/deploy" "$STAGE/lobby/Season13/images" "$STAGE/lobby/CloudStorage"
cp "$ROOT"/{server,client-version,name-defaults,store,profile,cosmetics,social,passwords,admin,web-admin,game,game-profiles,matchmaking,match-config,relay,websocket,xmpp,arena,fair-play,anti-cheat,match-replay,report-video,discord-reports,discord-bot,discord-status,discord-servers,discord-faq,discord-shop,discord-invites,discord-tutorial,discord-bugs,discord-winterfest,discord-password,discord-autorole,discord-wordfilter,winterfest,lategame-manager,lategame-matchmaking,lategame-teams,lategame-loadouts,lategame-storm,lategame-spawns,lategame-scoring,lategame-rules,br-plan}.js "$STAGE/"
cp "$ROOT"/lategame-{loadouts,settings,catalog}.json "$STAGE/"
cp "$ROOT/deploy/install.sh" "$ROOT/deploy/configure-releases.sh" "$ROOT/deploy/configure-security.sh" "$ROOT/deploy/configure-system.sh" "$STAGE/deploy/"
cp "$REPO/Tools/Lobby/profiles.js" "$REPO/Tools/Lobby/season-progression.js" "$REPO/Tools/Lobby/quests.js" "$REPO/Tools/Lobby/season.js" "$REPO/Tools/Lobby/arena.js" "$REPO/Tools/Lobby/lategame.js" "$REPO/Tools/Lobby/cosmetic-ports.js" "$REPO/Tools/Lobby/variant-ownership.js" "$REPO/Tools/Lobby/shop-selection.js" "$STAGE/lobby/"
cp "$REPO"/Tools/Lobby/Season13/*.json "$STAGE/lobby/Season13/"
find "$REPO/Tools/Lobby/Season13/images" -maxdepth 1 -type f -name '*.png' ! -name '._*' -exec cp {} "$STAGE/lobby/Season13/images/" \;
cp "$REPO"/Tools/Lobby/CloudStorage/*.ini "$STAGE/lobby/CloudStorage/"
cp "$GAME_DATA"/{cosmetics.json,cosmetic-metadata.json,keys.json} "$STAGE/"
if [[ -f "$GAME_DATA/cosmetic-ports.json" ]]; then cp "$GAME_DATA/cosmetic-ports.json" "$STAGE/"; fi
# The Discord bot's token (DISCORD_TOKEN=…), kept out of git in Saved/: without it the bot stays off on the VPS.
if [[ -f "$REPO/Saved/discord-bot.env" ]]; then cp "$REPO/Saved/discord-bot.env" "$STAGE/discord.env"; fi

echo "Copie du service vers ${TARGET}…"
REMOTE="$("${SSH[@]}" "$TARGET" 'umask 077; mktemp -d /tmp/saturnfn-install.XXXXXXXX')"
[[ "$REMOTE" =~ ^/tmp/saturnfn-install\.[A-Za-z0-9]+$ ]] || { echo 'Dossier temporaire distant invalide.' >&2; exit 1; }
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf - -C "$STAGE" . \
  | "${SSH[@]}" "$TARGET" "umask 077; tar -xzf - -C '$REMOTE'"
echo "Installation sur le VPS…"
# The SSH port of this very connection, so the VPS firewall keeps it open, and this Mac's address, which fail2ban never bans.
# install.sh refuses a domain that does not lead to the VPS itself; SATURNFN_SKIP_DNS_CHECK=1 here skips that check.
SKIP_DNS=""
[[ "${SATURNFN_SKIP_DNS_CHECK:-}" == 1 ]] && SKIP_DNS="SATURNFN_SKIP_DNS_CHECK=1"
# SATURNFN_FORCE_INSTALL=1: install even while a match is in progress (its players lose it).
[[ "${SATURNFN_FORCE_INSTALL:-}" == 1 ]] && SKIP_DNS="$SKIP_DNS SATURNFN_FORCE_INSTALL=1"
"${SSH[@]}" -t "$TARGET" "P=\$(echo \$SSH_CONNECTION | awk '{ print \$4 }'); C=\$(echo \$SSH_CONNECTION | awk '{ print \$1 }'); if [ \"\$(id -u)\" -eq 0 ]; then env $SKIP_DNS bash '$REMOTE/deploy/install.sh' '$DOMAIN' \$P \$C; else sudo env $SKIP_DNS bash '$REMOTE/deploy/install.sh' '$DOMAIN' \$P \$C; fi"
# The VPS now refuses SSH passwords: this Mac's key must still open a session.
"${SSH[@]}" -o BatchMode=yes "$TARGET" true && echo 'Connexion SSH par clé vérifiée.'
