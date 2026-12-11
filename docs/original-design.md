# VPS Control Panel: Concept and Technical Design

> A self-hosted web interface that installs on any VPS and lets the owner monitor and manage the server from a browser, with live visualization of system resources, services, containers, and logs.

*Working name: "Panel" (to be replaced with the final product name)*

---

## 1. Overview

### 1.1 The idea

A user buys a VPS, runs one install command, and then opens `https://<server-ip>:<port>/<panel-path>` in their browser. They log in with a real server account (for example `root` or a sudo user) and land on a dashboard that shows the health of the machine at a glance: CPU, memory, disk, network, running services, containers, and logs.

Every tool on the server (Nginx, Docker, PM2, databases, and so on) gets its own page with status, controls, and logs, so the user rarely needs to open a terminal.

### 1.2 Is it possible?

Yes. This is a proven product category. Cockpit, Webmin, CloudPanel, aaPanel, and Netdata all do variations of this. The idea is not new, which is good news: the technical approach is well understood and there is clear demand. The opportunity is in doing it with a better user experience, a smaller footprint, or a sharper focus (for example, developer-friendly and Docker-first).

### 1.3 Who it is for

- Developers and small teams who run their own VPS (DigitalOcean, Hetzner, Contabo, AWS Lightsail, and similar).
- People who are comfortable deploying apps but do not want to live in an SSH session.
- Freelancers and agencies who manage servers for clients and want a friendly view to hand over.

---

## 2. Goals and Non-Goals

### Goals

- One-command installation on a fresh Ubuntu or Debian server.
- **Safe installation on a server that is already in production, with no reboot and no restart of existing services.** Most competing panels want a fresh server. This is a key differentiator (see section 7.4).
- Login using real system credentials, with no separate user database to manage.
- Live, visual monitoring of CPU, RAM, disk, network, and processes.
- First-class pages for common tools, each with logs.
- Safe defaults: HTTPS, rate limiting, brute-force protection.
- Light enough that the panel itself does not strain a small VPS.

### Non-Goals (for the first version)

- Supporting every Linux distribution.
- Managing multiple servers from one dashboard.
- Acting as a full hosting-provider billing platform.
- Replacing configuration management tools such as Ansible or Terraform.

Keeping the first version narrow is what makes it shippable.

---

## 3. System Architecture

The panel is made of three layers that run on the same server.

```
Browser
   |
   |  HTTPS (REST + WebSocket)
   v
Reverse Proxy (Nginx or built-in server)
   |
   v
Web API (unprivileged)
   |
   |  Unix socket, strict allowlist
   v
Privileged Helper (root, tiny and audited)
   |
   v
System: /proc, systemd, Docker socket, journald, UFW, etc.
```

### 3.1 Web UI

A single-page application (React or Next.js) that renders dashboards, charts, and log viewers. It talks to the backend over REST for actions and over WebSockets for live data.

### 3.2 Web API (unprivileged)

The backend (NestJS is a strong fit) handles authentication, sessions, request validation, and WebSocket streaming. It runs as a normal, low-privilege user. It never executes arbitrary shell commands directly.

### 3.3 Privileged helper

A small separate process that runs as root and exposes only a fixed list of safe operations, such as "restart service X" or "read the last N lines of log Y". The Web API asks the helper to perform these actions over a local Unix socket.

**Why split things this way?** If the web layer is ever compromised, the attacker only gains the permissions of an unprivileged user plus a short allowlist of actions, not full root access. This is the single most important design decision in the project.

---

## 4. How Data Is Collected

Most of the information the dashboard needs is already available on a Linux system. The panel just reads it, formats it, and streams it.

| What to show | Where it comes from |
|---|---|
| CPU, RAM, load, uptime | `/proc` and `/sys`, or a library such as `systeminformation` (Node) or `gopsutil` (Go) |
| Disk usage and I/O | `df`, `/proc/diskstats`, or the same libraries |
| Network traffic | `/proc/net/dev` |
| Running processes | `/proc/<pid>` or `ps` |
| System services | `systemctl` (list, status, start, stop, restart) |
| Service and system logs | `journalctl`, including live follow mode |
| File-based logs | Files in `/var/log`, tailed and streamed |
| Docker containers | The Docker socket at `/var/run/docker.sock`, via Dockerode |
| Firewall | UFW commands |
| Scheduled jobs | Crontab and systemd timers |

### 4.1 Live updates

For metrics, the backend samples values every one to two seconds and pushes them to connected browsers through a WebSocket. The UI appends each sample to a rolling chart.

For logs, the backend opens a stream (for example `journalctl -f -u nginx`) and forwards each new line to the browser as it arrives.

### 4.2 History

Live data is not enough for troubleshooting, because users will ask "what happened at 3 a.m.?" A lightweight store such as SQLite or a small time-series table can keep the last 24 hours to 30 days of samples, downsampled over time to save space.

---

## 5. Authentication and Sessions

### 5.1 Logging in with real system accounts

The user enters their server username and password, and the panel verifies them against the operating system using **PAM** (Pluggable Authentication Modules). This is how Cockpit and Webmin work, and it means:

- There is no extra password database to build or secure.
- Password changes made on the server apply to the panel immediately.
- The panel automatically respects the server's own account rules.

In Node.js, the `authenticate-pam` package is a common starting point. In Go, bindings to `libpam` exist.

### 5.2 After login

Once PAM confirms the credentials, the backend issues a short-lived session (an HttpOnly, Secure, SameSite cookie, or a JWT with a short expiry and refresh). The password is never stored.

### 5.3 What the user can do

Map system permissions to panel permissions:

- A user in the `sudo` group gets full management actions.
- A normal user gets read-only monitoring, or only their own resources.

This keeps the panel consistent with how the server already thinks about privilege.

---

## 6. Security

A panel that can log in as root and manage services is an attractive target, so security is not an add-on. It is the core of the product.

### 6.1 Must-have protections

1. **HTTPS by default.** Without it, passwords travel in plaintext. Use Let's Encrypt (Certbot) when the user has a domain, and a self-signed certificate as a fallback when they only have an IP.
2. **Brute-force protection.** Rate limit login attempts and temporarily lock out repeated failures by IP and by username.
3. **Two-factor authentication.** Support TOTP apps (Google Authenticator, Authy) from the start or very early.
4. **Discourage direct root login.** Recommend and ideally default to a dedicated admin user with sudo. Offer a setting to block root from the panel entirely.
5. **Privilege separation.** Use the unprivileged Web API plus privileged helper design described above.
6. **Strict action allowlist.** The helper should refuse anything it does not explicitly know. Never pass raw user input into a shell command.
7. **Audit log.** Record who logged in, from where, and what actions they performed.

### 6.2 Strongly recommended

- **A non-obvious URL path or port.** This is not real security, but it reduces noise from bots.
- **IP allowlisting.** Let the user restrict access to their own IP or VPN.
- **Automatic security headers.** CSP, HSTS, X-Frame-Options, and related headers.
- **Signed releases and checksum verification** for the installer, so users can trust what they download.
- **Safe update mechanism**, because an outdated panel is a vulnerability.

### 6.3 A note on trust

Users are handing you the keys to their server. Open-sourcing the agent, publishing a clear security policy, and keeping the privileged code very small are the best ways to earn that trust.

---

## 7. Installation and Distribution

### 7.1 One-line installer

The standard pattern users already know:

```bash
curl -fsSL https://get.yourpanel.com | bash
```

The script should:

1. Check the OS and version (Ubuntu or Debian to start).
2. Check for root or sudo access.
3. Install the panel as a prebuilt, self-contained bundle (avoid system-wide package installs where possible, see section 7.4).
4. Create the unprivileged service user and the privileged helper service.
5. Generate a secret key and a self-signed certificate.
6. Register systemd units so the panel starts on boot.
7. Open the chosen firewall port in UFW.
8. Print the access URL at the end, for example `https://203.0.113.10:8443/panel`.

### 7.2 Packaging options

| Option | Pros | Cons |
|---|---|---|
| Single compiled binary (Go or Rust) | Tiny footprint, fast, simple to install | Different stack from your current TypeScript skills |
| Node app with a systemd service | Matches your TypeScript and NestJS stack | Needs a Node runtime on the server |
| Docker image | Clean isolation and easy updates | Needs access to the host, which weakens isolation and requires mounting sensitive paths |

For a first version, a Node-based service managed by systemd is the fastest path. A compiled agent can come later if footprint becomes important.

### 7.3 Uninstall and updates

Ship an `uninstall` command that removes everything cleanly, and an `update` command that verifies signatures before replacing files. Both matter for trust.

### 7.4 Installing on a server that is already in use

Many panels (CloudPanel, aaPanel, and others) are designed for a fresh server and take over the machine during setup. This panel should do the opposite. A user with live sites, databases, and containers should be able to install it without a reboot and without any downtime.

**The guiding rule:** the installer only *adds* things. It never changes, replaces, or restarts anything that already exists.

#### Design rules

| Rule | How it is done | Why it matters |
|---|---|---|
| Self-contained install | Everything lives in its own folder (for example `/opt/panel`) and runs as its own systemd service under its own user. Start it with `systemctl enable --now panel`. | Nothing else on the server is touched. |
| Prebuilt bundle or binary | Ship the app with its runtime included, instead of installing many packages through `apt`. | Package installs can restart services or trigger kernel and library prompts. A bundle avoids that. |
| If `apt` is unavoidable | Run it non-interactively and set `needrestart` to list services only, never restart them automatically. | Prevents surprise restarts of the user's apps. |
| Its own port | Use a dedicated port such as 8443. Never take over 80 or 443. | Those ports belong to the user's live websites. |
| Live firewall rule | Add the rule with `ufw allow 8443/tcp`. | UFW applies it instantly and existing connections are not dropped. |
| Optional Nginx proxy | Add a separate config file, run `nginx -t` to validate, then `nginx -s reload`. If validation fails, delete the file and stop. | A reload is graceful and causes no downtime. A restart would drop connections. |
| Read-only Docker access | Read the existing socket at `/var/run/docker.sock` and nothing more. | The Docker daemon is never reconfigured, so no container is restarted. |
| PAM login | Use the `libpam` already present on the server. | No new authentication packages are needed. |

#### Pre-flight checks

Before changing anything, the installer should:

1. Confirm the chosen port is free, and suggest another one if it is not.
2. Detect what already exists (Nginx, Docker, UFW, PM2, Certbot) and adapt instead of assuming a clean machine.
3. Print a clear summary of exactly what it will add and ask for confirmation.
4. Offer a `--dry-run` flag that shows the plan without changing anything.
5. Be **idempotent**, so running it twice is harmless.

#### Protecting production from the panel itself

A monitoring tool must never become the reason a server slows down. Limit the panel's resource use in its systemd unit:

```ini
[Service]
CPUQuota=20%
MemoryMax=300M
Nice=10
```

With these limits, even a bug or a traffic spike in the panel cannot starve the user's real applications.

#### What to avoid

Never require a change to the Docker daemon configuration, such as enabling the TCP API or switching the default logging driver. Those changes need a Docker restart, which would restart every running container. Stick to read-only use of the socket, and where a feature genuinely needs a daemon change, explain it clearly and let the user decide when to apply it.

#### Clean removal

The uninstaller must remove only what the installer added: the service, the user, the install folder, the firewall rule, and the optional Nginx file. A user should be able to try the panel on a production server knowing they can undo it completely.

---

## 8. Feature Breakdown

### 8.1 Core dashboard

- Live CPU usage (overall and per core)
- Memory and swap usage
- Disk usage per mount and disk I/O
- Network in and out
- Load average and uptime
- Top processes by CPU and memory

### 8.2 Tool pages

Each tool gets a consistent page layout: **status, controls, metrics, logs, configuration**.

| Tool | What to show |
|---|---|
| Nginx | Status, sites enabled, config test, access and error logs |
| Docker | Containers, images, volumes, networks, live logs, start and stop |
| PM2 | Process list, restarts, memory, logs |
| PostgreSQL, MongoDB, Redis | Status, connections, size, slow log |
| UFW firewall | Rules, add and remove, current status |
| Cron and timers | List, last run, next run |
| Certbot | Certificates, expiry dates, renewal status |

### 8.3 Logs

A unified log viewer is likely the feature users love most. It should support:

- Live follow mode
- Search and regex filtering
- Filtering by service, severity, and time range
- Download and copy
- Highlighting of errors and warnings

### 8.4 Alerts (later)

Notify the user by email, Telegram, or Slack when disk is almost full, CPU stays high, a service stops, or a certificate is about to expire.

---

## 9. Suggested Tech Stack

| Layer | Choice | Why |
|---|---|---|
| Backend API | NestJS (TypeScript) | Structured, great WebSocket gateways, matches existing skills |
| Frontend | React SPA or Next.js | Rich, interactive dashboards |
| Charts | Recharts, ECharts, or uPlot | uPlot is very fast for live streaming data |
| Real-time | WebSockets (Socket.IO or native) | Metrics and log streaming |
| Authentication | PAM bindings plus session cookies | Real system login |
| Local storage | SQLite | Zero setup, ideal for metric history and settings |
| Privileged helper | Small Node, Go, or Rust service on a Unix socket | Minimal and auditable |
| Docker integration | Dockerode | Mature library for the Docker API |
| Installer | Bash script plus systemd units | Familiar and portable |

---

## 10. Suggested Project Structure

```
panel/
├── apps/
│   ├── web/                 # React or Next.js dashboard
│   ├── api/                 # NestJS backend (unprivileged)
│   └── helper/              # Privileged helper (Unix socket)
├── packages/
│   ├── shared-types/        # Types shared between api, helper, and web
│   └── ui/                  # Reusable chart and log components
├── installer/
│   ├── install.sh
│   ├── uninstall.sh
│   └── systemd/             # Service unit files
├── docs/
└── package.json             # Monorepo (pnpm or Turborepo)
```

Inside `apps/api/src`:

```
auth/         # PAM login, sessions, 2FA
metrics/      # CPU, RAM, disk, network collectors and gateway
services/     # systemd service management
docker/       # Dockerode integration
logs/         # Journald and file log streaming
firewall/     # UFW management
audit/        # Action and login logging
```

---

## 11. Roadmap

Build in thin vertical slices so something usable exists early.

### Phase 1: Foundation
- Installer script that sets up a service and prints the URL, safe to run on a live server (additive-only, own port, dry-run, resource limits)
- HTTPS with a self-signed certificate
- PAM login and session handling
- Empty dashboard shell

### Phase 2: Monitoring
- Live CPU, RAM, disk, and network charts over WebSockets
- Process list
- System info (OS, kernel, uptime)

### Phase 3: Services and Docker
- List, start, stop, and restart systemd services
- Docker containers with live logs and controls

### Phase 4: Logs
- Unified log viewer with search, filters, and follow mode

### Phase 5: Tool pages
- Nginx, PM2, databases, firewall, cron, Certbot

### Phase 6: Hardening and polish
- 2FA, brute-force lockout, IP allowlist, audit log
- Metric history and alerts
- Update mechanism and signed releases

**Recommendation:** ship Phase 2 internally first, on your own servers, before building tool pages. Real use will show what the dashboard is missing.

---

## 12. Risks and Challenges

| Risk | Mitigation |
|---|---|
| The panel becomes a hacking target | Privilege separation, small allowlist, HTTPS, 2FA, rate limiting, open source the core |
| Supporting many Linux distributions | Start with Ubuntu and Debian only |
| Panel consumes too many resources on small VPSs | Sample sparingly, keep history small, consider a compiled agent later |
| Users expose it on plain HTTP | Refuse to start without TLS, or loudly warn |
| Breaking changes during updates | Versioned releases, rollback support |
| Install disrupts a live production server | Additive-only installer, own port, graceful Nginx reload, no Docker daemon changes, resource limits, dry-run mode (see section 7.4) |
| Competing with established panels | Focus on design quality, Docker-first workflows, and simplicity |

---

## 13. Open Questions to Decide

1. **Product name and path.** What will the product and its URL path be called?
2. **Open source or commercial?** Open core with paid features is a common model for tools like this.
3. **Single binary or Node service** for the first release?
4. **Root login allowed or discouraged** by default?
5. **Port and path scheme.** A dedicated port (for example 8443) is simpler and safer than sharing port 80 or 443 with the user's own sites.
6. **Single server or multi-server** in the long term? Designing the data model with this in mind early avoids a painful rewrite.
7. **Business model.** Free for one server and paid for teams, hosting-provider licensing, or something else.

---

## 14. Summary

The idea is technically sound and well within reach. The technology to read system data, stream it live, and authenticate against the operating system already exists and is widely used. The real work is not in showing charts but in building something users **trust** with root-level access, and in making the experience clearly nicer than the tools that already exist.

A second differentiator is installing safely on a server that is already running production workloads, with no reboot and no downtime, something most existing panels do not offer.

Start small: installer, login, live metrics. Prove that foundation works on your own servers, then layer on tool pages, logs, and hardening.
