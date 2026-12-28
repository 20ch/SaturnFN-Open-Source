#!/bin/bash
# One thin binary at a time. Keep symbols outside the source and staging trees.
set -euo pipefail
umask 077
binary=$1
name=${binary##*/}
root="${SATURN_DSYM_DIR:-$HOME/Library/Application Support/SaturnFN/PrivateSymbols}"
mkdir -p "$root"
uuid() { dwarfdump --uuid "$1" | awk '/^UUID:/ {print $2}'; }
id=$(uuid "$binary")
[[ $id =~ ^[A-Fa-f0-9-]{36}$ ]] || exit 1
dir="$root/$id"
mkdir -p "$dir"
tmp=$(mktemp -d "$dir/work.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
out="$tmp/$name.dSYM"
if [[ $name == FortExternalServer ]]; then
  dsymutil "$binary" -o "$out"
else
  # clang and swiftc already linked the temporary object files.
  cp -R "$binary.dSYM" "$out"
fi
[[ $(uuid "$out") == "$id" ]]
dwarfdump --debug-info "$out" | grep 'DW_TAG_compile_unit' >/dev/null
if [[ -d "$dir/$name.dSYM" ]]; then
  [[ $(uuid "$dir/$name.dSYM") == "$id" ]]
else
  mv "$out" "$dir/"
fi
