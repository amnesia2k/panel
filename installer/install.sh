#!/usr/bin/env bash
# Panel installer.
#
# Additive only: it adds the panel's own user, files, two systemd units and
# (only if UFW is already active) one firewall rule. It never upgrades
# packages, never restarts a service that isn't the panel's, and never
# touches Nginx, Docker or other software already on the server.
#
# Every change is written to the install manifest *before* it is made, so
# `panelctl uninstall` can undo exactly what this script did, even after a
# failed install.
#
#   install.sh --dry-run                      # checks and plan, no changes
#   install.sh --tarball panel-x.tar.gz       # install a downloaded release
#   install.sh --release-url URL --version V  # download, verify, install
#
# Run `install.sh --help` for every option.
set -Eeuo pipefail
umask 022

# ───────────────────────── constants ─────────────────────────

# Ed25519 public key (PEM) that signs SHA256SUMS of every release. Empty
# until the first signed release; downloads are refused without it.
readonly RELEASE_PUBKEY_PEM=""

readonly OPT_DIR=/opt/panel
readonly ETC_DIR=/etc/panel
readonly STATE_DIR=/var/lib/panel
readonly API_DATA_DIR=/var/lib/panel/api
readonly MANIFEST="$STATE_DIR/install-manifest"
readonly UNIT_DIR=/etc/systemd/system
readonly PAM_FILE=/etc/pam.d/panel
readonly PANELCTL_LINK=/usr/local/bin/panelctl
readonly PANEL_USER=panel
readonly DEFAULT_PORT=8443
# Ports below 1024 would need CAP_NET_BIND_SERVICE for the API; the panel
# deliberately runs without capabilities.
readonly MIN_PORT=1024
# Room for the release (~120 MB unpacked), its download and SQLite growth.
readonly MIN_FREE_MB=400
# How long to wait for the API to answer after starting it.
readonly HEALTH_WAIT_SECONDS=60
# Self-signed certificate lifetime: 825 days is the most Apple clients accept.
readonly CERT_DAYS=825

# ───────────────────────── options ─────────────────────────

DRY_RUN=0
ASSUME_YES=0
ALLOW_APT=0
FORCE_OS=0
PORT=""
BASE_PATH=""
VERSION=""
RELEASE_URL=""
TARBALL=""
TARBALL_SHA256=""

usage() {
  cat <<'USAGE'
Usage: install.sh [options]

  --dry-run            Run the checks and print the plan; change nothing.
  --yes                Don't ask for confirmation.
  --port N             Port for the panel (default 8443, must be >= 1024).
  --path /p-xxxx       Base path (default: random, e.g. /p-7f3a9c).
  --tarball FILE       Install this release file instead of downloading.
  --sha256 HEX         Expected SHA-256 of --tarball (otherwise SHA256SUMS
                       and SHA256SUMS.sig next to it are verified).
  --release-url URL    Where releases are published (download mode).
  --version V          Release to download.
  --allow-apt          Allow installing missing basics (openssl, curl) with
                       apt. Never upgrades anything.
  --force-os           Install on an untested OS (not supported).
  -h, --help           This help.
USAGE
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) DRY_RUN=1 ;;
      --yes) ASSUME_YES=1 ;;
      --allow-apt) ALLOW_APT=1 ;;
      --force-os) FORCE_OS=1 ;;
      --port) PORT="${2:?--port needs a value}"; shift ;;
      --path) BASE_PATH="${2:?--path needs a value}"; shift ;;
      --tarball) TARBALL="${2:?--tarball needs a file}"; shift ;;
      --sha256) TARBALL_SHA256="${2:?--sha256 needs a value}"; shift ;;
      --release-url) RELEASE_URL="${2:?--release-url needs a value}"; shift ;;
      --version) VERSION="${2:?--version needs a value}"; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown option: $1 (see --help)" ;;
    esac
    shift
  done
}

# ───────────────────────── output ─────────────────────────

if [ -t 1 ]; then BOLD=$'\e[1m'; RED=$'\e[31m'; GREEN=$'\e[32m'; YELLOW=$'\e[33m'; RESET=$'\e[0m'
else BOLD=""; RED=""; GREEN=""; YELLOW=""; RESET=""; fi

say() { printf '%s\n' "$*"; }
step() { printf '\n%s==> %s%s\n' "$BOLD" "$*" "$RESET"; }
ok() { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '  %s!%s %s\n' "$YELLOW" "$RESET" "$*"; }
die() { printf '%serror:%s %s\n' "$RED" "$RESET" "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# ───────────────────────── manifest ─────────────────────────

# record KIND VALUE: appended before the change it describes. Kinds:
# dir, file, link, user, group, unit, ufw. The uninstaller reverses them.
record() {
  [ "$DRY_RUN" = 1 ] && return 0
  printf '%s\t%s\n' "$1" "$2" >>"$MANIFEST"
}

# make_dir PATH MODE OWNER: create and record only if it doesn't exist, so
# the uninstaller never removes a folder that was there before.
make_dir() {
  local path="$1" mode="$2" owner="$3"
  if [ ! -d "$path" ]; then
    record dir "$path"
    install -d -m "$mode" -o "${owner%%:*}" -g "${owner##*:}" "$path"
  else
    chmod "$mode" "$path"
    chown "$owner" "$path"
  fi
}

# put_file SRC DEST MODE OWNER
put_file() {
  local src="$1" dest="$2" mode="$3" owner="$4"
  [ -e "$dest" ] && die "$dest already exists and is not the panel's; refusing to overwrite it"
  record file "$dest"
  install -m "$mode" -o "${owner%%:*}" -g "${owner##*:}" "$src" "$dest"
}

# ───────────────────────── pre-flight (read-only) ─────────────────────────

OS_ID=""; OS_VERSION=""; OS_NAME=""; ARCH=""

check_root() {
  [ "$(id -u)" = 0 ] || die "run as root (sudo bash install.sh ...)"
}

check_os() {
  [ -r /etc/os-release ] || die "can't read /etc/os-release"
  # Read in subshells: os-release defines VERSION, which would overwrite ours.
  # shellcheck disable=SC1091
  OS_ID=$(. /etc/os-release && echo "${ID:-}")
  # shellcheck disable=SC1091
  OS_VERSION=$(. /etc/os-release && echo "${VERSION_ID:-}")
  # shellcheck disable=SC1091
  OS_NAME=$(. /etc/os-release && echo "${PRETTY_NAME:-}")
  OS_NAME="${OS_NAME:-$OS_ID $OS_VERSION}"
  case "$OS_ID:$OS_VERSION" in
    ubuntu:22.04|ubuntu:24.04|debian:12|debian:13) ok "OS: $OS_NAME" ;;
    *)
      [ "$FORCE_OS" = 1 ] || die "$OS_NAME is not supported (Ubuntu 22.04/24.04, Debian 12/13). --force-os to try anyway."
      warn "OS: $OS_NAME is not supported; continuing because of --force-os" ;;
  esac
}

check_arch() {
  case "$(uname -m)" in
    x86_64|amd64) ARCH=amd64 ;;
    aarch64|arm64) ARCH=arm64 ;;
    *) die "unsupported CPU architecture: $(uname -m)" ;;
  esac
  ok "Architecture: $ARCH"
}

check_systemd() {
  [ -d /run/systemd/system ] || die "systemd is not running; the panel needs it"
  ok "systemd is running"
}

check_disk() {
  local free_mb
  free_mb=$(df -Pm /opt 2>/dev/null | awk 'NR==2 {print $4}')
  [ -n "$free_mb" ] || die "can't read free disk space for /opt"
  [ "$free_mb" -ge "$MIN_FREE_MB" ] || die "only ${free_mb} MB free under /opt; need ${MIN_FREE_MB} MB"
  ok "Disk: ${free_mb} MB free under /opt"
}

port_in_use() {
  # Captured first: with pipefail, `cmd | grep -q` can fail when grep exits
  # early and cmd gets SIGPIPE, which would report a busy port as free.
  local listeners
  listeners=$(ss -ltnH "sport = :$1" 2>/dev/null || true)
  [ -n "$listeners" ]
}

next_free_port() {
  local p=$(($1 + 1))
  while port_in_use "$p"; do p=$((p + 1)); done
  echo "$p"
}

check_port() {
  have ss || die "ss (iproute2) is missing"
  local chosen="${PORT:-$DEFAULT_PORT}"
  case "$chosen" in ''|*[!0-9]*) die "--port must be a number" ;; esac
  [ "$chosen" -ge "$MIN_PORT" ] && [ "$chosen" -le 65535 ] || die "--port must be between $MIN_PORT and 65535"
  if port_in_use "$chosen"; then
    die "port $chosen is already in use. Try --port $(next_free_port "$chosen")"
  fi
  PORT="$chosen"
  ok "Port $PORT is free"
}

check_base_path() {
  if [ -z "$BASE_PATH" ]; then
    BASE_PATH="/p-$(head -c 3 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  fi
  [[ "$BASE_PATH" =~ ^/[a-z0-9-]{1,64}$ ]] || die "--path must look like /p-7f3a9c (lowercase letters, digits, dashes)"
  ok "Base path: $BASE_PATH"
}

check_tools() {
  local missing=()
  for tool in openssl tar gzip install useradd systemctl; do have "$tool" || missing+=("$tool"); done
  if [ -z "$TARBALL" ] && ! have curl && ! have wget; then missing+=(curl); fi
  [ ${#missing[@]} -eq 0 ] && { ok "Tools present"; return; }
  if [ "$ALLOW_APT" != 1 ]; then
    die "missing: ${missing[*]}. Install them, or re-run with --allow-apt"
  fi
  [ "$DRY_RUN" = 1 ] && { warn "would apt-get install: ${missing[*]}"; return; }
  # Never upgrade, never let needrestart bounce services.
  DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --no-upgrade "${missing[@]}"
}

already_installed() {
  [ -e "$MANIFEST" ] || [ -e "$OPT_DIR/current" ]
}

# Data kept by `panelctl uninstall --keep-data` (or left by hand). Installing
# over it is not supported yet; say so plainly instead of failing half-way.
check_leftover_data() {
  if [ -e "$ETC_DIR/config.toml" ] || [ -e "$STATE_DIR/kept-data" ]; then
    die "data from an earlier install is still in $ETC_DIR and $STATE_DIR. Move it away (or remove it) and run the installer again."
  fi
}

# ───────────────────────── detection (read-only) ─────────────────────────

detect() {
  step "What is already on this server (nothing here will be changed)"
  local found=0
  report() { found=1; say "  - $*"; }
  have nginx && report "Nginx $(nginx -v 2>&1 | sed 's/.*\///')"
  have docker && report "Docker $(docker --version 2>/dev/null | awk '{print $3}' | tr -d ,)"
  have pm2 && report "PM2"
  have certbot && report "Certbot"
  if have ufw; then
    if ufw_active; then report "UFW (active)"; else report "UFW (inactive)"; fi
  fi
  systemctl is-active --quiet firewalld 2>/dev/null && report "firewalld (active)"
  have nft && [ -n "$(nft list ruleset 2>/dev/null || true)" ] && report "nftables rules present"
  port_in_use 9090 && report "Something on port 9090 (Cockpit?)"
  port_in_use 10000 && report "Something on port 10000 (Webmin?)"
  [ -d /www/server/panel ] && report "aaPanel"
  have clpctl && report "CloudPanel"
  [ "$found" = 0 ] && say "  (nothing notable)"
  return 0
}

ufw_active() {
  have ufw || return 1
  grep -q '^Status: active' <<<"$(ufw status 2>/dev/null || true)"
}

# ───────────────────────── plan ─────────────────────────

print_plan() {
  step "Plan"
  cat <<PLAN
  Adds:
    user and group      $PANEL_USER (system account, no shell, no home)
    $OPT_DIR/releases/${VERSION:-<version>}/   the release, with its own private Node
    $OPT_DIR/current -> releases/${VERSION:-<version>}
    $ETC_DIR/config.toml          port $PORT, base path $BASE_PATH
    $ETC_DIR/tls/                 self-signed certificate (P-256)
    $STATE_DIR/                   claim token, audit log, API database
    $PAM_FILE                     login rules (reuses common-auth/common-account)
    $UNIT_DIR/panel-helper.service, panel-api.service
    $PANELCTL_LINK
PLAN
  if ufw_active; then say "    UFW rule: allow $PORT/tcp (UFW is active)"
  else say "    No firewall change (UFW is not active)"; fi
  cat <<'PLAN'
  Starts only panel-helper and panel-api. Nothing else is restarted.
  Undo everything with: sudo panelctl uninstall
PLAN
}

confirm() {
  [ "$ASSUME_YES" = 1 ] && return 0
  [ -t 0 ] || die "not a terminal; re-run with --yes to confirm"
  local answer
  read -r -p "Install? [y/N] " answer
  case "$answer" in y|Y|yes|YES) ;; *) die "cancelled; nothing was changed" ;; esac
}

# ───────────────────────── fetch and verify ─────────────────────────

WORK_DIR=""

fetch() { # url dest
  if have curl; then curl -fsSL --proto '=https' --tlsv1.2 -o "$2" "$1"
  else wget -q --https-only -O "$2" "$1"; fi
}

verify_signature() { # sums sig
  [ -n "$RELEASE_PUBKEY_PEM" ] || die "this installer has no release signing key yet; use --tarball with --sha256"
  local key="$WORK_DIR/release.pub"
  printf '%s\n' "$RELEASE_PUBKEY_PEM" >"$key"
  openssl pkeyutl -verify -pubin -inkey "$key" -rawin -in "$1" -sigfile "$2" >/dev/null \
    || die "release signature does not verify; refusing to install"
  ok "Signature verified"
}

verify_tarball() {
  local file="$1" name expected actual
  name=$(basename "$file")
  if [ -n "$TARBALL_SHA256" ]; then
    expected="$TARBALL_SHA256"
  else
    local dir; dir=$(dirname "$file")
    [ -f "$dir/SHA256SUMS" ] && [ -f "$dir/SHA256SUMS.sig" ] \
      || die "no --sha256 given and no SHA256SUMS + SHA256SUMS.sig next to $name"
    verify_signature "$dir/SHA256SUMS" "$dir/SHA256SUMS.sig"
    expected=$(awk -v n="$name" '$2 == n || $2 == "*"n {print $1}' "$dir/SHA256SUMS")
    [ -n "$expected" ] || die "$name is not listed in SHA256SUMS"
  fi
  actual=$(sha256sum "$file" | awk '{print $1}')
  [ "$actual" = "$expected" ] || die "checksum mismatch for $name; refusing to install"
  ok "Checksum verified"
}

obtain_release() {
  step "Getting the release"
  WORK_DIR=$(mktemp -d /tmp/panel-install.XXXXXX)
  if [ -n "$TARBALL" ]; then
    [ -f "$TARBALL" ] || die "no such file: $TARBALL"
    verify_tarball "$TARBALL"
  else
    [ -n "$RELEASE_URL" ] && [ -n "$VERSION" ] || die "give --tarball FILE, or --release-url URL and --version V"
    local name="panel-$VERSION-linux-$ARCH.tar.gz"
    fetch "$RELEASE_URL/$VERSION/$name" "$WORK_DIR/$name"
    fetch "$RELEASE_URL/$VERSION/SHA256SUMS" "$WORK_DIR/SHA256SUMS"
    fetch "$RELEASE_URL/$VERSION/SHA256SUMS.sig" "$WORK_DIR/SHA256SUMS.sig"
    TARBALL="$WORK_DIR/$name"
    verify_tarball "$TARBALL"
  fi
  tar -xzf "$TARBALL" -C "$WORK_DIR"
  local top; top=$(find "$WORK_DIR" -mindepth 1 -maxdepth 1 -type d -name 'panel-*' | head -n 1)
  [ -n "$top" ] && [ -f "$top/VERSION" ] || die "the release archive has an unexpected layout"
  local tar_version; tar_version=$(cat "$top/VERSION")
  [ -z "$VERSION" ] || [ "$VERSION" = "$tar_version" ] || die "asked for $VERSION but the archive is $tar_version"
  VERSION="$tar_version"
  local tar_arch; tar_arch=$(cat "$top/ARCH")
  [ "$tar_arch" = "$ARCH" ] || die "this release is for $tar_arch, the server is $ARCH"
  RELEASE_SRC="$top"
  ok "Release $VERSION ($ARCH)"
}

# ───────────────────────── apply ─────────────────────────

RELEASE_SRC=""

create_user() {
  if ! getent group "$PANEL_USER" >/dev/null; then
    record group "$PANEL_USER"
    groupadd --system "$PANEL_USER"
  fi
  if ! id "$PANEL_USER" >/dev/null 2>&1; then
    record user "$PANEL_USER"
    useradd --system --gid "$PANEL_USER" --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$PANEL_USER"
  fi
  ok "User $PANEL_USER"
}

install_release() {
  make_dir "$OPT_DIR" 0755 root:root
  make_dir "$OPT_DIR/releases" 0755 root:root
  local dest="$OPT_DIR/releases/$VERSION"
  [ -e "$dest" ] && die "$dest already exists"
  record dir "$dest"
  cp -a "$RELEASE_SRC" "$dest"
  chown -R root:root "$dest"
  chmod -R go-w "$dest"
  record link "$OPT_DIR/current"
  ln -sfn "releases/$VERSION" "$OPT_DIR/current"
  ok "Release in $dest"
}

public_ips() {
  { ip -o -4 addr show scope global 2>/dev/null; ip -o -6 addr show scope global 2>/dev/null; } \
    | awk '{print $4}' | cut -d/ -f1 | sort -u
}

write_tls() {
  make_dir "$ETC_DIR/tls" 0750 root:"$PANEL_USER"
  local host sans ip
  host=$(hostname -f 2>/dev/null || hostname)
  sans="DNS:$host,DNS:localhost,IP:127.0.0.1,IP:::1"
  for ip in $(public_ips); do sans="$sans,IP:$ip"; done
  record file "$ETC_DIR/tls/key.pem"
  record file "$ETC_DIR/tls/cert.pem"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days "$CERT_DAYS" \
    -subj "/CN=$host" -addext "subjectAltName=$sans" \
    -keyout "$ETC_DIR/tls/key.pem" -out "$ETC_DIR/tls/cert.pem" 2>/dev/null
  chown root:"$PANEL_USER" "$ETC_DIR/tls/key.pem" "$ETC_DIR/tls/cert.pem"
  chmod 0640 "$ETC_DIR/tls/key.pem"
  chmod 0644 "$ETC_DIR/tls/cert.pem"
  ok "Self-signed certificate for $host and $(public_ips | wc -l) address(es)"
}

write_config() {
  make_dir "$ETC_DIR" 0750 root:"$PANEL_USER"
  local tmp="$WORK_DIR/config.toml"
  cat >"$tmp" <<CONFIG
# Panel configuration. Written by the installer; safe to edit.
# Restart after changes: sudo systemctl restart panel-helper panel-api

[server]
host = "0.0.0.0"
port = $PORT
# Random per install so scanners probing / find nothing.
base_path = "$BASE_PATH"

[tls]
cert = "$ETC_DIR/tls/cert.pem"
key = "$ETC_DIR/tls/key.pem"

[helper]
socket = "/run/panel/helper.sock"

[storage]
data_dir = "$API_DATA_DIR"

[auth]
# Root may log in only while the panel is unclaimed. panelctl allow-root on
# turns it on permanently (recorded in the audit log).
allow_root = false
admin_groups = ["sudo", "admin", "wheel"]

[access]
# Only these IPs/CIDRs may reach the panel at all, e.g. ["203.0.113.7", "10.0.0.0/8"].
ip_allowlist = []

[web]
static_dir = "$OPT_DIR/current/web"
CONFIG
  put_file "$tmp" "$ETC_DIR/config.toml" 0640 root:"$PANEL_USER"
  ok "Config $ETC_DIR/config.toml"
}

write_state() {
  make_dir "$STATE_DIR/api" 0700 "$PANEL_USER:$PANEL_USER"
  local tmp="$WORK_DIR/claim-token"
  head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' >"$tmp"
  put_file "$tmp" "$STATE_DIR/claim-token" 0600 root:root
  ok "Claim token created"
}

write_system_files() {
  put_file "$OPT_DIR/current/share/pam.d-panel" "$PAM_FILE" 0644 root:root
  put_file "$OPT_DIR/current/share/panel-helper.service" "$UNIT_DIR/panel-helper.service" 0644 root:root
  record unit panel-helper.service
  put_file "$OPT_DIR/current/share/panel-api.service" "$UNIT_DIR/panel-api.service" 0644 root:root
  record unit panel-api.service
  [ -e "$PANELCTL_LINK" ] && die "$PANELCTL_LINK already exists"
  record link "$PANELCTL_LINK"
  ln -s "$OPT_DIR/current/bin/panelctl" "$PANELCTL_LINK"
  ok "PAM service, systemd units, panelctl"
}

start_services() {
  systemctl daemon-reload
  # Only our own units. Nothing else is started, stopped or restarted.
  systemctl enable --now panel-helper.service panel-api.service >/dev/null 2>&1
  ok "Started panel-helper and panel-api"
}

open_firewall() {
  if ufw_active; then
    record ufw "$PORT"
    ufw allow "$PORT/tcp" comment 'panel' >/dev/null
    ok "UFW: allowed $PORT/tcp"
  else
    warn "UFW is not active, so no rule was added. If another firewall is in use, allow TCP $PORT."
  fi
  warn "Cloud firewalls (security groups) are separate: allow TCP $PORT there too, or use the SSH tunnel below."
}

wait_healthy() {
  have curl || { warn "curl not found; skipping the health check (see: panelctl status)"; return; }
  local i
  for ((i = 0; i < HEALTH_WAIT_SECONDS; i++)); do
    if curl -ksf "https://127.0.0.1:$PORT$BASE_PATH/api/v1/liveness" >/dev/null 2>&1; then
      ok "The panel answers"
      return
    fi
    sleep 1
  done
  warn "The panel did not answer within ${HEALTH_WAIT_SECONDS}s. Check: journalctl -u panel-api -u panel-helper"
}

print_summary() {
  local fp ip
  fp=$(openssl x509 -in "$ETC_DIR/tls/cert.pem" -noout -fingerprint -sha256 | cut -d= -f2)
  ip=$(public_ips | grep -v ':' | head -n 1)
  step "Panel $VERSION is installed"
  cat <<SUMMARY

  Open:         https://${ip:-<server-ip>}:$PORT$BASE_PATH/
  Certificate:  self-signed; your browser will warn. Check the fingerprint:
                $fp
  Claim token:  $(cat "$STATE_DIR/claim-token")
                Needed for the first login only. Lost it? sudo panelctl reset-token

  Safest way in (nothing exposed to the internet):
    ssh -L $PORT:127.0.0.1:$PORT <user>@${ip:-<server-ip>}
    then open https://127.0.0.1:$PORT$BASE_PATH/

  Log in with a server account in the sudo group. Root may log in only for
  this first claim.

  Status: sudo panelctl status      Remove: sudo panelctl uninstall
SUMMARY
}

# ───────────────────────── main ─────────────────────────

cleanup() { [ -n "$WORK_DIR" ] && rm -rf "$WORK_DIR"; return 0; }

on_error() {
  printf '\n%sThe install stopped part-way.%s Everything it changed is listed in %s;\n' "$RED" "$RESET" "$MANIFEST" >&2
  printf 'undo it with: sudo %s/current/bin/panelctl uninstall --yes (or the panelctl in the release).\n' "$OPT_DIR" >&2
}

main() {
  parse_args "$@"
  trap cleanup EXIT

  step "Checking this server"
  check_root
  check_os
  check_arch
  check_systemd
  if already_installed; then
    say ""
    say "Panel is already installed ($(cat "$OPT_DIR/current/VERSION" 2>/dev/null || echo 'unknown version'))."
    say "Check it with: sudo panelctl doctor     Remove it with: sudo panelctl uninstall"
    exit 0
  fi
  check_leftover_data
  check_disk
  check_port
  check_base_path
  check_tools
  detect
  print_plan
  if [ "$DRY_RUN" = 1 ]; then
    say ""
    say "Dry run: nothing was changed."
    exit 0
  fi
  confirm
  obtain_release

  step "Installing"
  trap on_error ERR
  local state_existed=0
  [ -d "$STATE_DIR" ] && state_existed=1
  install -d -m 0755 -o root -g root "$STATE_DIR"
  : >"$MANIFEST"
  chmod 0600 "$MANIFEST"
  # The manifest lives in this folder, so it is recorded just after it exists.
  [ "$state_existed" = 1 ] || record dir "$STATE_DIR"
  create_user
  install_release
  write_config
  write_tls
  write_state
  write_system_files
  start_services
  open_firewall
  trap - ERR
  wait_healthy
  print_summary
}

main "$@"
