#!/bin/bash
# Run as root on the match server: systemd-run --unit saturn-match-capture --collect Tools/Darling/capture-match-profile.sh
# One-shot: profile the game's darlingserver requests and per-thread CPU 60 s into the next LateGame match.
set -u
OUT=/root/match-profile-$(date +%Y%m%d-%H%M%S)
mkdir -p "$OUT"
journalctl -u saturn-match-server@1 -f -n 0 -o cat | grep -m1 -q "arguments remis"
echo "match seen $(date -Is)" > "$OUT/info.txt"
sleep 60
find_mldr() { for p in $(pgrep -x mldr); do tr "\0" " " < /proc/$p/cmdline | grep -q "$1" && echo $p; done | head -1; }
G=$(find_mldr "FortniteClient-Mac-Shipping -windowed"); H=$(find_mldr "FortExternalServer --attach"); D=$(pgrep -x darlingserver | head -1)
echo "game=$G host=$H darlingserver=$D" >> "$OUT/info.txt"
cp /proc/$G/maps "$OUT/game-maps.txt"
for t in $(ls /proc/$G/task); do echo "$t $(cat /proc/$G/task/$t/comm)"; done > "$OUT/game-threads.txt"
snap() { for p in $G $H $D; do for t in $(ls /proc/$p/task); do echo "$p $t $(awk '{print $14+$15}' /proc/$p/task/$t/stat) $(cat /proc/$p/task/$t/comm)"; done; done; }
snap > "$OUT/cpu-before.txt"
perf stat -e syscalls:sys_enter_sendmsg --per-thread -p $G -o "$OUT/sendmsg-per-thread.txt" -- sleep 10
perf record -q -e syscalls:sys_enter_sendmsg -g -p $G -o "$OUT/game-rpc.data" -- sleep 15
snap > "$OUT/cpu-after.txt"
perf script -i "$OUT/game-rpc.data" -F tid,ip > "$OUT/game-rpc.txt" 2>/dev/null
echo "done $(date -Is)" >> "$OUT/info.txt"
