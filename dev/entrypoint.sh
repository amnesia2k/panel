#!/bin/sh
# Starts the helper as root and the API as the unprivileged "panel" user,
# the same split systemd will use on a real server.
set -eu
/opt/panel/current/bin/panel-helper --socket /run/panel/helper.sock --client-user panel --debug &
helper=$!
i=0
while [ ! -S /run/panel/helper.sock ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
trap 'kill $helper 2>/dev/null' INT TERM EXIT
cd /opt/panel/current/workspace/apps/api
exec setpriv --reuid=panel --regid=panel --init-groups --no-new-privs \
  env PANEL_CONFIG=/etc/panel/config.toml node dist/main.js
