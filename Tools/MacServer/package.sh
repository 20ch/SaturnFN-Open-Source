#!/bin/bash
# Build from an explicit list only. No game, accounts, logs, settings or production data.
set -euo pipefail
umask 077
export COPYFILE_DISABLE=1
out=${1:?Provide an absolute output path ending in .tar.gz}
[[ $out == /*.tar.gz && ! -e "$out" ]] || exit 2
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
dest="$tmp/SaturnHost"
files=(
  Tools/MacServer/{agent.js,control.js,configure.command,README.md}
  Tools/Darling/match-server.js
  Tools/Match/{native-config,host,lategame-config}.js
  Tools/Lobby/{paths,runtime,performance}.js
  Binaries/Mac/{FortExternalServer,MacReflectProbe,LocalServiceRedirect.dylib}
)
for file in "${files[@]}"; do
  [[ -f "$file" && ! -L "$file" ]] || exit 3
  mkdir -p "$dest/$(dirname "$file")"
  cp -X "$file" "$dest/$file"
done
(
  cd "$dest"
  node -e "require('./Tools/MacServer/agent');require('./Tools/MacServer/control')"
  for file in Binaries/Mac/*; do /usr/bin/file -Lb "$file" | grep -q x86_64; done
  shasum -a 256 "${files[@]}" > SHA256SUMS
  shasum -c SHA256SUMS
)
tar -czf "$out" -C "$tmp" SaturnHost
shasum -a 256 "$out"
