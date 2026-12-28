#!/usr/bin/env bash
# Locks down a fresh Ubuntu 24.04 match server (run as root, idempotent):
# SSH keys only, ufw denying every inbound port except SSH, fail2ban for SSH,
# security updates without automatic reboot (a reboot would end a match), swap.
set -euo pipefail

if [[ "$(id -u)" != 0 ]]; then
    echo "Run as root." >&2
    exit 2
fi
if [[ ! -s /root/.ssh/authorized_keys ]]; then
    echo "Refusing to disable password login: /root/.ssh/authorized_keys is empty." >&2
    exit 2
fi

DEBIAN_FRONTEND=noninteractive apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ufw fail2ban unattended-upgrades

# sshd uses the first value it reads, and 00- is read before cloud-init's 50- file.
cat > /etc/ssh/sshd_config.d/00-saturnfn.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
MaxAuthTries 3
LoginGraceTime 30
EOF
sshd -t
systemctl reload ssh

ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp comment 'SSH'
ufw --force enable

cat > /etc/fail2ban/jail.d/saturnfn-sshd.conf <<'EOF'
[sshd]
enabled = true
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
EOF
systemctl enable --now fail2ban
systemctl restart fail2ban

cat > /etc/apt/apt.conf.d/52saturnfn-unattended <<'EOF'
Unattended-Upgrade::Automatic-Reboot "false";
EOF
systemctl enable --now unattended-upgrades

if ! swapon --show | grep -q /swapfile; then
    fallocate -l 8G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
sysctl -w vm.swappiness=10 >/dev/null
echo 'vm.swappiness=10' > /etc/sysctl.d/60-saturnfn-swap.conf

ufw status verbose
fail2ban-client status sshd | tail -3
swapon --show
