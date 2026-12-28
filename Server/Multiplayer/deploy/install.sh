#!/usr/bin/env bash
# Installs or updates the SaturnFN service (accounts, the game's lobby, XMPP, QoS) on Ubuntu 24.04 or Debian 12.
# Run as root on the VPS, from the copied folder:  sudo bash deploy/install.sh <domain> [ssh-port] [admin-address]
# Running it again updates the code and keeps the accounts.
set -euo pipefail

DOMAIN="${1:-}"
SSH_PORT_ARG="${2:-}"
ADMIN_ADDRESS_ARG="${3:-}"
SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP=/opt/saturnfn
DATA=/var/lib/saturnfn
BACKUPS=/var/backups/saturnfn
NODE_MAJOR=24
PORT=3560
XMPP_PORT=5222
QOS_PORT=3552
TLS="$DATA/tls"
NODE_FLAGS=--disable-warning=ExperimentalWarning
SERVICE_FILES="server.js client-version.js name-defaults.js store.js profile.js cosmetics.js social.js passwords.js admin.js web-admin.js game.js game-profiles.js matchmaking.js match-config.js relay.js websocket.js xmpp.js arena.js fair-play.js anti-cheat.js match-replay.js report-video.js discord-reports.js discord-bot.js discord-status.js discord-servers.js discord-faq.js discord-shop.js discord-invites.js discord-tutorial.js discord-bugs.js discord-winterfest.js discord-password.js discord-autorole.js discord-wordfilter.js winterfest.js lategame-manager.js lategame-matchmaking.js lategame-teams.js lategame-loadouts.js lategame-storm.js lategame-spawns.js lategame-scoring.js lategame-rules.js br-plan.js lategame-loadouts.json lategame-settings.json lategame-catalog.json"
GAME_FILES="cosmetics.json cosmetic-metadata.json keys.json lobby/profiles.js lobby/season-progression.js lobby/quests.js lobby/Season13/battlepass.json lobby/Season13/quest-rules.json lobby/season.js lobby/arena.js lobby/lategame.js lobby/cosmetic-ports.js lobby/variant-ownership.js lobby/shop-selection.js lobby/Season13/catalog.json lobby/CloudStorage/DefaultEngine.ini"

say() { printf '\n== %s\n' "$*"; }
die() { printf 'ERREUR : %s\n' "$*" >&2; exit 1; }

# The prepared catalog is authoritative for this delivery. Keeping an older
# optional manifest would resurrect removed ports when the service starts.
sync_cosmetic_ports() {
  local ports_source="$1/cosmetic-ports.json"
  local ports_target="$2/cosmetic-ports.json"
  if [[ -f "$ports_source" ]]; then
    install -o root -g root -m 644 "$ports_source" "$ports_target"
  else
    rm -f -- "$ports_target"
  fi
}
# The game reaches the service's XMPP (5222/tcp) and QoS (3552/udp) at this name, which a web proxy (Cloudflare's
# orange cloud) does not carry, and both listen in IPv4 only: every address of the name must be one of this VPS's IPv4.
domain_points_here() {
  local name="$1" resolved own address
  resolved="$(getent ahosts "$name" 2>/dev/null | awk '{ print $1 }' | sort -u || true)"
  [[ -n "$resolved" ]] || { echo "$name ne se résout pas : aucun enregistrement DNS." >&2; return 1; }
  own="$(ip -o -4 addr show scope global | awk '{ split($4, part, "/"); print part[1] }')"
  for address in $resolved; do
    if [[ "$address" == *:* ]]; then
      echo "$name a une adresse IPv6 ($address) : le XMPP et le QoS du jeu n’écoutent qu’en IPv4. Supprime l’enregistrement AAAA." >&2
      return 1
    fi
    if ! grep -qxF -- "$address" <<<"$own"; then
      echo "$name pointe vers $address, pas vers ce VPS ($(echo $own)). Chez Cloudflare : un enregistrement A vers ce VPS, proxy désactivé (« DNS only », nuage gris)." >&2
      return 1
    fi
  done
}
check_idle_matches() {
  [[ "${SATURNFN_FORCE_INSTALL:-}" == 1 ]] && return 0
  [[ -f "$DATA/saturnfn.db" ]] || return 0
  "$1" - "$DATA/saturnfn.db" <<'NODEIDLE'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2], { readOnly: true });
try {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'matches'").get();
  if (table && db.prepare("SELECT COUNT(*) AS active FROM matches WHERE ended_at IS NULL AND julianday(started_at) >= julianday('now', '-2 hours')").get().active > 0) {
    console.error('Installation différée : une partie est en cours. Réessaie après sa fin.');
    process.exitCode = 1;
  }
} finally { db.close(); }
NODEIDLE
}

[[ $EUID -eq 0 ]] || die "lance ce script en root : sudo bash $0 <domaine>"
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] \
  || die "usage : sudo bash $0 <domaine>   (par exemple demo.saturnfn.invalid)"
. /etc/os-release
[[ "${ID:-}" == ubuntu || "${ID:-}" == debian ]] || die "système non pris en charge : ${PRETTY_NAME:-inconnu}. Utilise Ubuntu 24.04 ou Debian 12."
for file in $SERVICE_FILES $GAME_FILES; do [[ -f "$SOURCE/$file" ]] || die "$SOURCE/$file manquant : relance deploy.sh depuis le Mac."; done
[[ -f "$SOURCE/deploy/configure-releases.sh" ]] || die "configure-releases.sh manquant : relance deploy.sh depuis le Mac."
[[ -f "$SOURCE/deploy/configure-security.sh" ]] || die "configure-security.sh manquant : relance deploy.sh depuis le Mac."
[[ -f "$SOURCE/deploy/configure-system.sh" ]] || die "configure-system.sh manquant : relance deploy.sh depuis le Mac."
exec 8>/run/lock/saturnfn-install.lock
flock -n 8 || die "une autre installation SaturnFN est en cours."
# On an existing installation, refuse before package updates or any runtime file replacement.
if [[ -f "$DATA/saturnfn.db" ]] && command -v node >/dev/null && node -e "require('node:sqlite')" >/dev/null 2>&1; then
  check_idle_matches "$(command -v node)"
fi
# Checked before anything changes: the service then gives this name to the game. SATURNFN_SKIP_DNS_CHECK=1 skips it
# (a VPS whose public address is not on its own network card).
if [[ "${SATURNFN_SKIP_DNS_CHECK:-}" == 1 ]]; then
  echo "Vérification DNS de $DOMAIN sautée (SATURNFN_SKIP_DNS_CHECK=1)."
else
  domain_points_here "$DOMAIN" || die "$DOMAIN ne mène pas encore à ce VPS : rien n’a été modifié. Corrige le DNS, attends quelques minutes, puis relance."
fi

say "Paquets système (curl, pare-feu, Caddy)"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl gnupg ufw
if ! apt-get install -y caddy; then
  # Caddy's own repository, when the system's does not have it.
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update && apt-get install -y caddy
fi

say "Node.js $NODE_MAJOR"
if ! command -v node >/dev/null || (( $(node -p 'process.versions.node.split(".")[0]') < NODE_MAJOR )); then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" -o /tmp/nodesource_setup.sh
  bash /tmp/nodesource_setup.sh
  apt-get install -y nodejs
else
  # Its security releases within the same major version: Node's own OpenSSL answers the game's XMPP on the Internet.
  # The automatic updates do not cover NodeSource; the service restarts on it below.
  apt-get install -y --only-upgrade nodejs
fi
NODE="$(command -v node)"
"$NODE" -e "require('node:sqlite')" 2>/dev/null || die "ce Node.js ($("$NODE" --version)) n'a pas node:sqlite."
echo "Node.js $("$NODE" --version) : $NODE"

say "Utilisateur et dossiers"
id saturnfn &>/dev/null || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin saturnfn
install -d -o saturnfn -g saturnfn -m 700 "$DATA" "$BACKUPS"
if [[ -f "$DATA/saturnfn.db" && -f "$APP/admin.js" ]]; then
  say "Sauvegarde SQLite cohérente avant mise à jour"
  runuser -u saturnfn -- env SATURNFN_DATA="$DATA" "$NODE" "$NODE_FLAGS" "$APP/admin.js" backup "$BACKUPS"
  SNAPSHOT="$BACKUPS/before-install-$(date -u +%Y%m%dT%H%M%SZ)"
  install -d -o root -g root -m 700 "$SNAPSHOT"
  cp -a "$APP" "$SNAPSHOT/app"
  cp -a /etc/systemd/system/saturnfn.service "$SNAPSHOT/" 2>/dev/null || true
fi
check_idle_matches "$NODE"
install -d -o root -g root -m 755 "$APP"
for file in $SERVICE_FILES; do install -o root -g root -m 644 "$SOURCE/$file" "$APP/$file"; done
# The lobby's code and content, and the build's cosmetics (saturnfn-admin search and give use them too).
rm -rf "$APP/lobby.new" && cp -R "$SOURCE/lobby" "$APP/lobby.new"
chown -R root:root "$APP/lobby.new" && chmod -R u=rwX,go=rX "$APP/lobby.new"
rm -rf "$APP/lobby" && mv "$APP/lobby.new" "$APP/lobby"
install -o root -g root -m 644 "$SOURCE/cosmetics.json" "$APP/cosmetics.json"
install -o root -g root -m 644 "$SOURCE/cosmetic-metadata.json" "$APP/cosmetic-metadata.json"
sync_cosmetic_ports "$SOURCE" "$APP"
# The build's pak keys: the game asks the server for them (keychain); only the service reads them.
install -o root -g saturnfn -m 640 "$SOURCE/keys.json" "$APP/keys.json"
install -d -o saturnfn -g saturnfn -m 700 "$TLS"

say "Service systemd"
cat > /etc/systemd/system/saturnfn.service <<EOF
[Unit]
Description=SaturnFN - service des comptes
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=saturnfn
Group=saturnfn
SupplementaryGroups=saturnfn-shop
Environment=SATURNFN_HOST=127.0.0.1
Environment=SATURNFN_PORT=$PORT
Environment=SATURNFN_DATA=$DATA
Environment=SATURNFN_SHOP_SELECTION=/var/lib/saturnfn-shop/shop.json
Environment=SATURNFN_PUBLIC_URL=https://$DOMAIN
Environment=SATURNFN_XMPP_PORT=$XMPP_PORT
Environment=SATURNFN_QOS_PORT=$QOS_PORT
Environment=SATURNFN_TLS_CERT=$TLS/fullchain.pem
Environment=SATURNFN_TLS_KEY=$TLS/privkey.pem
EnvironmentFile=-/etc/saturnfn/arena.env
# The anti-cheat's Discord webhook (SATURNFN_DISCORD_WEBHOOK=…), written by the admin, root only.
EnvironmentFile=-/etc/saturnfn/anticheat.env
# The key the Discord bot shows to get invite codes (/internal/discord/*), made further down, root only.
EnvironmentFile=-/etc/saturnfn/discord-invite.env
ExecStart=$NODE $NODE_FLAGS $APP/server.js
Restart=on-failure
RestartSec=2
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=$DATA
InaccessiblePaths=-$BACKUPS
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=yes
LockPersonality=yes
CapabilityBoundingSet=
ProtectKernelLogs=yes
ProtectClock=yes
RestrictSUIDSGID=yes
RemoveIPC=yes
MemoryHigh=384M
MemoryMax=512M
TasksMax=128
LimitNOFILE=16384
LimitCORE=0

[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/saturnfn-backup.service <<EOF
[Unit]
Description=SaturnFN - sauvegarde de la base des comptes

[Service]
Type=oneshot
User=saturnfn
Group=saturnfn
Environment=SATURNFN_DATA=$DATA
ExecStart=$NODE $NODE_FLAGS $APP/admin.js backup $BACKUPS
LimitCORE=0
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=$DATA $BACKUPS
EOF
cat > /etc/systemd/system/saturnfn-backup.timer <<EOF
[Unit]
Description=SaturnFN - sauvegarde quotidienne de la base des comptes

[Timer]
OnCalendar=*-*-* 04:00:00
RandomizedDelaySec=30min
Persistent=true

[Install]
WantedBy=timers.target
EOF
# The game's XMPP uses the domain's certificate, which Caddy obtains and renews: a copy the service can read.
cat > /usr/local/sbin/saturnfn-tls-sync <<EOF
#!/usr/bin/env bash
# Copies Caddy's certificate for $DOMAIN to $TLS for the game's XMPP (STARTTLS). Run by saturnfn-tls-sync.timer.
set -euo pipefail
CERT="\$(find /var/lib/caddy -type f -name '$DOMAIN.crt' -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2- || true)"
[[ -n "\$CERT" && -f "\${CERT%.crt}.key" ]] || { echo "Pas encore de certificat Caddy pour $DOMAIN."; exit 0; }
cmp -s "\$CERT" "$TLS/fullchain.pem" && exit 0
install -o saturnfn -g saturnfn -m 600 "\${CERT%.crt}.key" "$TLS/privkey.pem"
install -o saturnfn -g saturnfn -m 600 "\$CERT" "$TLS/fullchain.pem"
echo "Certificat de $DOMAIN copié pour le XMPP du jeu."
EOF
chmod 755 /usr/local/sbin/saturnfn-tls-sync
cat > /etc/systemd/system/saturnfn-tls-sync.service <<EOF
[Unit]
Description=SaturnFN - copie du certificat de Caddy pour le XMPP du jeu

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/saturnfn-tls-sync
EOF
cat > /etc/systemd/system/saturnfn-tls-sync.timer <<EOF
[Unit]
Description=SaturnFN - copie du certificat renouvelé, deux fois par jour

[Timer]
OnCalendar=*-*-* 03,15:30:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
cat > /usr/local/bin/saturnfn-admin <<EOF
#!/usr/bin/env bash
# Runs the admin command as the service's user, so the base keeps its owner.
set -euo pipefail
[[ \$EUID -eq 0 ]] || exec sudo "\$0" "\$@"
cd /
exec runuser -u saturnfn -- env SATURNFN_DATA=$DATA $NODE $NODE_FLAGS $APP/admin.js "\$@"
EOF
chmod 755 /usr/local/bin/saturnfn-admin
# The Discord bot (discord-bot.js): its token comes with deploy.sh from Saved/discord-bot.env; without one it stays off.
# dbus-daemon cannot authenticate a transient DynamicUser. A dedicated static identity permits read-only systemd queries.
if ! getent -s files passwd saturnfn-discord >/dev/null; then
  # Release an older transient account with the same name before useradd's NSS lookup.
  if systemctl cat saturnfn-discord.service >/dev/null 2>&1; then systemctl stop saturnfn-discord.service; fi
  useradd --system --user-group --home-dir /var/lib/saturnfn-discord --shell /usr/sbin/nologin saturnfn-discord
fi
# The bot writes tomorrow's shop; the game only reads it. Keep this outside the
# bot's private incident state and outside the root-owned application delivery.
getent -s files group saturnfn-shop >/dev/null || groupadd --system saturnfn-shop
install -d -o saturnfn-discord -g saturnfn-shop -m 2750 /var/lib/saturnfn-shop
install -d -o root -g root -m 700 /etc/saturnfn
if [[ -f "$SOURCE/discord.env" ]]; then install -o root -g root -m 600 "$SOURCE/discord.env" /etc/saturnfn/discord.env; fi
# The bot asks the account service for invite codes with this key (discord-invites.js). Made once on the VPS and kept:
# systemd reads it for both services before dropping privileges; it never leaves the VPS.
if ! grep -qE '^SATURNFN_DISCORD_INVITE_KEY=[a-f0-9]{64}$' /etc/saturnfn/discord-invite.env 2>/dev/null; then
  (umask 077; "$NODE" -e 'process.stdout.write("SATURNFN_DISCORD_INVITE_KEY=" + require("node:crypto").randomBytes(32).toString("hex") + "\n")' > /etc/saturnfn/discord-invite.env.tmp)
  mv /etc/saturnfn/discord-invite.env.tmp /etc/saturnfn/discord-invite.env
fi
chown root:root /etc/saturnfn/discord-invite.env
chmod 600 /etc/saturnfn/discord-invite.env
cat > /etc/systemd/system/saturnfn-discord.service <<EOF
[Unit]
Description=SaturnFN - bot Discord (joueurs, compteurs, incidents serveurs, boutique, codes d’invitation)
After=network-online.target saturnfn.service
Wants=network-online.target
ConditionPathExists=/etc/saturnfn/discord.env

[Service]
Type=simple
User=saturnfn-discord
Group=saturnfn-shop
DynamicUser=yes
StateDirectory=saturnfn-discord
StateDirectoryMode=0700
UMask=0077
LimitCORE=0
EnvironmentFile=/etc/saturnfn/discord.env
EnvironmentFile=-/etc/saturnfn/discord-invite.env
Environment=SATURNFN_STATS_URL=http://127.0.0.1:$PORT/v1/stats
Environment=SATURNFN_INVITE_SERVICE_URL=http://127.0.0.1:$PORT
Environment=SATURNFN_STATUS_URL=https://$DOMAIN/v1/health
Environment=SATURNFN_DISCORD_STATE=/var/lib/saturnfn-discord/status.json
Environment=SATURNFN_DISCORD_STATUS_CHANNEL=9000000000049326150
Environment=SATURNFN_DISCORD_SERVERS_CHANNEL=9000000000097972766
Environment=SATURNFN_GAME_MONITOR_HOST=192.0.2.73
Environment=SATURNFN_GAME_MONITOR_PORT=22
Environment=SATURNFN_DISCORD_SHOP_CHANNEL=9000000000074227089
Environment=SATURNFN_SHOP_SELECTION=/var/lib/saturnfn-shop/shop.json
ExecStart=$NODE --max-old-space-size=32 --max-semi-space-size=1 $APP/discord-bot.js
Restart=on-failure
RestartSec=15
# 78: Discord refused the token, a restart cannot fix it.
RestartPreventExitStatus=78
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
InaccessiblePaths=-$BACKUPS -$DATA
ReadWritePaths=/var/lib/saturnfn-shop
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=yes
LockPersonality=yes
CapabilityBoundingSet=
MemoryMax=96M
TasksMax=32

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable saturnfn.service saturnfn-discord.service saturnfn-backup.timer saturnfn-tls-sync.timer
systemctl start saturnfn-backup.timer saturnfn-tls-sync.timer

say "HTTPS avec Caddy pour $DOMAIN"
CADDYFILE=/etc/caddy/Caddyfile
MARKER='# Géré par SaturnFN (Server/Multiplayer/deploy/install.sh)'
if [[ -f "$CADDYFILE" ]] && ! grep -qF "$MARKER" "$CADDYFILE"; then
  cp "$CADDYFILE" "$CADDYFILE.avant-saturnfn.$(date +%Y%m%d%H%M%S)"
fi
# www.<domain> sends visitors to the domain, once its own DNS leads here (Caddy then gets its certificate).
WWW=0
if domain_points_here "www.$DOMAIN" 2>/dev/null; then WWW=1; fi
# Preserve existing sites on updates; the whole file is validated before any reload.
# No access log: request headers carry the players' session tokens.
CADDY_STAGE="$(mktemp /etc/caddy/.saturnfn-site.XXXXXXXX)"
if ! "$NODE" - "$CADDYFILE" "$CADDY_STAGE" "$DOMAIN" "$MARKER" "$PORT" "$WWW" > "$CADDY_STAGE.state" <<'NODESITE'
const fs = require('node:fs');
const [file, output, domain, marker, port, www] = process.argv.slice(2);
const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
// A site's opening line lists its addresses (comma or space separated), then {. Matchers (@name) and directives
// inside a site never list a domain among their words.
const sites = [...text.matchAll(/^([\t ]*)([^\s#{@][^#{\n]*?)[\t ]*\{([\t ]*(?:#[^\n]*)?)$/gm)]
  .map(site => ({ site, addresses: site[2].split(/[\s,]+/).filter(Boolean) }));
const listing = name => sites.filter(entry => entry.addresses.includes(name));
let result = text, state;
const found = listing(domain);
if (found.length > 1) throw new Error(`Site Caddy ${domain} ambigu : il apparaît dans ${found.length} sites.`);
if (found.length === 1) state = 'present';
else {
  const start = text.indexOf(`${marker}\n`);
  const after = start < 0 ? -1 : start + marker.length + 1;
  const managed = after < 0 ? null : sites.find(entry => entry.site.index >= after && !text.slice(after, entry.site.index).trim());
  if (managed) {
    // A new domain leads the SaturnFN site; its older addresses stay on it for the launchers already installed.
    const { site, addresses } = managed;
    result = text.slice(0, site.index) + `${site[1]}${[domain, ...addresses].join(', ')} {${site[3]}` + text.slice(site.index + site[0].length);
    state = `migrated ${addresses.join(' ')}`;
  } else {
    result = `${text}${text && !text.endsWith('\n') ? '\n' : ''}\n${marker}\n${domain} {\n\treverse_proxy 127.0.0.1:${port}\n}\n`;
    state = 'added';
  }
}
const alias = `www.${domain}`;
if (www === '1' && !listing(alias).length)
  result += `${result.endsWith('\n') ? '' : '\n'}\n# Géré par SaturnFN : ${alias} renvoie vers ${domain}\n${alias} {\n\tredir https://${domain}{uri} permanent\n}\n`;
fs.writeFileSync(output, result);
console.log(state);
NODESITE
then
  rm -f "$CADDY_STAGE" "$CADDY_STAGE.state"
  die "le site Caddy de $DOMAIN n’a pas pu être préparé ; $CADDYFILE inchangé."
fi
SITE_STATE="$(cat "$CADDY_STAGE.state")"
rm -f "$CADDY_STAGE.state"
if ! cmp -s "$CADDY_STAGE" "$CADDYFILE"; then
  caddy validate --config "$CADDY_STAGE" --adapter caddyfile || { rm -f "$CADDY_STAGE"; die "configuration refusée par Caddy ; $CADDYFILE inchangé."; }
  CADDY_BACKUP=""
  if [[ -f "$CADDYFILE" ]]; then CADDY_BACKUP="$CADDYFILE.avant-domaine.$(date -u +%Y%m%dT%H%M%SZ)"; cp -a "$CADDYFILE" "$CADDY_BACKUP"; fi
  install -o root -g root -m 644 "$CADDY_STAGE" "$CADDYFILE"
  if ! systemctl reload-or-restart caddy; then
    if [[ -n "$CADDY_BACKUP" ]]; then cp -a "$CADDY_BACKUP" "$CADDYFILE"; systemctl reload-or-restart caddy || true; fi
    rm -f "$CADDY_STAGE"
    die "rechargement de Caddy refusé ; configuration précédente restaurée."
  fi
fi
rm -f "$CADDY_STAGE"
case "$SITE_STATE" in migrated*) echo "Site SaturnFN : $DOMAIN en tête, toujours servi aussi sur ${SITE_STATE#migrated }.";; esac
if (( WWW )); then echo "www.$DOMAIN renvoie vers https://$DOMAIN."; fi
systemctl enable caddy
bash "$SOURCE/deploy/configure-releases.sh" "$DOMAIN"
bash "$SOURCE/deploy/configure-security.sh" "$DOMAIN"
systemctl restart saturnfn.service
# Skipped by its ConditionPathExists while no token was sent.
systemctl restart saturnfn-discord.service

say "Certificat pour le XMPP du jeu"
# Caddy gets the certificate at its first HTTPS start; the service rereads the copy whenever it changes.
for _ in $(seq 1 45); do
  if find /var/lib/caddy -type f -name "$DOMAIN.crt" 2>/dev/null | grep -q .; then break; fi
  sleep 2
done
/usr/local/sbin/saturnfn-tls-sync

say "Pare-feu (SSH, 80, 443, XMPP $XMPP_PORT/tcp et QoS $QOS_PORT/udp du jeu)"
# Every port SSH may be using, so enabling the firewall never locks out the current session:
# sshd's configuration, the port deploy.sh saw, and this session's own port.
SSH_PORTS="$(sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }' || true) $SSH_PORT_ARG $(echo "${SSH_CONNECTION:-}" | awk '{ print $4 }')"
SSH_PORTS="$(echo "$SSH_PORTS" | tr ' ' '\n' | grep -E '^[0-9]{1,5}$' | sort -u | tr '\n' ' ' || true)"
for port in ${SSH_PORTS:-22}; do ufw allow "$port/tcp"; done
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow "$XMPP_PORT/tcp"
ufw allow "$QOS_PORT/udp"
ufw --force enable

say "Durcissement du système (SSH par clé, fail2ban, mises à jour sans couper de partie)"
bash "$SOURCE/deploy/configure-system.sh" ${ADMIN_ADDRESS_ARG:+"$ADMIN_ADDRESS_ARG"}

say "Vérification"
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/v1/health" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -fsS "http://127.0.0.1:$PORT/v1/health" || { journalctl -u saturnfn -n 30 --no-pager; die "le service ne répond pas."; }
echo
if curl -fsS --max-time 20 "https://$DOMAIN/v1/health" >/dev/null 2>&1; then
  echo "HTTPS OK : $(curl -fsS --max-time 20 "https://$DOMAIN/v1/health")"
  if echo | timeout 10 openssl s_client -starttls xmpp -xmpphost "$DOMAIN" -connect "127.0.0.1:$XMPP_PORT" -servername "$DOMAIN" -verify_return_error >/dev/null 2>&1; then
    echo "XMPP du jeu OK (STARTTLS, certificat de $DOMAIN)."
  else
    echo "XMPP du jeu pas encore prêt : journalctl -u saturnfn -n 30 --no-pager"
  fi
else
  echo "HTTPS pas encore prêt. Vérifie que $DOMAIN pointe vers ce VPS, puis : curl https://$DOMAIN/v1/health"
  echo "Journal de Caddy : journalctl -u caddy -n 50 --no-pager"
fi
cat <<EOF

Installé.
  Adresse du serveur à mettre dans le launcher : https://$DOMAIN
  Créer un code d'invitation                  : saturnfn-admin invite
  Voir les comptes                             : saturnfn-admin accounts
  Journal du service                           : journalctl -u saturnfn -f
  Journal du bot Discord                       : journalctl -u saturnfn-discord -f
EOF
