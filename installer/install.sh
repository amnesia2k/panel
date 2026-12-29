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
#   curl -fsSL https://github.com/amnesia2k/panel/releases/latest/download/install.sh | sudo bash
#   install.sh --dry-run                      # checks and plan, no changes
#   install.sh --version 0.2.0                # a specific release
#   install.sh --tarball panel-x.tar.gz --sha256 HEX   # a file you have
#
# Run again on an installed server, it upgrades to the newest release
# (database backed up, automatic rollback if the new one doesn't come up),
# or with --repair restores the panel's own files and services.
#
# Run `install.sh --help` for every option.
set -Eeuo pipefail
umask 022

# ───────────────────────── constants ─────────────────────────

# Ed25519 public key (PEM) that signs SHA256SUMS of every release. The
# private half lives only in the repository's GitHub Actions secrets.
readonly DEFAULT_RELEASE_PUBKEY_PEM="-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEACYsgcIcqEU1KiXFJ3BtMY0RmkG/dFudyuP9HIQeeXa8=
-----END PUBLIC KEY-----"
# GitHub Releases of the project: <base>/download/v<version>/<file> and
# <base>/latest/download/<file>.
readonly DEFAULT_RELEASE_URL="https://github.com/amnesia2k/panel/releases"

readonly OPT_DIR=/opt/panel
readonly ETC_DIR=/etc/panel
readonly STATE_DIR=/var/lib/panel
readonly API_DATA_DIR=/var/lib/panel/api
# Database drivers fetched on first use (signed packs, PLAN.md 5.9.3); the
# API writes here, so the panel user owns it.
readonly DRIVER_PACKS_DIR=/var/lib/panel/driver-packs
readonly MANIFEST="$STATE_DIR/install-manifest"
readonly UNIT_DIR=/etc/systemd/system
readonly PAM_FILE=/etc/pam.d/panel
# The browser terminal's login session (limits, environment, logind).
readonly PAM_TERMINAL_FILE=/etc/pam.d/panel-terminal
readonly PANELCTL_LINK=/usr/local/bin/panelctl
readonly PANEL_USER=panel
readonly DEFAULT_PORT=8443
# Ports below 1024 would need CAP_NET_BIND_SERVICE for the API; the panel
# deliberately runs without capabilities.
readonly MIN_PORT=1024
# Room for the release (~120 MB unpacked), its download and SQLite growth.
readonly MIN_FREE_MB=400
# How long to wait for the API to answer after starting it. A 1 vCPU server
# under load can take well over a minute to load Node and the API.
# PANEL_HEALTH_WAIT_SECONDS shortens it in tests (a failed upgrade waits it out).
readonly HEALTH_WAIT_SECONDS="${PANEL_HEALTH_WAIT_SECONDS:-120}"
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
RELEASE_URL="$DEFAULT_RELEASE_URL"
RELEASE_PUBKEY_PEM="$DEFAULT_RELEASE_PUBKEY_PEM"
TARBALL=""
TARBALL_SHA256=""
REPAIR=0

usage() {
  cat <<'USAGE'
Usage: install.sh [options]

  --dry-run            Run the checks and print the plan; change nothing.
  --yes                Don't ask for confirmation.
  --port N             Port for the panel (default 8443, must be >= 1024).
  --path /p-xxxx       Base path (default: random, e.g. /p-7f3a9c).
  --version V          Release to download (default: the newest).
  --tarball FILE       Install this release file instead of downloading.
  --sha256 HEX         Expected SHA-256 of --tarball (otherwise SHA256SUMS
                       and SHA256SUMS.sig next to it are verified).
  --release-url URL    Where releases are published (GitHub Releases layout).
  --repair             On an installed server: restore the panel's own files,
                       permissions and services from the installed release.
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
      --repair) REPAIR=1 ;;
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
  have sha256sum || missing+=(coreutils)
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
  local admins
  admins=$(admin_accounts | paste -sd, - | sed 's/,/, /g')
  if [ -n "$admins" ]; then say "  Admin accounts with a password: $admins"
  else say "  No admin account with a password besides root: the panel starts in setup mode (see below)"; fi
  return 0
}

# admin_accounts: everyone but root in an admin group (the helper's default
# admin_groups), as members or by primary group, one per line. Only accounts
# with a password count: the panel logs in with passwords, and Ubuntu cloud
# images ship an "ubuntu" sudoer with none (SSH keys only), who couldn't.
admin_accounts() {
  local g line gid
  for g in sudo admin wheel; do
    line=$(getent group "$g" 2>/dev/null) || continue
    gid=$(cut -d: -f3 <<<"$line")
    cut -d: -f4 <<<"$line" | tr ',' '\n'
    getent passwd | awk -F: -v gid="$gid" '$4 == gid { print $1 }'
  done | grep -vx -e root -e '' | sort -u | while read -r user; do
    has_password "$user" && printf '%s\n' "$user"
  done || true
}

# has_password USER: the account has a password hash (not empty, not locked
# with ! or *), so PAM can log it in.
has_password() {
  local hash
  hash=$(getent shadow "$1" 2>/dev/null | cut -d: -f2) || return 1
  case "$hash" in '' | '!'* | '*'*) return 1 ;; esac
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
    $DRIVER_PACKS_DIR/   database drivers, only when an admin installs one
    $PAM_FILE                     login rules (reuses common-auth/common-account)
    $PAM_TERMINAL_FILE            browser terminal sessions (limits, env, logind; off until turned on)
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

# confirm QUESTION. Under `curl ... | sudo bash` stdin is the script itself,
# so the answer is read from the terminal directly. One key answers it, no
# Enter needed; anything but y is no, so a stray key never says yes.
confirm() {
  [ "$ASSUME_YES" = 1 ] && return 0
  local answer="" tty=/dev/stdin
  if [ -t 0 ]; then :
  elif { : </dev/tty; } 2>/dev/null; then tty=/dev/tty
  else die "no terminal to ask on; re-run with --yes to confirm"; fi
  read -r -n 1 -p "$1 [y/N] " answer <"$tty"
  # Enter alone leaves the cursor on a new line already; any other key doesn't.
  [ -z "$answer" ] || echo
  case "$answer" in y|Y) ;; *) die "cancelled; nothing was changed" ;; esac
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

# verify_tarball FILE [SUMS_ALREADY_VERIFIED]
verify_tarball() {
  local file="$1" sums_ok="${2:-0}" name expected actual dir
  name=$(basename "$file")
  dir=$(dirname "$file")
  if [ -n "$TARBALL_SHA256" ]; then
    expected="$TARBALL_SHA256"
  else
    [ -f "$dir/SHA256SUMS" ] && [ -f "$dir/SHA256SUMS.sig" ] \
      || die "no --sha256 given and no SHA256SUMS + SHA256SUMS.sig next to $name"
    [ "$sums_ok" = 1 ] || verify_signature "$dir/SHA256SUMS" "$dir/SHA256SUMS.sig"
    expected=$(awk -v n="$name" '$2 == n || $2 == "*"n {print $1}' "$dir/SHA256SUMS")
    [ -n "$expected" ] || die "$name is not listed in SHA256SUMS"
  fi
  actual=$(sha256sum "$file" | awk '{print $1}')
  [ "$actual" = "$expected" ] || die "checksum mismatch for $name; refusing to install"
  ok "Checksum verified"
}

valid_version() { [[ "$1" =~ ^[0-9][0-9A-Za-z.+-]{0,63}$ ]]; }

# download_release: signed SHA256SUMS first (from the newest release unless
# --version is given), then the tarball it lists for this architecture.
download_release() {
  local sums_base
  if [ -n "$VERSION" ]; then sums_base="$RELEASE_URL/download/v$VERSION"
  else sums_base="$RELEASE_URL/latest/download"; fi
  fetch "$sums_base/SHA256SUMS" "$WORK_DIR/SHA256SUMS" || die "can't download $sums_base/SHA256SUMS"
  fetch "$sums_base/SHA256SUMS.sig" "$WORK_DIR/SHA256SUMS.sig" || die "can't download SHA256SUMS.sig"
  verify_signature "$WORK_DIR/SHA256SUMS" "$WORK_DIR/SHA256SUMS.sig"
  if [ -z "$VERSION" ]; then
    VERSION=$(awk -v a="$ARCH" '{ f = $2; sub(/^\*/, "", f); s = "-linux-" a ".tar.gz"
      if (substr(f, 1, 6) == "panel-" && substr(f, length(f) - length(s) + 1) == s) {
        print substr(f, 7, length(f) - 6 - length(s)); exit } }' "$WORK_DIR/SHA256SUMS")
    [ -n "$VERSION" ] || die "the newest release has no build for $ARCH"
    valid_version "$VERSION" || die "unexpected version in SHA256SUMS: $VERSION"
  fi
  local name="panel-$VERSION-linux-$ARCH.tar.gz"
  fetch "$RELEASE_URL/download/v$VERSION/$name" "$WORK_DIR/$name" || die "can't download $name"
  TARBALL="$WORK_DIR/$name"
  verify_tarball "$TARBALL" 1
}

obtain_release() {
  step "Getting the release"
  [ -z "$VERSION" ] || valid_version "$VERSION" || die "--version looks wrong: $VERSION"
  WORK_DIR=$(mktemp -d /tmp/panel-install.XXXXXX)
  if [ -n "$TARBALL" ]; then
    [ -f "$TARBALL" ] || die "no such file: $TARBALL"
    verify_tarball "$TARBALL"
  else
    download_release
  fi
  mkdir "$WORK_DIR/x"
  tar -xzf "$TARBALL" -C "$WORK_DIR/x"
  local top; top=$(find "$WORK_DIR/x" -mindepth 1 -maxdepth 1 -type d -name 'panel-*' | head -n 1)
  [ -n "$top" ] && [ -f "$top/VERSION" ] || die "the release archive has an unexpected layout"
  local tar_version; tar_version=$(cat "$top/VERSION")
  valid_version "$tar_version" || die "unexpected version in the archive: $tar_version"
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

# The address people reach this server on, for the printed URL. Asks the
# kernel which source address it would use for the internet (a route
# lookup: nothing is sent), so a Docker or VM bridge (docker0 is
# 172.17.0.1) never wins just by being listed first. Falls back to the first
# address that isn't on a container or VM bridge.
primary_ip() {
  local ip
  ip=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)
  if [ -z "$ip" ]; then
    ip=$(ip -o -4 addr show scope global 2>/dev/null \
      | awk '$2 !~ /^(docker|br-|veth|virbr|lxcbr|lxdbr|cni|flannel|cali|vxlan|kube)/ {print $4}' \
      | cut -d/ -f1 | head -n 1)
  fi
  printf '%s' "$ip"
}

# Private, CGNAT or loopback: behind the provider's NAT, the public address
# isn't on the server at all (AWS, GCP, Oracle), so the user must use the one
# their provider shows.
is_private_ip() {
  case "$1" in
    10.* | 127.* | 192.168.* | 172.1[6-9].* | 172.2[0-9].* | 172.3[01].*) return 0 ;;
    100.6[4-9].* | 100.[7-9][0-9].* | 100.1[01][0-9].* | 100.12[0-7].*) return 0 ;;
  esac
  return 1
}

write_tls() {
  make_dir "$ETC_DIR/tls" 0750 root:"$PANEL_USER"
  local host cn sans ip err
  # Only hostname characters, so nothing odd reaches -subj or the SANs.
  host=$( (hostname -f 2>/dev/null || hostname) | tr -cd 'A-Za-z0-9.-')
  host="${host:-localhost}"
  # The CN is capped at 64 characters; cloud FQDNs (Azure's
  # *.internal.cloudapp.net) are often longer. Browsers use the SANs anyway.
  cn=$(hostname -s 2>/dev/null | tr -cd 'A-Za-z0-9.-' | cut -c1-64)
  cn="${cn:-panel}"
  sans="DNS:$host,DNS:localhost,IP:127.0.0.1,IP:::1"
  for ip in $(public_ips); do sans="$sans,IP:$ip"; done
  record file "$ETC_DIR/tls/key.pem"
  record file "$ETC_DIR/tls/cert.pem"
  if ! err=$(openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days "$CERT_DAYS" \
    -subj "/CN=$cn" -addext "subjectAltName=$sans" \
    -keyout "$ETC_DIR/tls/key.pem" -out "$ETC_DIR/tls/cert.pem" 2>&1); then
    printf '%s\n' "$err" >&2
    die "could not create the self-signed certificate"
  fi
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
# Root may log in to the panel (behind the claim token, login rate limits and
# optional two-step login). Settings › Access turns it off once another admin
# can log in; sudo panelctl allow-root on|off does the same over SSH. Both
# are recorded in the audit log. This is the panel only: SSH root login is
# PermitRootLogin, in Server setup › Secure SSH.
allow_root = true
admin_groups = ["sudo", "admin", "wheel"]

[access]
# Only these IPs/CIDRs may reach the panel at all, e.g. ["203.0.113.7", "10.0.0.0/8"].
ip_allowlist = []

[updates]
# Ask GitHub once a day whether a newer release exists (Settings → Updates).
# false for servers that mustn't call out; sudo panelctl update still works.
check = true
# Another release server, instead of GitHub (a mirror, or the update test).
# All three together: where the newest release is announced (GitHub's
# "latest release" JSON), where releases are downloaded from (GitHub
# Releases layout), and the public key their SHA256SUMS is signed with.
# latest_url = "https://releases.example.com/latest.json"
# release_url = "https://releases.example.com/panel/releases"
# release_pubkey = "/etc/panel/release.pub"

[web]
static_dir = "$OPT_DIR/current/web"
CONFIG
  put_file "$tmp" "$ETC_DIR/config.toml" 0640 root:"$PANEL_USER"
  ok "Config $ETC_DIR/config.toml"
}

write_state() {
  make_dir "$STATE_DIR/api" 0700 "$PANEL_USER:$PANEL_USER"
  make_dir "$DRIVER_PACKS_DIR" 0700 "$PANEL_USER:$PANEL_USER"
  local tmp="$WORK_DIR/claim-token"
  head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' >"$tmp"
  put_file "$tmp" "$STATE_DIR/claim-token" 0600 root:root
  ok "Claim token created"
}

# write_setup_mode: on a server with no admin account besides root (a fresh
# VPS), root may log in to the panel once, with the claim token, and only to
# create one. The helper ends setup mode when that account exists.
SETUP_MODE=0
write_setup_mode() {
  [ -n "$(admin_accounts)" ] && return 0
  local tmp="$WORK_DIR/setup-mode"
  : >"$tmp"
  put_file "$tmp" "$STATE_DIR/setup-mode" 0600 root:root
  SETUP_MODE=1
  ok "Setup mode: no admin account besides root yet"
}

write_system_files() {
  put_file "$OPT_DIR/current/share/pam.d-panel" "$PAM_FILE" 0644 root:root
  put_file "$OPT_DIR/current/share/pam.d-panel-terminal" "$PAM_TERMINAL_FILE" 0644 root:root
  put_file "$OPT_DIR/current/share/panel-helper.service" "$UNIT_DIR/panel-helper.service" 0644 root:root
  record unit panel-helper.service
  put_file "$OPT_DIR/current/share/panel-api.service" "$UNIT_DIR/panel-api.service" 0644 root:root
  record unit panel-api.service
  [ -e "$PANELCTL_LINK" ] && die "$PANELCTL_LINK already exists"
  record link "$PANELCTL_LINK"
  ln -s "$OPT_DIR/current/bin/panelctl" "$PANELCTL_LINK"
  ok "PAM services, systemd units, panelctl"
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

# panel_ready: the API answers and reaches the helper, within the wait.
panel_ready() {
  local i body
  for ((i = 0; i < HEALTH_WAIT_SECONDS; i++)); do
    body=$(curl -ksf "https://127.0.0.1:$PORT$BASE_PATH/api/v1/health" 2>/dev/null || true)
    [[ "$body" == *'"reachable":true'* ]] && return 0
    sleep 1
  done
  return 1
}

wait_healthy() {
  have curl || { warn "curl not found; skipping the health check (see: panelctl doctor)"; return; }
  if panel_ready; then ok "The panel answers"
  else warn "The panel did not answer within ${HEALTH_WAIT_SECONDS}s. Check: sudo panelctl doctor"; fi
}

print_summary() {
  local fp ip
  fp=$(openssl x509 -in "$ETC_DIR/tls/cert.pem" -noout -fingerprint -sha256 | cut -d= -f2)
  ip=$(primary_ip)
  step "Panel $VERSION is installed"
  cat <<SUMMARY

  Open:         https://${ip:-<server-ip>}:$PORT$BASE_PATH/
  Certificate:  self-signed; your browser will warn. Check the fingerprint:
                $fp
  Claim token:  $(cat "$STATE_DIR/claim-token")
                Needed for the first login. Lost it? sudo panelctl reset-token

  Safest way in (nothing exposed to the internet):
    ssh -L $PORT:127.0.0.1:$PORT <user>@${ip:-<server-ip>}
    then open https://127.0.0.1:$PORT$BASE_PATH/

$(login_advice)

  Status: sudo panelctl status      Remove: sudo panelctl uninstall
SUMMARY
  if [ -n "$ip" ] && is_private_ip "$ip"; then
    warn "$ip is a private address. If your provider gives this server a public IP"
    warn "(shown in its dashboard), use that instead in the URL above."
  fi
}

login_advice() {
  if [ "$SETUP_MODE" = 1 ]; then
    cat <<'ADVICE'
  This server has no admin account besides root, so the panel is in setup
  mode: log in as root with the claim token and create your admin account
  (Server setup > Admin user). Root is then logged out for good, and you log
  in as that account.
ADVICE
    has_password root || cat <<'ADVICE'

  Root has no password either, so it can't log in. Give it one first:
    sudo passwd root
ADVICE
  else
    cat <<'ADVICE'
  Log in with a server account in the sudo group. Root can't log in.
ADVICE
  fi
}

# ───────────────────────── upgrade and repair ─────────────────────────

INSTALLED_VERSION=""
# Set once the upgrade has touched something, so a failure knows what to undo.
SWITCHED=0
DB_BACKUP=""

# config_value KEY: first `KEY = value` in the config, quotes stripped (same
# reader as panelctl; the installer writes one key per line).
config_value() {
  sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*\"\{0,1\}\([^\"]*\)\"\{0,1\}[[:space:]]*\$/\1/p" "$ETC_DIR/config.toml" | head -n 1
}

# root_only_writable FILE: owned by root, and neither group nor others can
# write it.
root_only_writable() {
  local mode
  [ "$(stat -c '%u' "$1")" = 0 ] || return 1
  mode=$(stat -c '%a' "$1")
  [ $((8#$mode & 8#022)) -eq 0 ]
}

# load_release_source: release_url and release_pubkey under [updates] send
# upgrades to another release server, checked with another signing key: the
# update test's local server, or a mirror. Taken only from a config that
# only root can change, and a key file the same; whoever can write those can
# already replace this script, so it opens no new way in. --release-url on
# the command line still wins.
load_release_source() {
  local url key
  url=$(config_value release_url)
  key=$(config_value release_pubkey)
  [ -n "$url$key" ] || return 0
  [ -n "$url" ] && [ -n "$key" ] || die "[updates] in $ETC_DIR/config.toml needs both release_url and release_pubkey, or neither"
  [[ "$url" == https://* ]] || die "[updates] release_url must start with https://"
  root_only_writable "$ETC_DIR/config.toml" || die "$ETC_DIR/config.toml can be changed by someone other than root; not trusting its release source"
  [[ "$key" == /* ]] && [ -f "$key" ] && root_only_writable "$key" \
    || die "[updates] release_pubkey must be a file only root can change: $key"
  [ "$RELEASE_URL" != "$DEFAULT_RELEASE_URL" ] || RELEASE_URL="$url"
  RELEASE_PUBKEY_PEM=$(cat "$key")
  warn "Releases come from $RELEASE_URL, checked with the key in $key ([updates] in $ETC_DIR/config.toml)"
}

in_manifest() { grep -qxF -- "$1"$'\t'"$2" "$MANIFEST"; }

# replace_file SRC DEST MODE: install or update one of the panel's own files.
# A file that exists but isn't in the manifest belongs to someone else.
replace_file() {
  local src="$1" dest="$2" mode="$3"
  if [ -e "$dest" ]; then
    in_manifest file "$dest" || die "$dest exists and is not the panel's; refusing to overwrite it"
    cmp -s "$src" "$dest" && return 0
  else
    in_manifest file "$dest" || record file "$dest"
  fi
  install -m "$mode" -o root -g root "$src" "$dest"
}

# sync_system_files: the PAM file, units and panelctl link as the current
# release ships them.
sync_system_files() {
  replace_file "$OPT_DIR/current/share/pam.d-panel" "$PAM_FILE" 0644
  # Releases before the browser terminal didn't have it; an upgrade adds it.
  replace_file "$OPT_DIR/current/share/pam.d-panel-terminal" "$PAM_TERMINAL_FILE" 0644
  replace_file "$OPT_DIR/current/share/panel-helper.service" "$UNIT_DIR/panel-helper.service" 0644
  replace_file "$OPT_DIR/current/share/panel-api.service" "$UNIT_DIR/panel-api.service" 0644
  if [ ! -L "$PANELCTL_LINK" ]; then
    [ -e "$PANELCTL_LINK" ] && die "$PANELCTL_LINK exists and is not the panel's"
    in_manifest link "$PANELCTL_LINK" || record link "$PANELCTL_LINK"
    ln -s "$OPT_DIR/current/bin/panelctl" "$PANELCTL_LINK"
  fi
  systemctl daemon-reload
}

# switch_release V: repoint `current` atomically (rename over the old link).
switch_release() {
  ln -sfn "releases/$1" "$OPT_DIR/current.new"
  mv -Tf "$OPT_DIR/current.new" "$OPT_DIR/current"
}

restart_panel() {
  # A release that crash-looped hits systemd's start limit, and then even a
  # rollback's restart is refused until the failure is cleared.
  systemctl reset-failed panel-helper.service panel-api.service 2>/dev/null || true
  # Only our own units. Restarting the helper ends every panel session.
  systemctl restart panel-helper.service panel-api.service
}

# backup_db: with the API stopped, copy its SQLite files aside, so a new
# release's migrations can be undone by restoring them.
backup_db() {
  systemctl stop panel-api.service
  if [ ! -d "$STATE_DIR/backups" ]; then
    record dir "$STATE_DIR/backups"
    install -d -m 0700 -o root -g root "$STATE_DIR/backups"
  fi
  DB_BACKUP="$STATE_DIR/backups/$INSTALLED_VERSION"
  rm -rf "$DB_BACKUP"
  install -d -m 0700 -o root -g root "$DB_BACKUP"
  local f
  for f in "$API_DATA_DIR"/panel.db "$API_DATA_DIR"/panel.db-wal "$API_DATA_DIR"/panel.db-shm; do
    [ -e "$f" ] && cp -a "$f" "$DB_BACKUP/"
  done
  ok "Database backed up to $DB_BACKUP"
}

restore_db() {
  [ -n "$DB_BACKUP" ] && [ -d "$DB_BACKUP" ] || return 0
  systemctl stop panel-api.service || true
  rm -f "$API_DATA_DIR"/panel.db "$API_DATA_DIR"/panel.db-wal "$API_DATA_DIR"/panel.db-shm
  # File by file: `cp -a backup/. data/` would also copy the backup folder's
  # owner (root, 0700) onto the API's data folder and lock the API out.
  local f
  for f in "$DB_BACKUP"/panel.db*; do
    [ -e "$f" ] && cp -a "$f" "$API_DATA_DIR"/
  done
}

# rollback: back to the release that was running, with its database.
rollback() {
  trap - ERR
  warn "Rolling back to $INSTALLED_VERSION"
  if [ "$SWITCHED" = 1 ]; then
    switch_release "$INSTALLED_VERSION"
    sync_system_files || true
  fi
  restore_db || true
  restart_panel || true
  if panel_ready; then warn "Panel $INSTALLED_VERSION is running again; nothing was upgraded."
  else warn "Panel $INSTALLED_VERSION did not come back either. Check: sudo panelctl doctor"; fi
}

# prune_releases: keep the running release and the one before it (for a
# manual rollback); older ones and their database backups go.
prune_releases() {
  local d name
  for d in "$OPT_DIR"/releases/*/; do
    name=$(basename "$d")
    [ "$name" = "$VERSION" ] || [ "$name" = "$INSTALLED_VERSION" ] || rm -rf -- "$d"
  done
  for d in "$STATE_DIR"/backups/*/; do
    [ -d "$d" ] || continue
    name=$(basename "$d")
    [ "$name" = "$INSTALLED_VERSION" ] || rm -rf -- "$d"
  done
}

do_upgrade() {
  step "Upgrading $INSTALLED_VERSION → $VERSION"
  trap 'rollback; die "the upgrade failed part-way and was rolled back"' ERR
  local dest="$OPT_DIR/releases/$VERSION"
  # Left over from an earlier failed upgrade, or an older release being
  # reinstalled: never the running one, since VERSION differs from it.
  rm -rf -- "$dest"
  in_manifest dir "$dest" || record dir "$dest"
  cp -a "$RELEASE_SRC" "$dest"
  chown -R root:root "$dest"
  chmod -R go-w "$dest"
  ok "Release in $dest"
  backup_db
  SWITCHED=1
  switch_release "$VERSION"
  sync_system_files
  # Installs from before driver packs have no folder for them yet.
  make_dir "$DRIVER_PACKS_DIR" 0700 "$PANEL_USER:$PANEL_USER"
  restart_panel
  trap - ERR
  if ! panel_ready; then
    warn "Panel $VERSION did not become healthy within ${HEALTH_WAIT_SECONDS}s"
    rollback
    die "upgrade to $VERSION failed; see: journalctl -u panel-api -u panel-helper"
  fi
  prune_releases
  ok "Panel $VERSION is running (everyone was logged out)"
  say "  Previous release kept for rollback: $OPT_DIR/releases/$INSTALLED_VERSION"
}

do_repair() {
  step "Repairing Panel $INSTALLED_VERSION"
  [ -L "$OPT_DIR/current" ] && [ -f "$OPT_DIR/current/VERSION" ] \
    || die "the installed release is missing. Remove with: sudo $OPT_DIR/releases/*/bin/panelctl uninstall, then install again"
  create_user
  make_dir "$OPT_DIR" 0755 root:root
  make_dir "$ETC_DIR" 0750 root:"$PANEL_USER"
  make_dir "$ETC_DIR/tls" 0750 root:"$PANEL_USER"
  make_dir "$STATE_DIR/api" 0700 "$PANEL_USER:$PANEL_USER"
  make_dir "$DRIVER_PACKS_DIR" 0700 "$PANEL_USER:$PANEL_USER"
  chown root:"$PANEL_USER" "$ETC_DIR/config.toml"
  chmod 0640 "$ETC_DIR/config.toml"
  if [ -f "$ETC_DIR/tls/cert.pem" ] && [ -f "$ETC_DIR/tls/key.pem" ]; then
    chown root:"$PANEL_USER" "$ETC_DIR/tls/key.pem" "$ETC_DIR/tls/cert.pem"
    chmod 0640 "$ETC_DIR/tls/key.pem"
    ok "Certificate present"
  else
    rm -f "$ETC_DIR/tls/cert.pem" "$ETC_DIR/tls/key.pem"
    write_tls
    warn "The certificate was missing and has been regenerated: its fingerprint changed"
  fi
  if [ ! -e "$STATE_DIR/claimed" ] && [ ! -f "$STATE_DIR/claim-token" ]; then
    local tmp="$WORK_DIR/claim-token"
    head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' >"$tmp"
    in_manifest file "$STATE_DIR/claim-token" || record file "$STATE_DIR/claim-token"
    install -m 0600 -o root -g root "$tmp" "$STATE_DIR/claim-token"
    warn "The panel is unclaimed and had no claim token; new token: $(cat "$STATE_DIR/claim-token")"
  fi
  sync_system_files
  ok "PAM service, systemd units, panelctl"
  systemctl enable panel-helper.service panel-api.service >/dev/null 2>&1
  restart_panel
  if panel_ready; then ok "The panel answers"
  else die "the panel still doesn't answer after the repair. Check: journalctl -u panel-api -u panel-helper"; fi
}

# existing_install: a re-run on an installed server upgrades or repairs,
# never installs a second copy.
existing_install() {
  INSTALLED_VERSION=$(cat "$OPT_DIR/current/VERSION" 2>/dev/null || echo unknown)
  [ -f "$MANIFEST" ] || die "$OPT_DIR exists but there is no install manifest; it wasn't installed by this script"
  [ -f "$ETC_DIR/config.toml" ] || die "$ETC_DIR/config.toml is missing; can't repair or upgrade. Remove with: sudo panelctl uninstall"
  PORT=$(config_value port)
  BASE_PATH=$(config_value base_path)
  load_release_source
  ok "Panel $INSTALLED_VERSION is installed (port $PORT)"
  check_tools
  # Upgrades and repairs are judged by the health check, which needs curl.
  have curl || die "curl is needed to check the panel after a repair or upgrade; install it first"
  if [ "$REPAIR" = 1 ]; then
    WORK_DIR=$(mktemp -d /tmp/panel-install.XXXXXX)
    step "Plan"
    say "  Restore the panel's user, folders, permissions, PAM file, units and"
    say "  panelctl from release $INSTALLED_VERSION, then restart panel-helper and"
    say "  panel-api. Config, database and audit log are kept as they are."
    [ "$DRY_RUN" = 1 ] && { say ""; say "Dry run: nothing was changed."; exit 0; }
    confirm "Repair?"
    do_repair
    return
  fi
  check_disk
  obtain_release
  if [ "$VERSION" = "$INSTALLED_VERSION" ]; then
    say ""
    say "Panel $VERSION is already the installed release; nothing to upgrade."
    say "Something broken? sudo panelctl repair     Checks: sudo panelctl doctor"
    exit 0
  fi
  step "Plan"
  say "  Upgrade $INSTALLED_VERSION → $VERSION:"
  say "    install $OPT_DIR/releases/$VERSION and back up the database"
  say "    switch $OPT_DIR/current, update the PAM file and units if they changed"
  say "    restart panel-helper and panel-api (everyone is logged out)"
  say "    roll back automatically if the new release isn't healthy in ${HEALTH_WAIT_SECONDS}s"
  say "  Config, certificate, claim and audit log are kept. Nothing else is touched."
  [ "$DRY_RUN" = 1 ] && { say ""; say "Dry run: nothing was changed."; exit 0; }
  confirm "Upgrade?"
  do_upgrade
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
    existing_install
    exit 0
  fi
  [ "$REPAIR" = 0 ] || die "--repair: the panel is not installed"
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
  confirm "Install?"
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
  write_setup_mode
  write_system_files
  start_services
  open_firewall
  trap - ERR
  wait_healthy
  print_summary
}

main "$@"
