#!/bin/sh
# Zero-disruption test (container level): snapshot, install, log in,
# snapshot, uninstall, snapshot, and fail on any change the panel doesn't own.
#
#   sh installer/test/run-install-test.sh dist/release/<version>/panel-<version>-linux-amd64.tar.gz
#
# Needs Docker with privileged containers (systemd runs as PID 1).
set -eu

TARBALL="${1:?usage: run-install-test.sh <release tarball>}"
NAME=panel-install-test
IMAGE=panel-install-test:debian12
PORT=8443
cd "$(dirname "$0")/../.."

docker build -q -f installer/test/systemd.Dockerfile -t "$IMAGE" . >/dev/null
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --tmpfs /run --tmpfs /run/lock "$IMAGE" >/dev/null
# KEEP=1 leaves the container running for debugging (docker exec -it panel-install-test bash).
[ "${KEEP:-0}" = 1 ] || trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

box() { docker exec "$NAME" "$@"; }
# same A B MESSAGE: fail the test unless the two files are identical.
same() {
  if diff -u "$1" "$2"; then echo "$3 ✓"; else echo "$3 ✗"; exit 1; fi
}
# check MESSAGE COMMAND...: fail the test unless the command succeeds.
check() {
  msg="$1"; shift
  if "$@"; then echo "$msg ✓"; else echo "$msg ✗"; exit 1; fi
}
for _ in $(seq 1 60); do
  state=$(box systemctl is-system-running 2>/dev/null || true)
  case "$state" in running|degraded) break ;; esac
  sleep 1
done
echo "systemd: $state"
box ufw --force enable >/dev/null 2>&1 && echo "ufw: enabled" || echo "ufw: could not be enabled here (skipping firewall checks)"

docker cp "$TARBALL" "$NAME:/root/"
docker cp installer/install.sh "$NAME:/root/install.sh"
docker cp installer/test/snapshot.sh "$NAME:/root/snapshot.sh"
SUM=$(sha256sum "$TARBALL" | cut -d' ' -f1)
TB="/root/$(basename "$TARBALL")"

box sh /root/snapshot.sh > /tmp/panel-before.txt
echo "== dry run"
box bash /root/install.sh --dry-run --tarball "$TB" --sha256 "$SUM" | tail -n 4
box sh /root/snapshot.sh > /tmp/panel-dry.txt
same /tmp/panel-before.txt /tmp/panel-dry.txt "dry run changed nothing"
box test ! -e /var/lib/panel || { echo "dry run created /var/lib/panel ✗"; exit 1; }

echo "== install"
box bash /root/install.sh --yes --path /p-test --tarball "$TB" --sha256 "$SUM"
box sh /root/snapshot.sh > /tmp/panel-after.txt

echo "== compare (non-panel lines must be identical)"
grep -v '^panel:' /tmp/panel-before.txt > /tmp/a.txt
# The panel's own listening port and UFW rule are expected additions.
grep -v '^panel:' /tmp/panel-after.txt | grep -v ":$PORT\$" | grep -v "^ufw $PORT/tcp" | grep -v "^ufw $PORT/tcp (v6)" > /tmp/b.txt
same /tmp/a.txt /tmp/b.txt "nothing else changed"
check "panel-api running" grep -q '^panel: service panel-api.service' /tmp/panel-after.txt
check "panel-helper running" grep -q '^panel: service panel-helper.service' /tmp/panel-after.txt

echo "== login"
# curl runs inside the server, as a user on the box would, so the test
# doesn't depend on the host's curl or port publishing.
TOKEN=$(box cat /var/lib/panel/claim-token)
URL="https://127.0.0.1:$PORT/p-test/api/v1"
code=$(box curl -sk -o /dev/null -w '%{http_code}' -c /root/jar -H 'content-type: application/json'   -H "origin: https://127.0.0.1:$PORT"   -d "{\"username\":\"ops\",\"password\":\"ops-test-password\",\"claimToken\":\"$TOKEN\"}" "$URL/auth/login" || true)
if [ "$code" = 200 ]; then echo "claimed and logged in as ops ✓"
else echo "login returned $code ✗"; box journalctl -u panel-api -u panel-helper -n 40 --no-pager; exit 1; fi
box curl -sk -b /root/jar "$URL/auth/session" > /tmp/panel-session.json || true
check "session is admin" grep -q '"role":"admin"' /tmp/panel-session.json
code=$(box curl -sk -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -H "origin: https://127.0.0.1:$PORT"   -d '{"username":"root","password":"root-test-password"}' "$URL/auth/login" || true)
check "root refused after the claim" [ "$code" = 403 ]
box panelctl doctor

echo "== uninstall"
box panelctl uninstall --yes
box sh /root/snapshot.sh > /tmp/panel-removed.txt
same /tmp/panel-before.txt /tmp/panel-removed.txt "server is back to the starting state"
leftovers=$(box sh -c 'ls -d /opt/panel /etc/panel /var/lib/panel /etc/pam.d/panel /usr/local/bin/panelctl /etc/systemd/system/panel-*.service 2>/dev/null; getent passwd panel; getent group panel' || true)
[ -z "$leftovers" ] && echo "no panel files, user or group left ✓" || { echo "left behind:"; echo "$leftovers"; exit 1; }

echo "== panelctl: reset-token, allow-root, uninstall --keep-data"
box bash /root/install.sh --yes --path /p-test --tarball "$TB" --sha256 "$SUM" >/dev/null
TOKEN=$(box cat /var/lib/panel/claim-token)
login() { # user password [claim]
  body="{\"username\":\"$1\",\"password\":\"$2\"${3:+,\"claimToken\":\"$3\"}}"
  box curl -sk -o /dev/null -w '%{http_code}' -H 'content-type: application/json' \
    -H "origin: https://127.0.0.1:$PORT" -d "$body" "$URL/auth/login" || true
}
check "claim again" [ "$(login ops ops-test-password "$TOKEN")" = 200 ]
box panelctl reset-token >/dev/null
check "reset-token re-opens the claim" [ "$(login ops ops-test-password)" = 401 ]
check "the new token works" [ "$(login ops ops-test-password "$(box cat /var/lib/panel/claim-token)")" = 200 ]
check "root refused by default" [ "$(login root root-test-password)" = 403 ]
box panelctl allow-root on >/dev/null
for _ in $(seq 1 20); do box test -S /run/panel/helper.sock && break; sleep 0.5; done
check "allow-root on lets root in" [ "$(login root root-test-password)" = 200 ]
check "allow-root is audited" box grep -q '"action":"allow-root"' /var/lib/panel/audit.log
box panelctl uninstall --keep-data --yes >/dev/null
check "keep-data keeps the config" box test -f /etc/panel/config.toml
check "keep-data keeps the audit log" box test -f /var/lib/panel/audit.log
check "keep-data removes the release" box test ! -e /opt/panel
check "keep-data removes the units" box test ! -e /etc/systemd/system/panel-api.service
if box bash /root/install.sh --yes --tarball "$TB" --sha256 "$SUM" >/tmp/panel-reinstall.txt 2>&1; then
  echo "install over kept data should refuse ✗"; exit 1
fi
check "install over kept data refuses clearly" grep -q 'data from an earlier install' /tmp/panel-reinstall.txt
echo "PASS"
