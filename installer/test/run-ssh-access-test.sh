#!/bin/sh
# SSH access test (Phase 8 › 8.1) against a real sshd: add a key through
# the panel, log in with it, then set password login per account and check
# what sshd itself answers (sshd -T -C) for every account and for one the
# panel's file doesn't list. Also checks how a Match block inside an
# included file is scoped on this distribution's OpenSSH, with and without
# a closing `Match all` (PLAN.md 5.10.3).
#
#   BASE=ubuntu:24.04 sh installer/test/run-ssh-access-test.sh dist/release/<v>/panel-<v>-linux-amd64.tar.gz
#
# BASE: debian:12 (default), debian:13, ubuntu:22.04 or ubuntu:24.04, in a
# privileged systemd container built from systemd.Dockerfile.
set -eu

TARBALL="${1:?usage: run-ssh-access-test.sh <release tarball>}"
NAME=panel-ssh-access-test
# Base images pinned by digest, like every other image the project builds on.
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
# applied SESSION RECIPE INPUTS: apply, require success, print the job id.
applied() {
  out=$(api run "$1" "$2" "$3")
  case "$out" in
    "succeeded "*) echo "$2 applied ✓" >&2; echo "${out#succeeded }" ;;
    *) echo "$2: $out ✗" >&2; exit 1 ;;
  esac
}
# The address and host sshd -T -C is asked about, as the helper does
# (reserved for documentation, so no real Match Address rule matches).
CONN="host=panel-check.invalid,addr=203.0.113.1"
# effective USER KEYWORD: what sshd decides for that account.
effective() { box sh -c "mkdir -p /run/sshd && sshd -T -C user=$1,$CONN | sed -n 's/^$2 //p'"; }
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

echo "== install, with sshd and two people's accounts"
box sh -c 'apt-get update -q >/dev/null && apt-get install -y -q --no-install-recommends openssh-server >/dev/null'
check "sshd is installed" box test -x /usr/sbin/sshd
# Ubuntu 24.04 starts sshd from ssh.socket; start it now either way.
box systemctl start ssh
box useradd --create-home --shell /bin/bash deploy
box sh -c 'echo "deploy:deploy-test-password" | chpasswd'
box bash /root/install.sh --yes --path /p-test --tarball /root/panel.tar.gz --sha256 "$SUM" >/tmp/panel-ssh-install.txt
TOKEN=$(box cat /var/lib/panel/claim-token)
check "ops claims the panel" [ "$(api login admin ops ops-test-password "$TOKEN")" = 200 ]
# The server's own setting, before the panel changes anything.
DEFAULT=$(effective nobody-listed passwordauthentication)
X11=$(effective nobody-listed x11forwarding)
echo "server default: passwordauthentication $DEFAULT, x11forwarding $X11"

echo "== a key from ops's computer"
# runuser keeps root's HOME, so every path is spelled out.
box runuser -u ops -- sh -c 'mkdir -p /home/ops/.keys && ssh-keygen -q -t ed25519 -N "" -C ops@laptop -f /home/ops/.keys/laptop'
KEY=$(box cat /home/ops/.keys/laptop.pub)
FP=$(box ssh-keygen -lf /home/ops/.keys/laptop.pub | cut -d' ' -f2)
applied admin ssh-key-add "{\"username\":\"ops\",\"key\":\"$KEY\"}" >/dev/null
check "authorized_keys is 0600, owned by ops" [ "$(box stat -c '%a %U' /home/ops/.ssh/authorized_keys)" = "600 ops" ]
check "~/.ssh is 0700, owned by ops" [ "$(box stat -c '%a %U' /home/ops/.ssh)" = "700 ops" ]
check "the keys list shows the fingerprint ssh-keygen prints, added by Panel" sh -c \
  "docker exec $NAME python3 /root/setup-api.py get admin '/ssh-access/keys?user=ops' | python3 -c \"import json,sys; k=json.load(sys.stdin)['keys']; sys.exit(not (len(k)==1 and k[0]['fingerprint']=='$FP' and k[0]['addedByPanel']))\""
check "ops logs in with the key" box runuser -u ops -- ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new \
  -o PreferredAuthentications=publickey -i /home/ops/.keys/laptop ops@127.0.0.1 true
login_seen() {
  for _ in $(seq 1 10); do
    api get admin "/ssh-access/login-check?user=ops&fingerprint=$(printf %s "$FP" | sed 's/+/%2B/g; s/\//%2F/g')" | grep -q '"found": true' && return 0
    sleep 1
  done
  return 1
}
check "Check my login finds it" login_seen

echo "== password login per account"
applied admin ssh-password-login '{"username":"deploy","mode":"allowed"}' >/dev/null
CLOSE=$(applied admin ssh-password-login '{"username":"ops","mode":"not-allowed"}')
check "the file ends with Match all" sh -c "docker exec $NAME tail -n 1 /etc/ssh/sshd_config.d/99-panel-users.conf | grep -qx 'Match all'"
check "sshd -T: ops may not use a password" [ "$(effective ops passwordauthentication)" = no ]
check "sshd -T: ops may not use keyboard-interactive either" [ "$(effective ops kbdinteractiveauthentication)" = no ]
check "sshd -T: deploy may" [ "$(effective deploy passwordauthentication)" = yes ]
check "sshd -T: an account not listed keeps the server default" [ "$(effective nobody-listed passwordauthentication)" = "$DEFAULT" ]
check "the main file's settings after the Include are untouched" [ "$(effective nobody-listed x11forwarding)" = "$X11" ]
check "ssh.access agrees" sh -c "docker exec $NAME python3 /root/setup-api.py get admin /ssh-access | python3 -c \"import json,sys; a={x['user']: x for x in json.load(sys.stdin)['accounts']}; sys.exit(not (a['ops']['choice']=='not-allowed' and not a['ops']['passwordLogin'] and a['deploy']['passwordLogin']))\""
check "ops still logs in with the key" box runuser -u ops -- ssh -o BatchMode=yes -i /home/ops/.keys/laptop ops@127.0.0.1 true
check "Secure SSH says deploy stays allowed" sh -c "docker exec $NAME python3 /root/setup-api.py plan admin ssh-hardening '{\"block_root\":false,\"disable_passwords\":true}' | grep -q 'stays allowed for deploy'"

echo "== the guards"
check "ops's last key can't go while its password login is off" sh -c \
  "docker exec $NAME python3 /root/setup-api.py plan admin ssh-key-remove '{\"username\":\"ops\",\"fingerprint\":\"$FP\"}' | grep -q 'last key'"
check "deploy, with no key, can't be closed off without confirmation" sh -c \
  "docker exec $NAME python3 /root/setup-api.py plan admin ssh-password-login '{\"username\":\"deploy\",\"mode\":\"not-allowed\"}' | grep -q 'Type deploy to confirm'"
# A key someone added by hand, with a comment line and an option, around ours.
box sh -c 'cp /home/ops/.ssh/authorized_keys /root/ours && runuser -u ops -- ssh-keygen -q -t ed25519 -N "" -C ops@desk -f /home/ops/.keys/desk'
box sh -c '{ echo "# added by hand"; printf "from=\"10.0.0.0/8\" "; cat /home/ops/.keys/desk.pub; } >> /home/ops/.ssh/authorized_keys'
DESK=$(box ssh-keygen -lf /home/ops/.keys/desk.pub | cut -d' ' -f2)
check "a key Panel didn't add needs the name typed" sh -c \
  "docker exec $NAME python3 /root/setup-api.py plan admin ssh-key-remove '{\"username\":\"ops\",\"fingerprint\":\"$DESK\"}' | grep -q 'Type ops'"
applied admin ssh-key-remove "{\"username\":\"ops\",\"fingerprint\":\"$DESK\",\"confirm\":\"ops\"}" >/dev/null
check "only that line went: the rest is byte for byte" sh -c \
  "docker exec $NAME sh -c '{ cat /root/ours; echo \"# added by hand\"; } | cmp -s - /home/ops/.ssh/authorized_keys'"

echo "== undo"
check "undo ops's choice" [ "$(api undo admin "$CLOSE" | cut -d' ' -f1)" = succeeded ]
check "ops is back on the server default" [ "$(effective ops passwordauthentication)" = "$DEFAULT" ]
check "deploy's choice stays" [ "$(effective deploy passwordauthentication)" = yes ]
applied admin ssh-password-login '{"username":"deploy","mode":"default"}' >/dev/null
check "no choice left: the file is gone" box test ! -e /etc/ssh/sshd_config.d/99-panel-users.conf

echo "== how this OpenSSH scopes a Match block in an included file"
# Without Match all: the block is the last thing in the last drop-in, so if
# sshd let it run on, it would take over sshd_config's lines after the
# Include (X11Forwarding, Subsystem...), and sshd -t would reject the
# keywords a Match block can't hold.
box sh -c 'printf "Match User scopetest\n    PasswordAuthentication no\n" > /etc/ssh/sshd_config.d/99-scope-test.conf'
check "without Match all: sshd -t accepts it" box sh -c 'sshd -t'
check "without Match all: the block applies to its user" [ "$(effective scopetest passwordauthentication)" = no ]
check "without Match all: other accounts keep the main file's settings" [ "$(effective nobody-listed x11forwarding)" = "$X11" ]
check "without Match all: and their password setting" [ "$(effective nobody-listed passwordauthentication)" = "$DEFAULT" ]
box sh -c 'printf "Match all\n" >> /etc/ssh/sshd_config.d/99-scope-test.conf'
check "with Match all: sshd -t accepts it" box sh -c 'sshd -t'
check "with Match all: the block applies to its user" [ "$(effective scopetest passwordauthentication)" = no ]
check "with Match all: other accounts keep the main file's settings" [ "$(effective nobody-listed x11forwarding)" = "$X11" ]
box rm /etc/ssh/sshd_config.d/99-scope-test.conf

echo "== uninstall"
box panelctl uninstall --yes >/dev/null
check "the panel is gone" box test ! -e /opt/panel
check "ops's key stays" box grep -q ops@laptop /home/ops/.ssh/authorized_keys
echo "PASS"
