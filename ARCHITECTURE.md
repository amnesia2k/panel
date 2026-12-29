# ARCHITECTURE.md

How a system is put together: one API, many clients. This is the shape every
new product starts from. Stack-specific detail lives in `stacks/`.

```
 ┌─────────────┐  ┌─────────────┐  ┌──────────────┐  ┌──────────────┐
 │ Next.js app │  │ Admin (Next)│  │ Expo app(s)  │  │ Telegram bot │
 │  + BFF proxy│  │  + BFF proxy│  │              │  │ (inside API) │
 └──────┬──────┘  └──────┬──────┘  └──────┬───────┘  └──────┬───────┘
        │ /api/v1/* same-origin           │ HTTPS + Bearer   │ webhook
        └────────────────┬────────────────┴──────────────────┘
                 ┌───────▼────────┐        ┌──────────────┐
                 │  NestJS API    │◄──────►│ Redis        │ cache, queues,
                 │  /api/v1/...   │        │ (BullMQ)     │ rate limits, locks
                 └───┬────────┬───┘        └──────────────┘
                     │        │ adapters (swappable)
          ┌──────────▼──┐  ┌──▼─────────────────────────────────────┐
          │ Postgres     │  │ Mail · SMS · Payments · Storage · AI ·  │
          │ (Drizzle) or │  │ Push · KYC · Speech ...                 │
          │ MongoDB      │  └─────────────────────────────────────────┘
          └──────────────┘
```

## 1. The backend: layers

A request travels through these layers in this order. Each layer only talks to
the one below it.

| Layer | Nest | Express (OOP) | Does | Never does |
|---|---|---|---|---|
| Edge | `main.ts` / `configure-app.ts` | `app.ts` (App class) | trust proxy, helmet, CORS, body limits, compression, prefix | business logic |
| Input guard | `XssSanitizationPipe` (global, first) | `xss.middleware.ts` | reject markup / prototype keys | mutate input |
| Validation | `ValidationPipe` + `*.dto.ts` | zod schema middleware | shape + types, reject unknown fields | DB lookups |
| Auth | global `JwtAuthGuard` + `RolesGuard` | `auth.middleware.ts` | who is calling, may they | business rules |
| Controller | `*.controller.ts` | `*.controller.ts` (class) | map request → one service call, declare message | logic, `res.json()` |
| Service | `*.service.ts` | `*.service.ts` (class) | orchestrate: rules, transactions, events | SQL strings, vendor SDK calls |
| Domain | `domain/*.ts` (pure functions) | same | decisions, calculations, state machines | IO of any kind |
| Repository | `*.repository.ts` | same | queries, transactions, row types | HTTP concerns |
| Adapter | `providers/*.provider.ts`, `common/http/<vendor>/` | same | talk to one vendor, map its errors | leak vendor types or errors |
| Output | `ResponseInterceptor` + `AppExceptionFilter` | `respond()` + error middleware | one success shape, one error shape | leak stack traces |

### Response contract (all backends, all clients)

```jsonc
// success
{ "status": "success", "message": "Payment request created successfully",
  "data": { ... },
  "_links": {
    "self":   { "href": "/api/v1/payment-requests/01J…", "method": "GET" },
    "cancel": { "href": "/api/v1/payment-requests/01J…/cancel", "method": "POST", "title": "Cancel request" },
    "payments": { "href": "/api/v1/payment-requests/01J…/payments", "method": "GET" }
  } }
// error
{ "status": "error", "message": "Email is already registered",
  "data": { "statusCode": 409, "code": 3002, "timestamp": "…", "path": "/api/v1/…",
            "details": { "reason": "EMAIL_TAKEN" } } }
```

- `message` is a short, user-safe sentence. Clients may show it.
- `_links` (HATEOAS, kept on purpose) sits beside `data`, never inside it.
  It lists related endpoints and the actions **this caller may take now**:
  a rel is present only when allowed (no `cancel` once paid), so clients can
  show or hide buttons from the links instead of re-implementing the rules.
  Lists get `next`/`prev`/`first`/`last`. Hrefs are relative paths (never
  built from the Host header). Declared per handler with `@Links(...)`;
  see templates/nestjs/common/interceptors/response.interceptor.ts.
- `code` is numeric and grouped: 1xxx auth, 2xxx validation, 3xxx resource
  (31xx/32xx… per feature), 4xxx provider, 8xxx idempotency, 9xxx system.
  **Clients branch on `code` (and `details.reason`), never on message text.**
- Validation failures: `message: "Validation failed"`,
  `details.validationErrors: string[]` (capped).
- Provider failures are **503**, not 502 (Cloudflare swallows 502 bodies).
- Lists: cursor pagination `{ items, nextCursor }` by default; numbered pages
  `{ items, page, pageSize, total, totalPages }` only where a UI needs page
  numbers.

### Routes

- Everything under `/api/v1/...` (global prefix `api` + URI versioning).
- Resources are kebab-case plurals: `/payment-requests`, `/resume-imports`.
- Nesting for ownership: `/interviews/:interviewId/media-grants`.
- Actions that aren't CRUD are verb sub-paths: `POST /transfers/initiate`,
  `POST /auth/token/refresh`.
- Audience prefixes: `/admin/...`, `/merchant/...`, `/public/...`,
  `/webhooks/<vendor>`.
- Health: `GET /api/v1/health` (DB + Redis), `GET /api/v1/health/ready`,
  `GET /api/v1/liveness` (fails only when the process is truly wedged).

## 2. Swappable services (the core idea)

> "Everything is a service that can be re-used anywhere and swapped out later."

Every external capability is split into three pieces:

```
app/mail/
  mail-provider.interface.ts   MAIL_PROVIDER = Symbol(...), interface MailProvider
  providers/
    usesend-mail.provider.ts   class UseSendMailProvider implements MailProvider
    resend-mail.provider.ts    class ResendMailProvider  implements MailProvider
  services/mail.service.ts     MailService: the facade every feature injects
  mail.module.ts               the ONE place that picks the adapter
```

1. **Interface + Symbol token.** Describes what the app needs in its own words
   (`send(input): Promise<SentMail>`), not the vendor's API.
2. **Adapters.** One class per vendor. Built by a module factory from a frozen
   config object. Maps every vendor error into `ProviderException` (never
   rethrows SDK errors: they can carry keys and token URLs). Never logs bodies.
3. **Facade service.** What the rest of the app injects (`MailService`). Owns
   queuing, retries, templates. Callers never know which vendor runs.

Swapping vendors = add an adapter, change one `case` (or one env value) in the
module. Nothing else changes. Full working example:
templates/nestjs/app/mail/.

The same shape applies to: SMS/OTP (Termii, WhatsApp, Twilio), payments
(Paystack, SafeHaven, Bachs), storage (S3, Cloudinary), push (Expo, FCM,
Web Push), AI (Groq via the Vercel AI SDK `LanguageModel`), speech (Deepgram),
KYC (Dojah, Didit), maps (Google), bot protection (Turnstile).

Rules for adapters:

- A missing optional key **degrades the feature**, it doesn't crash boot (log
  a warning listing missing keys in `onModuleInit`). Required keys fail env
  validation at startup.
- Pass deadlines down (`AbortSignal.timeout`, `remainingMs`). Disable SDK
  retries when a queue already retries.
- Narrow vendor SDK types with `Pick<>` (`type BachsClient = Pick<Bachs, 'payments' | ...>`)
  so tests can pass a fake.
- One adapter is "the single choke point" for a vendor: every call goes
  through it.

## 3. Data

**MongoDB is the default** (cheap or free to host); Postgres when the client
pays for it or the data is strongly relational. Either way, services depend
on repository **interfaces** and domain types, so the database can be swapped
(Mongo ⇄ Postgres ⇄ MySQL) by rewriting only the repositories: see
[stacks/data-layer.md](stacks/data-layer.md). Engine guides:
stacks/mongodb.md and
[stacks/postgres-drizzle.md](stacks/postgres-drizzle.md).

| | MongoDB + Mongoose (default) | Postgres + Drizzle |
|---|---|---|
| Schemas | `app/<feature>/schemas/<entity>.schema.ts` | `src/db/schemas/<table>.schema.ts` + `index.ts` barrel |
| Access | `repositories/*.repository.ts` (inject the model there, not in services) | `repositories/*.repository.ts` only |
| Tables / collections | snake_case plural | snake_case plural |
| Columns / fields | snake_case (`created_at`, `amount_kobo`) | snake_case in DB, camelCase in TS (mapped in the repository) |
| IDs | ObjectId; references are `Types.ObjectId` + `ref` | **same ObjectId format**: `char(24)` hex from `generateObjectId()` + CHECK (no serial, no ULID for new tables) |
| Enums | string + `enum:` from an `as const` array | `varchar` + `.$type<Union>()` + `check()` from an `as const` array |
| Relations | populate virtuals / one-level `populate` on detail views, `$lookup` in reports | explicit joins, no `relations()` |
| Reports | typed aggregation pipelines with shared expression builders | select builder + `FILTER`, window functions, raw CTEs for big ones |
| Transactions | replica set + `session.withTransaction`, `session` passed last; otherwise guarded claims + recovery jobs | `db.transaction(tx => …)` + `.for('update')` row locks |
| Migrations | startup index/validator sync + numbered scripts | drizzle-kit generated SQL, named by hand, applied by a migrator script/Job |

Shared data rules:

- **One id format everywhere: MongoDB ObjectId** (24 lowercase hex chars),
  in Mongo natively and in SQL as `char(24)`. APIs, DTOs (`@IsMongoId()`)
  and clients treat ids as opaque strings. Business references:
  `PREFIX-<OBJECTID>` (e.g. `BPT-DR-6756A1…`).
- **Money is integer minor units** (`amount_kobo`, `bigint` where large). Convert
  only through `money.util.ts` (`nairaToKobo`, `formatMoney`). Never `* 100` inline.
- Every row has `created_at` / `updated_at`.
- Slow network/AI calls happen **outside** transactions.
- Concurrency: conditional updates on `status`/`version`, unique keys for
  idempotency, row locks for read-modify-write.
- No soft delete by default; retention jobs delete for real. Keep history rows
  with `ON DELETE SET NULL` where audit matters.
- Strip secrets on the way out (`select: false`, `toJSON` transforms, explicit
  `select` lists).

> **Panel's Databases module** (`apps/api/src/app/databases/`, Phase 7) is
> the other direction: it reads *users'* databases, not the panel's own.
> Each engine is an adapter behind the `DatabaseEngine` interface
> (`engines/`), registered under the `DATABASE_ENGINES` token and declaring
> its data model and capabilities (schemas, cancel, explain, a pool per
> database). PostgreSQL uses `pg`, MySQL/MariaDB `mysql2` (both pure JS, no
> native add-ons); SQLite goes through the helper's `databases.sqliteQuery`
> so the file is opened as its owner. Pools are lazy, closed after 5 idle
> minutes, at most 3 connections each and 10 pools open at once (30 connections)
> (`database-pools.service.ts`). Saved passwords are AES-256-GCM encrypted
> with a key file in the data folder (`database-secrets.service.ts`). The
> network guard (`domain/network-guard.ts`) resolves a host, refuses
> private, link-local and metadata addresses unless allowed, and the driver
> connects to the checked address with the name kept for TLS. Read-only is
> the engine's own read-only transaction, never a parse of the SQL.
>
> Adapters come in three models on a shared `EngineBase`
> (`engines/engine-models.ts`): `DatabaseEngine` (relational),
> `KeyValueEngine` (Redis and Valkey through `ioredis`, Memcached through a
> small text-protocol client) and `DocumentEngine` (MongoDB through the
> `mongodb` driver, no optional native add-ons). The runner hands a
> service the adapter for the model it asks for, so services and the web
> page branch on the model, never on an engine name. Read-only there is
> the server's own word too: Redis's `COMMAND INFO` flags (cached per pool),
> MongoDB's `find`/`aggregate`/`countDocuments` with writing stages refused.
> Keys travel as base64 (they are bytes); documents as Extended JSON text.
> The helper's `databases.accessCreate` makes the panel's own Redis/Valkey
> ACL user or MongoDB user through `redis-cli`/`mongosh` on the loopback
> port. When the server needs a password it never reads a database's
> password files: the admin types a login in the access dialog, the helper
> sends it on stdin, scrubs it from output and forgets it.
>
> Changing data (7.3) never takes SQL from the browser for row edits: the
> browser sends a `DataChange` (`engines/data-change.ts`) naming the row by
> its whole primary key, and `domain/row-change.ts` builds the parameterized
> statement against a fresh read of the table. It runs in a transaction with
> `maxRowsAffected`, so a change that would touch more rows than expected
> rolls back (`guardRows`). Keys and documents are addressed differently, so
> they have their own change types (`KeyChange`, `DocumentChange`) and
> routes: `domain/key-change.ts` builds the Redis argv (`RENAMENX`, never a
> plain rename), and the MongoDB adapter parses documents as canonical
> Extended JSON by `_id`. Each adapter's `previewChange` returns the shown
> statement and a redacted copy for the audit log. `domain/destructive.ts`
> tokenizes SQL, Redis commands and MongoDB stages to ask for the database's name
> before `DROP`, `TRUNCATE`, an unfiltered `DELETE`/`UPDATE`, `FLUSHDB`/`FLUSHALL`
> or `$out`; that is a
> confirmation step, while read-only connections stay the boundary. The
> API checks access first and records each change in the helper's audit log
> afterwards (`database-audit.service.ts`, helper `audit.record`); console
> writes in the Redis and MongoDB editors are recorded the same way. Dumps run
> in the helper as the engine's or file's owner, gzip to a 0600 file, and
> the API streams it to the browser in chunks while it is written
> (`database-dumps.service.ts`), since helper calls don't stream.
> `redis-cli --rdb` only writes to a file, so for Redis/Valkey the helper
> gives it a private 0700 temp folder inside its dump folder, gzips the
> file into the dump and removes the folder whatever happens.
> Health and admin (7.4) are optional adapter methods: `overview`,
> `activity`, `endQuery` and `users` (`engines/*.health.ts`, types in
> `engines/health.ts`), served by `database-health.service.ts`. Overview is
> for viewers; activity and users for admins; ending a query needs a fresh
> password whatever the connection's mode, because it stops someone else's
> work, and is recorded in the audit log (`databases.queryEnd`). Health
> methods sit on every model (`HealthMethods` in `engines/database-engine.ts`):
> Redis/Valkey and MongoDB have Overview and Activity, Memcached and SQLite
> Overview only; the HTTP engines (below) have Overview, ClickHouse also
> Activity and Users. Each adapter declares `endModes` (Redis ends a client,
> MongoDB kills an operation), and the service refuses any other mode. The
> Overview also carries `update`: the helper's `databases.updates` reads
> `apt-cache policy` for engines the panel installed and the API caches it
> for 10 minutes (`database-updates.service.ts`); containers aren't checked yet.
> Every statement runs read-only with a 10 s limit. The alert checker
> reaches the databases through the `DATABASE_PROBE` token
> (`alerts/providers/database-probe.interface.ts`), which the databases
> module fills with `SavedDatabaseProbe`, so alerts depend on an interface,
> not on the module's internals. Every engine with an `overview` except
> SQLite (a file, not a server) is watched.
>
> Every adapter passes one shared contract suite against a real engine
> (`engines/engine-contract.integration.spec.ts`, CI jobs `database-engines`,
> `database-engines-more` for OpenSearch and ScyllaDB, `database-flavours`
> for the seven Tier C flavours):
> connect, browse, page, query, cancel, read-only refusal, timeout and error
> mapping over the same 250-item fixture. Each engine is one entry in
> `CONTRACT_ENGINES`: how to reach it (an env var, skipped when unset), seed
> the fixture, read a page, run a query that must refuse to write, run
> something slow and cancel it, and which errors to provoke. An engine
> that can't do a step says why in its entry instead of passing it
> silently. SQLite runs through a stand-in for the helper that spawns the
> real worker per statement and kills it at the limit. The 7.5 HTTP
> engines, the driver-pack engines and the Tier C flavours have entries
> too; a new engine joins by adding an entry and a service container (or a
> `docker run` step, for an image that needs flags) to a CI job.
>
> The HTTP engines (7.5) need no driver: `engines/http-transport.ts` is a
> small pooled client on `node:http`/`node:https`, not global `fetch`,
> because `fetch` can't dial the network guard's checked IP while checking
> TLS against the host name without undici's own `Agent`. It dials the IP
> with the name as `servername` and `Host`, caps a response at 32 MiB,
> streams line by line, and maps statuses into `DatabaseError`. ClickHouse
> is relational (HTTP interface, `JSONCompactEachRowWithNamesAndTypes`,
> `readonly=2` on read-only queries, cancel by `query_id` and `KILL QUERY`).
> Elasticsearch and OpenSearch are a `search` model (`SearchEngine`) and
> InfluxDB 2 a `time-series` model (`TimeSeriesEngine`), each with its own
> service, controller and change type; CouchDB is a `DocumentEngine`, so it
> reuses the document screens with Mango `_find`. Read-only there has no
> server switch, so it is the shape of the request: search sends only
> URLs the API builds (`_search`, `_count`, `_mapping`), CouchDB only
> `_find`, and InfluxDB checks Flux against a list of reading packages and
> refuses `to()`, and InfluxQL to `SELECT`/`SHOW`/`EXPLAIN`. Edits carry the
> engine's own concurrency check (`if_seq_no`/`if_primary_term`, `_rev`),
> so a document changed since it was read is refused, not overwritten.
>
> Driver packs (7.5): SQL Server (`tedious`), Oracle (`oracledb` thin),
> Cassandra/ScyllaDB (`cassandra-driver`) and Neo4j (`neo4j-driver`) are not
> in the release. `installer/release/build-driver-packs.mjs` builds each
> from `packages/driver-packs/<name>` (a workspace member with one pinned
> dependency, installed hoisted with `--ignore-scripts`), strips what never
> runs (oracledb's thick-mode binaries included) and fails on any `.node`
> file, `binding.gyp` or link. The packs and `driver-packs.json` are listed
> in the release's signed `SHA256SUMS`. `DriverPacksService` fetches them
> through the `DRIVER_PACK_SOURCE` token (HTTP from the release; a folder in
> CI), verifies the Ed25519 signature with the key in
> `config/release-key.ts` (a test keeps it equal to `install.sh`'s), checks
> the checksum, reads the tar itself (plain files under `node_modules/`
> only) and unpacks to `/var/lib/panel/driver-packs/<version>/<name>`,
> owned by the panel user (made by the installer; the API unit may write
> there). Engines get their driver through the `DRIVER_LOADER` token, a
> `require` from that folder; a missing pack is `DriverPackMissingError`,
> which the page turns into an install button for admins.
> A fourth model, `GraphEngine` (Neo4j), has schema, items, neighbours and
> Cypher routes (`database-graph.service.ts`); it connects with `bolt://`
> straight to the checked address, never cluster routing, so the network
> guard still holds. Cassandra uses the relational screens with
> `capabilities.partitionKeyFilters` and its own `rowsPage`
> (`domain/wide-column-rows.ts`), which pages by the driver's page state and
> refuses filters that would need `ALLOW FILTERING`.
>
> The helper's `database-container` recipe starts an engine from its
> official image (pinned by digest in `recipes/database_images.go`) under
> `/srv/panel-databases/<name>`, labelled `panel.managed=database-container`;
> `databases.discover` marks those containers `installedByPanel`.
> Elasticsearch and OpenSearch containers raise `vm.max_map_count` through
> a panel-owned `/etc/sysctl.d/60-panel-db-<name>.conf` (only when the
> current value is lower; undo and `database-container-remove` take it
> away), and every Java engine gets a heap sized from its memory cap.
>
> The vendor-repository recipes (7.5: `clickhouse`, `elasticsearch`,
> `opensearch`, `couchdb`, `influxdb`, `neo4j`, in
> `recipes/vendor_engines.go`) add the vendor's apt repository with its
> signing key built in (`recipes/keys/`), bind the engine to 127.0.0.1
> before it first starts, and set the admin password with two step kinds:
> `engine.prepare` (RAM check, refusal when the package was installed some
> other way, CouchDB's debconf answers) and `engine.admin`. The password
> never reaches argv: it is hashed by the helper (ClickHouse, CouchDB),
> sent on stdin (Elasticsearch, OpenSearch) or posted to the engine on
> 127.0.0.1 (`SystemExecutor.PostJSON`: InfluxDB, Neo4j). Since the panel
> can't read the engine's accounts to compare, a successful job writes a
> record to `/var/lib/panel/engines/<id>` (no secret in it), and the plan
> is `done` while it exists. Undo removes the record and the panel's admin
> file and keeps the package's data.
>
> Compatible engines (7.5, Tier C) have no adapter of their own: an
> adapter's optional `flavour()` reads the version string once per pool
> (`engines/flavour-cache.ts`) and `domain/flavour.ts` names the engine and
> the features it hides, each with a reason the page shows. The adapter
> branches on the flavour only where the protocol's own way fails
> (CockroachDB's catalog and `CANCEL QUERY` in `engines/cockroach.health.ts`,
> TiDB's stale-read transaction for read-only). SSH tunnels
> (`database-tunnels.service.ts`, `ssh2` with its native add-on removed in
> the release build) are opened by the runner with the pool: the jump host
> passes the network guard here, its host key is pinned, the target is
> resolved on the jump host and checked there, and the driver connects to a
> random port on 127.0.0.1. The pool's close closes the tunnel, and a tunnel
> that drops closes the connection's pools.

> **Panel: the file explorer (Phase 8.3).** The helper's
> `internal/ops/explorer` package does the work and holds every rule
> (`rules.go`: never-shown, secret, protected, Panel's own folders, which
> config check a save needs), so a page or a compromised API can't skip
> them; the API (`app/files/controllers/explorer.controller.ts`) only maps
> routes to `files.*` calls with the session's ticket. Paths are absolute
> and opened from a cached `/` with `openat2(RESOLVE_IN_ROOT |
> RESOLVE_NO_MAGICLINKS)` (`beneath/rootfs_linux.go`). Each call runs as
> the logged-in account: `beneath.As` locks the OS thread, sets
> `setgroups`/`setfsgid`/`setfsuid` for the call and puts root's back in a
> deferred restore that also runs on a panic, so the kernel, not Panel,
> decides what an account may see. View as root is a 15-minute lease per
> helper ticket, kept in the helper's memory and audited on and off.
> Long work (copies across filesystems, recursive deletes and chmods,
> folder sizes, archives, upload finishing) runs as in-memory jobs with a
> cancel and a panic guard, at most a few per account. Uploads are staged
> in `/var/lib/panel/uploads/` (root only, cleaned hourly, covered by the
> uninstaller's removal of the state folder) and moved into place as the
> target account. Downloads stream over their own helper connection
> (`HELPER_RPC_CONNECT`, `explorer-downloads.service.ts`), because the
> shared connection answers calls in order and a large download would hold
> up every page. Helper messages may be up to 4 MiB, for 1 MiB upload
> chunks in base64. Pinned folders are the only API-side state
> (`file_pins`, migration 8, `repositories/sqlite-file-pins.repository.ts`).
> The info panel's app folder and site come from the same lists as the
> Apps and Sites pages (`recipes.ManagedApps`/`FindOtherApps`,
> `recipes.ListSites` with each site's `root`/`alias` folders and proxied
> ports), cached for 30 seconds in `cmd/panel-helper/explorer.go`; there
> is no second store of sites. Bulk actions in the page call the
> single-entry routes once per entry (`features/explorer/bulk.ts`), so the
> helper checks each one on its own; only a multi-entry download is one
> call (`files.downloadStart` with `names`).

## 4. Background work

| Need | Use |
|---|---|
| Side effect after a commit, inside one service | `EventEmitter2` domain event (`'domain.noun.verb'`), emitted **after** the commit, handled in `listeners/*.listener.ts` with `@OnEvent(..., { async: true })` |
| Work that must survive a crash or retry | BullMQ queue: `MailService.sendMail()` enqueues, `*.processor.ts` (`WorkerHost`) does it. Payload carries ids, processor re-reads the DB |
| Recurring job | BullMQ job scheduler (`upsertJobScheduler` with a fixed id, `tz: 'Africa/Lagos'`) in a `*.scheduler.ts`, so it runs **once across replicas**. Not `@Cron` on a service (that runs on every pod) |
| Long-lived loop (bot dispatch, sync) | lifecycle service with `setTimeout` chain + DB lease with fencing token |

Domain events are also how modules avoid circular imports: producers emit,
consumers listen, nobody imports anybody. No `forwardRef`.

Every batch job: cap the batch (`.limit(100)`), try/catch per item ("one bad
record must not block the rest"), idempotent on re-run.

> **Panel's pending updates** (Phase 8.5). The helper counts what
> `apt-get -s upgrade` would update (phased updates left out) and which of
> those come from a `-security` pocket, cached until apt's state file
> changes (`recipes/apt_cache.go`). A goroutine in the helper
> (`ops/recipe/updates.go`, `KeepListsFresh`) looks hourly: when apt's lists
> are over a day old, the last try was 6 hours ago or more, and no job is
> running, it runs `apt-get update`, so the count stays true on servers
> without apt's own daily timer. The API asks through `system.updates` and
> keeps the answer 30 s; the web polls every 15 minutes for the navbar badge.
>
> **Setup steps done per account.** A recipe with `per_person` in its YAML
> (`node`, `pm2`, `docker-access`) is checked for every human account the
> helper lists (`recipes/per_person.go`: nvm's Node.js in the home folder,
> PM2 under nvm, membership of `docker`) and is done when any of them has
> it; the recipe still applies to one account at a time. Recipes that
> aren't one-time steps carry a `group` that puts them on another page
> (`ssh` → SSH access, `databases` → Databases, `updates` → Settings ›
> Server updates); the setup page only lists the rest.

## 5. Auth model (shared by web, mobile and API)

- **Access token**: short-lived JWT (≈15 min), sent as `Authorization: Bearer`.
  Web keeps it **in memory only**; mobile keeps it in SecureStore.
- **Refresh token**: random, stored hashed server-side, rotated on every use,
  reuse detection revokes the session. Sent as an **HttpOnly cookie** scoped to
  the auth path (`path=/api/v1/auth`, `sameSite=lax`, `secure` in prod).
- **Sessions** are server-side rows (`sid` in the JWT) so they can be revoked;
  sockets for a revoked session are disconnected.
- **Marker cookie** (`app_session=1`, non-secret) lets the Next.js proxy
  redirect page loads without reading tokens.
- Clients run **one in-flight refresh** shared by every concurrent 401, then
  replay. Only a 401/403 from the refresh itself ends the session.
- Auth is global (`APP_GUARD`) and opt-out (`@Public()`). Admin roles are read
  from the DB on each request, never trusted from the JWT.
- Money-moving and create-once endpoints require `X-Idempotency-Key`.

> **Panel differs** (AGENTS.md): no JWT. A session cookie maps to a SQLite row
> holding the helper's ticket; the helper (root) checks passwords with PAM,
> the TOTP second step and the 5-minute re-auth, and ends tickets on a
> password change, a two-step reset, Settings › Sessions, or root's when
> Settings › Access turns root login off (`auth.allow_root`, on by default,
> rewritten in the config file by the helper and swapped live in both). See PLAN.md §2.2
> and §6, and ENDPOINTS.md › "Your account, sessions, access and the audit log".

> **SSH access** (Phase 8.1, PLAN.md §5.10). Panel owns one sshd file for
> per-account settings, `/etc/ssh/sshd_config.d/99-panel-users.conf`: one
> `Match User` block per account, closed by `Match all`. It sorts last so
> anything an admin wrote by hand in another drop-in is read first, and
> `Match all` keeps sshd_config's own lines after the Include out of the last
> block whatever this OpenSSH does with Match inside an included file (the
> container test checks both cases on all four distros). The helper never
> edits a file it didn't write: when a Match block elsewhere decides an
> account's setting, Panel shows it read-only. The value in force always
> comes from `sshd -T -C user=…` (address and host from the documentation
> ranges), never from parsing files. Each change runs `sshd -t`, reloads
> (never restarts), then asks `sshd -T -C` for every listed account and one
> unlisted one; any mismatch rolls the job back. No change may leave no
> admin able to SSH in, and turning an admin's password login off needs a
> key login in the last 7 days from sshd's journal.

## 6. Clients

**Web (Next.js)**: the browser never calls the API origin. A same-origin BFF
route `app/api/v1/[...path]/route.ts` forwards to server-only `API_BASE_URL`.
Data flow:

```
page.tsx (server, metadata) → Feature component ("use client")
  → <domain>-hooks.ts (TanStack Query) → <domain>-api.ts (axios + zod contract)
  → lib/api/clients.ts (Bearer + single-flight refresh) → /api/v1/* BFF → API
```

**Mobile (Expo)**: same layering without the BFF:
`screen → hooks/use<Domain>.ts → services/<domain>.ts → lib/axios.ts → API`.

**Realtime**: one socket.io namespace (`/notifications`), push-only. Writes stay
on REST; socket events only invalidate/patch the query cache. Clients fall
back to polling when the socket is down.

> **Panel's browser terminal** (Phase 8, `apps/api/src/app/terminals/`,
> helper `internal/ops/terminal` and `internal/pty`) is a byte stream, not
> a push channel, so it has its own WebSocket per terminal
> (`terminals.gateway.ts`), apart from the live socket. The helper opens the
> PTY itself (`/dev/ptmx`, no cgo) and starts the account's login shell in
> a transient systemd **service** (`systemd-run -p User= -p PAMName=panel-terminal
> -p TTYPath=/dev/pts/N`), not a child or a scope: either would inherit the
> helper's sandbox (NoNewPrivileges breaks `sudo`, PrivateTmp, a read-only
> `/usr`). The unit runs `panel-helper shell-exec`, which checks it really
> is the account (uid, gid, no way back to root) and execs the shell as
> `-bash`/`-zsh`. The helper's RPC stays request and answer, except that
> `terminal.attach` hands its connection over after the answer line
> (`rpc.Hijack`): from then on it carries raw bytes, opened by the API with
> `HELPER_STREAM_CONNECT` (`common/helper`). Backpressure is the sockets'
> own: the API pauses the helper stream while the browser's WebSocket
> buffer is over 256 KiB, the helper's write blocks, so it stops reading the
> PTY, and the shell's program waits. A terminal belongs to the helper
> ticket that opened it: a revoked or expired ticket (logout, Settings ›
> Sessions, a password change) ends it at once through `Tickets.OnRevoke`.
> Opening needs the password within 5 minutes (the method is destructive)
> and the two-step code once per 5 minutes; reattaching needs only the
> `resumeKey` the browser kept, so a copied cookie alone can't reach a
> running shell. The stream's handshake spends a one-time ticket from the
> CSRF-protected POST, because a WebSocket handshake can't carry the CSRF
> header.

## 7. Deploy and runtime

- Docker multi-stage: build with `oven/bun` (pinned by version **and digest**),
  run on `node:22-*-slim` as non-root `USER node` with `dumb-init`/`init: true`.
  `bun install --frozen-lockfile`. Copy only `dist`, prod `node_modules`,
  migrations.
- VPS: GitHub Actions builds the image, ships it (`docker save | gzip` + scp,
  checksums), `deploy.sh` with `flock`, waits on the healthcheck, switches
  `current`/`previous`, rolls back on failure. Container bound to `127.0.0.1`
  behind host Nginx + TLS.
- Kubernetes (larger apps): kustomize base + overlays, migration Job before
  rollout, startup/readiness/liveness probes, secrets in a Secret, non-secret
  config in a ConfigMap.
- CI gates: install (frozen), lint, build, **tests**. Deploy only from the
  release branch.
- Redis is never shared between staging and production (staging once stole
  production's notification jobs).
