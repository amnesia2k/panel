# Security policy

Panel runs a root process on the servers it manages, so security reports get the highest priority.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through GitHub's "Report a vulnerability" (Security Advisories) on this repository. Include the version, the steps to reproduce, and the impact you expect.

You will get an acknowledgement within 3 working days. We aim to ship a fix for critical issues within 14 days and to credit reporters, unless you prefer otherwise.

## Scope

Highest priority:

- `apps/helper`: anything that lets a caller run code or read/write files as root beyond the declared method list, bypass the SO_PEERCRED check, or skip ticket/role checks.
- `installer`: anything that changes or restarts software the installer did not add.
- Authentication: login bypass, session fixation, CSRF, brute-force protection bypass.

## Root login

Root can't log in to the panel, except once to claim a fresh install.
`sudo panelctl allow-root on` turns it on (recorded in the audit log, and it
logs everyone out). We chose this default because:

1. **The panel is on the internet as soon as it's installed.** Bots try
   `root` with common passwords on every login page they find. Every Linux
   server has `root`, so blocking it means an attacker must also guess a
   username.
2. **A web login is a bigger target than SSH.** Many people already turn off
   SSH root login (`PermitRootLogin no`) for this reason; allowing root
   through the panel would quietly reopen that door.
3. **Accountability.** A named sudo user means the audit log says *who* did
   something, not just "root".
4. **Safe by default.** The installer changes as little as possible; letting
   root into a web page would go against that.

Known gap: a fresh VPS often has only `root`, so after claiming you must
create a sudo user (`adduser <name> && usermod -aG sudo <name>`) or turn
root on. Phase 3's setup wizard closes it: root logs in with the claim
token, the wizard creates the sudo user, then root login turns off
(PLAN.md section 5.4).

## Design rules we hold ourselves to

- The web API runs unprivileged and never runs shell commands.
- The helper accepts only methods declared in `packages/protocol/schema/methods.json`, decodes requests strictly (unknown fields are rejected), and runs programs only through `internal/execx` (absolute paths, no shell, clean environment, timeouts).
- The panel only serves HTTPS outside development.
