#!/bin/sh
# Files test (Phase 8.3): the file explorer on a real systemd server.
# Covers: browsing as a non-admin (and being told why a folder is closed);
# View as root (password, audited on and off); an upload in chunks, owned
# by the account; editing /etc/nginx with nginx -t putting a broken change
# back; deleting a file with a backup; a download; Panel's own secrets
# staying closed even as root.
#
#   BASE=ubuntu:24.04 sh installer/test/run-files-test.sh dist/release/<v>/panel-<v>-linux-amd64.tar.gz
set -eu

TARBALL="${1:?usage: run-files-test.sh <release tarball>}"
NAME=panel-files-test
case "${BASE:-debian:12}" in
  debian:12) BASE=debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75 ;;
  debian:13) BASE=debian:13@sha256:db311a288aef4e4e0a3c2c1de9a948150774c7a16ac449fc117c899faff8902c ;;
  ubuntu:22.04) BASE=ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f ;;
  ubuntu:24.04) BASE=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 ;;
  *) echo "BASE must be debian:12, debian:13, ubuntu:22.04 or ubuntu:24.04" >&2; exit 1 ;;
esac
IMAGE="panel-install-test:$(echo "$BASE" | tr ':/@' '---' | cut -c1-40)"
cd "$(dirname "$0")/../.."

docker build -q --build-arg "BASE=$BASE" -f installer/test/systemd.Dockerfile -t "$IMAGE" . >/dev/null
docker rm -fv "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --tmpfs /run --tmpfs /run/lock "$IMAGE" >/dev/null
# KEEP=1 leaves the container running for debugging.
[ "${KEEP:-0}" = 1 ] || trap 'docker rm -fv "$NAME" >/dev/null 2>&1 || true' EXIT
box() { docker exec "$NAME" "$@"; }
api() { box python3 /root/setup-api.py "$@"; }
check() {
  msg="$1"; shift
  if "$@"; then echo "$msg ✓"; else echo "$msg ✗"; exit 1; fi
}
applied() {
  out=$(api run "$1" "$2" "$3")
  case "$out" in
    "succeeded "*) echo "$2 applied ✓" >&2 ;;
    *) echo "$2: $out ✗" >&2; exit 1 ;;
  esac
}
# json EXPR: reads JSON on stdin, prints the Python expression over it (d).
json() { "${PYTHON:-python3}" -c "import json,sys; d=json.load(sys.stdin); print($1)" | tr -d "\r"; }
# call NAME METHOD PATH [BODY]: "<status> <data JSON>".
call() { api call "$@"; }
# data NAME METHOD PATH [BODY] EXPR: the expression over the answer's data (d).
data() {
  expr="$1"; shift
  call "$@" | cut -d' ' -f2- | json "$expr"
}
code() { call "$@" | cut -d' ' -f1; }
# say TEXT: prints TEXT as it is. dash's echo (CI's /bin/sh) turns the
# \n escapes inside an answer's JSON into real newlines, which split it.
say() { printf '%s\n' "$1"; }
# job NAME ID: waits for a file job, prints its state.
job() {
  for _ in $(seq 1 60); do
    state=$(data 'd["state"]' "$1" GET "/files/explorer/jobs/$2")
    [ "$state" = running ] || { echo "$state"; return; }
    sleep 1
  done
  echo timeout
}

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

echo "== install, an admin, a viewer, Nginx"
box gpasswd --delete ops sudo >/dev/null
box bash /root/install.sh --yes --path /p-test --tarball /root/panel.tar.gz --sha256 "$SUM" >/tmp/panel-files-install.txt
TOKEN=$(box cat /var/lib/panel/claim-token)
check "root logs in with the claim token" [ "$(api login root root root-test-password "$TOKEN")" = 200 ]
api run root admin-user '{"username":"admin1","password":"files test password"}' >/dev/null
check "admin1 logs in" [ "$(api login admin admin1 'files test password')" = 200 ]
for r in essentials web-server; do applied admin "$r" '{}'; done
box useradd --create-home --shell /bin/bash viewer1
box sh -c 'echo "viewer1:viewer test password" | chpasswd'
check "viewer1 logs in" [ "$(api login viewer viewer1 'viewer test password')" = 200 ]

echo "== browsing as a non-admin"
check "viewer1 lists its home" [ "$(data 'd["as"]' viewer GET '/files/explorer/ls?path=/home/viewer1')" = viewer1 ]
check "/root is closed to viewer1, and the answer says why" \
  [ "$(data 'd["denied"]["path"] + " " + d["denied"]["owner"]' viewer GET '/files/explorer/ls?path=/root')" = "/root root" ]
check "/etc/shadow can't be read by viewer1" [ "$(data '"denied" in d' viewer GET '/files/explorer/content?path=/etc/shadow')" = True ]
check "/etc/hostname can" [ "$(data 'd["content"].strip() != ""' viewer GET '/files/explorer/content?path=/etc/hostname')" = True ]
check "a viewer can't create files" [ "$(code viewer POST /files/explorer/make '{"path":"/home/viewer1/x","kind":"file"}')" = 403 ]
check "nor switch on View as root" [ "$(code viewer POST /files/explorer/root)" = 403 ]

echo "== View as root"
check "root mode is refused while it is off" [ "$(code admin GET '/files/explorer/ls?path=/root&mode=root')" = 403 ]
check "switching it on (with the password)" [ "$(data 'd["on"]' admin POST /files/explorer/root)" = True ]
check "/root opens as root" [ "$(data '"denied" not in d and d["as"] == "root"' admin GET '/files/explorer/ls?path=/root&mode=root')" = True ]
check "switching it on is in the audit log" box grep -q '"files.rootOn"' /var/lib/panel/audit.log
check "Panel's 2FA folder stays closed, even as root" [ "$(code admin GET '/files/explorer/ls?path=/var/lib/panel/totp&mode=root')" = 403 ]
check "switching it off" [ "$(data 'd["on"]' admin DELETE /files/explorer/root)" = False ]
check "and that is in the audit log too" box grep -q '"files.rootOff"' /var/lib/panel/audit.log

echo "== an upload in chunks"
# "hello panel\n" in two chunks of the helper's size would need 1 MiB; one is enough here.
UP=$(data 'd["uploadId"]' admin POST /files/explorer/uploads '{"dir":"/home/admin1","name":"up/hello.txt","size":12}')
check "the chunk arrives" [ "$(code admin PUT "/files/explorer/uploads/$UP/chunks/0" '{"data":"aGVsbG8gcGFuZWwK"}')" = 200 ]
J=$(data 'd["jobId"]' admin POST "/files/explorer/uploads/$UP/finish")
check "it is put in place" [ "$(job admin "$J")" = succeeded ]
check "with its content" [ "$(box cat /home/admin1/up/hello.txt)" = "hello panel" ]
check "owned by admin1, not root" [ "$(box stat -c %U /home/admin1/up/hello.txt)" = admin1 ]
check "the staging folder is empty again" [ "$(box sh -c 'ls -A /var/lib/panel/uploads | wc -l')" = 0 ]
check "uploading over it asks first" [ "$(code admin POST /files/explorer/uploads '{"dir":"/home/admin1","name":"up/hello.txt","size":1}')" = 409 ]

echo "== a download"
D=$(data 'd["downloadId"]' admin POST /files/explorer/downloads '{"path":"/home/admin1/up/hello.txt"}')
check "the file comes back as it is" [ "$(api raw admin "/files/explorer/downloads/$D")" = "hello panel" ]
D=$(data 'd["downloadId"]' admin POST /files/explorer/downloads '{"path":"/home/admin1/up","format":"tar.gz"}')
api raw admin "/files/explorer/downloads/$D" >/tmp/panel-files-up.tar.gz
check "a folder comes back as .tar.gz" sh -c 'tar -tzf /tmp/panel-files-up.tar.gz | grep -q "up/hello.txt"'

echo "== editing /etc/nginx, checked with nginx -t"
data 'd["on"]' admin POST /files/explorer/root >/dev/null
CONF=/etc/nginx/nginx.conf
SHA=$(data 'd["sha256"]' admin GET "/files/explorer/content?path=$CONF&mode=root")
BEFORE=$(box sha256sum "$CONF" | cut -d' ' -f1)
check "the helper's version is the file's" [ "$SHA" = "$BEFORE" ]
BROKEN=$(box cat "$CONF" | "${PYTHON:-python3}" -c 'import json,sys; print(json.dumps({"path":"/etc/nginx/nginx.conf","mode":"root","fileContent":sys.stdin.read()+"\nthis is not nginx;\n","baseSha256":sys.argv[1]}))' "$SHA")
check "a change that breaks nginx -t is refused" [ "$(code admin PUT /files/explorer/content "$BROKEN")" = 409 ]
check "and the file is put back as it was" [ "$(box sha256sum "$CONF" | cut -d' ' -f1)" = "$BEFORE" ]
check "Nginx's configuration is still valid" box nginx -t -q
GOOD=$(box cat "$CONF" | "${PYTHON:-python3}" -c 'import json,sys; print(json.dumps({"path":"/etc/nginx/nginx.conf","mode":"root","fileContent":sys.stdin.read()+"\n# edited by the files test\n","baseSha256":sys.argv[1]}))' "$SHA")
SAVED=$(call admin PUT /files/explorer/content "$GOOD")
check "a good change is saved" [ "$(say "$SAVED" | cut -d' ' -f1)" = 200 ]
check "after nginx -t passed" [ "$(say "$SAVED" | cut -d' ' -f2- | json 'd["check"]')" = "nginx -t" ]
BACKUP=$(say "$SAVED" | cut -d' ' -f2- | json 'd["backup"]')
check "the old version is kept, root-only" [ "$(box stat -c '%a %U' "$BACKUP")" = "600 root" ]
check "and is the old file" [ "$(box sha256sum "$BACKUP" | cut -d' ' -f1)" = "$BEFORE" ]
check "saving is in the audit log" box grep -q '"files.save"' /var/lib/panel/audit.log
data 'd["on"]' admin DELETE /files/explorer/root >/dev/null

echo "== deleting a file keeps a backup"
check "a new file" [ "$(code admin POST /files/explorer/make '{"path":"/home/admin1/old.txt","kind":"file"}')" = 201 ]
SHA=$(data 'd["sha256"]' admin GET '/files/explorer/content?path=/home/admin1/old.txt')
call admin PUT /files/explorer/content "{\"path\":\"/home/admin1/old.txt\",\"fileContent\":\"keep me\",\"baseSha256\":\"$SHA\"}" >/dev/null
REMOVED=$(call admin POST /files/explorer/remove '{"path":"/home/admin1/old.txt"}')
check "it is deleted (with the password)" [ "$(say "$REMOVED" | cut -d' ' -f1)" = 200 ]
check "it is gone" box test ! -e /home/admin1/old.txt
BACKUP=$(say "$REMOVED" | cut -d' ' -f2- | json 'd["backup"]')
check "and its backup holds it" [ "$(box cat "$BACKUP")" = "keep me" ]
check "a non-empty folder needs its name typed" [ "$(code admin POST /files/explorer/remove '{"path":"/home/admin1/up"}')" = 400 ]
R=$(data 'd["jobId"]' admin POST /files/explorer/remove '{"path":"/home/admin1/up","confirm":"up"}')
check "with it, the folder goes" [ "$(job admin "$R")" = succeeded ]
check "Panel's own files are never deleted" [ "$(code admin POST /files/explorer/remove '{"path":"/var/lib/panel/audit.log"}')" = 403 ]

echo "== uninstall"
box panelctl uninstall --yes >/dev/null
check "the panel is gone, its upload staging with it" box test ! -e /var/lib/panel
echo "PASS"
