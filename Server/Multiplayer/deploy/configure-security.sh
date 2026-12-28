#!/usr/bin/env bash
# Harden the existing HTTPS site and prepare resource limits without interrupting a match.
# sudo bash configure-security.sh saturnfn.invalid
# The service drop-in takes effect at its next restart; Caddy is reloaded atomically.
set -euo pipefail
DOMAIN="${1:-}"
[[ $EUID -eq 0 ]] || { echo 'Lance ce script avec sudo.' >&2; exit 1; }
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] || { echo 'Usage : sudo bash configure-security.sh <domaine>' >&2; exit 1; }
CADDYFILE=/etc/caddy/Caddyfile
SNIPPET=/etc/caddy/saturnfn-security.caddy
[[ -f "$CADDYFILE" ]] || { echo 'Caddyfile absent.' >&2; exit 1; }
command -v node >/dev/null
command -v caddy >/dev/null
exec 9>/run/lock/saturnfn-caddy.lock
flock -x 9
STAGE="$(mktemp -d /etc/caddy/.saturnfn-security.XXXXXXXX)"
trap 'rm -rf "$STAGE"' EXIT
cp -a "$CADDYFILE" "$STAGE/Caddyfile.before"
HAD_SNIPPET=0
if [[ -f "$SNIPPET" ]]; then cp -a "$SNIPPET" "$STAGE/snippet.before"; HAD_SNIPPET=1; fi
cat > "$STAGE/snippet" <<'CADDY'
# Private result ingestion must never be reachable through the public proxy.
@saturnfn_internal path /internal /internal/*
respond @saturnfn_internal 404
header {
	-Server
	X-Content-Type-Options nosniff
	Strict-Transport-Security "max-age=31536000"
	Referrer-Policy no-referrer
}
# Cloud settings are capped at 4 MiB by the game API; ordinary JSON has tighter limits there.
request_body {
	max_size 4194304
}
CADDY
node - "$CADDYFILE" "$STAGE/Caddyfile" "$DOMAIN" "$SNIPPET" <<'NODE'
const fs = require('node:fs');
const [source, output, domain, snippet] = process.argv.slice(2);
const text = fs.readFileSync(source, 'utf8');
// The site whose opening line lists the domain among its addresses (comma or space separated, older domains after it).
const sites = [...text.matchAll(/^([\t ]*)([^\s#{@][^#{\n]*?)[\t ]*\{[\t ]*(?:#[^\n]*)?$/gm)]
  .filter(site => site[2].split(/[\s,]+/).includes(domain));
if (sites.length !== 1) throw new Error(`Site Caddy ${domain} ambigu ou absent.`);
const directive = `import ${snippet}`;
let result = text;
if (!text.includes(directive)) {
  const site = sites[0], position = site.index + site[0].length;
  result = text.slice(0, position) + `\n${site[1]}\t${directive}` + text.slice(position);
}
// Caddy's admin API rewrites every route. On TCP 127.0.0.1:2019 any local process (the hosted game, other users) could
// redirect players' traffic; on a socket in a 0700 directory only root and caddy reach it.
const ADMIN = 'admin unix//run/caddy/admin.sock';
if (!result.includes(ADMIN)) {
  const global = result.match(/^(?:[\t ]*(?:#[^\n]*)?\n)*\{[\t ]*\n/);
  if (global) {
    const block = result.slice(global[0].length), end = block.search(/^\}/m);
    if (/^[\t ]*admin\b/m.test(block.slice(0, end))) throw new Error('Bloc global Caddy : directive admin déjà présente, à revoir à la main.');
    result = result.slice(0, global[0].length) + `\t${ADMIN}\n` + block;
  } else result = `{\n\t${ADMIN}\n}\n\n${result}`;
}
fs.writeFileSync(output, result);
NODE
# The admin socket's directory: created at each start, readable by caddy (and root) only.
install -d -o root -g root -m 755 /etc/systemd/system/caddy.service.d
cat > "$STAGE/caddy-admin.conf" <<'UNIT'
[Service]
RuntimeDirectory=caddy
RuntimeDirectoryMode=0700
UNIT
ADMIN_CHANGED=0
grep -qF 'admin unix//run/caddy/admin.sock' "$STAGE/Caddyfile.before" || ADMIN_CHANGED=1
if ! cmp -s "$STAGE/caddy-admin.conf" /etc/systemd/system/caddy.service.d/saturnfn-admin.conf; then
  install -o root -g root -m 644 "$STAGE/caddy-admin.conf" /etc/systemd/system/caddy.service.d/saturnfn-admin.conf
  systemctl daemon-reload
fi
# A new admin address needs a restart: a reload would look for the socket before Caddy has opened it.
caddy_apply() { if (( ADMIN_CHANGED )); then systemctl restart caddy; else systemctl reload-or-restart caddy; fi; }
restore_snippet() {
  if (( HAD_SNIPPET )); then cp -a "$STAGE/snippet.before" "$SNIPPET"; else rm -f "$SNIPPET"; fi
}
install -o root -g root -m 644 "$STAGE/snippet" "$SNIPPET"
if ! caddy validate --config "$STAGE/Caddyfile" --adapter caddyfile; then
  restore_snippet
  echo 'Durcissement refusé par Caddy ; configuration précédente conservée.' >&2
  exit 1
fi
if ! cmp -s "$STAGE/Caddyfile" "$CADDYFILE" || ! (( HAD_SNIPPET )) || ! cmp -s "$STAGE/snippet" "$STAGE/snippet.before"; then
  STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
  cp -a "$STAGE/Caddyfile.before" "$CADDYFILE.avant-securite.$STAMP"
  if (( HAD_SNIPPET )); then cp -a "$STAGE/snippet.before" "$SNIPPET.avant-securite.$STAMP"; fi
  install -o root -g root -m 644 "$STAGE/Caddyfile" "$CADDYFILE"
  if ! caddy_apply; then
    cp -a "$STAGE/Caddyfile.before" "$CADDYFILE"
    restore_snippet
    if (( ADMIN_CHANGED )); then systemctl restart caddy || true; else systemctl reload-or-restart caddy || true; fi
    echo 'Rechargement refusé ; configuration précédente restaurée.' >&2
    exit 1
  fi
fi

# Root alone can edit/read the secret. systemd reads the file before dropping privileges.
# The key is never copied to releases, logs, a launcher or a player-owned native host.
install -d -o root -g root -m 700 /etc/saturnfn
if [[ ! -e /etc/saturnfn/arena.env ]]; then
  umask 077
  node -e 'process.stdout.write("SATURNFN_ARENA_RESULT_KEY=" + require("node:crypto").randomBytes(32).toString("hex") + "\n")' > "$STAGE/arena.env"
  install -o root -g root -m 600 "$STAGE/arena.env" /etc/saturnfn/arena.env
fi
[[ ! -L /etc/saturnfn/arena.env && -f /etc/saturnfn/arena.env ]] || { echo 'Fichier secret arène invalide.' >&2; exit 1; }
node - /etc/saturnfn/arena.env <<'NODEKEY'
const fs = require('node:fs');
if (!/^SATURNFN_ARENA_RESULT_KEY=[a-f0-9]{64}\r?\n?$/.test(fs.readFileSync(process.argv[2], 'utf8'))) {
  console.error('Configuration du secret arène invalide ; son contenu reste privé.');
  process.exit(1);
}
NODEKEY
chown root:root /etc/saturnfn/arena.env
chmod 600 /etc/saturnfn/arena.env
install -d -o root -g root -m 755 /etc/systemd/system/saturnfn.service.d
cat > /etc/systemd/system/saturnfn.service.d/security.conf <<'UNIT'
[Service]
EnvironmentFile=-/etc/saturnfn/arena.env
ProtectKernelLogs=yes
ProtectClock=yes
RestrictSUIDSGID=yes
RemoveIPC=yes
MemoryHigh=384M
MemoryMax=512M
TasksMax=128
LimitNOFILE=16384
LimitCORE=0
UNIT
chmod 644 /etc/systemd/system/saturnfn.service.d/security.conf
systemctl daemon-reload
echo "HTTPS protégé pour $DOMAIN ; /internal/* privé. Limites prêtes au prochain redémarrage de saturnfn."
echo 'SSH et les règles réseau existantes sont conservés. Aucun redémarrage du service de jeu effectué.'
