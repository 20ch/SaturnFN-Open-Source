#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
for arch in arm64 x86_64; do
  xcrun swiftc -parse-as-library -O -g -target "$arch-apple-macos12.3" native/GameReplay.swift -o "build/GameReplay-$arch"
  bash scripts/archive-native.sh "build/GameReplay-$arch"
done
lipo -create build/GameReplay-arm64 build/GameReplay-x86_64 -output build/GameReplay
strip -S -x build/GameReplay
codesign --force --sign - --identifier fn.saturn.launcher.replay build/GameReplay
