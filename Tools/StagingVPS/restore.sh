#!/usr/bin/env bash
# Restores a PREPRODUCTION backup made by backup.sh:
#   sudo bash /opt/saturnfn-staging/deploy/restore.sh /var/backups/saturnfn-staging/staging-<date>.tar.gz [--with-config]
# Checks the archive's sha256, its contents and its "saturnfn-staging" mark, and the base's integrity before stopping
# anything. Refuses a production base. The current base is kept in before-restore-<date>/; if the service does not answer
# after the restore, that copy comes back automatically.
set -euo pipefail
PREFIX="${SATURNFN_STAGING_PREFIX:-}"
APP="$PREFIX/opt/saturnfn-staging"
DATA="$PREFIX/var/lib/saturnfn-staging"
BACKUPS="$PREFIX/var/backups/saturnfn-staging"
ETC="$PREFIX/etc/saturnfn-staging"
SERVICE=saturnfn-staging
USER_NAME=saturnfn-staging
PORT=3560
die() { printf 'ERREUR : %s\n' "$*" >&2; exit 1; }

ARCHIVE="${1:-}"
WITH_CONFIG=0
[[ "${2:-}" == --with-config ]] && WITH_CONFIG=1
[[ -n "$ARCHIVE" && ( $# -eq 1 || ( $# -eq 2 && $WITH_CONFIG -eq 1 ) ) ]] || die "usage : sudo bash $0 <staging-AAAAMMJJTHHMMSSZ.tar.gz> [--with-config]"
[[ $EUID -eq 0 || -n "$PREFIX" ]] || die "lance ce script en root."
[[ "$(basename "$ARCHIVE")" =~ ^staging-[0-9]{8}T[0-9]{6}Z\.tar\.gz$ ]] || die "$ARCHIVE n’est pas une sauvegarde de préproduction (staging-<date>.tar.gz)."
[[ -f "$ARCHIVE" && ! -L "$ARCHIVE" ]] || die "$ARCHIVE introuvable."
[[ -f "$ARCHIVE.sha256" ]] || die "$ARCHIVE.sha256 absent : intégrité invérifiable."
NODE="$(command -v node)" || die "node introuvable."
umask 077

"$NODE" -e '
  const fs = require("node:fs"), crypto = require("node:crypto");
  const [file, sums] = process.argv.slice(1);
  const expected = fs.readFileSync(sums, "utf8").trim().split(/\s+/)[0];
  if (crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== expected) { console.error("sha256 différent : archive abîmée ou modifiée."); process.exit(1); }
' "$ARCHIVE" "$ARCHIVE.sha256" || die "archive refusée, rien n’a été modifié."

# Only the four expected names, no path, no link: nothing can land outside the work directory.
while read -r entry; do
  case "$entry" in ./|./saturnfn.db|./staging.env|./package-manifest.json|./BACKUP.json) ;; *) die "entrée inattendue dans l’archive : $entry";; esac
done < <(tar -tzf "$ARCHIVE")
if tar -tvzf "$ARCHIVE" | grep -qE '^[^-d]'; then die "l’archive contient un lien ou un fichier spécial."; fi
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
tar -xzf "$ARCHIVE" -C "$WORK"
"$NODE" - "$WORK" <<'NODE' || die "sauvegarde refusée, rien n’a été modifié."
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const work = process.argv[2];
let backup;
try { backup = JSON.parse(fs.readFileSync(path.join(work, 'BACKUP.json'), 'utf8')); } catch { console.error('BACKUP.json absent ou illisible.'); process.exit(1); }
if (backup.environment !== 'saturnfn-staging') { console.error(`Sauvegarde d’un autre environnement (${backup.environment}) : une base de production ne se restaure pas en préproduction.`); process.exit(1); }
for (const [name, sum] of Object.entries(backup.files ?? {})) {
  if (crypto.createHash('sha256').update(fs.readFileSync(path.join(work, name))).digest('hex') !== sum) { console.error(`${name} : sha256 différent.`); process.exit(1); }
}
if (!backup.files?.['saturnfn.db']) { console.error('Base absente de la sauvegarde.'); process.exit(1); }
const db = new DatabaseSync(path.join(work, 'saturnfn.db'), { readOnly: true });
try { if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') { console.error('Base corrompue.'); process.exit(1); } } finally { db.close(); }
NODE
if (( WITH_CONFIG )); then
  [[ -f "$WORK/staging.env" ]] || die "la sauvegarde ne contient pas staging.env."
  "$NODE" "$APP/deploy/staging-config.js" validate "$WORK/staging.env" >/dev/null || die "staging.env de la sauvegarde refusé."
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
KEEP="$BACKUPS/before-restore-$STAMP"
echo "Arrêt du service de préproduction…"
systemctl stop "$SERVICE.service"
install -d -m 700 "$KEEP"
for file in saturnfn.db saturnfn.db-wal saturnfn.db-shm; do [[ -f "$DATA/$file" ]] && cp -p "$DATA/$file" "$KEEP/$file"; done
[[ -f "$ETC/staging.env" ]] && cp -p "$ETC/staging.env" "$KEEP/staging.env"
[[ -f "$ETC/service.env" ]] && cp -p "$ETC/service.env" "$KEEP/service.env"

put_base() {
  rm -f -- "$DATA/saturnfn.db-wal" "$DATA/saturnfn.db-shm"
  install -o "$USER_NAME" -g "$USER_NAME" -m 600 "$1" "$DATA/saturnfn.db.restoring"
  mv -f "$DATA/saturnfn.db.restoring" "$DATA/saturnfn.db"
}
healthy() {
  for _ in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT/v1/health" >/dev/null 2>&1 && return 0; sleep 1; done
  return 1
}
put_base "$WORK/saturnfn.db"
if (( WITH_CONFIG )); then
  install -o root -g root -m 600 "$WORK/staging.env" "$ETC/staging.env"
  "$NODE" "$APP/deploy/staging-config.js" service-env "$ETC/staging.env" > "$ETC/service.env.new"
  chmod 600 "$ETC/service.env.new"; mv -f "$ETC/service.env.new" "$ETC/service.env"
fi
systemctl start "$SERVICE.service"
if healthy; then
  echo "Restauré depuis $(basename "$ARCHIVE"). Base précédente gardée dans $KEEP."
  exit 0
fi
echo "Le service ne répond pas après la restauration : retour à la base précédente." >&2
systemctl stop "$SERVICE.service" || true
if [[ -f "$KEEP/saturnfn.db" ]]; then
  put_base "$KEEP/saturnfn.db"
  for file in saturnfn.db-wal saturnfn.db-shm; do [[ -f "$KEEP/$file" ]] && install -o "$USER_NAME" -g "$USER_NAME" -m 600 "$KEEP/$file" "$DATA/$file"; done
fi
[[ -f "$KEEP/staging.env" ]] && install -o root -g root -m 600 "$KEEP/staging.env" "$ETC/staging.env"
[[ -f "$KEEP/service.env" ]] && install -o root -g root -m 600 "$KEEP/service.env" "$ETC/service.env"
systemctl start "$SERVICE.service" || true
die "restauration annulée : base précédente remise en place ($KEEP). Journal : journalctl -u $SERVICE -n 50 --no-pager"
