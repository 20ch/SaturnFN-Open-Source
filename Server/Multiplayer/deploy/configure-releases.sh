#!/usr/bin/env bash
# Add /releases to the existing SaturnFN Caddy site without restarting the game service.
# sudo bash configure-releases.sh saturnfn.invalid
set -euo pipefail
DOMAIN="${1:-}"
[[ $EUID -eq 0 ]] || { echo 'Lance ce script avec sudo.' >&2; exit 1; }
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] || { echo 'Usage : sudo bash configure-releases.sh <domaine>' >&2; exit 1; }
CADDYFILE=/etc/caddy/Caddyfile
SNIPPET=/etc/caddy/saturnfn-releases.caddy
RELEASES=/srv/saturnfn/releases
[[ -f "$CADDYFILE" ]] || { echo "$CADDYFILE manquant : installe Caddy avant les releases." >&2; exit 1; }
command -v node >/dev/null
command -v caddy >/dev/null
exec 9>/run/lock/saturnfn-caddy.lock
flock -x 9
install -d -o root -g root -m 755 /srv/saturnfn "$RELEASES"
STAGE="$(mktemp -d /etc/caddy/.saturnfn-releases.XXXXXXXX)"
trap 'rm -rf "$STAGE"' EXIT
cp -a "$CADDYFILE" "$STAGE/Caddyfile.before"
HAD_SNIPPET=0
if [[ -f "$SNIPPET" ]]; then cp -a "$SNIPPET" "$STAGE/snippet.before"; HAD_SNIPPET=1; fi
cat > "$STAGE/snippet" <<'CADDY'
# Managed by SaturnFN configure-releases.sh. Immutable files; publish manifest.json last.
handle_path /releases/* {
	root * /srv/saturnfn/releases
	header X-Content-Type-Options nosniff
	header /*.json Cache-Control "no-store, no-cache, must-revalidate"
	@archives path /*.zip /*.dmg
	header @archives Cache-Control "public, max-age=31536000, immutable"
	file_server {
		hide .*
	}
}
CADDY
# Insert only into the requested site. Refuse ambiguous Caddy syntax rather than rewrite other sites.
node - "$CADDYFILE" "$STAGE/Caddyfile" "$DOMAIN" "$SNIPPET" <<'NODE'
const fs = require('node:fs');
const [source, output, domain, snippet] = process.argv.slice(2);
const text = fs.readFileSync(source, 'utf8');
// The site whose opening line lists the domain among its addresses (comma or space separated, older domains after it).
const sites = [...text.matchAll(/^([\t ]*)([^\s#{@][^#{\n]*?)[\t ]*\{[\t ]*(?:#[^\n]*)?$/gm)]
  .filter(site => site[2].split(/[\s,]+/).includes(domain));
if (sites.length !== 1) throw new Error(`Site Caddy ${domain} ambigu ou absent (attendu : une ligne « ${domain} { » ou « ${domain}, ancien.domaine { »).`);
const directive = `import ${snippet}`;
if (text.includes(directive)) fs.writeFileSync(output, text);
else {
  const site = sites[0];
  const position = site.index + site[0].length;
  fs.writeFileSync(output, text.slice(0, position) + `\n${site[1]}\t${directive}` + text.slice(position));
}
NODE
restore_snippet() {
  if (( HAD_SNIPPET )); then cp -a "$STAGE/snippet.before" "$SNIPPET"; else rm -f "$SNIPPET"; fi
}
install -o root -g root -m 644 "$STAGE/snippet" "$SNIPPET"
if ! caddy validate --config "$STAGE/Caddyfile" --adapter caddyfile; then
  restore_snippet
  echo 'Configuration refusée par Caddy ; configuration précédente conservée.' >&2
  exit 1
fi
if cmp -s "$STAGE/Caddyfile" "$CADDYFILE" && (( HAD_SNIPPET )) && cmp -s "$STAGE/snippet" "$STAGE/snippet.before"; then
  echo "Releases déjà configurées : https://$DOMAIN/releases/manifest.json"
  exit 0
fi
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
cp -a "$STAGE/Caddyfile.before" "$CADDYFILE.avant-releases.$STAMP"
if (( HAD_SNIPPET )); then cp -a "$STAGE/snippet.before" "$SNIPPET.avant-releases.$STAMP"; fi
install -o root -g root -m 644 "$STAGE/Caddyfile" "$CADDYFILE"
if ! systemctl reload-or-restart caddy; then
  cp -a "$STAGE/Caddyfile.before" "$CADDYFILE"
  restore_snippet
  systemctl reload-or-restart caddy || true
  echo 'Rechargement refusé ; configuration précédente restaurée.' >&2
  exit 1
fi
echo "Releases configurées : $RELEASES → https://$DOMAIN/releases/manifest.json"
