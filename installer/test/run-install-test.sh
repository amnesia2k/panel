#!/bin/sh
# Zero-disruption test: snapshot, install, log in, upgrade, roll back a
# broken upgrade, repair, uninstall, and fail on any change the panel
# doesn't own.
#
#   sh installer/test/run-install-test.sh dist/release/<version>/panel-<version>-linux-amd64.tar.gz
#
# TARGET=container (default): a privileged systemd container built from
#   systemd.Dockerfile; BASE picks the Debian release (debian:12, debian:13).
# TARGET=local: this machine, through sudo. Only for throwaway VMs such as
#   CI runners, after fixture-vm.sh has set up the workloads.
set -eu

TARBALL="${1:?usage: run-install-test.sh <release tarball>}"
TARGET="${TARGET:-container}"
NAME=panel-install-test
# Base images pinned by digest, like every other image the project builds on.
case "${BASE:-debian:12}" in
  debian:12) BASE=debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75 ;;
  debian:13) BASE=debian:13@sha256:db311a288aef4e4e0a3c2c1de9a948150774c7a16ac449fc117c899faff8902c ;;
  *) echo "BASE must be debian:12 or debian:13" >&2; exit 1 ;;
esac
IMAGE="panel-install-test:$(echo "$BASE" | tr ':/@' '---' | cut -c1-40)"
PORT=8443
cd "$(dirname "$0")/../.."

if [ "$TARGET" = local ]; then
  box() { sudo "$@"; }
  put() { sudo cp "$1" "$2"; }
else
  docker build -q --build-arg "BASE=$BASE" -f installer/test/systemd.Dockerfile -t "$IMAGE" . >/dev/null
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
    --tmpfs /run --tmpfs /run/lock "$IMAGE" >/dev/null
  # KEEP=1 leaves the container running for debugging (docker exec -it panel-install-test bash).
  [ "${KEEP:-0}" = 1 ] || trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
  box() { docker exec "$NAME" "$@"; }
  put() { docker cp "$1" "$NAME:$2"; }
fi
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
# Not on a real VM: a firewall change there could cut the runner off.
if [ "$TARGET" != local ]; then
  box ufw --force enable >/dev/null 2>&1 && echo "ufw: enabled" || echo "ufw: could not be enabled here (skipping firewall checks)"
fi

put "$TARBALL" "/root/$(basename "$TARBALL")"
put installer/install.sh /root/install.sh
put installer/test/snapshot.sh /root/snapshot.sh
SUM=$(sha256sum "$TARBALL" | cut -d' ' -f1)
TB="/root/$(basename "$TARBALL")"

# SNAPSHOT_IGNORE (an extended regex) drops lines that change on their own,
# such as units a CI VM starts from timers, so they can't fail the diff.
snapshot() {
  if [ -n "${SNAPSHOT_IGNORE:-}" ]; then box sh /root/snapshot.sh | grep -Ev "$SNAPSHOT_IGNORE" > "$1" || true
  else box sh /root/snapshot.sh > "$1"; fi
}
snapshot /tmp/panel-before.txt
echo "== dry run"
box bash /root/install.sh --dry-run --tarball "$TB" --sha256 "$SUM" | tail -n 4
snapshot /tmp/panel-dry.txt
same /tmp/panel-before.txt /tmp/panel-dry.txt "dry run changed nothing"
box test ! -e /var/lib/panel || { echo "dry run created /var/lib/panel ✗"; exit 1; }

echo "== install"
box bash /root/install.sh --yes --path /p-test --tarball "$TB" --sha256 "$SUM"
snapshot /tmp/panel-after.txt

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
# allow_root = true is the installer's default since Phase 8.2.
check "root may log in after the claim" [ "$code" = 200 ]
box panelctl doctor

echo "== re-run, upgrade, rollback, repair"
login() { # user password [claim]
  body="{\"username\":\"$1\",\"password\":\"$2\"${3:+,\"claimToken\":\"$3\"}}"
  box curl -sk -o /dev/null -w '%{http_code}' -H 'content-type: application/json' \
    -H "origin: https://127.0.0.1:$PORT" -d "$body" "$URL/auth/login" || true
}
# wait_panel: panelctl allow-root restarts the helper and the API; wait
# until the API answers and reaches the helper again.
wait_panel() {
  for _ in $(seq 1 60); do
    case "$(box curl -sk "$URL/health" 2>/dev/null || true)" in *'"reachable":true'*) return 0 ;; esac
    sleep 0.5
  done
  echo "the panel didn't come back after panelctl ✗"; exit 1
}
V1=$(box cat /opt/panel/current/VERSION)
ARCH=$(box cat /opt/panel/current/ARCH)
box bash /root/install.sh --yes --tarball "$TB" --sha256 "$SUM" > /tmp/panel-rerun.txt 2>&1 || true
check "the same release again changes nothing" grep -q 'nothing to upgrade' /tmp/panel-rerun.txt
# A "newer" release is the same build relabelled, so no second build is
# needed. repack NEW_VERSION [break] writes /root/panel-NEW-linux-ARCH.tar.gz
# and prints its SHA-256; "break" makes the API exit at start.
repack() {
  box sh -c "set -e; mkdir /root/re-$1 && tar -xzf $TB -C /root/re-$1
    mv /root/re-$1/panel-$V1 /root/re-$1/panel-$1 && echo $1 > /root/re-$1/panel-$1/VERSION
    if [ '${2:-}' = break ]; then echo 'process.exit(1)' > /root/re-$1/panel-$1/api/apps/api/dist/main.js; fi
    tar -czf /root/panel-$1-linux-$ARCH.tar.gz -C /root/re-$1 panel-$1"
  box sha256sum "/root/panel-$1-linux-$ARCH.tar.gz" | cut -d' ' -f1
}
V2="$V1.upgrade"; SUM2=$(repack "$V2")
box panelctl update --yes --tarball "/root/panel-$V2-linux-$ARCH.tar.gz" --sha256 "$SUM2"
check "upgrade switched the release" [ "$(box cat /opt/panel/current/VERSION)" = "$V2" ]
check "upgrade kept the previous release" box test -d "/opt/panel/releases/$V1"
check "upgrade backed up the database" box test -f "/var/lib/panel/backups/$V1/panel.db"
check "the claim survived the upgrade" [ "$(login ops ops-test-password)" = 200 ]
# The API must report the release it runs, not "dev": with "dev" the
# update check never offered an update (0.5.0).
HEALTH=$(box curl -sk "$URL/health" || true)
check "the API reports the new version" [ "${HEALTH#*\"version\":\"$V2\"}" != "$HEALTH" ]
V3="$V1.broken"; SUM3=$(repack "$V3" break)
if box env PANEL_HEALTH_WAIT_SECONDS=15 panelctl update --yes --tarball "/root/panel-$V3-linux-$ARCH.tar.gz" --sha256 "$SUM3"; then
  echo "a broken upgrade should fail ✗"; exit 1
fi
check "a broken upgrade rolls back" [ "$(box cat /opt/panel/current/VERSION)" = "$V2" ]
check "the panel works after the rollback" [ "$(login ops ops-test-password)" = 200 ]
box unlink /etc/systemd/system/panel-api.service
box unlink /usr/local/bin/panelctl
box chmod 0644 /etc/panel/config.toml
box bash /opt/panel/current/bin/install.sh --repair --yes > /dev/null
check "repair restores the unit" box test -f /etc/systemd/system/panel-api.service
check "repair restores panelctl" box test -L /usr/local/bin/panelctl
check "repair restores the config's permissions" [ "$(box stat -c %a /etc/panel/config.toml)" = 640 ]
check "the panel works after the repair" [ "$(login ops ops-test-password)" = 200 ]

echo "== uninstall"
box panelctl uninstall --yes
snapshot /tmp/panel-removed.txt
same /tmp/panel-before.txt /tmp/panel-removed.txt "server is back to the starting state"
leftovers=$(box sh -c 'ls -d /opt/panel /etc/panel /var/lib/panel /etc/pam.d/panel /etc/pam.d/panel-terminal /usr/local/bin/panelctl /etc/systemd/system/panel-*.service 2>/dev/null; getent passwd panel; getent group panel' || true)
[ -z "$leftovers" ] && echo "no panel files, user or group left ✓" || { echo "left behind:"; echo "$leftovers"; exit 1; }

echo "== panelctl: reset-token, allow-root, uninstall --keep-data"
box bash /root/install.sh --yes --path /p-test --tarball "$TB" --sha256 "$SUM" >/dev/null
TOKEN=$(box cat /var/lib/panel/claim-token)
check "claim again" [ "$(login ops ops-test-password "$TOKEN")" = 200 ]
box panelctl reset-token >/dev/null
check "reset-token re-opens the claim" [ "$(login ops ops-test-password)" = 401 ]
check "the new token works" [ "$(login ops ops-test-password "$(box cat /var/lib/panel/claim-token)")" = 200 ]
check "root may log in by default" [ "$(login root root-test-password)" = 200 ]
box panelctl allow-root off >/dev/null
wait_panel
check "allow-root off refuses root" [ "$(login root root-test-password)" = 403 ]
box panelctl allow-root on >/dev/null
wait_panel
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

echo "== setup mode (a server with no admin account besides root)"
box rm -rf /etc/panel /var/lib/panel
box gpasswd --delete ops sudo >/dev/null
box bash /root/install.sh --yes --path /p-test --tarball "$TB" --sha256 "$SUM" >/tmp/panel-setup.txt
# CI runner images ship their own sudoer with a password (GitHub's "packer"),
# and the panel rightly doesn't start in setup mode there. Only a box we own
# can be made admin-less.
if others=$(grep -o 'Admin accounts with a password: .*' /tmp/panel-setup.txt); then
  echo "setup mode skipped: this machine has other admins (${others#*: }) -"
  box gpasswd --add ops sudo >/dev/null
  box panelctl uninstall --yes >/dev/null
  echo "PASS"; exit 0
fi
check "the installer says so" grep -q 'setup mode' /tmp/panel-setup.txt
check "setup mode is on" box test -f /var/lib/panel/setup-mode
# Setup mode limits root only where root login is off: installs from before
# Phase 8.2 kept the allow_root = false their installer wrote.
box panelctl allow-root off >/dev/null
wait_panel
box panelctl status >/tmp/panel-status.txt
check "status reports it" grep -q 'setup mode' /tmp/panel-status.txt
TOKEN=$(box cat /var/lib/panel/claim-token)
check "root needs the claim token" [ "$(login root root-test-password)" = 401 ]
check "root with the token gets in" [ "$(login root root-test-password "$TOKEN")" = 200 ]
check "the token is kept for a second visit" box test -f /var/lib/panel/claim-token
check "and works again" [ "$(login root root-test-password "$TOKEN")" = 200 ]
box gpasswd --add ops sudo >/dev/null
check "an admin's login ends setup mode" [ "$(login ops ops-test-password)" = 200 ]
check "the marker is gone" box test ! -e /var/lib/panel/setup-mode
check "so is the token" box test ! -e /var/lib/panel/claim-token
check "root is refused again" [ "$(login root root-test-password "$TOKEN")" = 403 ]
box panelctl uninstall --yes >/dev/null
echo "PASS"
