#!/usr/bin/env bash
# Installs or updates the SaturnFN Linux match server on a host prepared by setup-linux-host.sh (Darling, user saturn, the game
# in ~saturn/fortnite) and harden-linux-host.sh. Run as root from a copy of the repository, with the host binaries built on a Mac
# (FortExternalServer, MacReflectProbe, SaturnHeadlessHost.dylib, SaturnDarlingCompatibility.dylib, native/LocalServiceRedirect.dylib)
# already in ~saturn/host.
#   sudo SLOTS=1 NODE=/home/saturn/node-v24.22.3-linux-x64 bash Tools/Darling/install-match-server.sh
# Each slot needs /etc/saturnfn/match-server-<slot>.env (root:root, 600) with SATURN_SERVER_URL, SATURN_SERVER_USERNAME and
# SATURN_SERVER_PASSWORD: its own server account, listed in the VPS's SATURNFN_DEDICATED_HOSTS. A slot in a match is never
# restarted: its service is updated once the match is over (FORCE=1 restarts it anyway).
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Lance ce script avec sudo.' >&2; exit 1; }
SLOTS="${SLOTS:-1}"
[[ "$SLOTS" =~ ^[1-4]$ ]] || { echo 'SLOTS doit valoir 1 à 4.' >&2; exit 1; }
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOME_DIR=/home/saturn
NODE="${NODE:-$HOME_DIR/node}"
[[ -x "$NODE/bin/node" ]] || { echo "Node introuvable dans $NODE (variable NODE)." >&2; exit 1; }
for file in FortExternalServer MacReflectProbe SaturnHeadlessHost.dylib SaturnDarlingCompatibility.dylib native/LocalServiceRedirect.dylib; do
  [[ -e "$HOME_DIR/host/$file" ]] || { echo "$HOME_DIR/host/$file absent : copie les binaires construits sur le Mac." >&2; exit 1; }
done

# The agent and the repository code it uses, nothing else.
SERVER="$HOME_DIR/server"
install -d -o saturn -g saturn -m 755 "$SERVER" "$SERVER/Tools" "$SERVER/Tools/Darling" "$SERVER/Tools/Match" "$SERVER/Tools/Lobby"
install -o saturn -g saturn -m 644 "$REPO/Tools/Darling/match-server.js" "$SERVER/Tools/Darling/"
# lategame-config.js: LateGame's plan and table, which only these servers host (the engine players install leaves it out).
install -o saturn -g saturn -m 644 "$REPO/Tools/Match/host.js" "$REPO/Tools/Match/native-config.js" "$REPO/Tools/Match/lategame-config.js" "$SERVER/Tools/Match/"
install -o saturn -g saturn -m 644 "$REPO/Tools/Lobby/paths.js" "$REPO/Tools/Lobby/performance.js" "$REPO/Tools/Lobby/runtime.js" "$SERVER/Tools/Lobby/"
install -o saturn -g saturn -m 755 "$REPO/Tools/Darling/run-headless-client.sh" "$HOME_DIR/host/"
[[ "$NODE" == "$HOME_DIR/node" ]] || ln -sfn "$NODE" "$HOME_DIR/node"
install -o root -g root -m 644 "$REPO/Tools/Darling/saturn-match-server@.service" /etc/systemd/system/
# The network card's interrupts on CPU 0: the card sent its packets to the CPU darlingserver used, and every player
# input waited behind it. The match servers keep all CPUs (confined to five, a fight lost a third of its frames).
install -o root -g root -m 755 "$REPO/Tools/Darling/pin-network-irqs.sh" /usr/local/sbin/saturn-pin-network-irqs
cat > /etc/systemd/system/saturn-pin-network-irqs.service <<'UNIT'
[Unit]
Description=SaturnFN: network card interrupts on CPU 0
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/saturn-pin-network-irqs

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable saturn-pin-network-irqs.service >/dev/null 2>&1
systemctl restart saturn-pin-network-irqs.service

for slot in $(seq 1 "$SLOTS"); do
  env="/etc/saturnfn/match-server-$slot.env"
  if [[ ! -f "$env" ]]; then echo "Emplacement $slot : $env absent, service non démarré." >&2; continue; fi
  chown root:root "$env"; chmod 600 "$env"
  # The slot's direct UDP port (match-server.js openHostRelay, SATURN_DIRECT_PORT): players' launchers reach its agent there,
  # each with a token it received through the VPS. The game's own ports stay closed.
  if command -v ufw >/dev/null 2>&1; then ufw allow "$((7789 + slot))/udp" comment "SaturnFN direct UDP, slot $slot" >/dev/null; fi
  unit="saturn-match-server@$slot.service"
  systemctl enable "$unit" >/dev/null 2>&1
  # A running host means a match: leave it, the agent restarts its game after the match anyway.
  if [[ "${FORCE:-0}" != 1 ]] && systemctl is-active --quiet "$unit" && pgrep -u saturn -f "slot$slot/lategame-plan.txt" >/dev/null; then
    echo "Emplacement $slot : une partie est en cours, service laissé tel quel (FORCE=1 pour le redémarrer)."
    continue
  fi
  systemctl restart "$unit"
  echo "Emplacement $slot : démarré (journalctl -u $unit)."
done
