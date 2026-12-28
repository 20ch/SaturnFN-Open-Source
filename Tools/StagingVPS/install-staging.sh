#!/usr/bin/env bash
# Installs or updates the isolated SaturnFN PREPRODUCTION backend on its own VPS (Ubuntu 24.04 or Debian 12), from an
# extracted package built by Tools/StagingVPS/build-package.js. Never on the production server: it refuses a machine that
# carries the production service, bot or addresses.
#   sudo bash deploy/install-staging.sh <staging.env>       première installation ou mise à jour
#   sudo bash /opt/saturnfn-staging/deploy/install-staging.sh --apply-config
#                                                           réapplique /etc/saturnfn-staging/staging.env (hôte dédié…)
#   bash deploy/install-staging.sh --render <dossier> <staging.env>
#                                                           vérifie tout et écrit les fichiers générés, sans rien installer
# No Discord bot, no payment, no release site: the account service, Caddy (HTTPS), its relay, XMPP and QoS only.
set -euo pipefail

PACKAGE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Test hook only: a prefix for every system path this script reads or writes (empty on a real VPS).
PREFIX="${SATURNFN_STAGING_PREFIX:-}"
APP="$PREFIX/opt/saturnfn-staging"
DATA="$PREFIX/var/lib/saturnfn-staging"
BACKUPS="$PREFIX/var/backups/saturnfn-staging"
ETC="$PREFIX/etc/saturnfn-staging"
SERVICE=saturnfn-staging
USER_NAME=saturnfn-staging
PORT=3560
NODE_MAJOR=24
NODE_FLAGS=--disable-warning=ExperimentalWarning

say() { printf '\n== %s\n' "$*"; }
die() { printf 'ERREUR : %s\n' "$*" >&2; exit 1; }

# This script must never touch the production server. Its traces: the production service, bot, data or secrets.
refuse_production_machine() {
  local marker
  for marker in /etc/systemd/system/saturnfn.service /etc/systemd/system/saturnfn-discord.service /etc/saturnfn \
      /opt/saturnfn /var/lib/saturnfn /var/backups/saturnfn /etc/systemd/system/saturn-match-server@.service; do
    [[ -e "$PREFIX$marker" ]] && die "$marker existe : cette machine porte la production (ou un hôte de parties). Installation refusée, rien n’a été modifié."
  done
  # The address check needs Node (a blank VPS gets it below, then this runs again).
  if [[ -n "${NODE:-}" ]] && command -v ip >/dev/null 2>&1; then
    local addresses
    addresses="$(ip -o -4 addr show scope global 2>/dev/null | awk '{ split($4, part, "/"); print part[1] }' || true)"
    if [[ -n "$addresses" ]] && ! "$NODE" -e '
      const { isProductionAddress } = require(process.argv[1]);
      process.exit(process.argv.slice(2).some(isProductionAddress) ? 1 : 0);' "$PACKAGE/deploy/package-rules.js" $addresses; then
      die "cette machine a une adresse IP de production. Installation refusée, rien n’a été modifié."
    fi
  fi
  return 0
}

# Every address of the name must be one of this VPS's IPv4 (the game's XMPP and QoS do not cross a web proxy).
domain_points_here() {
  local name="$1" resolved own address
  resolved="$(getent ahosts "$name" 2>/dev/null | awk '{ print $1 }' | sort -u || true)"
  [[ -n "$resolved" ]] || { echo "$name ne se résout pas : aucun enregistrement DNS." >&2; return 1; }
  own="$(ip -o -4 addr show scope global | awk '{ split($4, part, "/"); print part[1] }')"
  for address in $resolved; do
    [[ "$address" == *:* ]] && { echo "$name a une adresse IPv6 ($address) : supprime l’enregistrement AAAA." >&2; return 1; }
    grep -qxF -- "$address" <<<"$own" || { echo "$name pointe vers $address, pas vers ce VPS. Un enregistrement A, sans proxy." >&2; return 1; }
  done
}

check_idle_matches() {
  [[ "${SATURNFN_FORCE_INSTALL:-}" == 1 ]] && return 0
  [[ -f "$DATA/saturnfn.db" ]] || return 0
  "$NODE" - "$DATA/saturnfn.db" <<'NODEIDLE'
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2], { readOnly: true });
try {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'matches'").get();
  if (table && db.prepare("SELECT COUNT(*) AS active FROM matches WHERE ended_at IS NULL AND julianday(started_at) >= julianday('now', '-2 hours')").get().active > 0) {
    console.error('Installation différée : une partie de test est en cours. Réessaie après sa fin (ou SATURNFN_FORCE_INSTALL=1).');
    process.exitCode = 1;
  }
} finally { db.close(); }
NODEIDLE
}

# Renders every generated file into $1 from the configuration $2 (checked first).
render_into() {
  "$NODE" "$PACKAGE/deploy/staging-config.js" render "$2" "$1" --node "$NODE"
}

# Installs the rendered files at their targets (listed by staging-config.js in `targets`).
install_rendered() {
  local stage="$1" name mode target
  while read -r name mode target; do
    [[ -n "$name" ]] || continue
    install -d -o root -g root -m 755 "$PREFIX$(dirname "$target")"
    install -o root -g root -m "$mode" "$stage/$name" "$PREFIX$target"
  done < "$stage/targets"
}

health() {
  for _ in $(seq 1 30); do
    curl -fsS "http://127.0.0.1:$PORT/v1/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

MODE=install
RENDER_DIR=""
CONFIG=""
case "${1:-}" in
  --render) MODE=render; RENDER_DIR="${2:-}"; CONFIG="${3:-}"; [[ -n "$RENDER_DIR" && -n "$CONFIG" && $# -eq 3 ]] || die "usage : bash $0 --render <dossier> <staging.env>";;
  --apply-config) MODE=apply; CONFIG="$ETC/staging.env"; [[ $# -eq 1 ]] || die "usage : sudo bash $0 --apply-config";;
  ''|-*) die "usage : sudo bash $0 <staging.env>   (voir deploy/README.md)";;
  *) CONFIG="$1"; [[ $# -eq 1 ]] || die "usage : sudo bash $0 <staging.env>";;
esac
[[ -f "$CONFIG" ]] || die "$CONFIG introuvable."

if [[ "$MODE" == render ]]; then
  NODE="$(command -v node)" || die "node introuvable."
  refuse_production_machine
  "$NODE" "$PACKAGE/deploy/verify-package.js" "$PACKAGE" >/dev/null || die "paquet invalide : node deploy/verify-package.js $PACKAGE"
  render_into "$RENDER_DIR" "$CONFIG"
  echo "Fichiers générés dans $RENDER_DIR (rien n’a été installé)."
  exit 0
fi

[[ $EUID -eq 0 || -n "$PREFIX" ]] || die "lance ce script en root : sudo bash $0 …"
if [[ -z "$PREFIX" ]]; then
  . /etc/os-release
  [[ "${ID:-}" == ubuntu || "${ID:-}" == debian ]] || die "système non pris en charge : ${PRETTY_NAME:-inconnu}. Utilise Ubuntu 24.04 ou Debian 12."
fi
exec 8>"$PREFIX/run/lock/saturnfn-staging-install.lock"
flock -n 8 || die "une autre installation de préproduction est en cours."

if [[ "$MODE" == apply ]]; then
  NODE="$(command -v node)" || die "node introuvable : relance l’installation complète."
  refuse_production_machine
  STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
  render_into "$STAGE" "$CONFIG"
  install -o root -g root -m 600 "$STAGE/service.env" "$ETC/service.env"
  systemctl restart "$SERVICE.service"
  health || { journalctl -u "$SERVICE" -n 30 --no-pager || true; die "le service ne répond pas après la nouvelle configuration."; }
  echo "Configuration appliquée."
  exit 0
fi

# ---- Full install. Every check comes before the first change on the machine.
NODE="$(command -v node || true)"
refuse_production_machine
if [[ -n "$NODE" ]]; then
  "$NODE" "$PACKAGE/deploy/verify-package.js" "$PACKAGE" >/dev/null || die "paquet invalide ou modifié : node deploy/verify-package.js $PACKAGE"
  "$NODE" "$PACKAGE/deploy/staging-config.js" validate "$CONFIG" >/dev/null || die "configuration refusée : $CONFIG"
  check_idle_matches
fi
DOMAIN="$(sed -n 's/^SATURNFN_STAGING_DOMAIN=\([a-z0-9.-]*\)$/\1/p' "$CONFIG" | head -n 1)"
[[ -n "$DOMAIN" ]] || die "SATURNFN_STAGING_DOMAIN manquant dans $CONFIG."
if [[ "${SATURNFN_SKIP_DNS_CHECK:-}" == 1 ]]; then
  echo "Vérification DNS de $DOMAIN sautée (SATURNFN_SKIP_DNS_CHECK=1)."
else
  domain_points_here "$DOMAIN" || die "$DOMAIN ne mène pas encore à ce VPS : rien n’a été modifié."
fi

say "Paquets système (curl, pare-feu, Caddy, Node.js $NODE_MAJOR)"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl gnupg ufw caddy
if ! command -v node >/dev/null || (( $(node -p 'process.versions.node.split(".")[0]') < NODE_MAJOR )); then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" -o /tmp/nodesource_setup.sh
  bash /tmp/nodesource_setup.sh
  apt-get install -y nodejs
fi
NODE="$(command -v node)"
"$NODE" -e "require('node:sqlite')" 2>/dev/null || die "ce Node.js ($("$NODE" --version)) n'a pas node:sqlite."
# The checks again, now that Node is surely there (first install on a blank VPS).
refuse_production_machine
"$NODE" "$PACKAGE/deploy/verify-package.js" "$PACKAGE" >/dev/null || die "paquet invalide ou modifié."
"$NODE" "$PACKAGE/deploy/staging-config.js" validate "$CONFIG"

say "Utilisateur, dossiers et configuration"
id "$USER_NAME" &>/dev/null || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin "$USER_NAME"
install -d -o "$USER_NAME" -g "$USER_NAME" -m 700 "$DATA" "$DATA/tls"
install -d -o root -g root -m 700 "$BACKUPS" "$ETC"
if [[ "$(cd "$(dirname "$CONFIG")" && pwd)/$(basename "$CONFIG")" != "$ETC/staging.env" ]]; then
  install -o root -g root -m 600 "$CONFIG" "$ETC/staging.env"
fi
# The arena results' key: made here, kept on this VPS only, never in the package.
"$NODE" "$PACKAGE/deploy/staging-config.js" ensure-arena-key "$ETC/staging.env"
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
render_into "$STAGE" "$ETC/staging.env"

if [[ -f "$DATA/saturnfn.db" && -f "$APP/server.js" ]]; then
  say "Sauvegarde avant mise à jour"
  bash "$PACKAGE/deploy/backup.sh"
  SNAPSHOT="$BACKUPS/before-install-$(date -u +%Y%m%dT%H%M%SZ)"
  install -d -o root -g root -m 700 "$SNAPSHOT"
  cp -a "$APP" "$SNAPSHOT/app"
fi

say "Code du service (liste blanche vérifiée)"
rm -rf "$APP.new"
cp -R "$PACKAGE/app" "$APP.new"
install -d -o root -g root -m 755 "$APP.new/deploy"
cp "$PACKAGE"/deploy/* "$APP.new/deploy/"
cp "$PACKAGE/MANIFEST.json" "$APP.new/MANIFEST.json"
chown -R root:root "$APP.new"
chmod -R u=rwX,go=rX "$APP.new"
# The build's pak keys: readable by the service only.
chown root:"$USER_NAME" "$APP.new/keys.json"; chmod 640 "$APP.new/keys.json"
rm -rf "$APP.old"
if [[ -d "$APP" ]]; then mv "$APP" "$APP.old"; fi
mv "$APP.new" "$APP"
rm -rf "$APP.old"

say "Services systemd, Caddy (HTTPS pour $DOMAIN)"
install -m 755 "$PACKAGE/deploy/backup.sh" "$PREFIX/usr/local/sbin/$SERVICE-backup"
[[ -f "$PREFIX/etc/caddy/Caddyfile" ]] && ! grep -q 'Géré par SaturnFN préproduction' "$PREFIX/etc/caddy/Caddyfile" \
  && cp -a "$PREFIX/etc/caddy/Caddyfile" "$PREFIX/etc/caddy/Caddyfile.avant-preprod.$(date -u +%Y%m%dT%H%M%SZ)"
caddy validate --config "$STAGE/Caddyfile" --adapter caddyfile || die "configuration Caddy refusée."
install_rendered "$STAGE"
systemctl daemon-reload
systemctl enable caddy "$SERVICE.service" "$SERVICE-backup.timer" "$SERVICE-tls-sync.timer"
systemctl start "$SERVICE-backup.timer" "$SERVICE-tls-sync.timer"
systemctl restart caddy
systemctl restart "$SERVICE.service"

say "Certificat pour le XMPP du jeu"
for _ in $(seq 1 45); do
  find "$PREFIX/var/lib/caddy" -type f -name "$DOMAIN.crt" 2>/dev/null | grep -q . && break
  sleep 2
done
"$PREFIX/usr/local/sbin/$SERVICE-tls-sync"
systemctl restart "$SERVICE.service"

say "Pare-feu : SSH, HTTPS et relais, XMPP, QoS (aucun port de jeu direct)"
SSH_PORTS="$(sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }' || true) $(echo "${SSH_CONNECTION:-}" | awk '{ print $4 }')"
for port in $(echo "$SSH_PORTS" | tr ' ' '\n' | grep -E '^[0-9]{1,5}$' | sort -u); do ufw allow "$port/tcp"; done
[[ -n "$(echo "$SSH_PORTS" | tr -d ' ')" ]] || ufw allow 22/tcp
while read -r rule; do [[ -n "$rule" ]] && ufw allow "$rule"; done < "$ETC/ufw-rules"
ufw default deny incoming
ufw --force enable

say "Vérification"
health || { journalctl -u "$SERVICE" -n 30 --no-pager || true; die "le service ne répond pas."; }
curl -fsS "http://127.0.0.1:$PORT/v1/health"; echo
if curl -fsS --max-time 20 "https://$DOMAIN/v1/health" >/dev/null 2>&1; then echo "HTTPS OK : https://$DOMAIN"
else echo "HTTPS pas encore prêt : vérifie le DNS de $DOMAIN, puis curl https://$DOMAIN/v1/health"; fi
cat <<EOF

Préproduction installée (sans bot Discord, sans paiement).
  Adresse à mettre dans le launcher de test : https://$DOMAIN
  Créer un code d'invitation                : $SERVICE-admin invite
  Voir les comptes (ID de l’hôte dédié)     : $SERVICE-admin accounts
  Déclarer le Mac M1 comme hôte dédié       : sudo node $APP/deploy/staging-config.js set-dedicated $ETC/staging.env <id>:solo
                                              puis : sudo bash $APP/deploy/install-staging.sh --apply-config
  Sauvegarder maintenant                    : sudo $SERVICE-backup
  Restaurer                                 : sudo bash $APP/deploy/restore.sh <archive>
EOF
