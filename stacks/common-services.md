# Common services

The services almost every backend needs, and how we write each one. Each
follows ARCHITECTURE.md §2 (interface + Symbol token + adapter + facade) and
lives in `common/<service>/` (shared infrastructure) or `app/<feature>/`
(capabilities with their own endpoints, like mail or notifications).

Code samples are Nest. In Express the same classes are built in
`container.ts` and passed by constructor.

| Service | Library | Reference implementation |
|---|---|---|
| Redis client | ioredis | vocintervue `common/redis` |
| Cache | Redis | vocintervue `common/cache/cache.service.ts` |
| Locks / idempotency | Redis | bridgepay `idempotency.interceptor.ts` |
| Queues + schedules | BullMQ (`@nestjs/bullmq`) | vocintervue processors |
| Domain events | `@nestjs/event-emitter` | vocintervue `common/events/domain-events.ts` |
| Realtime | socket.io + `@socket.io/redis-adapter` | vocintervue notifications gateway |
| File storage | `@aws-sdk/client-s3`, `lib-storage`, `sharp`, `file-type` | bridgepay `common/storage` |
| Push | `expo-server-sdk`, `web-push` | bridgepay (Expo), vocintervue (web) |
| Email | useSend / Resend + React Email | vocintervue `app/mail` |
| OTP / SMS / WhatsApp | `crypto`, provider HTTP APIs, `otplib` (TOTP) | vocintervue OTP, bridgepay TOTP |
| Payments / banking | provider SDK or own client | bridgepay SafeHaven, vocintervue Bachs |
| AI | `ai` + `@ai-sdk/groq` + zod | vocintervue interview AI, sales-tracka budget |
| HTTP to third parties | native `fetch` + `AbortSignal.timeout` | vocintervue / sales-tracka |
| PDF | puppeteer | vocintervue `common/pdf` |
| Rate limiting | `@nestjs/throttler` + Redis storage | vocintervue `common/throttler` |
| Bot protection | Cloudflare Turnstile | vocintervue `common/http/turnstile` |
| Utilities | money, ids, dates, phone, text | see §15 |

## 1. Redis client

```ts
export const APP_REDIS = Symbol('APP_REDIS');
const ERROR_LOG_INTERVAL_MS = 60_000;

/** Fail-fast for request paths: a Redis outage must not make requests hang. */
export function createRedisClient(url: string, label: string, { failFast = true } = {}) {
  const logger = new Logger('Redis');
  const client = new Redis(url, {
    connectTimeout: 2_000,
    ...(failFast ? { maxRetriesPerRequest: 1, enableOfflineQueue: false } : {}),
  });
  let lastReportedAt = 0;
  client.on('error', (error) => {
    // One line a minute, not one per command, during an outage.
    if (Date.now() - lastReportedAt < ERROR_LOG_INTERVAL_MS) return;
    lastReportedAt = Date.now();
    logger.warn(`${label} Redis unavailable: ${error.name}`);
  });
  return client;
}
```

- One `RedisModule` (`@Global`) provides `APP_REDIS` and quits it on shutdown.
- BullMQ needs its own connection with `maxRetriesPerRequest: null`; parse
  `REDIS_URL` fully (user, password, db number, `rediss:` → `tls: {}`).
- Never log the URL with its password.
- Staging and production never share a Redis.

## 2. Cache

```ts
type CacheClient = Pick<Redis, 'get' | 'set' | 'del' | 'incr'>;

@Injectable()
export class CacheService {
  key(...parts: (string | number)[]): string;                 // `${app}:${env}:${parts.join(':')}`
  userKey(userId: string, name: string): string;              // app:env:u:{id}:{name}
  wrap<T>(key: string, ttlSeconds: number, loader: () => Promise<T>, options?: { reviveDates?: boolean }): Promise<T>;
  wrapNamespaced<T>(namespace: string, rest: string, ttlSeconds: number, loader: () => Promise<T>): Promise<T>; // app:env:{ns}:v{n}:{rest}
  bumpNamespace(namespace: string): Promise<void>;            // INCR the version: invalidates the whole namespace
  del(...keys: string[]): Promise<void>;
  stableHash(value: unknown): string;                         // order-independent sha256, base64url(22)
}
```

- **Fail open.** A read error runs the loader; a write error is swallowed (debug
  log); a corrupt entry is a miss. Loader errors propagate and are never cached.
- Keys: `<app>:<env>:<area>:<id>`, lowercase, `:` separated. Query-shaped keys
  use `stableHash(filters)`, never `JSON.stringify(params)`.
- Invalidate lists with `bumpNamespace`, single items with `del`. No manual
  `:v2` suffixes.
- Every `wrap` has an explicit TTL constant with a unit (`JOBS_CACHE_TTL_SECONDS = 300`).
- Decide per call whether `null` is cacheable (cache "not found" with a short TTL).

## 3. Locks and idempotency

- **HTTP idempotency**: `@UseInterceptors(IdempotencyInterceptor) @Idempotent({ required: true })`
  on money/create-once POSTs. `X-Idempotency-Key` (8–128 chars) → key
  `sha256(userId:key)` → `SET lock NX PX 30000` (409 while in flight) →
  fingerprint the payload (422 if reused with a different body) → cache the
  response 24h → release the lock on error.
- **Webhook dedup**: `SET dedup:<provider>:<eventId> 1 EX 86400 NX`; delete it
  again if processing fails so the provider's retry can run.
- **Locks** carry an owner token and are released with compare-and-delete
  (Lua), so a slow holder can't delete someone else's lock:

```ts
const token = randomUUID();
const acquired = await this.redis.set(key, token, 'PX', ttlMs, 'NX');
// …work…
await this.redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, key, token);
```

- Prefer database guarantees (unique keys, row locks, claims) when the data is
  in the database; Redis locks are for coordinating work outside it.

## 4. Queues and schedules (BullMQ)

```ts
// app/jobs/jobs.constants.ts
export const JOB_INGEST_QUEUE = 'job-ingest';
export const JOB_INGEST_SCHEDULES = [
  { id: 'jobs-hourly', name: 'hourly', pattern: '7 * * * *' },
  { id: 'jobs-daily-cleanup', name: 'daily-cleanup', pattern: '30 3 * * *' },
] as const;

export const jobIngestJobOptions = (jobId?: string): JobsOptions => ({
  ...(jobId ? { jobId } : {}),
  attempts: 3,
  backoff: { type: 'exponential', delay: 2_000 },
  removeOnComplete: { age: 24 * 3600, count: 1_000 },
  removeOnFail: { age: 7 * 24 * 3600, count: 1_000 },
});
```

```ts
// processors/job-ingest.processor.ts
@Processor(JOB_INGEST_QUEUE, { concurrency: 1 }) // sources are never polled in parallel
export class JobIngestProcessor extends WorkerHost {
  async process(job: Job): Promise<void> {
    switch (job.name) {
      case 'hourly': return this.ingest.runHourly();
      case 'daily-cleanup': return this.ingest.cleanup();
      default: return;
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job, error: Error) {
    if (job.attemptsMade < (job.opts.attempts ?? 1)) return; // alert only on the final attempt
    this.logger.error(JSON.stringify({ event: 'job_failed', queue: JOB_INGEST_QUEUE, name: job.name, error: error.name }));
  }
}
```

```ts
// processors/job-ingest.scheduler.ts
@Injectable()
export class JobIngestScheduler implements OnModuleInit {
  async onModuleInit() {
    for (const schedule of JOB_INGEST_SCHEDULES) {
      // A fixed scheduler id exists once in Redis: one run across all replicas.
      await this.queue.upsertJobScheduler(schedule.id, { pattern: schedule.pattern, tz: 'Africa/Lagos' },
        { name: schedule.name, opts: { attempts: 1, removeOnComplete: { count: 50 }, removeOnFail: { count: 50 } } });
    }
  }
}
```

- Queue names: exported kebab-case constants. Job names: kebab-case.
- Every `add` has attempts, backoff and **bounded** retention. Never
  `removeOnFail: false`.
- Payloads carry ids and small values; the processor re-reads the database.
- External events use `jobId = <provider event id>` to dedupe.
- `concurrency` is set deliberately, with a comment.
- Webhook enqueue is wrapped in a timeout; if Redis is down, store the event
  (inbox table/collection) and let a reconcile job pick it up.
- Disabled by config → `removeJobScheduler(id)`.

## 5. Domain events

```ts
// common/events/domain-events.ts
export const DomainEvents = {
  AccountCreated: 'account.created',
  InterviewEnded: 'interview.ended',
  WalletCredited: 'wallet.credited',
} as const;

export interface DomainEventPayloads {
  [DomainEvents.AccountCreated]: { userId: string; email: string };
  [DomainEvents.InterviewEnded]: { userId: string; sessionId: string };
  [DomainEvents.WalletCredited]: { userId: string; amountKobo: number; reference: string };
}

export function emitDomainEvent<K extends keyof DomainEventPayloads>(
  events: EventEmitter2, name: K, payload: DomainEventPayloads[K],
): void {
  events.emit(name, payload);
}
```

- `EventEmitterModule.forRoot({ wildcard: false, ignoreErrors: true })`.
- Emit **after the commit**. Listeners: `listeners/*.listener.ts`,
  `@OnEvent(DomainEvents.X, { async: true })`, try/catch + structured log.
- Events are for side effects that may be lost on a crash (notifications,
  analytics). Work that must happen goes on a **queue**.

## 6. Realtime (socket.io)

- One namespace (`/notifications`), **push-only**: clients never send
  commands over the socket; writes stay on REST.
- Handshake auth with the **same** token verifier as the HTTP guard; reject
  with `{ data: { code: 'unauthorized' } }`.
- Rooms through helpers: `userRoom(id)`, `sessionRoom(sid)`. Disconnect the
  socket when its token expires (`setTimeout(...).unref()`), and disconnect a
  session's sockets when it is revoked.
- `RedisIoAdapter` for fan-out across replicas (falls back to in-memory if
  Redis is down), `transports: ['websocket']`, the same CORS allow-list as
  REST. Never `origin: true`.
- Event names in a `SocketEvents` const (`'notification:new'`, `'session:revoked'`).
- `isConnected(userId)` decides whether to fall back to push.

## 7. File storage

```ts
@Injectable()
export class StorageService {
  /** Validates, normalises images, stores privately. Returns the key; sign URLs on read. */
  async upload(file: Express.Multer.File, folder: StorageFolder): Promise<StoredFile>;
  signedUrl(key: string, ttlSeconds = SIGNED_URL_TTL_SECONDS): Promise<string>;
  delete(key: string): Promise<void>;   // logs, never throws
}
```

- Bucket is **private**. Store the **key** in the database; sign URLs when
  reading (they expire). Never `public-read`.
- Keys: `<folder>/<ownerId>/<kind>-<uuid><ext>`.
- Upload route: `FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 }, fileFilter: mimeAllowList })`,
  then check **magic bytes** with `file-type` and use the detected extension.
- Images (not GIF): `sharp().rotate().resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })`;
  HEIC/HEIF always transcoded to JPEG (q85).
- Upload with `@aws-sdk/lib-storage` `Upload` (multipart); don't stream user
  uploads straight to S3 with multer-s3 (skips validation).
- One storage backend per project.
- ESM-only packages (`file-type`, `expo-server-sdk`) load through one
  `importEsm()` helper with a cached promise.

## 8. Push notifications

One `NotificationService` is the entry point: it **stores** the notification
(deduped on receiver + type + reference), then enqueues delivery; the
processor delivers to socket → push → email according to the user's
preferences.

- **Expo** (`PushNotificationService`): filter with `Expo.isExpoPushToken`,
  one message per token (exact ticket↔token mapping), `chunkPushNotifications`,
  `priority: 'high'`. Tickets with `DeviceNotRegistered` remove the token. A
  delayed job (15 min) checks receipts and removes dead tokens too. Store tokens
  as `expo_push_tokens` (not `fcmTokens`).
- **Web push** (`PushService`): VAPID keys from env (disabled cleanly if
  missing); sender injected (`WEB_PUSH_SENDER`) and `vapidDetails` passed per
  call (no global state); endpoint allow-list (FCM, Mozilla, Apple, Windows;
  https, port 443, no userinfo); `TTL: 24h`, `timeout: 5_000`; 404/410 deletes
  the subscription; subscription tied to the session so revoking it stops push.
- Push sends never throw to the caller; failures are logged with the reason.

## 9. Email

See templates/nestjs/app/mail/.

- `MailService.sendMail({ to, template, context })` **enqueues**; the
  processor renders and sends through `MAIL_PROVIDER`.
- Templates: React Email components (`templates/*.template.tsx`) selected by a
  typed `EmailTemplate` union, `getEmailSubject(template, context)`, rendered
  in the worker. Never HTML strings inside services.
- Every send has an idempotency key derived from the job id.
- Bulk: `addBulk` in batches; marketing sends go through the provider's
  campaign/contact-book API, not a loop of single sends.
- Skip real sends only when `NODE_ENV=development` (log the template + recipient
  domain instead). Staging sends real email to test inboxes.
- Treat recipient addresses in logs as PII; log ids, not addresses.

## 10. OTP, SMS, WhatsApp, TOTP

```ts
const OTP_TTL_MS = 10 * 60_000;
const OTP_MAX_ATTEMPTS = 5;

generate(): string {
  // Fixed code only on a developer's machine; staging behaves like production.
  if (this.env === 'development') return DEV_OTP;
  return String(randomInt(100_000, 1_000_000));
}
hash(code: string): string { return createHmac('sha256', this.otpSecret).update(code).digest('hex'); }
verify(code: string, storedHash: string): boolean {
  return timingSafeEqual(Buffer.from(this.hash(code)), Buffer.from(storedHash));
}
```

- `crypto.randomInt`, never `Math.random`. Store the **HMAC**, never the code.
- 10-minute expiry, attempt cap, cooldown between sends; a resend issues a
  **new** code. No test-account backdoors in code.
- Channels (email, SMS, WhatsApp) are adapters behind one `OtpChannel`
  interface; `OtpService` picks the channel. SMS/WhatsApp adapters use
  `fetch` + timeout and map errors to `ProviderException`.
- 2FA: TOTP with `otplib` (secret encrypted at rest, `otpauth://` URI for the
  QR code) plus hashed single-use backup codes.

## 11. Payments, banking and other money providers

Two accepted shapes:

**a) Hand-written REST client (no SDK)**, SafeHaven style:

```ts
@Injectable()
export class SafeHavenService {
  private readonly client: AxiosInstance; // one instance: baseURL by env, timeout, interceptors

  identity() { return new IdentityResource(this.client); }
  transfers() { return new TransfersResource(this.client); }
  virtualAccounts() { return new VirtualAccountsResource(this.client); }
}
// Callers: this.safeHaven.transfers().nameEnquiry({ bankCode, accountNumber })
```

- `resources/<name>.resource.ts` extend a `ResourceAbstract` that unwraps the
  provider envelope; request/response interfaces live in the resource file.
- Interceptors: auth token (cached, refreshed early, forced refresh + one retry
  on "expired"), redacted request/response logging, 2xx-with-error-body treated
  as an error, errors mapped to `ProviderException`.
- **Retry only safe calls** (GET, status checks, name enquiry) once on a
  timeout. **Never re-send a money-moving POST**; re-query its status instead.

**b) Vendor SDK**, Bachs style: a `FactoryProvider` for a `Symbol` token typed
as `Pick<Sdk, 'payments' | 'checkoutSessions' | …>` (null when not configured),
and one `<Vendor>Gateway` that every call goes through (`this.call(op, resourceId, fn)`)
with explicit per-operation retry/idempotency rules, a `classifyError()` →
`'config' | 'unavailable' | 'rejected' | 'local'`, and logs of only op,
resource id, error code and request id.

**Webhooks (both)**:
1. Verify the signature over the **raw body** (`rawBody`), constant-time.
2. Store the event once (inbox table/collection, unique on provider event id).
3. Enqueue with `jobId = eventId`; return 2xx fast. 400 for a bad signature;
   5xx only if storing/enqueueing failed.
4. The processor **re-confirms** anything that moves money with the provider
   API before booking it.
5. A reconcile job re-enqueues stuck events.

Money crosses the boundary only through `money.util.ts`. Mocks for sandbox
work are a function (`isProviderMocked(config)`) that is **always false in
production**.

## 12. AI

```ts
// module
{ provide: SUMMARY_LANGUAGE_MODEL, inject: [AiConfigurationService],
  useFactory: (config) => createGroq({ apiKey: config.groqApiKey })(config.summaryModel) },
{ provide: SUMMARY_GENERATE_TEXT, useValue: generateText },   // injected so tests can fake it

// service
const result = await this.generateTextCall({
  model: this.model,
  system: SUMMARY_SYSTEM_PROMPT,
  prompt,
  output: Output.object({ name: 'summary', schema: summarySchema }),   // zod
  temperature: 0.2,
  maxOutputTokens: SUMMARY_MAX_OUTPUT_TOKENS,
  abortSignal: AbortSignal.timeout(this.runtime.timeoutMs),
});
const summary = summarySchema.parse(result.output);   // re-validate, always
```

- Vercel AI SDK (`ai`) so the provider is one line in the module.
- zod for every structured output **and** for tool arguments.
- Timeout per call; deadlines passed down across tool rounds; SDK retries off
  (`maxRetries: 0`) when the caller retries.
- Log operation, model, prompt version, latency and token counts. Never log
  prompts or outputs (user content).
- Record usage per user; enforce per-user allowances in the database and a
  **daily spend budget** reserved atomically before the call (refuse unknown
  models rather than guess their price).
- Failures classified (`invalid_output`, `timeout`, `rate_limited`,
  `unavailable`) → `ProviderException('Groq', …)`.
- AI-proposed writes go through the same validation and user confirmation as
  manual input.

## 13. HTTP to third parties

```ts
export type FetchLike = typeof fetch;
export const GEOIP_FETCH = Symbol('GEOIP_FETCH');

const response = await this.fetch(url, {
  signal: AbortSignal.timeout(GEOIP_TIMEOUT_MS),
  redirect: 'error',
  headers: { Accept: 'application/json' },
});
if (!response.ok) throw new ProviderException('GeoIP', 'Lookup failed', ErrorCodes.PROVIDER_ERROR, { status: response.status });
const body: unknown = await response.json();
return parseGeoIpResponse(body);   // validate; never trust the shape
```

- Native `fetch` with `AbortSignal.timeout` on **every** call; the fetch
  function is injected so tests never hit the network.
- Responses are parsed as `unknown` and validated (zod or a `parse*` function).
- URLs that come from users or feeds: host allow-list, `redirect: 'error'`,
  content-type check, body size cap.
- Use axios only when a provider needs heavy interceptor logic (token refresh);
  then one `axios.create` instance per provider, never bare `axios.post`.
- Never log response bodies; log status and a request id.

## 14. PDF, rate limiting, bot protection, GeoIP

- **PDF**: `HtmlPdfService` with an injected browser launcher, max 2 renders per
  process (wait queue, then 503 + `Retry-After`), **all network requests
  aborted** (HTML is self-contained, fonts as data URIs), always closes the
  browser, A4 + `printBackground`.
- **Rate limiting**: `@nestjs/throttler` with Redis storage (atomic Lua window
  + block key) so limits hold across replicas; global default + `@Throttle`
  on auth, OTP, uploads, AI. Express: `express-rate-limit` + `rate-limit-redis`.
- **Turnstile**: `@TurnstileProtected()` on signup/login/reset. Fail-closed on
  a bad token, fail-open (with a warning) when Cloudflare itself is down;
  rate limits still apply.
- **GeoIP**: cached (hit 7 days, miss 1 hour), skip private IPs, cooldown when
  rate-limited.

## 15. Utilities (`common/utils/`)

| File | What |
|---|---|
| `money.util.ts` | integer minor units (`bigint` where large); `nairaToKobo`, `koboToNaira`, `formatMoney(minor, currency)`, `parseMinor(text)` with a strict regex. The only place `* 100` may appear |
| `object-id.ts` | `generateObjectId()` (`bson`), `OBJECT_ID_PATTERN`, `isObjectId()`, `reference(prefix)` → `BPT-DR-<OBJECTID>` |
| `dates.util.ts` | `BUSINESS_TIMEZONE = 'Africa/Lagos'`, half-open day/week/month ranges, Temporal for calendar maths. No moment in new code |
| `phone.util.ts` | `toE164(phone, 'NG')`, `splitPhone` |
| `text.util.ts` | `escapeRegExp`, `containsPattern` (LIKE), `truncate`, `escapeHtml` |
| `mask.util.ts` | mask emails, phones, account numbers for logs |
| `client-ip.ts` | the request IP after `trust proxy` (plus `cf-connecting-ip` only when Cloudflare is configured) |

Each helper accepts `unknown` where it parses input, has a JSDoc line and a spec.
