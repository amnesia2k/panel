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

| Code | Meaning | Client should |
|---|---|---|
| 1001 | Not logged in / session ended | Go to the login page |
| 1002 | Wrong username or password | Show the message |
| 1004 | Role too low | Hide the action |
| 1005 | Panel not claimed yet | Show the claim-token field |
| 1006 | Destructive action needs a fresh password | `POST /auth/reauth`, then retry |
| 1007 | This account may not log in (root while `allow_root` is off) | Show the message |
| 1008 | CSRF token missing/wrong or cross-site request | Reload the session |
| 1009 | IP not in the allowlist | Show the message |
| 9001 | Too many attempts (`details.retryAfterSeconds`) | Wait, then retry |
| 4003 | The root helper isn't running (503) | Show "helper offline" |

## Routes

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | `/api/v1/health` | public, no envelope | | `{ status: "ok" \| "degraded", version, helper: { reachable, version?, uptimeSeconds? } }` |
| GET | `/api/v1/liveness` | public, no envelope | | `{ status: "ok" }` |
| GET | `/api/v1/auth/status` | public | | `{ claimed }` |
| POST | `/api/v1/auth/login` | public (Origin checked) | `{ username, password, claimToken? }` | `{ user, role, expiresAt, csrfToken }` and sets the session cookie |
| GET | `/api/v1/auth/session` | session | | `{ user, role, expiresAt, csrfToken, lastAuthAt }` |
| POST | `/api/v1/auth/logout` | session + CSRF | `{}` | `null`, clears the cookie |
| POST | `/api/v1/auth/reauth` | session + CSRF | `{ password }` | `{ reauthenticatedAt }` |

Every other path under the base path serves the web app (`index.html` with
the base path filled in), so client-side routes survive a reload.

Failed logins log `panel login failed user=<u> ip=<ip> reason=<r>` to the
journal, in a shape a fail2ban filter can match on `ip=<HOST>` (the panel
does not ship that filter yet).
