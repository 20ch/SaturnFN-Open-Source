#!/usr/bin/env bash
# Runs the 13.40 Mac client headless under Darling on Linux, as the match host.
# Optionally attaches FortExternalServer once the front end has loaded.
#
# Environment (defaults suit the layout of setup-linux-host.sh):
#   SATURN_GAME_ROOT    Mac build folder with Engine/ and FortniteGame/      (~/fortnite)
#   SATURN_HOST_DIR     FortExternalServer, SaturnHeadlessHost.dylib,
#                       SaturnDarlingCompatibility.dylib, native/LocalServiceRedirect.dylib (~/host)
#   SATURN_LOG_DIR      where this run's logs go                              (~/logs/<date>)
#   SATURN_AUTH_ARGS    client login arguments            (local lobby: -AUTH_LOGIN=local ...)
#   SATURN_HOST_ARGS    host arguments; empty = no host  (e.g. "--attach --playlist solo --bots 0")
#   SATURN_RUN_SECONDS  how long the client may run                           (21600)
#   SATURNFN_SERVICE_URL  the SaturnFN server the game signs in to (with an exchange code in SATURN_AUTH_ARGS)
#   SATURN_PERFORMANCE_CVARS  "name=value" lines the game applies at startup (the client ignores a user Engine.ini)
#   SATURN_DIRECT_CALLS_FLAG  flag path as seen by Darling, created after the game starts matchmaking
set -euo pipefail
# Darling's mldr cannot create its darlingserver socket ("Failed to create socket") when the soft open-file limit is high, as
# Node and some systemd units set it (524288): every Darling process of this game starts with the usual 1024.
ulimit -Sn 1024

game_root=${SATURN_GAME_ROOT:-$HOME/fortnite}
host_dir=${SATURN_HOST_DIR:-$HOME/host}
log_dir=${SATURN_LOG_DIR:-$HOME/logs/$(date -u +%Y%m%dT%H%M%SZ)}
auth_args=${SATURN_AUTH_ARGS:--AUTH_LOGIN=local -AUTH_PASSWORD=local -AUTH_TYPE=epic}
host_args=${SATURN_HOST_ARGS:-}
run_seconds=${SATURN_RUN_SECONDS:-21600}

client_dir="$game_root/FortniteGame/Binaries/Mac"
client=./FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping
for file in "$client_dir/$client" "$host_dir/FortExternalServer" "$host_dir/SaturnHeadlessHost.dylib" \
            "$host_dir/SaturnDarlingCompatibility.dylib" "$host_dir/native/LocalServiceRedirect.dylib"; do
    if [[ ! -e "$file" ]]; then
        printf 'Missing %s\n' "$file" >&2
        exit 2
    fi
done
mkdir -p "$log_dir"
export DPREFIX=${DPREFIX:-$HOME/.darling}

# Darling sees the Linux root under /Volumes/SystemRoot.
darwin_path() { printf '/Volumes/SystemRoot%s' "$(realpath -- "$1")"; }
export SATURN_LIBRARIES="$(darwin_path "$host_dir/SaturnHeadlessHost.dylib"):$(darwin_path "$host_dir/SaturnDarlingCompatibility.dylib"):$(darwin_path "$host_dir/native/LocalServiceRedirect.dylib")"
export SATURN_CLIENT="$client" SATURN_AUTH="$auth_args"

# One match per prefix: a container left from an earlier run shares its overlay
# and takes the new client down with it.
if pgrep -u "$(id -u)" -f "darlingserver $DPREFIX " >/dev/null; then
    timeout 30s darling shutdown > /dev/null 2>&1 || true
    sleep 2
    pkill -9 -u "$(id -u)" -f "darlingserver $DPREFIX " || true
fi
timeout 120s darling shell true > "$log_dir/darling-start.log" 2>&1
# A fresh prefix has no preferred language; UE4 reads the first one.
python3 - "$DPREFIX" "$(id -un)" <<'PY'
import pathlib, plistlib, sys
path = pathlib.Path(sys.argv[1]) / 'Users' / sys.argv[2] / 'Library/Preferences/.GlobalPreferences.plist'
prefs = plistlib.loads(path.read_bytes()) if path.is_file() else {}
if not prefs.get('AppleLanguages'):
    prefs['AppleLanguages'] = ['en-US']
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(plistlib.dumps(prefs))
PY
# Vivox fails to start under Darling, then its uninitialize blocks the game
# thread on a mutex for good. The host needs no voice chat.
config_dir="$DPREFIX/Users/$(id -un)/Library/Preferences/FortniteGame/MacClient"
mkdir -p "$config_dir"
# Unreal's hitch and hang detectors interrupt the game thread with a signal whose
# handler calls thread_suspend, which never returns under Darling: turn them off.
cat > "$config_dir/Engine.ini" <<'INI'
[VoiceChat.Vivox]
bEnabled=false

[Core.System]
GameThreadHeartBeatHitchDuration=0
HangDuration=0
StuckDuration=0
INI

game_log="$DPREFIX/Users/$(id -un)/Library/Logs/FortniteGame/FortniteGame.log"
rm -f "$game_log"
printf 'Logs in %s\n' "$log_dir"

if [[ -n "$host_args" ]]; then
    (
        until grep -qa 'LoadMap(/Game/Maps/Frontend)' "$game_log" 2>/dev/null; do sleep 2; done
        sleep 20
        for linux_pid in $(pgrep -f '^./FortniteClient-Mac-Shipping'); do
            [[ "$(readlink "/proc/$linux_pid/fd/1" || true)" == "$log_dir/client.log" ]] || continue
            darwin_pid=$(awk '/^NSpid:/ {print $NF}' "/proc/$linux_pid/status")
            echo "Client Darwin PID $darwin_pid"
            # The host runs inside the container's PID namespace, where the game's
            # process_vm_readv/writev PID is its Darwin PID, not the Linux one.
            script -q -e -c "darling shell env SATURN_NO_REMOTE_THREAD_SUSPEND=1 SATURN_LINUX_TARGET_PID=${darwin_pid} $(darwin_path "$host_dir/FortExternalServer") $host_args --expected-pid $darwin_pid --build-root $(darwin_path "$game_root")" /dev/null \
                || echo "Host exit $?"
            break
        done
    ) > "$log_dir/host.log" 2>&1 &
fi

cd "$client_dir"
code=0
# TZ: without it Darling's libc reloads /etc/localtime at every localtime_r, about 20 times a second. No -FORCELOGFLUSH:
# each log line then waited for the log writer thread, which only wakes every 10 ms.
timeout --kill-after=10s "${run_seconds}s" xvfb-run -a -s '-screen 0 1024x768x24' bash -c '
    exec darling shell env "DISPLAY=$DISPLAY" "XAUTHORITY=$XAUTHORITY" \
        FORT_MAC_MATCH_EXPERIMENTAL=1 SATURN_PREPARED_CODE_ARENA=1 TZ=UTC0 \
        ${SATURNFN_SERVICE_URL:+"SATURNFN_SERVICE_URL=$SATURNFN_SERVICE_URL"} \
        ${SATURN_PERFORMANCE_CVARS:+"SATURN_PERFORMANCE_CVARS=$SATURN_PERFORMANCE_CVARS"} \
        ${SATURN_DIRECT_CALLS_FLAG:+"SATURN_DIRECT_CALLS_FLAG=$SATURN_DIRECT_CALLS_FLAG"} \
        DYLD_FORCE_FLAT_NAMESPACE=1 "DYLD_INSERT_LIBRARIES=$SATURN_LIBRARIES" \
        "$SATURN_CLIENT" -windowed -ResX=640 -ResY=360 -nullrhi -nosound -unattended -nosplash \
        -epicapp=Fortnite -epicenv=Prod -epicportal $SATURN_AUTH \
        -log -stdout -FullStdOutLogOutput
' > "$log_dir/client.log" 2>&1 || code=$?
cp -f "$game_log" "$log_dir/FortniteGame.log" 2>/dev/null || true
printf 'Client exit %s\n' "$code"
exit "$code"
