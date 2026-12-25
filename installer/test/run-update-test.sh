#!/bin/sh
# Update test: the path the browser's Update button takes. Install a
# release, publish a "newer" one on a local HTTPS release server signed
# with a test key, then through the API: check, apply (re-auth included),
# and see the panel come back on the new release. Then publish a release
# whose API won't start and see the update fail and roll back.
#
#   sh installer/test/run-update-test.sh dist/release/<version>/panel-<version>-linux-amd64.tar.gz
#
# The release server and test key are set in [updates] of config.toml
# (latest_url, release_url, release_pubkey), the same keys a mirror uses.
# Its CA is trusted system-wide (curl in the installer) and through
# NODE_EXTRA_CA_CERTS (the API's update check); both are test-only, set here.
set -eu

TARBALL="${1:?usage: run-update-test.sh <release tarball>}"
NAME=panel-update-test
BASE=debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75
IMAGE="panel-install-test:$(echo "$BASE" | tr ':/@' '---' | cut -c1-40)"
HOST=releases.test
SITE=/srv/releases
# How long an update may take: the installer waits up to 120 s for a broken
# release before rolling back, plus the restarts.
UPDATE_WAIT_SECONDS=300
cd "$(dirname "$0")/../.."

docker build -q --build-arg "BASE=$BASE" -f installer/test/systemd.Dockerfile -t "$IMAGE" . >/dev/null
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --tmpfs /run --tmpfs /run/lock "$IMAGE" >/dev/null
# KEEP=1 leaves the container running for debugging.
[ "${KEEP:-0}" = 1 ] || trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
box() { docker exec "$NAME" "$@"; }
api() { box python3 /root/setup-api.py "$@"; }
check() {
  msg="$1"; shift
  if "$@"; then echo "$msg ✓"; else echo "$msg ✗"; exit 1; fi
}
# has TEXT PATTERN...: every pattern is in TEXT. Never pasted into sh -c:
# the update log in a status answer has quotes in it ("isn't").
has() {
  text="$1"; shift
  for pattern in "$@"; do printf '%s' "$text" | grep -q -- "$pattern" || return 1; done
}
for _ in $(seq 1 60); do
  state=$(box systemctl is-system-running 2>/dev/null || true)
  case "$state" in running|degraded) break ;; esac
  sleep 1
done
echo "systemd: $state"

docker cp "$TARBALL" "$NAME:/root/panel.tar.gz"
docker cp installer/test/setup-api.py "$NAME:/root/setup-api.py"
SUM=$(sha256sum "$TARBALL" | cut -d' ' -f1)

echo "== install"
docker cp installer/install.sh "$NAME:/root/install.sh"
box bash /root/install.sh --yes --path /p-test --tarball /root/panel.tar.gz --sha256 "$SUM" >/tmp/panel-update-install.txt
V1=$(box cat /opt/panel/current/VERSION)
ARCH=$(box cat /opt/panel/current/ARCH)
TOKEN=$(box cat /var/lib/panel/claim-token)
check "ops claims the panel" [ "$(api login admin ops ops-test-password "$TOKEN")" = 200 ]

echo "== a release server on https://$HOST"
box sh -c "set -e
  mkdir -p /root/ca $SITE && cd /root/ca
  openssl req -x509 -new -nodes -newkey rsa:2048 -keyout ca.key -out ca.pem -days 2 -subj /CN=panel-test-ca 2>/dev/null
  openssl req -new -nodes -newkey rsa:2048 -keyout srv.key -out srv.csr -subj /CN=$HOST 2>/dev/null
  printf 'subjectAltName=DNS:$HOST\n' > ext
  openssl x509 -req -in srv.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out srv.pem -days 2 -extfile ext 2>/dev/null
  cp ca.pem /usr/local/share/ca-certificates/panel-test-ca.crt
  update-ca-certificates >/dev/null 2>&1
  echo '127.0.0.1 $HOST' >> /etc/hosts
  openssl genpkey -algorithm ed25519 -out /root/release.key
  openssl pkey -in /root/release.key -pubout -out /etc/panel/test-release.pub
  chmod 0644 /etc/panel/test-release.pub"
docker exec -i "$NAME" tee /root/serve.py >/dev/null <<'PY'
import http.server, ssl
server = http.server.ThreadingHTTPServer(("127.0.0.1", 443), http.server.SimpleHTTPRequestHandler)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain("/root/ca/srv.pem", "/root/ca/srv.key")
server.socket = context.wrap_socket(server.socket, server_side=True)
server.serve_forever()
PY
box systemd-run --quiet --unit=release-server --working-directory="$SITE" python3 /root/serve.py
# Appended after check = true; order is free in TOML.
box sed -i -e "/^check = true/a release_pubkey = \"/etc/panel/test-release.pub\"" \
  -e "/^check = true/a release_url = \"https://$HOST/panel/releases\"" \
  -e "/^check = true/a latest_url = \"https://$HOST/latest.json\"" /etc/panel/config.toml
box mkdir -p /etc/systemd/system/panel-api.service.d
box sh -c "printf '[Service]\nEnvironment=NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/panel-test-ca.crt\n' > /etc/systemd/system/panel-api.service.d/test-ca.conf"
box systemctl daemon-reload
box systemctl restart panel-api

# publish VERSION [break]: the installed build relabelled as VERSION (break:
# its API exits at start), signed with the test key, announced as latest.
publish() {
  dir="$SITE/panel/releases/download/v$1"
  box sh -c "set -e; rm -rf /root/re && mkdir -p /root/re '$dir'
    tar -xzf /root/panel.tar.gz -C /root/re
    mv /root/re/panel-$V1 /root/re/panel-$1 && echo '$1' > /root/re/panel-$1/VERSION
    if [ '${2:-}' = break ]; then echo 'process.exit(1)' > /root/re/panel-$1/api/apps/api/dist/main.js; fi
    tar -czf '$dir/panel-$1-linux-$ARCH.tar.gz' -C /root/re panel-$1
    cd '$dir' && sha256sum panel-$1-linux-$ARCH.tar.gz > SHA256SUMS
    openssl pkeyutl -sign -inkey /root/release.key -rawin -in SHA256SUMS -out SHA256SUMS.sig
    printf '{\"tag_name\":\"v$1\",\"body\":\"Test release $1\",\"html_url\":\"https://$HOST/v$1\",\"published_at\":\"2026-12-25T00:00:00Z\"}' > $SITE/latest.json"
}

# wait_healthy: the API answers again (after a restart or an update).
wait_healthy() {
  for _ in $(seq 1 "$UPDATE_WAIT_SECONDS"); do
    box curl -skf https://127.0.0.1:8443/p-test/api/v1/health 2>/dev/null | grep -q '"reachable":true' && return 0
    sleep 1
  done
  return 1
}
# wait_update ID: that update's installer has written its exit code.
wait_update() {
  for _ in $(seq 1 "$UPDATE_WAIT_SECONDS"); do
    code=$(box cat "/var/lib/panel/updates/$1.exit" 2>/dev/null || true)
    [ -n "$code" ] && { echo "$code"; return 0; }
    sleep 1
  done
  echo timeout
}
# update_id: the id in an apply answer ("202 {"id": "..."}").
update_id() { printf '%s' "$1" | sed -n 's/.*"id": "\([^"]*\)".*/\1/p'; }
check "the API answers with the test CA trusted" wait_healthy

echo "== update through the API"
V2="$V1.next"
publish "$V2"
CHECK=$(api call admin POST /updates/check '{}')
check "the check finds $V2" has "$CHECK" '"available": true' "\"version\": \"$V2\""
APPLY=$(api call admin POST /updates/apply "{\"version\":\"$V2\"}")
echo "apply: $APPLY"
check "the update starts (password confirmed)" [ "${APPLY%% *}" = 202 ]
CODE=$(wait_update "$(update_id "$APPLY")")
# On a failure, the installer's own output says why.
[ "$CODE" = 0 ] || box sh -c 'tail -n 40 /var/lib/panel/updates/*.log
  journalctl -u panel-api -u panel-helper -n 60 --no-pager' || true
check "the installer succeeded (exit $CODE)" [ "$CODE" = 0 ]
check "the panel answers again" wait_healthy
check "it runs $V2" [ "$(box cat /opt/panel/current/VERSION)" = "$V2" ]
check "the download was verified with the test key" box sh -c "grep -q 'Signature verified' /var/lib/panel/updates/*.log"
check "ops logs in again" [ "$(api login admin ops ops-test-password)" = 200 ]
STATUS=$(api get admin /updates/status)
check "the status shows the update" has "$STATUS" '"exitCode": 0'

echo "== a broken release rolls back"
# Newer than $V2 by semver: an extra pre-release part sorts after it
# (".broken" alone would sort before ".next" and never be offered).
V3="$V2.broken"
publish "$V3" break
CHECK=$(api call admin POST /updates/check '{}')
check "the check finds $V3" has "$CHECK" '"available": true' "\"version\": \"$V3\""
APPLY=$(api call admin POST /updates/apply "{\"version\":\"$V3\"}")
echo "apply: $APPLY"
check "the update starts" [ "${APPLY%% *}" = 202 ]
CODE=$(wait_update "$(update_id "$APPLY")")
check "the installer failed and rolled back (exit $CODE)" sh -c "[ '$CODE' != 0 ] && [ '$CODE' != timeout ]"
check "the panel answers after the rollback" wait_healthy
check "it is back on $V2" [ "$(box cat /opt/panel/current/VERSION)" = "$V2" ]
check "ops logs in after the rollback" [ "$(api login admin ops ops-test-password)" = 200 ]
STATUS=$(api get admin /updates/status)
check "the status shows the failure" has "$STATUS" '"exitCode": [1-9]'
echo "update test passed"
