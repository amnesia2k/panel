# A Debian "server" with systemd as PID 1 and a few production-like
# services, for install/uninstall tests. Container-level only: Docker and
# PM2 workloads run on CI VMs (fixture-vm.sh).
# BASE is passed by run-install-test.sh (Debian 12 or 13, pinned by digest).
ARG BASE=debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75
FROM ${BASE}
ENV container=docker DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      systemd systemd-sysv dbus iproute2 procps openssl curl ca-certificates sudo \
      nginx redis-server python3 ufw \
 && rm -rf /var/lib/apt/lists/* \
 # Units that make no sense in a container.
 && systemctl mask systemd-udevd.service systemd-udevd-kernel.socket systemd-udevd-control.socket \
      getty@tty1.service console-getty.service systemd-logind.service
COPY installer/test/fixture.sh /usr/local/sbin/fixture.sh
RUN sh /usr/local/sbin/fixture.sh
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
