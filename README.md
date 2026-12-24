# Panel

A self-hosted control panel for a single Linux server. Install it with one command on a fresh VPS **or on a server that is already in production**, then set the server up, deploy apps, and monitor everything from the browser.

> Status: early development. Released: install, log in, update, uninstall and monitoring (Phases 1 and 2), guided server setup (Phase 3: recipes with a preview of every change, undo, and a first-login setup mode for servers with only root), and Sites and apps (Phase 4: Nginx sites with HTTPS, and app deploys from Git with PM2 or Compose). Phase 4 is tested in containers in CI; its hand test on a fresh VPS is still to do.

## Install

On Ubuntu 22.04/24.04 or Debian 12/13 (amd64 or arm64), as root:

```bash
curl -fsSL https://github.com/amnesia2k/panel/releases/latest/download/install.sh -o install.sh
sudo bash install.sh --dry-run   # what it would do; changes nothing
sudo bash install.sh
```

It only adds its own files, user, two services and (if UFW is active) one firewall rule. Afterwards: `sudo panelctl status`, `sudo panelctl update`, `sudo panelctl repair`, `sudo panelctl uninstall`.

Options: `--port 9443` (default 8443), `--path /p-mypanel` (default: a random `/p-` plus 6 hex characters; lowercase letters, digits and dashes only). Run `sudo bash install.sh --help` for the rest.

### After installing

The installer ends by printing everything you need. To see the URL again: `sudo panelctl url`. Every command and option: [docs/commands.md](docs/commands.md).

- **URL:** `https://<server-ip>:8443/p-xxxxxx/`. The random path keeps port scanners off the login page.
- **Certificate:** self-signed, so the browser warns. Compare the SHA-256 fingerprint the installer printed with the one the browser shows.
- **First login:** paste the claim token the installer printed. Lost it? `sudo panelctl reset-token`.
- **Who can log in:** a server account with a password (PAM, not SSH keys; set one with `sudo passwd <user>` if you only use keys). Members of `sudo` get the admin role. Root may log in only to claim a fresh install; `sudo panelctl allow-root on` changes that. Why: [SECURITY.md › Root login](SECURITY.md#root-login).
- **Firewall:** the installer opens the port only when UFW is active. A cloud provider's firewall (Hetzner, DigitalOcean, AWS…) you open yourself, or skip it with an SSH tunnel, which exposes nothing:

  ```bash
  ssh -L 8443:127.0.0.1:8443 <user>@<server-ip>
  # then open https://127.0.0.1:8443/p-xxxxxx/ on your own computer
  ```

- **Plan and design:** [PLAN.md](PLAN.md)
- **Implementation checklist:** [TODO.md](TODO.md)
- **Original concept:** [docs/original-design.md](docs/original-design.md)

## Architecture in one picture

```
Browser ──HTTPS──▶ panel-api (NestJS on Node, user "panel", unprivileged)
                      │ JSON-RPC over /run/panel/helper.sock
                      │ (SO_PEERCRED: only the panel user may connect)
                      ▼
                  panel-helper (Go, root, small and audited)
```

The web layer never runs commands or touches root-owned files itself. Everything privileged goes through a fixed list of helper methods defined in [`packages/protocol/schema`](packages/protocol/schema).

## Repository layout

| Path | What it is |
|---|---|
| `apps/web` | React + Vite single-page app |
| `apps/api` | NestJS (Fastify) API, serves the SPA and talks to the helper |
| `apps/helper` | Go root helper: RPC server, exec wrapper, operations |
| `packages/protocol` | RPC schema (source of truth) and generated TS + Go types |
| `installer` | Install / uninstall scripts and systemd units (Phase 1) |
| `dev` | Development config and a Linux dev container |
| `docs` | Design documents |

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
# open http://127.0.0.1:8443/panel/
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

The release is built in Docker on Ubuntu 22.04 (so the helper runs on glibc 2.35 and newer) and carries its own Node runtime. Set `PANEL_SIGNING_KEY` to an Ed25519 PEM to sign `SHA256SUMS`. The install test boots a systemd Debian 12 container that already runs Nginx, Redis, an app and an active UFW, then checks that installing, logging in and uninstalling leave everything that isn't the panel's untouched.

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
