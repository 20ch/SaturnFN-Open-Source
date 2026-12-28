#!/usr/bin/env bash
# Prepares an Ubuntu 24.04 x86-64 machine to run the SaturnFN host under Darling.
# Usage (as root): setup-linux-host.sh DARLING_DEBS_DIR PATCHED_DARLINGSERVER
#   DARLING_DEBS_DIR       the extracted debs_20260608.zip of Darling v0.1.20260608
#   PATCHED_DARLINGSERVER  Binaries/DarlingLab/darlingserver (thread_info + memory entry backports)
set -euo pipefail

if (( $# != 2 )); then
    echo "Usage: $0 DARLING_DEBS_DIR PATCHED_DARLINGSERVER" >&2
    exit 2
fi
if [[ "$(id -u)" != 0 ]]; then
    echo "Run as root." >&2
    exit 2
fi
if [[ "$(uname -m)" != x86_64 ]]; then
    echo "Darling runs only on x86-64." >&2
    exit 2
fi
. /etc/os-release
if [[ "$ID:$VERSION_ID" != ubuntu:24.04 ]]; then
    echo "Tested on Ubuntu 24.04 only (found $ID $VERSION_ID)." >&2
    exit 2
fi

debs=$(realpath -- "$1")
server=$(realpath -- "$2")
expected_server=3a30d30acb976843708903de86f8efe2d91db405cfeaec3d5911249304be1a69
if [[ "$(sha256sum "$server" | cut -d' ' -f1)" != "$expected_server" ]]; then
    echo "darlingserver does not match the tested build ($expected_server)." >&2
    exit 2
fi
shopt -s nullglob
packages=("$debs"/*.deb)
if (( ${#packages[@]} == 0 )); then
    echo "No .deb in $debs" >&2
    exit 2
fi

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    "${packages[@]}" xvfb xauth mesa-vulkan-drivers libgl1-mesa-dri libllvm18 python3 curl gdb

# Keep the patched server across package upgrades.
if ! dpkg-divert --list /usr/bin/darlingserver | grep -q distrib; then
    dpkg-divert --add --rename --divert /usr/bin/darlingserver.distrib /usr/bin/darlingserver
fi
install -m 0755 "$server" /usr/bin/darlingserver

if ! id saturn >/dev/null 2>&1; then
    useradd --create-home --shell /bin/bash saturn
fi
install -d -o saturn -g saturn /home/saturn/fortnite /home/saturn/host /home/saturn/logs

echo "Darling $(dpkg-query -W -f='${Version}' darling) installed; darlingserver $(sha256sum /usr/bin/darlingserver | cut -c1-12)."
echo "Next: copy the 13.40 Mac build to /home/saturn/fortnite (Engine/ and FortniteGame/, without ._* files),"
echo "and the SaturnFN host files to /home/saturn/host, then run the headless client as saturn."
