# Security policy

Panel runs a root process on the servers it manages, so security reports get the highest priority.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through GitHub's "Report a vulnerability" (Security Advisories) on this repository. Include the version, the steps to reproduce, and the impact you expect.

You will get an acknowledgement within 3 working days. We aim to ship a fix for critical issues within 14 days and to credit reporters, unless you prefer otherwise.

## Scope

Highest priority:

- `apps/helper`: anything that lets a caller run code or read/write files as root beyond the declared method list, bypass the SO_PEERCRED check, or skip ticket/role checks.
- `installer`: anything that changes or restarts software the installer did not add.
- Authentication: login bypass, session fixation, CSRF, brute-force protection bypass, skipping two-step login, re-authentication or the IP allowlist.
- Secrets (passwords, `.env` values, alert channel tokens, TOTP secrets) reaching a response, a log line or the audit log.
- Files and processes run as a user: the code editor, tool config editor and language servers must act as the folder's or account's owner, never root, and never outside the folder.
- Updates: anything that installs a release whose signature doesn't check out.

Out of scope: what the server's owner can already do as root over SSH, attacks that need the `panel` service account or root already, denial of service by an admin, and bugs in the software Panel installs (report those upstream).

Only the latest release gets fixes; Settings › Updates (or `panelctl update`) moves a server to it with a signature check and automatic rollback.

Reviewers: the design, trust boundaries and where to look first are in [docs/security-review-scope.md](docs/security-review-scope.md).

## Root login

Root may log in to the panel by default (`allow_root = true`, written by the
installer since Phase 8.2), so a server that only has root, or someone who
works as root, can use the panel without extra steps. Installs made before
that keep the `allow_root = false` their installer wrote: updates never
change it.

Root is a big target: bots try `root` with common passwords on every login
page they find, and a named sudo user makes the audit log say *who* did
something. So, while root may log in:

1. **The claim token** guards the first login on a fresh install.
2. **Login rate limits and lockout** slow password guessing, per account.
3. **Two-step login** (TOTP) is there for root as for anyone.
4. **A switch to turn it off**: Settings › Access, "Allow root to log in to
   the panel" (re-auth, audited). It is refused unless another admin account
   can log in (in an admin group, with a usable password), and it ends root's
   open panel sessions. After the wizard creates an admin user, Server setup
   suggests it; the panel never turns it off by itself.
   `sudo panelctl allow-root on|off` is the way back in over SSH.

This is the panel only. SSH root login is `PermitRootLogin`, turned off by
the Secure SSH recipe; each is its own choice.

**Setup mode.** A fresh VPS often has only `root`. When the installer finds
no account besides root in `sudo`, `admin` or `wheel` that has a password
(the panel logs in with passwords; Ubuntu cloud images' `ubuntu` sudoer has
only SSH keys), it writes
`/var/lib/panel/setup-mode`. While that file exists, root may log in, always
with the claim token, and that session can only create the admin account
(the helper refuses every other change). When the account exists (its job
succeeds, or any admin logs in), the helper deletes the marker and the claim
token and logs root's setup sessions out; from then on root is refused like
on any other server where root login is off. A server that already has an
admin account never enters setup mode. Setup mode's limits only apply while
root login is off: with it on, root's session is a normal admin one.

## Design rules we hold ourselves to

- The web API runs unprivileged and never runs shell commands.
- The helper accepts only methods declared in `packages/protocol/schema/methods.json`, decodes requests strictly (unknown fields are rejected), and runs programs only through `internal/execx` (absolute paths, no shell, clean environment, timeouts).
- The panel only serves HTTPS outside development.
- Recipes are data compiled into the helper. They can only use the helper's step kinds, insert validated inputs, and write inside fixed folders (drop-in config directories, `/etc/nginx/sites-available`, web roots under `/var/www` and `/srv`).
- Nothing downloaded at run time decides what is trusted. Docker's apt key and Go's release checksums are built into the helper. A download whose size or sha256 differs is deleted before use. nvm 0.42.0 ships inside the helper (MIT, `apps/helper/internal/recipes/nvm/`), not fetched by an install script.
- Root never runs code a user can edit. nvm, Node.js, npm and PM2 run as the user they are installed for (a `systemd-run --uid` unit with `NoNewPrivileges`). PM2's boot unit runs as that user too, and the panel writes it instead of running `pm2 startup` as root. Database statements run as `postgres` (peer authentication) or root over MariaDB's socket.
- Passwords never reach a command line, the change journal or the plan fingerprint. A new account's password goes to `chpasswd` on stdin. A database password is hashed in the helper (SCRAM-SHA-256 for PostgreSQL, `mysql_native_password` for MariaDB), so the SQL sent to the server holds only the hash.
- Steps that could lock you out are guarded. The firewall won't turn on until SSH and the panel's own port are allowed. Root SSH logins stay on until another admin exists. Passwords stay on until an admin has logged in with a key. SSH moves to a new port in two applies: the old port closes only after a login through the new one is on record.
- The panel never restarts the server by itself. After an upgrade that needs a restart, the dashboard offers it to admins, who must confirm and enter their password again.
