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

## Design rules we hold ourselves to

- The web API runs unprivileged and never runs shell commands.
- The helper accepts only methods declared in `packages/protocol/schema/methods.json`, decodes requests strictly (unknown fields are rejected), and runs programs only through `internal/execx` (absolute paths, no shell, clean environment, timeouts).
- The panel only serves HTTPS outside development.
