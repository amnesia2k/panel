# Panel: Implementation Plan (v1)

This plan builds on `docs/original-design.md`. It keeps the vision and fixes several technical problems in the original design that would have caused trouble during implementation (see section 1).

---

## 0. What we are building

A self-hosted server panel that:

1. Installs with one command on **fresh servers and on servers already in production**, without a reboot, without restarting anything, and without touching existing software.
2. Logs users in with their real Linux accounts.
3. Shows live and historical metrics, services, Docker containers, and logs, with controls for each.
4. **Sets up the server for the user.** They pick what they want ("Nginx", "PostgreSQL", "a site for `app.example.com` → `127.0.0.1:3000` with HTTPS"), and the panel runs the commands, writes the config files, enables the site, issues the certificate, and checks that it works. Nobody has to learn `sites-available`, symlinks, `nginx -t`, or `certbot`.
5. Can be removed completely, leaving the server as it was before.

**Positioning:** "Turn a bare VPS into a working server without learning the commands, and do it safely on the server you already have." Monitoring is the base. **Guided setup (provisioning) is the main product goal after monitoring**, and Sites (domain → app with HTTPS) is the first and most important feature of it. This is not a cPanel clone for shared hosting: reseller accounts and billing stay out of scope. Email and DNS come after v1, in stages, with full mailbox hosting last and only on a dedicated server (see [PLAN-V2.md](PLAN-V2.md)).

**Two kinds of change, two rules:**
- **The panel's own install, update, and uninstall** never touch anything that already exists on the server (section 4).
- **Setup actions the user asks for** (installing Nginx, creating a site) do change the server, but only after showing a preview of every change, and only in files the panel created and marked. The panel never edits a config file it did not create (section 5).

---

## 1. Corrections to the original design

These are technical problems in `docs/original-design.md`. Each one would have broken something or created a security hole.

| # | Original assumption | Problem | Fix |
|---|---|---|---|
| 1 | The unprivileged API checks passwords with PAM (`authenticate-pam`) | `pam_unix` needs to read `/etc/shadow`. A non-root process can only check **its own** password (through `unix_chkpwd`). Logins would fail for every real user. | **PAM runs inside the root helper.** The API forwards the username and password over the Unix socket and never checks credentials itself. |
| 2 | "Read-only access to the Docker socket" | The Docker socket has no read-only mode. Anyone who can talk to it can start a privileged container and become root. Putting the API user in the `docker` group gives it full root access, which defeats privilege separation. | **Only the helper talks to `docker.sock`**, and it exposes a fixed set of operations (list, inspect, logs, start, stop, restart, stats). "Read-only" in the original design really means "never reconfigure the daemon", and that rule stays. |
| 3 | The API reads journald and `/var/log` directly | That needs the `adm` or `systemd-journal` group, and some files are root-only. | Logs are streamed **through the helper**, which handles the file allowlist and passes data to the API as streams. |
| 4 | Reverse proxy (Nginx) in front of the API | This adds a dependency, and touching the user's Nginx is risky. | The API serves HTTPS on its own port (8443) directly. Proxying through Nginx on a domain is an **opt-in** later. |
| 5 | Install Node with the system | Production servers often have their own Node (nvm, NodeSource, or the Node used by PM2 apps). Changing it breaks the user's apps. | **Bundle a private Node runtime** in `/opt/panel/runtime/`. Never use or change the system `node`. |
| 6 | `ufw allow 8443` | If UFW is **inactive**, enabling it can lock the user out of SSH. Many servers use nftables, firewalld, or only a cloud firewall. | Only add a rule if UFW is already **active**. Otherwise print instructions, including a reminder about the cloud provider's firewall or security group. Never turn on a firewall. |
| 7 | Next.js for the frontend | SSR is not needed, and Next.js adds a server runtime. | **React + Vite static SPA**, served by the API. |
| 8 | Panel is reachable on the internet as soon as installation finishes | Bots will try `root` with common passwords right away. | **Claim token:** the installer prints a one-time token, and the first login must include it. Root may log in to the panel by default, behind the claim token, lockout and rate limiting (in Phase 1, not Phase 6) and optional 2FA. An admin can turn root login off in Settings › Access. |
| 9 | `sudo` group means admin | Some systems use `admin` or `wheel`, or grant sudo through `/etc/sudoers.d`. | The helper decides admin status from a configurable list of groups (default `sudo`, `admin`, `wheel`). Anyone outside it is read-only. |
| 10 | Uninstall "removes what the installer added" | Without a record of what was added, the uninstaller has to guess. | **Install manifest** at `/var/lib/panel/manifest.json` lists every file, user, unit, and firewall rule that was added. Uninstall replays it in reverse. This also makes reinstalling idempotent. |

---

## 2. Architecture

```
Browser ──HTTPS + WSS (:8443)──▶ panel-api  (Node 22 LTS, user "panel", unprivileged)
                                    │  • sessions, CSRF, rate limits, validation
                                    │  • metrics sampler (/proc, /sys are world-readable)
                                    │  • SQLite: settings, sessions, metric history, audit
                                    │
                                    │  JSON-RPC over Unix socket /run/panel/helper.sock
                                    │  (SO_PEERCRED: only uid "panel" may connect)
                                    ▼
                                panel-helper (Go, root, small static binary)
                                    • PAM auth → issues opaque "privilege tickets"
                                    • systemctl / journalctl (execve with argv only, no shell)
                                    • docker.sock (fixed op set)
                                    • ufw, crontab, nginx -t, certbot list
                                    • file-log tail (allowlisted paths)
                                    • recipe runner: ~15 validated primitive steps,
                                      background jobs, change journal (section 5)
```

### 2.1 Why the helper is written in Go

- It ships as a single static binary with no runtime, so it is easy to audit and easy to trust.
- `msteinert/pam` gives clean PAM bindings. There is no fragile native Node addon to build on each server.
- It has strong standard support for Unix sockets, `SO_PEERCRED`, and subprocesses.
- The helper should stay under about 5,000 lines, including the recipe runner. New services are added as recipe files, not helper code. If the helper keeps growing, the design has gone wrong.

### 2.2 Helper trust model (privilege tickets)

1. A login request reaches the helper. The helper runs PAM, checks the user's groups and the root policy, and returns an **opaque ticket** with a TTL. The API stores this ticket in the user's session.
2. Every privileged RPC includes the ticket. The helper maps the ticket to a user and role, then checks permission **for that specific operation**.
3. Result: if the API is compromised, the attacker can only act with tickets for sessions that are logged in at that moment, and only through the allowlist. They cannot ask the helper to "act as root".
4. Destructive operations (stop sshd, stop the panel, delete a container, change firewall rules) need a **fresh re-authentication** within the last 5 minutes, the same way `sudo` re-prompts.

### 2.3 Helper RPC rules

- The method list is fixed, and every parameter is checked against a schema. For example, unit names must match `^[a-zA-Z0-9@._:-]+\.(service|timer|socket)$`.
- Commands run with `exec.Command(path, args...)` using absolute binary paths. No shell is ever used.
- Output size and runtime are capped, and streams have backpressure.
- Every mutating call is written to the audit log by the helper itself, so a compromised API cannot erase the trail.

### 2.4 Footprint budget

| Component | RAM target | Notes |
|---|---|---|
| panel-api | ≤ 150 MB | NestJS with the Fastify adapter. Sampler runs at 2 s only while clients are connected, and at 60 s otherwise for history. |
| panel-helper | ≤ 20 MB | Go |
| Disk | ≤ 150 MB | Node runtime (~90 MB), app, SQLite (history capped) |

systemd limits as in the original design: `CPUQuota=20%`, `MemoryMax=300M`, `Nice=10`, `IOSchedulingClass=idle` on the API.

**Measured (v0.2.1, 2026-12-22)** in the dev container limited to 1 vCPU and
1 GB, with 250 extra processes so the process list has real work, and a
simulated open dashboard (live socket, processes and health every 5 s,
history every minute) for 30 minutes:

| Component | Idle (no viewer) | Dashboard open (30 min) | Budget |
|---|---|---|---|
| panel-api memory | 99 MiB | 100 → 109 MiB, flat after ~15 min | ≤ 150 MB ✓ |
| panel-api CPU | 0.02% of a core | 0.95% of a core | — |
| panel-helper memory | 7 MiB | 7 → 9 MiB | ≤ 20 MB ✓ |
| panel-helper CPU | 0% | 0.07% of a core | — |
| Release on disk | 143 MB (Node 103, API deps 36, helper + panelctl 4, web 1) | | ≤ 150 MB ✓ |
| History database | 0.8 MiB for a full 24 h | | — |

Notes:
- Each password check briefly lifts the helper to ~24 MiB: Debian and
  Ubuntu hash passwords with yescrypt, which uses 16 MiB per check by design
  (`sshd` and `sudo` pay the same). It is handed back right away.
- Disk was 208 MB in v0.2.0. Node's official binary is 119 MB with debug
  symbols (the ~90 MB estimate above was low); the release now strips it
  and drops source maps, TypeScript sources, docs and test folders from the
  API's dependencies. Upgrades keep the previous release for rollback, so
  expect about twice that under `/opt/panel`.
- On a real server (4 vCPU / 8 GB, Ubuntu 24.04, running Docker and Nginx
  in production), `panelctl status` showed panel-api 54 MiB, panel-helper
  2 MiB and 143 MB on disk. systemd counts a service's memory differently
  from the per-process figures above, hence the lower numbers.
- Still to confirm on a real 1 vCPU / 1 GB VPS (`sudo panelctl status` shows
  memory and disk), and to watch over the two weeks of use: the helper's
  slow climb from 7 to 9 MiB, in case it doesn't level off.

---

## 3. Tech stack (decided)

| Layer | Choice |
|---|---|
| Monorepo | bun workspaces + Turborepo (bun installs and builds; the API runs on Node 22) |
| API | NestJS 11 + Fastify adapter; class-validator DTOs for requests (playbook), zod for the TOML config; native `ws` gateway |
| Database | SQLite through `better-sqlite3`, using prebuilt binaries bundled per architecture (x64 and arm64) so nothing compiles on the server |
| Web | React + Vite + TanStack Router/Query + Tailwind v4, own primitives with variant maps (playbook), zod for response contracts, uPlot for live charts |
| Helper | Go 1.23+, `msteinert/pam`, Docker Engine API over the socket using raw HTTP (no full SDK, to keep it small) |
| Shared contract | `packages/protocol`: RPC method definitions, generated into both TypeScript and Go types (JSON Schema is the source of truth) |
| Installer | POSIX bash + systemd units, release tarballs per architecture |
| Signing | minisign (or cosign) signatures with SHA-256 checksums |
| Test VMs | Docker dev container for Phase 0; full systemd VMs (Ubuntu 22.04/24.04, Debian 12/13) for installer tests from Phase 1 |

**Supported in v1:** Ubuntu 22.04 and 24.04, Debian 12 and 13, on x86_64 and arm64, with systemd.

---

## 4. Install, update, and uninstall design

### 4.1 Filesystem layout (everything the panel adds)

```
/opt/panel/releases/<version>/   # immutable releases
/opt/panel/current -> releases/<version>
/opt/panel/runtime/node          # private Node, never on PATH
/etc/panel/config.toml           # port, path, allowed groups, root policy, IP allowlist
/etc/panel/tls/                  # self-signed cert + key
/var/lib/panel/                  # panel.db, manifest.json
/var/lib/panel/driver-packs/     # database drivers fetched on first use (panel user, 0700)
/var/log/panel/                  # panel's own logs (also in journald)
/run/panel/helper.sock           # runtime socket (RuntimeDirectory=)
/etc/systemd/system/panel-api.service
/etc/systemd/system/panel-helper.service
/usr/local/bin/panelctl          # CLI: status, url, reset-token, update, uninstall, doctor
user + group "panel" (system, no shell, no home login)
```

### 4.2 Installer flow

1. **Pre-flight (read-only):** OS and architecture, systemd present, root, free disk space, port 8443 free (otherwise suggest the next free port), detect Nginx, Docker, PM2, UFW state, firewalld, Certbot, and existing panels (aaPanel, CloudPanel, Webmin, Cockpit on 9090).
2. **Plan:** print every file, user, unit, and rule it will add. `--dry-run` stops here. Otherwise ask for confirmation (`--yes` for automation).
3. **Download and verify:** fetch the tarball and its signature, verify both, and abort on any mismatch.
4. **Apply:** create the user, unpack into `releases/`, point the symlink, write the config, generate the TLS certificate (a 4096-bit RSA or P-256 self-signed certificate with SANs for every public IP), and write the units. Record each step in the manifest **before** doing it.
5. **Start:** `systemctl daemon-reload`, then `systemctl enable --now panel-helper panel-api`. This starts only these two units and never restarts anything else.
6. **Firewall:** add a UFW rule only if UFW is active. Otherwise print guidance.
7. **Print:** URL, certificate SHA-256 fingerprint, one-time claim token, and an SSH tunnel command as the safest way to reach the panel.
8. **The panel's own installer never runs** `apt upgrade`, `apt install` (unless `--allow-apt`, and then with `NEEDRESTART_MODE=l`), `systemctl restart <anything not ours>`, Docker daemon changes, or Nginx changes.

### 4.3 Updates

`panelctl update` downloads and verifies the new release, unpacks it into `releases/<new>`, runs migrations on a **copy** of the database, swaps the symlink, and restarts only `panel-api` and `panel-helper`. It then runs a health check, and if that fails it swaps back to the previous release and restores the database. The last 2 releases are kept.

Updates can also be started from the browser (Settings → Updates, Phase 5). The API checks GitHub's latest release once a day, and an admin who has entered their password in the last 5 minutes can start the update. The helper runs the same `panelctl update` in its own transient systemd unit, so the update carries on while it restarts the panel's services, with the same signature check, backup, health check and rollback. The page waits, reconnects, and shows the result. `panelctl update` over SSH stays as the way in when the panel won't open.

### 4.4 Uninstall

`panelctl uninstall [--keep-data]` stops and disables the units, then reverses the manifest. It removes only paths listed in the manifest, and it refuses to delete any path outside the allowed prefixes, even if the manifest has been tampered with.

### 4.5 The "production safety" guarantee, and how it is tested

A test VM fixture runs Nginx serving a site, Postgres, Redis, 3 Docker containers, and a PM2 app. An automated test records **PIDs, start times, container `StartedAt` values, and open connection counts** before install, update, and uninstall, then checks afterwards that **nothing changed** apart from the panel's own units. This test is the proof behind the product's main claim, and it runs in CI on every release.

---

## 5. Provisioning: setting up the server for the user

### 5.1 How it works: recipes, previews, and jobs

Every setup task is a **recipe**: a declarative file (YAML) that ships, signed, with each panel release. A recipe has six parts:

| Part | What it does | Example (Nginx) |
|---|---|---|
| `detect` | Find out whether it is already installed and how | `nginx -v`, package source (Debian or nginx.org), config layout (`sites-available` or `conf.d`) |
| `inputs` | A typed form shown in the UI, with validation | none for Nginx itself; domain + upstream for a site |
| `plan` | Work out the exact changes for these inputs | packages to install, files to write, units to enable |
| `apply` | Carry out the plan as a sequence of **primitive steps** | `apt.install`, `file.write`, `file.symlink`, `service.enable`, `nginx.test`, `nginx.reload` |
| `verify` | Confirm it actually works | `systemctl is-active nginx`, HTTP request to port 80 |
| `rollback` | Undo the steps in reverse if anything fails | delete written files, reload the previous config |

**Why recipes are data, not code:** the root helper runs only a fixed set of primitive steps (about 15 of them, each validated and audited). Adding a new service to the catalog means writing a new YAML recipe, not adding root-level code. This keeps the helper small and the catalog easy to grow, which is the core of "ease the use of VPS servers" as more features arrive.

**Plan, then apply (like Terraform):** before anything runs, the UI shows a preview: packages to install, every file with its full content (or a diff), commands to run, and services that will start or reload. The user confirms, and the action re-checks their password.

**Jobs:** long operations (apt install, certificate issuance) run as background jobs in the helper. The UI streams their live output, so the user sees what is happening, and can leave the page and come back. Only one package-manager job runs at a time. If `unattended-upgrades` holds the dpkg lock, the job waits and says so instead of failing.

**Change journal:** every applied job is recorded with its steps and the files it wrote, so the user can see "what did the panel do to my server" and undo a site or a recipe later.

### 5.2 Rules for touching the server

1. The panel **only edits files it created**. Each one starts with a marker comment (`# Managed by Panel — id: <uuid>`) and is listed in the change journal.
2. Existing configs are **detected and shown read-only**, with an optional **Adopt** action. Adopting makes a backup and asks for confirmation before the panel takes over the file.
3. Every Nginx change follows the same pattern: write file → `nginx -t` → if it fails, restore and stop → `nginx -s reload` (graceful, no dropped connections). Never `restart`.
4. apt runs with `DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l`, so installing a package never restarts the user's other services.
5. Never overwrite the user's data: no dropping databases, no deleting web roots, and uninstalling a recipe keeps data unless the user explicitly asks to remove it.
6. All user input goes into templates through **strict validation**, never as raw text. Domains must be valid hostnames, ports 1–65535, upstreams a valid IP or hostname. Characters like `;`, `{`, `}`, or newlines are rejected, because they could inject extra directives into an Nginx config.

### 5.3 Sites (the flagship feature)

The user fills in one form:

| Field | Options |
|---|---|
| Domain(s) | `app.example.com`, optionally `www.` with a redirect to one canonical name |
| Points to | **App on this server** (port, e.g. `3000`) · **Remote address** (`ip:port`) · **Docker container** (pick a container and port from a list) · **Static folder** (`/var/www/<domain>`) · PHP (later) |
| HTTPS | On by default (Let's Encrypt), with HTTP → HTTPS redirect |
| Options | WebSocket support, max upload size, gzip, basic auth, custom headers |

What the panel does under the hood:

1. **Pre-checks:** Nginx is installed (if not, offer the Nginx recipe first). Port 80/443 belong to Nginx and not to Apache or another server. The domain's DNS A/AAAA records point to this server's public IP. If DNS is wrong, explain exactly which record to set at the registrar and stop before requesting a certificate, so Let's Encrypt rate limits are never wasted.
2. **Certificate:** run `certbot certonly --nginx` (certbot answers the challenge from a temporary server block and leaves the site's file alone), after a `--dry-run` against the staging server first. It comes first so a live HTTPS site keeps its HTTPS lines until the new file has them.
3. Write `/etc/nginx/sites-available/<name>`, named after the domain's first label like a hand-made file (`api` for `api.example.com`), or `conf.d/<name>.conf` on nginx.org packages, and symlink it into `sites-enabled`. Sites made before short names keep `<domain>.conf`. The file is what people write before running certbot: one `server` block with the names, the site's logs and the usual proxy headers, or the admin's text from the form's last step.
4. `certbot install --nginx --redirect` adds the certificate's lines and the http:// redirect to the file, as `certbot --nginx` does for a site set up by hand (marked `# managed by Certbot`), then checks and reloads Nginx. The panel saves the file first, so undo puts it back. The settings line fingerprints the block the panel wrote, so planning again tells "certbot added its lines" from "the form changed". The panel's own site (Settings › Panel address) is the exception: it is written with its HTTPS lines already in, so it is never served over plain HTTP.
5. Run `nginx -t`, reload.
6. **Verify:** HTTPS request to the domain, certificate is valid, upstream responds. Show green, or show the exact step that failed with its log and a plain-English explanation ("your app on port 3000 is not running").
7. **Renewal:** certbot's own systemd timer, with a deploy hook that reloads Nginx. The panel shows expiry dates and warns if renewal fails.

Site actions afterwards: enable/disable (remove symlink + reload), edit (re-plan → diff → apply), logs (per-site access/error logs from Phase 4), delete (with the option to keep the certificate and web root).

### 5.4 The core user journey (what we are simplifying)

The user buys a VPS, logs in as root over SSH **once**, runs the panel's install command, and does everything else in the browser:

| # | Step | What the panel does |
|---|---|---|
| 0 | Install the panel | One command as root. Detects a fresh server and turns on **setup mode** |
| 1 | Base system | `apt update && upgrade`, timezone, hostname, **swap** (builds run out of memory on 1 GB VPSs without it), unattended security upgrades, reboot if the kernel changed |
| 2 | Admin user | Create a sudo user. Then choose a login method: **SSH key (recommended)** or **password**. Key: add the key, check it works, then offer to turn off password login. Password: keep it, with extra protection (see below). Turning off SSH root login is offered either way |
| 3 | Firewall | UFW: SSH port + 80 + 443 + panel port, lockout guard, enable. fail2ban for SSH |
| 4 | Docker | Official repo, Compose plugin, log size limits, add user to the `docker` group |
| 5 | Packages | Checklist: Git, Nginx, Certbot, nvm + Node + npm, PM2 (+ startup on boot), Python, Go, build tools, optional databases |
| 6 | Git access | Generate a **deploy key** per app and show where to paste it on GitHub/GitLab, or use a token |
| 7 | Clone | `git clone` into `/var/www/<app>` as the deploy user, not root |
| 8 | .env | Created from `.env.example`, edited in the browser, saved with mode 0600 |
| 9 | Build + run | Detect Compose / Dockerfile / `ecosystem.config.js` / `package.json`, build, then `docker compose up -d` or `pm2 start` + `pm2 save` |
| 10 | Site + HTTPS | Nginx vhost in `sites-available` → `sites-enabled`, certificate, verify (section 5.3) |
| 11 | Monitor | Dashboard, app logs, alerts. Redeploy with one click or on `git push` |

Steps 1–5 are the **server setup wizard** (Phase 3). Steps 6–10 are **Apps + Sites** (Phase 4). On a server that is already in use, the wizard shows each step as "already done", "partly done", or "not done", and only offers what is missing.

The setup page holds one-time steps only. Things done again and again live where they are used: installing updates on Settings › Server updates, SSH keys and password login per account on the SSH access page, a database or login for an app (and engines started in a container) on the Databases page. Steps that belong to one account (nvm + Node.js, PM2, Docker without sudo) count as done when any human account has them ("Done for ola"), and the form starts with the logged-in account. Optional databases don't count towards setup progress: the page lists the engines already installed, with a link to Databases, and the others grouped by kind.

**Users who keep SSH password login.** This is fully supported. The wizard explains the risk once in plain language, then applies these protections, each of which can be turned off:
- A strong password is required when the wizard creates the user (length and strength check, with a generator).
- fail2ban for sshd with stricter settings (for example, a 1-hour ban after 5 failures).
- `ufw limit` on the SSH port, which slows down repeated connection attempts.
- SSH root login turned off (`PermitRootLogin no`), so bots also have to guess the username.
- Moving SSH to another port was offered once (the `ssh-port` recipe) and has been removed: a wrong step there locks the admin out of a server that may be in production, and it adds no real security. A server where it was applied keeps its `/etc/ssh/sshd_config.d/10-panel-port.conf`; the panel no longer changes it.
- The dashboard shows failed SSH logins and banned IPs, so the user can see the attacks and switch to keys later with one click.

**Root login to the panel:** a fresh server only has `root`, so root claims the panel with the claim token and runs the wizard. Root keeps working after that: the panel doesn't block root by default. Once step 2 has created an admin user, the panel *suggests* turning root login to the panel off (Settings › Access) and logging in as that user, but it never does it on its own. This is separate from SSH root login (`PermitRootLogin`, in `ssh-hardening`): each one is its own choice.

### 5.5 Steps missing from the manual workflow

The panel adds these because people commonly skip them, and each one causes real problems later:

| Missing step | Why it matters |
|---|---|
| System update first | A new VPS image is often weeks behind on security patches |
| Swap file | `npm run build`, Docker builds, and `go build` get killed for lack of memory on small VPSs |
| SSH login protection | Bots attack SSH passwords within minutes of a server going online. Keys are recommended, but **password login is a supported choice**, never forced. If the user picks keys, the key must be **tested before** passwords are turned off, or they lock themselves out. If they keep passwords, the panel adds the protections listed below |
| Allow SSH **before** enabling UFW | Enabling UFW without this cuts off the SSH session immediately |
| **Docker bypasses UFW** | A container published as `3000:3000` is open to the internet even if UFW blocks 3000. The panel warns and offers `127.0.0.1:3000:3000` |
| Docker group = root access | Anyone in the `docker` group can become root. Fine for the admin, never for a less-trusted deploy user |
| Docker log limits | The default log driver grows without limit and can fill the disk. It is easy to set on a fresh server, but on a server with running containers it needs a Docker restart, so there it is only advice |
| Deploy key for private repos | `git clone` of a private repo fails without one. A per-app read-only deploy key is safer than a personal key |
| nvm + PM2 on reboot | nvm installs Node per user, so `pm2 startup` must be generated with that user's nvm path, and `pm2 save` must run, or apps do not come back after a reboot |
| PM2 log rotation | PM2 logs also grow without limit (`pm2-logrotate`) |
| Build + migrations | Most apps need `npm ci && npm run build` and a database migration before restart |
| DNS before SSL | The domain must point to the server before a certificate can be issued |
| App first, then site | If the site is created before the app runs, Nginx returns 502 and the final check cannot confirm the app works |
| Redeploys | The first deploy is easy. Every later `git pull → build → restart` is what users really want automated |
| Backups | Databases and uploads (post-v1, but users should be told nothing is backed up yet) |

### 5.6 Apps (deploy from Git)

An **App** connects a repository to a running process and, optionally, a Site:

- **Source:** repo URL, branch, deploy key or token, path `/var/www/<app>`, owner user
- **Runtime (detected, editable):** Docker Compose, Dockerfile, PM2 ecosystem file, Node (`package.json`), Python, Go, plus the Node version from `.nvmrc` or `engines`
- **Environment:** `.env` editor (from `.env.example`), mode 0600, values never logged
- **Commands:** build, migrate, start (pre-filled from detection)
- **Deploy:** clone or pull → build → migrate → start or restart → health check on the app port. If it fails, roll back to the previous commit and restart that
- **Triggers:** "Deploy" button, or a webhook from GitHub/GitLab on push
- **Page:** status, deploy history with logs, live app logs, env editor, restart/stop, linked Site

**Apps already on the server** are listed read-only under "Other apps and folders", like other sites on the Sites page: PM2's apps (found from PM2's daemon in `/proc`, wherever they run), Docker Compose projects (from their labels), other programs listening on a port from an app's folder, and every folder in `/var/www` and `/srv`, each with the account that owns it, its Git branch and its remote (tokens removed). The helper reads files and `/proc` only; it never runs git or anything else in those folders.

**Later: working on an app's code from the panel.** A code editor for an app's folder (open, edit and save files, running as the folder's owner, never root), and Git from the page: see changes, commit and push to the connected repository, pull the newest `main`/`master` or another branch, switch branches. Reading comes first (browse the folder and view files read-only), then writing. The same rules as the rest of the panel apply: every change previewed, nothing destructive by default (uncommitted work is never thrown away without a warning), and secrets such as `.env` shown only after a fresh password.

### 5.7 Catalog for v1

| Group | Recipes |
|---|---|
| Web | Nginx, Certbot, Sites |
| Runtimes | nvm + Node.js + npm (per user), Node.js system package (NodeSource) as an alternative, PM2, Python 3 + venv + pip, Go, build-essential, Git |
| Containers | Docker Engine + Compose plugin (official Docker apt repo) |
| Databases | PostgreSQL (the distribution's, or a major version from PostgreSQL's repository), MariaDB, Redis, plus **create database + user** forms that show the connection string once. Phase 7.2 added MongoDB 9.0 (and its database form), MySQL (Ubuntu) and its database form, Valkey, Redis accounts, Memcached and the SQLite tool; 7.4 added any engine and version through a container (section 5.9.6); 7.5 added ClickHouse, Elasticsearch, OpenSearch, CouchDB, InfluxDB 2 and Neo4j from their vendors' apt repositories |
| Security | UFW, fail2ban, unattended security upgrades, SSH hardening |
| System | Swap, timezone, hostname, sudo user + SSH key. Installing updates (`system-upgrade`) is not a setup step: it lives on Settings › Server updates, which shows the count of pending updates (security ones first) that the navbar also shows |

User-installed Node, through nvm or NodeSource, is always kept separate from the panel's own private Node runtime.

### 5.8 Supported Nginx layouts

Debian and Ubuntu packages use `sites-available` / `sites-enabled`. Nginx from nginx.org uses `conf.d`. The Nginx recipe detects which one is in use and writes to the right place, so the user never has to know the difference.

### 5.9 Databases: every engine, set up, viewed and edited from the panel (Phase 7)

People who set up a database through the panel still need a desktop client and an SSH tunnel to see what's in it, and the panel only installs three engines. Phase 7 makes the panel work with any database a server is likely to run. It installs it, gives an app its own database and login, shows what's inside, edits it safely, and shows the engine's health. This works for databases on this server and for any database elsewhere reached by a connection string.

"Every database" is too many engines to write a screen for each one. So the plan has three parts:

- **Data models.** The web app has **six data models** (screens).
- **Adapters.** The API has **one adapter per wire protocol**. An adapter is a small class behind one interface, and the screens never know which engine they are talking to.
- **Compatible engines.** Many engines speak another engine's protocol (CockroachDB speaks PostgreSQL's, TiDB speaks MySQL's, Dragonfly speaks Redis's, FerretDB speaks MongoDB's). They work through that protocol's adapter with small "flavour" tweaks, not new code.

#### 5.9.1 Engine coverage

**Tier A: full support.** Install, a database and login per app, browse, edit, health, users, and a one-off dump.

| Engine | Data model | Adapter (driver) | Install on this server |
|---|---|---|---|
| PostgreSQL | Relational | `pg` | Distribution package (exists). PostgreSQL's own apt repository (PGDG) as an option, to pick a major version |
| MySQL | Relational | `mysql2` | Recipe `mysql` (7.2): Ubuntu's package. Refused on Debian, which ships MariaDB: MySQL's own repository needs an interactive setup package |
| MariaDB | Relational | `mysql2` | Distribution package (exists) |
| SQLite | Relational | Node's built-in `node:sqlite`, run as the file's owner (5.9.4) | Recipe `sqlite`: the `sqlite3` command-line tool only. SQLite is a file, not a service |
| Redis | Key-value | `ioredis` | Distribution package (exists) |
| Valkey | Key-value | `ioredis` (same protocol) | Recipe `valkey` (7.2): the distribution package where one exists (Debian 13, Ubuntu 24.04 and later), otherwise refused with the reason and the container route offered |
| MongoDB | Document | `mongodb` | Recipe `mongodb` (7.2): MongoDB 9.0 from MongoDB's own apt repository, signing key built into the panel (like Docker). Published for Ubuntu 22.04/24.04 (amd64, arm64) and Debian 12/13 (amd64 only); refused elsewhere |

**Tier B: connect, browse, query, edit, health.** Install where the vendor publishes a signed apt repository, otherwise through the container route (5.9.6).

| Engine | Data model | Adapter | Install |
|---|---|---|---|
| Memcached | Key-value (no listing of keys by design; `lru_crawler metadump` where enabled) | Small text-protocol client in the API (no dependency) | Distribution package |
| ClickHouse | Relational, read-mostly | HTTP interface over the API's own HTTP client (no dependency) | Recipe `clickhouse` (7.5): ClickHouse's apt repository |
| Elasticsearch | Search | REST over the same client | Recipe `elasticsearch` (7.5): Elastic's 9.x apt repository. Needs 4 GB of RAM or more, so it is refused below that with the reason; also `elasticsearch:9` in the container route |
| OpenSearch | Search | REST (same adapter, OpenSearch flavour) | Recipe `opensearch` (7.5): OpenSearch's 3.x apt repository, with the same RAM check; also `opensearch:3` in the container route |
| CouchDB | Document | REST over the same client | Recipe `couchdb` (7.5): CouchDB's apt repository, standalone mode |
| InfluxDB | Time series | REST over the same client (v2 Flux and InfluxQL; v3 SQL not yet) | Recipe `influxdb` (7.5): InfluxDB 2 from InfluxData's apt repository |
| Cassandra / ScyllaDB | Wide-column (relational screens with partition-key rules) | `cassandra-driver` (driver pack) | Container route only (Java, heavy): `cassandra:5.0`, with no login, since the official image has no password setting |
| Neo4j | Graph | `neo4j-driver` (driver pack) | Recipe `neo4j` (7.5): Neo4j's apt repository, except on Debian 12 (its packages need Java 21), or the container route |
| Microsoft SQL Server | Relational | `tedious` (driver pack) | Container route; Microsoft's repository on Ubuntu amd64 only |
| Oracle Database | Relational | `oracledb` in thin mode, which is pure JavaScript (driver pack, with its prebuilt thick-mode binaries stripped) | Connect only. No install: licensing and size |

**Tier C: compatible engines.** These work through a Tier A adapter. The API reads the server's version string, picks a flavour, and the flavour hides what that engine lacks (for example, CockroachDB has no `pg_stat_statements` and different system catalogs). The flavour is read once per pool; a hidden feature carries the reason the page shows. CockroachDB, YugabyteDB, TimescaleDB, TiDB, Dragonfly, KeyDB and FerretDB have flavours (7.5); the rest of the table answers as the engine it speaks until it gets one.

| Speaks | Engines |
|---|---|
| PostgreSQL | TimescaleDB, Citus, ParadeDB, CockroachDB, YugabyteDB, Neon, Supabase, AWS RDS and Aurora, Google AlloyDB and Cloud SQL, Azure Database |
| MySQL | Percona Server, TiDB, PlanetScale and Vitess, SingleStore, AWS Aurora MySQL, Google Cloud SQL |
| Redis | KeyDB, Dragonfly, Garnet, Upstash, AWS ElastiCache and MemoryDB |
| MongoDB | FerretDB, AWS DocumentDB, Azure Cosmos DB for MongoDB |

**Tier D: not in Phase 7, and why.**

- **Cloud-only NoSQL** (DynamoDB, Firestore, Cosmos DB's native API, Bigtable). Each needs its cloud's credentials and SDK, and none runs on the user's server.
- **Vector and search newcomers** (Qdrant, Weaviate, Milvus, Meilisearch, Typesense). These are plain HTTP APIs that fit the search model later without new architecture.
- **etcd, FoundationDB, Turso/libSQL.** Small audiences.

They go to the Post-v1 backlog. The adapter interface is built so each one is a single new adapter.

#### 5.9.2 The six data models (the screens)

Each model is one set of screens in `features/databases/models/<model>/`. An adapter says which model it uses and which capabilities it has, and the screen hides what the engine can't do. For example, it shows no transactions in Memcached and no schemas in MySQL.

| Model | Navigation | Viewer | Query | Editor |
|---|---|---|---|---|
| **Relational** | Database → schema → tables and views (row counts estimated on big tables) | Rows paged with sort and filter; columns, types, keys, indexes, foreign keys (click through to the referenced row); the table's DDL | SQL in the Monaco editor from Phase 6, with completion from the schema, `EXPLAIN` shown as a tree, results as a table | Edit a cell, insert, delete rows; each change previewed as the exact statement |
| **Document** | Database → collections, with counts and indexes | Documents paged as JSON or a table of the top fields, with a filter, sort and projection | MongoDB `find` and `aggregate` (as JSON), CouchDB Mango queries | Edit a document as JSON (validated before it is sent), insert, delete |
| **Key-value** | Logical database (Redis 0–15) → keys found with `SCAN` and a pattern, never `KEYS *` | Each type shown its own way (string, hash, list, set, sorted set, stream, JSON), with its TTL and memory size | Redis commands, one per line, checked against the server's `COMMAND INFO` | Set a value or TTL, rename, delete, add fields or members |
| **Search** | Indices and aliases, with document counts, size and health | Documents paged, with the mapping shown | Query DSL as JSON, or a simple search box | Edit, index, delete a document; never mapping changes in Phase 7 |
| **Time series** | Buckets or databases → measurements → fields and tags | The latest points as a table, plus a chart over a chosen time range | Flux, InfluxQL or SQL, depending on the version | Write a point (line protocol, previewed); delete by time range with typed confirmation |
| **Graph** | Labels and relationship types, with counts | Nodes and relationships as a table, plus a small graph view of one node's neighbours | Cypher | Edit properties; create or delete a node or relationship, previewed |

Every model shares:
- the connection header (engine, version, read-only or read-write badge)
- the query history (per account, kept in the panel's SQLite, values left out)
- saved queries
- result export (CSV or JSON, size-capped)
- a **Cancel** button for a running query (`pg_cancel_backend`, `KILL QUERY`, `maxTimeMS`, closing the HTTP request)
- the "Need help?" guide

#### 5.9.3 Architecture

```
web: features/databases ── REST /databases/... ──> api: app/databases
                                                     ├─ connections (saved, encrypted secrets)
                                                     ├─ engines/<adapter>/ (one per wire protocol)
                                                     ├─ pool manager (lazy, idle-closed, capped)
                                                     ├─ guard (read-only, limits, destructive check)
                                                     └─ helper calls ──> helper: discovery, panel-access
                                                                          account, SQLite sessions as the
                                                                          file's owner, dumps, audit
```

| Decision | Why |
|---|---|
| The **API** connects to databases, not the helper | Database traffic doesn't need root. Keeping a dozen drivers and their parsers out of the root helper keeps the code that runs as root small. The helper only does what needs root or another account: finding databases, creating the panel's access account, running SQLite and dumps as the right user, writing the audit log |
| One `DatabaseEngine` interface; adapters are registered by id and declare a model and capabilities | Adding an engine is one folder in `engines/` plus a registry line. Screens and the guard never branch on engine names. Capabilities include `schemas`, `transactions`, `explain`, `cancel`, `listKeys`, `users`, `dump` and `ttl` |
| Pure-JavaScript drivers only. The four everyday ones (`pg`, `mysql2`, `ioredis`, `mongodb` without its optional native add-ons) are in the release; the heavy, rarely used ones (`tedious`, `oracledb` thin, `cassandra-driver`, `neo4j-driver`) are **driver packs** | Nothing may compile or download a native module on a user's server. A CI check fails the release if any `.node` file or `binding.gyp` is in it. The packs keep the base release near its 150 MB disk budget (2.4): `tedious` alone pulls in Azure's identity libraries |
| Driver packs are signed tarballs attached to the same GitHub release and checked with the release key before use | Fetched only when an admin first installs that engine's driver, with the same signature check as updates (Phase 6). A server that never uses SQL Server never stores its driver |
| How a pack is built, checked and loaded (7.5) | `driver-pack-<name>-<version>.tar.gz` is `pack.json` plus a flat `node_modules`, built by `installer/release/build-driver-packs.mjs` with bun's hoisted linker and `--ignore-scripts`; the build fails on a `.node` file, `binding.gyp` or link. `SHA256SUMS` lists the packs and `driver-packs.json` (names, sizes, driver versions), so one signature covers them. The API unpacks only plain files under `node_modules/` (no `..`, absolute paths or links) into `/var/lib/panel/driver-packs/<version>/<name>`, made by the installer and owned by the panel user, and loads the driver with `require` from there. An update fetches its own version's packs on first use and removes the old ones |
| HTTP-speaking engines (ClickHouse, Elasticsearch/OpenSearch, CouchDB, InfluxDB) use one small client on `node:http`/`node:https` (`engines/http-transport.ts`), no client library | Zero added dependencies and one code path for timeouts, TLS and the network guard. Not global `fetch`: it can't dial the guard's checked IP while checking TLS against the host name without undici's own `Agent`, which Node doesn't expose |
| Pools open on first use, close after 5 idle minutes, at most 3 connections per saved connection and 30 in total | The API stays inside its 150 MB budget and `MemoryMax=300M` with several databases open. Measured in the first PR and written into 2.4 |
| Drivers are loaded with a lazy `require` inside the adapter | An idle panel pays no memory for drivers nobody uses |
| Results are paged on the server (keyset paging where there's a primary key or `_id`, `LIMIT`/`OFFSET` otherwise) and sent with `Cache-Control: no-store` | No page ever pulls a whole table, and row data never lands in the browser's cache |

#### 5.9.4 This server's databases

**Discovery (helper, read-only, `databases.discover`).** The helper finds:
- listening sockets on known ports and Unix sockets (`/run/postgresql`, `/run/mysqld`, `/run/redis`), matched to the owning process (`postgres`, `mysqld`/`mariadbd`, `redis-server`, `valkey-server`, `mongod`, `clickhouse-server`, Java with an Elasticsearch, Cassandra or Neo4j class path, and others)
- Docker containers from known images and their published ports
- SQLite files in app folders, `/var/www` and `/srv`, found by the `SQLite format 3` header, with a bounded scan

Each result shows the engine, version, port, whether the panel installed it, and whether the panel can log in yet.

**The panel's access account (helper `databases.accessPreview`/`accessCreate`/`accessDrop`).** The panel never reads a database's own password files. That is still the rule. Instead, for a database on this server, the admin can let the panel create its own account. The preview shows the exact statement, for example:

| Engine | Read-only account | Read-write account |
|---|---|---|
| PostgreSQL | `USAGE` and `SELECT` on every app schema in every database, plus default privileges for the roles that create tables there | Adds `INSERT`, `UPDATE`, `DELETE` (and sequence use) |
| MySQL / MariaDB | `SELECT, SHOW VIEW` on each app database (never `mysql`, `sys` or `*.*`) | Adds `INSERT`, `UPDATE`, `DELETE`; never `GRANT OPTION`, `SUPER` or `FILE` |
| Redis / Valkey | `ACL SETUSER` with `+@read` | `+@write -@dangerous` |
| MongoDB | `readAnyDatabase` | `readWriteAnyDatabase` |

The helper runs this as the engine's admin (peer authentication as `postgres`, the `root` socket login on MariaDB) and hands the generated password straight to the API, which stores it encrypted. The person never has to know it. Dropping removes the account. Grants are listed per schema rather than through `pg_read_all_data`/`pg_write_all_data` (PostgreSQL 14+) or `*.*` on MySQL, because both would also read the server's own password hashes (`pg_authid`, `mysql.user`). Tables an app adds later are covered by default privileges on PostgreSQL; on MySQL/MariaDB a new database needs the account created again, which resets it and refreshes the grants.

**SQLite runs as the file's owner.** SQLite files belong to app accounts, and the API runs as `panel`. So the helper starts a short-lived worker as the file's owner: the panel's own Node with `node:sqlite`, under `systemd-run` with the same sandboxing as other work done as a user. The API talks to it in JSON lines over the helper's streaming RPC. Read-only connections open the file with `readOnly`. Writes use SQLite's own locking, so a running app isn't corrupted, and a busy timeout keeps the worker from blocking the app.

**Dumps (helper, `databases.dump`).** The helper streams a one-off dump to the browser as a `.gz` download:
- `pg_dump` (as `postgres`)
- `mysqldump` / `mariadb-dump`
- `mongodump --archive`
- `redis-cli --rdb`
- `sqlite3 .backup` (as the file's owner)

It needs a fresh password. `redis-cli --rdb` can only write to a file, so the helper points it at a private temp folder (0700, under its dump folder), gzips the file into the dump and removes the folder. Like `mongodump`, it is only run when the server lets local clients in without a password: the panel never reads a database's password files. Scheduled backups and restore stay in v1.1 ([PLAN-V2.md](PLAN-V2.md) section 1), which reuses these commands.

#### 5.9.5 Connections, secrets and safety

| Decision | Why |
|---|---|
| A saved connection is: engine, host, port, database, user, TLS mode (with an optional CA certificate), read-only or read-write, and the private-address allowance. It can also be a pasted connection string (`postgres://`, `mysql://`, `redis://`/`rediss://`, `mongodb://`/`mongodb+srv://`, `clickhouse://`, `https://` for HTTP engines, `sqlserver://`, `neo4j://`/`bolt://`) | The string is parsed and checked before saving, and split into fields so the password never sits in a string that might be logged |
| Passwords are encrypted at rest with AES-256-GCM. The key is a file only the `panel` account can read, outside the database. Passwords are never sent back to the browser and never put in a log line or an error | A copy of the panel's database alone doesn't give away the logins. The edit form shows "saved" and offers "replace", never the value |
| **Read-only by default**, and enforced by the engine itself, not by reading the query: `BEGIN READ ONLY` (PostgreSQL; on CockroachDB with `autocommit_before_ddl` off so DDL stays inside it), `START TRANSACTION READ ONLY` (MySQL; on TiDB, whose `READ ONLY` is a no-op, `tidb_snapshot` with reading statements only), `readOnly` (SQLite), commands flagged `write` refused (Redis, using `COMMAND INFO`), only `find`/`aggregate` without `$out`/`$merge` (MongoDB), GET-only routes (HTTP engines). The panel's read-only access account backs this up | A regular expression over SQL can be fooled. The engine's own read-only mode can't. Viewers (non-admins) always get read-only |
| Changing data needs a read-write connection, an admin, and the password within the last 5 minutes (the `auth.reauth` flow) | The same rule as the rest of the panel's risky actions |
| Every change is previewed as the exact statement or command, and runs in a transaction where the engine has one | Structured edits (a cell, a row, a document) are built on the server as parameterized statements. The preview shows them with the values filled in |
| Destructive statements need the database's name typed to confirm: `DROP`, `TRUNCATE`, `DELETE` or `UPDATE` without a `WHERE`, `ALTER ... DROP`, `FLUSHDB`, `FLUSHALL`, dropping a collection, index or database, deleting by time range | A small per-adapter tokenizer flags these. It is a confirmation step, not a security boundary (read-only mode is the boundary), so a false alarm only costs a typed name |
| Every change goes to the audit log through a new helper method `audit.record`: who (taken from the helper ticket, so the API can't name someone else), which connection, the statement with its literal values replaced by `?`, and how many rows it changed | It sits in the same log as every other change, shown under Settings › Audit log |
| Limits on every query: a statement timeout (30 s by default, adjustable per connection up to 5 min), a row cap per page (500), a cap on one value's displayed size (64 KB, with "download full value"), a cap on export size (100 MB), and the pool caps above | One careless click mustn't lock a production table, freeze Redis, or run the API out of memory |
| Remote hosts need an admin. Names are resolved and the address is checked: private, loopback-but-not-this-server, link-local and cloud metadata (169.254.169.254, `fd00:ec2::254`) are refused unless the admin allows private addresses for that connection. The checked address is the one connected to | Otherwise a connection form is a way to probe the server's internal network. Connecting to the checked address stops a name from changing between the check and the connection (DNS rebinding) |
| TLS is verified by default for remote hosts. "Require TLS, don't verify" is a per-connection choice with a warning | Managed databases often need a CA certificate, which can be uploaded |
| SSH tunnel connections (reach a database through a jump host with a key) use `ssh2` in pure-JavaScript mode, with its optional native add-on excluded | A common way managed and private databases are reached. It comes last in the phase (5.9.7) |
| The tunnel's private key and passphrase are encrypted like passwords and never sent back. The jump host's key fingerprint is shown by Test, confirmed by the admin, and pinned: a changed key is refused, naming both fingerprints | Trusting a new key on sight would hand the database login to whoever answers at that address |
| The jump host goes through the network guard here. The database address is checked as the jump host sees it: the panel runs `getent hosts <name>` there and forwards to the address it got, refusing metadata, link-local and multicast addresses (private and loopback are allowed: reaching them is what a jump host is for). When `getent` is missing or can't resolve the name, the name is forwarded as typed and checked only against known metadata names | A trade-off: the jump host's resolver can't be checked from here, so a name it maps to a metadata address slips through in that fallback. The jump host is a machine the admin controls and logs in to with a key, so the risk is its own network, not this server's |
| A tunnel is a listener on 127.0.0.1 with a random port, opened with the pool and closed with it (5 idle minutes), with SSH keep-alives and connect and lookup timeouts. Another account on this server could connect to that port while it is open, as with `ssh -L`, but still needs the database's own login | No Unix socket forwarding: every driver can dial a TCP port, not every one a socket |
| A test-connection button says what failed in plain words: wrong password, host unreachable, TLS required, database missing, refused by the network guard | Each adapter maps its driver's errors to these codes |

#### 5.9.6 Installing any engine: packages first, the container route for the rest

**Packages first.** Engines with a distribution package or a signed vendor apt repository get a normal recipe (preview, job, undo). Each recipe:
- listens on 127.0.0.1 only
- turns on authentication, with an admin password the person sets (the panel doesn't keep it, like the per-app forms)
- is refused with the reason where the vendor publishes nothing for that distribution or CPU, or the server has too little RAM
- has a `<engine>-database` form like `postgres-database`: a database and a login for one app, with the connection string shown once. Undo leaves both in place, since they may hold data by then

Vendor signing keys sit in `recipes/keys/` like `docker.asc`. A key with an expiry date (Neo4j's) makes the recipe refuse once it has passed, with the reason, rather than letting apt fail mid-job. The 7.5 recipes don't have `<engine>-database` forms yet.

**Search engines need a kernel setting.** Elasticsearch and OpenSearch in a container need `vm.max_map_count` of 262144 or more. The recipe writes a panel-owned `/etc/sysctl.d/60-panel-db-<name>.conf` only when the current value is lower, records it, and takes it away on undo or delete.

**The container route.** One new recipe, `database-container`, covers any Tier A or B engine and **any version**. Examples: PostgreSQL 13 and 17 side by side, or SQL Server, Cassandra and Neo4j on a distribution without packages. It needs Docker (Phase 3). It writes `/srv/panel-databases/<name>/compose.yaml`, which uses:
- the official image pinned by digest
- a named volume
- the port published on 127.0.0.1 only
- a generated password in a 0600 `.env` file
- memory limits sized to the server

It then starts the container. It appears in Docker (Phase 5) and in Databases. Undo stops it and keeps the volume unless the admin types the name to delete the data too.

#### 5.9.7 Health and administration (admins)

The Overview tab of a connection shows:
- version and uptime
- size per database
- connections in use against the limit
- the engine's key health number (PostgreSQL cache hit rate, MySQL buffer pool hit rate, Redis memory and evictions, MongoDB opcounters)
- replication state where present
- whether a newer minor version is available, for engines the panel installed

The newer-version check reads `apt-cache policy` through the helper (no network call of its own: it uses the lists apt already has), only for the packages of engines the panel installed. Engines the panel runs in a container are left for later: their versions come from the image registry's tags, which is a network call per image.

The Activity tab lists running queries with their age, and ends one, previewed and audited. It also shows slow queries where the engine records them (`pg_stat_statements` if installed, the MySQL slow log or `performance_schema`, Redis `SLOWLOG`, MongoDB's profiler if on).

The Users tab lists database users and roles. It creates a user or changes grants through the existing `<engine>-database` recipes, so these changes go through the same preview and undo.

A new alert rule, "database unreachable" (Phase 6 alerts), covers saved connections and this server's databases.

#### 5.9.8 Testing

- **Unit tests.** Every adapter is unit-tested against a fake driver. Every adapter also runs a shared **contract test suite** in CI against the real engine in a container (GitHub Actions service containers), seeded with the same fixture data. The suite covers connect, browse, page, query, cancel, edit, the destructive confirmation, read-only refusing a change, timeouts, and error mapping.
  As built (`engines/engine-contract.integration.spec.ts`), the suite covers connect, browse, page, query, cancel, read-only refusal, timeout and error mapping; edits and the destructive confirmation have their own unit tests rather than a contract entry. SQLite runs through its worker, without the helper's `systemd-run` sandbox, which has Go tests.
- **Secret leaks.** A test fails if a saved password ever appears in a response, a log line, an error, the audit log or the query history.
- **Network guard.** A test checks the guard refuses metadata, private and rebinding addresses.
- **Install recipes.** Container tests run on the four distributions, as Phase 3 does. Heavy engines (Elasticsearch, Cassandra, SQL Server) are planned on all four but installed in CI on one, to keep CI time sane.
- **Footprint.** The release check fails on any native module, and the API's memory is measured with the four everyday drivers loaded and written into 2.4.

#### 5.9.9 Order of work

| Step | Release | Contents | Depends on |
|---|---|---|---|
| **7.1 Foundation and SQL** | v0.9.0 | Databases module, adapter interface and registry, saved connections, encryption, network guard, pools and limits, discovery, the panel's access account, PostgreSQL, MySQL/MariaDB and SQLite adapters with the relational viewer and query editor, read-only enforcement, export | — |
| **7.2 NoSQL** | v0.10.0 | Redis/Valkey, MongoDB and Memcached adapters with the key-value and document screens; recipes `mongodb`, `mongodb-database`, `valkey`, `redis-user` (an ACL user per app, for Redis and Valkey), `memcached`, `sqlite`, `mysql` | 7.1 |
| **7.3 Editing** | v0.10.0 | Structured edits, previews, transactions, re-auth, destructive confirmation, `audit.record`, query history and saved queries, dumps | 7.1 (runs in parallel with 7.2, then covers its engines) |
| **7.4 Health and admin** | v0.11.0 | Overview, Activity, Users tabs, the "database unreachable" alert, `database-container`, PGDG version choice | 7.1 |
| **7.5 More engines** | v0.12.0 | ClickHouse, Elasticsearch/OpenSearch, CouchDB, InfluxDB adapters and recipes (HTTP, no dependencies); driver packs with Cassandra/ScyllaDB, Neo4j, SQL Server, Oracle; the search, time-series and graph screens; Tier C flavours; SSH tunnels | 7.1, 7.3 |

Steps 7.2, 7.3 and 7.4 can be built at the same time once 7.1 is merged. Step 7.5 splits by engine. Each step ships its guides: connecting, the SSH tunnel for a desktop client, reading a query plan, what a change can't undo, taking a dump before a big change, and why the container route is offered.

### 5.10 SSH access: keys from your computer, and password login per account (Phase 8)

Today the panel takes a pasted public key in the `admin-user` recipe and turns SSH password login off for the whole server (`ssh-hardening`). People who don't know the commands get stuck before either of those. They don't know a key is two files, where those files live, or which one to hand over. Some paste the private key. This page walks them through exactly what they would type in a terminal on their own computer, one screen at a time. It then takes the public key **through a file picker**, installs it, proves the login works, and only after that offers to turn passwords off. That last choice is made **per account**, not only for the whole server.

It lives at Server setup › Access › SSH access, and Settings › Your account links to it ("Add an SSH key"). It works on your own account by default, and an admin can pick another. Root and service accounts are refused as targets, as in every recipe.

#### 5.10.1 The walkthrough (the terminal session, as screens)

Each screen shows the exact command with a copy button, what the output looks like when it worked, and what it looks like when it didn't. Commands are given for Windows (PowerShell), macOS and Linux. The tab is picked from the browser and can be switched.

| # | Screen | Command shown | What the panel checks or explains |
|---|---|---|---|
| 1 | Your computer | — | Which terminal to open (PowerShell on Windows, Terminal on macOS and Linux). Windows 10 and 11 already include OpenSSH, so PuTTY isn't needed |
| 2 | Do you already have a key? | `Get-ChildItem $env:USERPROFILE\.ssh` · `ls -l ~/.ssh` | Sample output, and which file is which: `id_ed25519` is private and never leaves the computer, `id_ed25519.pub` is public and is the only one the panel wants. Older `id_rsa.pub` and `id_ecdsa.pub` keys work too |
| 3 | Make a key | `ssh-keygen -t ed25519 -C "<label>" -f <path>` | The label is prefilled as `<account>@<server name>` and can be edited. File name: the default `id_ed25519` (one key for this computer), or `id_ed25519_<server name>` (one key per server, see screen 9). Walks through the three prompts with sample output. The **passphrase** is a password for the key file: it is never sent to the server, it can't be reset if forgotten, and it can be changed later with `ssh-keygen -p -f <path>`. Shows the fingerprint and randomart ssh-keygen prints on success, so people recognise that it worked |
| 4 | Type the passphrase once (optional) | Windows: `Set-Service ssh-agent -StartupType Automatic; Start-Service ssh-agent` (as administrator), then `ssh-add <path>` · macOS: `ssh-add --apple-use-keychain <path>` · Linux: `ssh-add <path>` | The agent keeps the unlocked key in memory, so the passphrase is asked once per session |
| 5 | Upload the public key | — | **File picker** (`accept=".pub"`), drag and drop, or paste. How to reach the hidden folder in the picker: on Windows type `%USERPROFILE%\.ssh` in the file name box, on macOS press ⌘⇧G and type `~/.ssh` (⌘⇧. shows hidden files), on Linux press Ctrl+H. The browser reads the file itself (`File.text()`, at most 16 KiB) and sends nothing until the checks below pass |
| 6 | Is this the right key? | `ssh-keygen -lf <path>.pub` | Shows the key type, its label and its SHA256 fingerprint, worked out in the browser so it matches what the command prints. People compare the two before installing |
| 7 | Install it | — | Pick the account (yours by default). Plan preview: the exact line added to `/home/<user>/.ssh/authorized_keys`, with `.ssh` at 0700 and the file at 0600, owned by the account. A key that's already there changes nothing. Adding a key to someone else's account asks for your password again |
| 8 | Log in from your computer | `ssh <user>@<host>` (with `-p <port>` when SSH isn't on 22, read from `sshd -T`, and `-i <path>` for a key that isn't the default) | Before the first connection the page shows the **server's host key fingerprints**, so people compare them before typing `yes` instead of trusting blindly. Then a **"Check my login"** button looks in sshd's journal for `Accepted publickey for <user> … SHA256:<fingerprint>` since the key was added. It reports either "Logged in with this key at 14:02 from 203.0.113.7" or "No login yet" with the troubleshooting list. It is a single check, not a live wait (the same decision as Phase 3) |
| 9 | Make `ssh <name>` work (optional) | `notepad $env:USERPROFILE\.ssh\config` · `nano ~/.ssh/config` | Builds a `Host` block with the server's name, `HostName`, `User`, `Port`, `IdentityFile` and `IdentitiesOnly yes`, with a copy button. It explains why `IdentitiesOnly` matters ("Too many authentication failures") and that on Windows the file has no `.txt` extension. Then `ssh <name>` |
| 10 | Next | — | Once screen 8 has passed, offers to turn off password login for this account (5.10.3) |

**What the upload refuses, in the browser, before anything is sent:**
- **A private key:** text starting with `-----BEGIN` (`OPENSSH`, `RSA`, `EC` or plain `PRIVATE KEY`), or a PuTTY `.ppk` file. The page says "this is the private key, pick the file ending in `.pub`" and confirms nothing left the computer. For a `.ppk` it shows how to get the public key: PuTTYgen's "Public key for pasting into OpenSSH authorized_keys file", or `puttygen key.ppk -O public-openssh`.
- **Not exactly one key:** a file with several key lines lists them and asks which one to install. Anything else is refused with the reason.
- An RFC 4716 key (`---- BEGIN SSH2 PUBLIC KEY ----`, exported by some Windows tools) is converted to the one-line OpenSSH form, and the result is shown before it is installed.

The browser's checks are only there to help. The helper checks the key again with the existing `sshkey.go` rules (type, base64 body, no options, no private keys) and works out the fingerprint itself.

#### 5.10.2 Keys on the server: list and remove

- For each account, the page lists the lines in `authorized_keys`: type, label, fingerprint, any options (`command=`, `from=` and so on, shown but never edited), whether Panel added the key, and when it was last used to log in (from the journal, for as far back as the journal goes).
- **Remove** (recipe `ssh-key-remove`, new step `ssh.keyRemove`, chosen by fingerprint). The file is backed up, only that line is removed and every other line is kept byte for byte. A key Panel didn't add needs typed confirmation. This is a deliberate line-level exception to rule 1 of 5.2, the same one `ssh.key` already makes when it adds a line. The panel never rewrites the file as a whole.
- **Lockout guard:** removing the last key of an account whose password login is off is refused, unless the same change turns password login back on. A key used in the last 24 hours gets a warning first.

#### 5.10.3 Password login per account

sshd allows this with a global setting plus `Match User` blocks that override it for named accounts. Panel keeps every per-account choice in one file of its own:

```
# Managed by Panel — id: <uuid>
Match User alice
    PasswordAuthentication no
    KbdInteractiveAuthentication no
Match User deploy
    PasswordAuthentication yes
Match all
```

- **Why the file is `99-panel-users.conf` and ends with `Match all`:** a `Match` block runs until the next `Match` or the end of the config. Debian and Ubuntu include `sshd_config.d/*.conf` at the **top** of `sshd_config`, so a block left open could take over the main file's lines that follow it. Sorting last among the drop-ins and closing with `Match all` keeps the blocks contained. If a main-file keyword that isn't allowed inside `Match` still ends up there, `sshd -t` rejects it and the step puts the old file back. Checked on all four supported distributions (`installer/test/run-ssh-access-test.sh`, both cases): their OpenSSH keeps a `Match` inside an included file contained to that file even without `Match all`; Panel closes its file anyway so it never relies on that.
- **Three choices per account:** *Server default* (with the current global value shown, from `ssh-hardening` or the image), *Allowed*, or *Not allowed*. The value actually in force comes from `sshd -T -C user=<u>,host=<h>,addr=<a>`, never from reading our own file. That way another file's rule that wins (an admin's own `Match` in a drop-in that sorts earlier) is shown read-only as "another setting wins: <file>". If the config has `Match Address` or `Match Host` rules, the page says the answer can depend on where you connect from.
- **Turning password login off for an account** needs at least one key in its `authorized_keys`. For your own account or any admin, it also needs a key login on record in the last 7 days with one of the account's own keys (by fingerprint). The `ssh.userPasswordAuth` step checks this while planning, from sshd's journal, rather than through `guard.ssh-key-login`: it must hold for whichever account the step names, and it runs again when a key removal turns passwords on in the same change. For a non-admin account with no keys at all, such as a deploy account nobody logs in to, this is pure hardening. It is allowed with typed confirmation: "nobody can SSH in as deploy until a key is added".
- **Turning password login on for an account** needs the account to have a usable password (`passwd -S` shows `P`). If it's locked or empty, the same flow offers to set one (`account.passwordSet`, with the strength check and generator). The page lists the protections that apply (the fail2ban jail, `ufw limit` on the SSH port) and offers any that are off.
- **The last-admin guard:** a change that would leave no admin able to log in over SSH, either with a key on record or with a password allowed, is refused.
- **Every change:** plan preview of the whole file, re-auth, write, `sshd -t`, then `reload` (never restart, so open SSH sessions stay up). After that, `sshd -T -C` checks every account in the file and one account that isn't in it. If any answer differs from what was asked for, the previous file is restored and sshd reloads. Each change gets one audit entry, and undo restores the previous file.
- **Next to the global switch:** the page shows the server default and the per-account choices together. If the global setting is turned off while an account is set to *Allowed*, that account stays allowed, and the preview says so.
- Root isn't offered here. `PermitRootLogin` stays in `ssh-hardening`.
- The warning before turning passwords off says plainly that **the panel itself is still a way in**: panel login goes through PAM over HTTPS and doesn't depend on sshd's settings. So if keys stop working, password login can be turned back on from here.

#### 5.10.4 Guides

Each screen has a brief guide. The long ones sit under their own headings:
- What an SSH key is, and making one on Windows, macOS and Linux (the walkthrough above, in the existing `ssh-key-guide.tsx` style).
- The passphrase and the agent.
- One key per computer or one per server, and the `~/.ssh/config` pattern with `IdentitiesOnly`.
- **"I lost my computer or my key"**: you are not locked out for good. The provider's web console isn't SSH, so the password settings don't affect it. You can also reset the root password from the provider's dashboard, boot rescue mode, or use another key that's already authorized. After that, add the new key here and remove the old one. Prevention: keep the key in a password manager that can act as the SSH agent, authorize a second device, and keep a password on the admin account for the console.
- **Troubleshooting:** `Permission denied (publickey)` and `ssh -v`, permissions on `.ssh`, "Too many authentication failures", "REMOTE HOST IDENTIFICATION HAS CHANGED" after a rebuild (`ssh-keygen -R <host>`), and "UNPROTECTED PRIVATE KEY FILE" on Windows (the `icacls` fix).

#### 5.10.5 Pieces

| Part | What |
|---|---|
| Recipes | `ssh-key-add` (the existing `ssh.key` step), `ssh-key-remove` (`ssh.keyRemove`), `ssh-password-login` (new `ssh.userPasswordAuth` step that owns `99-panel-users.conf`; its planner checks the recent key login by account and fingerprint, and an `ssh.accessCheck` step after the reload asks `sshd -T -C` for every listed account and one unlisted one) |
| Read-only helper calls | `ssh.keys` (an account's keys, with fingerprints and last use), `ssh.access` (the value in force for each account from `sshd -T -C`, the server default, SSH port(s), host key fingerprints), `ssh.keyLoginCheck` (a journal match by account and fingerprint since a time; `ParseKeyLogins` learns to read the fingerprint at the end of the line) |
| Web | `features/ssh-access`: the walkthrough, a file picker that only reads files locally, a fingerprint function, detection of private keys and `.ppk` files, RFC 4716 conversion, the `~/.ssh/config` builder |
| Docs | Protocol schema (`bun run gen`), ENDPOINTS.md, ARCHITECTURE.md (the `99-panel-users.conf` rule) |

### 5.11 File explorer: the whole server, the way `cd` and `ls` see it (Phase 8)

Today's file browser (`/files`) only opens app folders (`/var/www`, `/srv` and folders apps run from), always inside one folder (`openat2(RESOLVE_BENEATH)`). People still SSH in to look at `/etc/nginx`, read a file in `/var/log`, find out what's filling `/home`, or fix a file's owner. The file explorer lets them move around the whole server the way `cd` and `ls -la` would. They see what their own Linux account could see over SSH, with the same permissions, and with the terminal command for each action shown so the panel also teaches the commands.

This replaces the post-v1 "file manager" item (PLAN-V2 v1.4) and grows today's browser rather than sitting beside it. "Browse files" on an app opens the explorer at the app's folder, and the Monaco editor (Phase 6) opens files from it.

#### 5.11.1 Moving around (the `cd` part)

| Terminal habit | In the explorer |
|---|---|
| `cd /etc/nginx` | An **address bar** you can type in. Enter goes there. Absolute paths, `~` (your home), `~user`, `..` and `.` all work, and a relative path resolves from the folder you're in |
| Tab completion | Tab completes the folder or file name being typed. When there's more than one match it lists them, as bash does |
| `cd ..`, `cd -` | An "Up" button and Backspace go up one folder. Back and forward buttons (and the browser's) work like `cd -`, and every folder has its own URL (`/files?path=/etc/nginx`), so links and bookmarks work |
| `pwd` | Breadcrumbs (`/` › `etc` › `nginx`), each one clickable, with "Copy path" |
| `ls -la` | Columns: name, size, permissions (`rwxr-xr-x` and `755`), owner and group, modified time, and the link target for symlinks (`→ ../sites-available/app.conf`, red when broken). Dotfiles are shown, as with `-a`, and can be hidden with a switch remembered per browser. Sort by any column, folders first |
| `ls \| grep x` | A filter box that narrows the folder you're in |
| `find . -name '*.conf'` | Search by name under the folder you're in. Runs as you, stays on one filesystem, skips `/proc`, `/sys` and `/dev`, stops after 1,000 results or 10 seconds and says so |
| `du -sh *` | "Folder sizes", on demand only because it can take a while. A cancellable background job with a time limit, run as you, with folders sorted by size. This is what answers "what's filling my disk", linked from the dashboard's disk card |
| `stat`, `file` | An info panel: type, size, permissions in both forms, owner, group, times, link target, the Debian package that owns the file (`dpkg -S`, read-only), and whether Panel manages it (its marker comment) or an app or site uses it |
| Shortcuts | A side list: your home, `/`, `/etc`, `/var/www`, `/var/log`, the apps' folders, and pinned folders (per person, saved by the API) |

Keyboard: `/` or Ctrl+L focuses the address bar, arrows move through the list, Enter opens, Backspace goes up, Delete deletes (with the usual confirmation). On a phone the side list becomes a drawer and the columns fold into two lines per entry.

Every action shows **"In a terminal: …"** under it with a copy button: `cd /etc/nginx && ls -la`, `chmod 640 .env`, `sudo chown www-data:www-data -R /var/www/site`. People learn the command while they click.

#### 5.11.2 Whose eyes: you, or root on request

- **By default, everything happens as the logged-in account.** The helper lists, reads and writes on a locked OS thread with that account's uid, gid and supplementary groups (`setfsuid`, `setfsgid` and raw per-thread `setgroups`, the method `beneath/write_linux.go` already uses for saves). The kernel then makes the decision, exactly as it would for `ls` over SSH. If a folder is closed to you, the explorer says "Permission denied" (with `ls -ld` of it and why: owner, group, mode), not a vaguer message of its own.
- **Viewers** (non-admin accounts) can browse and read as themselves, which is no more than they can do over SSH. They can't change anything through the panel, since their role is read-only.
- **Admins can switch to "View as root"**, like `sudo`. It needs the password within the last 5 minutes, shows a red bar while it's on, turns itself off after 15 minutes or when the tab closes, and is recorded in the audit log when switched on and off. While it's on, writes need the protected-path rules below as well as the usual confirmations.
- **Root logged in to the panel** (now allowed by default, section 8) is root. The explorer shows the same red bar and applies the same protected-path rules.
- **App folders keep today's rule.** Saving in a folder the Apps page shows still happens as the folder's owner, so files keep the owner their app runs as. The explorer says which account a write happens as before it happens.

#### 5.11.3 What is never shown, and what is protected

- **Never read, even as root:** the panel's own secrets: `/var/lib/panel/totp/`, the database encryption key, the claim token, session data and the helper's socket. These are listed with a lock icon and a note ("Panel's own secrets: not shown here"). This way a stolen panel session can't read the 2FA secrets that are meant to protect it.
- **Password again, and audited:** files that usually hold secrets. That is today's list (`.env*`, `*.pem`, `*.key`, Git's config…) plus `/etc/shadow`, `/etc/gshadow`, SSH host keys and private keys in `~/.ssh`, `/etc/panel/config.toml`, and `/etc/letsencrypt/live/*/privkey.pem`.
- **Protected paths for writes** (typed confirmation, a reason shown, and never a recursive delete): `/` and every top-level folder itself, `/boot`, `/etc/ssh`, `/etc/sudoers` and `/etc/sudoers.d`, `/etc/passwd`, `/etc/group`, `/etc/shadow`, `/etc/fstab`, `/etc/pam.d`, `/etc/panel`, `/opt/panel`, `/var/lib/panel`, `/usr` (packages own it), and the unit files of protected services (section 5.2 and Phase 5). Changing `sshd_config` from here also runs `sshd -t` before saving and refuses a config sshd would reject, and an Nginx file runs `nginx -t` in the same way. The recipes stay the safe way to make those changes, and the warning links to them.
- **Special files:** `/proc`, `/sys` and `/dev` can be browsed, but only regular files are ever opened. Each one is opened with `O_PATH` first and checked with `fstat`, so devices, FIFOs and sockets are never read (reading `/dev/zero` or a FIFO would hang). The magic links in `/proc/*/fd` and `/proc/*/root` aren't followed (`RESOLVE_NO_MAGICLINKS`). `/proc` files report a size of 0, so they're read up to the same 1 MB cap.
- **Symlinks** are followed as `cd` follows them, and the target is always shown. A write through a link says where it really lands.

#### 5.11.4 Doing things (the rest of the terminal)

| Action | How it works |
|---|---|
| View | Text with highlighting (first 1 MB, as today), images (PNG, JPEG, GIF, WebP, SVG drawn as an image, never inline markup), and a "binary file" note with its size and `file` type otherwise. Logs open in the Logs viewer instead, which follows the end of the file |
| Edit | Opens in the Monaco editor (Phase 6) with the same rules: refused if the file changed since it was opened, a backup of the last 10 versions, the password again for secret files, an audit entry for every save |
| New file or folder, rename, move, copy | As the account in use. Never over an existing name without asking. Move and copy within one filesystem first, with copies between filesystems shown as a job with progress |
| Delete | A file or link is backed up first (files up to 10 MB, as today). A folder shows a preview first: how many files, the total size and the largest ones. A folder that isn't empty needs its name typed. The password is needed within 5 minutes. Protected paths are refused. Nothing is deleted as root unless View as root is on |
| Upload | Drag and drop or a picker, files and folders. Sent in chunks (`files.uploadChunk`, 1 MiB each) to a root-only staging folder (`/var/lib/panel/uploads/`), then moved into place as the account in use. A name that's already there asks first. The size limit is a setting (default 1 GiB), and so is the free disk space to keep (1 GiB, as for swap). An unfinished upload is cleaned up after an hour |
| Download | A file, or a folder as `.tar.gz` or `.zip`, streamed in chunks from the helper through the API. It is never held in memory whole, keeping the API inside its 300 MB limit. Secret files need the password first |
| Permissions and owner | A `chmod` dialog with tick boxes and the octal number kept in sync (`640`). `chown` (owner and group from the server's lists) only as root. "Apply inside this folder too" (`-R`) shows how many entries it touches first. A typo like `777` on a folder gets a warning that says why |
| Compress and extract | `.tar.gz` and `.zip` through Go's standard library, never a shell. Extraction refuses entries that would land outside the target folder (`..`, absolute paths, links pointing out) and stops past a size and file-count limit, so a zip bomb can't fill the disk |
| Copy `cd` command | "Copy path" and "Copy `cd` command". "Open terminal here" opens the browser terminal (5.12) in this folder |

Bulk actions (select several, then move, delete, download or chmod) follow the same rules, each entry checked on its own. Jobs that take time (copies between filesystems, archives, folder sizes, recursive chmod) run as helper jobs with progress and can be cancelled.

#### 5.11.5 How it fits

- **Helper (H)(S):** `files.list`, `files.read` and friends take an **absolute path** and a `mode` (`self` or `root`) instead of an app-folder root plus a relative path. `files.list` keeps its 5,000-entry cap, and the web list loads larger folders (`/usr/lib`) in pages with a virtualized list. The `beneath` package grows a `/`-rooted open with `RESOLVE_NO_MAGICLINKS`. Credentials are switched per call on a locked thread and always restored, and a test checks that a listing as an account matches `sudo -u <account> ls -la` for the same folder. The never-shown list and the protected-path list live in one place in the helper, not the UI. App folders keep their "save as owner" rule.
- **No file descriptor passing:** handing the API an open file over the socket (`SCM_RIGHTS`) would be faster, but Node can't receive one without a native add-on, which this project never installs. Chunked reads and writes over the existing JSON-RPC are slower but need nothing new.
- **API:** `/api/v1/files` grows `path` and `mode`, plus upload, download, search, sizes, chmod, chown and archive routes. Every write needs CSRF, and the routes listed above need the password. Pinned folders are stored per person in SQLite (a new migration).
- **Audit:** every write, each switch of View as root on or off, and every read of a secret file. Plain browsing isn't audited, since it would bury the log.
- **Helper size:** this is the largest addition to the helper since Phase 4. It gets its own review before merging, and the external security review (Phase 6) covers it.
- **As built (8.3):** the explorer is its own helper package (`internal/ops/explorer`, methods `files.ls`, `files.stat`, `files.cat`, `files.save` and the rest) and its own routes under `/api/v1/files/explorer/` (ENDPOINTS.md), so the app-folder browser and editor of Phases 5 and 6 keep their routes and rules unchanged; `/files?dir=` still opens them, `/files?path=` opens the explorer. Where it is stricter than the plan above: Panel's own install, config and state folders are refused for writes outright rather than allowed with a typed name (the audit log and change journal live there); uploads into protected folders are refused (use the editor or a recipe); a folder download always asks for the password. A save to an nginx or sshd config is put back only when the check passed before the save and fails after it, so a server whose config was already broken can still be fixed from the page. The helper's own `/tmp` is private (systemd `PrivateTmp`), so the page says so when you open `/tmp` and points to the terminal. The info panel names the app folder a path belongs to and the Nginx sites that use it (its config file, a `root`/`alias` folder, or an app folder whose port a site proxies to). Bulk move, delete, chmod and chown run the single-entry calls once per entry, so each is checked on its own and refusals are listed; protected entries are left out of a bulk delete (delete them one at a time), and a non-empty folder in one needs the count typed instead of each name. Several entries download as one archive.

#### 5.11.6 Guides

Brief by default:
- **The map of a Linux server:** what lives in `/etc`, `/var/www`, `/var/log`, `/home`, `/root`, `/usr`, `/opt`, `/tmp` and `/proc`, and which ones you'd normally change.
- **Permissions in plain words:** `rwx` for owner, group and others, what `640`, `755` and `600` mean, why `777` is a bad fix, and who `www-data` is.
- **Why "Permission denied"**, and when View as root is the right answer and when it isn't.
- **Before deleting or changing system files:** take a backup, prefer the recipes, and how to put a backup back.
- **Uploading and downloading big files**, and why `scp`/`rsync` are still better for gigabytes, with the commands.

### 5.12 Browser terminal: your own shell, set up the way you set it up (Phase 8)

A real terminal in the browser, the same thing `ssh you@server` gives you. It's your login shell with everything Settings › Your account and your terminal (Phase 6) set up: bash or zsh, Oh My Zsh and Powerlevel10k or another theme, plugins, aliases, `PATH` entries, and the default editor, so `nano`, `vim` or `nvim` opens what you picked. It's also how the panel can be used on a server where the SSH port is closed or keys are lost. This replaces the post-v1 "opt-in web terminal" item (PLAN-V2 v1.4).

#### 5.12.1 Who you are in it

- **The logged-in account, as a login shell.** The helper opens a PTY and starts the account's shell from `/etc/passwd` as a login shell (`argv[0]` set to `-zsh` or `-bash`), **in the server's root folder, `/`**, so you start at the top of the server, as if you had just typed `cd /`. The shell's working folder is set to `/` when it starts, and `HOME` stays the account's home, so `cd` or `cd ~` still goes home. A setting per person ("Start in: `/` or my home folder") switches it. `.zprofile`/`.bash_profile` and then `.zshrc`/`.bashrc` run exactly as they do over SSH, so themes, nvm, `EDITOR`/`VISUAL` and the managed blocks from `terminal-profile` all apply. The panel doesn't copy anyone's setup: it starts the real shell and lets it read its own files.
- **A real login session.** It runs through PAM with its own service file (`/etc/pam.d/panel-terminal`: `pam_limits`, `pam_env`, `pam_systemd`, `pam_loginuid`), so it appears in `who` and `loginctl`, gets `XDG_RUNTIME_DIR` (needed by `systemctl --user`), and follows the account's limits. The environment is built from scratch, never inherited from the helper: `HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH` from `/etc/login.defs`, `LANG` from `/etc/default/locale`, `TERM=xterm-256color`, `COLORTERM=truecolor`. The account's uid, gid and groups come from `initgroups`, as `login` sets them.
- **Root:**
  - If you logged in to the panel as root (allowed by default, section 8), the terminal is root's shell.
  - Admins can type `sudo`. It asks for their password inside the terminal, as over SSH.
  - Admins also get a **"Root shell"** button that starts root's login shell directly. It needs the password within the last 5 minutes, shows a red bar while open, and is recorded in the audit log.
- **Viewers** (non-admin accounts) get the terminal only when an admin allows it for that account. Their shell has exactly their own Linux permissions, which is what SSH would give them.
- **Starting in `/root`** (root's own home folder) only works in a root shell: other accounts can't open that folder, so their terminal starts in `/` instead and says why.
- **"Open terminal here"** from the file explorer (5.11), an app page, or a site's folder starts the shell and `cd`s into that folder. The folder is passed to the shell as its start directory, never typed into the shell as a command.

#### 5.12.2 How it looks and feels

| Piece | How |
|---|---|
| Terminal | xterm.js (MIT) with its fit, search, web-links, Unicode 11 and WebGL add-ons. It's bundled in the release, not loaded from a CDN, and loaded only on the terminal route, so the dashboard never pays for it (about 400 KB) |
| Themes like Powerlevel10k | The prompt's icons need a Nerd Font, and the browser can't use the one installed on your computer reliably. Panel ships **MesloLGS NF** (the font Powerlevel10k recommends, Apache-2.0) as a web font and uses it in the terminal by default, so p10k, Oh My Zsh themes and `eza --icons` draw correctly with nothing installed on your computer. Font, size, colour theme (following the panel's light or dark, or a pick of common themes), cursor style and scrollback lines are settings, remembered per browser |
| Editors | `nano`, `vim` and `nvim` work fully: truecolor, mouse (clicking and scrolling in vim and nvim), resizing (`SIGWINCH` on every size change), bracketed paste, and the alternate screen |
| Copy and paste | Selecting copies. Ctrl+Shift+C and Ctrl+Shift+V, or right-click, use the browser's clipboard (works because the panel is HTTPS). Pasting more than one line asks first, the way modern terminals do, so pasted commands don't run by surprise |
| Keys the browser keeps | Ctrl+W, Ctrl+T and Ctrl+N belong to the browser in a normal tab. The terminal says so once, and offers full screen, where Chromium's Keyboard Lock gives those keys to the terminal (nano's Ctrl+W search, vim's Ctrl+W window keys). Installed as an app (PWA), the panel gets them too |
| Tabs | Several terminals per person in tabs (at most 4 per person and 10 per server), each with its own shell. Splits are left to tmux (Tools › tmux) |
| Phone | An extra key row above the keyboard (Esc, Tab, Ctrl, Alt, arrows, `\|`, `~`, `/`, `-`), since phone keyboards lack them. Pinch to change the font size |

#### 5.12.3 Disconnects, timeouts and long jobs

- **Reloading the page or a dropped connection doesn't kill the shell.** The helper keeps each terminal running, detached, for 15 minutes, with the last 1 MiB of output in a buffer. Reopening the tab reattaches and replays that output. After 15 minutes detached, the shell gets `SIGHUP`, as when an SSH connection drops.
- **Idle:** typing counts as panel activity, so a terminal in use keeps the panel session alive. With no input for 30 minutes (a setting), the terminal closes, like the panel session. The panel session's 12-hour limit still applies.
- **Logging out, a session ended from Settings › Sessions, or a password change** ends that session's terminals straight away (`SIGHUP` to the process group, then `SIGKILL` after 5 seconds).
- **Long jobs:** a reload or a dropped connection keeps the shell for 15 minutes, and tmux inside it gives windows and splits. Everything the terminal started ends with it (its unit is stopped as a whole: systemd requires that with a PAM session), so the guide says to run work that must outlive it over SSH in tmux. Panel doesn't build its own persistent sessions.
- **Flood control:** output like `yes` or `cat` on a huge file is passed in chunks with backpressure. The helper stops reading the PTY while the browser is behind, so neither the API nor the tab runs out of memory.

#### 5.12.4 Security

- **Off until an admin turns it on:** "Browser terminal" in Settings › Access, with a list of which accounts may use it (admins by default when it's on). The setup wizard offers it at the end. A stolen panel session must not quietly become a shell, so opening a terminal needs the password within the last 5 minutes, plus the 2FA code if 2FA is on.
- **The terminal isn't SSH.** SSH settings (keys only, `PermitRootLogin`, the SSH port, fail2ban's sshd jail) don't apply to it. The panel's own protections do: TLS, the random base path, login rate limits and lockout, 2FA, the IP allowlist. The Access page says so next to the switch.
- **Audit:** each terminal's start and end, the account, root or not, the IP, and how long it was open. Keystrokes and output are **not** recorded by default, because passwords and secrets get typed into terminals. Optional session recording (asciinema's `.cast` format, root-only files in `/var/lib/panel/recordings/`, kept for 30 days, a setting that's off by default) is for servers that need it, and the terminal shows a "recorded" mark while it's on.
- **The helper's side:** the PTY is created in the helper because only root can start a session as another account. The shell runs in its own transient systemd service (`systemd-run` with `User=`, `PAMName=panel-terminal` and the PTY as its terminal), not as a child of the helper or a scope: either would inherit the helper's sandbox (`NoNewPrivileges` would break `sudo`, plus a private `/tmp` and a read-only `/usr`). systemd drops to the account (`setgid`, `initgroups`, `setuid`) and runs `panel-helper shell-exec`, which checks `getuid`/`getgid` (and that root can't be regained) before it execs the shell. Ending a terminal hangs up its PTY, so the shell's session gets `SIGHUP`, and 5 seconds later `SIGKILL` goes to whatever is left of that session. Once the shell has ended, systemd stops the rest of the unit (`KillMode=control-group`, `SIGKILL` after 5 s), a tmux server or `setsid` job included: systemd refuses any other kill mode for a unit with a PAM session (found by the container test, Phase 8). The helper never reads or interprets what's typed: it only passes bytes.
- **Origin and CSRF:** the WebSocket checks `Origin` and needs the session cookie, as the live socket does, and it uses a one-time ticket from a CSRF-protected POST that opens the terminal.

#### 5.12.5 How it fits

- **Helper (H)(S):** `terminal.open` (account or root, start folder, size) returns a terminal id and a resume key. `terminal.attach` on its own helper connection answers once, then the connection carries raw bytes (`rpc.Hijack`), plus `terminal.resize`, `terminal.close`, `terminal.list`, and `terminal.status`/`terminal.settings`/`terminal.settingsSet` for Settings › Access. The PTY comes from `/dev/ptmx` (a small openpty of our own, `internal/pty`). The PAM session is systemd's (`PAMName=`), through `/etc/pam.d/panel-terminal`, which the installer writes and the uninstaller removes.
- **API:** `POST /api/v1/terminals` (re-auth, CSRF) returns a one-time stream ticket, and a WebSocket per terminal carries binary frames, separate from the live socket, the same split as the editor's language servers. Reattaching (`POST /api/v1/terminals/:id/attach`) needs the resume key the browser kept instead of the password. Pinned settings per person (font, theme, start folder) stay in the browser.
- **Web:** `features/terminal`, lazy-loaded; "Open terminal here" on Files, Apps and Sites; Settings › Your terminal links to it ("try it now"), and the terminal links back ("change your shell, theme or editor").
- **Helper size:** like the file explorer, this gets its own review before merging, and the external security review covers it.

#### 5.12.6 Guides

Brief by default:
- **What it is:** your own account on the server, the same as `ssh`.
- **First commands:** `pwd`, `ls -la`, `cd`, `nano file`, `exit`.
- **Copy and paste, and the keys the browser keeps.**
- **`sudo`:** it asks for your password, and only admins can use it.
- **Jobs that must keep running:** the terminal keeps its shell 15 minutes after the tab goes; what it started ends with it. For longer, SSH in and use `tmux new -s work`, detach with Ctrl+B then D, `tmux attach -t work`.
- **Why the prompt's icons look wrong** with another font.
- **Before you paste a command from the internet:** read it first. A warning before `rm -rf`, `chmod -R 777`, `curl … | sh`, and anything run as root.

---

## 6. Security baseline (all in Phase 1–2, not left for later)

- TLS only. The panel refuses to start without a certificate. Includes HSTS, a strict CSP (no inline scripts), `X-Frame-Options: DENY`, and `Referrer-Policy`.
- Sessions use an `HttpOnly; Secure; SameSite=Strict` cookie holding an opaque ID stored in SQLite: 30 minutes idle, 12 hours absolute, revocable.
- CSRF uses a double-submit token. WebSocket upgrades check `Origin` and require the session cookie.
- Login rate limiting is per IP and per username, with exponential backoff and lockout. Failures are logged to journald in a format fail2ban can read.
- Claim token for the first login. Root may log in by default (`allow_root = true`, written by the installer). An admin can turn it off in Settings › Access (see the decision in section 8).
- Optional IP allowlist in the config, enforced before authentication. Settings › Access edits it: the helper rewrites that one key in the root-owned config (refusing a list without the caller's address) and the API swaps its in-memory list, no restart.
- TOTP 2FA, with secrets stored by the helper (root-only file, `/var/lib/panel/totp/<user>.json`) so the API cannot read them. The helper checks the code during `auth.login` (a second login request carrying `totpCode`, so the API holds no half-logged-in state), refuses a code it already accepted, and keeps only hashes of the ten one-time recovery codes.
- Audit log of logins, failures, and every mutating action, written by the helper; Settings › Audit log reads it back through the helper (`audit.list`, newest 8 MB).
- Sessions are listed and ended from Settings › Sessions. Ending one drops the API row and the helper ticket (`auth.revoke`); a password change or a two-step reset ends that account's other tickets in the helper first.
- `SECURITY.md`, a responsible disclosure address, and the helper and installer open source from day one.

---

## 7. Feature scope per phase

| Phase | Deliverable | Exit criterion |
|---|---|---|
| **0. Skeleton** | Monorepo, CI, protocol package, dev VM | `bun run dev` runs the web and API, and the helper builds for both architectures |
| **1. Foundation** | Installer, uninstaller, helper with PAM, login, claim token, rate limit, empty shell | Install, log in, and uninstall on the production fixture VM with **zero disruption**, verified by the automated test |
| **2. Monitoring** | Live CPU, memory, disk, network, load; process list; system info; 24-hour history | Running on the author's own servers for 2 weeks |
| **3. Provisioning engine + Server setup wizard** | Recipe runner, primitive steps, plan preview, jobs with live output, change journal; setup mode; wizard steps 1–5 (base system, admin user + SSH key, firewall, Docker, packages) | From a fresh VPS with only root, the wizard produces a configured server on all 4 distros in CI |
| **4. Apps + Sites** | Deploy keys, clone, runtime detection, .env editor, build/migrate/start with PM2 or Compose, redeploy + rollback, webhook; Sites with Nginx + HTTPS | The full journey (section 5.4) works **without SSH** in under 10 minutes, for a PM2 app and for a Compose app |
| **5. Services + Docker + Logs** | Full systemd page; container management; unified log viewer (journald, files, containers, per-site logs); updating the panel from Settings; a design refresh (brief guides in dialogs, a sidebar that works on phones, Server setup grouped with optional steps marked) | Daily use without needing SSH for these tasks, on a phone as well as a desktop |
| **6. Hardening + ops** | TOTP, IP allowlist UI, 30-day downsampled history, alerts (email, Telegram, including certificate renewal failures), signed self-update with rollback; Settings for your account and terminal (password, username, default shell, zsh with themes such as Powerlevel10k, prompt, aliases, dotfiles) | Public beta |
| **7. Databases** | Every common engine: install (packages or a container), a database and login per app, a viewer and editor built on six data models (relational, document, key-value, search, time series, graph), health and admin tabs, for this server's databases and any reached by a connection string (section 5.9) | Find, read and change data in PostgreSQL, MySQL/MariaDB, SQLite, Redis/Valkey and MongoDB, here and on a remote database, without SSH or a desktop client |
| **8. Access and files** | SSH access: a guided key setup with a file-picker upload, keys listed and removed, password login per account (section 5.10); root login to the panel allowed by default with a switch in Settings › Access to turn it off (section 8, "Root login"); a file explorer for the whole server browsed the way `cd` and `ls -la` see it: address bar with Tab completion, as the logged-in account or as root on request: view, edit, upload, download, permissions, archives, folder sizes, with the terminal command shown for each action (section 5.11); a browser terminal with your own login shell, theme and editor, as you or as root on request (section 5.12) | Set up an SSH key with the file picker and log in with it, password login set per account, root login to the panel switched off and on, a file anywhere on the server found, read and fixed, and a shell opened in the browser with your zsh theme and editor working, all without SSH, on a phone as well as a desktop |
| **Post-v1** ([PLAN-V2.md](PLAN-V2.md)) | Backups, DNS through provider APIs, email in stages, zero-downtime deploys, PHP/WordPress recipe, code editor and Git (commit, push, pull) for app folders, multi-server agent mode, community recipes | — |

Following the original recommendation, Phase 2 runs on your own servers before Phase 3 starts.

---

## 8. Decisions on the open questions

| Question | Recommendation |
|---|---|
| Name and path | Keep "Panel" as the code name. Use port `8443` plus a random path, for example `/p-7f3a9c`, generated per install. |
| Open source or commercial | Open source the helper, installer, and core (AGPL or Apache-2.0). Later, sell teams, multi-server, and alerts as an open-core product. |
| Binary or Node | Node API plus a Go helper (hybrid). This makes the most of your TypeScript skills while keeping the root-level code small and auditable. |
| Root login | **Allowed by default**, so a server that only has root (or someone who works as root) can use the panel without extra steps. It is protected by the claim token, login rate limiting and lockout, and optional 2FA. Settings › Access has a switch to turn it off (`access.rootLogin`, re-auth). The helper rewrites only `allow_root` in `/etc/panel/config.toml`. The switch is refused unless another admin account can log in to the panel (in an admin group, with a usable password), and turning it off ends root's open panel sessions. `panelctl allow-root on\|off` stays as the way back in over SSH. Both are recorded in the audit log. Installs made before this change keep `allow_root = false`, the value their installer wrote: updates never change it, and the switch turns it on. |
| Port | A dedicated port only. Never 80 or 443. |
| Multi-server | v1 is single-server, but every database table includes `server_id` from the start, and the helper protocol can work over the network later (agent mode). |
| Business model | Free for 1 server, then paid for multi-server and teams. Decide after the beta. |

---

## 9. Top risks

| Risk | Mitigation |
|---|---|
| A setup action breaks a live site | Panel edits only its own marked files, `nginx -t` before every reload, automatic rollback, plan preview before apply, change journal with undo |
| Config injection through form fields (e.g. a domain containing `; include /etc/shadow`) | Strict typed validation in the helper (not just the UI), and templates that only accept validated values |
| Wasted Let's Encrypt rate limits from bad DNS | DNS pre-check against the server's public IPs, plus a staging `--dry-run` before the real request |
| Recipes break when distros or upstream repos change | Every recipe runs install → verify → uninstall on all supported distros in CI, nightly as well as per release |
| A security bug in the helper means root compromise | Keep it under 5k lines, fuzz the RPC parser, use a strict schema, run `go vet`, `staticcheck`, and `gosec` in CI, and get an external review before 1.0 |
| Browser warning on the self-signed certificate drives users away | Print the fingerprint and the SSH tunnel option. Phase 6 adds Let's Encrypt for a domain (and IP certificates if the ACME provider supports them for your setup) |
| The install changes a production server | The automated zero-disruption test (section 4.5) is a release gate |
| `better-sqlite3` native build fails | Ship prebuilt binaries per architecture inside the release tarball. Never compile on the server |
| Scope creep toward a cPanel clone | Catalog grows only through recipes, with no new root code. Reseller features and billing are permanently out of scope; email and DNS follow the staged plan in PLAN-V2.md |
