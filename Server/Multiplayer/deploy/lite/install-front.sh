#!/usr/bin/env bash
# Run on the website VPS with the public origin certificate and front.caddy.
set -euo pipefail
[[ $EUID == 0 ]]
exec 9>/run/lock/saturnfn-caddy.lock
flock -x 9
cd /etc/caddy
test -s saturnfn-lite.crt
test -s "$1"
d=$(mktemp -d /etc/caddy/.lite.XXXXXXXX)
cp -a Caddyfile "$d/Caddyfile.before"
if test -f saturnfn-lite.caddy; then cp -a saturnfn-lite.caddy "$d/old"; fi
rollback() {
  cp -a "$d/Caddyfile.before" Caddyfile
  if test -f "$d/old"; then cp -a "$d/old" saturnfn-lite.caddy; else rm -f saturnfn-lite.caddy; fi
}
trap rollback ERR
install -m 644 "$1" saturnfn-lite.caddy
python3 - "$d/Caddyfile" <<'PY'
from pathlib import Path
import sys
data = Path('Caddyfile').read_text()
ref = 'import /etc/caddy/saturnfn-releases.caddy'
lite = 'import /etc/caddy/saturnfn-lite.caddy'
assert data.count(ref) == 1
if lite not in data:
    data = data.replace(ref, ref + '\n\t' + lite)
Path(sys.argv[1]).write_text(data)
PY
caddy validate --config "$d/Caddyfile" --adapter caddyfile
install -m 644 "$d/Caddyfile" Caddyfile
systemctl reload caddy
trap - ERR
echo "Backup in $d"
