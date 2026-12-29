# Commands

Everything you can run to install, manage and troubleshoot Panel, in one
place. Run these on the server, over SSH. `install.sh --help` and
`panelctl help` print the short versions.

## Install

```bash
curl -fsSL https://github.com/amnesia2k/panel/releases/latest/download/install.sh -o install.sh
sudo bash install.sh --dry-run   # checks and plan only; changes nothing
sudo bash install.sh
```

| Option | What it does |
|---|---|
| `--dry-run` | Run the checks and print the plan; change nothing |
| `--yes` | Don't ask for confirmation |
| `--port N` | Port for the panel (default 8443, must be 1024 or higher) |
| `--path /p-xxxx` | Base path in the URL (default: random, like `/p-7f3a9c`; lowercase letters, digits and dashes) |
| `--version V` | Install this release instead of the newest |
| `--tarball FILE` | Install from a release file on disk instead of downloading |
| `--sha256 HEX` | Expected SHA-256 of `--tarball` (otherwise `SHA256SUMS` and its signature next to it are checked) |
| `--release-url URL` | Where releases are published (GitHub Releases layout) |
| `--repair` | On an installed server: restore the panel's own files, permissions and services |
| `--allow-apt` | Allow installing missing basics (openssl, curl) with apt. Never upgrades anything |
| `--force-os` | Install on an untested OS (not supported) |

Running `install.sh` again on a server that has Panel **upgrades** it (same
as `panelctl update`). You never need to uninstall to upgrade.

## panelctl

| Command | What it does |
|---|---|
| `sudo panelctl status` | Services with their memory, version, whether it's claimed (and in setup mode), URL, and disk used by releases and data |
| `sudo panelctl url` | The panel's URL again |
| `sudo panelctl doctor` | Health checks, with a hint for each failure (services, socket, certificate expiry, claim) |
| `sudo panelctl reset-token` | New claim token; the next login must use it (re-opens first login) |
| `sudo panelctl allow-root on` / `off` | Let root log in to the panel, or stop it (the way back in when Settings › Access turned it off). Restarts the panel, which logs everyone out; recorded in the audit log |
| `sudo panelctl update` | Upgrade to the newest signed release. Backs up the database first and rolls back by itself if the new version doesn't come up. Takes `--version V`, `--yes`, `--dry-run`. The same update runs from the browser under Settings → Updates (admins, password asked again) |
| `sudo panelctl repair` | Restore the panel's files and services from the installed release. Takes `--yes` |
| `sudo panelctl uninstall` | Remove exactly what the installer added. `--keep-data` keeps the config, database and certificate; `--yes` skips the question |

## Logging in

- The URL is `https://<server-ip>:<port>/<base-path>/`; `sudo panelctl url` shows it.
- The first login needs the claim token the installer printed. Lost it? `sudo panelctl reset-token`.
- You log in with a server account that has a **password** (PAM). SSH keys
  don't work for the web login.
- Members of `sudo`, `admin` or `wheel` are admins. Other accounts with a
  password log in as viewers (read-only).
- Root can't log in. The exception is **setup mode**, on a server whose only
  admin is root: log in as root with the claim token, open Server setup >
  Admin user, and create your account. Root is then logged out for good and
  you log in as that account. Why: see
  [SECURITY.md › Root login](../SECURITY.md#root-login).

Or make an admin account over SSH (as root):

```bash
adduser <name>             # asks for a password
usermod -aG sudo <name>    # admin in the panel (use wheel on RHEL-style systems)
passwd <name>              # set or change the password of an existing account
```

Open the panel without opening its port to the internet (SSH tunnel, from your
own computer):

```bash
ssh -L 8443:127.0.0.1:8443 <user>@<server-ip>
# then open https://127.0.0.1:8443/<base-path>/
```

## Configuration

`/etc/panel/config.toml`. After editing it:
`sudo systemctl restart panel-helper panel-api` (everyone is logged out).

| Setting | Meaning |
|---|---|
| `[server] port`, `base_path` | Where the panel listens and its URL path. The Firewall recipe always lets this port in |
| `[auth] allow_root` | Root may log in to the panel. `true` by default (the installer writes it; installs from before Phase 8.2 keep the `false` theirs wrote). Settings › Access and `panelctl allow-root on\|off` change it. Off: root only in setup mode. The panel only: SSH root login is `PermitRootLogin` |
| `[auth] admin_groups` | Groups whose members are admins |
| `[access] ip_allowlist` | Only these IPs/CIDRs reach the panel at all, e.g. `["203.0.113.7", "10.0.0.0/8"]` |
| `[server] trust_proxy` | Only when the panel sits behind a proxy such as Nginx: which proxy addresses to trust for the client's IP. Never set it otherwise |
| `[updates] check` | Ask GitHub once a day whether a newer release exists (default `true`). Set `false` on servers that mustn't call out; updating by hand still works |
| `[files] upload_max_mb` | The biggest file one upload in Files may be, in MB (default `1024`, at most `102400`). Use `scp` or `rsync` for bigger |
| `[files] upload_keep_free_mb` | Free disk space an upload must leave, in MB (default `1024`), so an upload never fills the disk your apps write to |
| `[updates] latest_url`, `release_url`, `release_pubkey` | Another release server instead of GitHub (a mirror, or the update test). All three or none; `https://` only |

## Logs and troubleshooting

```bash
sudo panelctl doctor                              # start here
sudo systemctl status panel-api panel-helper      # are both running?
sudo journalctl -u panel-api -u panel-helper -n 100 --no-pager
sudo journalctl -u panel-api -f                   # follow live
sudo cat /var/lib/panel/audit.log                 # every change the panel and panelctl made
sudo cat /var/lib/panel/journal.jsonl             # every setup recipe applied: steps, undo actions, result
```

| Problem | Try |
|---|---|
| Browser can't connect | Open the port in your cloud provider's firewall, or use the SSH tunnel above |
| "Root login to the panel is turned off" | Log in as a sudo user, or `sudo panelctl allow-root on` |
| Lost the claim token | `sudo panelctl reset-token` |
| Charts say "Reconnecting" | Something between you and the server blocks WebSockets; numbers still update every 10 s |
| An upgrade failed | It rolled back by itself; Settings → Updates shows why, or see `journalctl -u panel-api -u panel-helper` |
| A deploy or recipe failed | Its job page shows each step's output; the full log is in `/var/lib/panel/job-logs/` |
| Files or services damaged | `sudo panelctl repair` |

## Where things live

| Path | What |
|---|---|
| `/opt/panel/releases/<version>` | Installed releases (`/opt/panel/current` points at the running one; the previous one is kept for rollback) |
| `/etc/panel/config.toml` | Configuration |
| `/etc/panel/tls/` | The panel's certificate and key |
| `/var/lib/panel/` | Claim token, audit log, change journal (`journal.jsonl`), install manifest, upgrade backups (`backups/`) |
| `/var/lib/panel/api/` | The API's SQLite database (login sessions, metrics history) |
| `/var/lib/panel/job-backups/<job>/` | Copies of files a setup recipe replaced, one folder per job (kept across updates) |
| `/var/lib/panel/job-logs/` | The full output of every job (recipes, deploys), kept across restarts |
| `/var/lib/panel/env-backups/` | Previous versions of apps' `.env` files (root-only) |
| `/var/lib/panel/tool-config-backups/` | Previous versions of tool config files saved from the panel (last 10 each, root-only) |
| `/var/lib/panel/apps/` | Each app's webhook secret (root-only) |
| `/var/lib/panel/updates/` | Releases downloaded by the browser's Update button |
| `/usr/local/bin/panelctl` | This CLI |

## Development and releases

| Command | What it does |
|---|---|
| `bun install` | Install dependencies |
| `bun run dev` | API and web in watch mode |
| `bun run lint` / `bun run build` / `bun run test` | Checks to run before every commit (`build` is the type check) |
| `bun run gen` | Regenerate TS and Go types after editing the protocol schema |
| `docker compose -f dev/compose.yaml up --build` | Full stack with the real helper (dev accounts: `alice` admin, `bob` viewer) |
| `sh dev/smoke-auth.sh` | Login flow check against the dev container |
| `bun installer/release/build.mjs <version> [amd64\|arm64]` | Build a release tarball locally |
| `sh installer/test/run-install-test.sh <tarball>` | Install test against a tarball (zero disruption) |
| `sh installer/test/run-{setup,apps,sites,docker-switch,update}-test.sh <tarball>` | Recipes, app deploys, HTTPS sites, the Docker switch and browser updates in a systemd container (`BASE=ubuntu:24.04` picks the image). CI runs all of them; locally run the ones your change touches |
| `git tag vX.Y.Z && git push origin vX.Y.Z` | Publish a release: CI builds, tests, signs and publishes it (`vX.Y.Z-rc.1` makes a pre-release) |
