# Endpoints

Every route sits under the install's base path (random per install, `/panel`
in development) and URI version: `<base>/api/v1/...`.

Responses use the standard envelope `{ status, message, data, _links }`;
errors are `{ status: "error", message, data: { statusCode, code, timestamp, path, details? } }`.
Unknown `<base>/api/*` paths return 404 with `code` 3001.

## Auth model

- Every route needs a session unless marked **public** below. The session is
  an `HttpOnly; SameSite=Strict` cookie (`__Host-panel_session` over HTTPS,
  `panel_session` in plain-HTTP development): 30 min idle, 12 h absolute.
- Every `POST`/`PUT`/`PATCH`/`DELETE` with a session must send
  `X-CSRF-Token: <csrfToken>` (from login or `GET /auth/session`). Any
  state-changing request with a foreign `Origin` is rejected (1008).
- `access.ip_allowlist`, when set, is checked before routing (403, 1009).
  Settings › Access changes it at run time (`PUT /access/allowlist`).

| Code | Meaning | Client should |
|---|---|---|
| 1001 | Not logged in / session ended | Go to the login page |
| 1002 | Wrong username or password | Show the message |
| 1004 | Role too low, or a setup-mode root session tried something other than creating the admin account | Hide the action |
| 1005 | Panel not claimed yet | Show the claim-token field |
| 1006 | Destructive action needs a fresh password | `POST /auth/reauth`, then retry |
| 1007 | This account may not log in: root while `allow_root` is off (Settings › Access) and the server isn't in setup mode. The message names the way back, `sudo panelctl allow-root on` | Show the message |
| 1008 | CSRF token missing/wrong or cross-site request | Reload the session |
| 1009 | IP not in the allowlist | Show the message |
| 1010 | The password was right and the account has two-step login; or the code sent was wrong (the message says which) | Show the code field, send the login again with `totpCode` |
| 3001 | No such recipe or job (404) | Show the message |
| 3003 | Conflicts with the server's state: another job is running, the server changed since the plan, nothing is left to do, the recipe is blocked, or a job can't be undone (409) | Show the message and plan again |
| 9001 | Too many attempts (`details.retryAfterSeconds`) | Wait, then retry |
| 4003 | The root helper isn't running (503) | Show "helper offline" |

## Routes

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/health` | public, no envelope | | `{ status: "ok" \| "degraded", version, helper: { reachable, version?, uptimeSeconds? } }`. `version` comes from the release's `VERSION` file (`PANEL_VERSION` overrides it; `dev` from a checkout) |
| GET | `/api/v1/liveness` | public, no envelope | | `{ status: "ok" }` |
| GET | `/api/v1/auth/status` | public | | `{ claimed, setupMode }` |
| POST | `/api/v1/auth/login` | public (Origin checked) | `{ username, password, claimToken?, totpCode? }` (`totpCode`: the app's 6 digits or a recovery code; a wrong one counts as a failed login) | `{ user, role, expiresAt, csrfToken, setupOnly }` and sets the session cookie |
| GET | `/api/v1/auth/session` | session | | `{ user, role, expiresAt, csrfToken, setupOnly, lastAuthAt }` |

**Setup mode.** The installer turns it on when the server has no account
besides root in an admin group (`sudo`, `admin`, `wheel`) that has a
password (Ubuntu's key-only `ubuntu` account can't log in to the panel, so it
doesn't count): a fresh VPS.
While it is on, root may log in, always with the claim token (kept until
setup mode ends, so a closed tab can come back), and the session has
`setupOnly: true`: it can read the panel and plan anything, but only apply
the `admin-user` recipe (anything else is 403, 1004). Setup mode ends, for
good, when that recipe's job succeeds or any other admin logs in: the claim
token is deleted and every setup-only session is logged out (its next
request gets 401, 1001). Outside setup mode root can't log in unless
`allow_root` is on. It is on by default (Phase 8.2): the installer writes
`allow_root = true`, and the API and helper default to true when the key is
missing. Installs from before kept the `false` their installer wrote; updates
never change it. Setup mode's limits only apply while it is off: with root
allowed, root's login is a normal admin session.
| POST | `/api/v1/auth/logout` | session + CSRF | `{}` | `null`, clears the cookie |
| POST | `/api/v1/auth/reauth` | session + CSRF | `{ password }` | `{ reauthenticatedAt }` |

### Your account, sessions, access and the audit log

Settings (Phase 6). Passwords are changed by the helper with `chpasswd`
(stdin, in a transient unit), for people's accounts only (UID 1000-59999;
root and service accounts refused), 10-128 characters with no control
characters; the account's other panel sessions are logged out. Two-step
login is RFC 6238 (SHA-1, 6 digits, 30 s, one step either side, each code
once); the secret and the hashes of ten one-time recovery codes are kept by
the helper in `/var/lib/panel/totp/<user>.json` (root-only).
`access.ip_allowlist` is rewritten in `/etc/panel/config.toml` by the helper
(only that key, comments kept, parsed back before the file is replaced), then
swapped in the API's memory: no restart. A list that leaves out the
caller's own address is refused, here and in the helper. `auth.allow_root`
(root login to the panel) is rewritten the same way (`access.rootLogin`),
swapped live in the helper's login check and the API's copy. Turning it off
is refused (409, 3003) unless another admin can log in to the panel (in an
admin group, with a usable password in `/etc/shadow`), and it ends root's
open panel sessions, helper tickets and stored rows. The audit log is
the helper's JSON-lines file `/var/lib/panel/audit.log`; one listing reads
its newest 8 MB.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| POST | `/api/v1/account/password` | session + CSRF | `{ currentPassword, newPassword }` | `{ changed, loggedOut }`. A wrong current password is 400 (2001; not 401, which would read as logged out) and counts against the login backoff |
| POST | `/api/v1/account/password/reset` | admin + CSRF + password within 5 min (1006) | `{ user, newPassword }` | `{ changed, loggedOut }`. 403 for root or a service account |
| GET | `/api/v1/account/totp` | session | | `{ enabled, enabledAt?, recoveryCodesLeft }` |
| POST | `/api/v1/account/totp/enroll` | session + CSRF + password within 5 min (1006) | `{}` | `{ secret, uri }` (the `otpauth://` URI for the QR code). Waits 15 minutes for the first code; 409 when already on |
| POST | `/api/v1/account/totp/confirm` | session + CSRF | `{ code }` | `{ recoveryCodes }`, shown once. 400 on a wrong code, 409 when the setup expired |
| POST | `/api/v1/account/totp/disable` | session + CSRF | `{ password, code }` (an app code or a recovery code) | `{ disabled }` |
| POST | `/api/v1/account/totp/reset` | admin + CSRF + password within 5 min (1006) | `{ user }` | `{ disabled }`; when it was on, that account's sessions are logged out |
| GET | `/api/v1/account/sessions` | session | `?all=true` (admins: every account's) | `[{ id, user, role, remoteIp, userAgent, createdAt, lastSeenAt, expiresAt, current }]`, newest activity first |
| DELETE | `/api/v1/account/sessions/:id` | session + CSRF | | `null`. Your own sessions, or anyone's for an admin; 404 when already ended |
| POST | `/api/v1/account/sessions/revoke-others` | session + CSRF | `{}` | `{ loggedOut }`: your other sessions |
| GET | `/api/v1/access/allowlist` | admin | | `{ entries, yourIp }` (`yourIp` as the panel sees it, after `trust_proxy`) |
| PUT | `/api/v1/access/allowlist` | admin + CSRF + password within 5 min (1006) | `{ entries }` (IPs or CIDRs, at most 64; empty lets everyone in) | `{ entries, yourIp }`, normalised (`203.0.113.9/24` becomes `203.0.113.0/24`). 400 on a bad entry or a list without `yourIp` |
| GET | `/api/v1/access/root-login` | admin | | `{ allowRoot, rootSessions }`: the setting in force and how many panel sessions root has open (turning it off ends them) |
| PUT | `/api/v1/access/root-login` | admin + CSRF + password within 5 min (1006) | `{ allow }` | `{ allowRoot, endedSessions }`. Off without another admin who can log in is 409 (3003). Audited (`access.rootLogin`). SSH root login is separate: `PermitRootLogin`, in the `ssh-hardening` recipe |
| GET | `/api/v1/access/audit` | admin | `?limit=50&offset=0&action=login&user=alice&ok=false` (all optional; `action` matches the start) | `{ events: [{ time, action, user?, remoteIp?, ok, detail? }], total, truncated }`, newest first. `truncated`: the file is bigger than what was read |

### Monitoring

Any logged-in user (viewer or admin) may read these. The API reads `/proc`
and `/sys` itself; only `system.info`, `system.updates` and `security.ssh` go through the
helper.

| Method | Path | Auth | Query | Returns |
|---|---|---|---|---|
| GET | `/api/v1/metrics/current` | session | | `{ available, snapshot }`: `available` is false when `/proc` can't be read (not Linux); `snapshot` is null for ~2 s after start. Snapshot: `{ at, intervalSeconds, cpu: { percent, iowaitPercent, stealPercent, cores[] }, memory: { totalBytes, availableBytes, usedBytes, swapTotalBytes, swapUsedBytes }, load: { one, five, fifteen }, uptimeSeconds, network: { rxBytesPerSecond, txBytesPerSecond, interfaces[] }, diskIo: { readBytesPerSecond, writeBytesPerSecond }, filesystems[] }` |
| GET | `/api/v1/metrics/history` | session | `range=1h\|6h\|24h\|7d\|30d` (default `1h`) | `{ range, resolutionSeconds, timestamps[], series: { cpu, memory_used, swap_used, load_1, net_rx, net_tx, disk_read, disk_write } }`: columns aligned with `timestamps` (ms), `null` where missing. Up to `24h` the minute points (`resolutionSeconds: 60`, kept 24 h); `7d` reads 5-minute averages (300, kept 7 days) and `30d` hourly ones (3600, kept 30 days), rolled up every 10 minutes |
| GET | `/api/v1/processes` | session | `sort=cpu\|memory` (default `cpu`), `limit=1..50` (default 15) | `{ processes: [{ pid, name, user, state, cpuPercent, memoryBytes, memoryPercent, command }], total, restricted }`: `cpuPercent` is per core like top (one busy core = 100); `restricted` means `/proc` has `hidepid` and the list is partial |
| GET | `/api/v1/system/info` | session | | `{ hostname, os, kernel, arch, virtualization, rebootRequired, rebootPackages, cpuModel, cpuCount, memoryTotalBytes, bootedAt, addresses: [{ address, family, isPublic }] }`. `rebootRequired` is true after an upgrade that needs a restart (`/run/reboot-required`); `rebootPackages` names the packages that asked. Without the helper, `virtualization` is `"unknown"` and `rebootRequired` false |
| GET | `/api/v1/system/updates` | session; not a setup-mode session | | `{ packages: string[], security: string[], listsAgeSeconds? }`: the packages `apt-get upgrade` would update now (a simulation, phased updates left out), the security ones among them, and how old apt's package lists are (missing when there are none). The helper caches the count until apt's state changes; when the lists are over a day old it runs `apt-get update` itself, at most every 6 hours and never while a job runs. The API caches the answer for 30 s. The navbar's "Server updates available (N)" and Settings › Server updates read it. Helper method `system.updates` (viewer) |
| POST | `/api/v1/system/reboot` | admin + CSRF + password within 5 min (1006); not a setup-mode session | `{}` | 202 `{ delaySeconds }`: the server restarts that many seconds later. 409 with systemd's reason if the restart can't be scheduled |
| GET | `/api/v1/security/ssh` | session; not a setup-mode session | | `{ windowHours: 24, failedLogins, topSources: [{ address, count }], passwordLogin, fail2ban: "running" \| "stopped" \| "missing", banned: string[], bannedTotal }`: failed SSH logins over the last day (wrong passwords and unknown users, from sshd's journal), the five addresses trying most, whether sshd still accepts passwords, and the addresses fail2ban's sshd jail bans now (at most 50 listed). Cached for a minute |

The sampler reads every 60 s, and every 2 s while a live client is
subscribed. History keeps one point a minute for 24 hours, each averaged over
its whole minute.

### Setup recipes and jobs

The helper owns the recipe catalog, plans against the live machine and runs
jobs; these routes pass the caller's helper ticket through, so the helper
checks every role and re-auth again. Recipes are read-only until applied:
planning never changes the server.

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/v1/recipes` | session | | `{ recipes: [{ id, title, description, group, state, blocked?, setUp?, doneFor? }] }`. `state` is `done`, `partial`, `todo`, `needs-input` (an input has no default, so there is nothing to compare) or `blocked` (it can't run on this server as it is; `blocked` says why, such as a conflicting package or no admin user yet). It is judged against the inputs of the recipe's last successful job, or the defaults if it was never applied. A recipe never applied by the panel whose software is already on the server some other way (Docker from docker.io, docker-ce or the snap; MySQL or MariaDB) is `done`, and `setUp` says what was found. `admin-user` is `done` when any admin besides root exists. Some recipes are only listed where they apply: `docker-switch` (docker.io → Docker's own packages) only on a server with docker.io. A recipe set up per account (`per_person` in its YAML: `node`, `pm2`, `docker-access`) is `done` when any human account has it (nvm's Node.js in the home folder, PM2 under nvm, membership of `docker`); `doneFor` names those accounts and `setUp` says what was found. `set_up_when` may also name files (Go's `/usr/local/go/VERSION`), `extras` (packages named in `setUp` as not installed yet, such as pip and venv for Python) and a `note`. `group` decides the page: `ssh` recipes are on the SSH access page, `databases` on Databases, `updates` on Settings › Server updates; the rest are the setup page's. The `ssh-port` recipe was removed (moving SSH's port is too risky on a server that may be in production); its old jobs still list, but can't be undone |
| GET | `/api/v1/recipes/:id` | session | | `{ recipe: { id, title, description, group, inputs: [{ name, label, help, type, default?, options?, min?, max? }], accountInput? }, lastInputs?, setUp?, doneFor? }`. `accountInput` names the input that picks the account for a per-account recipe; `doneFor` lists the accounts that already have it (the page then starts that field with the logged-in user). `lastInputs` is what the last successful job used, with passwords blank. `setUp` is set, when there is no `lastInputs`, if the software is already on the server some other way. `type` is `hostname`, `username`, `timezone`, `choice`, `choices`, `port`, `integer`, `bool`, `password` (10 to 128 characters; never journaled, never in the plan hash), `sshkey` (one OpenSSH public key line), `identifier` (a database or database account name: a lower-case letter or `_`, then up to 31 lower-case letters, digits or `_`), `address` (`host:port`, a hostname or IP address and a port), `slug` (an app name: 2 to 32 lower-case letters, digits and single dashes, starting with a letter), `repo` (a Git address: `git@host:path`, `ssh://` or `https://`, no credentials in it), `branch` (a Git branch name), `command` (one line of shell, at most 500 characters, run as the app's account) `secret` (a token, at most 512 printable characters; never journaled, never in the plan hash), `hostnames` (up to 10 lower-case domain names separated by spaces or commas) `login` (a basic-auth login name: a lower-case letter, then up to 31 lower-case letters, digits, `.`, `_` or `-`), `fingerprint` (an SSH key's `SHA256:` fingerprint, as `ssh-keygen -lf` prints it) or `confirm` (a typed confirmation: the plan asks for it when it is needed). An empty `password`, `sshkey`, `address`, `command`, `secret`, `hostnames`, `login` or `confirm` means "not given" (for `secret`: keep the stored one) |
| POST | `/api/v1/recipes/:id/plan` | admin + CSRF | `{ inputs: { <name>: string \| string[] \| integer \| boolean } }` (missing inputs take their default) | `{ id, state, changes: [{ kind, summary, packages?, path?, content?, previous?, mode?, timezone?, unit? }], unchanged: string[], warnings?: string[], inputErrors: [{ field, message }], planHash, blocked? }`. `warnings` are worth reading but don't stop the apply (a site whose app isn't running yet); they aren't part of `planHash`. Rejected inputs come back in `inputErrors` with a 200; a blocked recipe comes back with `state: "blocked"`, the reason in `blocked`, no changes and an empty `planHash` |
| POST | `/api/v1/recipes/:id/apply` | admin + CSRF + password within 5 min (1006) | `{ inputs, planHash }` | 202 `{ job }`. The helper plans again and refuses (409, 3003) if the changes differ from the previewed `planHash` |
| GET | `/api/v1/jobs` | admin | | `{ jobs: Job[] }`, newest first, from the helper's change journal |
| GET | `/api/v1/jobs/:id` | admin | `after=<seq>` (default 0) | `{ job, lines: [{ seq, text }], next }`. Poll with `after=next` while `job.state` is `running` to get only new lines. A finished job's output is saved under `/var/lib/panel/job-logs/` (the newest 300 jobs), so it survives a helper restart |
| POST | `/api/v1/jobs/:id/undo` | admin + CSRF + password within 5 min (1006); not a setup-mode session | `{}` | 202 `{ job }`: a new job (with `undoOf`) that reverses the finished one, newest change first. Refused (409, 3003) unless the job succeeded, isn't itself an undo, hasn't been undone, is the newest job for its recipe, and nothing it wrote was changed since |

`Job` is `{ id, recipeId, title, user, inputs, state, steps: [{ summary, kind, state, error?, undo?, hint? }], error?, startedAt, finishedAt?, undoOf? }`.
`hint` is plain-English advice for a known failure (apt locked, no DNS, disk
full…); the network hints only go on steps that download packages. Passwords are never in `inputs`.
Job states: `running`, `succeeded`, `failed` (a step failed and so did
undoing it), `rolled-back` (a step failed and every finished step was undone),
`interrupted` (the helper stopped mid-job). Step states: `pending`, `running`,
`done`, `failed`, `undone`, `undo-failed`. One job runs at a time.

### Sites

A site is the `site` recipe applied to one domain: it is added, changed and
deleted through the recipe routes above (`site`, `site-remove`, and `site-renew` to renew a certificate now), so every
change is previewed, journaled and undoable like any other job. The site's
settings live in its own Nginx file, on a `# panel-site: {json}` line, so
this list is read from the server, not a database. A new site's file is
named after the domain's first label (`api` for `api.example.com`) unless
the form's `file_name` says otherwise; sites made before that, and the
panel's own, keep `<domain>.conf`. The form's last step edits the
configuration the preview ends with: the text goes back as the `site`
recipe's `custom_config` input (up to 64 KiB, the only input allowed past
1 KiB) and is planned again, and the vhost is then the panel's two header
lines plus that text. The vhost is written as people write one before
running certbot (one `server` block: the names, the site's logs, the usual
proxy headers); the certificate comes through certbot's nginx plugin
(`certbot certonly --nginx`), then the `certbot.install` step has
`certbot install --nginx --redirect` add the HTTPS lines and the http://
redirect to the file (undo puts the file back as it was before certbot).
A file that already carries the certificate's lines is left to the admin.
The settings line's `source` fingerprints the block the form made, so an
unchanged form doesn't rewrite a file certbot has edited. Certificates got
before this through the old challenge folder keep a location for it, since
certbot still renews them that way.

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/v1/sites` | session | | `{ nginx, sites: [{ file, names, managed, enabled, settings?, certificate?, config? }] }`. `nginx` is the layout (`sites-enabled`, `conf.d`) or `missing` when Nginx isn't installed. `managed` sites were made by the panel and carry `settings` (`{ domain, www, upstream: port \| address \| folder \| panel, port?, address?, https, websocket, maxUploadMb, enabled, staging?, compress, aliases?, authUser?, basePath?, file?, source?, custom? }`; `file` is the vhost's name when it isn't `<domain>.conf`, `custom` marks a configuration the admin wrote, which `config` (every managed vhost without its two header lines) holds; `panel` is the panel's own site from Settings › Panel address, with its `basePath`; `aliases` are extra domains that redirect to `domain` on the same certificate, `authUser` the login that protects the site, whose password hash stays in `/etc/nginx/panel-auth/`); the others are shown read-only, with `proxyPort` when they forward to a port on this server (to fill the form when the panel takes one over with the `site` recipe's `replace_existing`). `certificate` is `{ names, expiresAt }` from Let's Encrypt's live folder |

### Apps

An app is the `app` recipe applied to one name: it is deployed, redeployed
and deleted through the recipe routes above (`app`, `app-remove`), so every
deploy is previewed, journaled and rolled back like any other job. Applying
`app` again deploys the branch's newest commit; if the app doesn't answer on
its port within a minute, the previous commit is built and started again
(migrations are not undone). The app's settings and deployed commit are kept
in `/var/lib/panel/apps/<name>.json`; its code in `/var/www/<name>`, owned by
the account it runs as. Every Git, build and PM2 or Compose command runs as
that account, never root. `app` is planned against the remote branch, so the
catalog shows it (and `site`) as `needs-input` instead of judging it.

| Method | Path | Auth | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/v1/apps` | session | | `{ apps: [{ settings: { name, user, repo, branch, runtime: pm2 \| compose, nodeVersion, install?, build?, migrate?, start?, port, loadEnv }, commit, status: { running, processes: [{ name, status, cpu?, memory?, restarts?, since? }], exposed: string[], error? }, webhook }] }`. `exposed` lists Compose ports published on every address: Docker opens them past the firewall. `webhook` is true when a webhook secret exists |
| GET | `/api/v1/ports` | session | | `{ ports: [{ port, address, program }] }`: what listens on TCP now (`ss -ltnp`), to pick a port for an app or a site |
| POST | `/api/v1/git/host-key` | admin + CSRF | `{ repo, user }` | `{ host, pinned, trusted, keys: [{ type, fingerprint }] }`. Read-only. GitHub, GitLab and Bitbucket keys are built in (`pinned`); for another host, `keys` is what it presents now, for the person to compare with what its owner publishes |
| POST | `/api/v1/git/key` | admin + CSRF | `{ app, user, repo, trust?: string[] }` | `{ publicKey, fingerprint, created, provider: github \| gitlab \| bitbucket \| other, deployKeysUrl? }`. Makes the app's deploy key as the account (`~/.ssh/panel_<app>`, kept if it exists) and adds the host's keys to `~/.ssh/panel_known_hosts`: the pinned ones, or the fingerprints in `trust`, which must match what the host presents |
| POST | `/api/v1/git/access` | admin + CSRF | `{ app, user, repo, token? }` | `{ ok, branches, defaultBranch?, message? }`. Read-only: `git ls-remote` as the account. `message` says why it failed in words a person can act on. A token is passed on stdin, never in a command line |
| GET | `/api/v1/apps/accounts` | admin | | `{ accounts: [{ name, admin }] }`: the people's accounts (UID 1000 to 59999; not root or services) an app can run as, sorted, `admin` for members of sudo, admin or wheel. The new-app form offers them as a choice |
| GET | `/api/v1/apps/others` | session | | `{ apps: [{ dir, owner, runs: [{ kind: pm2 \| compose \| service \| process, name, user, status }], ports, files, repo?, branch? }] }`. Read-only: apps the panel didn't deploy (PM2's apps, Compose projects, programs listening on a port from an app's folder) and every folder in `/var/www` and `/srv`, grouped by folder: the Git checkout at or above where each runs, or `<app>` for a release folder `<app>/releases/<id>`. `owner` is the folder's owner; `branch` is `@<commit>` for a checkout on a commit rather than a branch; `repo` is Git's `origin` with any token or password removed; `files` are known app files found (`.git`, `package.json`, `compose.yaml`, ...). The panel's own apps are left out |
| POST | `/api/v1/apps/inspect` | admin + CSRF | `{ app, user, repo, branch, token? }` | `{ runtime, nodeVersion, install?, build?, migrate?, start?, port?, envExample, notes, warnings }`. Read-only: a shallow clone into a temporary folder (deleted after), read for compose files, `package.json`, lockfiles, `.nvmrc`, Prisma, Python and Go files, to fill the deploy form. Nothing in the repository runs |
| GET | `/api/v1/apps/:name/logs` | admin | `lines=1..2000` (default 300) | `{ text }`: PM2's out and error logs, or `docker compose logs` |
| POST | `/api/v1/apps/:name/control` | admin + CSRF | `{ action: start \| stop \| restart }` | `{ status }` |
| GET | `/api/v1/apps/:name/env` | admin + password within 5 min (1006) | | `{ exists, content, fromExample? }`: the app's `.env`, or its `.env.example` when there is no `.env` yet |
| PUT | `/api/v1/apps/:name/env` | admin + CSRF + password within 5 min (1006) | `{ envFile }` (at most 64 KB) | `{ saved: true }`. Written by the app's account with mode 0600; the previous file is kept in `/var/lib/panel/env-backups/<name>/` (the last 10, root only) |
| POST | `/api/v1/apps/:name/hook` | admin + CSRF + password within 5 min (1006) | `{ action: show \| create \| delete }` | `{ enabled, secret? }`. `create` makes a new secret (replacing any), `delete` turns deploy-on-push off |
| POST | `/api/v1/hooks/apps/:name` | public (checked by the secret) | a GitHub or GitLab push event, `application/json` | `{ started, message, jobId? }`. GitHub's `X-Hub-Signature-256` (HMAC of the exact body) or GitLab's `X-Gitlab-Token` must match the app's secret (403 otherwise, the same answer for an unknown app). A push to the app's branch plans and starts the `app` recipe as the user `webhook`; anything else is answered with a 200 and a message. 409 when another job is running |

### Files

Browsing an app's folder (Phase 5) and editing it in the code editor
(Phase 6). Only folders the Apps page
shows can be opened: every folder in `/var/www` and `/srv`, and folders that
apps run from. Every lookup stays inside the folder (the helper opens paths
with `openat2(RESOLVE_BENEATH)`, so a link or `..` can't lead out). `path` is
a clean path inside the folder (`""` for the folder itself); anything else
is refused (400).

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/files` | admin | `dir`, `path` | `{ dir, path, owner, entries: [{ name, kind: dir \| file \| link \| other, size, modified, secret }], truncated }`. Folders first; at most 5,000 entries. `secret` marks files that usually hold passwords or keys (`.env`, `.env.*` except templates, `*.pem`, `*.key`, Git's config, ...). 403 for a folder the panel doesn't show |
| GET | `/api/v1/files/content` | admin; a `secret` file also needs the password within 5 min (1006) | `dir`, `path` | `{ path, folder, size, binary, truncated, content, sha256? }`. At most the first 1 MB; `binary` (a NUL byte in the first 8,000) leaves `content` empty. `folder` is true for a link to a folder (list it instead). `sha256` is set only for a whole UTF-8 text file: the version a save goes over. 403 for a link leading outside the folder |
| PUT | `/api/v1/files/content` | admin + CSRF; a `secret` file also needs the password within 5 min (1006) | `{ dir, path, fileContent, baseSha256 }` (at most 1 MB of text; the body limit is 3 MB on this route only) | `{ sha256, backup? }`. Written as the folder's owner, never root (403 for a folder root owns, or a file the owner may not write). 409 when the file changed since `baseSha256` (`missing` creates a new file). A file the owner owns outright is replaced atomically with its mode kept; a link, or a file with another owner or other hard links, is rewritten in place. The previous version goes to `/var/lib/panel/file-backups/<folder>/<file>/` (the last 10, root only). Nothing inside `.git` |
| POST | `/api/v1/files` | admin + CSRF | `{ dir, path, kind: file \| dir }` | `{ path, sha256? }`. An empty file (0644) or folder (0755), as the folder's owner. 409 when something is already there |
| POST | `/api/v1/files/rename` | admin + CSRF | `{ dir, from, to }` | `{ path }`. Inside the folder only, never over an existing name (409) |
| DELETE | `/api/v1/files?dir=&path=` | admin + CSRF + password within 5 min (1006) | | `{ deleted, backup? }`. A file or link (a file is backed up first, as for saves; over 10 MB is refused), or an empty folder (409 when it isn't empty) |
| GET | `/api/v1/files/git?dir=` | admin | | `{ repo, branch, changes: [{ path, status: modified \| added \| deleted \| renamed \| untracked \| conflicted }], truncated, note? }`. `git status` run as the folder's owner (never root, with optional locks off), paths relative to `dir`, at most 2,000. `note` says why git wasn't asked (a folder root owns) |
| GET | `/api/v1/files/git/head?dir=&path=` | admin; a `secret` file also needs the password (1006) | | `{ exists, content }`: the file as it is in the last commit, for "Changes since commit". `exists` is false for a file not committed yet |

#### File explorer (Phase 8.3)

The whole server, the way `cd` and `ls` see it (PLAN.md 5.11). `path` is an
absolute, clean path (`/etc/nginx`); the web app turns `~`, `~user`, `..`
and relative paths into one before asking. Every call runs as the logged-in
account (`setfsuid`/`setfsgid`/`setgroups` in the helper, on a locked
thread), so a viewer sees exactly what `ls` shows them over SSH. `mode` is
`self` (default) or `root`; `root` only works while View as root is on.
Paths are opened from `/` with `openat2(RESOLVE_IN_ROOT | RESOLVE_NO_MAGICLINKS)`;
only regular files are read (a FIFO or device is never opened).

Rules the helper enforces whoever asks: Panel's own secrets (the 2FA
folder, the API's data folder, uploads in progress, the claim token and
`/run/panel`) are never shown or changed, not even as root (403), and
Panel's own install, config and state folders are never changed. Files
that usually hold passwords or keys (`/etc/shadow`, SSH host and private
keys, `/etc/ssl/private`, `.env`, `*.pem`, `*.key`, Panel's backups, ...)
need the password within 5 min (1006) and every read is audited.
Protected paths (`/`, top-level folders, `/boot`, `/usr`, `/etc/ssh`,
`/etc/sudoers*`, `/etc/pam.d`, `/etc/passwd`, `/etc/group`, `/etc/fstab`,
unit files of services that keep the server reachable) need `confirm` set
to the item's name (400 asking for it otherwise), and a recursive change
that would reach one is refused. A save to `/etc/nginx/**` or
`/etc/ssh/sshd_config*` is checked with `nginx -t` / `sshd -t` and put
back (409 with the output) when a check that passed before now fails.
Every change and every View as root on/off is audited. A permission
error is 403 naming the path; listing, info and content answer 200 with
`denied: { path, owner, group, perm, as }` (the first folder on the way the account could not pass) instead, so the page can say why.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/files/explorer/ls` | session | `path`, `mode`, `offset` (0), `limit` (500, at most 5,000) | `{ path, realPath, as, entries: [{ name, kind, size, perm, owner, group, modified, target?, secret, locked }], total, offset, truncated, note?, denied? }`. Sorted names, paged; at most 100,000 names per folder are read |
| GET | `/api/v1/files/explorer/info` | session | `path`, `mode` | `{ path, realPath, kind, type, size, perm, owner, group, uid, gid, modified, accessed, changed, target?, broken, description, package?, panelId?, appFolder?, sites, secret, locked, protected, writeAs, check?, denied? }`. `package` is from `dpkg -S`; `panelId` from Panel's marker; `sites` lists the Nginx sites that use the path, each `{ name, file, enabled, uses: config \| serves \| forwards }` (its config file, a `root`/`alias` folder, or the folder of an app listening on a port it proxies to); `writeAs` is the account a change would run as |
| GET | `/api/v1/files/explorer/content` | session; a secret also needs the password (1006) | `path`, `mode` | `{ path, folder, size, binary, truncated, content, image, mime, sha256?, denied? }`. Text up to 1 MB; an image (SVG included, drawn as an image) up to 4 MB as base64. `/proc` files are read up to the cap even though they report size 0 |
| PUT | `/api/v1/files/explorer/content` | admin + CSRF; secret: password (1006) | `{ path, mode, fileContent, baseSha256, confirm }` (body limit 3 MB on this route) | `{ sha256, backup?, check?, checkOutput? }`. Written as the file's owner when `mode` is self and it is in an app folder, else as you; 409 when the file changed since `baseSha256` or a config check failed. Previous version backed up (last 10, root only) |
| GET | `/api/v1/files/explorer/complete` | session | `path` (the typed text), `mode` | `{ dir, matches: [{ name, kind }], common, truncated }`: Tab completion, at most 200 matches |
| GET | `/api/v1/files/explorer/search` | session | `path`, `mode`, `query` (a name or `*`/`?` pattern) | `{ results: [{ path, kind, size }], truncated, timedOut, skipped }`. Below `path`, at most 1,000 results and 10 s; folders you can't read are counted in `skipped` |
| POST | `/api/v1/files/explorer/sizes` | session + CSRF | `{ path, mode }` | `{ jobId }`: counts each child folder's size as a job (at most 10 min); poll `jobs/:id` |
| GET | `/api/v1/files/explorer/jobs/:id` | session | | `{ id, kind, state: running \| done \| failed \| cancelled, done, total, bytes, message, error?, sizes?, path? }`. Kept 30 min after it ends; only the account that started it sees it |
| DELETE | `/api/v1/files/explorer/jobs/:id` | session + CSRF | | `{ cancelled }` |
| GET | `/api/v1/files/explorer/preview` | session | `path`, `mode` | `{ kind, files, folders, bytes, largest: [{ path, size }], truncated, protected, backup, empty }`: what a delete would remove |
| POST | `/api/v1/files/explorer/make` | admin + CSRF | `{ path, mode, kind: file \| dir, confirm }` | 201 `{ path }`. 409 when something is there |
| POST | `/api/v1/files/explorer/move` | admin + CSRF | `{ from, to, mode, confirm }` | `{ path, jobId? }`. A rename on the same filesystem; across filesystems a copy-then-delete job. Never over an existing name (409) |
| POST | `/api/v1/files/explorer/copy` | admin + CSRF | `{ from, to, mode, confirm }` | `{ path, jobId }`: a job |
| POST | `/api/v1/files/explorer/remove` | admin + CSRF + password (1006) | `{ path, mode, confirm }` | `{ path, backup?, jobId? }`. A file up to 10 MB is backed up first; a folder that isn't empty needs `confirm` = its name and is deleted as a job |
| POST | `/api/v1/files/explorer/chmod` | admin + CSRF | `{ path, mode, perm (0-0o7777), recursive, confirm }` | `{ path, changed, jobId? }` |
| POST | `/api/v1/files/explorer/chown` | admin + CSRF; `mode: root` only | `{ path, mode, owner, group, recursive, confirm }` | `{ path, changed, jobId? }`. 403 outside View as root: only root can give a file away |
| POST | `/api/v1/files/explorer/uploads` | admin + CSRF | `{ dir, name, size, mode, replace }` | 201 `{ uploadId, chunkSize }`. Staged in `/var/lib/panel/uploads/` (root only); 400 over `[files] upload_max_mb`, 409 when it would leave less than `upload_keep_free_mb` free. Protected folders are refused |
| PUT | `/api/v1/files/explorer/uploads/:id/chunks/:index` | admin + CSRF | `{ data }` (base64, 1 MiB a chunk; body limit 3 MB) | `{ received }` |
| POST | `/api/v1/files/explorer/uploads/:id/finish` | admin + CSRF | | `{ jobId }`: moved into place as the target account. Stale uploads are removed hourly |
| DELETE | `/api/v1/files/explorer/uploads/:id` | admin + CSRF | | |
| POST | `/api/v1/files/explorer/downloads` | session + CSRF; a folder or secret: password (1006) | `{ path, mode, format: file \| tar.gz \| zip, names? }` | `{ downloadId, name, size }`. With `names` (1 to 1,000), `path` is a folder and only those entries in it are packed into one archive named after it (a multi-selection); `format` must then be an archive |
| GET | `/api/v1/files/explorer/downloads/:id` | session | | The bytes, `Content-Disposition: attachment`, `Cache-Control: no-store`. Once per download; streamed over a separate helper connection so other calls aren't held up |
| POST | `/api/v1/files/explorer/compress` | admin + CSRF | `{ dir, names[], name, format: tar.gz \| zip, mode }` | `{ path, jobId }` |
| POST | `/api/v1/files/explorer/extract` | admin + CSRF | `{ path, mode, dest }` | `{ path, jobId }`. Go's own tar/zip readers: entries leading outside `dest` (zip slip), links out, devices, and archives over the file count / size / ratio limits are refused |
| GET | `/api/v1/files/explorer/accounts` | session | | `{ me: { name, uid, gid, home }, users, groups, uploadMaxBytes, uploadKeepFreeBytes }`: for `~user`, chown and upload limits |
| GET | `/api/v1/files/explorer/root` | session | | `{ on, secondsLeft, always }`. `always` for an account that is root |
| POST | `/api/v1/files/explorer/root` | admin + CSRF + password (1006) | | `{ on, secondsLeft }`: View as root for 15 min, for this session only. Audited |
| DELETE | `/api/v1/files/explorer/root` | admin + CSRF | | `{ on, secondsLeft }`. Audited; the page also turns it off when it is closed |
| GET | `/api/v1/files/pins` | session | | `[{ path, createdAt }]`: your pinned folders, oldest first |
| POST | `/api/v1/files/pins` | session + CSRF | `{ path }` | 201, the pins. At most 50 per account (400 past that) |
| DELETE | `/api/v1/files/pins?path=` | session + CSRF | | The pins |

### Services

The server's systemd services (Phase 5). Each unit carries a `guard`:
`none`, `confirm` (SSH, D-Bus, networking, `systemd-*`, `getty@*`, `user@*`:
stop, restart, reload and disable need the password within 5 min (1006)
and `confirm` set to the name without `.service`, else 400) or `locked`
(`panel-*`: every action is 403; the panel restarts from Settings or
`panelctl`). Every action is written to the helper's audit log.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/services` | viewer | | `{ units: [{ name, description, load, active, sub, enabled, guard }] }`, sorted by name. Loaded units plus installed ones nothing has loaded (`load: not-loaded`); template units (`name@.service`) are left out. `enabled` is the unit file state (`enabled`, `disabled`, `static`, `masked`, ...) |
| GET | `/api/v1/services/:name` | admin | `lines` (10 to 1000, default 100) | `{ unit, mainPid?, memoryBytes?, since?, fragmentPath?, journal }`: `journal` is the newest lines of `journalctl -u`, at most 256 KB. 404 for a unit that doesn't exist |
| POST | `/api/v1/services/:name/control` | admin; see `guard` | `{ action: start \| stop \| restart \| reload \| enable \| disable, confirm? }` | `{ unit }`: its state after the action. 409 with systemd's message when the action fails |

### Docker

Docker through the Engine API on `/run/docker.sock` (Phase 5). The helper's
client only knows reads, container start/stop/restart/remove and image
remove: nothing that creates a container, changes the daemon or runs
anything privileged. Every change is written to the helper's audit log.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/docker` | viewer | | `{ available, installed?, version?, message?, containers: [{ id, name, image, state, status, created, ports: [{ private, public?, ip?, type }], project?, service?, workingDir? }], images: [{ id, tags, size, created, containers }], volumes: [{ name, driver, mountpoint, project? }], networks: [{ id, name, driver, scope, project? }] }`. `available: false` (lists empty, `message` says why) when Docker isn't installed or isn't running; `installed` tells the two apart. `project`/`service`/`workingDir` come from Compose's labels |
| GET | `/api/v1/docker/stats` | viewer | | `{ stats: [{ id, cpuTotal, systemTotal, onlineCpus, memoryUsed, memoryLimit }] }`: one sample per running container. CPU use is the change in `cpuTotal` over the change in `systemTotal` between two samples (the page keeps the previous one); `memoryUsed` leaves out the page cache, like `docker stats` |
| GET | `/api/v1/docker/containers/:id/logs` | admin | `lines` (1 to 5000, default 300) | `{ text }`: stdout and stderr with Docker's timestamps |
| POST | `/api/v1/docker/containers/:id/control` | admin; `remove` needs the password within 5 min (1006) | `{ action: start \| stop \| restart \| remove }` | `null`. Stop gives the container 10 seconds. Remove keeps volumes and is refused (409) for a running container |
| DELETE | `/api/v1/docker/images/:id` | admin, password within 5 min (1006) | | `null`. Refused (409) while a container uses the image |

### Databases

Browse and query PostgreSQL, MySQL, MariaDB and SQLite (Phase 7.1),
Redis, Valkey, Memcached and MongoDB (Phase 7.2), and SQL Server, Oracle,
Cassandra/ScyllaDB and Neo4j on driver packs (Phase 7.5). Each engine declares
a data model (`relational`, `key-value`, `document`, `graph`) and the page
picks its screens by it. Saved
connections live in SQLite (`database_connections`); their passwords are
AES-256-GCM encrypted with a 0600 key file in the data folder and never come
back to the browser. Every connection is read-only unless saved read-write,
and read-only is enforced by the engine itself (`BEGIN READ ONLY`,
`START TRANSACTION READ ONLY`, SQLite `readOnly`; for Redis/Valkey the
server's own `COMMAND INFO` flags, for MongoDB only `find`, `aggregate` without
`$out`/`$merge`, and `countDocuments`). Remote hosts are resolved
and checked first (private, link-local and metadata addresses refused unless
the connection allows private addresses; metadata always), and the API
connects to the checked address. Data routes answer with
`Cache-Control: no-store`. Errors: 4101 wrong password, 4102 unreachable,
4103 TLS required, 4104 certificate not trusted, 4105 database missing,
4106 refused by the network guard, 4107 timed out, 4108 cancelled,
4109 refused by a read-only connection, 4110 the statement failed (with the
engine's message, passwords scrubbed), 4120 the SSH tunnel failed (jump host
unreachable, key refused, forward refused), 4121 the jump host's key is not
the pinned one (`details: { seenHostKey }`). Driver packs: 4130 the engine's pack
isn't installed (409, `details: { pack, label }`), 4131 a pack was refused
(422: the signature or checksum didn't match, or it held a link, a native
module or a path outside `node_modules`), 4132 no pack can be fetched (503:
a development build, or the download failed).

Read-only on the driver-pack engines: SQL Server runs each batch in a
transaction that is always rolled back and refuses `COMMIT`, `ROLLBACK`,
`BEGIN TRAN` and `GO` in it (a read-only login is still the real boundary);
Oracle runs only one `SELECT` or `WITH` under `SET TRANSACTION READ ONLY`,
since its DDL commits by itself; Cassandra runs only `SELECT`; Neo4j runs
every read in a READ transaction, which the server enforces.

Through a jump host (Phase 7.5), a connection carries `sshHost`, `sshPort`,
`sshUser`, `sshPrivateKey`, `sshPassphrase?` and `sshHostKey`: the key and
passphrase are encrypted like the password and never sent back (`Connection.ssh`
is `{ host, port, user, hasKey, hasPassphrase, hostKey }` or `null`). Test may
go without `sshHostKey` and returns the fingerprint it saw as `sshHostKey`;
saving needs the confirmed one (a `SHA256:` fingerprint), and a changed jump
host or port drops the saved one. An edit that leaves `sshPrivateKey` out
keeps the saved key; `clearSsh` turns the tunnel off. The host is the
database as the jump host reaches it; a tunnelled connection is never
"this server's" (no dumps, no access account).

Changing data (Phase 7.3) needs an admin, a read-write connection and the
password within 5 minutes (1006). Row changes are built on the server as
parameterized statements keyed by the table's whole primary key, run in a
transaction, and rolled back if they would touch more rows than expected.
Destructive statements (`DROP`, `TRUNCATE`, `DELETE`/`UPDATE` without a
`WHERE`) need `confirm` set to the database's name (the file name for
SQLite). Every change and every write query is recorded in the audit log
(helper `audit.record`) with values replaced by `?`. Errors: 4111 type the
name to confirm (`details: { reason, confirmName }`), 4112 the change would
have touched a different number of rows and was rolled back, 4113 the change
was refused (no primary key, unknown column, a view).

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/databases` | viewer | | `{ canManage, engines: [{ id, label, model, defaultPort, capabilities }], connections: [Connection], discovered: [{ engine, version, host, port, socket, path, owner, source, container, installedByPanel, connectionIds, supported, canCreateAccess }], discoverError }`. Discovery (helper `databases.discover`) runs for admins only |
| POST | `/api/v1/databases/connections` | admin | `{ name, engine, connectionString? \| host, port, socket, database, username, password?, authSource?, tlsMode?, caCert?, readOnly?, allowPrivate?, statementTimeoutMs? }` | `Connection` (never the password: `hasPassword`, `hasCaCert`; carries `model` and `authSource`). A connection string is split into fields and not stored. `authSource` is MongoDB's login database; `mongodb+srv://` is refused with the standard form to paste instead. For Redis/Valkey `database` is the database number. ClickHouse, Elasticsearch, OpenSearch, CouchDB and InfluxDB take an `http(s)://user:password@host:port/database` string for the engine picked: `https` means TLS (verified) and port 443 unless given, `http` port 80; the path (or `?database=`) is ClickHouse's database, CouchDB's database and InfluxDB's organisation. Elasticsearch/OpenSearch with no user log in with the password as an API key, InfluxDB with it as an API token |
| POST | `/api/v1/databases/connections/test` | admin | same as above | `{ ok, version, durationMs, message, code, sshHostKey }`: a failed login is an answer, not an error |
| GET | `/api/v1/databases/connections/:id` | viewer | | `Connection` |
| PUT | `/api/v1/databases/connections/:id` | admin | same as create; an empty password keeps the saved one, `clearPassword` removes it | `Connection`. Open pools are closed |
| DELETE | `/api/v1/databases/connections/:id` | admin | | `null`. The database is not touched |
| POST | `/api/v1/databases/connections/:id/test` | viewer | | `{ ok, version, durationMs, message, code, sshHostKey }` |
| GET | `/api/v1/databases/connections/:id/flavour` | viewer | | `{ id, label, name, speaks, compatible, unsupported: [{ feature, reason }], notes }`: which engine answered (CockroachDB, YugabyteDB, TimescaleDB, TiDB, Dragonfly, KeyDB, FerretDB, or the original), read once per pool, and what the panel hides on it, with why |
| POST | `/api/v1/databases/sqlite` | admin | `{ path }`: a file `databases.discover` returned | `Connection` (read-only; reused if already saved) |
| GET | `/api/v1/databases/access/preview` | admin | `engine` (postgresql, mysql, mariadb, redis, valkey, mongodb), `mode` (read, write) | `{ user, statements, adminLogin }`: what the helper will run as the engine's admin. `adminLogin` is true when the server needs a login (MongoDB with authorization on, Redis with `requirepass`) |
| POST | `/api/v1/databases/access` | admin, password within 5 min (1006) | `{ engine, mode, adminUser?, adminPassword? }`: the admin login when `adminLogin` was true, used once by the helper and never stored or logged | `Connection`: the panel's own account, saved. Grants cover the databases that exist now; run it again after creating one (it resets the password) |
| DELETE | `/api/v1/databases/access` | admin, password within 5 min (1006) | `engine`, `mode` | `{ dropped, removed }`: the account is dropped and its saved connection removed |
| GET | `/api/v1/databases/connections/:id/tree` | viewer | `database?` | `{ databases, current, schemas: [{ name, tables: [{ name, kind, estimatedRows }] }] }` |
| GET | `/api/v1/databases/connections/:id/table` | viewer | `database?`, `schema`, `table` | `{ ref, kind, columns, primaryKey, indexes, foreignKeys, ddl, wideColumn? }`; `wideColumn: { partitionKey, clustering }` on Cassandra tables, whose rows filters must give the whole partition key with `eq`, then clustering columns left to right (a range on the last one only), never other columns; sort only by the first clustering column (4110 otherwise; `ALLOW FILTERING` is never added) |
| POST | `/api/v1/databases/connections/:id/rows` | viewer | `{ database?, schema, table, sort?, dir, filters: [{ column, op, filterText? }], cursor? }` | A page of up to 500 rows: `{ columns, rows, truncated, hasMore, nextCursor, rowsAffected, command, durationMs }`. Keyset paging on a single-column primary key, else OFFSET. POST so filters travel in a body |
| POST | `/api/v1/databases/connections/:id/query` | viewer; changes need an admin, a read-write connection, `allowWrites` and the password within 5 min (1006) | `{ database?, sql, queryId, allowWrites?, confirm? }`: one statement; a destructive one needs `confirm` (4111) | `{ columns, rows, truncated, hasMore, rowsAffected, command, durationMs, wrote }`. Up to 500 rows; values over 64 KB are cut (`truncated` lists `[row, column]`). Saved to your history with literals replaced by `?` |
| POST | `/api/v1/databases/connections/:id/explain` | viewer | `{ database?, sql }` | `[{ label, detail, children }]` |
| POST | `/api/v1/databases/connections/:id/queries/:queryId/cancel` | viewer (own queries) | | `null`. PostgreSQL `pg_cancel_backend`, MySQL/MariaDB `KILL QUERY`, ClickHouse `KILL QUERY WHERE query_id = …` (and the request is closed); SQLite has no cancel (its time limit stops it). ClickHouse read-only queries carry `readonly=2` |
| POST | `/api/v1/databases/connections/:id/export` | viewer | `{ format: csv \| json, database?, sql? \| schema, table }` | A file download, streamed, capped at 100 MB and 1,000,000 rows. CSV cells that look like formulas are prefixed with `'` |
| POST | `/api/v1/databases/connections/:id/changes/preview` | admin | `{ database?, schema, table, kind: row.update \| row.insert \| row.delete, key?: [{ column, cellValue }], set?: [{ column, cellValue }], rows?: [{ key }] }` | `{ statement, destructive, reason? }`: the exact statement with its values. Values travel as text (or `null`) and the database casts them |
| POST | `/api/v1/databases/connections/:id/changes` | admin, read-write connection, password within 5 min (1006) | same as preview, plus `confirm?` | `{ rowsChanged, statement }`. Up to 500 rows per delete; 4111, 4112, 4113 as above |
| POST | `/api/v1/databases/connections/:id/dumps` | admin, password within 5 min (1006, checked by the helper) | `{ database? }` | `{ dumpId, filename }`. This server's PostgreSQL, MySQL, MariaDB (by socket or loopback), SQLite, MongoDB when it needs no login (`.archive.gz`), and Redis/Valkey when they let local clients in without a password (a whole RDB snapshot, `.rdb.gz`; `database` is ignored) |
| GET | `/api/v1/databases/dumps/:dumpId` | admin (the one who started it) | | The `.gz` download, streamed while the dump runs. Open within 10 minutes of starting it; the file is deleted once read or abandoned |
| GET | `/api/v1/databases/connections/:id/history` | viewer | | Your last 50 statements here (redacted): `[{ id, statement, durationMs, rowCount, createdAt }]` |
| GET | `/api/v1/databases/connections/:id/saved-queries` | viewer | | `[{ id, name, statement, createdAt }]`: yours |
| POST | `/api/v1/databases/connections/:id/saved-queries` | viewer | `{ name, statement }` | the saved query |
| DELETE | `/api/v1/databases/connections/:id/saved-queries/:savedId` | viewer | | `null` |
| GET | `/api/v1/databases/connections/:id/kv/databases` | viewer | | Key-value: `[{ index, keys }]` (Redis/Valkey `CONFIG GET databases` and `INFO keyspace`; Memcached one database) |
| POST | `/api/v1/databases/connections/:id/kv/scan` | viewer | `{ database, pattern?, type?, cursor? }` | `{ keys: [{ name, ref, binary, type, ttlMs }], cursor, scanned, unsupported }`: up to 200 keys found with `SCAN … MATCH … TYPE` (never `KEYS`), at most 50 calls per page. `ref` is the key's bytes in base64; `cursor` is empty when the scan is complete. Memcached lists through `lru_crawler metadump` and says why in `unsupported` when it can't |
| POST | `/api/v1/databases/connections/:id/kv/value` | viewer | `{ database, ref, cursor? }` | `{ name, ref, type, ttlMs, memoryBytes, length, text, binary, truncated, entries: [{ field, value, score, fields }], cursor }`: strings and RedisJSON as `text` (cut at 64 KB), hashes, lists, sets, sorted sets and streams as `entries`, 200 at a time |
| POST | `/api/v1/databases/connections/:id/kv/command` | viewer; changes need an admin, a read-write connection, `allowWrites` and the password within 5 min (1006) | `{ database, command, allowWrites?, confirm? }`: one console line; `FLUSHDB`/`FLUSHALL` need `confirm` (4111). Writes are audited as `databases.query` | `{ reply, durationMs, wrote }`; a server error is `reply: { error }`. Read-only needs the command's `readonly` flag (from `COMMAND INFO`); blocking, `@admin` and `@dangerous` commands, `KEYS`, `MONITOR`, `SUBSCRIBE`, `SELECT`, `MULTI` and the like are always refused. History keeps the command name with `?` for its arguments |
| POST | `/api/v1/databases/connections/:id/kv/changes/preview` | admin | `{ database, kind, ref?, newRef?, refs?, cellValue?, cellValues?, ttl?, field?, fields?, index?, score?, end? }`. `kind`: `key.set` (value, `ttl`: `keep`, `none` or seconds), `key.expire`, `key.rename` (`RENAMENX`), `key.delete` (up to 500 `refs`), `key.hashSet`/`hashDelete`, `key.listPush` (`end`: head or tail)/`listSet`, `key.setAdd`/`setRemove`, `key.zsetAdd`/`zsetRemove`. Keys travel as `ref` (base64 bytes). Memcached: `key.set` and `key.delete` only | `{ statement, destructive, reason? }`: the exact command, long values cut for display |
| POST | `/api/v1/databases/connections/:id/kv/changes` | admin, read-write connection, password within 5 min (1006) | same as preview, plus `confirm?` | `{ rowsChanged, statement }`: keys changed. Audited as `databases.change` with values replaced by `?`; a rename onto an existing key is refused (4113) |
| GET | `/api/v1/databases/driver-packs` | viewer | | `{ version, available, packs: [{ name: sqlserver \| oracle \| cassandra \| neo4j, label, driver, installed, bytes, driverVersion }] }`. `bytes` is the download's size from the release's signed `driver-packs.json` (null until it has been read; the list waits at most 5 s for it). `no-store` |
| POST | `/api/v1/databases/driver-packs/:name/install` | admin | | The pack's status, `installed: true`. Fetches `SHA256SUMS`, its signature, `driver-packs.json` and the pack from the panel's own release (`[updates] release_url`, else GitHub), verifies the signature with the built-in release key (or `[updates] release_pubkey`) and the checksums, then unpacks into `/var/lib/panel/driver-packs/<version>/<name>` and removes other versions' packs. 4131/4132 as above |
| GET | `/api/v1/databases/connections/:id/graph/schema` | viewer | `database?` | Graph: `{ databases, current, labels: [{ name, count }], relationshipTypes: [{ name, count }], propertyKeys }`; counts from Neo4j's count store, for up to 100 of each. `no-store` |
| POST | `/api/v1/databases/connections/:id/graph/items` | viewer | `{ database?, kind: nodes \| relationships, name, skip? }` | `{ nodes, relationships, ends, hasMore }`: 100 nodes with that label, or relationships of that type with their end nodes in `ends`. A node is `{ id, labels, properties }` (`id` is the `elementId`), a relationship `{ id, type, start, end, properties }`; properties are cells. `no-store` |
| POST | `/api/v1/databases/connections/:id/graph/neighbours` | viewer | `{ database?, nodeId }` | `{ center, nodes, relationships, truncated }`: up to 50 neighbours. `no-store` |
| POST | `/api/v1/databases/connections/:id/graph/query` | viewer; writes need an admin, a read-write connection, `allowWrites` and the password within 5 min (1006) | `{ database?, query, allowWrites?, confirm? }`: Cypher. `DROP`, and `DELETE`/`DETACH DELETE` with no `WHERE` or property map, need `confirm` (4111); writes are audited | `{ columns, rows, truncated, hasMore, rowsAffected, command, nodes, relationships, durationMs, wrote }`: up to 500 rows, and the nodes and relationships in them (up to 300) for the graph view. READ transaction unless `allowWrites`. History keeps the query with literals replaced by `?` |
| GET | `/api/v1/databases/connections/:id/documents/tree` | viewer | `database?` | Document: `{ databases, current, collections: [{ name, kind, estimatedCount }] }` |
| GET | `/api/v1/databases/connections/:id/documents/collection` | viewer | `database?`, `collection` | `{ ref, kind, estimatedCount, indexes: [{ name, keys, unique, sparse, expireAfterSeconds }], fields, options }`; `fields` are the most common top-level fields of a small sample |
| POST | `/api/v1/databases/connections/:id/documents/find` | viewer | `{ database?, collection, filter?, sort?, projection?, cursor? }` (Extended JSON text) | `{ documents: [{ id, json, truncated }], nextCursor }`: 100 at a time, keyset on `_id` without a sort, skip with one; `maxTimeMS` is the connection's time limit |
| POST | `/api/v1/databases/connections/:id/documents/query` | viewer; `$out`/`$merge` need an admin, a read-write connection, `allowWrites` and the password within 5 min (1006) | `{ database?, collection, operation: find \| aggregate \| count, body, allowWrites?, confirm? }`; `$out` needs `confirm` (4111), and writes are audited | `{ documents, hasMore, count, durationMs, wrote }`. `find` takes `{ filter, sort, projection, limit, skip }`, `aggregate` a pipeline, `count` a filter. History keeps the JSON with values replaced by `?` |
| POST | `/api/v1/databases/connections/:id/documents/changes/preview` | admin | `{ database?, collection, kind: document.replace \| document.insert \| document.delete, documentId?, documentJson?, documentIds? }`. Documents and ids are canonical Extended JSON text (a document up to 400,000 characters, up to 500 ids); a replace may not change `_id` | `{ statement, destructive, reason? }`: `replaceOne`, `insertOne` or `deleteMany({ _id: { $in } })` as it will run |
| POST | `/api/v1/databases/connections/:id/documents/changes` | admin, read-write connection, password within 5 min (1006) | same as preview, plus `confirm?` | `{ rowsChanged, statement }`: documents changed. A replace of a document that is gone is refused (4113). Audited with values replaced by `?`. CouchDB: a replace must carry the document's `_rev` and an insert must not; a stale `_rev` is refused (4113); a delete reads the current revisions and sends `_bulk_docs` |
| GET | `/api/v1/databases/connections/:id/search/indices` | viewer | | Search (Elasticsearch, OpenSearch): `{ indices: [{ name, health, status, docs, bytes, primaries, replicas, aliases, hidden }], clusterHealth }` from `_cat/indices`, `_cat/aliases` and `_cluster/health`. `no-store` |
| GET | `/api/v1/databases/connections/:id/search/index` | viewer | `index` | `{ name, docs, mapping, settings, fields }`: the mapping and settings as JSON text, `fields` the mapped field paths |
| POST | `/api/v1/databases/connections/:id/search/page` | viewer | `{ index, filterText?, cursor? }`: `filterText` is the search box (`simple_query_string`) | `{ hits: [{ id, index, score, json, truncated, version }], total, totalExact, nextCursor }`: 100 at a time, up to 10,000 deep. `version` is `seq_no:primary_term`. An index name may be a pattern (`logs-*`) or a list; names starting with `_` are refused |
| POST | `/api/v1/databases/connections/:id/search/query` | viewer | `{ index, searchBody }`: a query DSL body as JSON text | `{ hits, total, totalExact, aggregations, tookMs, durationMs }`: run with `_search` only (never a request typed by the user), `size` capped at 100, the connection's time limit sent as `timeout`. History keeps the body with values replaced by `?` |
| POST | `/api/v1/databases/connections/:id/search/changes/preview` | admin | `{ index, kind: search.replace \| search.insert \| search.delete, documentId?, version?, documentJson?, documents?: [{ id, version }] }`. One index by its own name (no pattern); up to 100 documents per delete | `{ statement, destructive, reason? }`: the requests as they will be sent |
| POST | `/api/v1/databases/connections/:id/search/changes` | admin, read-write connection, password within 5 min (1006) | same as preview, plus `confirm?` | `{ rowsChanged, statement }`. A replace or delete carries `if_seq_no`/`if_primary_term`, so a document changed since it was read is refused (4113). Audited as `databases.change` |
| GET | `/api/v1/databases/connections/:id/time-series/buckets` | viewer | | Time series (InfluxDB 2): `{ org, buckets: [{ name, retentionSeconds, system }] }`. The connection's `database` is the organisation (empty: the login's first) |
| GET | `/api/v1/databases/connections/:id/time-series/measurements` | viewer | `bucket` | `["cpu", …]`: measurements with points in the last 30 days |
| GET | `/api/v1/databases/connections/:id/time-series/measurement` | viewer | `bucket`, `measurement` | `{ bucket, measurement, fields, tags }` |
| POST | `/api/v1/databases/connections/:id/time-series/latest` | viewer | `{ bucket, measurement, rangeSeconds }` (60 s to a year) | `{ columns, rows, truncated, hasMore }`: the newest 200 points across its series, newest first |
| POST | `/api/v1/databases/connections/:id/time-series/query` | viewer; writes need an admin, a read-write connection, `allowWrites` and the password within 5 min (1006) | `{ language: flux \| influxql, statement, bucket?, queryId?, allowWrites?, confirm? }`. Read-only Flux may import only reading packages and never calls `to()`/`wideTo()`; read-only InfluxQL is `SELECT` (no `INTO`), `SHOW` or `EXPLAIN`. InfluxQL `DROP`/`DELETE` need `confirm` (4111) | `{ columns, rows, truncated, hasMore, durationMs, wrote }`: up to 5,000 rows. History keeps `flux:`/`influxql:` and the text with literals replaced by `?`; writes are audited as `databases.query` |
| POST | `/api/v1/databases/connections/:id/time-series/query/:queryId/cancel` | viewer | | `{ cancelled }`: aborts the running request |
| POST | `/api/v1/databases/connections/:id/time-series/changes/preview` | admin | `{ bucket, kind: points.write \| points.delete, lineProtocol?, precision?: s \| ms \| us \| ns, start?, stop?, predicate? }`. Up to 5,000 points per write; `start`/`stop` are RFC 3339 | `{ statement, destructive, reason? }`. A delete is always destructive |
| POST | `/api/v1/databases/connections/:id/time-series/changes` | admin, read-write connection, password within 5 min (1006) | same as preview, plus `confirm?` (a delete needs the bucket's name: 4111) | `{ rowsChanged, statement }`: points written (a delete reports 0). Audited as `databases.change`; the predicate is not kept |
| GET | `/api/v1/databases/connections/:id/health-tabs` | viewer | | `{ overview, activity, endQuery, endModes, users }`: which of the health tabs this engine has and which ways `end` accepts (`cancel`, `terminate`). SQLite and Memcached: Overview only; Redis/Valkey: `terminate`; MongoDB: `cancel` |
| GET | `/api/v1/databases/connections/:id/overview` | viewer | | `{ version, uptimeSeconds, databases: [{ name, bytes, items? }], connections: { used, max } \| null, health: [{ label, value, unit, hint, warn }], replication: { role, lagSeconds, replicas }, notes, update: { package, installed, candidate, sameMajor } \| null }`. PostgreSQL: cache hit rate, deadlocks, rollbacks; MySQL/MariaDB: buffer pool hit rate, slow queries, failed logins; SQLite: free space and journal mode; Redis/Valkey (`INFO`): memory used, evicted keys, keyspace hit rate, last save, keys per database in `items`; MongoDB (`serverStatus`, `dbStats`): opcounters, WiredTiger cache, memory, replica set; Memcached (`stats`): memory used, hit rate, evictions, items; ClickHouse: mark cache hit rate, parts per partition, replicas; Elasticsearch/OpenSearch: cluster health, unassigned shards, JVM heap; CouchDB: `_up` and database file sizes; InfluxDB: `/health` and uptime from `/metrics`. A figure the account may not read becomes a note. `update` is a newer apt package for an engine the panel installed on this server (helper `databases.updates`, cached 10 minutes), `null` otherwise. Read-only, 10 s limit per statement. `no-store` |
| GET | `/api/v1/databases/connections/:id/activity` | admin | | `{ running: [{ id, user, database, client, state, waiting, ageSeconds, query }], slow: { available, source, howToEnable, queries }, notes }`. Running queries exclude the panel's own; slow ones come from `pg_stat_statements` or `performance_schema` when on (`howToEnable` says how otherwise). Redis/Valkey: connected clients (`CLIENT LIST`, command name only) and `SLOWLOG GET 20`; MongoDB: `currentOp` and `system.profile` when the profiler is on. `no-store` |
| POST | `/api/v1/databases/connections/:id/activity/:target/end` | admin, password within 5 min (1006), whatever the connection's mode | `{ mode: cancel \| terminate }` | `{ ended }`: `false` when it had already finished. `cancel` stops the statement (`pg_cancel_backend`, `KILL QUERY`), `terminate` closes the session (`pg_terminate_backend`, `KILL`; Redis/Valkey `CLIENT KILL ID`). MongoDB's `cancel` is `killOp`. `:target` is a number for PostgreSQL and MySQL/MariaDB and ClickHouse's `query_id` (letters, digits, `_.:-`, up to 128). A mode not in the engine's `endModes` is refused (400). Recorded in the audit log (`databases.queryEnd`) |
| GET | `/api/v1/databases/connections/:id/users` | admin | | `{ users: [{ name, host, canLogin, superuser, attributes }], notes }`. Read-only: accounts are made with the `postgres-database` / `mariadb-database` recipes. `no-store` |

### Logs

The journal, log files and scheduled jobs (Phase 5), admin only: logs and
crontabs can hold secrets. Files open only beneath `/var/log`,
`/root/.pm2/logs` and `/home/<user>/.pm2/logs`, with `openat2(RESOLVE_BENEATH)`,
so a link can't lead elsewhere (403).

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/logs/journal` | admin | `lines` (1 to 5000, default 300), `unit?`, `priority?` (0 to 7: that level and worse), `since?` (`15m`, `1h`, `6h`, `24h`, `7d`, `boot`), `after?` (a cursor) | `{ entries: [{ time, unit, priority, message }], cursor? }`, oldest first. Pass `cursor` back as `after` to get only newer lines (following); with nothing new the same cursor comes back |
| GET | `/api/v1/logs/files` | admin | | `{ files: [{ path, size, modified, group: system \| nginx \| pm2 \| other }] }`, newest change first, at most 2,000. Compressed rotations and binary login records are left out |
| GET | `/api/v1/logs/file` | admin | `path`, `lines` (1 to 5000, default 300) | `{ path, size, text, truncated? }`: the newest lines, read from at most the last 2 MB. 404 for a missing file |
| GET | `/api/v1/logs/schedules` | admin | | `{ timers: [{ unit, activates, next?, last? }], cron: [{ source, user, schedule, command }] }` from `systemctl list-timers`, `/etc/crontab`, `/etc/cron.d` and `/var/spool/cron/crontabs` |

Each site's Nginx logs go to `/var/log/nginx/<domain>.access.log` and
`.error.log` (sites saved before v0.6 use the shared files until applied again).

### Firewall

UFW's rules (Phase 5). The helper refuses (409) deleting the last rule that
lets SSH in (per IP version) and denying an SSH port. Changes are audited.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/firewall/rules` | viewer | | `{ installed, active, rules: [{ number, to, action, from, v6, ssh? }], sshPorts }` from `ufw status numbered`; `ssh` marks rules that let SSH in |
| POST | `/api/v1/firewall/rules` | admin, password within 5 min (1006) | `{ action: allow \| deny \| limit, port, proto: tcp \| udp \| any, from? }` (`from`: an address or CIDR) | `{ rules }` after the change |
| DELETE | `/api/v1/firewall/rules/:number` | admin, password within 5 min (1006) | | `{ rules }` after the change; 404 for a number that no longer exists |

### Tools

The command-line tools Panel offers, one card each (Phase 5). The helper
describes each tool (package, command, examples, settings recipe) and detects
it live with `dpkg-query` and `apt-cache policy`. Installing, removing and
per-account settings are recipes, applied through the Recipes routes like
every other change, so they are previewed, journaled and undoable: `tool`
(`{ tool }`), `tool-remove` (`{ tool }`, blocked when apt would also remove
another package), `git-config`, `tmux-config`, `vim-config`, `nvim-config` and `htop-config` (`{ user, ... }`,
root refused), and `neovim-release` (the official release in `/opt/nvim`).

`htop-config` (`{ user, tree_view, show_program_path, highlight_base_name,
hide_userland_threads, hide_kernel_threads, color_scheme, delay, meters,
columns }`, each `keep` by default) changes only those keys in the account's
existing `~/.config/htop/htoprc`, in the form the file already uses (htop 2's
`left_meters` or htop 3's `column_meters_0` and `screen:Main`), keeping every
other line. It is blocked until htop has written the file once, written as
the account through any link, and refused at apply time when htop rewrote
the file after the preview.

A tool's config files (`~/.vimrc`, `~/.tmux.conf`, `~/.gitconfig`,
`~/.curlrc`, `~/.wgetrc`, `~/.config/htop/htoprc`, and `init.lua` plus any
`.lua`/`.vim` file under `~/.config/nvim`) are read and written by the
helper as the account itself, never as root, so a link into a dotfiles
folder stays a link and the file keeps its owner and mode. Saving keeps the
previous version root-only in `/var/lib/panel/tool-config-backups/` (the
last 10 per file) and is refused (409) when the file changed since it was
opened.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/tools` | viewer | | `{ tools: [{ id, name, package, command, purpose, about, examples: [{ command, what }], installed, source: apt \| release \| manual \| snap \| none, version, candidate, path, settings, release, config }] }`. `manual` and `snap` tools are on PATH without an apt package; Panel leaves them alone |
| GET | `/api/v1/tools/config?tool=&user=&path=` | admin | | `{ user, home, path, files: [{ path, exists }], exists, content, sha256, folder, extensions }`. `path` is relative to home, empty for the tool's main file; `sha256` is `missing` for a file that doesn't exist yet. Root and system accounts are refused; files over 256 KB or not text aren't opened |
| PUT | `/api/v1/tools/config` | admin + CSRF + password within 5 min (1006) | `{ tool, user, path, configFile, baseSha256 }` | `{ saved, sha256, backup? }`. 409 when the file changed since `baseSha256`; only the tool's own files, or a new `.lua`/`.vim` file inside its folder |

### SSH access

Server setup › Access › SSH access (Phase 8.1). Reads go through the routes
below; every change is a recipe in the `access` group, applied through the
Recipes routes (previewed, journaled, undoable, admin with the password
within 5 minutes). Root is refused.

- `ssh-key-add` (`{ username, key }`): one line added to `~/.ssh/authorized_keys` (0600, `.ssh` 0700, both owned by the account).
- `ssh-key-remove` (`{ username, fingerprint, confirm, allow_passwords }`): backs the file up and removes only that key's lines, keeping every other byte. A key Panel didn't add needs `confirm` set to the account name. Blocked when it is the account's last key and password login is off for it, unless `allow_passwords` turns password login on in the same change; warns when the key logged in within the last 24 hours.
- `ssh-password-login` (`{ username, mode: default | allowed | not-allowed, confirm }`): one `Match User` block per account in `/etc/ssh/sshd_config.d/99-panel-users.conf` (see ARCHITECTURE.md › SSH access). `not-allowed` needs a key; for an admin, a key login in the last 7 days. A non-admin with no key needs `confirm`. `allowed` needs a password that can log in and warns when fail2ban or a ufw `limit` rule is missing. Blocked when a Match block in another file decides the setting, and when no admin would be left able to SSH in. Applying runs `sshd -t`, reloads (never restarts) ssh and checks `sshd -T -C` for every listed account and one unlisted one; a mismatch rolls the job back.

The browser reads public key files itself (at most 16 KiB; private keys,
`.ppk` files and files with more than one key are refused before anything is
sent) and works out the SHA256 fingerprint the same way `ssh-keygen -lf` does.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/ssh-access` | viewer | | `{ installed, serverDefault, ports, hostKeys: [{ type, fingerprint }], dependsOnAddress, accounts: [{ user, admin, choice, passwordLogin, otherRule?, passwordUsable, keys }] }`. `passwordLogin` is what `sshd -T -C` decides for the account; `otherRule` names a file whose Match block decides it instead of Panel's. A viewer sees only their own account |
| GET | `/api/v1/ssh-access/keys?user=` | viewer (own account; admin for any) | | `{ user, path, keys: [{ type, comment, fingerprint, options, addedByPanel, lastUsedAt?, lastUsedFrom? }] }` from `~/.ssh/authorized_keys` and sshd's journal |
| GET | `/api/v1/ssh-access/login-check?user=&fingerprint=&since=` | viewer (own account; admin for any) | | `{ found, at?, from? }`: the latest key login with that fingerprint in sshd's journal (the last 7 days, or since `since`, an ISO time) |

Helper methods: `ssh.access`, `ssh.keys`, `ssh.keyLoginCheck` (viewer, with
the same own-account rule). Recipe step kinds: `ssh.key`, `ssh.keyRemove`,
`ssh.userPasswordAuth` and `ssh.accessCheck` (the `sshd -T -C` check after
the reload).

### Your account and terminal

Settings › Your account and terminal (Phase 6). No routes of its own: each
item is a recipe in the `terminal` group, applied through the Recipes routes
(previewed, journaled, undoable, admin with the password within 5 minutes),
for the logged-in account unless an admin picks another; root is refused.

- `user-shell` (`{ user, shell: bash | zsh }`): `usermod --shell`, zsh installed first.
- `default-editor` (`{ user, editor: nano | vim | neovim, system }`): `EDITOR`/`VISUAL` in Panel's block of `~/.bashrc` and `~/.zshrc`, git's `core.editor`, and with `system` the `editor` alternative (`update-alternatives --set`).
- `user-rename` (`{ user, name }`): `usermod -l` with the home folder moved when it is `/home/<user>`, the account's own group (`groupmod -n`) and its crontab. Blocked while any process runs as the account or it owns apps deployed by Panel; sudo rules in `/etc/sudoers.d` naming it are listed as a warning.
- `zsh-setup` (`{ user, theme, plugins }`): Oh My Zsh, Powerlevel10k or Pure, and zsh-autosuggestions, zsh-syntax-highlighting, zsh-completions, cloned as the account at pinned commits, loaded from a block at the top of `~/.zshrc`.
- `terminal-profile` (`{ user, prompt, aliases, env, path }`): the `aliases`, `envvars` and `paths` input types are one entry per line, checked line by line; written into Panel's `profile` block.
- `login-message` (`{ hide, health }`): `chmod -x`/`+x` on Ubuntu's `/etc/update-motd.d` parts, and Panel's own `60-panel-health` part.
- `dotfiles` (`{ user, repo }`): the repository is cloned read-only as the account while planning (no checkout), and each top-level dotfile becomes a previewed file change; replaced files are backed up.

Panel's lines in a shell file sit between `# >>> panel: <name> >>>` and
`# <<< panel: <name> <<<`; nothing outside them is rewritten.

### Panel address

Settings › Panel address (Phase 6, admins). No routes of its own: the
`panel-domain` recipe (`{ domain, staging, file_name?, custom_config? }`,
group `panel`; the last two as on the site recipe: a short file name,
`panel` for panel.example.com, and the last-step editor) plans the
panel's own site through the Sites engine, after the same DNS, port and
certificate checks as any site. Nginx forwards only `<base>/` to the
panel's HTTPS listener on `127.0.0.1:<port>` (self-signed, so
`proxy_ssl_verify off` on that loopback hop) with the WebSocket headers;
every other path answers 404. Unlike other sites, its certificate is got
first and the vhost is written with its HTTPS lines already in (certbot
never edits it), so the panel is never served over plain HTTP; port 80
only redirects. `X-Forwarded-For` is set to the client's address, which the
API reads through `server.trust_proxy`'s default (loopback trusted). The
panel keeps listening on its own address and port; the job's last step asks
`https://<domain><base>/api/v1/liveness` for 200. One domain at a time;
deleting the site (Sites › Delete, or undoing the job) leaves the panel as
it was.

### Updates

Updating the panel from Settings → Updates (Phase 5). The API asks GitHub for
the newest release once a day (a minute after it starts, then every 24 hours)
unless `[updates] check = false` in the config. The helper runs the running
release's own installer (`install.sh --version V --yes`, what `panelctl
update` runs) in a transient systemd unit, so it outlives the restart of
`panel-api` and `panel-helper`: signature check, database backup, health
check and rollback included. Its record, log and exit code stay in
`/var/lib/panel/updates/` (the last 10).

For testing only, `[updates]` also takes `latest_url` (where the check asks
instead of GitHub), `release_url` and `release_pubkey` (where the installer
downloads releases and the public key it verifies them with). All three or
none, https only; the installer also requires `config.toml` and the key file
to be writable by root alone, and warns whenever they are used. The update
container test (`installer/test/run-update-test.sh`) uses them.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/updates` | session | | `{ current, checkEnabled, checkedAt, latest: { version, notes, url, publishedAt } \| null, error, available }`. A failed check sets `error` and never reads as up to date |
| POST | `/api/v1/updates/check` | admin + CSRF | | The same, after asking GitHub now |
| POST | `/api/v1/updates/apply` | admin + CSRF + password within 5 min (1006) | `{ version }` | 202 `{ id }`. Only the release the last check found (409 otherwise); 409 while a setup job or another update runs |
| GET | `/api/v1/updates/status` | admin | | `{ version, last?: { id, from, to, startedAt, running, exitCode?, log } }`. `version` is what runs now; `exitCode` 0 means updated, anything else failed and was rolled back. Expect failed requests while the update restarts the panel (everyone is logged out) |

### Alerts

Alert rules checked once a minute inside the API (Phase 6). A rule that finds
a problem sends one message to every channel that is on, and one more when
it clears; what is alerting is kept in SQLite, so a restart sends nothing
twice. Kinds: `disk` (`threshold` %, optional `target` mount), `cpu`
(`threshold` %, `durationMinutes`), `unit_failed`, `container_exited` (a
non-zero exit code, or dead), `site_down` (the panel's enabled sites,
requested by their address; two failed checks in a row or an answer of 500+),
`certificate` (under 14 days left, or certbot's renewal unit failed), and
`database_down` (each saved PostgreSQL, MySQL or MariaDB connection, tried
every 5 minutes with a 10 s limit; it fires after two failed tries in a row
and clears on the next success).
`target` names one unit, container, domain or connection id; empty watches
them all.
Failed units, stopped containers and the sites come from the helper's
`alerts.facts`, a public method (the checker has no session) that returns
only those facts; a source it couldn't read leaves its rules' alerts as they
were instead of resolving them.

Channels: `email` (SMTP through nodemailer: `host`, `port`, `security`
`tls|starttls|none`, `username`, `from`, `to[]` up to 5), `telegram`
(`chatId`) and `webhook` (a JSON POST with `text`, `content`, `state`,
`title`, `message`, `server`, `at`). `secret` is the SMTP password, the bot
token or the webhook URL: never returned (only `secretSet`, and a webhook's
host as `hint`), never logged, removed from delivery errors; left out on an
update, the stored one is kept.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/alerts` | viewer | | `{ rules: [{ id, kind, name, threshold, durationMinutes, target, enabled, createdAt }], channels: [{ id, kind, name, enabled, settings, secretSet, hint }], firing: [{ ruleId, subject, since, message }], events: [{ id, ruleId, ruleName, subject, state: firing \| resolved \| test, message, at, delivered, errors }] }` (the newest 50 events; 500 are kept) |
| POST | `/api/v1/alerts/rules` | admin + CSRF | `{ kind, name, threshold?, durationMinutes?, target?, enabled }` | The rule. A CPU rule needs both numbers; disk defaults to 90%. Up to 50 rules |
| PUT | `/api/v1/alerts/rules/:id` | admin + CSRF | the same | The rule. Its current alerts are dropped (no "resolved" is sent) |
| DELETE | `/api/v1/alerts/rules/:id` | admin + CSRF | | `null` |
| POST | `/api/v1/alerts/channels` | admin + CSRF | `{ kind, name, enabled, host?, port?, security?, username?, from?, to?, chatId?, secret? }` | The channel, without its secret. Up to 10 |
| PUT | `/api/v1/alerts/channels/:id` | admin + CSRF | the same; `kind` can't change | The channel |
| DELETE | `/api/v1/alerts/channels/:id` | admin + CSRF | | `null` |
| POST | `/api/v1/alerts/channels/:id/test` | admin + CSRF | | `{ sent: true }`, or 503 (4001) with why it failed |

### Live socket

`GET <base>/api/v1/live` with a WebSocket upgrade. Push-only: changes still
go through REST.

- **Handshake:** needs the session cookie (else HTTP 401, code 1001) and an
  `Origin` equal to the panel's host (else 403, code 1008; browsers always
  send it). The IP allowlist applies as on every request. The socket does
  not extend the session: it closes when the session ends.
- **Client → server** (text, at most 8 KiB, at most 20 per 10 s):
  `{ "type": "subscribe" | "unsubscribe", "topic": "metrics.live" }`, or a
  stream's open and close (below). Anything else is answered with
  `{ "type": "error", "message" }`.
- **Server → client:** `{ "type": "event", "topic": "metrics.live", "data": <snapshot> }`
  every 2 s, plus the latest snapshot right after subscribing. The snapshot
  has the same shape as `GET /metrics/current`.
- **Streams** replace a page's polling while the socket is up (the page
  polls again when it drops). Open with
  `{ "type": "streamOpen", "id": "<1-40 of A-Z a-z 0-9 _ ->", "kind", "params" }`,
  close with `{ "type": "streamClose", "id" }`. `params` are flat and are
  checked with the same rules as the REST route's query:

  | kind | params (as the REST query) | min role | read every | sends |
  |---|---|---|---|---|
  | `journal` | `GET /logs/journal`'s, with `after` = the last cursor | admin | 2 s | `{ entries, cursor }`, only when there are new lines |
  | `logFile` | `path`, `lines` (`GET /logs/file`) | admin | 3 s | the file's answer, only when it changed |
  | `containerLogs` | `id`, `lines` (`GET /docker/containers/:id/logs`) | admin | 3 s | `{ text }`, only when it changed |
  | `containerStats` | none | viewer | 5 s | `{ stats }` |
  | `job` | `id`, `after` (`GET /jobs/:id`) | admin | 1 s | `{ job, lines, next }`: the first answer, then new lines; ends when the job does |

  Server → client: `{ "type": "stream", "id", "data" }`;
  `{ "type": "streamError", "id", "message" }` when one read fails (it keeps
  trying); `{ "type": "streamEnd", "id", "reason", "code"? }` when it stops
  for good (`code` 403 not allowed, 400 bad params, 404 gone, 429 too many
  streams; no code when a job finished). Each read goes through the helper
  with the session's ticket, as the REST route does. **Backpressure:** while
  the client has more than 1 MiB unread, nothing is read and no cursor moves,
  so nothing is lost. At most 8 streams per account (across its tabs) and
  100 in all.
- **Close codes:** `4001` session ended (go to login) · `1001` panel
  restarting (reconnect) · `1013` too many sockets (8 per session, 100 in
  all; reconnect later) · `1008` bad behaviour (flooding).
- Every 30 s the server pings (sockets that never answer are dropped) and
  re-checks each session.

### Code editor language servers

The project's own TypeScript (`typescript-language-server`, bundled with the
panel, over the project's `node_modules/typescript`) and ESLint (a small
server bundled with the panel, over the project's `node_modules/eslint`),
started by the helper as the folder's owner through `systemd-run` (never
root; memory capped at 1.5 GB and 768 MB). The same folder rules as Files
apply. A server that can't run is not an error: `running: false` with a
plain-words `reason` (no `node_modules`, no `typescript`/`eslint` package, a
folder root owns, too many running: 6 on the server, 4 per person). Stopped
after 20 minutes without edits, or 1 minute after the browser stops reading.
Opening the same folder and server again replaces the old one.

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| POST | `/api/v1/editor/lsp` | admin + CSRF | `{ dir, server: typescript \| eslint }` | `{ id?, running, reason? }` |
| POST | `/api/v1/editor/lsp/:id/messages` | admin + CSRF | `{ lspMessages: string[] }` (LSP JSON-RPC messages, at most 200, each under 900,000 characters; the body limit is 3 MB on this route only) | `{ accepted }`. The helper passes only the methods the editor needs (initialize, document sync, completion, hover, definition, ...) and refuses any `file://` URI outside the folder (400). 404 for another person's server |
| DELETE | `/api/v1/editor/lsp/:id` | admin + CSRF | | `{ stopped }` |

`GET <base>/api/v1/editor/lsp/:id/stream` with a WebSocket upgrade carries
the server's messages to the browser (messages to the server go through the
POST above, so they get CSRF and role checks). Same handshake rules as the
live socket, plus admin (else 403). Server → client only:
`{ "t": "lsp", "messages": [<JSON-RPC text>] }` and
`{ "t": "state", "running": false, "reason" }`. Close codes: `1000` the
server stopped · `4001` session ended · `1013` too many streams (8 per
session, 24 in all) · `1008` the client sent something. Closing the socket
stops the server. Helper methods: `lsp.start`, `lsp.send`, `lsp.receive`
(long poll, up to 20 s, on its own helper connection), `lsp.stop`.

### Browser terminal

The logged-in account's own login shell (`-bash`, `-zsh` from
`/etc/passwd`), the same as `ssh you@server`, run by the helper on a
pseudo-terminal in its own transient systemd service with a PAM session
(`/etc/pam.d/panel-terminal`: it shows in `who` and `loginctl`, gets
`XDG_RUNTIME_DIR`, follows `limits.conf`). Off until an admin turns it on in
Settings › Access (stored by the helper in `/var/lib/panel/terminal.json`;
no file means off). At most 4 terminals per person and 10 per server. A
terminal belongs to the panel login that opened it: logging out, ending the
session in Settings › Sessions or changing the password ends it (`SIGHUP` to
the shell's session, `SIGKILL` 5 s later); so do 30 minutes without typing
(a setting, 5 to 30), 15 minutes with no tab showing it, and the login's
12-hour limit. Typing counts as panel activity. When the shell ends,
systemd stops everything it started, a tmux server or `setsid` job too
(`KillMode=control-group`, which systemd requires with a PAM session). Keystrokes are never recorded; with recording on (off by default),
output goes to `/var/lib/panel/recordings/*.cast` (asciinema v2, root only,
kept 30 days).

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/terminals` | session | | `{ status: { enabled, allowed, reason?, canRoot, recording, idleMinutes, maxPerPerson, maxPerServer }, terminals: TerminalInfo[] }`: this login's running terminals, attached or not. `TerminalInfo` is `{ id, account, root, dir, shell, cols, rows, startedAt, attached, detachedAt?, lastInputAt, recording }` |
| POST | `/api/v1/terminals` | session + CSRF + password within 5 min (1006) + the two-step code when the account has one and none was given in the last 5 minutes (1010) | `{ mode: self \| root, dir?, home?, cols, rows, totpCode? }` | `{ terminal, resumeKey, ticket, notice? }`. `root` is admins only (403). `dir` ("Open terminal here") is the shell's working folder, never typed into it; without it the shell starts in `/`, or the home folder with `home: true`. A folder the account can't enter starts in `/` with a `notice`. 403 while the terminal is off or the account isn't allowed; 409 at the caps or for a `nologin` shell. `resumeKey` stays in the browser (localStorage) to reattach; `ticket` opens the stream once, within 30 s |
| POST | `/api/v1/terminals/:id/attach` | session + CSRF | `{ resumeKey }` | `{ ticket }` for a reload or a dropped connection, no password. 404 once the terminal has ended. A wrong `resumeKey` is refused when the stream attaches (close `4003`) |
| DELETE | `/api/v1/terminals/:id` | session + CSRF | | `{ closed }` (false when it had already ended) |
| GET | `/api/v1/terminals/settings` | admin | | `{ enabled, admins, accounts, idleMinutes, recording }` |
| PUT | `/api/v1/terminals/settings` | admin + CSRF + password within 5 min (1006) | `{ enabled, admins, accounts, idleMinutes, recording }` (`admins`: the sudo/admin/wheel groups may use it; `accounts`: others by name, at most 64; `idleMinutes` 5-30) | the saved settings. Open terminals keep running; the next one follows the new rules |

`GET <base>/api/v1/terminals/:id/stream?ticket=` with a WebSocket upgrade
carries one terminal, separate from the live socket. The handshake checks
`Origin` and the session cookie as the live socket does, and spends the
one-time ticket (403 when it is missing, used, past 30 s or from another
session); the helper then checks the terminal is this login's and the
resume key. Server → client: first a text frame
`{ "type": "attached", "terminal": TerminalInfo, "replayBytes" }`, then
binary frames of output (the kept output, at most the last 1 MiB, first).
Client → server: binary frames of typing (at most 8 KiB each, the WebSocket
limit for every socket) and text frames `{ "type": "resize", "cols", "rows" }`.
While the browser is behind, the API stops reading the helper's stream and
the helper stops reading the PTY. Close codes: `1000` the terminal ended
(the reason is the last line of output) · `1001` the API is restarting ·
`1008` something other than a resize as text, or a flood of typing · `1011`
the helper isn't answering · `1013` too many streams (8 per session, 20 in
all) · `4001` session ended · `4003` refused (wrong resume key, not allowed)
· `4004` no such terminal · `4008` another tab took it over. Anything but
`1000`, `4001`, `4003`, `4004` and `4008` reattaches with backoff. Helper
methods: `terminal.status`, `terminal.settings`, `terminal.settingsSet`
(destructive), `terminal.open` (destructive), `terminal.attach` (after its
answer line the helper connection carries raw bytes), `terminal.resize`,
`terminal.close`, `terminal.list`.

### Databases: helper methods (Phase 7.1, 7.3)

The API calls these; the browser never reaches the helper.

| Helper method | Role | What it does |
|---|---|---|
| `databases.discover` | admin | Databases on this server: listening servers matched to their process (version from dpkg, never by logging in), running containers from known images with a published port, SQLite files under `/var/www`, `/srv` and `/home` |
| `databases.accessPreview` | admin | The statements `accessCreate` would run on a local PostgreSQL, MySQL, MariaDB, Redis, Valkey or MongoDB, password shown as `********`, and `adminLogin` when an admin login is needed |
| `databases.accessCreate` | admin, re-auth | Creates or resets `panel_ro` / `panel_rw` and returns `{ user, password, host: 127.0.0.1, port, socket }`. The API stores the password encrypted and never shows it. `socket` is empty for PostgreSQL (Debian's peer rule keeps other accounts off its socket); MySQL/MariaDB return `/run/mysqld/mysqld.sock`. Redis/Valkey get an ACL user (`~* +@read +@connection -@dangerous`; write adds `+@write -@admin`) saved with `ACL SAVE` or `CONFIG REWRITE`; MongoDB a user in `admin` with `readAnyDatabase` or `readWriteAnyDatabase`. Both run through `redis-cli`/`valkey-cli`/`mongosh` on the discovered loopback port. When the server asks for a password, the optional `adminUser`/`adminPassword` log in on stdin (never argv), are scrubbed from any output and are not kept; without them it is refused with the reason: the helper never reads a database's own password files |
| `databases.accessDrop` | admin, re-auth | Removes that account (`dropped: false` when it was already gone) |
| `databases.sqliteQuery` | viewer | One statement on a discovered SQLite file, run as the file's owner by `api/apps/api/dist/workers/sqlite-worker.js`. At most 25 s (the helper's call limit), blobs as `"base64:..."`, integers past 2^53 as strings. Viewers always get a read-only open |
| `databases.dumpStart` | admin, re-auth | Starts `pg_dump` (as `postgres`), `mariadb-dump`/`mysqldump --single-transaction` or `sqlite3 -readonly .dump` (as the file's owner) or `mongodump --archive` (only when MongoDB needs no login; no password files are written) or `redis-cli --rdb` (only when Redis/Valkey needs no password; written into a 0700 temp folder that is removed afterwards) into a gzip file (0600) under the helper's state folder. At most 2 at once, 2 hours each. Audited as `databases.dump` |
| `databases.updates` | viewer | `{ updates: [{ engine, package, installed, candidate, sameMajor }] }`: newer versions in `apt-cache policy` for engines the panel installed (from the change journal), compared like dpkg. Read-only |
| `databases.dumpRead` | admin (the starter) | `{ dumpId, offset }` → up to 512 KiB base64, `done`, `size`, `error`. The file is removed when the last chunk is read or the dump failed |
| `databases.dumpDelete` | admin (the starter) | Stops the dump and removes its file |
| `audit.record` | admin | `{ action: databases.*, target, detail, rows }` written to the audit log with the user from the ticket. The API calls it after each change or write query |

Every other path under the base path serves the web app (`index.html` with
the base path filled in), so client-side routes survive a reload.

Failed logins log `panel login failed user=<u> ip=<ip> reason=<r>` to the
journal, in a shape a fail2ban filter can match on `ip=<HOST>` (the panel
does not ship that filter yet).
