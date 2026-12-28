#!/usr/bin/env bash
# Backs up the PREPRODUCTION backend: a consistent SQLite snapshot (VACUUM INTO, integrity checked), its staging.env and the
# installed package's MANIFEST.json, in one archive with its sha256. Keeps the 14 latest. Installed as
# /usr/local/sbin/saturnfn-staging-backup (daily timer); run it by hand before any risky test:  sudo saturnfn-staging-backup
# Restore with restore.sh. The archive is marked "saturnfn-staging": restore.sh refuses anything else (a production base).
set -euo pipefail
PREFIX="${SATURNFN_STAGING_PREFIX:-}"
APP="$PREFIX/opt/saturnfn-staging"
DATA="$PREFIX/var/lib/saturnfn-staging"
BACKUPS="$PREFIX/var/backups/saturnfn-staging"
ETC="$PREFIX/etc/saturnfn-staging"
KEEP=14
die() { printf 'ERREUR : %s\n' "$*" >&2; exit 1; }
[[ $EUID -eq 0 || -n "$PREFIX" ]] || die "lance ce script en root : sudo $0"
NODE="$(command -v node)" || die "node introuvable."
[[ -f "$DATA/saturnfn.db" ]] || die "$DATA/saturnfn.db absent : rien à sauvegarder."
umask 077
mkdir -p "$BACKUPS"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE="$BACKUPS/staging-$STAMP.tar.gz"
[[ -e "$ARCHIVE" ]] && die "$ARCHIVE existe déjà."
WORK="$(mktemp -d "$BACKUPS/.work.XXXXXXXX")"
trap 'rm -rf "$WORK"' EXIT

[[ -f "$ETC/staging.env" ]] && cp "$ETC/staging.env" "$WORK/staging.env"
[[ -f "$APP/MANIFEST.json" ]] && cp "$APP/MANIFEST.json" "$WORK/package-manifest.json"
"$NODE" - "$DATA/saturnfn.db" "$WORK" "$STAMP" <<'NODE'
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const [database, work, stamp] = process.argv.slice(2);
const target = path.join(work, 'saturnfn.db');
// A consistent copy while the service runs (WAL included), never a raw file copy.
const source = new DatabaseSync(database, { readOnly: true });
try { source.prepare('VACUUM INTO ?').run(target); } finally { source.close(); }
const copy = new DatabaseSync(target, { readOnly: true });
try {
  if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || copy.prepare('PRAGMA foreign_key_check').get())
    throw new Error('Sauvegarde incohérente : integrity_check ou foreign_key_check en échec.');
} finally { copy.close(); }
const files = {};
for (const name of fs.readdirSync(work).sort())
  files[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(work, name))).digest('hex');
fs.writeFileSync(path.join(work, 'BACKUP.json'), JSON.stringify({ environment: 'saturnfn-staging', format: 1, createdAt: stamp, files }, null, 2) + '\n');
NODE
tar -czf "$ARCHIVE.partial" -C "$WORK" .
"$NODE" -e '
  const fs = require("node:fs"), crypto = require("node:crypto"), path = require("node:path");
  const file = process.argv[1], name = path.basename(file, ".partial");
  fs.writeFileSync(file.replace(/\.partial$/, ".sha256"), crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") + "  " + name + "\n");
' "$ARCHIVE.partial"
mv "$ARCHIVE.partial" "$ARCHIVE"
# Retention: the KEEP latest archives (names sort by date).
for old in $(ls -1 "$BACKUPS" | grep -E '^staging-[0-9]{8}T[0-9]{6}Z\.tar\.gz$' | sort | awk -v keep="$KEEP" '{ name[NR] = $0 } END { for (i = 1; i <= NR - keep; i++) print name[i] }'); do
  rm -f -- "$BACKUPS/$old" "$BACKUPS/$old.sha256"
done
echo "Sauvegarde : $ARCHIVE"
