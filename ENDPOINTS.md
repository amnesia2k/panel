# Endpoints

Every route sits under the install's base path (random per install, `/panel`
in development) and URI version: `<base>/api/v1/...`.

Responses use the standard envelope `{ status, message, data, _links }`;
errors are `{ status: "error", message, data: { statusCode, code, timestamp, path } }`.
Unknown `<base>/api/*` paths return 404 with `code` 3001.

| Method | Path | Auth | Envelope | Returns |
|---|---|---|---|---|
| GET | `/api/v1/health` | none | no (probe) | `{ status: "ok" \| "degraded", version, helper: { reachable, version?, uptimeSeconds? } }`. `degraded` means the API is up but the root helper can't be reached. |
| GET | `/api/v1/liveness` | none | no (probe) | `{ status: "ok" }` while the process is serving requests. |

Every other path under the base path serves the web app (`index.html` with
the base path filled in), so client-side routes survive a reload.
