# Data layer: one shape, any database

**Default database: MongoDB** (Atlas free/shared tier or a small self-hosted
replica set). Postgres costs money from day one, so it is used only when the
client pays for it or the data is strongly relational/reporting-heavy.
Whatever the choice, the code is written so the database can be swapped
(MongoDB ⇄ Postgres ⇄ MySQL) by rewriting **only the repositories**.

The database is treated like any other vendor (ARCHITECTURE.md §2): an
interface + `Symbol` token, one implementation per database, chosen in one
module. Engine-specific rules live in mongodb.md and
[postgres-drizzle.md](postgres-drizzle.md); this file is what sits above them.

```
controller → service → UsersRepository (interface, token USERS_REPOSITORY)
                              │
              ┌───────────────┼────────────────┐
  MongoUsersRepository  DrizzleUsersRepository  (MySqlUsersRepository)
   mongoose model         drizzle pg-core          drizzle mysql-core
```

## 1. Layout

```
app/users/
  domain/
    user.ts                       the entity type the whole app uses
  repositories/
    users.repository.ts           interface UsersRepository + USERS_REPOSITORY token + filter/input types
    mongo-users.repository.ts     class MongoUsersRepository implements UsersRepository
    drizzle-users.repository.ts   (only if/when the project moves to Postgres)
    users.repository.contract.ts  shared test suite every implementation must pass
  schemas/user.schema.ts          Mongo schema (or db/schemas/users.schema.ts for Drizzle)
  services/users.service.ts       depends on UsersRepository only
```

Write **only the implementation you use.** The interface is what keeps the
door open; a second implementation is written on the day you switch, and the
contract tests tell you when it's done.

## 2. Domain types: the only shapes that leave a repository

```ts
// app/users/domain/user.ts
export const USER_STATUSES = ['active', 'suspended', 'deleted'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export interface User {
  id: string;            // ObjectId hex (24 chars) in every database
  email: string;
  firstName: string;
  status: UserStatus;
  walletBalanceKobo: number;
  createdAt: Date;
  updatedAt: Date;
}
```

- camelCase fields, `id: string`, `Date` for time, integer kobo for money.
- Never let a `HydratedDocument`, `Types.ObjectId`, `_id`, a Drizzle row type
  or a snake_case column name escape the repository. Services, DTOs and
  responses only ever see domain types.
- Storage casing is a storage detail: Mongo fields and SQL columns are
  snake_case; the repository maps them.

## 3. The repository interface: named by intent

```ts
// app/users/repositories/users.repository.ts
export const USERS_REPOSITORY = Symbol('USERS_REPOSITORY');

export interface UsersFilter {
  status?: UserStatus;
  search?: string;           // implementations escape it
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null; // opaque to callers
}

export interface UsersRepository {
  findById(id: string, tx?: Tx): Promise<User | undefined>;
  findByEmail(email: string, tx?: Tx): Promise<User | undefined>;
  list(filter: UsersFilter, cursor: string | null, limit: number): Promise<Page<User>>;
  create(input: NewUser, tx?: Tx): Promise<User>;
  updateProfile(id: string, changes: UserProfileChanges, tx?: Tx): Promise<User | undefined>;

  /** Debit only if the balance covers it. undefined = insufficient or missing. */
  debitWallet(id: string, amountKobo: number, tx?: Tx): Promise<User | undefined>;
}
```

Rules that keep it portable:

- **Methods say what, never how.** `debitWallet`, `claimPendingPayout`,
  `markEmailVerified`, not `findOneAndUpdate` or `rawQuery`. Concurrency
  lives inside the method: Mongo uses a guarded `findOneAndUpdate`, SQL uses
  `UPDATE … WHERE balance >= $1 RETURNING *` (MySQL: update then re-select
  inside the transaction).
- **Inputs are typed objects**, never Mongo filter objects or SQL fragments.
  No `filter: FilterQuery<…>` parameters.
- Missing → `undefined`; guard failed → `undefined` or a typed sentinel
  error. Repositories never throw HTTP exceptions (services do).
- Pagination is always `{ items, nextCursor }` with an opaque cursor
  (base64url of the sort key + id). Numbered pages only for admin tables, and
  then `{ items, page, pageSize, total, totalPages }` from both engines.
- Ids are validated at the boundary: an id that isn't a valid ObjectId
  returns `undefined` (a 404), not a cast error (a 500).

## 4. Transactions: one runner, an opaque `Tx`

```ts
// common/db/transaction-runner.ts
export type Tx = { readonly __brand: 'Tx' };   // opaque outside the db layer
export const TRANSACTION_RUNNER = Symbol('TRANSACTION_RUNNER');

export interface TransactionRunner {
  run<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
}
```

```ts
// Mongo implementation: Tx wraps a ClientSession
export class MongoTransactionRunner implements TransactionRunner {
  constructor(@InjectConnection() private readonly connection: Connection) {}
  run<T>(work: (tx: Tx) => Promise<T>) {
    return this.connection.transaction((session) => work(session as unknown as Tx));
  }
}
// Drizzle implementation: Tx wraps the transaction executor
export class DrizzleTransactionRunner implements TransactionRunner {
  constructor(@Inject(DB_CONNECTION) private readonly db: Database) {}
  run<T>(work: (tx: Tx) => Promise<T>) {
    return this.db.transaction((executor) => work(executor as unknown as Tx));
  }
}
```

```ts
// service: orchestrates several repositories in one transaction, engine-agnostic
await this.transactions.run(async (tx) => {
  const payer = await this.users.debitWallet(payerId, amountKobo, tx);
  if (!payer) throw new AppException(ErrorCodes.INSUFFICIENT_BALANCE, 'Insufficient balance');
  await this.transfers.create({ payerId, payeeId, amountKobo }, tx);
});
```

- `tx` is always the **last, optional** argument. Each repository unwraps it
  (`session` for Mongo, `executor ?? this.db` for Drizzle).
- Mongo transactions need a replica set (Atlas always is; locally a one-node
  `rs0`). Use them whenever available.
- Slow calls (HTTP, AI, email) stay outside `run()`. Side effects go out as
  domain events after it resolves.

## 5. Reports and aggregations

Heavy reads get their own repository interface returning row types:

```ts
export interface RevenueReportRepository {
  dailyTotals(range: DateRange, merchantId?: string): Promise<DailyRevenueRow[]>;
}
```

The Mongo implementation is an aggregation pipeline, the SQL one a `GROUP BY`
with `FILTER`. These are the parts you **will** rewrite when switching, so
keep them few, typed and covered by contract tests with fixed fixtures.

## 6. What not to depend on outside a repository

| Engine feature | Allowed inside the repository | Never in services |
|---|---|---|
| Mongo `populate`, virtuals | map to a domain field or a `…WithOwner` type | relying on populated paths |
| Mongo `$inc`, `$push`, array filters | inside intent methods | building update docs |
| SQL `FOR UPDATE`, advisory locks | inside intent methods | raw `sql\`\`` |
| Postgres-only (`jsonb` ops, partial indexes, `RETURNING`) | fine, note the MySQL equivalent in a comment | — |
| Database enums (`pgEnum`) | never: `as const` arrays + CHECK / schema `enum` | — |
| Auto-increment ids | never: ObjectId hex strings in every engine | exposing sequential ids |

Keep schemas portable: integer kobo (not `numeric` or `Decimal128` unless
totals pass 2^53), UTC timestamps, string ids, enums as strings,
nested data only where the document really is one unit (it becomes `jsonb`
in Postgres / `json` in MySQL).

## 7. Wiring (Nest)

```ts
@Module({
  imports: [MongooseModule.forFeature([{ name: UserModel.name, schema: UserSchema }])],
  providers: [
    UsersService,
    { provide: USERS_REPOSITORY, useClass: MongoUsersRepository }, // the ONE line to change
  ],
  exports: [UsersService],
})
export class UsersModule {}
```

```ts
@Injectable()
export class UsersService {
  constructor(
    @Inject(USERS_REPOSITORY) private readonly users: UsersRepository,
    @Inject(TRANSACTION_RUNNER) private readonly transactions: TransactionRunner,
  ) {}
}
```

Express does the same in `container.ts`:
`const users: UsersRepository = new MongoUsersRepository(UserModel);`.

## 8. Contract tests

```ts
// users.repository.contract.ts
export function usersRepositoryContract(make: () => Promise<{ repo: UsersRepository; reset: () => Promise<void> }>) {
  describe('UsersRepository contract', () => {
    it('returns undefined for a malformed id instead of throwing', async () => { … });
    it('refuses a debit larger than the balance', async () => { … });
    it('pages with a stable cursor and no duplicates', async () => { … });
  });
}
// mongo-users.repository.db.spec.ts → usersRepositoryContract(() => makeMongoRepo())
// drizzle-users.repository.db.spec.ts → usersRepositoryContract(() => makeDrizzleRepo())
```

The contract suite is the definition of "the switch is done".

## 9. Switching databases, step by step

1. Add the new schema (Drizzle `db/schemas/…`), keeping column names = the
   snake_case Mongo field names.
2. Write `drizzle-<x>.repository.ts` for each interface; run the contract suite.
3. Swap the `useClass` lines and the `TRANSACTION_RUNNER` provider.
4. Migrate data with a one-off script (ObjectId hex strings stay valid string
   ids, since SQL stores the same `char(24)` format). Dry-run with counts first.
5. Delete the old implementations once production has run on the new ones.
