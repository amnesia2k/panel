#!/bin/sh
# Prints the state the panel promises not to change, one fact per line, so
# two snapshots can be diffed. Lines about the panel itself start with
# "panel:" and are compared separately.
#
# Recorded: every running service with its main PID and start time, Docker
# containers' StartedAt, listening sockets, a hash of `nginx -T`, of
# /etc/docker/daemon.json, of the dpkg package list, and `ufw status`.
set -eu

is_panel() { case "$1" in panel-*) return 0 ;; esac; return 1; }

systemctl list-units --type=service --state=running --no-legend --plain | awk '{print $1}' | sort | while read -r unit; do
  pid=$(systemctl show -p MainPID --value "$unit")
  started=$(systemctl show -p ExecMainStartTimestampMonotonic --value "$unit")
  if is_panel "$unit"; then echo "panel: service $unit"; else echo "service $unit pid=$pid start=$started"; fi
done

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker ps -q | xargs -r docker inspect -f 'container {{.Name}} started={{.State.StartedAt}}' | sort
fi

# PM2 apps (root's PM2, as fixture-vm.sh starts them): name, PID, start time.
if command -v pm2 >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then
  PM2_HOME=/root/.pm2 pm2 jlist 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      for (const p of JSON.parse(s || "[]")) console.log(`pm2 ${p.name} pid=${p.pid} started=${p.pm2_env.pm_uptime}`);
    });' | sort
fi

ss -ltnH | awk '{print $4}' | sort -u | while read -r addr; do
  echo "listen $addr"
done

command -v nginx >/dev/null 2>&1 && echo "nginx-config $(nginx -T 2>/dev/null | sha256sum | cut -c1-16)"
[ -f /etc/docker/daemon.json ] && echo "docker-daemon $(sha256sum < /etc/docker/daemon.json | cut -c1-16)"
echo "dpkg $(dpkg -l | sha256sum | cut -c1-16)"
# Status and rules only: the table header appears only once a rule exists.
command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | awk '/^Status:/ || (seen && NF) {print "ufw " $0} /^--/ {seen=1}'
exit 0
