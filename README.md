# Panel

A self-hosted control panel for a single Linux server. Install it with one command on a fresh VPS **or on a server that is already in production**, then set the server up, deploy apps, and monitor everything from the browser.

> Status: early development (v0.6). Phases 1 to 4 are released, and most of Phase 5. Phases 3 and 4 pass their tests in containers in CI; their hand test on a real fresh VPS is still to do. Next: Phase 6 (2FA, alerts, history, a code editor in the browser), then Phase 7 (databases). Checklist: [TODO.md](TODO.md).

## What it does

- **Monitoring:** CPU, memory, swap, disk, load, network and disk I/O, live and over 1, 6 or 24 hours.
- **Server setup:** guided recipes for the admin user, SSH keys, firewall, Docker, packages and essential tools. Each one previews every change before it runs, and most can be undone. A server with only root starts in a first-login setup mode.
- **Sites:** Nginx sites with HTTPS from Let's Encrypt, extra domains and `www` on one certificate, and adopting sites you already had.
- **Apps:** deploy from Git with PM2 or Docker Compose: deploy keys, a `.env` editor, redeploys, rollback of a failed deploy, a webhook, and logs.
- **Services, Docker and logs:** start, stop and restart systemd services and containers. Containers show live usage and logs, next to their images, volumes and networks. The Logs page has the journal, log files, scheduled jobs, per-site Nginx logs and firewall rules.
- **Tools:** one screen per command-line tool (vim, neovim, tmux, git and more), with their config files editable from the browser.
- **Updates:** from the browser (Settings → Updates) or `panelctl update`. Releases are signed, and a failed update rolls back by itself.

Every screen has a short "Need help?" guide with the exact commands involved.

## Install

On Ubuntu 22.04/24.04 or Debian 12/13 (amd64 or arm64), as root:

```bash
curl -fsSL https://github.com/amnesia2k/panel/releases/latest/download/install.sh -o install.sh
sudo bash install.sh --dry-run   # what it would do; changes nothing
sudo bash install.sh
```

It only adds its own files, user, two services and (if UFW is active) one firewall rule. Afterwards: `sudo panelctl status`, `sudo panelctl update` (or Settings → Updates in the panel), `sudo panelctl repair`, `sudo panelctl uninstall`.

Options: `--port 9443` (default 8443), `--path /p-mypanel` (default: a random `/p-` plus 6 hex characters; lowercase letters, digits and dashes only). Run `sudo bash install.sh --help` for the rest.

### After installing

The installer ends by printing everything you need. To see the URL again: `sudo panelctl url`. Every command and option: [docs/commands.md](docs/commands.md).

- **URL:** `https://<server-ip>:8443/p-xxxxxx/`. The random path keeps port scanners off the login page.
- **Certificate:** self-signed, so the browser warns. Compare the SHA-256 fingerprint the installer printed with the one the browser shows.
- **First login:** paste the claim token the installer printed. Lost it? `sudo panelctl reset-token`.
- **Who can log in:** a server account with a password (PAM, not SSH keys; set one with `sudo passwd <user>` if you only use keys). Members of `sudo` get the admin role. Root may log in too (it claims a fresh install with the claim token); Settings › Access, or `sudo panelctl allow-root off`, turns that off once another admin can log in. Why: [SECURITY.md › Root login](SECURITY.md#root-login).
- **Firewall:** the installer opens the port only when UFW is active. A cloud provider's firewall (Hetzner, DigitalOcean, AWS…) you open yourself, or skip it with an SSH tunnel, which exposes nothing:

  ```bash
  ssh -L 8443:127.0.0.1:8443 <user>@<server-ip>
  # then open https://127.0.0.1:8443/p-xxxxxx/ on your own computer
  ```

- **Plan and design:** [PLAN.md](PLAN.md), and after v1: [PLAN-V2.md](PLAN-V2.md)
- **Implementation checklist:** [TODO.md](TODO.md)
- **Original concept:** [docs/original-design.md](docs/original-design.md)

## From a fresh server to a live site

```mermaid
flowchart TD
    A["Run install.sh as root<br>(--dry-run first: changes nothing)"] --> B["Open the URL it prints<br>check the certificate fingerprint"]
    B --> C{"Server has an admin<br>account with a password?"}
    C -- "No, only root" --> D["Setup mode: log in as root<br>with the claim token"]
    D --> E["Server setup › Admin user<br>root is logged out for good"]
    E --> F
    C -- Yes --> F["Log in with your account<br>(claim token on first login)"]
    F --> G["Server setup recipes<br>SSH keys, firewall, Docker, packages, tools"]
    G --> H["Apps: connect a Git repo<br>deploy key, .env, PM2 or Compose"]
    H --> I["Sites: a domain in front of the app<br>Nginx + HTTPS from Let's Encrypt"]
    I --> J["Live at https://app.example.com"]
    J --> K["Day to day: Dashboard, Services,<br>Docker, Logs, Settings › Updates"]
```

## Architecture in one picture

```mermaid
flowchart LR
    Browser["Browser"] -- "HTTPS + WebSocket<br>random base path" --> API
    subgraph Server["Your server"]
        API["panel-api<br>NestJS on Node<br>user 'panel', unprivileged"]
        DB[("SQLite<br>/var/lib/panel/api")]
        Helper["panel-helper<br>Go, root<br>small and audited"]
        OS["systemd · apt · Nginx · Docker<br>UFW · PAM · files"]
        API --- DB
        API -- "JSON-RPC over /run/panel/helper.sock<br>SO_PEERCRED: only 'panel' may connect" --> Helper
        Helper -- "only the methods declared<br>in the protocol schema" --> OS
    end
```

The web layer never runs commands or touches root-owned files itself. Everything privileged goes through a fixed list of helper methods defined in [`packages/protocol/schema`](packages/protocol/schema).

### How a setup recipe changes the server

```mermaid
flowchart TD
    A["Pick a recipe, fill its form"] --> B["Helper plans it from the server's real state<br>nothing changes yet"]
    B --> C["Preview: packages, files with diffs,<br>commands, services"]
    C --> D{"Confirm?"}
    D -- No --> X["Nothing changed"]
    D -- Yes --> E["Each step: written to the journal first,<br>replaced files backed up"]
    E --> F{"Step OK?"}
    F -- Yes --> G{"More steps?"}
    G -- Yes --> E
    G -- No --> H["Done: job page with every step's output"]
    F -- No --> I["Stopped: the job shows what failed"]
    H --> U["Undo from the job page, where possible"]
    I --> U
```

### How an update works

```mermaid
flowchart TD
    A["Settings › Updates or panelctl update"] --> B["Download the release and SHA256SUMS"]
    B --> C{"Ed25519 signature and<br>checksum valid?"}
    C -- No --> X["Refused: nothing installed"]
    C -- Yes --> D["Back up the database"]
    D --> E["Install into a new release folder"]
    E --> F["Switch /opt/panel/current, restart"]
    F --> G{"Health check passes?"}
    G -- Yes --> H["Running the new version<br>previous one kept for rollback"]
    G -- No --> R["Roll back: previous release<br>and database restored"]
```

## Repository layout

| Path | What it is |
|---|---|
| `apps/web` | React + Vite single-page app |
| `apps/api` | NestJS (Fastify) API, serves the SPA and talks to the helper |
| `apps/helper` | Go root helper: RPC server, exec wrapper, operations |
| `packages/protocol` | RPC schema (source of truth) and generated TS + Go types |
| `installer` | `install.sh`, `panelctl`, systemd units, the release build (`release/`) and the container tests (`test/`) |
| `dev` | Development config and a Linux dev container ([dev/README.md](dev/README.md)) |
| `docs` | Every command in one place ([docs/commands.md](docs/commands.md)) and design documents |

## Development

Requirements: [bun](https://bun.sh) 1.3+, Node 22+ (the API runs on Node), Go 1.25+, Docker (for the Linux dev container).

```bash
bun install
bun run dev       # web on http://localhost:5173/panel/, API on :8443
```

Code conventions: [AGENTS.md](AGENTS.md), then [CODEBASE.md](CODEBASE.md). Endpoints: [ENDPOINTS.md](ENDPOINTS.md).

On Windows or macOS the helper cannot run locally (it needs Linux and root), so the dashboard shows it as "Not connected". To run the full stack, helper included, use the dev container:

```bash
docker compose -f dev/compose.yaml up --build
# open http://127.0.0.1:8443/panel/ and log in as alice (admin) or bob (viewer); passwords in dev/entrypoint.sh
```

Other commands:

| Command | Does |
|---|---|
| `bun run build` | Builds every package. On Linux (with `libpam0g-dev`) it also builds the helper for the host architecture; elsewhere it only compile-checks the helper |
| `bun run test` | API (Jest), web (Vitest) and helper (`go test`) tests |
| `bun run type-check` | TypeScript checks and `go vet` |
| `bun run lint` | ESLint for the API and web; `go vet` + gofmt for the helper |
| `bun run gen` | Regenerates TS and Go types after editing `packages/protocol/schema` |

The design system is at `/panel/dev/components` in development (never in a production build unless `VITE_SHOW_DEV_ROUTES=1`).

## Releasing

Push a tag (`git tag v0.2.0 && git push origin v0.2.0`; `v0.2.0-rc.1` makes a pre-release). [`release.yml`](.github/workflows/release.yml) builds both architectures, runs the install test on the tarball, signs `SHA256SUMS` with the `PANEL_SIGNING_KEY` secret, checks the signature against the public key in `install.sh`, and publishes the GitHub Release. Installed panels pick it up with `panelctl update`.

The signing key exists only in that secret. If it is ever lost or leaked: generate a new pair (`openssl genpkey -algorithm ed25519`), replace the secret and the public key in `install.sh`, and tell existing installs to update with the new `install.sh` (the old one won't trust the new key).

## Building and testing a release locally

```bash
bun installer/release/build.mjs 0.1.0 amd64   # → dist/release/0.1.0/ (tarball + SHA256SUMS)
sh installer/test/run-install-test.sh dist/release/0.1.0/panel-0.1.0-linux-amd64.tar.gz
```

The release is built in Docker on Ubuntu 22.04 (so the helper runs on glibc 2.35 and newer) and carries its own Node runtime. Set `PANEL_SIGNING_KEY` to an Ed25519 PEM to sign `SHA256SUMS`.

Every test takes the release tarball and runs on a systemd container that already has production-like workloads (Nginx with a site, Redis, an app, an active UFW):

| Test | Checks |
|---|---|
| `run-install-test.sh` | Zero disruption: install, log in, upgrade, roll back a broken upgrade, repair and uninstall change nothing that isn't the panel's |
| `run-setup-test.sh` | A root-only server in setup mode: create the admin, apply every recipe through the API, undo two |
| `run-apps-test.sh` | A PM2 app and a Compose app deployed from a local Git server: redeploy, rollback, `.env`, webhook, logs, delete |
| `run-sites-test.sh` | HTTPS sites with certificates from Pebble (Let's Encrypt's test server), redirects, renewal, adopting an existing site |
| `run-docker-switch-test.sh` | Swapping the distribution's `docker.io` for Docker's own packages with a container still intact |
| `run-update-test.sh` | The browser's Update button against a local signed release server, and a broken update rolling back |

Most take `BASE=ubuntu:24.04` (or another supported image). CI runs all of them on every pull request, so locally you only run the ones whose code you changed.

On a server, `install.sh --dry-run` prints the checks and the plan without changing anything; `panelctl uninstall` undoes exactly what the installer recorded in `/var/lib/panel/install-manifest`.

## Adding a helper method

1. Add the params/result types to `packages/protocol/schema/rpc.schema.json` and the method to `schema/methods.json` (with its role and whether it is destructive).
2. Run `bun run gen`.
3. Implement it in `apps/helper/internal/ops/...` and register it with `rpc.Register`. The helper refuses to start if a declared method has no handler.
4. Call it from the API through the injected `HELPER_RPC` service (`helper.call("your.method", params)`), which is fully typed.

## Security

See [SECURITY.md](SECURITY.md).

## Licence

[AGPL-3.0-only](LICENSE).
