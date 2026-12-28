#!/usr/bin/env bash
set -euo pipefail

if (( $# < 2 || $# > 3 )); then
    echo "Usage: $0 FORTNITE_MAC_ROOT SATURN_MAC_BINARIES [MACH_PROBE]" >&2
    exit 2
fi

if [[ "$(uname -s):$(uname -m)" != Linux:x86_64 ]]; then
    echo "Ce diagnostic s'exécute sur Linux x86-64." >&2
    exit 2
fi

for command in darling timeout xvfb-run python3; do
    if ! command -v "$command" >/dev/null; then
        printf 'Outil manquant : %s\n' "$command" >&2
        exit 2
    fi
done

game_root=$(realpath -- "$1")
saturn_binaries=$(realpath -- "$2")
game_binaries="$game_root/FortniteGame/Binaries/Mac"
client=./FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping
for file in "$game_binaries/$client" "$saturn_binaries/FortExternalServer"; do
    if [[ ! -x "$file" ]]; then
        printf 'Exécutable requis : %s\n' "$file" >&2
        exit 2
    fi
done

mach_probe=
if (( $# == 3 )); then
    mach_probe=$(realpath -- "$3")
    if [[ ! -x "$mach_probe" ]]; then
        printf 'Sonde Mach non exécutable : %s\n' "$mach_probe" >&2
        exit 2
    fi
fi

client_environment=()
if [[ -n "${SATURN_DARLING_COMPAT_DYLIB:-}" ]]; then
    compatibility_library=$(realpath -- "$SATURN_DARLING_COMPAT_DYLIB")
    if [[ ! -f "$compatibility_library" ]]; then
        printf 'Bibliothèque de compatibilité introuvable %s\n' "$compatibility_library" >&2
        exit 2
    fi
    client_environment+=(
        DYLD_FORCE_FLAT_NAMESPACE=1
        "DYLD_INSERT_LIBRARIES=/Volumes/SystemRoot$compatibility_library"
    )
fi

logs=$(mktemp -d "$HOME/saturn-darling-probe.XXXXXX")
export DPREFIX="$logs/prefix"
export LIBGL_ALWAYS_SOFTWARE=1
export VK_LOADER_DRIVERS_SELECT='*lvp*'
trap 'timeout --kill-after=2s 8s darling shutdown >"$logs/darling-shutdown.log" 2>&1 || true' EXIT

run_probe() {
    local label=$1
    shift
    local code=0
    timeout --kill-after=5s 90s "$@" >"$logs/$label.log" 2>&1 || code=$?
    printf '\n%s (code %s)\n' "$label" "$code"
    head -n 24 "$logs/$label.log"
    return "$code"
}

printf 'Journaux dans %s\n' "$logs"
run_probe darling-control darling shell sw_vers

# A fresh prefix can have no preferred languages. UE4 reads the first entry
# during text localization.
python3 - "$DPREFIX" "$(id -un)" <<'PY'
from pathlib import Path
import plistlib
import sys

preferences = Path(sys.argv[1]) / "Users" / sys.argv[2] / "Library/Preferences/.GlobalPreferences.plist"
values = plistlib.loads(preferences.read_bytes()) if preferences.is_file() else {}
if not values.get("AppleLanguages"):
    values["AppleLanguages"] = ["en-US"]
    preferences.parent.mkdir(parents=True, exist_ok=True)
    preferences.write_bytes(plistlib.dumps(values))
PY

status=0
(
    cd "$saturn_binaries"
    run_probe saturn-host-help darling shell ./FortExternalServer --help
) || status=1

if [[ -n "$mach_probe" ]]; then
    (
        cd "$(dirname -- "$mach_probe")"
        run_probe mach-child darling shell "./${mach_probe##*/}"
    ) || status=1
fi

cd "$game_binaries"
run_probe fortnite-headless env -u DISPLAY -u WAYLAND_DISPLAY darling shell env "${client_environment[@]}" "$client" \
    -nullrhi -unattended -nosound -nosplash || status=1
run_probe fortnite-xvfb xvfb-run -a -s '-screen 0 1024x768x24' bash -c '
    exec darling shell env "DISPLAY=$DISPLAY" "XAUTHORITY=$XAUTHORITY" "$@"
' saturn-darling "${client_environment[@]}" "$client" \
    -windowed -ResX=640 -ResY=360 -nullrhi -unattended -nosound -nosplash || status=1
exit "$status"
