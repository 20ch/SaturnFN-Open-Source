#!/bin/bash
# Run from repository root after player, both dylibs, LocalServiceRedirectTests and build-replay.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export SATURN_DSYM_DIR="$tmp/symbols"
lib=LocalServiceRedirect.dylib
for file in Binaries/MacPlayer/FortExternalServer Binaries/Mac/$lib Launcher/build/GameReplay-{arm64,x86_64}; do
  bash Launcher/scripts/archive-native.sh "$file"
done
cp Binaries/Mac/$lib "$tmp/$lib"
strip -S -x "$tmp/$lib"
codesign -f -s - "$tmp/$lib"
bash Launcher/scripts/check-native.sh "$tmp/$lib"
strings Binaries/MacPrivate/$lib | grep SATURN_DAMAGE_TRACE >/dev/null
DYLD_INSERT_LIBRARIES="$tmp/$lib" Binaries/Mac/LocalServiceRedirectTests
host="$tmp/FortExternalServer"
cp Binaries/MacPlayer/FortExternalServer "$host"
strip "$host"
codesign -f -s - --entitlements Tools/mac-server.entitlements.plist "$host"
for file in "$host" "$tmp/$lib" Launcher/build/GameReplay; do
  codesign --verify --strict "$file"
  for id in $(dwarfdump --uuid "$file" | awk '{print $2}'); do
    test -d "$SATURN_DSYM_DIR/$id"
  done
done
lipo Launcher/build/GameReplay -verify_arch arm64 x86_64
for arch in arm64 x86_64; do
  nm -arch "$arch" Launcher/build/GameReplay | awk '$2 ~ /^[tdbs]$/ {bad=1} END {exit bad}'
done
cat > "$tmp/log.cpp" <<'CPP'
#include "Runtime/Core/Public/Logging/LogMacros.h"
int main() {
    UE_LOG_ERROR("Bridge", "E42 at 0x123abc and 0XABCD");
}
CPP
clang++ -std=c++20 -arch x86_64 -ISource "$tmp/log.cpp" \
  $(find Intermediate/Build/MacPlayer/Runtime/Core/Private -name '*.o') \
  -framework CoreFoundation -o "$tmp/log"
"$tmp/log" | grep -F 'E42 at [redacted] and [redacted]'
