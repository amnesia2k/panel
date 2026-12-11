# NestJS (main backend)

Reference projects: `vocintervue-server` (newest, Postgres/Drizzle),
`bridgepay-server` (MongoDB, money), `sales-tracka-server` (Mongo, bot).
Copy-ready files: ../templates/nestjs/.

## 1. Folder layout

```
src/
  main.ts                    bootstrap (templates/nestjs/main.ts)
  app.module.ts              root: Config, Db, Cache, EventEmitter, Throttler, Bull, features
  app.controller.ts          health / readiness / liveness (@Public, @SkipResponseEnvelope)
  app/                       FEATURE MODULES, one folder per domain (plural names)
    <feature>/
      <feature>.module.ts
      <feature>.constants.ts            queue names, limits, `as const` lists
      <feature>.api-docs.ts             Swagger schemas + examples (keeps controllers short)
      <feature>-configuration.service.ts  typed getters for this feature's env
      controllers/  <feature>.controller.ts, admin-<feature>.controller.ts
      services/     <feature>.service.ts, <sub-concern>.service.ts, *.spec.ts
      repositories/ <feature>.repository.ts (+ *.db.spec.ts)
      dtos/         <feature>.dto.ts       (several DTO classes per file is fine)
      domain/       pure functions, state machines, <feature>.errors.ts
      providers/    vendor adapters used only by this feature
      processors/   BullMQ workers + *.scheduler.ts
      listeners/    @OnEvent handlers
      gateway/      socket.io gateway (if any)
      templates/    email/PDF renderers
  common/                    cross-cutting, feature-agnostic
    decorators/ exceptions/ guards/ interceptors/ pipes/ swagger/ throttler/
    cache/ redis/ events/ utils/ (money.util.ts, text.util.ts …)
    http/<vendor>/           adapters shared by several features (deepgram/, turnstile/)
  config/                    env.validation.ts, env-defaults.ts, logger.config.ts,
                             trust-proxy.ts, configure-app.ts
  db/                        db.module.ts, db.provider.ts, schemas/ (Drizzle)
test/                        *.e2e-spec.ts, jest-e2e.json
scripts/                     migrate.mjs, one-off ops scripts (read before running)
```

Rules:
- `common/` must not import from `app/`. If shared code needs a feature type,
  the type belongs in `common/`.
- Small features use only `controllers/ services/ repositories/ dtos/`. Add
  the other folders when needed, not up front.
- Nothing lives at a feature root except the module, constants, api-docs and
  configuration service.

## 2. Bootstrap

Use templates/nestjs/main.ts as is. The order:

1. `NestFactory.create(AppModule, { logger: winstonLogger })`
2. `trust proxy` from `parseTrustProxy(TRUST_PROXY)`; `x-powered-by` off
3. `setGlobalPrefix('api')` + URI versioning (default `1`) → `/api/v1`
4. CORS allow-list from `CORS_ORIGIN` (`origin: true` only in development),
   `credentials: true`, `X-Idempotency-Key` allowed
5. Body limits 500kb (raw body kept only for signed webhooks)
6. Helmet (strict CSP, HSTS preload, referrer policy), `cookieParser()`, `compression()`
7. Global pipes: **`XssSanitizationPipe` first**, then
   `ValidationPipe({ whitelist, forbidNonWhitelisted, transform })`
8. `AppExceptionFilter` + `ResponseInterceptor`
9. `enableShutdownHooks()`
10. Swagger at `/api/docs` behind `SWAGGER_ENABLED`
11. Listen, then keep-alive 65s / headers 66s for Nginx

When e2e tests need the real HTTP setup, move 2–9 into
`config/configure-app.ts` and call it from both `main.ts` and the tests.

Rate limiting lives in `app.module.ts`:

```ts
ThrottlerModule.forRootAsync({ /* Redis storage */ }),
{ provide: APP_GUARD, useClass: ThrottlerGuard },   // 100 / 60s default
// per route: @Throttle({ default: { limit: 5, ttl: 60_000 } }), webhooks: @SkipThrottle()
```

## 3. The XSS pipe (and what actually stops injection)

templates/nestjs/common/pipes/xss.pipe.ts
(with its spec). It is global and runs before validation. It:

- **rejects** (400, `INVALID_INPUT`) any body/query/param string with HTML
  tags, `on*=` handlers, `javascript:`/`vbscript:`/`data:text/html` URIs,
  `srcdoc`, CSS `expression()`, including entity- and URL-encoded variants;
- rejects `__proto__` / `prototype` / `constructor` keys at any depth;
- caps inspection depth (20) and nodes (10k);
- never mutates input; skips secrets (`password`, `otp`, `pin`…) and any
  per-project "narrative" or allowlist-sanitized HTML fields.

**It is not SQL-injection protection.** Injection is prevented by:

| Store | Protection |
|---|---|
| Postgres/Drizzle | query builder + `` sql`...${value}` `` (parameterized). `sql.raw` only with code constants, with a comment saying so |
| MongoDB | DTOs with `whitelist` + `forbidNonWhitelisted` (so `{ "$gt": "" }` fails `@IsString()`), `@IsMongoId()` before `new ObjectId`, schema casting, `escapeRegExp()` before any `$regex` |

Raw text that isn't an HTTP form (a Telegram message, a webhook payload) is
read with `@Req()` / `@Body() body: unknown` and parsed by its own validator,
so the pipe doesn't reject legitimate user text.

## 4. A feature, end to end

### Controller: thin and declarative

```ts
@ApiTags('Settings')
@ApiBearerAuth('access-token')
@Roles('user')
@Controller('settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get(':key')
  @ApiOperation({ summary: 'Get one settings object', operationId: 'getSettings' })
  @ResponseMessage('Settings retrieved successfully')
  @Links<UserSettings>(() => ({
    update: { href: '/api/v1/settings/notifications', method: 'PATCH', title: 'Update notifications' },
  }))
  getSettings(@CurrentUser('id') userId: string, @Param() { key }: SettingsKeyParamDto) {
    return this.settingsService.get(userId, key);
  }

  @Patch('notifications')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ResponseMessage('Notification settings updated successfully')
  updateNotifications(@CurrentUser('id') userId: string, @Body() dto: UpdateNotificationSettingsDto) {
    return this.settingsService.updateNotifications(userId, dto);
  }
}
```

- Return the service result; never `res.json()`. `@Res({ passthrough: true })`
  only to set cookies.
- `@Links(...)` lists related endpoints and allowed actions; return
  `undefined`/`false` for a rel the caller may not use (`cancel` only while
  cancellable). `self` and pagination links are added automatically.
- Every handler has `@ResponseMessage`. Every route has `@ApiOperation` with
  an `operationId`. Big response schemas live in `<feature>.api-docs.ts`.
- Read the user with `@CurrentUser()`; never redeclare a request interface.

### DTO

```ts
export class UpdateNotificationSettingsDto {
  @ApiPropertyOptional({ example: true, description: 'Email me when a report is ready' })
  @IsOptional() @IsBoolean()
  reportReady?: boolean;

  @ApiPropertyOptional({ enum: NOTIFICATION_RETENTION_DAYS, example: 30 })
  @IsOptional() @IsIn(NOTIFICATION_RETENTION_DAYS)
  retentionDays?: (typeof NOTIFICATION_RETENTION_DAYS)[number];
}
```

- Allowed values come from shared `as const` constants, never inline lists.
- Shared regexes live in one file (`common/constants/patterns.ts`) with a
  custom message: `@Matches(ACCOUNT_NUMBER_PATTERN, { message: 'account_number must be 10 digits' })`.
- Derive variants with `PickType` / `OmitType` / `PartialType`.
- Query numbers: `@Type(() => Number) @IsInt() @Min(1) @Max(100)`.

### Service: orchestrates, owns the rules

```ts
@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);

  constructor(
    private readonly settingsRepository: SettingsRepository,
    private readonly events: EventEmitter2,
  ) {}

  async updateNotifications(userId: string, dto: UpdateNotificationSettingsDto) {
    const next = await this.settingsRepository.update(userId, 'notifications', (current) =>
      mergeNotificationSettings(current, dto), // pure function in domain/
    );
    this.events.emit(DomainEvents.SettingsUpdated, { userId, key: 'notifications' });
    this.logger.log(JSON.stringify({ event: 'user_settings_updated', userId, key: 'notifications' }));
    return next;
  }
}
```

### Repository: the only place that touches the database

```ts
type Database = PostgresJsDatabase<typeof schema>;

@Injectable()
export class SettingsRepository {
  constructor(@Inject(DB_CONNECTION) private readonly db: Database) {}

  /** Read-modify-write under a row lock so two tabs can't lose each other's change. */
  update(userId: string, key: SettingsKey, apply: (current: SettingsValue) => SettingsValue) {
    return this.db.transaction(async (tx) => {
      await tx.insert(schema.userSettings).values({ userId, key, value: {} }).onConflictDoNothing();
      const [current] = await tx
        .select({ value: schema.userSettings.value })
        .from(schema.userSettings)
        .where(and(eq(schema.userSettings.userId, userId), eq(schema.userSettings.key, key)))
        .limit(1)
        .for('update');
      const next = apply(current?.value ?? {});
      await tx.update(schema.userSettings).set({ value: next, updatedAt: new Date() })
        .where(and(eq(schema.userSettings.userId, userId), eq(schema.userSettings.key, key)));
      return next;
    });
  }
}
```

Mongo projects follow the same split (see mongodb.md): the
repository injects the model, reads with `.lean<T>()` + `.select()`, writes
with guarded `findOneAndUpdate` claims, and owns the aggregation pipelines.

Services inject repositories **by interface + token** (`@Inject(USERS_REPOSITORY)`)
and only see camelCase domain types, so the database can be swapped. The
concrete class above is the short form; [data-layer.md](data-layer.md) has
the full pattern (interfaces, `TransactionRunner`, contract tests).

### Module

```ts
@Module({
  imports: [DbModule],
  controllers: [SettingsController],
  providers: [SettingsService, SettingsRepository],
  exports: [SettingsService], // only what other features need
})
export class SettingsModule {}
```

- Import dependencies explicitly. `@Global()` only for true infrastructure
  (config, cache/Redis, DB connection).
- **No `forwardRef`.** If two features need each other, one emits a domain event.

## 5. Integrations (swappable services)

Follow ARCHITECTURE.md §2. Concretely, in Nest:

```ts
// <feature>.module.ts or common/http/<vendor>/<vendor>.module.ts
{ provide: INTERVIEW_LANGUAGE_MODEL, inject: [InterviewsConfigurationService],
  useFactory: (config) => createGroq({ apiKey: config.groqApiKey })(config.groqModel) },
{ provide: INTERVIEW_AI_RUNTIME_CONFIG, inject: [InterviewsConfigurationService],
  useFactory: (config): InterviewAiRuntimeConfig =>
    Object.freeze({ model: config.groqModel, timeoutMs: config.groqTimeoutMs }) },
```

```ts
// service depends only on the interface/type, injected by token
constructor(
  @Inject(INTERVIEW_LANGUAGE_MODEL) private readonly model: LanguageModel,
  @Inject(INTERVIEW_AI_RUNTIME_CONFIG) private readonly runtime: InterviewAiRuntimeConfig,
) {}
```

- Tokens are `Symbol`s exported next to the interface.
- Vendor clients that may be unconfigured resolve to `null`; the adapter
  exposes `get configured()` and the feature degrades.
- Every vendor call: timeout, structured log on completion/failure, error
  classified into `ProviderException(vendor, message, code, { category })`.
- AI output is validated with zod before use; AI-proposed writes go through
  the same validation and confirmation as user input.
- Full example: templates/nestjs/app/mail/
  (interface, useSend + Resend adapters, factory, queue facade, processor).

**Checklist: adding a vendor**
1. `mail-provider.interface.ts`-style interface + Symbol token (if it's a new capability).
2. `providers/<vendor>-<capability>.provider.ts` implementing it; errors → `ProviderException`.
3. Env keys in `env.validation.ts`, `.env.example`, deploy config (Secret vs ConfigMap).
4. One `case` in the module factory.
5. A spec with a fake client; no network in unit tests.

## 5b. Data and common services

Read the guide for the project's database, plus the services guide:

- [postgres-drizzle.md](postgres-drizzle.md): connection, schemas, repositories,
  queries, pagination, aggregations, transactions, migrations, db tests.
- mongodb.md: schemas, virtuals, claims/atomic writes,
  aggregations, pagination, indexes, transactions.
- [common-services.md](common-services.md): Redis, cache, locks/idempotency,
  BullMQ, events, sockets, storage, push, email, OTP, payments, AI, HTTP
  clients, PDF, throttling, utilities.

Nest wiring for each database:

```ts
// Postgres: DbModule exports the DB_CONNECTION provider; feature modules import DbModule.
@Module({ providers: [dbProvider, DatabaseHealthService], exports: [dbProvider, DatabaseHealthService] })
export class DbModule {}

@Injectable()
export class SettingsRepository {
  constructor(@Inject(DB_CONNECTION) private readonly db: Database) {}
}
```

```ts
// MongoDB: the root connection once, then each feature registers ONLY the schemas it owns.
MongooseModule.forRootAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    uri: config.getOrThrow<string>('MONGO_URL'),
    autoIndex: config.get<string>('NODE_ENV') !== 'production',
    serverSelectionTimeoutMS: 5_000,
  }),
}),

@Module({
  imports: [MongooseModule.forFeature([{ name: PaymentRequest.name, schema: PaymentRequestSchema }])],
  providers: [PaymentRequestsService, PaymentRequestsRepository],
  exports: [PaymentRequestsService],
})
export class PaymentRequestsModule {}

@Injectable()
export class PaymentRequestsRepository {
  constructor(
    @InjectModel(PaymentRequest.name)
    private readonly model: PaginateModel<PaymentRequestDocument> & AggregatePaginateModel<PaymentRequestDocument>,
  ) {}
}
```

A feature that needs another feature's data calls that feature's **service**
(or listens to its events). It does not register the other feature's schema.

Infrastructure modules (`RedisModule`, `AppCacheModule`, `StorageModule`) are
`@Global()` and live in `common/`. Capability modules with endpoints or queues
(`MailModule`, `NotificationsModule`) live in `app/` and are imported explicitly.

## 6. Config

```ts
ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnvironment })
```

`validateEnvironment(raw): Environment` is hand-written (or zod), returns a
normalized object, has its own spec, rejects placeholders, enforces secret
length ≥ 32 and that secrets differ, and requires `https` URLs in production.
Read config through typed getters (`<feature>-configuration.service.ts`) or
`config.getOrThrow<T>('KEY')`; never `process.env` in services.

## 7. Auth

- `JwtAuthGuard` and `RolesGuard` registered as `APP_GUARD` in `AuthModule`.
  Global, opt-out with `@Public()`. No Passport.
- Decorators in `common/decorators/auth.decorators.ts`
  (template):
  `@Public()`, `@Roles(...)`, `@CurrentUser()`; add `@RequirePermission(...)`
  for admin RBAC (permissions read from the DB per request).
- Access JWT HS256 (≥32-char secret, `algorithms: ['HS256']` on verify,
  issuer/audience set), `sid` claim → server-side session (revocable).
- Refresh: random 40 bytes, sha256 stored, rotated, reuse detection, HttpOnly
  cookie scoped to `/api/v1/auth`.
- Turnstile (or similar) + `@Throttle` on signup, login, OTP, password reset.
- Idempotency: `@UseInterceptors(IdempotencyInterceptor) @Idempotent({ required: true })`
  on money/create-once POSTs: `X-Idempotency-Key` (8–128 chars), Redis `SET NX`
  lock, payload fingerprint (422 on mismatch), cached response for 24h.

## 8. Queues, schedules, events

Full rules: [common-services.md §4–5](common-services.md). Summary:

```ts
// processors/maintenance.scheduler.ts
/** A BullMQ job scheduler with a fixed id exists once in Redis, so the run happens
 *  once per day across all replicas (unlike @Cron, which runs on every pod). */
await this.queue.upsertJobScheduler(DAILY_SCHEDULER_ID,
  { pattern: '0 3 * * *', tz: 'Africa/Lagos' },
  { name: 'daily', opts: { removeOnComplete: { count: 30 }, removeOnFail: { count: 30 } } });
```

- Queue names are exported constants. Jobs carry ids; processors re-read the DB.
- Retries per job: `attempts: 3, backoff: { type: 'exponential', delay: 2_000 }`.
- Domain events: names + payload types in `common/events/domain-events.ts`,
  emitted after commit, `@OnEvent(name, { async: true })` with try/catch + log.
- If a project has `@nestjs/schedule` `@Cron` jobs, they need a Redis lock or
  must only run on one instance. Prefer the BullMQ scheduler.

## 9. Testing

- `*.spec.ts` next to the code; Jest + ts-jest; `rootDir: src`.
- Services: construct by hand with typed fakes; repositories: `*.db.spec.ts`
  against a disposable local DB (skipped unless `<X>_TEST_DATABASE_URL` is local).
- `test/*.e2e-spec.ts` use `configureApp()` and supertest.
- Always test: domain functions, money, env validation, the XSS pipe, guards,
  and every bug fix (a test that fails before the fix).

## 10. New feature checklist

1. `app/<feature>/` with module, controller, service, repository, dto.
2. Schema/migration (named by hand) or Mongo schema + indexes.
3. Error codes in the feature's range + `domain/<feature>.errors.ts`.
4. `@ResponseMessage`, Swagger, `ENDPOINTS.md` entry.
5. Throttle sensitive routes; idempotency for create-once/money.
6. Specs for domain + service; db spec for tricky queries.
7. `bun run lint && bun run build && bun run test`.
