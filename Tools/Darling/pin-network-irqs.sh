#!/usr/bin/env bash
# Puts the network card's interrupts on CPU 0.
# The card delivered its packets to the CPU darlingserver ran on: every packet from the VPS, so every player input,
# waited behind darlingserver's kernel lock contention (pings of 100 to 400 ms). Installed by install-match-server.sh.
set -euo pipefail
interface="$(ip -o route get 1.1.1.1 2>/dev/null | grep -oE 'dev [^ ]+' | cut -d' ' -f2 || true)"
[[ -n "$interface" && -e "/sys/class/net/$interface/device" ]] || { echo "Interface réseau introuvable." >&2; exit 0; }
device="$(basename "$(readlink -f "/sys/class/net/$interface/device")")"
pinned=0
# virtio: one MSI-X interrupt per queue, named <device>-input.N / <device>-output.N. Other drivers: the device's own lines.
while read -r irq _; do
  irq="${irq%:}"
  [[ -w "/proc/irq/$irq/smp_affinity_list" ]] || continue
  echo 0 > "/proc/irq/$irq/smp_affinity_list" && pinned=$((pinned + 1))
done < <(grep -E "(${device}-(input|output)|${interface})" /proc/interrupts || true)
echo "$interface ($device) : $pinned interruption(s) sur le CPU 0."
