# Security review scope

For whoever reviews Panel's security: an audit firm, a funded audit (NLnet /
NGI Zero, OSTIF), or a researcher. It says what Panel is, where the trust
boundaries are, what an attacker could gain, and where to look first. The
design rules Panel holds itself to are in [SECURITY.md](../SECURITY.md).

## What Panel is

A self-hosted control panel for one Linux server (Ubuntu 22.04/24.04, Debian
12/13; amd64 and arm64). It installs on a fresh or already-in-use server,
monitors it, and sets things up: users, firewall, packages, Nginx sites with
Let's Encrypt, app deploys from Git (PM2 or Docker Compose), databases, alerts.
It is open source (this repository), installed by a single `install.sh`, and
updates itself from signed GitHub releases.

## Components and trust boundaries

```
 Browser ──HTTPS──▶ panel-api (Node 22, NestJS, user "panel", unprivileged)
                      │  SQLite: sessions, metrics, alerts
                      │  JSON-RPC over a Unix socket, one call at a time
                      ▼
                    panel-helper (Go, root, systemd-sandboxed)
                      │  fixed method list; every mutation audited
                      ├─▶ systemd-run transient units (apt, systemctl, ...)
                      └─▶ runuser / systemd-run --uid (work as a person)
```

| Boundary | What protects it | Code |
|---|---|---|
| Internet → API | HTTPS only, optional IP allowlist (checked before routing), session cookie after PAM login, CSRF token, optional TOTP second step, login backoff, XSS pipe that rejects markup, DTOs that reject unknown fields | `apps/api/src/config/`, `apps/api/src/app/auth/`, `apps/api/src/common/` |
| API → helper | Unix socket `/run/panel/helper.sock` (mode 0750, group `panel`); the helper accepts only peers whose uid is `panel` (SO_PEERCRED); each call carries a session ticket the helper issued at login and checks role and re-auth time itself, so a compromised API can't act as an admin without a live admin session | `apps/helper/internal/rpc/`, `apps/helper/internal/auth/` |
| Helper → system | Methods declared in `packages/protocol/schema/methods.json` (74: 5 public, 25 viewer, 44 admin; 16 need the password within 5 minutes); strict decoding; programs only through `internal/execx` (absolute paths, no shell, clean env, timeouts); recipes are data compiled in; system changes run in transient units | `apps/helper/internal/`, `apps/helper/internal/recipes/` |
| Helper → a person's files | Work done *as* the account or folder owner, never root: tool configs, the code editor's saves, git, Node/PM2, language servers. File access beneath a folder uses `openat2(RESOLVE_BENEATH)` | `internal/beneath/`, `internal/ops/files/`, `internal/ops/tools/config.go`, `internal/ops/lsp/` |
| Install / update | `install.sh` records every change in a manifest before making it; the uninstaller removes only allowlisted paths; releases are tarballs whose `SHA256SUMS` is signed with Ed25519 (key in a GitHub Actions secret, public key built into `install.sh`); updates back up the database, health-check and roll back | `installer/`, `.github/workflows/release.yml` |

The five public methods (no session needed): `system.ping`, `auth.status`,
`auth.login`, `apps.webhook` (HMAC-checked deploy hook), `alerts.facts`
(read-only: failed unit names, stopped containers, the panel's own sites and
certificate dates, for the API's alert checker).

## What an attacker wants

1. **Root on the server** from the internet, a viewer account, or a local
   unprivileged user (including a deployed app's account).
2. **Admin in the panel** without the password, the second factor, or from
   outside the IP allowlist.
3. **Acting as another person**: reading or writing their files, running
   code as them (the editor, config editor, language servers, git).
4. **Secrets**: passwords, `.env` files, database passwords, alert channel
   tokens, TOTP secrets and recovery codes, the claim token.
5. **The supply chain**: a release that installs without a valid signature,
   or a download whose checksum isn't checked.

## Where to look first

In rough order of risk:

1. **The helper's RPC entry and auth** (`internal/rpc/server.go`,
   `peercred_linux.go`, `internal/auth/`): ticket handling, role and re-auth
   checks, the public methods, setup mode (root may log in once with the
   claim token), session revocation, TOTP verification and single use.
2. **Recipe planning and applying** (`internal/recipes/`): input validation
   (`inputs.go`), what each step kind may touch (`primitives.go`, `apply.go`),
   undo (`Revert`), and the lockout guards (firewall, root SSH; the SSH port move was removed).
   Recipes take user input and turn it into files and commands as root.
3. **File operations beneath a folder** (`internal/beneath/`,
   `internal/ops/files/edit.go`, `git.go`): symlink and `..` escapes, races
   between check and use, ownership of new files, the backup copies.
4. **Running as a user** (`RunAsUser` in `internal/recipes/probe_system.go`,
   `internal/ops/tools/config.go`, `internal/ops/lsp/`): that the account is
   a person, not root or a system account; environment and argument handling;
   the LSP message filter that refuses paths outside the folder.
5. **Config and secrets** (`internal/ops/access/` rewrites the IP allowlist
   in `/etc/panel/config.toml`; `apps.envGet/envSet`; alert channels in the
   API's SQLite): that values never reach logs, errors or the audit log.
6. **The installer and updates** (`installer/install.sh`, `panelctl`,
   `internal/ops/update/`): signature verification, the manifest and
   uninstall allowlist, behaviour on a server already in use.
7. **The API's input handling** (`apps/api/src/common/pipes/xss.pipe.ts`
   and its exempt fields, DTOs, `ip-allowlist.ts`, the live WebSocket and
   the editor LSP socket, body limits).

## Already in place

- CI: unit tests for all three apps, `gosec` and `staticcheck` on the helper,
  CodeQL (Go and TypeScript, security-extended queries), container install
  tests on Ubuntu 22.04/24.04 and Debian 12/13 (install, setup recipes, sites,
  apps, update and rollback, a zero-disruption test on a server in use).
- The helper's systemd unit: `ProtectSystem=yes`, `PrivateTmp`,
  `NoNewPrivileges`, `UMask=0077`, kernel and cgroup protections
  (`installer/systemd/panel-helper.service`).
- An audit log written by the helper as root (`/var/lib/panel/audit.log`,
  0600), so the API can't erase it.

## Not in scope

Software Panel installs (Nginx, PostgreSQL, Docker, ...), the user's own apps,
and what root over SSH can already do. Phase 7 (database viewer and editor)
isn't built yet.

## Practical notes for reviewers

- Build and run everything with `docker compose -f dev/compose.yaml up --build`
  (API, web and helper together), or install a release on a throwaway VM:
  `curl -fsSLO https://github.com/amnesia2k/panel/releases/latest/download/install.sh && sudo bash install.sh`.
- The protocol (`packages/protocol/schema/`) is the full list of what the API
  can ask the helper to do; the generated Go types are what the helper
  decodes into.
- [ENDPOINTS.md](../ENDPOINTS.md) lists every API route; [PLAN.md](../PLAN.md)
  explains the design decisions.
