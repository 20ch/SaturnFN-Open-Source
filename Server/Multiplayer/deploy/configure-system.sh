#!/usr/bin/env bash
# Harden the VPS itself without interrupting a match: SSH by key only, fail2ban against password guessing, kernel network
# settings, and updates that restart the game service, Caddy or the machine only when nobody plays (saturnfn-maintenance).
# sudo bash configure-system.sh [admin-address]
# deploy.sh passes the address of the Mac that deploys: fail2ban never bans it. Open SSH sessions stay open: sshd is reloaded
# only after `sshd -t` accepted the new settings, and keeps passwords when the admin account has no key yet.
set -euo pipefail
ADMIN_ADDRESS="${1:-$(echo "${SSH_CONNECTION:-}" | awk '{ print $1 }')}"
[[ $EUID -eq 0 ]] || { echo 'Lance ce script avec sudo.' >&2; exit 1; }
[[ -z "$ADMIN_ADDRESS" || "$ADMIN_ADDRESS" =~ ^[0-9A-Fa-f:.]{2,45}$ ]] || { echo 'Usage : sudo bash configure-system.sh [adresse-de-l-admin]' >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
# Installs a generated file; true when it changed.
place() {
  cmp -s "$1" "$2" && return 1
  install -o root -g root -m "$3" "$1" "$2"
}

# ---- SSH: keys only. Read before 50-cloud-init.conf, which turns passwords back on: sshd keeps the first value it reads.
ADMIN="${SUDO_USER:-root}"
KEYS="$(getent passwd "$ADMIN" | cut -d: -f6)/.ssh/authorized_keys"
SSHD_DROPIN=/etc/ssh/sshd_config.d/00-saturnfn.conf
if grep -qE '(ssh-(ed25519|rsa)|ecdsa-sha2-nistp[0-9]+|sk-[a-z0-9-]+@openssh\.com) AAAA' "$KEYS" 2>/dev/null; then
  ROOT_LOGIN=no
  [[ "$ADMIN" == root ]] && ROOT_LOGIN=prohibit-password
  cat > "$STAGE/sshd" <<EOF
# Managed by SaturnFN configure-system.sh. Keys only: password guessing on port 22 cannot reach an account.
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
PubkeyAuthentication yes
PermitRootLogin $ROOT_LOGIN
MaxAuthTries 3
LoginGraceTime 20
X11Forwarding no
AllowAgentForwarding no
ClientAliveInterval 300
ClientAliveCountMax 2
EOF
  HAD_DROPIN=0
  if [[ -f "$SSHD_DROPIN" ]]; then cp -a "$SSHD_DROPIN" "$STAGE/sshd.before"; HAD_DROPIN=1; fi
  if place "$STAGE/sshd" "$SSHD_DROPIN" 644; then
    if ! sshd -t; then
      if (( HAD_DROPIN )); then cp -a "$STAGE/sshd.before" "$SSHD_DROPIN"; else rm -f "$SSHD_DROPIN"; fi
      echo 'Réglages SSH refusés par sshd ; configuration précédente conservée.' >&2
      exit 1
    fi
    systemctl try-reload-or-restart ssh.service
  fi
  echo "SSH : connexion par clé uniquement (compte $ADMIN), mots de passe refusés."
else
  echo "ATTENTION : aucune clé SSH pour $ADMIN, la connexion par mot de passe reste ouverte. Ajoute ta clé (ssh-copy-id), puis relance ce script." >&2
fi

# ---- fail2ban: an address that keeps failing SSH logins is blocked, longer each time it comes back.
# Its own nftables table, so ufw reloads never drop the bans.
if ! dpkg -s fail2ban python3-systemd nftables >/dev/null 2>&1; then
  apt-get update -q >/dev/null
  apt-get install -y -q fail2ban python3-systemd nftables >/dev/null
fi
install -d -o root -g root -m 755 /etc/fail2ban/jail.d
cat > "$STAGE/jail" <<EOF
# Managed by SaturnFN configure-system.sh.
[DEFAULT]
ignoreip = 127.0.0.1/8 ::1${ADMIN_ADDRESS:+ $ADMIN_ADDRESS}
banaction = nftables-multiport
banaction_allports = nftables-allports
bantime = 1h
bantime.increment = true
bantime.maxtime = 1w
findtime = 10m
maxretry = 5

[sshd]
enabled = true
backend = systemd
mode = aggressive
EOF
systemctl enable fail2ban.service >/dev/null 2>&1
if place "$STAGE/jail" /etc/fail2ban/jail.d/saturnfn.local 644 || ! systemctl is-active --quiet fail2ban.service; then
  systemctl restart fail2ban.service
fi
for _ in $(seq 1 20); do fail2ban-client status sshd >/dev/null 2>&1 && break; sleep 0.5; done
fail2ban-client status sshd >/dev/null || { echo 'fail2ban ne surveille pas SSH : journalctl -u fail2ban -n 30' >&2; exit 1; }
echo 'fail2ban : une adresse qui rate 5 connexions SSH en 10 minutes est bloquée 1 h, jusqu’à 1 semaine si elle recommence.'

# ---- Kernel network settings.
cat > "$STAGE/sysctl" <<'EOF'
# Managed by SaturnFN configure-system.sh.
# Not a router: never send or follow ICMP redirects.
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.default.send_redirects = 0
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0
# Room for half-open connections during a SYN flood; SYN cookies take over beyond it.
net.ipv4.tcp_syncookies = 1
net.ipv4.tcp_max_syn_backlog = 4096
EOF
if place "$STAGE/sysctl" /etc/sysctl.d/90-saturnfn.conf 644; then sysctl -q -e -p /etc/sysctl.d/90-saturnfn.conf; fi

# ---- Connection floods. hosting provider's network anti-DDoS absorbs volume before it reaches the VPS; here, one address opens at most
# 30 new connections a second (bursts of 120) and keeps at most 256 open to the public services (HTTPS, its redirect, the game's
# XMPP), and the QoS echo answers at most 20 packets a second per address. IPv6 counts per /64, what one household gets. Traffic
# of established connections (a running match's relay) is never counted, and the admin's address is exempt. Its own nftables
# table, loaded at boot by saturn-flood-guard.service: ufw and fail2ban reloads never drop it.
# Exempt: the admin's address and our own machines, the Linux match servers, listed one per line in
# /etc/saturnfn/guard-trusted (a server's restart opens many connections at once; it must never be refused).
TRUSTED4=() TRUSTED6=()
trust() {
  [[ -n "$1" ]] || return 0
  [[ "$1" =~ ^[0-9A-Fa-f:.]{2,45}$ ]] || { echo "Adresse de confiance invalide : $1" >&2; exit 1; }
  if [[ "$1" == *:* ]]; then TRUSTED6+=("$1"); else TRUSTED4+=("$1"); fi
}
trust "$ADMIN_ADDRESS"
if [[ -f /etc/saturnfn/guard-trusted ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do line="${line%%#*}"; trust "${line//[[:space:]]/}"; done < /etc/saturnfn/guard-trusted
fi
# Built here: a "}" inside ${VAR:+...} ends the expansion early and would leave a stray brace in the rules.
ADMIN4_ELEMENTS="" ADMIN6_ELEMENTS=""
(( ${#TRUSTED4[@]} == 0 )) || ADMIN4_ELEMENTS="elements = { $(IFS=,; echo "${TRUSTED4[*]}") }"
(( ${#TRUSTED6[@]} == 0 )) || ADMIN6_ELEMENTS="elements = { $(IFS=,; echo "${TRUSTED6[*]}") }"
install -d -o root -g root -m 755 /etc/saturnfn
cat > "$STAGE/guard" <<EOF
#!/usr/sbin/nft -f
# Managed by SaturnFN configure-system.sh.
table inet saturnfn_guard
delete table inet saturnfn_guard
table inet saturnfn_guard {
  set admin4 { type ipv4_addr; $ADMIN4_ELEMENTS }
  set admin6 { type ipv6_addr; $ADMIN6_ELEMENTS }
  set new4 { type ipv4_addr; size 65535; flags dynamic, timeout; timeout 1m; }
  set new6 { type ipv6_addr; size 65535; flags dynamic, timeout; timeout 1m; }
  set open4 { type ipv4_addr; size 65535; flags dynamic; }
  set open6 { type ipv6_addr; size 65535; flags dynamic; }
  set qos4 { type ipv4_addr; size 65535; flags dynamic, timeout; timeout 1m; }
  set qos6 { type ipv6_addr; size 65535; flags dynamic, timeout; timeout 1m; }
  chain input {
    type filter hook input priority filter - 5; policy accept;
    ct state established,related accept
    ip saddr @admin4 accept
    ip6 saddr @admin6 accept
    tcp dport { 80, 443, 5222 } ct state new add @new4 { ip saddr limit rate over 30/second burst 120 packets } drop
    tcp dport { 80, 443, 5222 } ct state new add @new6 { ip6 saddr & ffff:ffff:ffff:ffff:: limit rate over 30/second burst 120 packets } drop
    tcp dport { 80, 443, 5222 } ct state new add @open4 { ip saddr ct count over 256 } drop
    tcp dport { 80, 443, 5222 } ct state new add @open6 { ip6 saddr & ffff:ffff:ffff:ffff:: ct count over 256 } drop
    udp dport 3552 add @qos4 { ip saddr limit rate over 20/second burst 40 packets } drop
    udp dport 3552 add @qos6 { ip6 saddr & ffff:ffff:ffff:ffff:: limit rate over 20/second burst 40 packets } drop
  }
}
EOF
cat > "$STAGE/guard.service" <<'EOF'
# Managed by SaturnFN configure-system.sh: the per-address connection limits of /etc/saturnfn/guard.nft.
[Unit]
Description=SaturnFN per-address connection limits
After=network-pre.target
Before=network.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/saturnfn/guard.nft
ExecStop=/usr/sbin/nft delete table inet saturnfn_guard

[Install]
WantedBy=multi-user.target
EOF
nft -c -f "$STAGE/guard" || { echo 'Règles anti-flood refusées par nft ; rien n’a changé.' >&2; exit 1; }
GUARD_CHANGED=0
place "$STAGE/guard" /etc/saturnfn/guard.nft 644 && GUARD_CHANGED=1
place "$STAGE/guard.service" /etc/systemd/system/saturn-flood-guard.service 644 && { systemctl daemon-reload; GUARD_CHANGED=1; }
systemctl enable saturn-flood-guard.service >/dev/null 2>&1
if (( GUARD_CHANGED )) || ! systemctl is-active --quiet saturn-flood-guard.service; then systemctl restart saturn-flood-guard.service; fi
echo 'Anti-flood : 30 nouvelles connexions/s et 256 ouvertes par adresse (HTTPS, XMPP), 20 paquets QoS/s par adresse.'

# ---- Updates. The daily security updates keep installing; what would cut a match is left to saturnfn-maintenance:
# restarting the game service or Caddy after a library update, Caddy's own update (its package restarts it, and with it
# every match's relay) and the reboot a new kernel needs.
install -d -o root -g root -m 755 /etc/needrestart/conf.d
cat > "$STAGE/needrestart" <<'EOF'
# Managed by SaturnFN configure-system.sh. A library update never restarts these during a match: saturnfn-maintenance does it
# when nobody plays.
$nrconf{override_rc}{qr(^saturnfn)} = 0;
$nrconf{override_rc}{qr(^caddy)} = 0;
EOF
place "$STAGE/needrestart" /etc/needrestart/conf.d/saturnfn.conf 644 || true
cat > "$STAGE/unattended" <<'EOF'
// Managed by SaturnFN configure-system.sh. saturnfn-maintenance installs Caddy's updates when nobody plays.
Unattended-Upgrade::Package-Blacklist { "^caddy$"; };
EOF
place "$STAGE/unattended" /etc/apt/apt.conf.d/52saturnfn-unattended-upgrades 644 || true
cat > "$STAGE/maintenance" <<'EOF'
#!/usr/bin/env bash
# Managed by SaturnFN configure-system.sh; run every hour by saturnfn-maintenance.timer.
# From 03:00 to 06:00 (Paris) and only when nobody plays (no match in progress, no game connected to the XMPP):
# installs Caddy's held-back update, restarts the game service and Caddy after a library or Node.js update, and reboots
# for a new kernel.   saturnfn-maintenance --now   skips the time window, never the check that nobody plays.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
hour="$(TZ=Europe/Paris date +%-H)"
if [[ "${1:-}" != --now ]] && (( hour < 3 || hour >= 6 )); then exit 0; fi
# 5222: the game's XMPP (install.sh XMPP_PORT); every game in the lobby or in a match keeps one connection there.
# The Linux match servers (addresses in /etc/saturnfn/guard-trusted, or this machine itself) stay connected while parked:
# they are not players. A match they host is still seen below, in the matches table.
trusted="$(sed 's/#.*//' "${SATURNFN_TRUSTED_FILE:-/etc/saturnfn/guard-trusted}" 2>/dev/null | tr -s '[:space:]' ' ' || true)"
players="$(ss -Htn state established '( sport = :5222 )' | awk -v trusted="$trusted" '
  BEGIN { n = split(trusted, list, " "); for (i = 1; i <= n; i++) skip[list[i]] = 1; skip["127.0.0.1"] = 1; skip["::1"] = 1 }
  { peer = $NF; sub(/:[0-9]+$/, "", peer); gsub(/^\[|\]$/, "", peer); sub(/^::ffff:/, "", peer); if (!(peer in skip)) count++ }
  END { print count + 0 }')"
if (( players > 0 )); then echo 'Des joueurs sont connectés : maintenance reportée.'; exit 0; fi
if [[ -f /var/lib/saturnfn/saturnfn.db ]] && ! node --disable-warning=ExperimentalWarning - /var/lib/saturnfn/saturnfn.db <<'NODEIDLE'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2], { readOnly: true });
try {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'matches'").get();
  if (table && db.prepare("SELECT COUNT(*) AS active FROM matches WHERE ended_at IS NULL AND julianday(started_at) >= julianday('now', '-2 hours')").get().active > 0)
    process.exitCode = 1;
} finally { db.close(); }
NODEIDLE
then echo 'Une partie est en cours : maintenance reportée.'; exit 0; fi
if apt-get -s install --only-upgrade caddy 2>/dev/null | grep -q '^Inst caddy '; then
  echo 'Mise à jour de Caddy.'
  apt-get install -y -q --only-upgrade -o Dpkg::Options::=--force-confold caddy
fi
if [[ -f /var/run/reboot-required ]]; then echo 'Redémarrage du VPS pour le nouveau noyau.'; systemctl reboot; exit 0; fi
pending="$(needrestart -b -r l 2>/dev/null | sed -n 's/^NEEDRESTART-SVC: //p')"
for service in caddy.service saturnfn.service; do
  if grep -qx "$service" <<<"$pending"; then echo "Redémarrage de $service (bibliothèques mises à jour)."; systemctl restart "$service"; fi
done
if grep -qx saturnfn.service <<<"$pending"; then
  for _ in $(seq 1 30); do curl -fsS http://127.0.0.1:3560/v1/health >/dev/null 2>&1 && break; sleep 1; done
  curl -fsS http://127.0.0.1:3560/v1/health >/dev/null || { echo 'Le service SaturnFN ne répond pas après son redémarrage.' >&2; exit 1; }
fi
EOF
place "$STAGE/maintenance" /usr/local/sbin/saturnfn-maintenance 755 || true
cat > "$STAGE/maintenance.service" <<'EOF'
[Unit]
Description=SaturnFN - mises à jour et redémarrages quand personne ne joue
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/saturnfn-maintenance
EOF
cat > "$STAGE/maintenance.timer" <<'EOF'
[Unit]
Description=SaturnFN - maintenance de nuit, toutes les heures

[Timer]
OnCalendar=hourly
RandomizedDelaySec=10m

[Install]
WantedBy=timers.target
EOF
place "$STAGE/maintenance.service" /etc/systemd/system/saturnfn-maintenance.service 644 || true
place "$STAGE/maintenance.timer" /etc/systemd/system/saturnfn-maintenance.timer 644 || true
systemctl daemon-reload
systemctl enable --now saturnfn-maintenance.timer >/dev/null 2>&1
echo 'Mises à jour : redémarrages du jeu, de Caddy et du VPS seulement entre 3 h et 6 h, quand personne ne joue.'
echo 'Aucun redémarrage du service de jeu effectué.'
