#!/bin/sh
# Starts the helper as root and the API as the unprivileged "panel" user,
# the same split systemd will use on a real server.
set -eu

# Dev-only login accounts. Never do this on a real server: the passwords
# are public. alice is an admin (sudo group), bob is a viewer.
for u in alice bob; do
  id "$u" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$u"
done
usermod -aG sudo alice
echo 'alice:alice-dev-password' | chpasswd
echo 'bob:bob-dev-password' | chpasswd
echo 'root:root-dev-password' | chpasswd

# The API's own data folder (SQLite), owned by the unprivileged user.
install -d -o panel -g panel -m 0700 /var/lib/panel/api

# A fresh claim token on every start until someone claims the panel.
install -d -m 0755 /var/lib/panel
if [ ! -e /var/lib/panel/claimed ]; then
  (umask 077 && head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > /var/lib/panel/claim-token)
  echo "panel dev: claim token $(cat /var/lib/panel/claim-token)"
fi

/opt/panel/current/bin/panel-helper --socket /run/panel/helper.sock --client-user panel \
  --config /etc/panel/config.toml --state-dir /var/lib/panel --debug &
helper=$!
i=0
while [ ! -S /run/panel/helper.sock ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
trap 'kill $helper 2>/dev/null' INT TERM EXIT
cd /opt/panel/current/workspace/apps/api
exec setpriv --reuid=panel --regid=panel --init-groups --no-new-privs \
  env PANEL_CONFIG=/etc/panel/config.toml node --disable-warning=ExperimentalWarning dist/main.js
