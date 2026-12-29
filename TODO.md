# Panel: Implementation TODO

Work through the list in order. Each phase ends with an exit check that must pass before the next phase begins. See `PLAN.md` for the reasoning behind each item.

Legend: `[ ]` todo · **(H)** = code in the root helper (gets extra review) · **(S)** = security-critical

---

## Phase 0: Skeleton

- [x] `git init`, add `.gitignore`, `README.md`, `SECURITY.md`
- [x] `LICENSE`: AGPL-3.0-only (anyone who runs a modified panel as a service must share their changes)
- [x] Set up the bun workspace and Turborepo with `apps/web`, `apps/api`, `apps/helper`, `packages/protocol`, and `installer/`
  - `packages/ui` deferred: UI primitives live in `apps/web/src/components/ui` until a second app needs them
- [x] `apps/web`: Vite + React + TS + Tailwind v4 + TanStack Router/Query, playbook layout (`features/<domain>/` slices, `lib/api` with zod-checked envelopes), brand kit (tokens with measured contrast, fonts, highlight, focus, scrollbars), light/dark theme, app shell with roadmap nav, dev-only `/dev/components`, base path via `<base href>` filled in by the API
- [x] `apps/api`: NestJS on the Fastify adapter, strict TOML config loader (`/etc/panel/config.toml`, `PANEL_CONFIG` override, refuses to start without TLS outside dev), playbook conventions (response envelope, numeric error codes, XSS pipe + strict ValidationPipe, Winston, `/api/v1` URI versioning), helmet, validated trust-proxy, `/api/v1/health` and `/api/v1/liveness`, helper behind a `HELPER_RPC` token, serves the SPA
- [x] `apps/helper`: Go module with `cmd/panel-helper`, `internal/rpc` (strict newline-JSON RPC, method registry, roles, 1 MiB cap, timeouts, SO_PEERCRED check), `internal/execx` (no-shell exec wrapper), `internal/ops/system` (`system.ping`, `system.info`), fuzz test
- [x] `packages/protocol`: RPC methods in JSON Schema, generated TS types (json-schema-to-typescript) and Go structs (go-jsonschema) via `bun run gen`
- [x] Dev environment: Docker dev container on Debian 12 instead of Multipass/Vagrant (Docker is what the dev machine has). It runs the helper as root and the API as `panel`, like production. Full systemd VMs come in Phase 1 for installer tests
- [x] CI (GitHub Actions, bun, actions pinned by SHA): lint, type-check, tests, route-tree drift check, generated-code drift check, `go vet` + gofmt + `staticcheck` + `gosec`, 60 s fuzz, helper build for linux/amd64 and linux/arm64, dev-container end-to-end health check
- [x] **Exit:** `bun run dev` shows the web shell, the API reports `/api/v1/health`, and the helper binary builds for both architectures. Also verified in the dev container: API ↔ helper over the socket, non-`panel` users rejected by SO_PEERCRED

---

## Phase 1: Foundation (install → login → uninstall)

### Helper core (H)(S)
- [x] Unix socket at `/run/panel/helper.sock`, mode 0660, group `panel`
- [x] Check `SO_PEERCRED` and reject any peer whose uid is not `panel`
- [x] JSON-RPC framing (newline-delimited JSON or length-prefixed), with a maximum message size and per-call timeout
- [x] Method registry plus schema validation. Unknown method means reject. Unknown fields mean reject
- [x] `exec` wrapper: absolute paths only, no shell, capped stdout/stderr, timeout, clean environment
- [x] Fuzz test for the request parser (`go test -fuzz`)

### Authentication (H)(S)
- [x] `auth.login(username, password, remoteIp)` runs PAM with the `panel` service file at `/etc/pam.d/panel` (`@include common-auth`, `common-account`)
- [x] Role resolution: admin if the user is in any configured group (`sudo`, `admin`, `wheel`), otherwise viewer
- [x] Root policy: deny unless `allow_root = true` (allowed by default since Phase 8 › 8.2; installs from before keep their `false`)
- [x] Ticket store: random 256-bit ticket mapped to {user, role, issuedAt, lastAuthAt}, 30 min idle / 12 h absolute, kept in memory by hash, bounded
- [x] Claim token checked **in the helper** (`/var/lib/panel/claim-token`, deleted on first successful login; `/var/lib/panel/claimed` marker), so a compromised API can't skip it. Root may claim a fresh server; after that the root policy applies
- [x] Helper-side backstop limiter: 10 failures per user per 15 min, shared budget for claim-token guesses
- [x] Destructive methods need a password check within the last 5 min (`reauth_required`)
- [x] `auth.logout(ticket)`, `auth.reauth(ticket, password)` (refreshes `lastAuthAt`)
- [x] Audit writer (H): append-only `/var/lib/panel/audit.log` owned by root, plus journald (fail2ban-friendly `audit` lines); every admin or destructive call is audited by the RPC server itself

### API auth layer (S)
- [x] Login endpoint; the claim token is enforced by the helper while `/var/lib/panel/claimed` does not exist
- [x] Rate limiting per IP and per username with exponential backoff (in memory), fail2ban-friendly `panel login failed user= ip=` lines
- [x] Session table in SQLite (`node:sqlite`, hashed ids) with an opaque `HttpOnly; Secure; SameSite=Strict` `__Host-` cookie, 30 min idle and 12 h absolute, kept in step with the helper ticket
- [x] CSRF: per-session token in `X-CSRF-Token` on every mutating route, plus an Origin check (also on login)
- [x] Security headers (HSTS, CSP without inline scripts, XFO deny, Referrer-Policy, nosniff) via helmet
- [x] Optional IP allowlist enforced before routing (validated CIDRs)
- [x] Serve the SPA from the API under the configured random base path

### Web shell
- [x] Login page (with a claim-token field on the first run, or when the API answers 1005)
- [x] App layout: sidebar, top bar with user, role, and logout (server name arrives with monitoring in Phase 2)
- [x] Dashboard route plus a route guard (`_app` redirects to `/login?next=` with a same-app-only `next`; any 1001 from the API clears the cache and returns to login)

### Installer (S)
- [x] `install.sh` pre-flight: OS and version, architecture, systemd, root, disk space, port check (`ss -ltn`) with suggestion of the next free port
- [x] Detection: nginx, docker, pm2, ufw (active/inactive), firewalld, nftables, certbot, and existing panels (Cockpit :9090, Webmin :10000, aaPanel, CloudPanel)
- [x] Plan printout plus `--dry-run`, `--yes`, `--port`, `--path`, `--version` (also `--tarball`, `--sha256`, `--release-url`, `--force-os`)
- [x] Download the tarball, verify the SHA-256 checksum and signature, abort on mismatch. The signature is Ed25519 over `SHA256SUMS`, checked with `openssl` (already on every server) instead of minisign
  - [x] Real release signing key (private half only in the `PANEL_SIGNING_KEY` Actions secret), its public key and the GitHub Releases URL in `install.sh`
- [x] Write the manifest **before** each step (`/var/lib/panel/install-manifest`, one tab-separated `kind value` line per change, so bash can read it without jq)
- [x] Create the `panel` system user (`--system --no-create-home --shell /usr/sbin/nologin`)
- [x] Unpack to `/opt/panel/releases/<v>`, point the `current` symlink, set up the private Node runtime
- [x] Generate the config with a random base path (no shared secret is needed: sessions are random ids stored hashed, and the claim token lives in the helper's state)
- [x] Self-signed certificate (P-256) with SANs for every public IPv4/IPv6 address and the hostname
- [x] systemd units: `panel-helper.service` (root, `NoNewPrivileges=yes` is safe because root PAM reads `/etc/shadow` directly. Use `ProtectSystem=full` rather than `strict`, because ufw and crontab need to write under `/etc`. Then tighten it phase by phase with `ReadWritePaths`. Phase 3: now `ProtectSystem=yes`, since `full` plus `ReadWritePaths=/etc` doesn't reopen `/etc` on systemd 252; changing commands run outside the sandbox in transient units via `systemd-run`) and `panel-api.service` (User=panel, `CPUQuota=20%`, `MemoryMax=300M`, `Nice=10`, `IOSchedulingClass=idle`, `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `NoNewPrivileges=yes`)
- [x] `systemctl daemon-reload && systemctl enable --now panel-helper panel-api`, touching no other unit
- [x] Add a UFW rule **only if UFW is active**. Otherwise print firewall guidance, including the cloud firewall reminder
- [x] Print the URL, certificate fingerprint, claim token, and SSH tunnel command
- [x] Idempotency: a re-run on an installed server upgrades to the newest release, says "nothing to upgrade" on the same one, or with `--repair` restores the panel's files and services. Installing over data kept by `uninstall --keep-data` still stops with a clear message
- [x] Trim the release tarball: 156 MB → 58 MB by installing only the API's production dependencies in a clean stage
- [x] Never call apt unless `--allow-apt` is given, and then use `DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l`

### panelctl CLI
- [x] `status`, `url`, `reset-token`, `allow-root on|off`, `doctor` (prints checks), `uninstall [--keep-data]`

### Uninstaller (S)
- [x] Reverse the manifest, and refuse any path outside `/opt/panel`, `/etc/panel`, `/var/lib/panel`, `/var/log/panel`, the panel's units, and `/usr/local/bin/panelctl`
- [x] Remove the UFW rule only if the manifest says the panel added it

### Zero-disruption test harness (release gate)
- [x] Fixture VM provisioning: nginx with a site, postgres, redis, docker with 3 containers, and a pm2 app (`installer/test/fixture-vm.sh`, run on GitHub's runner VMs). The Debian containers carry nginx, redis, a systemd app and active UFW
- [x] `snapshot.sh`: record PIDs and start times of all non-panel services, container `StartedAt` values, `ss` connection counts, `nginx -T` hash, `/etc/docker/daemon.json` hash, `ufw status` output, and `dpkg -l` hash
- [x] Test: snapshot, install, snapshot, compare (only additions owned by the panel are allowed). Repeat for uninstall, where the result must match the original snapshot
- [x] Run on Ubuntu 22.04, Ubuntu 24.04, Debian 12, and Debian 13 (plus Ubuntu 24.04 on arm64), in CI on every change (`.github/workflows/install-test.yml`)
- [x] **Exit:** install, log in, and uninstall on every fixture with zero diffs (also upgrade, rollback of a broken upgrade, and repair). First green run: PR #1, 2026-12-21

---

## Phase 2: Monitoring

- [x] Sampler service in the API: CPU (total and per core from `/proc/stat`), memory and swap (`/proc/meminfo`), load and uptime, network (`/proc/net/dev`), disk I/O (`/proc/diskstats`), filesystems (`statfs` on real mounts, skipping tmpfs/overlay/squashfs)
- [x] Adaptive rate: 2 s while any WebSocket client is subscribed, 60 s otherwise
- [x] WebSocket gateway with topic subscriptions (`metrics.live`), auth from the session cookie, and an Origin check
- [x] Process list: top N by CPU and memory from `/proc/<pid>`, handling `hidepid` mounts gracefully
- [x] System info: OS, kernel, hostname, virtualization (`systemd-detect-virt` through the helper), public IPs
- [x] History table `metrics(server_id, ts, metric, value)`, with 24 h at 60 s resolution in this phase
- [x] Dashboard UI: uPlot live charts (CPU, memory, network, disk I/O) with 1/6/24 h history and a table view, disk usage bars, load and uptime tiles, process table, hostname in the top bar. Falls back to polling while the socket is down
- [x] Storage tile next to Memory: how full `/` is (or the biggest disk when `/` isn't listed), with "Getting full" / "Almost full" at 80 / 90%
- [x] Measure the panel's own CPU and memory on a 1 vCPU / 1 GB machine and confirm the budgets in `PLAN.md` section 2.4 (measured in a container limited to 1 vCPU / 1 GB with a 30-minute dashboard soak; all within budget after trimming the release from 208 to 143 MB)
  - [x] Confirm on a real VPS with `sudo panelctl status`: a 4 vCPU / 8 GB Ubuntu 24.04 production server (Docker, Nginx) showed panel-api 54 MiB, panel-helper 2 MiB, 143 MB on disk (2026-12-22)
- [x] **Exit:** 2 weeks of daily use on your own servers, with gaps logged as issues. Closed early by the owner on 2026-12-22, after the panel ran on two real servers (one in production) and the gaps found there were fixed in v0.2.2. Keep logging new gaps as issues

---

## Phase 3: Provisioning engine + Server setup wizard (workflow steps 1–5)

### Recipe engine (H)(S)
- [x] Recipe format (YAML) with `detect`, `inputs` (typed schema), `plan`, `apply`, `verify`, `rollback`, and a JSON Schema in `packages/protocol` to validate it
  - [x] Format, typed inputs and strict loading (`apps/helper/internal/recipes`). Changed from the plan: there is no separate `detect`/`verify` language. Each step kind checks whether it is already satisfied, and a recipe's state (done / partial / todo) is derived from its plan. Recipes are validated in Go (strict decode, unknown fields rejected, tested at build time), not by a JSON Schema
  - [x] `apply`, `rollback`: each step kind has an executor and an undo (`internal/recipes/apply.go`)
- [x] Recipes ship inside the signed release. Changed from the plan: they are compiled into the helper binary (`go:embed`), not files under `/opt/panel/current/recipes/`, so there is nothing on disk to modify and no separate signature check to get wrong
- [x] Primitive steps in the helper, each with validation and an audit entry:
  - Done so far, each with plan, apply and undo: `apt.install` (lock wait, `NEEDRESTART_MODE=l`, keeps edited configs; `conflicts` block the plan), `apt.upgrade` (refreshes lists; can't be undone; says when a reboot is needed), `apt.repo` (a repository built into the helper: Docker's, with its key embedded and its fingerprint checked at build time), `file.write` (allowed drop-in directories, managed marker, backup, atomic write, explicit mode, `optional`/`parents`), `service.enable` (`enable --now`), `service.reload`/`service.restart` (only after an earlier change; `sshd -t` first for ssh), `timezone.set`, `hostname.set` (and `/etc/hosts`), `swap.file` (0600 first, fstab line, keeps 1 GiB of disk free), `user.create` (password through chpasswd's stdin, never on a command line or in the journal), `user.groups`, `ssh.key`, `firewall.allow`/`limit`/`enable` (lockout guard), and guards that change nothing but stop a plan that could lock you out (`guard.admin-user`, `guard.ssh-key-login`) or disrupt running work (`guard.docker-idle`), plus `go.install`, `node.install`, `pm2.install`, `postgres.database`/`mariadb.database`, `ssh.port` and the web steps below. Root and service accounts are refused as targets. One audit entry per job, not per step; the journal holds the steps
  - Changed from the plan: no generic `apt.addRepo(url, keyUrl, fingerprint)`. A recipe names a repository the helper knows (`apt.repo: docker`), so no recipe can point apt at an arbitrary URL
  - [x] `apt.update`, `apt.upgrade` (fresh-server mode only), `apt.install(pkgs)`, `apt.remove(pkgs)`: package names from the recipe only, `NEEDRESTART_MODE=l`, waits for the dpkg lock with progress
  - [x] `apt.addRepo(name, url, keyUrl, keyFingerprint)`: signed-by keyring in `/etc/apt/keyrings`, fingerprint must match
  - [x] `file.write(path, template, vars)`: allowed path prefixes only, adds the managed marker, backs up the old file if one exists, atomic write
  - [x] `file.symlink`, `file.remove` (managed files only), `dir.ensure(path, owner, mode)`
    - Links only in `/etc/nginx/sites-enabled/` to `/etc/nginx/sites-available/`; a foreign file or link there blocks. `file.remove` only takes a file whose first line is the panel's marker, and keeps it for undo. `dir.ensure` only under `/var/www/` and `/srv/`; undo removes the folder only if it is still empty, or puts the old mode and owner back
  - [x] `service.enable|start|reload|restart(unit)`: restart is only allowed for units the recipe installed
  - [x] `run.asUser(user, argv, cwd, env)`: runs as a non-root user, for nvm, pm2, git, and builds
    - Changed from the plan: an executor method (`RunAs`: a `systemd-run --uid` unit in the user's home with `NoNewPrivileges`), not a step a recipe can give any command to. Steps that need it (`node.install`, `pm2.install`, `postgres.database`) build their own fixed commands. git and builds use it in Phase 4
  - [x] `user.create`, `user.addToGroup`, `ssh.addKey`, `ssh.configure` (drop-in in `/etc/ssh/sshd_config.d/`, `sshd -t`, reload)
  - [x] `ufw.allow|enable` (with lockout guard), `sysctl.set`, `swap.create`, `timezone.set`, `hostname.set`
    - `sysctl.set`: numeric values only, applied with `sysctl -w` and kept in `/etc/sysctl.d/60-panel-<recipe>.conf`; undo writes the previous values back
  - [x] `nginx.test`, `nginx.reload`, `certbot.certonly(domains, webroot, staging)`, `certbot.delete(name)`
    - As `nginx.test`, `nginx.reload` (only after an earlier change; `nginx -t` first, also before any reload of nginx.service), `certbot.cert` (webroot, one domain, staging option, no email; undo deletes the certificate; sites now get theirs through certbot's nginx plugin, and `certbot.install` adds it to the vhost) and `certbot.delete` (can't be undone). Used by the `site` and `site-remove` recipes (Phase 4). Unit-tested only
  - [x] `http.check(url, expect)`, `dns.check(domain, expectedIps)`
    - `http.check` runs after the changes (only when there are some) and fails the job, so everything is rolled back, on a wrong status; no redirects followed. `dns.check` is a guard: it blocks with registrar instructions when the domain has no record or points elsewhere; the expected addresses are the server's public interface addresses (behind NAT it can't compare and says so). Unit-tested only
- [x] Template renderer: only validated typed values can be inserted. Reject `;`, `{`, `}`, quotes, newlines, and control characters in any value that ends up in a config. Fuzz test it (`{{ name }}` only; also rejects `$`, backticks, `\` and `#`)
- [x] Planner: from recipe + inputs + detected state, produce a plan (packages, files with full content or diff, commands, service changes) without changing anything (helper RPC `recipe.list`, `recipe.get`, `recipe.plan`; every step kind plans)
- [x] Job runner: background jobs, live output streamed to the API, one package-manager job at a time, survives an API restart, status in SQLite (`internal/jobs`). Changed from the plan: jobs run in the helper, so an API restart can't touch them, and their record is the helper's change journal (`/var/lib/panel/journal.jsonl`), not SQLite. The API reads it over RPC (`job.get` with live output after a line number, `job.list`). Apply re-plans and refuses if the plan's hash differs from the one previewed. Each changing command runs in its own transient unit (`systemd-run`), so dpkg keeps going if the helper restarts
- [x] Rollback: on any failed step, run the rollback steps of the completed steps in reverse and report the exact failed step. Also when every step ran but planning again still finds changes. Tested on a real Debian 12 systemd container inside the helper's own sandbox (`internal/jobs/system_integration_test.go`, build tag `systemintegration`)
- [x] Change journal: every job with its inputs, steps, files written (with backups), and result. Undo where possible
  - [x] Journal written before each step (synced), with each step's undo action; jobs cut off by a helper restart are marked interrupted on the next start; replaced files copied to `/var/lib/panel/job-backups/<job>/` (not `backups/`, which updates prune)
  - [x] Undo a finished job (`job.undo`, `POST /jobs/:id/undo`): only the newest successful job of its recipe, not twice, and only if a fresh plan shows nothing it wrote was changed since. Reloads run last; a restart of a unit the undo removed is skipped. Tested end to end in systemd containers (fail2ban and firewall apply + undo, drift refusal)

### API + UI for provisioning
- [x] Endpoints: list catalog (with detected state), get recipe form, create plan, apply plan (admin + re-auth), job status/stream, journal (`app/setup`, ENDPOINTS.md). Job output is polled (`GET /jobs/:id?after=<line>`, once a second while running) rather than pushed over the live socket; new helper error codes `not_found` (404, 3001) and `conflict` (409, 3003: busy, server changed since the preview, nothing to do)
- [x] Generic form renderer driven by the recipe's input schema (so new recipes need no new UI code). The form starts from the inputs of the recipe's last successful job, and the catalog judges each recipe's state against those inputs, not the defaults
- [x] Plan preview screen: packages, file contents/diffs, commands, services, with a clear "Apply" button. A 409 (server changed) re-plans and shows the new preview; 1006 asks for the password in a dialog and retries
- [x] Job screen: live terminal-style output, step checklist with ✓/✗, plain-English error explanations for common failures
  - [x] Live output that follows the newest line, step checklist with each step's state, error and undo, a plain-English summary per job state
  - [x] Explanations for common failures (dpkg lock held, no network or DNS, package not found, disk full, interrupted dpkg, unmet dependencies, sshd config rejected): `jobs.Explain`, shown as each failed step's `hint`
- [x] "What has the panel changed?" journal page with undo
  - [x] Change history on the setup page (admin only), each job linking to its page
  - [x] Undo a finished job (job page: confirm, then password)

### Fresh-server mode + first login (S)
- [x] Installer detects a fresh server and enables **setup mode** (`/var/lib/panel/setup-mode`, in the manifest). Changed from the plan: the test is only "no account besides root in `sudo`, `admin` or `wheel` that has a password" (Ubuntu images' key-only `ubuntu` sudoer can't log in to the panel, so it doesn't count; if root has no password either, the installer says to set one). A web server or Docker doesn't matter: what setup mode unlocks is root's login, and that is only needed when there is no other admin
- [x] In setup mode, root may log in, always with the claim token (kept until setup ends, so a closed tab can come back), and the session is setup-only: the helper lets it plan anything but only apply `admin-user`. When that job succeeds, or any admin logs in, setup mode ends for good: marker and token deleted, root's sessions logged out, root refused from then on. The login page then says which account to use
- [x] Wizard progress is saved, so it can resume after a reboot or a closed tab: nothing to save, since each step's state is read from the server (and the journal's last inputs)
- [x] On an existing server, the wizard shows every step as detected ("done", "partly done", "not set up", "blocked" with the reason) and only offers the missing ones. The catalog is a numbered checklist in setup order

### Wizard steps (each one is a recipe)
- [x] **1. Base system:** `apt update && upgrade` (fresh only), timezone, hostname, swap file sized to RAM (builds of npm, Docker, and Go run out of memory on 1 GB VPSs without it), unattended security upgrades. Offer a reboot if the kernel was updated
  - [x] Recipes `system-upgrade` (any server, not only fresh ones: it is shown and run on request; since 8.5 it lives on Settings › Server updates, not the setup page), `timezone`, `hostname` (and cloud-init's `preserve_hostname`), `swap` (sized to memory by default: twice the memory up to 2 GiB of it, else the same, 1 to 4 GiB; or a size you pick; a server with 90% of it already is left alone), `unattended-upgrades`, `essentials`
  - [x] Reboot: after an upgrade that needs one, the job output says so and the dashboard shows which packages asked, with "Restart the server" for admins (confirm, then password; `system.reboot`, `POST /system/reboot`). The panel never restarts the server by itself
- [x] **2. Admin user:** create the user, add to `sudo`, require a strong password (strength check + generator), then let the user choose a login method:
  - [x] Recipe `admin-user`: username, password (10+ characters, generator and strength guide in the form), optional SSH public key (checked: type, base64 body, no private keys or options). An existing account is just added to `sudo`
    - Shown as done whenever the server has an admin account besides root (a member of an admin group), even one made in the terminal (`done_with_admin` in the recipe)
  - [x] **SSH key:** paste a public key. "Check the key works" is the `ssh-hardening` recipe's guard: turning passwords off is blocked until an admin has logged in with a key in the last 7 days (sshd's journal), and the block says how. Changed from the plan: no live wait on the page
  - [x] **Password:** keep password login, explain the risk once, and apply protections that can each be switched off: stricter fail2ban sshd jail, `ufw limit` on the SSH port (an optional SSH port change was here; removed in 8.5)
    - [x] fail2ban (`fail2ban` recipe, systemd backend, retries and ban time to choose) and `ufw limit` (in `firewall`, on by default)
    - Removed in 8.5: the SSH port change (`ssh-port`). Too risky for a server that may be in production (one wrong step locks the admin out) for no real security. Servers where it was applied keep its drop-in and journal entries; see 8.5. What it did: first SSH listens on the new port next to the old (the firewall lets it in first, rate-limited like SSH if SSH is; `LogLevel VERBOSE` logs which port each connection used), then, once a connection through the new port is on record, a second apply makes it the only one. Ubuntu's socket-activated SSH (22.10+) is restarted through `ssh.socket`. The fail2ban jail now bans on every port, so a moved SSH stays covered
  - [x] Either way: offer `PermitRootLogin no` (`ssh-hardening`: `10-panel-*.conf` drop-ins that sort before cloud-init's, `sshd -t`, reload; blocked until an admin besides root exists)
  - [x] Dashboard widget: failed SSH logins and banned IPs, with a "switch to SSH keys" action
- [x] **3. Firewall:** UFW allowing the current SSH port(s) (from `sshd -T`) + 80 + 443 + the panel port (from the config), lockout guard, then enable. fail2ban for sshd
- [x] **4. Docker:** Docker Engine + Compose plugin from the official repo, set log size limits in `daemon.json` (safe here because no containers exist yet; on servers with running containers, only show the advice), add the admin user to the `docker` group with a clear note that this is root-equivalent access
  - [x] Software set up outside the panel counts as done (`set_up_when` in a recipe): Docker in any form (docker-ce, docker.io, the snap) and MySQL or MariaDB show "Already set up" instead of a blocked warning
  - [x] Switch an existing docker.io server to Docker's own packages (recipe `docker-switch`, listed only where docker.io is installed): downloads Docker's packages first while everything runs (a failed download changes nothing), writes down the running containers, stops them (30 s grace each), removes docker.io (not purge: images, volumes and /etc/docker stay), installs Docker's packages, starts the same containers again. If Docker's packages fail to install, it puts docker.io back and starts the containers. Container test: `run-docker-switch-test.sh` (Debian 12, Ubuntu 24.04)
  - `docker` recipe (blocked if `docker.io`/`podman-docker` and friends are installed, or if its restart would restart running containers) and `docker-access`
- [x] **5. Packages:** a checklist of what the user's stack needs:
  - [x] Git (always), build-essential (`essentials`, `build-tools`)
  - [x] Nginx, Certbot (`web-server`)
  - [x] Node.js via **nvm** (installed for the admin/deploy user, LTS by default, version picker) or via the NodeSource system package. npm comes with it
    - `node` recipe: nvm 0.42.0 built into the helper (no install script fetched), Node 26/24/22 as the user's default. No NodeSource option: one way to install Node keeps the panel's view of it simple
  - [x] PM2 (installed under the chosen Node), with `pm2 startup` generated for that user and its nvm path, and `pm2-logrotate`
    - `pm2` recipe: PM2 7.1.4 and pm2-logrotate 3.0.1, and a `pm2-<user>.service` the panel writes (like `pm2 startup`'s, but through `nvm-exec` and the default alias, so it survives a Node change, and root never runs PM2)
  - [x] Python 3 + venv + pip, Go (official tarball, version picker)
    - [x] Python (`python`), Go (`go`: 1.27.5 or 1.26.12 into `/usr/local/go`, sha256 built in; replacing a version keeps the old one for undo)
  - [x] Optional: PostgreSQL, MySQL/MariaDB, Redis (localhost only), each with a "create database + user" form
    - `postgresql`, `mariadb`, `redis` (the packages' localhost-only defaults), `postgres-database` and `mariadb-database` (database + account; the password is hashed in the helper; an existing account's password is never changed; undo leaves both, since they may hold data). Redis has no databases or accounts to create
- [x] **Exit:** from a fresh VPS with only root, the wizard produces a configured server (user, SSH keys, firewall, Docker, chosen packages) without SSH except the key check, on all 4 distros in CI. First green run: PR #4, 2026-12-23 (setup test on Debian 12/13 and Ubuntu 22.04/24.04 containers: root in setup mode creates the admin, then every recipe through the API, with undo). Still to confirm by hand on a real fresh VPS
  - [x] CI job `setup` in `install-test.yml` (`installer/test/run-setup-test.sh`): on a fresh install it logs in as root with the claim token, checks root can only create the admin user, creates it, then applies the recipes as that admin and undoes some. Not ticked until it passes in CI. Not covered in containers: `hostname`, `swap`, `ssh-hardening` apply, and `guard.docker-idle` with live containers (unit-tested)

---

## Phase 4: Apps + Sites (workflow steps 6–10)

### Git access
- [x] ~~Global Git identity for the deploy user (`user.name`, `user.email`)~~ Dropped: deploys only fetch and check out, never commit, so git never asks for an identity
- [x] Per-app **deploy key**: generate ed25519 key, show the public key with exact instructions ("GitHub → repo → Settings → Deploy keys → Add"), then test access with `git ls-remote`
  - `git.key` makes `~/.ssh/panel_<app>` as the app's account (kept if it exists), `git.access` runs `git ls-remote` as it and lists the branches. GitHub, GitLab and Bitbucket get a link to the repository's deploy keys page
- [x] Alternative: HTTPS URL with a personal access token, stored root-only and never shown again
  - Changed from the plan: stored in the app account's `~/.config/panel/git-<app>` (0600) through git's credential store, since git runs as that account, not root. Never shown again, never journaled; before it is stored it reaches git through stdin and an environment variable, never a command line
- [x] Pinned `known_hosts` for GitHub, GitLab, and Bitbucket; ask the user to confirm the fingerprint for any other host
  - ed25519 keys built in (a test checks them against the published fingerprints), written to the account's `~/.ssh/panel_known_hosts` and used with `StrictHostKeyChecking=yes`. Another host's keys are shown (`git.hostKey`) and only trusted when the fingerprints the person confirmed match what it presents

### Apps
- [x] App model: name, repo, branch, path (`/var/www/<app>`), owner user, runtime, build command, start method, port, env file
  - Changed from the plan: no SQLite table. An app is the `app` recipe (`instance: true`) applied to a name; its record is `/var/lib/panel/apps/<name>.json` (settings + deployed commit), written by the deploy job itself so undo puts it back
- [x] Clone as the deploy user (not root), with correct ownership of `/var/www/<app>`
- [x] Detect the runtime from the repo and pre-fill the form: `compose.yaml`/`docker-compose.yml` → Docker Compose; `Dockerfile` → Docker; `ecosystem.config.js` → PM2; `package.json` → Node + PM2 (with the `start` script); `requirements.txt`/`pyproject.toml` → Python; `go.mod` → Go; `.nvmrc`/`engines` → Node version
- [x] Install the right Node version through nvm if `.nvmrc` asks for one that is missing
  - `apps.inspect` reads a shallow, file-less clone (`--filter=blob:none`) in a temporary folder: compose files (the service with `build` first), `package.json` + lockfile (npm, pnpm, yarn, bun), Next.js, Prisma (migration), `.nvmrc`/`.node-version`/`engines` (to a supported line), Python, Go, Procfile. A Dockerfile alone and `ecosystem.config.js` get a note: Docker without Compose and PM2 ecosystem files aren't run as such (the start command is). Nothing in the repository runs
- [x] **.env editor:** create the file from `.env.example` if there is one (keys pre-filled, values empty), editor in the UI, file mode 0600 owned by the app user, values never written to logs, previous versions kept as root-only backups
- [x] Build step: `npm ci && npm run build`, `pip install -r` into a venv, `go build`, or the Compose build, with an optional custom command
  - Install and build commands are fields filled in by detection; they run as the account in a `systemd-run` unit, with the chosen Node line through nvm and the .env exported when "Load .env" is on. They run only when the code or the settings changed
- [x] Optional migration/post-deploy command (e.g. `npx prisma migrate deploy`): runs on the first deploy and on new code; never undone
- [x] Start: `docker compose up -d --build` or `pm2 start` + `pm2 save` (so it survives reboot). Check the app listens on the expected port
  - PM2 through the `pm2-<user>.service` the `pm2` recipe writes; the check (`app.check`) waits up to a minute for any HTTP answer on `127.0.0.1:<port>`
- [x] **Docker port check (S):** warn when a container publishes a port on `0.0.0.0`, because Docker bypasses UFW and the port is open to the internet. Offer the `127.0.0.1:` fix
- [x] **Redeploy:** pull → build → migrate → restart, with a deploy log for each run. Roll back to the previous commit if the build or health check fails
  - Applying `app` again. Local changes to tracked files block it. A failed step puts back the previous commit, rebuilds it with the previous settings and restarts it (a first deploy is stopped and its folder emptied). Each deploy is a job; its output is now saved to `/var/lib/panel/job-logs/` so old deploy logs survive a restart
- [x] Auto-deploy: webhook URL with a secret for GitHub/GitLab push events (optional)
  - `POST /hooks/apps/:name` (public): GitHub's HMAC signature over the raw body or GitLab's token, compared in constant time. A push to the branch plans and starts the recipe as `webhook`; busy answers 409 so GitHub's Redeliver works
- [x] App page: status, deploy history, logs (PM2 or container), env editor, restart/stop, "Create site"
- [x] Other apps and folders: apps started outside the panel, read-only on the Apps page (`apps.others`)
  - PM2's apps (children of PM2's daemon in `/proc`, named from their `name` variable; nothing else is read from their environment), Compose projects (`docker ps` labels), other programs listening on a port from an app's folder (not system folders such as `/var/lib`), and every folder in `/var/www` and `/srv`. Each is grouped by folder (the nearest Git checkout above where it runs), with its owner, Git branch and remote (credentials removed), read from `.git/HEAD` and `.git/config` without following links; git itself is never run. The panel's own apps are left out. A stopped PM2 app shows only as its folder
- [x] File browser, read-only (`/files`, helper `files.list`/`files.read`): "Browse files" on every app and folder. Admins only; only folders the Apps page shows; every lookup through `openat2(RESOLVE_BENEATH)` so links and `..` never leave the folder; files that usually hold secrets need the password again; at most 5,000 entries a folder and the first 1 MB of a file; binary files aren't shown

### Sites
- [x] Site model: domains, upstream type (local port, remote ip:port, static folder), options, certificate, state. Changed from the plan: no SQLite table. A site is the `site` recipe applied to a domain, and its record is a `# panel-site: {json}` line in its own vhost file, so the list can never disagree with what Nginx serves (`sites.list`, `GET /sites`). The app and Docker-container upstreams come with Apps
- [x] "Create site" from an app pre-fills the upstream with the app's port. Default order is **app running first, then site**, so the HTTPS check at the end tests the real app
- [x] Form: domain(s), www redirect, upstream picker (with live list of listening ports from `ss -ltnp` and running containers), HTTPS on by default, WebSocket, upload size, gzip, basic auth
  - [x] Domain, www redirect, upstream (port, address, folder), HTTPS on by default, WebSocket, upload size, on/off, staging certificate; fields that don't apply are hidden
  - [x] gzip (`compress`, on by default for new sites; existing sites keep their settings line and show no change)
  - [x] Ports in use (`system.ports`, `ss -ltnp`) shown next to the Sites and Apps forms. Running containers show up there as `docker-proxy`
  - [x] Basic auth, extra domains
    - Extra domains (`aliases`) redirect to the main domain and share its certificate (expanded in place when one is added). A login (`auth_user`, `auth_password`) is one user per site: the password is hashed with SHA-512 crypt when the job runs and kept in `/etc/nginx/panel-auth/<domain>.htpasswd` (0440, the Nginx worker's), never in the plan or the journal; editing the site with the password left empty keeps it. Certificate renewals still reach the challenge folder
- [x] Pre-checks: Nginx installed (otherwise offer the recipe), nothing else on 80/443, DNS A/AAAA points to this server (with registrar instructions if not), upstream reachable (warning only)
  - [x] Nginx installed (the Sites page links the Web server recipe), DNS points here (`dns.check`, also for www), no unmanaged vhost already serves the domain
  - [x] Nothing else on 80/443 (blocked, naming the program; the panel never stops it), upstream reachable (a plan warning, shown in the preview and kept out of the plan hash: the check at the end would otherwise fail and undo the site)
- [x] Templates: HTTP-only vhost with ACME challenge location; full vhost with HTTPS, redirect, proxy headers (`Host`, `X-Forwarded-*`), WebSocket upgrade headers, sensible TLS settings
  - Replaced by the template people write before running certbot: one `server` block (names, the site's logs, the usual proxy headers), the certificate through `certbot certonly --nginx`, and `certbot install --nginx --redirect` adding HTTPS to the file (`certbot.install`, undone by putting the file back). The panel's own site is written with its HTTPS lines in. Certificates got the old way keep their challenge location
- [x] Flow: write HTTP vhost in `sites-available` → symlink to `sites-enabled` → test → reload → staging dry-run → real certificate → write HTTPS vhost → test → reload → verify over HTTPS
- [x] Site actions: enable/disable, edit (re-plan + diff), delete (keep or remove certificate and web root), renew certificate now
  - [x] Enable/disable and edit (the site recipe again, domain locked, diff in the preview), delete (`site-remove`: only vhosts with the panel's line; certificate optional, web root always kept). Adding www expands the certificate in place. Renew now: the `site-renew` recipe (`certbot renew --cert-name <domain> --force-renewal`), linked from each HTTPS site
- [x] File names and a hand-edited configuration
  - A new site's file is named like a hand-made one: the domain's first label (`sites-available/api`, `conf.d/api.conf`), or the form's `file_name`. A site keeps its file; older sites keep `<domain>.conf`, and edit, renew and delete find a site by the domain in its settings line, not by its file name. A name another site or a file the panel didn't make already has is refused on the field
  - The form's last step shows the configuration the preview ends with in an editor (Monaco, a textarea on phones). Changed text is sent back as `custom_config` and planned again, so the preview and its fingerprint cover exactly what is applied. The challenge vhost still comes first when a certificate is needed; the text is written after the certificate, then nginx -t, reload and the check, whose failure undoes the job. Missing challenge location or server_name: a warning, not a refusal. Later edits keep the text until "Rebuild from the form". Not covered in CI yet: a hand-edited site end to end (unit-tested only)
- [x] Existing sites: list unmanaged sites read-only from `nginx -T`, with an "Adopt" action (backup + confirm)
  - [x] Listed read-only from the config files (sites-enabled or conf.d, following links), not `nginx -T`. Adopt: the site form filled from the file (names, and the port when it forwards to one on this server), applied with `replace_existing`. A link in sites-enabled is removed (its file stays in sites-available); a conf.d file is removed with its content kept in the job, so undoing the job puts the old site back. When the old file already has the site's file name (`sites-available/shop` for shop.example), it is replaced in place instead, its old content kept in the job for undo. A file that also serves other names is refused
- [x] Static site: create `/var/www/<domain>` with correct ownership and a placeholder page (never replaces an existing index.html)
- [x] CI test matrix: each upstream type × HTTPS on/off × Debian/nginx.org layout, using Pebble (a local ACME test server) instead of real Let's Encrypt
  - CI job `sites` (`installer/test/run-sites-test.sh`, all four distros): certificates from Pebble through certbot's own `cli.ini` (nothing in the product knows about Pebble), for a site with www and an extra domain, the redirects, a login, renew now, adopting the fixture's site and undoing that, delete. HTTP-only sites, folder sites and every upstream type are covered by the apps and setup tests and the unit tests. Not covered in CI: the nginx.org `conf.d` layout (unit-tested only)
  - CI job `apps` (`installer/test/run-apps-test.sh`, Debian 12 and Ubuntu 24.04): a local SSH Git server with an unknown host key, a PM2 app (deploy, nothing to do, redeploy, a broken commit rolled back, .env, logs, webhook), a site in front, a Compose app, deleting both

- [x] **Exit:** (confirmed by hand on a real VPS with a real domain) the whole workflow (fresh VPS → user → firewall → Docker → packages → clone → .env → running app → `https://app.example.com`) works without SSH in under 10 minutes, for a PM2 app and for a Docker Compose app. The zero-disruption test still passes for existing servers

---

## Phase 5: Services, Docker, and Logs

### Design refresh (web)

The panel should look designed, not generated: one clear visual system used everywhere, and help that explains without burying the page.

- [x] Guides, brief by default: say what the action does, what changes and what to check, in a few lines. Long, step-by-step content (an SSH key from scratch, Windows and macOS/Linux steps, recovering from a failure) stays long, but behind its own heading. Rewrite the existing guides to that standard
  - Reviewed every guide by length and shape: each opens with a short paragraph, and the long ones (Sites, SSH key, Apps, SSH port, jobs) keep their steps under headings
- [x] Guides open in a dialog (a "How this works" button by the page or field title) instead of a fold that pushes the page down; long guides get sections inside the dialog. Keyboard and screen-reader friendly (focus trapped, Escape closes, the heading names the dialog)
- [x] Sidebar redesigned: grouped (Overview, Setup and deploy, Server, Settings), the server's name and version at the bottom, and on phones a menu button that opens it as a drawer (focus trapped, closes on navigation). Today it disappears below `md` with no way to navigate
- [x] Server setup grouped by goal (Get started, Secure the server, Software, Databases), each recipe marked **Recommended** or **Optional**, the next recommended step on top, and done steps folded away
- [x] One set of page parts used everywhere: page header (title, one-line description, actions), buttons (primary, secondary, danger) from one component, cards, tables, empty states with one next action, status badges, and form fields with their hint and error in one place
  - Every page starts with `PageHeader` (the app and job pages moved over); `Button` gained a `danger` variant, used by confirmations that stop or delete; `InlineError` replaced 14 hand-made error notes
- [x] Spacing, type scale and colour tokens reviewed in both themes for contrast (WCAG AA), with focus rings on everything you can tab to
  - Text is 5.3:1 or better everywhere in both themes. Form fields were outlined at 1.3:1; a new `--input` token makes it 3.5:1 (WCAG 1.4.11). One global focus ring, never turned off
- [x] Phone layouts for every page: tables become stacked rows, action rows wrap, nothing scrolls sideways
  - Checked in the code: the process and timer tables fold their extra columns under the first one, journal lines put the message on its own line. Still to confirm by hand on a real phone (the Phase 5 exit)
- [x] A `/dev/components` page (dev builds only) showing every part in both themes, so new screens reuse them
- [x] One custom dropdown (`components/ui/select.tsx`) instead of the browser's `<select>`, everywhere
- [x] An open tab notices the panel was updated and offers a reload (the page is one bundle loaded once)

### Updates from the browser (Settings → Updates)

Updating shouldn't need SSH: the panel exists to cut that out. It uses what is already built (`panelctl update`, the password check on recipe applies, helper jobs), so it ships in this phase rather than with the rest of the Settings page in Phase 6.

- [x] API: check GitHub's latest release about once a day (and on demand), compare it with the running version, keep the result and the release notes. A setting turns the check off for servers that mustn't call out. A failed check is shown as such, never as "up to date"
- [x] Web: Settings → Updates shows the running version, the latest one, its release notes and when it last checked; a badge in the top bar when one is available
- [x] Helper (H)(S): `panel.update` runs `panelctl update` in its own transient systemd unit (`systemd-run`), so it carries on while the update restarts `panel-api` and `panel-helper`. Same path as SSH: signature check, database backup, health check, automatic rollback. Its output is saved where the next helper can read it
  - Runs the release's bundled `install.sh --version V --yes` (what `panelctl update` runs) in `panel-update-<id>`, output appended to `/var/lib/panel/updates/<id>.log` and the exit code to `<id>.exit`; `panel.updateStatus` reads them. The last 10 are kept
- [x] Admin only, with the password within the last 5 minutes (as for recipe applies). Refused while a job is running, and while another update runs. Only the version the last check found can be started
- [x] While it updates the page says so and reconnects by itself, then shows "Updated to x.y.z" or "The update failed and was rolled back to x.y.z" with the log
  - The update logs everyone out, so the result shows after logging in again (Settings keeps the last update's result and log)
- [x] Guide: what an update changes and what it never touches, how rollback works, and the `panelctl update` / `panelctl repair` commands for when the panel itself won't open
- [x] Test: in CI, update a container from the release under test to a repacked copy through the API, and a broken release that is rolled back (`installer/test/run-update-test.sh`, job `update`)
  - A local HTTPS release server with a test signing key, set through the test-only `[updates]` keys `latest_url`, `release_url`, `release_pubkey` (all or none, https, root-only-writable files)

### Tools, one screen each (Server setup › Essential tools)

Today Essential tools is one form with a row of checkboxes. Each tool gets its own screen instead, built from what the helper detects, so you can see and set up one tool at a time.

- [x] Essential tools becomes a list of tool cards (curl, wget, git, unzip, zip, htop, jq, ncdu, rsync, tmux, vim, neovim, tree, ripgrep, fzf). Each card shows whether the tool is installed, its version and where it came from (apt, a snap, or installed by hand), detected live (Tools in the sidebar; `tools.list`). The Essential tools recipe stays, as "Install the basics together"
- [x] A screen for each tool: what it is for, install or remove it on its own (the `tool` and `tool-remove` recipes, previewed and undoable; the new `apt.remove` step blocks the plan when apt would take another package with it, such as Ubuntu's `ubuntu-server`), and its version against what the distribution offers. Tools put there without apt are left alone
- Per-tool settings, for the logged-in account unless an admin picks another (root refused), backed up first and undoable:
  - [x] git: name, email, default branch, pull strategy (`git-config`, the `git.config` step runs `git config --global` as the account; new `person` and `email` input types)
  - [x] tmux: a starter `~/.tmux.conf` (mouse, scrollback, status bar) from a form (`tmux-config`, the new `user.file` step)
  - [x] vim: a starter `~/.vimrc` (indent width, line numbers) (`vim-config`)
  - [x] neovim: a starter config, kickstart.nvim or LazyVim (`nvim-config`, the `nvim.starter` step clones it as the account at a pinned commit; an existing `~/.config/nvim` moves to `~/.config/nvim.before-panel`). Both need Neovim 0.10+, and Ubuntu 24.04 ships 0.9.5, so the Neovim card also installs the official release (`neovim-release`: 0.13.0 into `/opt/nvim`, sha256 built in, linked as `/usr/local/bin/nvim` ahead of apt's)
  - [x] htop: which meters and columns it shows, as a form (`htop-config`, the `htop.config` step)
    - htop rewrites `~/.config/htop/htoprc` itself on quit, in a format that changed between versions, so only known keys change (tree view, program path, base name, threads, colours, refresh rate, and header and column presets), in the form the file already uses; every other line stays. Blocked until htop has written the file once; refused at apply when htop rewrote it after the preview. Written as the account
- [x] "Open config file" on a tool's screen: a read-write editor for the files the tool reads (vim, tmux, git, curl, wget, htop, and every `.lua`/`.vim` file in `~/.config/nvim`, with new ones addable there). Read and saved by the helper as the account (`tools.configGet`/`tools.configSet`), backed up root-only (last 10), refused when the file changed since it was opened. Admins pick the account; root refused
  - Whether vim or neovim is the default editor is the "Default editor" item under Settings › your terminal
- [x] The screen is built from the helper's description of each tool (`internal/ops/tools/catalog.go`: package, command, examples, settings recipe), so adding a tool means adding its entry and its package to the two recipes' options (a test checks they match)
- [x] A guide on each tool's screen, brief: what it does, the commands people use first, and how to install or remove it by hand
- [x] Tests: the tool list and detection in the helper (`ops/tools`), the remove guard and the settings steps (`recipes`), the card formatting in the web app, and installing, removing, undoing and setting up one tool (tree, git, tmux) in the setup container test

### systemd (H)
- [x] `services.list` (`systemctl list-units --output=json` on systemd 246+, with a fallback parser)
- [x] `services.status(unit)`, `services.start|stop|restart|reload(unit)`, `services.enable|disable(unit)`
- [x] Protected units list (`ssh`, `sshd`, `panel-*`, `systemd-*`, `dbus`) that need re-auth plus typed confirmation
  - `panel-*` are locked instead: stopping them from the panel would end the request doing it, so Settings and `panelctl` own them
- [x] UI: searchable list, status badges, action buttons, unit detail with recent journal entries

### Docker (H)
- [x] Minimal Docker Engine API client over `/var/run/docker.sock` (HTTP over Unix)
- [x] Ops: containers list/inspect/start/stop/restart/remove (remove needs re-auth), images list, volumes list, networks list, container stats stream, container logs stream
  - Stats and logs are polled (every 5 s, and on Refresh) rather than streamed: streaming arrives with the Logs work's WebSocket multiplexing. Images can also be removed (re-auth; refused while in use)
- [x] Never call daemon config, plugin, or `privileged`/`create` endpoints in v1
- [x] Hide the Docker section cleanly when Docker is not installed (and offer the Docker recipe)
- [x] UI: containers table with live CPU and memory, a log drawer, compose-project grouping (from the `com.docker.compose.project` label), "Create site for this container" shortcut
  - The logs open on the container's own page (`/docker/containers/<id>`) rather than a dialog, so the log gets the full width

### Re-auth flow (S)
- [x] API middleware: destructive ops require `lastAuthAt` within 5 minutes, otherwise a 401 `reauth_required` and a password modal in the UI (shared with provisioning)
  - Enforced in the helper (`destructive` in `methods.json`, or per call for secret files and guarded units); the web's `useWithPassword` + `ReauthDialog` retry the action

### Logs
- [x] Helper (H): `logs.journal(query)` streaming `journalctl -o json` with unit, priority, since/until, and follow options
  - Follow polls with journald's cursor every 2 s (`after`), instead of a stream; since is a set of ranges (15 min to 7 days, this boot)
- [x] Helper (H): `logs.file(path, follow)` limited to an allowlist (`/var/log/**`, Nginx log paths from detected config, PM2 log directory), with symlinks resolved and checked against the allowlist
  - Opened beneath the allowed folder with openat2, newest 2 MB; follow re-reads every 3 s
- [x] Stream multiplexing over the WebSocket, with backpressure and a per-user maximum number of concurrent streams
  - Streams on the existing live socket (`LiveStreamsService`, ENDPOINTS.md › Live socket › Streams): the journal, a log file, a container's logs and stats, and a job's output. The helper answers request by request, so the API reads it on a timer with the session's ticket and pushes only what is new; nothing is read for a client more than 1 MiB behind, and cursors don't move, so nothing is lost. 8 streams per account, 100 in all. Each page keeps its polling as the fallback while the socket is down (`useLiveStream`)
- [x] Every log in the panel shown the same way (`components/logs/log-view.tsx`): the journal, log files and site logs, a service's log, an app's logs, a container's logs, a job's output and the update log
  - Aligned columns (time in the browser's time zone, level badge, source, message), colours by level, Nginx access lines read into status (coloured by class), method, path, size and client, Nginx error levels, terminal colour codes shown as colours (never as HTML), JSON lines that open pretty-printed, search with matches marked, wrap and line numbers toggles, "Jump to newest" while following, copy and download. Parsing in `lib/logs/` (tested). Container logs gained Follow
- [x] Log viewer UI: virtualized list, follow toggle, regex search, severity colors, time range, copy, and download (size-capped)
  - Not virtualized: capped at 5,000 lines instead, which renders fine
- [x] Per-site access and error logs on each site page
  - Sites now write `/var/log/nginx/<domain>.access.log` and `.error.log`; Sites › Logs shows them
- [x] Other tool views: cron and timers (read-only), UFW rules list/add/remove (lockout guard), PM2 process list
  - Cron and timers: Logs › Scheduled. UFW: the Firewall page. PM2 processes are already on Apps (deployed apps and Other apps)

- [x] **Exit:** daily use without SSH for service, container, and log tasks, updating the panel included, on a phone as well as a desktop (confirmed by hand)

---

## Phase 6: Hardening, history, alerts

- [x] TOTP 2FA: enrolment with a QR code, secrets stored by the helper in a root-only file, recovery codes (S)
  - Settings › Your account. RFC 6238 in the helper's stdlib (`internal/totp`), `/var/lib/panel/totp/<user>.json`; the login sends `totpCode` on a second request (1010 asks for it); codes are single-use; 10 recovery codes kept hashed; turning it off needs the password and a code; an admin can reset someone's (Settings › Other accounts). QR drawn in the browser with `uqr` (MIT, no dependencies)
- [x] IP allowlist management UI (S)
  - Settings › Access: the helper rewrites only `ip_allowlist` in `/etc/panel/config.toml` (`access.allowlistSet`, re-auth), refusing a list without the caller's address; the API swaps it live
- [x] Session management UI: list and revoke active sessions
  - Settings › Sessions: yours (admins: everyone's), end one or all your others; ending drops the helper ticket too (`auth.revoke`)
- [x] Audit log viewer
  - Settings › Audit log (admins): filter by action prefix, account and result, 50 a page, newest 8 MB of `/var/lib/panel/audit.log` (`audit.list`)
- [x] History downsampling: 24 h at 60 s, 7 d at 5 min, 30 d at 1 h, plus a range picker on the charts
  - `metric_rollups` (migration 3) holds the 5-minute and hourly averages, each averaged from the tier below every 10 minutes (`MetricsRollupService`); the first run after a start catches up over everything the tier below still holds. The dashboard's range buttons gained 7 d and 30 d
- [x] Alerts: disk > X%, CPU > X% for N minutes, unit failed, container exited, site down, certificate expiring in under 14 days or renewal failed. Delivered by email (SMTP), Telegram, or webhook
  - Checked once a minute in the API (`AlertCheckerService`); one message when a problem starts and one when it clears, the state kept in SQLite (migration 4) so a restart sends nothing twice. Failed units, stopped containers and sites come from the helper's public `alerts.facts`; a source that can't be read leaves its alerts as they were. A site is down after two failed checks in a row. Email through nodemailer (pure JavaScript), Telegram's Bot API, or a JSON webhook; secrets never returned or logged. Alerts page in the sidebar with a guide, "Send test" per channel, and the last 50 alerts sent
  - Every rule goes to every channel that is on; per-rule channels and quiet hours can come later if one channel per server proves too blunt
- [x] `panelctl update` (and `panelctl repair`): verify signature, install into a new release directory, back up the database, swap the symlink, health check, automatic rollback (release and database). Pulled forward into Phase 1
- [x] Release pipeline (`.github/workflows/release.yml`, pulled forward into Phase 1): tarballs per architecture, SHA256SUMS signed with Ed25519, install test on the shipped tarball, GitHub Release with `install.sh`. No domain: `releases/latest/download/install.sh`
  - [x] Make the repository public, or downloads need a GitHub login (done; v0.1.0 downloads without a login)
- [x] Optional: serve the panel itself on a domain with HTTPS (uses the Sites engine)
  - Settings › Panel address (`panel-domain`, the `panel.domain` step): DNS checked first, Nginx forwards only the base path to the panel's own HTTPS port (404 elsewhere, port 80 only redirects; the certificate is got first through certbot's nginx plugin and the vhost is written with its HTTPS lines in, so nothing of the panel is ever served over plain HTTP), a liveness check at the end. `trust_proxy`'s default already trusts the loopback hop, so nothing in the config changes. The panel's own address and port keep working; deleting the site or undoing the job puts things back. Closing the direct port is left to the IP allowlist

### Settings: your account and your terminal
Settings is split into tabs (`?tab=account|terminal|accounts|access|audit|updates`); the update badge opens Updates, and a terminal or panel-address job goes back to its own tab.

Everything you'd otherwise do over SSH to make the server feel like yours. Each change is a recipe (previewed, undoable where it can be), done for the logged-in account unless an admin picks another, and never for root without a warning.

- [x] Change your password (`chpasswd` through the helper's stdin, the current password checked first; other sessions logged out)
  - Settings › Your account (`account.passwordChange`); admins set a person's password under Other accounts (`account.passwordSet`, re-auth; root and service accounts refused)
- [x] Change a username (`usermod -l` and the home folder with `-d -m`), refused while the account is logged in or runs processes (PM2, apps), with a preview of what moves: home, group, sudo membership, cron, the panel's app records (`user-rename`)
  - An account that owns apps deployed by Panel is refused instead: their folders, PM2 home and records carry the name. Sudo rules in `/etc/sudoers.d` naming the account are listed for editing by hand
- [x] Default shell: bash or zsh (`chsh`; zsh installed with apt when it's missing), and fish later (`user-shell`, `usermod --shell`; fish not yet)
- [x] Default editor: nano, vim or neovim (`nvim`), set the same way as the shell: `EDITOR`/`VISUAL` in the managed block of the shell's rc file, `git config --global core.editor`, and `sudo update-alternatives --set editor` for `sudoedit`, `crontab -e` and `visudo` (admins only, server-wide, with a preview). The editor is installed with apt when it's missing (Server setup › Essential tools also offers neovim)
  - `default-editor`; the server-wide part is a tick box, off by default. Neovim comes from apt here; the official release stays on Tools › Neovim
- [x] Neovim setup: an optional starter config (LazyVim or kickstart.nvim) per user, the existing `~/.config/nvim` backed up first, and a note when the distribution's neovim is too old for it (Ubuntu 22.04)
  - Shipped with Tools › Neovim (`nvim-config`, `neovim-release`); Settings links there
- [x] Zsh setup: a plugin manager (Oh My Zsh or a lighter one), themes such as Powerlevel10k, Starship or Pure, and plugins (autosuggestions, syntax highlighting, completions), installed per user, pinned versions, the existing `.zshrc` backed up first (`zsh-setup`)
  - Starship isn't offered: it is a binary download rather than a Git checkout, and would need its own checksums per architecture
- [x] Prompt and terminal customization: a live preview of the prompt, aliases, environment variables and PATH entries (a managed block in `.bashrc`/`.zshrc`, never the whole file), `tmux` with a sensible config, and the Nerd Font Powerlevel10k needs (installed on your computer: the guide says how for Windows, macOS and Linux)
  - `terminal-profile` (new `aliases`, `envvars`, `paths` input types, checked line by line), the preview drawn under the form; tmux is Tools › tmux, linked from Settings; the Nerd Font steps are in the Zsh setup guide
- [x] SSH login experience: the message of the day (`/etc/motd` and Ubuntu's `update-motd.d` parts on or off), and showing the server's name and health on login
  - `login-message`: Ubuntu's parts by execute bit, and Panel's `60-panel-health` part. A static `/etc/motd` isn't edited
- [x] Dotfiles: import from a Git repository (read-only clone, preview of each file it would replace, backups kept) (`dotfiles`)
  - Top-level files only; folders such as `.config` are listed as skipped
- [x] Guides for each, brief by default, with the commands they run and how to undo by hand

### Code editor in the browser (S)
"Edit" on a file in the file browser (`/files`) opens a VS Code-like editor next to the folder tree. Built on Monaco (the editor inside VS Code, MIT), in three layers that each ship on their own. Not code-server or OpenVSCode Server: each is a separate ~300 MB download with its own login, terminal and extension marketplace, a second attack surface that doesn't save as the owner or write to the audit log.

- [x] Layer 1, the editor: Monaco loaded only on the edit route (it is 3–5 MB, the dashboard never pays for it), bundled in the release rather than from a CDN so it works offline. Folder tree from the existing `files.list`; tabs, find and replace, multiple cursors, command palette, VS Code keys. Highlighting for TS/JS, JSON, YAML, Dockerfile, Nginx, shell, Markdown and dotenv
  - `/files/edit?dir=&file=` ("Edit this file" / "Open the editor" on Files). Monaco 0.58 is imported only by `features/editor/monaco-setup.ts`, loaded when the editor mounts; the main bundle didn't grow. Nginx and dotenv are small Monarch tokenizers of our own. The release's web folder grows from ~1.6 MB to ~20 MB (the TypeScript worker alone is 7 MB, Prettier's plugins 2 MB), which puts the release past PLAN's 150 MB target: worth serving pre-compressed assets or trimming languages later
- [x] Saving through the helper as the folder's owner, never root (`files.write` through `openat2(RESOLVE_BENEATH)`, like `tools.configSet`): refused when the file changed since it was opened, root-only backups (last 10), the password asked again for files that usually hold secrets (`.env*`, keys), values never logged, every save in the audit log. New file, rename and delete in the tree with the same rules
  - "As the owner" without a subprocess: the helper locks an OS thread and switches its filesystem uid/gid (`setfsuid`/`setfsgid`, groups cut to the folder's group), which drops root's file capabilities, so every permission check is the owner's (`beneath/write_linux.go`). Works for system owners such as `www-data` too, which `runuser` recipes refuse. Folders root owns are refused. Delete needs the password (backed up first, empty folders only); nothing inside `.git` is changed
- [x] Layer 2, the project's config without running its code: `tsconfig.json` read as JSON by the helper (comments allowed, `extends` followed inside the folder) and its `compilerOptions` given to Monaco's TypeScript checker; Prettier in the browser with the project's `.prettierrc` when it is JSON or YAML (format on save, off by default); `.editorconfig` for indents and line endings; JSON Schema checks for `package.json`, `tsconfig.json`, `docker-compose.yml` and GitHub workflows
  - The files are read with `files.read` and parsed in the browser (`features/editor/tsconfig.ts`, `editorconfig.ts`). Missing-module errors are hidden, since `node_modules` isn't loaded. YAML schemas through `monaco-yaml`; the schemas are bundled (`features/editor/schemas/`, SchemaStore and the Compose spec, Apache-2.0), nothing is fetched
- [x] Layer 3, real language servers: the project's own `tsserver` (through `typescript-language-server`) and the ESLint language server, started by the helper as the folder's owner when the editor opens and stopped when idle (each can use 300–800 MB on a large project; one set per folder, a memory cap through systemd-run). Talks to Monaco over the existing WebSocket with `monaco-languageclient`. Gives the project's real errors, lint rules (`eslint.config.mjs` runs here, never as root), completion from `node_modules`, go-to-definition. Off when the folder has no `node_modules` (with a note saying why)
  - Built: helper `ops/lsp` (systemd-run as the owner, MemoryMax, 6 per server and 4 per person, idle 20 min, a message filter that keeps every URI inside the folder), API `editor-lsp` (REST in, its own WebSocket out: the live socket's 1 KiB limit is plugin-wide), a hand-rolled LSP client in the web app loaded with the editor (lighter than `monaco-languageclient`). `typescript-language-server` 6.1.0 (Apache-2.0, 2.5 MB, no dependencies) ships in the release; the project's own `typescript` runs under it
  - Differs: the ESLint server is a small one of our own (`packages/language-servers/eslint-server.cjs`) over the project's `eslint`, because `vscode-langservers-extracted` brings TypeScript 4 and other servers (about 70 MB). Not yet: signature help, rename, code actions; go-to-definition opens the file but doesn't jump to the line. Needs a hand test on a real server
  - Not built yet. Monaco 0.58 ships `monaco-lsp-client`, which would replace `monaco-languageclient`. Needs the helper to start `typescript-language-server` and the ESLint server as the folder's owner in a systemd-run unit with a memory cap, a WebSocket channel for LSP messages, and an idle stop. Left for its own change: it adds long-running processes under the helper, which deserves its own review
- [x] Git awareness: when the folder is a git checkout, a banner for uncommitted changes ("the next deploy refuses to pull until these are committed"), changed files marked in the tree, a diff against `HEAD` before saving. Commit and push are the post-v1 Git item
  - `files.git` and `files.gitHead` run git through `runuser` as the folder's owner, with optional locks and fsmonitor off. "Changes since commit" shows the diff with Save beside it; the banner counts tracked changes only, as the deploy's check does
- [x] Phone and narrow screens: the tree becomes a drawer; Monaco is weak on touch, so phones get a plain text editor with the same save rules
  - Touch-only devices (`(hover: none) and (pointer: coarse)`) start on the plain editor and never download Monaco; a button switches either way, remembered per browser
- [x] Guide: what saving does (as the owner, backed up, how to restore a backup), why editing on the server is a last resort next to a commit and deploy, and what the red squiggles and "language server off" mean
  - "Language server off": the pills above the editor say why and offer "Turn on again"
- [x] Tests: save refused on a changed file, as the owner and never root, paths outside the folder refused, a secret file needs the password, language servers stop when idle
  - Helper: `beneath/write_linux_test.go` (run as root, in a container or a root shell; skipped otherwise: writes as another uid, refused on root's file and through a link out, modes kept, rename never over a name, non-empty folder kept), `ops/files` (secret needs the password, `.git` refused, git status parsing, backups pruned). Web: languages, tabs, `.editorconfig`, tsconfig `extends`, git marks. Language servers: `ops/lsp` (start as owner, idle stop, caps, paths outside the folder refused), the API bridge and gateway, the web client

- [ ] External security review of the helper, recipe engine, and installer
- [ ] **Exit:** public beta

---

## Phase 7: Databases (every engine: install, view, edit, health)

Work with any database a server is likely to run, from the panel:
- install it
- give an app its own database and login
- browse and query it
- change data safely
- see its health

This covers this server's databases and any reached by a connection string. It comes after Phase 6 on purpose: changing live data leans on re-auth, 2FA and the audit log viewer. Design, engine tiers and the reasons: `PLAN.md` section 5.9. Steps 7.2–7.4 can run in parallel once 7.1 is merged; 7.5 splits by engine.

### 7.1 Foundation and SQL (v0.9.0)

#### Module and adapters (S)
- [x] `apps/api/src/app/databases/` module: controller, services, DTOs. `DatabaseEngine` interface (test, list namespaces, browse, page, query, cancel, preview change, apply change, stats, close) with a declared data model and capabilities; adapters registered by id in `engines/`
  - Changed from the plan: the interface has test, tree, table, rows, query, explain, cancel and close; previewing and applying changes and stats arrive with 7.3 and 7.4, which need them
- [x] Shared adapter contract test suite (connect, browse, page, query, cancel, read-only refusal, timeout, error mapping) that every adapter must pass against a real engine in CI
  - `engines/engine-contract.integration.spec.ts`: one entry per engine in `CONTRACT_ENGINES` (PostgreSQL 17, MariaDB 11, SQLite, Redis 7, Valkey 8, MongoDB 8, Memcached 1.6), run in the CI `database-engines` job. SQLite goes through its path: the adapter calls a stand-in for the helper that runs the real `sqlite-worker.ts` in a child process per statement and kills it at the time limit (the `systemd-run` sandbox around it is the helper's and has its own Go tests). Memcached has no query, timeout or cancel to test and says why in its entry. A 7.5 engine joins by adding one entry
- [x] Driver errors mapped to plain-English codes: wrong password, host unreachable, TLS required, database missing, refused by the network guard, timed out
- [x] Pools: opened on first use, closed after 5 idle minutes, at most 3 per connection and 30 in total; drivers loaded lazily inside each adapter
  - 10 pools open at once × 3 connections = 30. `pg` and `mysql2` are imported by their adapters (pure JS, no native add-ons)
- [x] Release check: the release build (`installer/release/Dockerfile`) fails if any `.node` file or `binding.gyp` lands in the API's dependencies
- [ ] Measure the API's memory with `pg`, `mysql2`, `ioredis` and `mongodb` loaded and record it in `PLAN.md` 2.4 (on a real server, after 7.2 adds the last two)

#### Connections and secrets (S)
- [x] Migration: `database_connections` (engine, host, port, database, user, TLS mode, CA certificate, read-only or read-write, private-address allowance, encrypted secret, created by, `server_id`), `database_query_history`, `database_saved_queries`
  - Migration 5
- [x] Secrets: AES-256-GCM, key file created on first use in the API's state folder (mode 0600, owner `panel`), outside the database; passwords never returned to the browser, never logged, never in an error
- [x] Connection string parser for `postgres://`, `mysql://`, `redis://`/`rediss://`, `mongodb://`/`mongodb+srv://`, `clickhouse://`, `https://`, `sqlserver://`, `neo4j://`/`bolt://`, splitting it into fields; checked before saving
- [x] Network guard: resolve the host, refuse loopback (other than this server), private, link-local and cloud-metadata addresses (169.254.169.254, `fd00:ec2::254`) unless allowed for that connection; connect to the checked address (no DNS rebinding); remote hosts need an admin
  - Every resolved address is checked, IPv4-mapped IPv6 is unwrapped, and the driver connects to the checked address with the name kept for TLS. Adding or changing a connection is admin-only
- [x] TLS verified by default for remote hosts; CA certificate upload; "don't verify" only with a warning
- [x] Read-only by default, enforced by the engine (`BEGIN READ ONLY`, `START TRANSACTION READ ONLY`, SQLite `readOnly`); viewers always read-only
  - SQLite `readOnly` is passed to the helper, which forces it for non-admins
- [x] Limits: statement timeout (30 s default, up to 5 min per connection), 500 rows per page, 64 KB per displayed value with "download full value", 100 MB export cap
  - SQLite is capped at 25 s by the helper
- [x] Test-connection button

#### This server's databases (H)
- [x] Helper `databases.discover` (read-only): listening sockets (`ss`) and Unix sockets matched to their process, running Docker containers from known images with a published port, SQLite files by header under `/var/www`, `/srv` and `/home` (depth 6, 20,000 entries, `node_modules`/`.git` skipped, links never followed); engine, version (from dpkg, never by logging in), port, installed by the panel or not (from the change journal)
- [x] Helper `databases.accessPreview` / `accessCreate` / `accessDrop`: the panel's own read-only (`panel_ro`) or read-write (`panel_rw`) account on a local PostgreSQL, MySQL or MariaDB, created as the engine's admin. The exact statements are previewed (password masked), the generated password goes straight to the API, creating again resets the password and refreshes the grants, and dropping keeps any object the account created (reassigned to `postgres`). Grants are per database and schema on every version, never `pg_read_all_data` or `*.*`, which would read the server's password hashes. Redis/Valkey and MongoDB accounts move to 7.2 with their adapters
- [x] Helper `databases.sqliteQuery`: one statement per call, run by a short-lived worker as the file's owner (the panel's Node with `node:sqlite` under `systemd-run`: no network, 512 MB, stopped at the time limit), never for a root-owned file or one reached through a link, read-only for viewers whatever the API asks, busy timeout so a running app isn't blocked

#### Relational screens (W)
- [x] Sidebar "Databases"; `/databases` lists this server's databases (discovered) and saved connections, with "Add connection"
- [x] `/databases/$id` with tabs (`validateSearch`): Browse, Query, and later Overview, Activity, Users
- [x] PostgreSQL, MySQL/MariaDB and SQLite adapters, plus the relational browser:
  - SQLite has not been tried end to end on a real server yet (the helper side is merged). Clicking a foreign key opens the referenced table, not yet the exact row
  - navigation: databases → schemas → tables and views, with estimated row counts
  - each table's columns, types, keys, indexes, foreign keys (clicking one opens the referenced row) and DDL
- [x] Rows paged (keyset where there's a primary key), with sort and filter, never a whole table at once
- [x] Query editor: the Monaco editor from Phase 6 with SQL completion from the schema, the time taken, the row count, `EXPLAIN` as a tree, a Cancel button (`pg_cancel_backend`, `KILL QUERY`)
- [x] Export the current result as CSV or JSON (capped); responses sent with `Cache-Control: no-store`
- [x] Guides: adding a connection, this server vs a connection string, the panel's access account, read-only vs read-write, the SSH tunnel for a desktop client
- [x] ENDPOINTS, ARCHITECTURE updated as each piece ships

### 7.2 NoSQL (v0.10.0)
- [x] Redis/Valkey adapter and key-value screens:
  - databases 0–15, keys found with `SCAN` and a pattern (never `KEYS *`)
  - each type shown its own way (string, hash, list, set, sorted set, stream, RedisJSON), with its TTL and memory size
  - command console checked against `COMMAND INFO`, so read-only connections refuse commands flagged `write`
- [x] MongoDB adapter (`mongodb` without native add-ons) and document screens:
  - databases → collections with counts and indexes
  - documents paged as JSON or a table of the top fields, with a filter, sort and projection
  - `find` and `aggregate` in the editor; `$out`/`$merge` refused on read-only connections
  - `mongodb+srv://` is refused (it needs DNS SRV lookups past the network guard): paste the standard `mongodb://host1,host2/` form. The connection goes straight to the checked address, so a replica set member that is a secondary answers reads (`primaryPreferred`)
- [x] Memcached adapter (small text-protocol client): stats, get and set by key, key listing through `lru_crawler metadump` where enabled
- [x] Helper access accounts for Redis/Valkey (ACL user, `ACL SAVE` or `CONFIG REWRITE`) and MongoDB (`readAnyDatabase`/`readWriteAnyDatabase`), through `redis-cli`/`mongosh` on the loopback port; refused with the reason when the server needs a password (the panel never reads a database's password files)
  - Where the server needs a login (a MongoDB with authorization on, as the `mongodb` recipe installs it, or a Redis with `requirepass`), the access dialog asks for an admin login that is used once to create the account and never stored or logged. Dropping the account there still refuses (it takes no admin login yet)
- [x] Integration tests against Redis 7, Valkey 8, MongoDB 8 and Memcached 1.6 in the CI `database-engines` job (`nosql.integration.spec.ts`)
- [x] Recipe `mongodb`: MongoDB 9.0 from MongoDB's apt repository (key `server-9.asc` built in), 127.0.0.1 only, logins required (a systemd drop-in adds `--auth --bind_ip 127.0.0.1`; `/etc/mongod.conf` stays the package's), an admin account the person names and sets a password for. Refused with the reason where MongoDB publishes no `mongodb-org-server`: published for Ubuntu 22.04/24.04 on amd64 and arm64, Debian 12/13 on amd64 only (checked December 2026). An existing MongoDB set up without the panel is left alone
- [x] Recipe `mongodb-database`: an account with `readWrite` on one database, made by logging in as the admin (whose password is asked for and not kept); an existing account is left as it is; undo leaves it in place. The password is typed by the person, like `postgres-database`, not generated and shown once
- [x] Recipe `valkey` (Debian 13 and Ubuntu 24.04 and later; refused on Debian 12 and Ubuntu 22.04, and next to Redis, which uses the same port); recipe `redis-user` (an ACL account per app for Redis or Valkey: password sent as its SHA-256, no admin or dangerous commands, optionally only keys starting with `<name>:`, saved with `CONFIG REWRITE` or `ACL SAVE`; undo deletes it)
- [x] Recipes `mysql` (Ubuntu's package; refused on Debian, which packages MariaDB instead, rather than MySQL's apt repository, whose setup package asks questions nobody can answer), `mysql-database`, `memcached` (127.0.0.1, memory size through a systemd drop-in), `sqlite` (the command-line tool). New step kinds: `guard.packaged`, `service.reconfigure` (daemon-reload then restart), `mongodb.admin`, `mongodb.database`, `redis.user`, `mysql.database`
- [x] Catalog entries under Software › Databases and a guide for every recipe and screen

### 7.3 Editing (v0.10.0)
- [x] Structured edits built on the server as parameterized statements:
  - relational: edit a cell, insert a row, delete rows
  - document: edit (validated JSON), insert, delete
  - key-value: set a value or TTL, rename, delete, add fields or members
  - Relational: PostgreSQL, MySQL/MariaDB, SQLite; tables with a primary key only, up to 500 rows per delete
  - Document (MongoDB): replace by `_id` (canonical EJSON, checked on the server; a changed `_id` is refused), insert, delete up to 500 by `_id`. Plain whole numbers are saved as Int32 (the editor warns)
  - Key-value (Redis/Valkey): set a value and TTL, expiry, rename (`RENAMENX`, never overwrites), delete, hash/list/set/sorted-set items. Memcached: set and delete only. Binary or cut-off values are not editable; removing a list item is left to the console
  - Not yet tried on a real server
- [x] Every change previewed as the exact statement or command with its values; runs in a transaction where the engine has one; changed-row count shown after
- [x] Changing data needs a read-write connection, an admin, and the password within the last 5 minutes (`auth.reauth`)
- [x] Destructive statements need the database's name typed to confirm:
  - `DROP`, `TRUNCATE`, `ALTER ... DROP`, and `DELETE` or `UPDATE` without a `WHERE`
  - `FLUSHDB` and `FLUSHALL`
  - dropping a collection, index or database
  - deleting by time range

  A per-adapter tokenizer flags them; it is a confirmation step, while read-only mode is the security boundary
  - SQL is checked in the query editor and on the server; Redis console writes (`FLUSHDB`/`FLUSHALL`) and MongoDB `$out` are confirmed through `domain/destructive.ts`, and console writes go to the audit log. Deleting by time range is not done yet
- [x] Helper `audit.record`: who (from the ticket), which connection, the statement with its literal values replaced by `?`, rows changed; shown under Settings › Audit log
- [x] Query history (per account, values left out) and saved queries
- [x] Helper `databases.dump`: one-off `.gz` download, after a fresh password:
  - `pg_dump`
  - `mysqldump`/`mariadb-dump`
  - `mongodump --archive`
  - `redis-cli --rdb`
  - `sqlite3 .backup` as the file's owner
  - In progress: `databases.dumpStart`/`dumpRead`/`dumpDelete` do PostgreSQL, MySQL/MariaDB, SQLite (`sqlite3 -readonly .dump`, a text dump, as the owner) and MongoDB (`mongodump --archive`, only when the server needs no login: the panel never reads password files) and Redis/Valkey (`redis-cli --rdb` into a private 0700 temp folder under the dump folder, gzipped into the dump, the folder removed whatever happens; only when the server lets local clients in without a password, otherwise refused with the `--askpass` command to run over SSH). Not yet tried on a real server
- [x] Guides: what a change can't undo, taking a dump before a big change, transactions

### 7.4 Health and admin (v0.11.0)
- [x] Overview tab (PostgreSQL, MySQL/MariaDB, SQLite):
  - version and uptime
  - size per database
  - connections in use against the limit
  - the key health number per engine (cache or buffer hit rate; SQLite free space)
  - replication state
- [x] Overview for Redis (memory and evictions) and MongoDB (opcounters): with their 7.2 adapters, which implement the optional `overview` method (`engines/health.ts` lists what each returns)
  - Redis/Valkey (`INFO`): version, uptime, memory used against `maxmemory`, evicted keys, keyspace hit rate, last save, clients against `maxclients`, keys per database, replication role and replicas. MongoDB (`serverStatus`, `hello`, `replSetGetStatus`, `dbStats`): version, uptime, opcounters, WiredTiger cache, connections, size per database, replica set members. Memcached (`stats`): memory used against the limit, hit rate, evictions, connections, items. A figure the panel's account may not read (Redis `@dangerous` commands, MongoDB `clusterMonitor`) becomes a note instead of an error
- [x] A newer minor version available, for engines the panel installed
  - Helper `databases.updates` reads `apt-cache policy` for the packages of engines the panel installed (from the change journal) and reports installed vs candidate, compared like dpkg does; the API caches it for 10 minutes and the Overview shows the upgrade command, with a note when the candidate is a new major. Only for this server's apt packages: engines in a container (`database-container`) are a follow-up, since their versions need the registry's tag list
- [x] Activity tab: running queries with their age, end one (confirmed, re-auth, recorded in the audit log as `databases.queryEnd`); slow queries from `pg_stat_statements` if installed, or `performance_schema`; refreshes every 5 s
- [x] Activity for Redis (`CLIENT LIST`, `SLOWLOG`) and MongoDB (`currentOp`, the profiler if on): with their 7.2 adapters
  - Redis/Valkey: connected clients (command name only, never arguments) and `SLOWLOG GET`; "End client" is `CLIENT KILL ID` (never the panel's own). MongoDB: `currentOp` (falling back to the account's own operations), `killOp`, and slow operations from `system.profile` when the profiler is on. Same confirmation, re-auth and `databases.queryEnd` audit entry as SQL. Not yet tried on a real server
- [x] Users tab: users and roles listed, read-only; creating a user or changing grants links to the `<engine>-database` recipes
- [x] Alert rule "database unreachable": every saved PostgreSQL, MySQL, MariaDB, Redis, Valkey, MongoDB, Memcached, ClickHouse, Elasticsearch, OpenSearch, CouchDB or InfluxDB connection (this server's databases once saved; SQLite is a file, not a server, and is left out), tried every 5 minutes with a 10 s limit, firing after two failures in a row; "Alert me" on a connection's Overview
- [x] Recipe `database-container`, for any engine and version from an official image:
  - the image is pinned by digest
  - a named volume
  - the port on 127.0.0.1 only
  - the password in a 0600 `.env` (typed or made by the form's generator)
  - memory capped at half the server's RAM

  Shown in Docker and Databases (marked as installed by the panel). Undo keeps the volume; `database-container-remove` deletes it only when the name is typed again. Engines: PostgreSQL 14–18, MySQL 8.4, MariaDB 10.11–11.8, Redis 7.4/8, Valkey 8, MongoDB 7/8, SQL Server 2022 (amd64), ClickHouse, CouchDB, InfluxDB 2, Neo4j
- [x] `database-container` for Elasticsearch 9, OpenSearch 3 and Cassandra 5.0:
  - `vm.max_map_count` raised to 262144 through `/etc/sysctl.d/60-panel-db-<name>.conf`, only when lower; undo and the remove recipe take it away
  - the Java heap is half the container's memory cap; single-node discovery
  - Elasticsearch with security on and the `elastic` password; OpenSearch with its admin password (it requires upper and lower case, a digit and a symbol)
  - Cassandra with heap limits and no login: the official image has no password setting, and the preview and guide say so
  - Elasticsearch and OpenSearch refused under 4 GB of RAM
- [x] PostgreSQL recipe: choose a major version (14–18) from PostgreSQL's apt repository (PGDG), key built in; the distribution's package stays the default

### 7.5 More engines (v0.12.0)
- [x] HTTP adapters with no dependency (on `node:http`/`node:https`, not `fetch`: see PLAN.md 5.9 decisions):
  - ClickHouse (relational, read-mostly): `readonly=2`, cancel by `query_id` with `KILL QUERY`, Explain, Overview, Activity and Users
  - Elasticsearch and OpenSearch (search model: indices with health, documents and size, mapping, query DSL, view/edit/delete a document checked by `seq_no`)
  - CouchDB (document model on the document screens: databases, docs, Mango `_find`, edits carrying `_rev`)
  - InfluxDB 2 (time-series model: buckets, measurements, Flux and InfluxQL, a chart of a result, writing points with line protocol, deleting a time range)
  - Each: http(s):// connection strings, the network guard, TLS, errors in the database-error shape, timeouts, Overview, the "database unreachable" alert, "Connect" from a database found on this server
  - Not yet: InfluxDB 3's SQL; not yet tried against a real server outside CI
- [x] Recipes from vendor apt repositories (keys built in): `clickhouse`, `elasticsearch`, `opensearch` (both refused under 4 GB of RAM), `couchdb`, `influxdb`, `neo4j`
  - each binds to 127.0.0.1 before its first start, turns logins on and sets the admin password typed or generated in the form (the panel doesn't keep it); undo leaves the data
  - amd64 and arm64 on Debian 12/13 and Ubuntu 22.04/24.04, except Neo4j on Debian 12 (its packages need Java 21), refused with the container route offered
  - Neo4j's signing key expires on 31 December 2026; from then the recipe is refused with the reason until a release ships the renewed key
  - Not checked on a real server yet (CI runs them): Elasticsearch's password reset reading stdin, and Neo4j's first password change over HTTP. Elasticsearch prints its first generated password in the apt output; the recipe replaces it straight after
  - Known limit: installing InfluxDB or Neo4j again over the data an undo kept fails at the password step (the old admin login is in the data) and is undone; the guide says so
- [x] Driver packs, signed tarballs on the GitHub release, fetched and checked on first use:
  - `cassandra-driver`: Cassandra/ScyllaDB
  - `neo4j-driver`: Neo4j
  - `tedious`: SQL Server
  - `oracledb` thin mode, with the thick-mode binaries stripped: Oracle
  - Built by `installer/release/build-driver-packs.mjs` (release job `driver-packs`), listed in the signed `SHA256SUMS`; an admin installs one from the connection page ("Install the SQL Server driver (3.4 MB)"). The API verifies the signature and checksum, refuses links, native modules and paths outside `node_modules`, and unpacks into `/var/lib/panel/driver-packs/<version>/<name>`. Tests: `driver-packs.service.spec.ts` (verify, refuse a wrong key, a checksum mismatch, an unlisted or native pack), and CI loads every driver from locally built packs
  - The four engines have connection strings (JDBC-style `sqlserver://host;databaseName=…` too), the network guard, TLS, error mapping, read-only, time limits, an overview (so the database-down alert covers them) and destructive checks. Limits: SQL Server's read-only is a transaction that is always rolled back (a read-only login is the real boundary); Oracle TLS checks the certificate chain but not the host name (thin mode can't match it to an address); Neo4j "Verify" needs a certificate naming the address; no EXPLAIN for SQL Server, Oracle or Cassandra; no Cancel for Cassandra or Neo4j; no row edits from Browse for these engines yet (the Query tab changes data)
- [x] Graph screens (labels, relationship types, Cypher, a neighbour graph) and wide-column rules (partition key required to filter) in the relational screens
  - Not built: editing a node's properties or creating and deleting nodes from the graph screens (PLAN 5.9.2's graph editor); Cypher with *Allow writes* does it for now
- [x] Tier C flavours picked from the version string, with their quirks covered by the contract suite:
  - PostgreSQL-compatible: CockroachDB, YugabyteDB, TimescaleDB
  - MySQL-compatible: TiDB
  - Redis-compatible: Dragonfly, KeyDB
  - MongoDB-compatible: FerretDB
  - Detected once per pool after connecting (`domain/flavour.ts`, version-string fixtures in `flavour.spec.ts`); the page names the engine and lists what it hides, with why (`GET .../flavour`). CockroachDB: its own catalog for DDL, plans, running queries and `CANCEL QUERY`, and `autocommit_before_ddl` off inside each transaction so DDL can't escape read-only; TiDB: read-only runs reading statements only, under `tidb_snapshot`, where TiDB itself refuses writes and DDL (its `READ ONLY` is a no-op, and a stale-read transaction let DDL commit out of it; a fresh TiDB with no GC safe point yet gets a clear refusal, never a read without the snapshot), plus its plan table and statement summary; Timescale: hypertable row estimates; Dragonfly: database count from `CONFIG GET dbnum`; FerretDB: Activity says it has no `currentOp`, and ending an operation is refused; its database list and Overview skip `authorizedDatabases`, which it refuses
  - All seven run against the real engine in the `database-flavours` CI job: the shared contract suite (one entry each in `FLAVOUR_ENTRIES`) and `flavours.integration.spec.ts` for what is particular to each flavour. CockroachDB and YugabyteDB start by `docker run` because a service container can't take a start command
- [x] SSH tunnel connections through a jump host with a key (`ssh2` without its native add-on)
  - The key and passphrase are encrypted like passwords and never returned, logged or put in an error. The jump host's fingerprint is shown by Test, confirmed by the admin and pinned; a changed key is refused with both fingerprints in the message. The jump host is checked by the network guard here, and the database address as the jump host resolves it (`getent hosts`); a name it can't resolve is forwarded as typed and only checked against metadata names (PLAN.md 5.9.5). Tunnels close with their pool
  - The release build removes ssh2's add-on sources and `cpu-features`/`nan`/`buildcheck` before its native check; ssh2 falls back to Node's crypto
  - Tests: `ssh-tunnel.spec.ts`, `database-tunnels.service.spec.ts` (ssh2's own server, keys made per run) and `ssh-tunnel.integration.spec.ts` through OpenSSH to PostgreSQL in the `database-ssh-tunnel` CI job

### Tests
- [x] CI service containers for every adapter, seeded with the same fixtures, running the contract suite
  - Every adapter runs the shared contract suite (`engine-contract.integration.spec.ts`, the same 250-item fixture) against its real engine in CI. `database-engines`: PostgreSQL 17, MariaDB 11, SQLite, Redis 7, Valkey 8, MongoDB 8, Memcached 1.6, ClickHouse 25.8, Elasticsearch 8, CouchDB 3 and InfluxDB 2 (the HTTP engines also run `http-engines.integration.spec.ts` for their edits and models), plus SQL Server 2022, Oracle Free 23 (gvenzl's slim image), Cassandra 5 and Neo4j 5 with drivers loaded from packs built there (`pack-engines.integration.spec.ts` too). `database-engines-more`, a separate job so the first one's runner doesn't take on more memory: OpenSearch 3 (security on, HTTP TLS off) and ScyllaDB 6.2 through the Cassandra driver pack, started by `docker run` (`--smp 1 --memory 750M --overprovisioned 1`, flags a service container can't pass). `database-flavours`: CockroachDB, TimescaleDB, YugabyteDB, TiDB, Dragonfly, KeyDB and FerretDB through their protocol's adapter. Checks an engine can't do are skipped with the reason in its entry: no runaway read for Cassandra, ScyllaDB or FerretDB (no `$where`), no cancel for Cassandra, ScyllaDB, Neo4j (their drivers can't stop a request) or FerretDB (no `currentOp`/`killOp`); the engines CI runs without a password (CockroachDB `--insecure`, YugabyteDB, TiDB, Cassandra, ScyllaDB) only check the unreachable error. Dragonfly freezes `TIME` inside a script, so its runaway read is a counted Lua loop
- [x] No saved password in any response, log line, error, audit entry or query history
  - Tests cover responses, connection-test results and database errors (`databases.service.spec.ts`, `database-error.spec.ts`), literal values are replaced by `?` before the audit log and query history (`redact.spec.ts`), and every Nest logger and console line written during connect, test, query, export, audit and close failures is captured and checked (`databases.service.spec.ts`)
- [x] The network guard refuses metadata, private and rebinding addresses
  - `network-guard.spec.ts`: metadata is never allowed, private addresses only when allowed for that connection, IPv4-mapped IPv6 is unwrapped, a name is refused if any of its addresses is, and the driver connects to the checked address with the name kept only for TLS (no second lookup to rebind)
- [x] Install recipes on the four distributions; heavy engines planned on all four, installed on one
  - The 7.2 recipes run in the setup container test on Debian 12 and 13 and Ubuntu 22.04 and 24.04 (MongoDB, its database form, Valkey, Redis users, MySQL, Memcached, SQLite, and the refusals). The 7.5 recipes are planned on all four, CouchDB and InfluxDB installed on all four, and one heavy engine on each (Elasticsearch on Debian 12, ClickHouse on Debian 13, Neo4j on Ubuntu 22.04, OpenSearch on Ubuntu 24.04), checking 127.0.0.1, the login and that no password is kept. `database-container` installs PostgreSQL 17 in Docker on all four in the same test (Docker gets real volumes in the test's box, since overlayfs on overlayfs can't unpack the image): port 0 picks 5433 next to the packaged PostgreSQL, it listens on 127.0.0.1 only, its folder and `.env` are root's alone, the admin logs in and a wrong password doesn't, no password is in a panel file, and deleting it with its name typed removes the container, volume and folder
- [ ] Release check for native modules; memory budget measured with drivers loaded
  - In progress: the release build fails on any `.node` file or `binding.gyp` (7.1), and so does the driver-pack build (7.5). The memory budget with drivers loaded still needs a real server

- [ ] **Exit:** on a server set up by the panel, find, read and change data in PostgreSQL, MySQL or MariaDB, SQLite, Redis or Valkey, and MongoDB, here and on a remote database through a connection string, without SSH or a desktop client; install one Tier B engine and browse it

---

## Phase 8: Access and files (SSH keys, root login, file explorer, browser terminal)

Four pieces that cut out the last common reasons to SSH in: setting up SSH keys and password login per account, root login to the panel on by default with a switch to turn it off, an explorer for the whole server's files, and a browser terminal with your own shell setup. See PLAN.md 5.10, section 8 ("Root login"), 5.11 and 5.12.

### 8.1 SSH access: keys from your computer, password login per account (S)
The terminal session for setting up an SSH key, turned into screens, ending with the public key uploaded through a file picker; then password login on or off per account. See PLAN.md 5.10.

- [x] Walkthrough page (Server setup › Access › SSH access, linked from Settings › Your account): pick your computer (Windows/macOS/Linux, detected and switchable), check for an existing key, `ssh-keygen -t ed25519 -C <label> -f <path>` with the prompts and sample output explained (passphrase: a password for the key file, never sent, can't be reset, `ssh-keygen -p` changes it), the optional ssh-agent step, each command with a copy button
- [x] Upload by file picker (`accept=".pub"`), drag and drop or paste, read in the browser only (at most 16 KiB). Tips for reaching the hidden `.ssh` folder on each OS. Refused before anything is sent: private keys (`-----BEGIN … PRIVATE KEY-----`), PuTTY `.ppk` (with how to export the public key), anything that isn't exactly one key (several lines: pick one). RFC 4716 keys converted to one line and shown
- [x] Fingerprint (SHA256) worked out in the browser and shown next to `ssh-keygen -lf <path>.pub` for comparison; the helper checks the key again and works out the fingerprint itself
- [x] Install for an account (yours by default, others by an admin with re-auth) through the existing `ssh.key` step, with a plan preview of the line and permissions (recipe `ssh-key-add`)
- [x] Log-in screen: the `ssh` command with port and `-i` filled in, the server's host key fingerprints to compare before typing `yes`, and a "Check my login" button that matches `Accepted publickey for <user> … SHA256:<fp>` in the journal since the key was added (`ssh.keyLoginCheck`; `ParseKeyLogins` reads the fingerprint)
- [x] `~/.ssh/config` builder: `Host` (server name), `HostName`, `User`, `Port`, `IdentityFile`, `IdentitiesOnly yes`, with how to open the file on each OS
- [x] Keys list per account (H): type, label, fingerprint, options shown read-only, added by Panel or not, last used (`ssh.keys`)
- [x] Remove a key (H)(S): `ssh.keyRemove` by fingerprint, backup first, other lines kept byte for byte, typed confirmation for keys Panel didn't add, refused when it's the last key of an account with password login off (recipe `ssh-key-remove`)
- [x] Password login per account (H)(S): `ssh.userPasswordAuth` owns `/etc/ssh/sshd_config.d/99-panel-users.conf` (`Match User` blocks, closed with `Match all`); choices are server default, allowed, not allowed; the value in force read from `sshd -T -C`, with another file's winning rule shown read-only (`ssh.access`)
  - [x] Check how a `Match` inside an included file is scoped on the OpenSSH of all four distros, and test both cases
  - [x] Off: needs a key in `authorized_keys`; for your own account or an admin, also a key login in the last 7 days (`guard.ssh-key-login` with `user` and fingerprint); a non-admin with no keys is allowed with typed confirmation
  - [x] On: needs a usable password (`passwd -S`), with an offer to set one; lists and offers the fail2ban and `ufw limit` protections
  - [x] Refuse any change that leaves no admin able to SSH in
  - [x] Every change: preview, re-auth, `sshd -t`, reload (never restart), then `sshd -T -C` for every listed account and one unlisted; restore and reload on any mismatch; one audit entry; undo
- [x] Guides, brief by default: the walkthrough; passphrase and agent; one key per computer or per server with `~/.ssh/config`; "I lost my computer or my key" (provider console, reset root password, rescue mode, another key, then add the new key and remove the old one; backing keys up); troubleshooting (`ssh -v`, permissions, too many authentication failures, changed host key, Windows key permissions); the warning before turning passwords off says the panel is still a way back in
- [x] Tests: web (the fingerprint matches `ssh-keygen -lf` fixtures for ed25519, RSA and ECDSA; private keys and `.ppk` refused with no request sent; RFC 4716 conversion); helper (Match file render, `sshd -t` failure restores, last-key and last-admin guards, removing one line keeps the rest); container test with a real sshd on the four distros checking `sshd -T -C` per account
  - Result on Debian 12 and 13 and Ubuntu 22.04 and 24.04: a `Match` in an included file stays inside that file even without `Match all` (sshd_config's lines after the Include keep applying to everyone, `sshd -t` passes). Panel still closes its file with `Match all`, so it doesn't depend on that
- [x] Protocol schema, ENDPOINTS.md and ARCHITECTURE.md updated in the same change

### 8.2 Root login to the panel: allowed by default, with a switch to turn it off (S)(H)
See PLAN.md section 8, "Root login".

- [x] Installer writes `allow_root = true`; the API's zod default and the helper's default become `true`; existing installs keep the value they have (updates never rewrite it)
- [x] Settings › Access: "Allow root to log in to the panel" switch (`access.rootLogin`, re-auth, audited); the helper rewrites only `allow_root` in `/etc/panel/config.toml`, like `access.allowlistSet`, and the API swaps it live
- [x] Turning it off is refused unless another admin account can log in to the panel (in an admin group, usable password); it ends root's open panel sessions (`auth.revoke`) and says so first
- [x] After the wizard creates an admin user, a dismissible suggestion to turn root login off (never done automatically)
- [x] Guide: what it changes (panel only, not SSH's `PermitRootLogin`), the protections root has meanwhile (claim token, rate limits, 2FA), and `sudo panelctl allow-root on` over SSH as the way back
- [x] Update ENDPOINTS.md (1007 message), docs/commands.md (`[auth] allow_root`), and the helper and API tests that assume `false`

### 8.3 File explorer: the whole server, the way `cd` and `ls` see it
Grows today's read-only app-folder browser (`/files`) into an explorer for the whole server, as the logged-in account by default. Replaces the post-v1 "file manager" item. See PLAN.md 5.11.

#### Helper (H)(S)
- [x] `files.*` take an absolute path and a `mode` (`self` | `root`); a `/`-rooted open in `beneath` with `RESOLVE_NO_MAGICLINKS`; app folders keep "save as the folder's owner"
- [x] Run each call as the logged-in account on a locked thread (`setfsuid`, `setfsgid`, per-thread `setgroups`, as `beneath/write_linux.go`), always restored; test: a listing matches `sudo -u <account> ls -la`
- [x] "Permission denied" answers carry the folder's owner, group and mode, so the page can say why
- [x] Never-shown list (even as root): `/var/lib/panel/totp/`, the database encryption key, the claim token, sessions, the helper socket
- [x] Secret list (password again, audited): today's patterns plus `/etc/shadow`, `/etc/gshadow`, SSH host keys, `~/.ssh` private keys, `/etc/panel/config.toml`, Let's Encrypt `privkey.pem`
- [x] Protected paths for writes (typed confirmation, never recursive delete): `/` and top-level folders, `/boot`, `/etc/ssh`, sudoers, `passwd`/`group`/`shadow`, `fstab`, `pam.d`, `/etc/panel`, `/opt/panel`, `/var/lib/panel`, `/usr`, protected units; `sshd -t` / `nginx -t` before saving their configs
- [x] Only regular files are opened (`O_PATH` + `fstat` first): devices, FIFOs and sockets never read; `/proc` files read up to the 1 MB cap
- [x] Search by name (as the account, one filesystem, skips `/proc` `/sys` `/dev`, 1,000 results or 10 s) and Tab completion (`files.complete`)
- [x] Folder sizes as a cancellable job with a time limit (`du`-like, in Go)
- [x] Writes: new, rename, move, copy (jobs across filesystems), delete (backup up to 10 MB, folder preview of count and size, typed name for a non-empty folder), chmod (with `-R` count first), chown (root only)
- [x] Upload in 1 MiB chunks to `/var/lib/panel/uploads/`, moved into place as the account; size limit and free-space floor as settings; unfinished uploads cleaned after an hour
- [x] Download a file or a folder (`.tar.gz`/`.zip`) in chunks, never whole in memory
- [x] Compress and extract with Go's standard library: entries outside the target refused, size and count limits
- [x] `dpkg -S` owner and Panel's marker in the info call

#### API (S)
- [x] `/api/v1/files` with `path` and `mode`; upload, download, search, complete, sizes, chmod, chown, archive routes; CSRF on writes, password within 5 min where PLAN 5.11 says
- [x] "View as root": admins only, needs the password, ends after 15 minutes, audited on and off
- [x] Pinned folders per person (new migration)
- [x] Audit every write and every secret read; plain browsing isn't audited

#### Web
Built in #54; the two missing pieces (the info panel's site, and bulk move, delete, chmod, chown and download for a multi-selection) were added in #57. Every box below was clicked through in headless Chromium (Playwright) against the dev container (`dev/compose.yaml`: the real helper as root, the API as `panel`, the built web app), logged in as alice (admin) and bob (viewer), with nginx installed in the container, two sites (one serving `/var/www/shop/public` and `/srv/assets`, one proxying to an app on port 3000 in `/var/www/api`) and test files. That check found and fixed: the Name column squeezed to nothing beside the info panel (name now second, the list scrolls sideways; the panel sits beside the list only on 2xl screens), double-click never opening a file (the selection bar appearing on the first click moved the rows), list times in UTC beside local times in the info panel, the folder-sizes panel following you to the next folder, "1 names", a nested `<main>`, and a 403 burst when View as root was switched off.
- [x] Address bar: absolute and relative paths, `~`, `~user`, `..`; Tab completion; Enter to go; each folder its own URL (`/files?path=`)
- [x] Breadcrumbs with "Copy path", Up, Back and Forward, keyboard (`/` or Ctrl+L, arrows, Enter, Backspace, Delete)
- [x] `ls -la` columns (name, size, `rwxr-xr-x` and octal, owner:group, modified, link target, broken links in red), show or hide dotfiles, sort, filter, folders first; paged, virtualized list for big folders
  - A 6,000-entry folder: the first 5,000, "Load more" for the rest, about 40 rows in the page at a time
- [x] Side list: home, `/`, `/etc`, `/var/www`, `/var/log`, app folders, pinned folders
- [x] Info panel (stat, package, Panel marker, app or site using it)
  - Site: "serves its pages from here", "forwards visitors to the app here" (from the app's listening port), "this is its Nginx config", "(turned off)" for a disabled one, and an "Open Sites" link
- [x] View: text, images (SVG as an image), binary note; logs open in the Logs viewer; Edit opens the Monaco editor
- [x] Upload (drag and drop, folders too, progress), download, bulk select and actions, chmod dialog in sync with octal, `777` warning
  - Bulk: move into a folder (a name already there is refused and listed, the rest move), chmod, chown as root, delete (files backed up, a non-empty folder needs `delete N` typed, protected entries left out), several entries as one `.tar.gz`/`.zip`, the Delete key on a multi-selection
  - The password prompts weren't seen: each run started within 5 minutes of logging in, which counts as a recent password
- [x] Red bar and timer while View as root is on; the account each write runs as is shown before it runs
- [x] "In a terminal: …" under every action, with a copy button
  - Upload (`scp` to the server) and download (`scp` from it) got theirs in #57; Folder sizes now says `sudo` as root
- [x] App "Browse files" and the dashboard's disk card open the explorer (at the app folder, at folder sizes)
  - The Apps page's "Browse files" for found apps was clicked; a deployed app's detail page uses the same link, but there was no deployed app in the container. The disk card now links with `sizes=1`, which starts Folder sizes on open (checked on `/home/alice`); the container's only filesystem is Docker's `/etc/hosts` bind mount, so its own link lands on a file
- [x] Phone layout: drawer side list, two-line entries
  - At 390 px: no sideways scroll, the drawer closes once a place is chosen, each tap adds a name to the selection (no Ctrl or Shift on a phone), double-tap opens

#### Guides
- [x] The map of a Linux server; permissions in plain words; why "Permission denied" and when View as root fits; before changing system files (backups, prefer the recipes, putting a backup back); big transfers with `scp`/`rsync`

#### Tests
- [x] Helper: as-account listing matches `sudo -u`; never-shown paths refused as root; protected paths; devices and FIFOs never opened; magic links not followed; zip-slip and bomb archives refused; upload staging cleaned; credentials restored after a panic
- [x] Container test on the four distros: browse as a non-admin, View as root, upload, edit `/etc/nginx` with `nginx -t`, delete with backup (`installer/test/run-files-test.sh`, the `files` job in install-test.yml; passes on all four in CI)
- [x] Web: path parsing (`~`, `..`, relative), completion, octal and `rwx` conversion, terminal command text
- [x] ENDPOINTS.md, ARCHITECTURE.md and the protocol schema updated in the same change

### 8.4 Browser terminal: your own shell, set up the way you set it up (S)
Your login shell in the browser, with your bash or zsh, theme, plugins, aliases and default editor working, as `ssh` would give you. Replaces the post-v1 "opt-in web terminal" item. See PLAN.md 5.12.

#### Helper (H)(S)
- [x] PTY from `/dev/ptmx` (own small openpty or `creack/pty`); `terminal.open` (account or root, start folder, size), a raw byte stream per terminal after a JSON-RPC handshake, `terminal.resize`, `terminal.close`, `terminal.list`
  - Built: `internal/pty` (own openpty, no cgo), `terminal.*` with `rpc.Hijack` for the byte stream. The methods are unit-tested with a fake PTY; the real PTY test (`pty_linux_test.go`) passes in CI on Linux amd64 and arm64
- [x] Login shell from `/etc/passwd` with `argv[0]` `-zsh`/`-bash`, starting in `/` by default (the start folder when one is passed; a per-person setting switches to the home folder; `HOME` stays the account's home so `cd ~` works); environment built from scratch (`HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH` from `login.defs`, `LANG` from `/etc/default/locale`, `TERM=xterm-256color`, `COLORTERM=truecolor`)
  - Shell, `login.defs` `ENV_PATH`/`ENV_SUPATH`, `/etc/default/locale` and the start folder (a folder the account can't enter falls back to `/` with a note) are unit-tested; `systemd-run` builds HOME, USER, LOGNAME and SHELL from `User=`
- [x] PAM session through `/etc/pam.d/panel-terminal` (`pam_limits`, `pam_env`, `pam_systemd`, `pam_loginuid`), installed by the installer and on the uninstaller's allowlist; shows in `who` and `loginctl`, gets `XDG_RUNTIME_DIR`
  - Built: `installer/files/pam.d-panel-terminal` (auth always denied), written by `install.sh`, added on upgrade, on `panelctl`'s allowlist; systemd opens the session (`PAMName=`), `UtmpMode=user` writes `who`. Checked by `run-terminal-test.sh`, which passes on all four distros in CI
- [x] Drop to the account (`setgid`, `initgroups`, `setuid`, then a `getuid` check) before anything runs; its own transient scope so closing ends everything it started
  - Built: systemd drops to the account, then `panel-helper shell-exec` checks uid, gid and that root can't be regained before it execs the shell. A transient **service**, not a scope (a scope keeps the helper's sandbox); a forced end kills the shell's session, and systemd stops the rest of the unit (`KillMode=control-group`: systemd refuses any other mode with `PAMName=`, so a tmux server started here ends with the terminal). Linux-only checks run in CI
- [x] Detached for 15 minutes with the last 1 MiB of output kept, reattach replays it; `SIGHUP` after that, and `SIGHUP` then `SIGKILL` after 5 s on logout, session revoke or password change
  - A new attach takes the terminal over (the old tab gets close 4008); a logout ends it at once through `Tickets.OnRevoke`
- [x] Backpressure: stop reading the PTY while the browser is behind; caps of 4 terminals per person and 10 per server
  - The pump writes to the attached connection blocking; the API pauses the helper stream over 256 KiB buffered in the browser's socket
- [x] Optional recording (asciinema `.cast`, `/var/lib/panel/recordings/`, root only, 30 days), off by default
  - Output and resizes only, a 100 MiB cap per file, pruned hourly

#### API (S)
- [x] `POST /api/v1/terminals` (re-auth within 5 min, plus 2FA when on; CSRF) returns a one-time ticket; a WebSocket per terminal for binary frames (checks `Origin`, the cookie and the ticket), separate from the live socket
  - The two-step code counts for 5 minutes per login, so several tabs don't each need one (codes can't be replayed). Reattaching (`POST /terminals/:id/attach`) needs the resume key the browser kept, not the password
- [x] Settings › Access: "Browser terminal" switch (off on install) and the accounts allowed (admins by default); the wizard offers it at the end
  - Kept by the helper in `/var/lib/panel/terminal.json`; the wizard's overview offers it once the recommended steps are done
- [x] Typing counts as activity for the panel session; 30-minute idle close (a setting); the 12-hour limit still applies
  - Idle close is 5 to 30 minutes: past 30 the panel login itself would have ended
- [x] Audit: start, end, account, root or not, IP, duration; never keystrokes unless recording is on

#### Web
- [x] `features/terminal`, lazy-loaded xterm.js (fit, search, web-links, Unicode 11, WebGL), bundled, not from a CDN
  - xterm 6 and its add-ons in their own chunk (about 505 kB, 131 kB gzipped), loaded only by the terminal view
- [x] MesloLGS NF shipped as a web font and used by default so Powerlevel10k and other Nerd Font themes draw correctly; font, size, colour theme, cursor and scrollback per browser
  - Regular and Bold as WOFF (about 1.4 MB each; italics are synthesised); Apache-2.0 licence and notice in `apps/web/public/licenses/meslo-lgs-nf/`
- [x] Truecolor, mouse, resize, bracketed paste, alternate screen (nano, vim, nvim fully usable)
  - xterm.js defaults kept; checked with nvim in `run-terminal-test.sh` (CI)
- [x] Copy on select, Ctrl+Shift+C/V and right-click; confirm before pasting several lines
- [x] A note about Ctrl+W/T/N, and full screen with Keyboard Lock where the browser supports it
- [x] Tabs; "Root shell" button for admins (re-auth, red bar); "recorded" mark when recording is on
- [x] "Open terminal here" on Files, Apps and Sites (start folder passed to the helper, never typed into the shell)
  - A small `open-terminal-here.tsx`, placed in today's Files header; it moves with the 8.3 explorer
- [x] Phone: extra key row (Esc, Tab, Ctrl, Alt, arrows, `|`, `~`, `/`, `-`), pinch to zoom
- [x] Links both ways with Settings › Your terminal (shell, theme, editor)

#### Guides
- [x] What it is (the same as `ssh`), first commands, copy and paste and the browser's keys, `sudo`, tmux for long jobs, why prompt icons need the font, reading a pasted command before running it (warning before `rm -rf`, `chmod -R 777`, `curl … | sh`, root)

#### Tests
- [x] Helper: the shell runs as the account (uid, gid, groups), login files are read (a marker in `.zprofile` and `.bash_profile`), the environment has nothing from the helper, a closed terminal leaves no processes, reattach replays output, logout ends terminals, caps enforced
  - Written: unit tests with fakes pass on every platform; the real-shell parts (uid/gid/groups, `.bash_profile` marker, a clean environment, no processes left) are `system_integration_test.go` (root, Linux, tag `systemintegration`, run by hand); `run-terminal-test.sh` checks the same on the four distros in CI. `run-terminal-test.sh` passes on all four in CI
- [x] Container test on the four distros: bash and zsh with Oh My Zsh, `nvim` opens as the default editor, resize, a root shell needs re-auth
  - Written: `installer/test/run-terminal-test.sh` and the `terminal` job in `install-test.yml`; passes on all four distros in CI
- [x] Web: the extra key row's sequences, paste confirmation, reconnect
- [x] ENDPOINTS.md, ARCHITECTURE.md and the protocol schema updated in the same change

- [ ] **Exit:** from a fresh browser, set up an SSH key with the file picker and log in with it, turn password login off for one account and keep it on for another, turn root login to the panel off and back on, find, read and fix a file anywhere on the server (an Nginx config, a log, a wrong owner, what's filling the disk), and open a terminal in the browser with your zsh theme and editor working, all without SSH and on a phone as well as a desktop

### 8.5 Setup page: one-time steps only, done steps shown as done

- [x] Installing updates (`system-upgrade`) moved off the setup page to Settings › Server updates (it is done again and again, not once). The helper counts pending updates from apt's lists (`system.updates`, `GET /system/updates`: package names, the security ones, the lists' age), cached until apt's state changes; when the lists are over a day old it runs `apt-get update` itself, at most every 6 hours and never while a job runs. The navbar shows "Server updates available (N)", linking to the screen
- [x] Recipe `ssh-port` removed with its guide, tests, step kinds (`ssh.port`, `ssh.socket-restart`) and docs. Why: moving SSH's port is risky on a server that may be in production (a wrong step locks the admin out) and adds no real security. A server where it was applied keeps working: the panel leaves `/etc/ssh/sshd_config.d/10-panel-port.conf` and its firewall rule alone, and its journal entries still list (the protocol keeps the two step kinds), but those jobs can no longer be undone from the panel. To go back to port 22 by hand, open port 22 in the firewall first, keep a second SSH session open, then remove the drop-in, run `sshd -t` and reload SSH
- [x] Other non-one-time recipes moved, not deleted: `ssh-key-add`, `ssh-key-remove`, `ssh-password-login` to the SSH access page (actions on an account); `database-container`, `database-container-remove` and the per-app `postgres-database`, `mysql-database`, `mariadb-database`, `mongodb-database`, `redis-user` to Databases (actions on an engine: "New database" / "New account")
- [x] Per-account steps (Node.js through nvm, PM2, Docker without sudo) check every human account (`per_person` in the recipe) and show "Done for ola"; the recipe page starts the account field with the logged-in user (or the account it's done for) and says it is per account (`doneFor`, `accountInput`)
- [x] Go (`/usr/local/go/VERSION` or the distribution's package) and Python 3 already installed count as done, with what was found; Python names pip/venv when they are missing (`set_up_when` `files`, `extras`, `note`)
- [x] Databases on the setup page: optional, so not counted in progress. Installed engines listed with "Open in Databases", the others grouped by kind (relational, key-value, document, search, time-series, graph) in a compact grid
- [x] Guides, ENDPOINTS.md, ARCHITECTURE.md and PLAN.md updated in the same change

---

## Post-v1 backlog

Ordered and described in [PLAN-V2.md](PLAN-V2.md). New items there (DNS, email, server templates, uptime checks and more) are added here when their release starts.

- [ ] Preview deployments per branch, zero-downtime deploys (blue/green for PM2 and Compose)
- [ ] PHP-FPM + WordPress recipe
- [ ] App folders (browsing and reading done, Phase 4 › Apps; the code editor moved to Phase 6 › Code editor in the browser): Git from the page: changes, commit and push to the connected repository, pull `main`/`master` or another branch, switch branches. Uncommitted work is never discarded without a warning
- [ ] Backups: databases and web roots to S3-compatible storage on a schedule
- [ ] Community recipes (signed by a review process)
- [ ] Multi-server: helper agent mode over mTLS, with a central dashboard
- [ ] More distributions: RHEL/Alma/Rocky (dnf, firewalld)
- [ ] Teams and RBAC beyond admin and viewer
- [ ] More database engines on the same adapter interface (PLAN.md 5.9.1 Tier D): cloud NoSQL (DynamoDB, Firestore, Cosmos DB), vector and search engines (Qdrant, Weaviate, Milvus, Meilisearch, Typesense), etcd, Turso/libSQL
