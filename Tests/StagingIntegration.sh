#!/bin/bash
# Offline, local-only validation. Takes the host archive and the staged launcher source tree.
set -euo pipefail
umask 077
archive=${1:?Expected SaturnHost archive}
launcher=${2:?Expected staged Launcher directory}
[[ "$archive" == /* && "$launcher" == /* && -f "$launcher/src/main/match-relay.ts" ]] || exit 2
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -xzf "$archive" -C "$work"
(cd "$work/SaturnHost" && shasum -a 256 -c SHA256SUMS)
node Tools/StagingVPS/build-package.js --out "$work/build"
(cd "$work/build" && shasum -a 256 -c saturnfn-staging.tar.gz.sha256)
tar -xzf "$work/build/saturnfn-staging.tar.gz" -C "$work"
node Tools/StagingVPS/verify-package.js "$work/saturnfn-staging"
export TEST_BACKEND="$work/saturnfn-staging/app"
export TEST_MAC_AGENT="$work/SaturnHost/Tools/MacServer/agent.js"
export TEST_LAUNCHER_RELAY="$launcher/src/main/match-relay.ts"
node --test Tests/MacStagingRelayTests.js
