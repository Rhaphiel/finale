#!/usr/bin/env bash
# One-shot installer for the YOUNITHM leaderboard on an Oracle Cloud instance (Ubuntu or Oracle Linux).
# Usage:  sudo LB_DOMAIN=rank.example.com bash install.sh
#         (no domain yet? use <public-ip-with-dashes>.sslip.io, e.g. 141-147-1-2.sslip.io)
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "run with sudo"; exit 1; fi
: "${LB_DOMAIN:?set LB_DOMAIN, e.g. sudo LB_DOMAIN=rank.example.com bash install.sh}"
LB_PORT="${LB_PORT:-8787}"
SRC="$(cd "$(dirname "$0")" && pwd)"
DST=/opt/rank-finale-leaderboard
. /etc/os-release

echo "== packages"
if command -v apt-get >/dev/null; then
  apt-get update -y
  apt-get install -y python3 debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  if ! command -v caddy >/dev/null; then
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -y && apt-get install -y caddy
  fi
else
  dnf install -y python39 || dnf install -y python3
  if ! command -v caddy >/dev/null; then
    dnf install -y 'dnf-command(copr)' && dnf copr enable -y @caddy/caddy && dnf install -y caddy
  fi
fi
PY=$(command -v python3.9 || command -v python3)
"$PY" -c 'import sys; assert sys.version_info >= (3, 7), "Python 3.7+ needed"'

echo "== files"
id rflb >/dev/null 2>&1 || useradd --system --home "$DST" --shell /usr/sbin/nologin rflb
mkdir -p "$DST"
install -m 0644 "$SRC/leaderboard_server.py" "$DST/leaderboard_server.py"
if [ ! -f "$DST/.env" ]; then
  KEY=$("$PY" -c 'import secrets; print(secrets.token_hex(24))')
  sed "s/^LB_APP_KEY=.*/LB_APP_KEY=$KEY/; s/^LB_PORT=.*/LB_PORT=$LB_PORT/" "$SRC/.env.example" > "$DST/.env"
fi
chown -R rflb:rflb "$DST"
chmod 0640 "$DST/.env"

echo "== service"
sed "s#/usr/bin/env python3#$PY#" "$SRC/rank-finale-leaderboard.service" > /etc/systemd/system/rank-finale-leaderboard.service
systemctl daemon-reload
systemctl enable --now rank-finale-leaderboard

echo "== https (caddy)"
sed "s/{\$LB_DOMAIN}/$LB_DOMAIN/; s/{\$LB_PORT}/$LB_PORT/" "$SRC/Caddyfile.template" > /etc/caddy/Caddyfile
systemctl enable caddy
systemctl restart caddy

echo "== firewall (instance side; the VCN security list must also allow TCP 80 and 443)"
if command -v firewall-cmd >/dev/null && systemctl is-active --quiet firewalld; then
  firewall-cmd --permanent --add-service=http --add-service=https && firewall-cmd --reload
elif command -v iptables >/dev/null; then
  for p in 80 443; do
    iptables -C INPUT -p tcp --dport "$p" -m state --state NEW -j ACCEPT 2>/dev/null \
      || iptables -I INPUT 5 -p tcp --dport "$p" -m state --state NEW -j ACCEPT
  done
  command -v netfilter-persistent >/dev/null && netfilter-persistent save || true
fi

echo
echo "done. check:   curl https://$LB_DOMAIN/api/v1/health"
echo "app key (put it in leaderboard_config.js -> appKey):"
grep '^LB_APP_KEY=' "$DST/.env" | cut -d= -f2
