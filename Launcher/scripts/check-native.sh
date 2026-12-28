#!/bin/bash
set -euo pipefail
export LC_ALL=C
binary=$1
codesign --verify --strict "$binary"
# Reviewed arena.45 interface. Any drift requires a compatibility review.
actual=$(nm -gjU "$binary" | sort)
expected=$(sort <<'NAMES'
_FortMacArtLateGame
_FortMacArtLateGameEnd
_FortMacHitWobbleStore
_FortMacRemoveItemByDefinitionThunk
_FortMacSessionAuthThunk
_FortMacSessionReservationThunk
__Z16IsLegacyMacBuildv
__ZN17FortMacGroupEmote14PlayGroupEmoteEPvS0_
__ZN19FortMacGuestNetwork25GarbageCollectionVariableE
__ZN19FortMacShaderRecord12SaveVariableE
NAMES
)
if [[ "$actual" != "$expected" ]]; then
  echo "Review changed native exports: $actual" >&2
  exit 1
fi
strings "$binary" | awk '/%p|SATURN_DAMAGE_TRACE|\[DamageTrace\]/ {bad=1} END {exit bad}'
