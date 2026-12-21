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

### Monitoring

Any logged-in user (viewer or admin) may read these. The API reads `/proc`
and `/sys` itself; only `system.info` goes through the helper.

| Method | Path | Auth | Query | Returns |
|---|---|---|---|---|
| GET | `/api/v1/metrics/current` | session | | `{ available, snapshot }`: `available` is false when `/proc` can't be read (not Linux); `snapshot` is null for ~2 s after start. Snapshot: `{ at, intervalSeconds, cpu: { percent, iowaitPercent, stealPercent, cores[] }, memory: { totalBytes, availableBytes, usedBytes, swapTotalBytes, swapUsedBytes }, load: { one, five, fifteen }, uptimeSeconds, network: { rxBytesPerSecond, txBytesPerSecond, interfaces[] }, diskIo: { readBytesPerSecond, writeBytesPerSecond }, filesystems[] }` |
| GET | `/api/v1/metrics/history` | session | `range=1h\|6h\|24h` (default `1h`) | `{ range, resolutionSeconds: 60, timestamps[], series: { cpu, memory_used, swap_used, load_1, net_rx, net_tx, disk_read, disk_write } }`: columns aligned with `timestamps` (ms), `null` where missing |
| GET | `/api/v1/processes` | session | `sort=cpu\|memory` (default `cpu`), `limit=1..50` (default 15) | `{ processes: [{ pid, name, user, state, cpuPercent, memoryBytes, memoryPercent, command }], total, restricted }`: `cpuPercent` is per core like top (one busy core = 100); `restricted` means `/proc` has `hidepid` and the list is partial |
| GET | `/api/v1/system/info` | session | | `{ hostname, os, kernel, arch, virtualization, cpuModel, cpuCount, memoryTotalBytes, bootedAt, addresses: [{ address, family, isPublic }] }`. Without the helper, `virtualization` is `"unknown"` |

The sampler reads every 60 s, and every 2 s while a live client is
subscribed. History keeps one point a minute for 24 hours, each averaged over
its whole minute.

### Live socket

`GET <base>/api/v1/live` with a WebSocket upgrade. Push-only: changes still
go through REST.

- **Handshake:** needs the session cookie (else HTTP 401, code 1001) and an
  `Origin` equal to the panel's host (else 403, code 1008; browsers always
  send it). The IP allowlist applies as on every request. The socket does
  not extend the session: it closes when the session ends.
- **Client → server** (text, at most 1 KiB, at most 20 per 10 s):
  `{ "type": "subscribe" | "unsubscribe", "topic": "metrics.live" }`.
  Anything else is answered with `{ "type": "error", "message" }`.
- **Server → client:** `{ "type": "event", "topic": "metrics.live", "data": <snapshot> }`
  every 2 s, plus the latest snapshot right after subscribing. The snapshot
  has the same shape as `GET /metrics/current`.
- **Close codes:** `4001` session ended (go to login) · `1001` panel
  restarting (reconnect) · `1013` too many sockets (8 per session, 100 in
  all; reconnect later) · `1008` bad behaviour (flooding).
- Every 30 s the server pings (sockets that never answer are dropped) and
  re-checks each session.

Every other path under the base path serves the web app (`index.html` with
the base path filled in), so client-side routes survive a reload.

Failed logins log `panel login failed user=<u> ip=<ip> reason=<r>` to the
journal, in a shape a fail2ban filter can match on `ip=<HOST>` (the panel
does not ship that filter yet).
