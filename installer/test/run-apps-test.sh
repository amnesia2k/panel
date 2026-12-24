#!/bin/sh
# Apps test (Phase 4): deploy real apps on a real systemd server. A local
# SSH Git server stands in for GitHub, so the "unknown host, confirm its
# fingerprints" path runs too. Covers: deploy key, access test, inspect,
# a PM2 app (deploy, nothing to do, redeploy, a broken commit rolled back,
# .env, restart, logs, webhook), a site in front of it, a Compose app, and
# deleting both.
#
#   BASE=ubuntu:24.04 sh installer/test/run-apps-test.sh dist/release/<v>/panel-<v>-linux-amd64.tar.gz
#
# BASE: debian:12 (default), debian:13, ubuntu:22.04 or ubuntu:24.04, in a
# privileged systemd container built from systemd.Dockerfile.
set -eu

TARBALL="${1:?usage: run-apps-test.sh <release tarball>}"
NAME=panel-apps-test
case "${BASE:-debian:12}" in
  debian:12) BASE=debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75 ;;
  debian:13) BASE=debian:13@sha256:db311a288aef4e4e0a3c2c1de9a948150774c7a16ac449fc117c899faff8902c ;;
  ubuntu:22.04) BASE=ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f ;;
  ubuntu:24.04) BASE=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 ;;
  *) echo "BASE must be debian:12, debian:13, ubuntu:22.04 or ubuntu:24.04" >&2; exit 1 ;;
esac
IMAGE="panel-install-test:$(echo "$BASE" | tr ':/@' '---' | cut -c1-40)"
cd "$(dirname "$0")/../.."

# REUSE=1 (with a container kept by KEEP=1) skips straight to the apps
# stages, to try a fix without installing everything again.
if [ "${REUSE:-0}" != 1 ]; then
docker build -q --build-arg "BASE=$BASE" -f installer/test/systemd.Dockerfile -t "$IMAGE" . >/dev/null
docker rm -fv "$NAME" >/dev/null 2>&1 || true
# Docker inside this container can't put its overlay layers on the
# container's own overlay filesystem, so its storage gets real volumes.
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  -v /var/lib/docker -v /var/lib/containerd --tmpfs /run --tmpfs /run/lock "$IMAGE" >/dev/null
fi
# KEEP=1 leaves the container running for debugging.
[ "${KEEP:-0}" = 1 ] || trap 'docker rm -fv "$NAME" >/dev/null 2>&1 || true' EXIT
box() { docker exec "$NAME" "$@"; }
# boxin: the same, with this script's stdin passed in.
boxin() { docker exec -i "$NAME" "$@"; }
api() { box python3 /root/setup-api.py "$@"; }
check() {
  msg="$1"; shift
  if "$@"; then echo "$msg ✓"; else echo "$msg ✗"; exit 1; fi
}
applied() {
  out=$(api run "$1" "$2" "$3")
  case "$out" in
    "succeeded "*) echo "$2 applied ✓" >&2; echo "${out#succeeded }" ;;
    *) echo "$2: $out ✗" >&2; exit 1 ;;
  esac
}
# json EXPR: reads JSON on stdin, prints the Python expression over it (d).
json() { "${PYTHON:-python3}" -c "import json,sys; d=json.load(sys.stdin); print($1)" | tr -d "\r"; }
# data METHOD PATH [BODY]: an API call that must answer 200; prints its data.
data() {
  out=$(api call admin "$@")
  case "$out" in
    "200 "*) printf "%s\n" "${out#200 }" ;;
    *) echo "$2: $out ✗" >&2; exit 1 ;;
  esac
}
answer() { box curl -s --max-time 5 "$@" || true; }
# commit REPO MESSAGE FILE CONTENT: commits one file in /root/src/REPO and
# pushes it to git's bare repository.
commit() {
  box sh -c "cd /root/src/$1 && printf '%s' \"\$0\" > '$3' && git add -A && git -c user.name=t -c user.email=t@t commit -qm '$2' && git push -q /home/git/$1.git main && chown -R git:git /home/git/$1.git" "$4"
}
newrepo() {
  # root pushes into a repository git owns; Git refuses that without this.
  box git config --global --add safe.directory "/home/git/$1.git"
  box sh -c "git init -q --bare -b main /home/git/$1.git && mkdir -p /root/src/$1 && git -C /root/src/$1 init -q -b main"
}
server() { echo "require('http').createServer((q, s) => s.end('$1 ' + (process.env.GREETING || ''))).listen(process.env.PORT, '127.0.0.1', () => console.log('listening $1'));"; }
if [ "${REUSE:-0}" != 1 ]; then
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

echo "== install, admin account, software"
box gpasswd --delete ops sudo >/dev/null
box bash /root/install.sh --yes --path /p-test --tarball /root/panel.tar.gz --sha256 "$SUM" >/tmp/panel-apps-install.txt
TOKEN=$(box cat /var/lib/panel/claim-token)
check "root logs in with the claim token" [ "$(api login root root root-test-password "$TOKEN")" = 200 ]
api run root admin-user '{"username":"admin1","password":"apps test password"}' >/dev/null
check "admin1 logs in" [ "$(api login admin admin1 'apps test password')" = 200 ]
for r in essentials web-server; do applied admin "$r" '{}' >/dev/null; done
applied admin node '{"user":"admin1"}' >/dev/null
applied admin pm2 '{"user":"admin1"}' >/dev/null
applied admin docker '{}' >/dev/null
applied admin docker-access '{"username":"admin1"}' >/dev/null

echo "== a Git server on this machine"
box sh -c 'apt-get update -q >/dev/null && apt-get install -y -q --no-install-recommends openssh-server >/dev/null'
box sh -c 'systemctl start ssh 2>/dev/null || systemctl start ssh.socket'
box useradd --create-home --shell /usr/bin/git-shell git
box sh -c 'install -d -m 700 -o git -g git /home/git/.ssh && install -m 600 -o git -g git /dev/null /home/git/.ssh/authorized_keys'
newrepo store
box sh -c 'cd /root/src/store && printf "%s" "{\"name\":\"store\",\"version\":\"1.0.0\",\"scripts\":{\"start\":\"node server.js\"}}" > package.json && printf "%s" "{\"name\":\"store\",\"version\":\"1.0.0\",\"lockfileVersion\":3,\"requires\":true,\"packages\":{\"\":{\"name\":\"store\",\"version\":\"1.0.0\"}}}" > package-lock.json'
commit store v1 server.js "$(server v1)"
fi
REPO=git@127.0.0.1:store.git

echo "== Git access"
HOSTKEY=$(data POST /git/host-key "{\"repo\":\"$REPO\",\"user\":\"admin1\"}")
[ "${REUSE:-0}" = 1 ] || check "127.0.0.1 is neither pinned nor trusted yet" [ "$(echo "$HOSTKEY" | json 'd["pinned"] or d["trusted"]')" = False ]
TRUST=$(echo "$HOSTKEY" | json 'json.dumps([k["fingerprint"] for k in d["keys"]])')
check "its keys match sshd's" sh -c "docker exec $NAME sh -c 'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf \$f; done' | grep -qF '$(echo "$TRUST" | json 'd[0]')'"
[ "${REUSE:-0}" = 1 ] || check "a wrong fingerprint is refused" sh -c "! docker exec $NAME python3 /root/setup-api.py call admin POST /git/key '{\"app\":\"store\",\"user\":\"admin1\",\"repo\":\"$REPO\",\"trust\":[\"SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\"]}' | grep -q '^200'"
KEY=$(data POST /git/key "{\"app\":\"store\",\"user\":\"admin1\",\"repo\":\"$REPO\",\"trust\":$TRUST}")
check "the deploy key belongs to admin1, 0600" [ "$(box stat -c '%a %U' /home/admin1/.ssh/panel_store)" = "600 admin1" ]
echo "$KEY" | json 'd["publicKey"]' | boxin sh -c 'cat >> /home/git/.ssh/authorized_keys'
ACCESS=$(data POST /git/access "{\"app\":\"store\",\"user\":\"admin1\",\"repo\":\"$REPO\"}")
check "admin1 can read the repository" [ "$(echo "$ACCESS" | json 'd["ok"] and d["defaultBranch"]')" = main ]
FOUND=$(data POST /apps/inspect "{\"app\":\"store\",\"user\":\"admin1\",\"repo\":\"$REPO\",\"branch\":\"main\"}")
check "inspect finds npm ci and npm start" [ "$(echo "$FOUND" | json 'd["runtime"], d.get("install"), d.get("start")')" = "pm2 npm ci npm start" ]
check "inspect leaves no clone behind" sh -c "! docker exec $NAME sh -c 'ls -d /tmp/tmp.* 2>/dev/null' | grep -q ."

echo "== a PM2 app"
STORE="{\"name\":\"store\",\"user\":\"admin1\",\"repo\":\"$REPO\",\"branch\":\"main\",\"runtime\":\"pm2\",\"install_command\":\"npm ci\",\"start_command\":\"npm start\",\"port\":3100}"
applied admin app "$STORE" >/dev/null
check "it answers v1" [ "$(answer http://127.0.0.1:3100/)" = "v1 " ]
check "its files belong to admin1" [ "$(box stat -c %U /var/www/store/server.js)" = admin1 ]
check "PM2 runs it as admin1" sh -c "docker exec $NAME runuser -u admin1 -- bash -lc '. ~/.nvm/nvm.sh && pm2 jlist' | grep -q '\"name\":\"store\"'"
check "deploying again with no new commit changes nothing" [ "$(api run admin app "$STORE")" = "nothing-to-do -" ]
check "the app list shows it running" [ "$(data GET /apps | json '[a["status"]["running"] for a in d["apps"] if a["settings"]["name"]=="store"]')" = "[True]" ]
check "its logs are readable" sh -c "docker exec $NAME python3 /root/setup-api.py call admin GET '/apps/store/logs?lines=50' | grep -q 'listening v1'"

commit store v2 server.js "$(server v2)"
applied admin app "$STORE" >/dev/null
check "a redeploy answers v2" [ "$(answer http://127.0.0.1:3100/)" = "v2 " ]
V2=$(box git -C /home/git/store.git rev-parse main)
check "the record has the new commit" [ "$(data GET /apps | json '[a["commit"] for a in d["apps"]][0]')" = "$V2" ]

commit store v3-broken server.js "process.exit(1)"
check "a commit that doesn't start is rolled back" [ "$(api run admin app "$STORE" | cut -d' ' -f1)" = rolled-back ]
check "v2 answers again" [ "$(answer http://127.0.0.1:3100/)" = "v2 " ]
check "the record still has v2" [ "$(data GET /apps | json '[a["commit"] for a in d["apps"]][0]')" = "$V2" ]

echo "== .env, restart"
data PUT /apps/store/env '{"envFile":"GREETING=hello\n"}' >/dev/null
check "the .env is admin1's, 0600" [ "$(box stat -c '%a %U' /var/www/store/.env)" = "600 admin1" ]
check "it reads back" [ "$(data GET /apps/store/env | json 'd["content"]')" = "GREETING=hello" ]
data POST /apps/store/control '{"action":"restart"}' >/dev/null
sleep 2
check "a restart loads the .env" [ "$(answer http://127.0.0.1:3100/)" = "v2 hello" ]
check "no .env value in a panel file" sh -c "! docker exec $NAME grep -rqs 'GREETING=hello' /var/lib/panel/journal.jsonl /var/lib/panel/job-logs"

echo "== webhook"
commit store v4 server.js "$(server v4)"
SECRET=$(data POST /apps/store/hook '{"action":"create"}' | json 'd["secret"]')
BODY='{"ref":"refs/heads/main"}'
SIG=$(box sh -c "printf '%s' '$BODY' | openssl dgst -sha256 -hmac '$SECRET' | sed 's/^.* //'")
hook() { box curl -sk -o /dev/null -w '%{http_code}' -X POST https://127.0.0.1:8443/p-test/api/v1/hooks/apps/store \
  -H 'content-type: application/json' -H "X-Hub-Signature-256: sha256=$1" --data "$BODY"; }
check "a wrong signature is refused" [ "$(hook 0000)" = 403 ]
OUT=$(box curl -sk -X POST https://127.0.0.1:8443/p-test/api/v1/hooks/apps/store \
  -H 'content-type: application/json' -H "X-Hub-Signature-256: sha256=$SIG" --data "$BODY")
JOB=$(echo "$OUT" | json 'd["data"]["jobId"]')
check "a signed push deploys" [ "$(api wait admin "$JOB" | cut -d' ' -f1)" = succeeded ]
check "v4 answers, with the .env" [ "$(answer http://127.0.0.1:3100/)" = "v4 hello" ]
check "the deploy was by webhook" sh -c "docker exec $NAME python3 /root/setup-api.py call admin GET /jobs | grep -q '\"user\": \"webhook\"'"

echo "== a site in front of it"
applied admin site '{"domain":"store.test","https":false,"port":3100}' >/dev/null
check "Nginx serves it" [ "$(answer -H 'Host: store.test' http://127.0.0.1/)" = "v4 hello" ]
check "a site for a port nothing listens on is warned about" sh -c "docker exec $NAME python3 /root/setup-api.py plan admin site '{\"domain\":\"other.test\",\"https\":false,\"port\":3999}' | grep -q 'Nothing listens on port 3999'"

echo "== a Compose app"
newrepo web
commit web v1 compose.yaml "$(printf 'services:\n  web:\n    image: nginx:1.27-alpine\n    ports:\n      - "127.0.0.1:8081:80"\n')"
WREPO=git@127.0.0.1:web.git
data POST /git/key "{\"app\":\"web\",\"user\":\"admin1\",\"repo\":\"$WREPO\"}" | json 'd["publicKey"]' | boxin sh -c 'cat >> /home/git/.ssh/authorized_keys'
check "inspect finds Compose and its port" [ "$(data POST /apps/inspect "{\"app\":\"web\",\"user\":\"admin1\",\"repo\":\"$WREPO\",\"branch\":\"main\"}" | json 'd["runtime"], d.get("port")')" = "compose 8081" ]
applied admin app "{\"name\":\"web\",\"user\":\"admin1\",\"repo\":\"$WREPO\",\"branch\":\"main\",\"runtime\":\"compose\",\"port\":8081}" >/dev/null
check "the container answers" sh -c "docker exec $NAME curl -sf http://127.0.0.1:8081/ | grep -q nginx"
check "its port isn't open to the internet" [ "$(data GET /apps | json '[a["status"]["exposed"] for a in d["apps"] if a["settings"]["name"]=="web"]')" = "[[]]" ]

echo "== delete"
applied admin app-remove '{"name":"web","delete_files":true}' >/dev/null
check "web's folder is gone" box test ! -e /var/www/web
check "its containers are gone" sh -c "! docker exec $NAME docker ps --format '{{.Names}}' | grep -q web"
applied admin app-remove '{"name":"store"}' >/dev/null
check "store's files are kept" box test -f /var/www/store/server.js
check "PM2 no longer runs store" sh -c "! docker exec $NAME runuser -u admin1 -- bash -lc '. ~/.nvm/nvm.sh && pm2 jlist' | grep -q '\"name\":\"store\"'"
check "the app list is empty" [ "$(data GET /apps | json 'len(d["apps"])')" = 0 ]

echo "== uninstall"
box panelctl uninstall --yes >/dev/null
check "the panel is gone" box test ! -e /opt/panel
echo "PASS"
