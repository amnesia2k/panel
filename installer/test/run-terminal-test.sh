#!/bin/sh
# Browser terminal test (Phase 8.4) on a real systemd server: the account's
# own login shell on a pty, in its own unit with a PAM session. Covers: bash
# and zsh with Oh My Zsh as login shells (argv[0] "-bash"/"-zsh"), starting
# in /, the environment built from scratch, nvim opening as the default
# editor (the alternate screen), resizing, `who` (and loginctl with
# XDG_RUNTIME_DIR where logind runs), a closed terminal leaving none of its
# session's processes, the API's WebSocket, and a root shell that needs the
# password again once the login is more than 5 minutes old.
#
#   BASE=ubuntu:24.04 sh installer/test/run-terminal-test.sh dist/release/<v>/panel-<v>-linux-amd64.tar.gz
#
# Most checks drive the helper's socket directly (terminal-drive.py socket),
# the way the API does; the WebSocket and re-auth checks go through the API.
set -eu

TARBALL="${1:?usage: run-terminal-test.sh <release tarball>}"
NAME=panel-terminal-test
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
drive() { box python3 /root/terminal-drive.py "$@"; }
# diagnose [TRANSCRIPT]: on a failure, what CI needs to see why: the
# terminal's own output (with the helper's closing line), the helper's
# audit of terminal starts and ends, and the journals of the helper and the
# terminals' units (systemd-run and PAM complain there).
diagnose() {
  if [ -n "${1:-}" ] && [ -f "$1" ]; then echo "-- transcript $1"; cat -v "$1"; echo; fi
  echo "-- terminal audit"; box sh -c 'grep -a "terminal\." /var/lib/panel/audit.log | tail -n 20' || true
  echo "-- panel-helper journal"; box journalctl -u panel-helper.service --no-pager -n 60 || true
  echo "-- terminal units"; box sh -c 'journalctl --no-pager -n 120 -u "panel-term-*"; systemctl list-units --all --no-legend "panel-term-*"' || true
  echo "-- PAM and logind"; box sh -c 'journalctl --no-pager -n 40 -t systemd-logind -t panel-terminal; tail -n 20 /var/log/auth.log 2>/dev/null' || true
}
check() {
  msg="$1"; shift
  if "$@"; then echo "$msg ✓"; else echo "$msg ✗"; diagnose "${T:-}"; exit 1; fi
}
# transcript FILE ARGS...: drive ARGS, keeping the output in FILE; a failed
# drive shows it (it is redirected, so CI would see only the last line).
transcript() {
  file="$1"; shift
  if ! drive "$@" >"$file"; then echo "the terminal drive failed ✗"; diagnose "$file"; exit 1; fi
}
applied() {
  out=$(api run "$1" "$2" "$3")
  case "$out" in
    "succeeded "*) echo "$2 applied ✓" >&2 ;;
    *) echo "$2: $out ✗" >&2; exit 1 ;;
  esac
}
# has FILE TEXT: the transcript holds TEXT; lacks is the opposite.
has() { grep -aqF -- "$2" "$1"; }
lacks() { ! grep -aqF -- "$2" "$1"; }
# not CMD...: succeeds when CMD fails.
not() { ! "$@" >/dev/null 2>&1; }
# created STATUS: 200 or 201.
created() { [ "$1" = 200 ] || [ "$1" = 201 ]; }
# refused_with STATUS BODY HTTP CODE
refused_with() { [ "$1" = "$3" ] && echo "$2" | grep -q "\"code\": $4"; }
# json EXPR: reads JSON on stdin, prints the Python expression over it (d).
json() { "${PYTHON:-python3}" -c "import json,sys; d=json.load(sys.stdin); print($1)" | tr -d "\r"; }

for _ in $(seq 1 60); do
  state=$(box systemctl is-system-running 2>/dev/null || true)
  case "$state" in running|degraded) break ;; esac
  sleep 1
done
echo "systemd: $state ($BASE)"

# The fixture masks logind; a real server runs it, and the terminal's PAM
# session registers with it (loginctl, XDG_RUNTIME_DIR).
box sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends libpam-systemd >/dev/null' || true
box systemctl unmask systemd-logind.service >/dev/null 2>&1 || true
box systemctl start systemd-logind.service >/dev/null 2>&1 || true
LOGIND=$(box systemctl is-active systemd-logind.service 2>/dev/null || true)
echo "logind: $LOGIND"

docker cp "$TARBALL" "$NAME:/root/panel.tar.gz"
docker cp installer/install.sh "$NAME:/root/install.sh"
docker cp installer/test/setup-api.py "$NAME:/root/setup-api.py"
docker cp installer/test/terminal-drive.py "$NAME:/root/terminal-drive.py"
SUM=$(sha256sum "$TARBALL" | cut -d' ' -f1)

echo "== install, two admin accounts"
box gpasswd --delete ops sudo >/dev/null
box bash /root/install.sh --yes --path /p-test --tarball /root/panel.tar.gz --sha256 "$SUM" >/tmp/panel-terminal-install.txt
check "the installer wrote the terminal's PAM service" box test -f /etc/pam.d/panel-terminal
check "and recorded it in the manifest" box grep -q "/etc/pam.d/panel-terminal" /var/lib/panel/install-manifest
TOKEN=$(box cat /var/lib/panel/claim-token)
check "root logs in with the claim token" [ "$(api login root root root-test-password "$TOKEN")" = 200 ]
PASS='terminal test password'
api run root admin-user "{\"username\":\"admin1\",\"password\":\"$PASS\"}" >/dev/null
check "admin1 logs in" [ "$(api login admin admin1 "$PASS")" = 200 ]
applied admin admin-user "{\"username\":\"zuser\",\"password\":\"$PASS\"}"
applied admin user-shell '{"user":"zuser","shell":"zsh"}'
applied admin zsh-setup '{"user":"zuser","theme":"robbyrussell","plugins":["autosuggestions"]}'
applied admin default-editor '{"user":"zuser","editor":"neovim","system":false}'

echo "== off until an admin turns it on"
check "terminal.open is refused while it's off" not drive socket admin1 "$PASS" self '[]'
# The root-shell check needs a login older than 5 minutes: it starts now.
check "a separate login for the root-shell check" [ "$(api login rootcheck admin1 "$PASS")" = 200 ]
STARTED=$(date +%s)
out=$(api call admin PUT /terminals/settings '{"enabled":true,"admins":true,"accounts":[],"idleMinutes":30,"recording":false}')
check "turned on in Settings › Access" [ "${out%% *}" = 200 ]

echo "== bash: the account's own login shell"
T=/tmp/panel-terminal-bash.txt
transcript "$T" socket admin1 "$PASS" self '[
  {"send": "echo READY$((1+1))\r"}, {"expect": "READY2"},
  {"send": "printf \"ID=%s ARG0=%s PWD=%s TERM=%s CT=%s RT=%s LEAK=%s\\n\" \"$(id -un)\" \"$0\" \"$(pwd)\" \"$TERM\" \"$COLORTERM\" \"${XDG_RUNTIME_DIR:-none}\" \"${PANEL_CONFIG:-none}\"; echo DONE$((2+1))\r"},
  {"expect": "DONE3"},
  {"resize": [120, 40]},
  {"send": "echo \"SIZE=$(stty size)X\"; echo DONE$((3+1))\r"}, {"expect": "DONE4"},
  {"send": "printf \"W=%s L=%s\\n\" \"$(who | grep -c admin1)\" \"$(loginctl list-sessions --no-legend 2>/dev/null | grep -c admin1)\"; echo DONE$((4+1))\r"},
  {"expect": "DONE5"},
  {"send": "sleep 777 &\r"}, {"send": "echo DONE$((5+1))\r"}, {"expect": "DONE6"}
]'
check "it runs as admin1" has "$T" "ID=admin1 "
check "as a login shell (argv[0] -bash)" has "$T" "ARG0=-bash "
check "starting in /" has "$T" "PWD=/ "
check "with a 256-colour, truecolor terminal" has "$T" "TERM=xterm-256color CT=truecolor "
check "and nothing from the panel's own environment" has "$T" "LEAK=none"
check "a resize reaches the shell (stty size)" has "$T" "SIZE=40 120X"
check "the session is in who" lacks "$T" "W=0 "
if [ "$LOGIND" = active ]; then
  check "loginctl lists it" lacks "$T" " L=0"
  check "with XDG_RUNTIME_DIR" has "$T" "RT=/run/user/"
else
  echo "logind isn't running in this container: loginctl and XDG_RUNTIME_DIR not checked !"
fi
sleep 7
check "closing the terminal ended its background job" not box pgrep -f "sleep 777"
check "and left no terminal unit running" not box sh -c 'systemctl list-units --no-legend "panel-term-*" | grep -q running'

echo "== zsh with Oh My Zsh, nvim as the default editor"
# The next command waits for nvim to leave the alternate screen: keys sent
# while it is still quitting go to nvim, which drops them on exit.
T=/tmp/panel-terminal-zsh.txt
transcript "$T" socket zuser "$PASS" self '[
  {"send": "echo READY$((1+1))\r"}, {"expect": "READY2", "timeout": 40},
  {"send": "print -r -- \"ARG0=$0 ZSH=$ZSH THEME=$ZSH_THEME ED=$EDITOR\"; echo DONE$((2+1))\r"}, {"expect": "DONE3"},
  {"send": "$EDITOR /tmp/panel-terminal-note.txt\r"}, {"expect": "\u001b[?1049h", "timeout": 30},
  {"send": "\u001b:q!\r"}, {"expect": "\u001b[?1049l", "timeout": 30},
  {"send": "echo DONE$((3+1))\r"}, {"expect": "DONE4", "timeout": 30},
  {"send": "exit\r"}, {"eof": true}
]'
check "zsh is the login shell (argv[0] -zsh)" has "$T" "ARG0=-zsh "
check "Oh My Zsh is loaded" has "$T" "ZSH=/home/zuser/.oh-my-zsh THEME=robbyrussell"
check "EDITOR is nvim" has "$T" "ED=nvim"
check "nvim opened on the alternate screen and quit" has "$T" "DONE4"

echo "== the API's WebSocket"
out=$(api call admin POST /terminals '{"mode":"self","cols":100,"rows":30}')
code=${out%% *}
check "POST /terminals opens one" created "$code"
data=${out#* }
TID=$(echo "$data" | json 'd["terminal"]["id"]')
WST=$(echo "$data" | json 'd["ticket"]')
CR=$(printf '\r')
check "typing and output go over the WebSocket" drive ws admin "$TID" "$WST" "echo WS\$((40+2))$CR" WS42
check "a used ticket can't open it again" not drive ws admin "$TID" "$WST" x never
api call admin DELETE "/terminals/$TID" >/dev/null

echo "== a root shell needs the password again after 5 minutes"
# 30 s past the 5 minutes: the helper measures on the monotonic clock,
# which in a VM (Docker Desktop) can run a few percent behind the wall clock
# this script counts on.
WAIT=$((STARTED + 330 - $(date +%s)))
if [ "$WAIT" -gt 0 ]; then echo "waiting ${WAIT}s for the login to age"; sleep "$WAIT"; fi
out=$(api noconfirm rootcheck POST /terminals '{"mode":"root","cols":80,"rows":24}')
echo "POST /terminals for a root shell: $out"
check "refused with 1006 (confirm your password)" refused_with "${out%% *}" "${out#* }" 403 1006
out=$(api noconfirm rootcheck POST /auth/reauth "{\"password\":\"$PASS\"}")
check "the password is confirmed" created "${out%% *}"
out=$(api noconfirm rootcheck POST /terminals '{"mode":"root","cols":80,"rows":24}')
code=${out%% *}
check "then the root shell opens" created "$code"
data=${out#* }
check "as root" [ "$(echo "$data" | json 'd["terminal"]["root"]')" = True ]
TID=$(echo "$data" | json 'd["terminal"]["id"]')
WST=$(echo "$data" | json 'd["ticket"]')
check "running uid 0" drive ws rootcheck "$TID" "$WST" "echo U\$(id -u)X$CR" U0X
api noconfirm rootcheck DELETE "/terminals/$TID" >/dev/null

echo "== audit"
check "starts are in the audit log" box grep -q '"action":"terminal.start"' /var/lib/panel/audit.log
check "and ends, with how long" box grep -q '"action":"terminal.end".*duration=' /var/lib/panel/audit.log

echo "== uninstall removes the PAM service"
box panelctl uninstall --yes >/dev/null
check "/etc/pam.d/panel-terminal is gone" box test ! -e /etc/pam.d/panel-terminal
echo "terminal test passed on $BASE ✓"
