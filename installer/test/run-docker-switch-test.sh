#!/bin/sh
# Docker switch test: on a server running the distribution's docker.io with a
# container up, the docker-switch recipe swaps in Docker's own packages and
# starts the same container again, with its image and volume intact.
#
#   BASE=ubuntu:24.04 sh installer/test/run-docker-switch-test.sh dist/release/<v>/panel-<v>-linux-amd64.tar.gz
#
# BASE: debian:12 (default), debian:13, ubuntu:22.04 or ubuntu:24.04, in a
# privileged systemd container built from systemd.Dockerfile.
set -eu

TARBALL="${1:?usage: run-docker-switch-test.sh <release tarball>}"
NAME=panel-docker-switch-test
case "${BASE:-debian:12}" in
  debian:12) BASE=debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75 ;;
  debian:13) BASE=debian:13@sha256:db311a288aef4e4e0a3c2c1de9a948150774c7a16ac449fc117c899faff8902c ;;
  ubuntu:22.04) BASE=ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f ;;
  ubuntu:24.04) BASE=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 ;;
  *) echo "BASE must be debian:12, debian:13, ubuntu:22.04 or ubuntu:24.04" >&2; exit 1 ;;
esac
# The container the switch must stop and start again, pinned like every
# other image the project uses.
BUSYBOX=busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028
IMAGE="panel-install-test:$(echo "$BASE" | tr ':/@' '---' | cut -c1-40)"
cd "$(dirname "$0")/../.."

docker build -q --build-arg "BASE=$BASE" -f installer/test/systemd.Dockerfile -t "$IMAGE" . >/dev/null
docker rm -fv "$NAME" >/dev/null 2>&1 || true
# Docker inside this container can't put its overlay layers on the
# container's own overlay filesystem, so its storage gets real volumes.
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  -v /var/lib/docker -v /var/lib/containerd --tmpfs /run --tmpfs /run/lock "$IMAGE" >/dev/null
# KEEP=1 leaves the container running for debugging.
[ "${KEEP:-0}" = 1 ] || trap 'docker rm -fv "$NAME" >/dev/null 2>&1 || true' EXIT
box() { docker exec "$NAME" "$@"; }
api() { box python3 /root/setup-api.py "$@"; }
check() {
  msg="$1"; shift
  if "$@"; then echo "$msg ✓"; else echo "$msg ✗"; exit 1; fi
}
installed() { [ "$(box dpkg-query -W -f '${Status}' "$1" 2>/dev/null)" = "install ok installed" ]; }
for _ in $(seq 1 60); do
  state=$(box systemctl is-system-running 2>/dev/null || true)
  case "$state" in running|degraded) break ;; esac
  sleep 1
done
echo "systemd: $state ($BASE)"

docker cp "$TARBALL" "$NAME:/root/panel.tar.gz"
docker cp installer/install.sh "$NAME:/root/install.sh"
docker cp installer/test/setup-api.py "$NAME:/root/setup-api.py"
SUM=$(sha256sum "$TARBALL" | cut -d' ' -f1)

echo "== docker.io with a container running, like a server in use"
box sh -c 'apt-get update -q >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -q docker.io >/dev/null'
box systemctl start docker
box docker run -d --name keeper --restart unless-stopped -v keeper-data:/data "$BUSYBOX" \
  sh -c '[ -f /data/stamp ] || date +%s%N > /data/stamp; exec sleep 86400' >/dev/null
sleep 2
STAMP=$(box docker exec keeper cat /data/stamp)
check "keeper runs on docker.io" [ "$(box docker inspect -f '{{.State.Running}}' keeper)" = true ]

echo "== install, admin account"
box gpasswd --delete ops sudo >/dev/null
box bash /root/install.sh --yes --path /p-test --tarball /root/panel.tar.gz --sha256 "$SUM" >/tmp/panel-docker-switch-install.txt
TOKEN=$(box cat /var/lib/panel/claim-token)
check "root logs in with the claim token" [ "$(api login root root root-test-password "$TOKEN")" = 200 ]
api run root admin-user '{"username":"admin1","password":"switch test password"}' >/dev/null
check "admin1 logs in" [ "$(api login admin admin1 'switch test password')" = 200 ]

echo "== before the switch"
check "Docker counts as set up" [ "$(api state admin docker)" = done ]
check "the switch is offered" [ "$(api state admin docker-switch)" = todo ]
check "the plan names the running container" sh -c "docker exec $NAME python3 /root/setup-api.py plan admin docker-switch '{}' | grep -q '(keeper)'"

echo "== switch"
OUT=$(api run admin docker-switch '{}')
case "$OUT" in
  "succeeded "*) echo "docker-switch applied ✓" ;;
  *) echo "docker-switch: $OUT ✗"; box tail -c 6000 /var/lib/panel/journal.jsonl || true; exit 1 ;;
esac

echo "== after the switch"
check "docker-ce is installed" installed docker-ce
check "docker.io is gone" sh -c "! [ \"\$(docker exec $NAME dpkg-query -W -f '\${Status}' docker.io 2>/dev/null)\" = 'install ok installed' ]"
check "Compose is the plugin" box docker compose version
check "keeper runs again" [ "$(box docker inspect -f '{{.State.Running}}' keeper)" = true ]
check "keeper's volume kept its data" [ "$(box docker exec keeper cat /data/stamp)" = "$STAMP" ]
check "the image is still there" sh -c "docker exec $NAME docker image inspect $BUSYBOX >/dev/null"
check "keeper still restarts unless stopped" [ "$(box docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' keeper)" = unless-stopped ]
check "Docker starts at boot" box systemctl is-enabled --quiet docker.service
check "the docker repository is Docker's" box grep -q download.docker.com /etc/apt/sources.list.d/docker.sources
check "the switch is no longer offered" sh -c "! docker exec $NAME python3 /root/setup-api.py state admin docker-switch 2>/dev/null"
check "Docker is still done" [ "$(api state admin docker)" = done ]
echo "docker switch test passed"
