#!/bin/sh
# Server setup test (Phase 3's exit check): on a server whose only admin is
# root, install the panel (setup mode), create the admin account as root,
# then, as that account, apply every recipe that can run in a container and
# check each one ends up done. Undo two jobs, then uninstall.
#
#   BASE=ubuntu:24.04 sh installer/test/run-setup-test.sh dist/release/<v>/panel-<v>-linux-amd64.tar.gz
#
# BASE: debian:12 (default), debian:13, ubuntu:22.04 or ubuntu:24.04, in a
# privileged systemd container built from systemd.Dockerfile. Not run on a
# VM: it changes the firewall, users and SSH settings.
#
# Left out, because a container can't show them working: hostname (Docker
# owns /etc/hostname and /etc/hosts), swap (it would turn swap on for the
# host) and applying ssh-hardening (its plan and guards are checked, before
# sshd exists). sshd is installed late, only for the ssh-port checks.
set -eu

TARBALL="${1:?usage: run-setup-test.sh <release tarball>}"
NAME=panel-setup-test
# Base images pinned by digest, like every other image the project builds on.
DISTRO="${BASE:-debian:12}"
case "$DISTRO" in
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
# Docker inside this container can't put its overlay layers on the
# container's own overlay filesystem (an image with whiteout files, like
# postgres for database-container, fails to unpack), so its storage gets
# real volumes, removed with the container (-v).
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
# applied SESSION RECIPE INPUTS: apply, require success, print the job id.
applied() {
  out=$(api run "$1" "$2" "$3")
  case "$out" in
    "succeeded "*) echo "$2 applied ✓" >&2; echo "${out#succeeded }" ;;
    *) echo "$2: $out ✗" >&2; exit 1 ;;
  esac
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

echo "== install on a server whose only admin is root"
box gpasswd --delete ops sudo >/dev/null
box bash /root/install.sh --yes --path /p-test --tarball /root/panel.tar.gz --sha256 "$SUM" >/tmp/panel-setup-install.txt
check "setup mode is on" box test -f /var/lib/panel/setup-mode
# Setup mode limits root only where root login is off (installs from before
# Phase 8.2 kept allow_root = false); this test is about those limits.
box panelctl allow-root off >/dev/null
for _ in $(seq 1 60); do
  case "$(box curl -sk https://127.0.0.1:8443/p-test/api/v1/health 2>/dev/null || true)" in *'"reachable":true'*) break ;; esac
  sleep 0.5
done
TOKEN=$(box cat /var/lib/panel/claim-token)

echo "== root creates the admin account"
check "root logs in with the claim token" [ "$(api login root root root-test-password "$TOKEN")" = 200 ]
check "root can't apply other recipes" [ "$(api run root essentials '{}')" = "refused-403 -" ]
# A well-formed ed25519 public key (32 zero-ish bytes), enough for the format checks.
KEY="ssh-ed25519 $(python3 -c 'import base64,struct;k=b"ssh-ed25519";print(base64.b64encode(struct.pack(">I",len(k))+k+struct.pack(">I",32)+bytes(range(32))).decode())') setup-test"
OUT=$(api run root admin-user "{\"username\":\"admin1\",\"password\":\"setup test password\",\"ssh_key\":\"$KEY\"}")
check "root is logged out when the account exists" [ "${OUT%% *}" = logged-out ]
check "setup mode has ended" sh -c "docker exec $NAME python3 /root/setup-api.py status x | grep -q '\"setupMode\": false'"
check "root is logged out" sh -c "! docker exec $NAME python3 /root/setup-api.py state root admin-user 2>/dev/null"
check "admin1 is in sudo" sh -c "docker exec $NAME id -nG admin1 | grep -qw sudo"
check "admin1's key is in place, 0600" [ "$(box stat -c '%a %U' /home/admin1/.ssh/authorized_keys)" = "600 admin1" ]
check "the password is in no panel file" sh -c "! docker exec $NAME grep -rqs 'setup test password' /var/lib/panel"
check "admin1 logs in" [ "$(api login admin admin1 'setup test password')" = 200 ]
check "the admin-user job succeeded" [ "$(api job admin "${OUT#* }")" = succeeded ]
check "root is refused now" [ "$(api login root root root-test-password "$TOKEN")" = 403 ]

echo "== admin1 sets the server up"
applied admin system-upgrade '{}' >/dev/null
applied admin timezone '{"timezone":"Africa/Lagos"}' >/dev/null
applied admin essentials '{}' >/dev/null
applied admin unattended-upgrades '{}' >/dev/null
FAIL2BAN=$(applied admin fail2ban '{}')
FIREWALL=$(applied admin firewall '{}')
applied admin web-server '{}' >/dev/null
applied admin build-tools '{}' >/dev/null
applied admin python '{}' >/dev/null
applied admin docker '{}' >/dev/null
applied admin docker-access '{"username":"admin1"}' >/dev/null
for r in admin-user timezone essentials unattended-upgrades fail2ban firewall web-server build-tools python docker docker-access; do
  check "$r is done" [ "$(api state admin "$r")" = done ]
done
# timedatectl writes a relative link (../usr/share/zoneinfo/...).
check "the timezone is set" sh -c "docker exec $NAME readlink /etc/localtime | grep -q 'zoneinfo/Africa/Lagos\$'"
check "the firewall is on" sh -c "docker exec $NAME ufw status | grep -q 'Status: active'"
check "the panel still answers through it" [ "$(api login admin admin1 'setup test password')" = 200 ]
check "fail2ban runs" box systemctl is-active --quiet fail2ban
check "Docker runs, with log limits" sh -c "docker exec $NAME docker info --format '{{.LoggingDriver}}' | grep -qx local"
check "the docker repository is Docker's" box grep -q download.docker.com /etc/apt/sources.list.d/docker.sources
check "SSH hardening can block root now" sh -c "docker exec $NAME python3 /root/setup-api.py plan admin ssh-hardening '{}' | grep -q 10-panel-root.conf"
check "turning passwords off waits for a key login" sh -c "docker exec $NAME python3 /root/setup-api.py plan admin ssh-hardening '{\"disable_passwords\":true}' | grep -q 'logged in over SSH with a key'"

echo "== undo"
check "undo the firewall" [ "$(api undo admin "$FIREWALL" | cut -d' ' -f1)" = succeeded ]
check "the firewall is off again" sh -c "docker exec $NAME ufw status | grep -q 'Status: inactive'"
check "undo fail2ban" [ "$(api undo admin "$FAIL2BAN" | cut -d' ' -f1)" = succeeded ]
check "fail2ban is removed" sh -c "! docker exec $NAME dpkg-query -W -f '\${Status}' fail2ban 2>/dev/null | grep -q 'install ok installed'"

echo "== one tool at a time"
applied admin tool '{"tool":"tree"}' >/dev/null
check "tree is installed" box test -x /usr/bin/tree
check "Tools says tree came from apt" sh -c "docker exec $NAME python3 /root/setup-api.py get admin /tools | python3 -c \"import json,sys; t={x['id']: x for x in json.load(sys.stdin)['tools']}; sys.exit(t['tree']['source'] != 'apt')\""
TREE_REMOVED=$(applied admin tool-remove '{"tool":"tree"}')
check "tree is removed" sh -c "! docker exec $NAME test -e /usr/bin/tree"
check "undo the removal" [ "$(api undo admin "$TREE_REMOVED" | cut -d' ' -f1)" = succeeded ]
check "tree is back" box test -x /usr/bin/tree
GIT_SET=$(applied admin git-config '{"user":"admin1","name":"Admin One","email":"admin1@example.com"}')
check "git knows admin1's email" [ "$(box runuser -u admin1 -- git config --global user.email)" = admin1@example.com ]
check "undo the git settings" [ "$(api undo admin "$GIT_SET" | cut -d' ' -f1)" = succeeded ]
check "admin1's git email is unset again" sh -c "! docker exec $NAME runuser -u admin1 -- git config --global user.email"
applied admin tmux-config '{"user":"admin1"}' >/dev/null
check "admin1 owns ~/.tmux.conf" [ "$(box stat -c '%U' /home/admin1/.tmux.conf)" = admin1 ]

echo "== software, databases, SSH port"
# After the firewall undo, so the new SSH port's rule isn't drift there.
applied admin node '{"user":"admin1"}' >/dev/null
check "Node.js runs for admin1" sh -c "docker exec $NAME runuser -u admin1 -- bash -c '. ~/.nvm/nvm.sh && node --version' | grep -q '^v26\\.'"
applied admin pm2 '{"user":"admin1"}' >/dev/null
check "PM2 starts at boot as admin1" box systemctl is-active --quiet pm2-admin1.service
check "PM2's daemon runs as admin1" box pgrep -u admin1 -f PM2
applied admin go '{}' >/dev/null
check "Go is installed" sh -c "docker exec $NAME /usr/local/go/bin/go version | grep -q go1.27.5"
applied admin postgresql '{}' >/dev/null
applied admin postgres-database '{"database":"shop","user":"shop","password":"db test password 1"}' >/dev/null
check "the PostgreSQL account logs in over TCP" sh -c "docker exec -e PGPASSWORD='db test password 1' $NAME psql -h 127.0.0.1 -U shop -d shop -tAc 'select 1' | grep -qx 1"
applied admin mariadb '{}' >/dev/null
applied admin mariadb-database '{"database":"shop","user":"shop","password":"db test password 2"}' >/dev/null
check "the MariaDB account logs in" sh -c "docker exec $NAME mariadb -ushop '-pdb test password 2' shop -NBe 'select 1' | grep -qx 1"
# The test image already runs redis-server (the "server in use" fixture), so
# nothing-to-do is the right answer there; a bare image installs it.
case "$(api run admin redis '{}')" in
  succeeded*|nothing-to-do*) echo "redis applied or already there ✓" ;;
  *) echo "redis ✗"; exit 1 ;;
esac
check "Redis answers" sh -c "docker exec $NAME redis-cli ping | grep -qx PONG"
for r in node pm2 go postgresql postgres-database mariadb mariadb-database redis; do
  check "$r is done" [ "$(api state admin "$r")" = done ]
done
# Phase 7.2: the other engines. MySQL and Valkey can't sit next to the
# MariaDB and Redis above, so only their refusals are checked here.
applied admin sqlite '{}' >/dev/null
check "sqlite3 is installed" box test -x /usr/bin/sqlite3
applied admin memcached '{"memory":32}' >/dev/null
check "Memcached uses the size given" sh -c "docker exec $NAME pgrep -a memcached | grep -q -- '-m 32 '"
check "Memcached only listens here" sh -c "docker exec $NAME ss -ltn | grep ':11211 ' | grep -q '127.0.0.1:11211'"
REDISUSER=$(applied admin redis-user '{"user":"shop","password":"db test password 3"}')
check "the Redis account works on its own keys" sh -c "docker exec $NAME redis-cli --user shop --pass 'db test password 3' --no-auth-warning set shop:a 1 | grep -qx OK"
check "and nowhere else" sh -c "docker exec $NAME redis-cli --user shop --pass 'db test password 3' --no-auth-warning set other 1 | grep -q NOPERM"
check "undo the Redis account" [ "$(api undo admin "$REDISUSER" | cut -d' ' -f1)" = succeeded ]
check "the Redis account is gone" sh -c "! docker exec $NAME redis-cli ACL LIST | grep -q 'user shop '"
blocked() { docker exec "$NAME" python3 /root/setup-api.py plan admin "$1" '{}' | python3 -c 'import json,sys; sys.exit(not json.load(sys.stdin).get("blocked"))'; }
check "Valkey next to Redis is refused" blocked valkey
check "MySQL next to MariaDB is refused" blocked mysql
applied admin mongodb '{"admin_user":"admin","admin_password":"db test password 4"}' >/dev/null
# Ping needs no login; reading the accounts does, now that --auth is on.
mongo_login_required() {
  for _ in $(seq 1 30); do
    out=$(docker exec "$NAME" mongosh --quiet --norc --eval 'db.getSiblingDB("admin").getUsers()' mongodb://127.0.0.1:27017/admin 2>&1 || true)
    # The wording depends on the server and shell versions.
    case "$out" in *"requires authentication"*|*Unauthorized*|*"not authorized"*) return 0 ;; *ECONNREFUSED*) sleep 1 ;; *) break ;; esac
  done
  echo "$out" >&2; box systemctl cat mongod.service >&2 || true; box pgrep -a mongod >&2 || true
  return 1
}
check "MongoDB asks for a login" mongo_login_required
check "the MongoDB admin account logs in" sh -c "docker exec $NAME mongosh --quiet --norc 'mongodb://admin:db%20test%20password%204@127.0.0.1:27017/admin' --eval 'db.runCommand({connectionStatus: 1}).authInfo.authenticatedUsers.length' | grep -qx 1"
applied admin mongodb-database '{"database":"shop","user":"shop","password":"db test password 5","admin_user":"admin","admin_password":"db test password 4"}' >/dev/null
check "the MongoDB account writes to its database" sh -c "docker exec $NAME mongosh --quiet --norc 'mongodb://shop:db%20test%20password%205@127.0.0.1:27017/shop' --eval 'db.t.insertOne({a: 1}).acknowledged' | grep -qx true"
for r in sqlite memcached mongodb; do
  check "$r is done" [ "$(api state admin "$r")" = done ]
done

echo "== databases from vendor repositories (7.5)"
# status URL [USER PASSWORD [JSON BODY]]: the HTTP status from inside the
# box. TLS isn't verified: Elasticsearch and OpenSearch use their own
# certificates on 127.0.0.1.
status() {
  docker exec "$NAME" python3 -c '
import base64, json, ssl, sys, urllib.request, urllib.error
url, rest = sys.argv[1], sys.argv[2:]
req = urllib.request.Request(url, data=rest[2].encode() if len(rest) > 2 else None)
if len(rest) > 2: req.add_header("Content-Type", "application/json")
if rest: req.add_header("Authorization", "Basic " + base64.b64encode(f"{rest[0]}:{rest[1]}".encode()).decode())
try: print(urllib.request.urlopen(req, timeout=20, context=ssl._create_unverified_context()).status)
except urllib.error.HTTPError as e: print(e.code)
except Exception: print(0)
' "$@"
}
# The status once the engine has settled. Elasticsearch and OpenSearch
# listen before their security layer is ready and answer 503 ("security
# not initialized") or drop the connection meanwhile, so retry those for up
# to two minutes. Prints what it got, so a failing check shows the code.
settled_status() {
  for _ in $(seq 1 60); do
    code=$(status "$@")
    case "$code" in 0|503) sleep 2 ;; *) break ;; esac
  done
  echo "  $1${2:+ as $2}: HTTP $code" >&2
  echo "$code"
}
# Listens on PORT, and only on loopback. Java engines (Elasticsearch,
# OpenSearch, Neo4j) open dual-stack sockets, which ss shows as
# [::ffff:127.0.0.1]; "localhost" can also bring [::1]. A port that isn't
# open yet gets 30 s (Neo4j opens Bolt after its HTTP port).
local_only() {
  for _ in $(seq 1 30); do
    out=$(docker exec "$NAME" ss -ltnH "sport = :$1")
    [ -n "$out" ] && break
    sleep 1
  done
  if [ -n "$out" ] && ! echo "$out" | awk '{print $4}' | grep -qvE '^(127\.0\.0\.1|\[::ffff:127\.0\.0\.1\]|\[::1\]):'; then
    return 0
  fi
  echo "port $1: ${out:-nothing listening}" >&2
  return 1
}
planned() { docker exec "$NAME" python3 /root/setup-api.py plan admin "$1" "{\"admin_password\":\"Vendor-test-pw-7\"}" | python3 -c 'import json,sys; p=json.load(sys.stdin); sys.exit(bool(p.get("blocked") or p.get("inputErrors")))'; }
refused_with() { docker exec "$NAME" python3 /root/setup-api.py plan admin "$1" "{\"admin_password\":\"Vendor-test-pw-7\"}" | python3 -c 'import json,sys; sys.exit(sys.argv[1] not in (json.load(sys.stdin).get("blocked") or ""))' "$2"; }
# Every distro plans all six; the heavy ones install on one distro each so
# no single job downloads them all (Elasticsearch and OpenSearch also both
# want port 9200).
for r in clickhouse elasticsearch opensearch couchdb influxdb; do
  check "$r plans on $DISTRO" planned "$r"
done
# Neo4j's built-in signing key runs out at the end of 2026; from then the
# recipe refuses until the panel ships the renewed key.
NEO4J_KEY_VALID=$([ "$(date -u +%Y)" -lt 2027 ] && echo 1 || echo 0)
if [ "$NEO4J_KEY_VALID" = 0 ]; then
  check "Neo4j is refused while its key has expired" refused_with neo4j "expired"
elif [ "$DISTRO" = debian:12 ]; then
  check "Neo4j on Debian 12 is refused for its Java" refused_with neo4j "Java 21"
else
  check "neo4j plans on $DISTRO" planned neo4j
fi
applied admin couchdb '{"admin_password":"Vendor-test-pw-7"}' >/dev/null
check "CouchDB only listens here" local_only 5984
check "CouchDB asks for a login" [ "$(status http://127.0.0.1:5984/_all_dbs)" = 401 ]
check "CouchDB's admin logs in" [ "$(status http://127.0.0.1:5984/_all_dbs admin Vendor-test-pw-7)" = 200 ]
applied admin influxdb '{"admin_password":"Vendor-test-pw-7"}' >/dev/null
check "InfluxDB only listens here" local_only 8086
check "InfluxDB asks for a login" [ "$(status http://127.0.0.1:8086/api/v2/buckets)" = 401 ]
check "InfluxDB's admin signs in" [ "$(status http://127.0.0.1:8086/api/v2/signin admin Vendor-test-pw-7 '{}')" = 204 ]
VENDOR="couchdb influxdb"
case "$DISTRO" in
  debian:12)
    applied admin elasticsearch '{"admin_password":"Vendor-test-pw-7"}' >/dev/null
    check "Elasticsearch only listens here" local_only 9200
    check "Elasticsearch asks for a login" [ "$(settled_status https://127.0.0.1:9200/)" = 401 ]
    check "Elasticsearch's elastic account logs in" [ "$(settled_status https://127.0.0.1:9200/ elastic Vendor-test-pw-7)" = 200 ]
    VENDOR="$VENDOR elasticsearch" ;;
  ubuntu:24.04)
    applied admin opensearch '{"admin_password":"Vendor-test-pw-7"}' >/dev/null
    check "OpenSearch only listens here" local_only 9200
    check "OpenSearch asks for a login" [ "$(settled_status https://127.0.0.1:9200/)" = 401 ]
    check "OpenSearch's admin logs in" [ "$(settled_status https://127.0.0.1:9200/ admin Vendor-test-pw-7)" = 200 ]
    VENDOR="$VENDOR opensearch" ;;
  debian:13)
    applied admin clickhouse '{"admin_password":"Vendor-test-pw-7"}' >/dev/null
    check "ClickHouse only listens here" local_only 8123
    # With no login, ClickHouse tries the default account without a password.
    check "ClickHouse asks for a password" [ "$(status 'http://127.0.0.1:8123/?query=SELECT%201')" != 200 ]
    check "ClickHouse's default account logs in" [ "$(status 'http://127.0.0.1:8123/?query=SELECT%201' default Vendor-test-pw-7)" = 200 ]
    VENDOR="$VENDOR clickhouse" ;;
  ubuntu:22.04)
    if [ "$NEO4J_KEY_VALID" = 1 ]; then
      applied admin neo4j '{"admin_password":"Vendor-test-pw-7"}' >/dev/null
      check "Neo4j only listens here" local_only 7687
      check "Neo4j refuses its old password" [ "$(status http://127.0.0.1:7474/db/system/tx/commit neo4j neo4j '{"statements":[]}')" = 401 ]
      check "Neo4j's new password works" [ "$(status http://127.0.0.1:7474/db/system/tx/commit neo4j Vendor-test-pw-7 '{"statements":[]}')" = 200 ]
      VENDOR="$VENDOR neo4j"
    fi ;;
esac
for r in $VENDOR; do
  check "$r is done" [ "$(api state admin "$r")" = done ]
done

echo "== a database in a container (7.4)"
# Docker runs inside this box (the docker recipe above), so the recipe
# really starts its container here. PostgreSQL 17 because it is small and
# psql is already here; the packaged PostgreSQL has 5432, so port 0 must
# pick 5433. The password has no spaces: .env can't hold them.
CONTAINER_PW=Container-test-pw-8
check "database-container plans on $DISTRO" sh -c "docker exec $NAME python3 /root/setup-api.py plan admin database-container '{\"image\":\"postgres:17\",\"name\":\"shop-pg\",\"port\":0,\"password\":\"$CONTAINER_PW\"}' | python3 -c 'import json,sys; p=json.load(sys.stdin); sys.exit(bool(p.get(\"blocked\") or p.get(\"inputErrors\")) or \"port 5433 on 127.0.0.1 only\" not in json.dumps(p))'"
applied admin database-container "{\"image\":\"postgres:17\",\"name\":\"shop-pg\",\"port\":0,\"password\":\"$CONTAINER_PW\"}" >/dev/null
check "the container's folder is root's alone" [ "$(box stat -c '%a %U' /srv/panel-databases/shop-pg)" = "700 root" ]
check "its .env is 0600" [ "$(box stat -c '%a %U' /srv/panel-databases/shop-pg/.env)" = "600 root" ]
check "compose.yaml holds no password" sh -c "! docker exec $NAME grep -q '$CONTAINER_PW' /srv/panel-databases/shop-pg/compose.yaml"
check "the container only listens here" local_only 5433
# Compose's --wait returns once the container runs; PostgreSQL's first
# start (initdb) takes a few more seconds before it takes logins.
container_login() {
  for _ in $(seq 1 60); do
    out=$(docker exec -e PGPASSWORD="$1" "$NAME" psql -h 127.0.0.1 -p 5433 -U postgres -tAc 'select 1' 2>&1 || true)
    case "$out" in 1) return 0 ;; *"authentication failed"*) echo "$out" >&2; return 1 ;; esac
    sleep 1
  done
  echo "$out" >&2
  return 1
}
check "the container's admin logs in" container_login "$CONTAINER_PW"
check "a wrong password is refused" sh -c "! docker exec -e PGPASSWORD=wrong-pw $NAME psql -h 127.0.0.1 -p 5433 -U postgres -tAc 'select 1' >/dev/null 2>&1"
applied admin database-container-remove '{"name":"shop-pg","confirm_name":"shop-pg"}' >/dev/null
check "the container is gone" sh -c "[ -z \"\$(docker exec $NAME docker ps -aq --filter label=com.docker.compose.project=panel-db-shop-pg)\" ]"
check "its data volume is gone (the name was typed)" sh -c "! docker exec $NAME docker volume inspect panel-db-shop-pg_data >/dev/null 2>&1"
check "its folder is gone" box test ! -e /srv/panel-databases/shop-pg
check "no container password in a panel file" sh -c "! docker exec $NAME grep -rqs '$CONTAINER_PW' /var/lib/panel"
check "no vendor database password in a panel file" sh -c "! docker exec $NAME grep -rqs 'Vendor-test-pw-7' /var/lib/panel"
check "no database password in a panel file" sh -c "! docker exec $NAME grep -rqs 'db test password' /var/lib/panel"
# The fixture has no sshd; a real server always does. Installing it here
# also covers Ubuntu 24.04's socket-activated sshd (ssh.socket).
box sh -c 'apt-get update -q >/dev/null && apt-get install -y -q --no-install-recommends openssh-server >/dev/null'
check "sshd is installed" box test -x /usr/sbin/sshd
SSHPORT=$(applied admin ssh-port '{"port":2222}')
check "sshd listens on 22 and 2222" sh -c "docker exec $NAME sshd -T | grep -c '^port \\(22\\|2222\\)\$' | grep -qx 2"
check "closing 22 waits for a login on 2222" sh -c "docker exec $NAME python3 /root/setup-api.py plan admin ssh-port '{\"port\":2222,\"close_old\":true}' | grep -q 'Nobody has connected'"
check "undo the SSH port" [ "$(api undo admin "$SSHPORT" | cut -d' ' -f1)" = succeeded ]
check "sshd is back on 22 only" sh -c "docker exec $NAME sshd -T | grep '^port ' | grep -qx 'port 22'"
check "the dashboard reads SSH activity" sh -c "docker exec $NAME python3 /root/setup-api.py get admin /security/ssh | grep -q '\"fail2ban\"'"
check "the dashboard knows about restarts" sh -c "docker exec $NAME python3 /root/setup-api.py get admin /system/info | grep -q '\"rebootRequired\"'"

echo "== uninstall"
box panelctl uninstall --yes >/dev/null
check "the panel is gone" box test ! -e /opt/panel
check "admin1 stays" box id admin1
echo "PASS"
