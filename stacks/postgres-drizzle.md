# Postgres + Drizzle

How we write Postgres code. Reference: `vocintervue-server` (Drizzle 0.45,
postgres-js, Supabase via the Supavisor pooler). Works the same in Nest and
Express; only the injection differs.

## 1. Connection

```ts
// db/db.provider.ts
export const DB_CONNECTION = Symbol('DB_CONNECTION');
export type Database = PostgresJsDatabase<typeof schema>;   // exported ONCE, imported everywhere
/** The database or an open transaction. */
export type DbExecutor = Pick<Database, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

const DEFAULT_POOL_MAX = 5;

/**
 * Sized for a shared pooler (Supavisor/PgBouncer): every process takes slots
 * from one pool, so the driver's default of 10 held forever exhausts it.
 * prepare: false is required in transaction-pooling mode.
 */
export const dbProvider: FactoryProvider<Database> = {
  provide: DB_CONNECTION,
  inject: [ConfigService],
  useFactory: (config: ConfigService) =>
    drizzle(
      postgres(config.getOrThrow<string>('DATABASE_URL'), {
        max: config.get<number>('DATABASE_POOL_MAX') ?? DEFAULT_POOL_MAX,
        idle_timeout: 120,
        max_lifetime: 30 * 60,
        connect_timeout: 10,
        prepare: false,
      }),
      { schema },
    ),
};
```

- One pool per process. Health checks use a **separate** `max: 1` client so a
  busy pool can't fail the probe.
- Two URLs: `DATABASE_URL` (app, transaction pooling) and
  `MIGRATION_DATABASE_URL` (session mode, needed for advisory locks).
- The app's DB role has `statement_timeout` and
  `idle_in_transaction_session_timeout` (60s). The migrator lifts them.
- Express: build the same `drizzle(postgres(...))` in `container.ts` and pass
  it to repositories' constructors.

## 2. Schemas

```
src/db/schemas/
  shared.ts                 id/timestamp helpers, sqlList()
  users.schema.ts           one file per aggregate
  interview-sessions.schema.ts
  index.ts                  export * from each file (drizzle.config points here)
```

```ts
// common/ids/object-id.ts
import { ObjectId } from 'bson'; // the BSON package only, not the Mongo driver
export const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/;
/** Same id shape as MongoDB: 24 lowercase hex chars (4-byte timestamp + random + counter). */
export const generateObjectId = (): string => new ObjectId().toHexString();
export const isObjectId = (value: string): boolean => OBJECT_ID_PATTERN.test(value);

// db/schemas/shared.ts
export const objectIdPk = () => char('id', { length: 24 }).$defaultFn(generateObjectId).primaryKey();
export const objectIdRef = (name: string) => char(name, { length: 24 });
/** Every id column gets this CHECK so a malformed id can never be stored. */
export const objectIdCheck = (name: string, column: AnyPgColumn) =>
  check(name, sql`${column} ~ '^[0-9a-f]{24}$'`);
export const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
    .$onUpdate(() => new Date()),
};
/** For CHECK constraints built from `as const` arrays. Code constants only, never input. */
export const sqlList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));
```

```ts
// db/schemas/interview-sessions.schema.ts
export const INTERVIEW_STATUSES = ['creating', 'awaiting_answer', 'evaluating', 'completed', 'abandoned'] as const;
export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];
const LIVE_STATUSES = ['creating', 'awaiting_answer', 'evaluating'] as const;

export const interviewSessions = pgTable(
  'interview_sessions',
  {
    id: objectIdPk(),
    userId: objectIdRef('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    status: varchar('status', { length: 20 }).$type<InterviewStatus>().notNull().default('creating'),
    version: integer('version').notNull().default(1),
    /** Shape validated with zod in the service; see interview-plan.schema.ts. */
    plan: jsonb('plan').$type<QuestionPlan>().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    objectIdCheck('interview_sessions_id_check', table.id),
    check('interview_sessions_status_check', sql`${table.status} IN (${sqlList(INTERVIEW_STATUSES)})`),
    check('interview_sessions_version_check', sql`${table.version} >= 1`),
    // One live interview per user, enforced by the database, not just code.
    uniqueIndex('uq_interview_sessions_live_user').on(table.userId)
      .where(sql`${table.status} IN (${sqlList(LIVE_STATUSES)})`),
    // Keyset list: newest first per user.
    index('idx_interview_sessions_user_created').on(table.userId, table.createdAt.desc(), table.id.desc()),
  ],
);
```

Rules:
- Table names snake_case plural; TS export camelCase plural; columns camelCase
  in TS with explicit snake_case names (`firstName: varchar('first_name', …)`).
- **IDs: MongoDB ObjectId format** for every table: `char(24)`, lowercase hex,
  generated in the app with `generateObjectId()` (the `bson` package), with a
  CHECK on the pattern. Same id shape as the Mongo projects, so ids, validators
  (`isObjectId`), DTO rules (`@IsMongoId()`), routes and frontend types are
  identical whichever database is underneath, and moving data between Mongo
  and Postgres keeps every id. Foreign keys are `char(24)` too.
  Ordering: the first 4 bytes are a timestamp in **seconds**, so ids sort by
  creation second but not strictly within the same second across servers.
  Use `(created_at, id)` for "newest first" lists; `id` alone is only a
  tie-breaker.
  Business references get a prefix: `BPT-DR-${generateObjectId().toUpperCase()}`.
  No `serial`/identity ids (they leak counts and don't port); existing ULID
  tables (Vocintervue) stay as they are.
- **Timestamps: always `withTimezone: true`**, `defaultNow().notNull()`, and
  `updatedAt` maintained by `$onUpdate` (don't hand-set it in 60 places).
- `varchar` with an explicit length; `text` only for long bodies.
- **No `pgEnum`.** `as const` array → union type → `varchar().$type<Union>()`
  → CHECK generated from the **same** array with `sqlList`. Never hand-copy
  the list into SQL.
- Encode invariants as named CHECKs (`<table>_<rule>_check`): ranges,
  cross-column rules, `version >= 1`, `url LIKE 'https://%'`.
- `jsonb` columns are typed (`.$type<Interface>()`) and validated with zod in
  the service on read and before write. Settings-style jsonb: defaults live in
  code and are merged on read, so new keys need no migration.
- Money: `integer`/`bigint` minor units (kobo), or `numeric(12,2)` read as a
  string and converted through `money.util.ts`. Never `real`/`double`.
- Foreign keys choose `onDelete` on purpose: `cascade` for owned children,
  `set null` for audit and accounting rows (history survives the user). No FK
  for rows with independent retention, with a comment saying so.
- Index names: `idx_<table>_<cols>` and `uq_<table>_<cols>`. Every keyset list
  has a `(sort…, id)` index. Partial indexes match the query's `WHERE` exactly.
- Composite PKs with `primaryKey({ columns: [...] })` for pure join/settings
  tables.
- No `relations()`: joins are explicit in repositories.
- Schemas don't import from `app/`. Shared types/constants they need live in
  the schema file or `common/`.
- Row types are exported from the repository that owns the table:
  `export type InterviewSessionRow = typeof schema.interviewSessions.$inferSelect;`
  `export type InterviewSessionInsert = typeof schema.interviewSessions.$inferInsert;`

## 3. Repositories

```ts
@Injectable()
export class InterviewsRepository {
  constructor(@Inject(DB_CONNECTION) private readonly db: Database) {}

  // ─── Reads ─────────────────────────────────────────────

  /** One of the user's interviews, or undefined. */
  async findOwned(userId: string, sessionId: string): Promise<InterviewSessionRow | undefined> {
    const [row] = await this.db
      .select()
      .from(interviewSessions)
      .where(and(eq(interviewSessions.id, sessionId), eq(interviewSessions.userId, userId)))
      .limit(1);
    return row;
  }
}
```

- Only repositories touch `db`. One repository per aggregate, sections with
  `// ─── … ───` banners, a JSDoc line per public method saying why.
- Method names: `findX` / `findOwnedX` (one or undefined), `listX` (many),
  `countX`, `createX`, `updateX`, `upsertX`, `deleteX`/`deleteOwnedX`,
  `markX` (status changes), `claimX`/`lockX`, `xAtomically` (multi-step
  transactions), `updateIfVersion`. No `getX` (that's a service word).
- Not found returns **`undefined`**. Booleans only for "did it happen"
  (`markGenerating(): Promise<boolean>`). Repositories **don't throw HTTP
  exceptions**: they return, or throw a domain sentinel
  (`StaleVersionError`) the service maps to a 409.
- Always `await` and return data, never an unexecuted query builder.

## 4. Queries

```ts
/** Columns for list views. Descriptions and transcripts are never loaded here. */
const LIST_COLUMNS = {
  id: jobs.id,
  title: jobs.title,
  companyName: jobs.companyName,
  rankAt: jobs.rankAt,
  hasFullDescription: sql<boolean>`(${jobs.description} IS NOT NULL)`,
  employerName: jobEmployerSources.employerName,
};

async listPage(filters: JobListFilters, cursor: JobCursor | null, limit: number): Promise<JobListRow[]> {
  const conditions: (SQL | undefined)[] = [
    visibleJobs(),
    filters.market ? eq(jobs.market, filters.market) : undefined,
    filters.search ? ilike(jobs.title, containsPattern(filters.search)) : undefined,
  ];
  if (cursor) {
    conditions.push(sql`(${jobs.rankAt}, ${jobs.id}) < (${cursor.rankAt.toISOString()}::timestamptz, ${cursor.id})`);
  }
  return this.db
    .select(LIST_COLUMNS)
    .from(jobs)
    .leftJoin(jobEmployerSources, eq(jobEmployerSources.source, jobs.source))
    .where(and(...conditions))
    .orderBy(desc(jobs.rankAt), desc(jobs.id))
    .limit(limit + 1);           // one extra row tells the caller there is more
}
```

Rules:
- **Select builder with an explicit column map.** `db.query.x.findFirst` is
  fine for a single-row key lookup. Bare `.select()` only for full rows you
  are about to lock and modify.
- Every user-facing query is scoped by owner (`eq(t.userId, userId)`).
- Conditions are `(SQL | undefined)[]` passed to `and(...)`. Reusable
  predicates are functions returning `SQL` (`visibleJobs()`), living in the
  repository or `domain/<x>-query.ts`.
- Guard empty arrays before `inArray`/`notInArray`.
- LIKE/ILIKE input goes through `containsPattern()` (escapes `\ % _`).
- Bind dates in raw fragments as `${date.toISOString()}::timestamptz`
  (postgres-js can't bind a raw `Date` inside `sql```).
- **Ordering always ends with `id`** as a tiebreaker.
- `sql<T>` fragments are typed; counts are `count()` or
  `sql<number>`count(*)::int``; use `FILTER (WHERE …)` for conditional counts.
- `sql.raw` only with code constants, with a comment saying so.
- Large reports may be raw CTEs through `db.execute<RowShape>(sql…)`; map
  snake_case rows to camelCase in the repository.
- Independent queries run in `Promise.all`. Per-row queries in a loop are a
  bug: fetch the page, then one grouped `inArray` query for the extras.

### Pagination

| Use | Shape |
|---|---|
| Feeds, infinite scroll, job boards | keyset: `(sort, id) < (cursor)` + `limit + 1`; cursor is opaque base64url of `"<iso>_<objectId>"`, decoded defensively (invalid → first page) |
| Newest-first by id only | avoid: ObjectIds only sort to the second; use `(createdAt, id)` keyset |
| Admin tables that need filters + stable pages | signed cursor: `base64url(JSON{resource, filtersHash, asOf, position}).hmac`, verified with `timingSafeEqual`, rows filtered `createdAt <= asOf` |
| Numbered pages (rare) | `count(*) OVER ()::int` as a column in the same query; fall back to a count when past the last page |

### Aggregations

```ts
const [summary] = await this.db
  .select({
    total: count(),
    completed: sql<number>`count(*) filter (where ${interviewSessions.status} = 'completed')::int`,
    averageScore: sql<number | null>`round(avg(${interviewReports.score}), 2)::float`,
  })
  .from(interviewSessions)
  .leftJoin(interviewReports, eq(interviewReports.sessionId, interviewSessions.id))
  .where(eq(interviewSessions.userId, userId));
```

`groupBy` + `orderBy(desc(sql`max(...)`))` for "top N"; window functions
(`row_number() OVER (PARTITION BY …)`) for "latest per group" in one query.

### Writes

```ts
// Chunked bulk upsert. Rows per statement are sized by parameter count.
const UPSERT_CHUNK = 200;
for (let start = 0; start < items.length; start += UPSERT_CHUNK) {
  const rows = await this.db
    .insert(jobs)
    .values(items.slice(start, start + UPSERT_CHUNK))
    .onConflictDoUpdate({
      target: [jobs.source, jobs.guid],
      set: {
        title: sql`excluded.title`,
        // Keep a full description we already have when the feed only sends a teaser.
        description: sql`COALESCE(excluded.description, ${jobs.description})`,
        lastSeenAt: sql`excluded.last_seen_at`,
      },
    })
    .returning({ inserted: sql<boolean>`(xmax = 0)` });   // xmax is 0 only on fresh inserts
  for (const row of rows) row.inserted ? (inserted += 1) : (updated += 1);
}
```

- `.returning()` on writes, narrowed to what the caller needs; an empty result
  means "nothing matched".
- Upserts always name their `target`; `onConflictDoNothing({ target })` too.
- Never overwrite `id`/`createdAt` on conflict.
- Deletes are owner-scoped and `.returning({ id })`.

## 5. Transactions and concurrency

```ts
/** Lock the user row: serializes plan/allowance checks with every other write for this user. */
lockUser(tx: DbExecutor, userId: string) {
  return tx.select().from(users).where(eq(users.id, userId)).limit(1).for('update');
}

createSessionAtomically(userId: string, input: NewSession) {
  return this.db.transaction(async (tx) => {
    const [user] = await this.lockUser(tx, userId);
    assertCanStart(user, input);                       // pure domain rule
    const [session] = await tx.insert(interviewSessions).values({ userId, ...input }).returning();
    await tx.insert(usageEvents).values({ userId, kind: 'interview_started', sessionId: session.id });
    return session;
  });
}
```

- Transactions live in repositories (`xAtomically`), or the repository exposes
  `transaction(work)` and helpers that take a `tx: DbExecutor` first argument
  so a service can orchestrate several repositories in one transaction.
  Read helpers take `executor: DbExecutor = this.db` so they work in and out
  of a transaction.
- **Keep them short. No HTTP, AI or email inside.** Charge/record after the
  slow call in a second short transaction that re-checks the limit under lock.
  Side effects (domain events, provider calls) are collected and run **after
  commit**.
- Row locks: `.for('update')` before read-modify-write. Lock the parent row
  (usually the user) to serialize allowance checks.
- Work queues in a table: `.for('update', { skipLocked: true })` + `leasedUntil`.
- No row to lock yet (e.g. "first admin", "email not taken"):
  `pg_advisory_xact_lock(hashtext('scope'), hashtext(${key}))`.
- **Optimistic concurrency** for user edits: `version` column,
  `where(eq(t.version, expectedVersion))`, `set({ version: sql`${t.version} + 1` })`,
  empty `returning()` → 409 with the current version.
- **Idempotency**: unique constraints (`(session_id, client_answer_id)`),
  `ON CONFLICT DO NOTHING … RETURNING` then read back, plus a payload
  fingerprint to reject a reused key with a different body.
- Unique violations: one shared `isUniqueViolation(error)` in
  `common/db/pg-errors.ts` (checks `code === '23505'` through `error.cause`),
  mapped to 409 in the service.
- Default isolation (READ COMMITTED) + locks/CAS/unique keys. If you raise the
  isolation level, retry on `40001`.

## 6. Migrations

- `drizzle.config.ts`: `schema: './src/db/schemas/index.ts'`, `out: './drizzle'`,
  `strict: true`.
- Generate with drizzle-kit, then **rename** to `NNNN_what_it_does.sql` and
  **edit by hand**: add comments, fix ordering, add backfills.
- **Expand / contract**: a migration must work with the release that is
  still running. Add nullable/defaulted columns first; remove columns in a
  later deploy.
- Backfills are their own migration and report what they did:

```sql
DO $$ DECLARE updated integer; BEGIN
  UPDATE "users" SET "plan_source" = 'comp' WHERE "plan" = 'pro' AND "plan_source" IS NULL;
  GET DIAGNOSTICS updated = ROW_COUNT;
  RAISE NOTICE 'plan_source_backfill comped_users=%', updated;
END $$;
```

- SQL that mirrors TS logic is labelled `-- KEEP IN SYNC with canonicalEmail() in …`.
- Seed rows use fixed ObjectId hex strings and `ON CONFLICT DO NOTHING`.
- Apply with `scripts/migrate.mjs` (runtime deps only: `drizzle-orm/postgres-js/migrator`)
  under `pg_advisory_lock`, on a session-mode URL, as a Kubernetes Job / deploy
  step **before** the rollout. Scripts: `db:generate`, `db:migrate`.

## 7. Tests

- `*.db.spec.ts` against a real local Postgres, migrated with the real
  migrator, gated by `<AREA>_TEST_DATABASE_URL` and **refusing non-localhost
  hosts**; header comment with the exact `docker run` command.
- Construct the repository directly with a `drizzle(postgres(url))` instance.
  Clean tables in FK order in `beforeEach` (or `TRUNCATE … CASCADE`).
- Fixture factories with partial overrides; fixed clocks.
- Test the races: "exactly one of two concurrent saves wins".
