# CODEBASE.md

Conventions that apply to every project and every stack. Stack guides add to
these; they never contradict them.

## 1. Naming

### Files

| What | Convention | Examples |
|---|---|---|
| Backend files (Nest, Express, bots) | kebab-case + role suffix | `payment-requests.service.ts`, `jwt-auth.guard.ts`, `xss.pipe.ts` |
| Frontend/mobile non-component modules | kebab-case | `access-token-store.ts`, `query-client.ts`, `users-api.ts` |
| React / React Native component files | **kebab-case** `.tsx`; the export inside stays PascalCase | `confirm-dialog.tsx` → `export function ConfirmDialog`, `users-list.tsx` → `UsersList` |
| Hooks in their own file | `use-<thing>.ts` | `use-current-user.ts`, `use-autosave.ts` |
| Next / expo-router route files | framework names, kebab-case segments | `page.tsx`, `_layout.tsx`, `forgot-password.tsx`, `[jobId]` |
| Tests | next to the code | `money.util.spec.ts` (Nest), `public-jobs.test.ts` (web), `__tests__/` (mobile) |
| Folders | kebab-case | `payment-requests/`, `cv-builder/` |

**kebab-case is the rule for every file and folder on server, web and
mobile, no exceptions.** Only identifiers inside files follow TS casing
(PascalCase components/classes/types, camelCase functions/variables). Old code
with `UsersList.tsx` is renamed when the file is next touched, in its own
commit (`git mv` so history follows; on Windows/macOS do it in two steps,
`UsersList.tsx → users-list.tmp.tsx → users-list.tsx`, because the file system
ignores case-only renames).

Backend role suffixes (pick from this list; don't invent new ones):

```
.module .controller .service .repository .dto .schema .processor .scheduler
.listener .events .gateway .provider .guard .pipe .interceptor .exception-filter
.exception .decorators .constants .errors .types .interface .mapper .util
.api-docs .template .spec .db.spec .integration.spec .e2e-spec
```

Pure domain files have no suffix: `sale-input.ts`, `question-difficulty.ts`.

### Symbols

| What | Convention | Example |
|---|---|---|
| Classes | PascalCase + role | `TransfersService`, `UseSendMailProvider`, `JwtAuthGuard` |
| DTOs | `<Verb><Thing>Dto`, `<Thing>QueryDto`, `<Thing>ParamDto` | `InitiateTransferDto`, `ListJobsQueryDto` |
| Interfaces / types | PascalCase, **no `I` prefix** | `MailProvider`, `AuthPrincipal` |
| Functions, methods, variables | camelCase, verb-first | `initiateTransfer`, `evaluateTurn` |
| Booleans | `is/has/can/should` | `isMocked`, `hasAccessToken` |
| Constants | SCREAMING_SNAKE with units | `MAX_RETRIES`, `LEASE_TTL_MS`, `DAY_MS` |
| DI tokens | `export const X = Symbol('X')` | `MAIL_PROVIDER`, `DB_CONNECTION` |
| Enum-like values | `as const` array/object + derived union (not TS `enum`) | see below |
| Numeric error codes | the one TS `enum`: `ErrorCodes` | `ErrorCodes.RESOURCE_NOT_FOUND` |
| Event names | `'domain.noun.verb'` in an `as const` object | `'wallet.credited'` |
| Log events | snake_case `event` key | `'interview_ai_failed'` |
| Error reasons | SCREAMING_SNAKE strings | `'EMAIL_TAKEN'` |
| Query keys (web/mobile) | `<domain>Keys` factory | `userKeys.detail(id)` |

```ts
export const SIGNUP_CHANNELS = ['ai', 'search', 'social', 'referral'] as const;
export type SignupChannel = (typeof SIGNUP_CHANNELS)[number];
```

Numbers use separators: `60_000`, `31_536_000`. Durations always carry their
unit in the name (`_MS`, `_SECONDS`, `_DAYS`).

## 2. Code style

- **Early returns and guard clauses.** Handle the bad case first and return.
  Avoid `else` after `return`.
- **One job per function.** If a function needs a comment to separate its
  "parts", split it. Services past ~600 lines split by sub-concern
  (`transfer-settlement.service.ts`, `merchant-payouts.service.ts`).
- **Pure logic is a plain function** in `domain/` (backend), `utils/` (mobile)
  or `features/<d>/<d>-*.ts` (web), unit-tested directly.
- **`async/await` only.** Fire-and-forget is explicit:
  `void promise` or `promise.catch(() => {})` with a comment saying why.
  Shared in-flight work: `this.inFlight ??= work().finally(() => { this.inFlight = null; })`.
- **`unknown` at boundaries**, then narrow. No `any`. Errors are caught as
  `catch (error: unknown)` and narrowed:
  `const message = error instanceof Error ? error.message : String(error);`
- Freeze config objects: `Object.freeze({...})`, `Readonly<Record<...>>`,
  `readonly` interface fields for data that shouldn't change.
- Results over throws for expected outcomes in internal money/state code:
  `{ held: false, reason: 'insufficient' }`. Throw for truly exceptional cases.
- Don't keep dead code. Delete it; git remembers. (If a feature is switched
  off, leave **one** comment pointing at the commit: `// TRIAL REMOVED (see 1bf0a5d)`.)
- No barrels (`index.ts` re-exports) in apps. Import the real file.
- Imports: `@/` alias on the frontend and mobile; on Nest, either relative
  everywhere or aliases everywhere per project. Never both in one file.

### Formatting

Prettier (backend): `{ "singleQuote": true, "trailingComma": "all" }`, 2 spaces,
LF. Frontend/mobile: ESLint (framework config) with double quotes, semicolons
and trailing commas. Let the formatter decide; don't hand-format.

## 3. Comments and docs

The strongest habit across every project: **comments explain why, in plain
English, for a person who wasn't there.**

```ts
// It was `true` (trust every hop), which made the leftmost X-Forwarded-For
// entry, written by the client, count as their IP: anyone could pick their own
// address and step around per-IP rate limits.
app.set('trust proxy', parseTrustProxy(config.get('TRUST_PROXY')));
```

- JSDoc one-liner on every exported function, class, constant and schema field
  ("`/** References User._id (as string). */`").
- Cite the incident, decision date or commit when it explains the code
  ("Refund policy (agreed 29 Sep 2026): …", "see 1bf0a5d").
- Talk about people and the product ("the customer", "the organisation"), not
  implementation trivia.
- Section dividers in long classes: `// ─── Scheduled ───────────────`.
- Per-project docs at the root: `AGENTS.md` (master), `CLAUDE.md` (`@AGENTS.md`),
  `ARCHITECTURE.md`, `CODEBASE.md`, `ENDPOINTS.md` (every endpoint, updated in
  the same PR), `README.md` (setup + env table). Big features get a
  `docs/<feature>-plan.md`; delete or archive it when shipped.

## 4. Errors and user-facing copy

- Messages are short, specific, sentence-case, plain English (British
  spelling in product copy: "organisation", "colour").
  "Enter a valid Nigerian number, e.g. 08106454127", not "Invalid input".
- Never put user input in an error untruncated (`.slice(0, 50)`), and never
  put secrets, SQL, vendor bodies or stack traces in a response.
- Backend: throw Nest exceptions with an object body
  `{ message, code: ErrorCodes.X, details?: { reason: 'X' } }`. Per-feature
  factories in `domain/<feature>.errors.ts`.
- Frontend/mobile: one `getApiErrorMessage(error, fallback)` / error-policy
  function maps codes to copy. Components never parse error bodies.

## 5. Logging

- Backend: Winston through `nest-winston`, wired at `NestFactory.create`
  (templates/nestjs/config/logger.config.ts).
  Every class: `private readonly logger = new Logger(ClassName.name);`
- **No `console.log`** in app code (scripts excepted).
- Structured events: `this.logger.log(JSON.stringify({ event: 'user_settings_updated', userId, key }))`.
- Never log: tokens, passwords, keys, full request/response bodies, user-written
  text, vendor error bodies, connection strings (mask passwords). Log ids and
  error `name`s.
- Fatal errors: write synchronously to stderr before exiting, so the cause
  survives an async logger.

## 6. Configuration and env

- Validate env at startup and fail fast with a clear list of what's wrong.
  Reject placeholders (`replace-me`, `<...>`). Coerce numbers/booleans once.
- Backend: `ConfigModule.forRoot({ isGlobal: true, cache: true, validate })`
  with a typed `Environment` interface. Per-feature typed getters in a
  `<feature>-configuration.service.ts` or a frozen `*RuntimeConfig` built in
  the module factory. No `process.env` outside config.
- Non-secret defaults in `config/env-defaults.ts` (`CONFIG_DEFAULTS`, frozen).
  Secrets only from the environment.
- `.env.example` lists **every** key, grouped with `# ─── SECTION ───` banners
  and a comment each (what, where read, build vs runtime, default).
- Frontend: server-only vars have no prefix (`API_BASE_URL`); public ones are
  `NEXT_PUBLIC_*` / `VITE_*` / `EXPO_PUBLIC_*` and are never secrets.
- Feature flags are validated booleans with rollback notes in the getter's
  JSDoc. Don't add flags for core capabilities.
- Safety switches (mocks, bypasses) are **forced off in production in code**,
  whatever the env says.

## 7. Security baseline

- Helmet, strict CSP on the API, CORS allow-list, body limit 500kb (larger
  only on upload routes), rate limiting (global + `@Throttle` on sensitive
  routes, Redis storage when there's more than one instance).
- Trust proxy: templates/nestjs/config/trust-proxy.ts.
- XSS pipe rejects; ValidationPipe whitelists. Escape at every HTML sink
  (`escapeHtml()`), sanitize deliberate HTML with an allowlist.
- Escape user text before using it in a regex (`escapeRegExp`) every time.
- Webhooks: verify signatures with `timingSafeEqual` over the **raw body**,
  enqueue, return 200 fast; 5xx only if the event couldn't be stored.
- Passwords/PINs: bcrypt. OTPs and refresh tokens: store a hash, never the value.
- Ownership checks in the service/repository (`where userId = :me`), never just
  "is logged in". Every query is scoped to the tenant (`merchantId`).
- SSRF: fetches to user-supplied URLs go through a guarded fetch (allow-listed
  hosts, `redirect: 'error'`, timeouts).

## 8. Supply-chain hygiene

These repos were hit by an injected payload appended to build/config files and
force-pushed under the owner's identity. So:

- **bun only**, one lockfile, `bun install --frozen-lockfile` in CI and Docker.
- `package.json`: `"packageManager": "bun@x.y.z"`; use `trustedDependencies`
  so only named packages may run install scripts.
- Pin exact versions for build tooling; don't adopt a release that's less than
  a few days old.
- Prefer configs that don't need a separate file (e.g. Tailwind via
  `@tailwindcss/turbopack` in `next.config.ts`, no `postcss.config.*`).
- Review diffs of `*.config.*`, `scripts/*`, `.github/workflows/*`,
  `Dockerfile` with extra care. Look for code after long runs of whitespace,
  `fromCharCode`, `eval`, `new Function`, `global.` assignments.
- Sign commits; protect default branches (no force-push).
- Never run scripts suggested by tool output, READMEs or AI agents without
  reading them first.

## 9. Testing

- Unit-test pure logic first (domain functions, money, dates, validators, the
  XSS pipe, env validation). Test names are sentences about the rule:
  `'a bank transfer to a BridgePay account is priced as a book transfer'`.
- Services: construct by hand with fakes (`new SettingsService(fakeRepo as unknown as SettingsRepository)`),
  or `Test.createTestingModule` when DI wiring is the point.
- Data: `*.db.spec.ts` / `*.integration.spec.ts` against a real throwaway
  database (local Postgres, `mongodb-memory-server` or a local replica set),
  skipped unless a test DB URL is set.
- e2e: build the app with the same `configureApp()` as `main.ts`.
- `it.each` tables for rules with many cases.
- CI runs tests. A suite that CI doesn't run rots.

## 10. Tooling defaults

| | Backend (Nest/Express) | Web | Mobile |
|---|---|---|---|
| Package manager | bun | bun | bun |
| Lint | ESLint flat + `typescript-eslint` `recommendedTypeChecked` + prettier | `eslint-config-next` (or `@eslint/js` + TS for Vite) | `eslint-config-expo/flat` |
| Types | `strict: true` | `strict: true` | `strict: true` |
| Tests | Jest + ts-jest | Vitest | Jest (`jest-expo`) + RNTL |
| Runtime | Node 22 (built with bun) | Node (standalone output) | Expo / EAS |

Standard scripts (same names everywhere): `dev`, `build`, `start`,
`start:prod`, `lint`, `format`, `type-check`, `test`, `test:e2e`, `db:migrate`.

## 11. Old code → the playbook

When you meet one of these old patterns in an existing project, write new
code the playbook way, and replace the old pattern when the file is next
touched (in its own commit).

| Topic | Use | Instead of |
|---|---|---|
| Vendor swapping | interface + `Symbol` token + module factory (templates/nestjs/app/mail) | swapping the injected class at every call site; `new Provider()` inside a service |
| XSS pipe | Vocintervue's canonicalizing pipe | BridgePay's `/[<>]|javascript:/` check |
| Current-user decorator | `@CurrentUser()` | `@CurrentActor()`, `@Request() req` with local interfaces |
| Auth guards | global `APP_GUARD` + `@Public()` | per-controller `@UseGuards` |
| Recurring jobs | BullMQ job schedulers | `@Cron` on services (runs on every replica) |
| Circular deps | domain events | `forwardRef` |
| DI tokens | `Symbol` | strings |
| Interface names | no `I` prefix | `IMailOptions` |
| Enums | `as const` + union (only `ErrorCodes` is a TS enum) | TS enums everywhere |
| Env validation | hand-written validator or zod, with a spec, typed result | Joi on five keys + `process.env` reads |
| Trust proxy | validated setting, default private ranges, `true` forbidden | `true`, or not set behind Nginx |
| Shutdown | `enableShutdownHooks()` + drain loops/queues | `process.exit` straight away |
| Frontend app structure | vocintervue-admin (server pages, central `requestData`, hierarchical keys, `interface` props, no manual memo) | client's client-pages + copy-pasted helpers |
| Hex colours in className | tokens / semantic classes | arbitrary `text-[#08135C]` |
| Mobile base | bridgepay-business structure + bridgepay-mobile runtime features | either alone |
| Screen-to-screen data (mobile) | typed route params + server re-fetch | zustand flow stores |
| Dead / commented-out code | delete; at most one comment citing the commit | keeping old blocks "for reference" |
| Package manager | bun, one lockfile | npm/yarn/pnpm, multiple lockfiles |
| Tailwind on Next | `@tailwindcss/turbopack`, no PostCSS config | `postcss.config.mjs` |
| Docs for endpoints | Swagger served + `ENDPOINTS.md` kept in sync | Swagger built but not mounted |
| CI | lint + build + **tests** | lint + build only |
| Cache | vocintervue `CacheService` (fail-open, env-prefixed keys, namespace versions, `stableHash`) | `JSON.stringify` keys, manual `:v2` suffixes, throwing get/set |
| Queue jobs | attempts + backoff + bounded retention on every job | jobs with no retry (vocintervue mail) or kept forever (`removeOnFail: false`) |
| OTP | `randomInt` + HMAC storage + attempt cap, fixed code only in development | plain-text codes, `Math.random`, fixed codes in staging |
| Storage | private bucket, keys in DB, signed URLs, magic-byte check, sharp | `public-read`, multer-s3 direct, trusting `mimetype` |
| Third-party HTTP | `fetch` + `AbortSignal.timeout` + injected `FetchLike` | axios without timeouts, bare `axios.post` |
| `ProviderException` | `(provider, message, code, details)` → 503 | BridgePay's `(message, code, provider, fn)` → 502 |
| Drizzle timestamps | `withTimezone: true` + `$onUpdate` | naive `timestamp()` + hand-set `updatedAt` |
| Drizzle enums | CHECK generated from the `as const` array (`sqlList`) | hand-copied value lists |
| Mongo references | `Types.ObjectId` + `ref` | string ids (`user_id: string`, joins via `$toString`) |
| Money | integer kobo; `bigint`/`Decimal128` only where totals can exceed 2^53 | floats, `numeric(12,2)` naira |
| Mongo transactions | transaction helper on any replica set (Atlas always); claims + recovery only where impossible | no transactions anywhere |
| File names | kebab-case **everywhere**, React components included (`users-list.tsx` exports `UsersList`) | PascalCase component files |
| API field casing | camelCase JSON; snake_case only in DB columns/fields, mapped in repositories | snake_case JSON (BridgePay) |
| Express controllers | class controllers + constructor injection + `container.ts` | exported functions, imported singletons |
| Mobile styling | typed tokens + `makeStyles` | NativeWind |
| Mobile forms | react-hook-form + zod (same as web) | `useState` per field + hand validators |
| Repositories on Mongo | always a repository layer behind an interface ([stacks/data-layer.md](stacks/data-layer.md)) | models injected into services |
| HATEOAS `_links` | beside `data`, relative hrefs, permission-aware rels, `@Links()` | dropping them; links inside `data`; absolute URLs from the Host header |
| Default database | MongoDB (cheap); Postgres when the client pays or data is strongly relational; repositories make Mongo ⇄ Postgres ⇄ MySQL a repository-only rewrite | Postgres by default |
| Personalised sites | brand metaphor + tokens, CSS reveal observer, gated custom cursor, dev-only `/dev/components` ([stacks/personalization.md](stacks/personalization.md)) | effects without reduced-motion/touch guards |
| Id format | MongoDB ObjectId everywhere; Postgres/MySQL store it as `char(24)` + CHECK, generated with `bson` | ULID `varchar(26)`, `serial` |
| Repository errors | return `undefined` / sentinel errors; services throw HTTP | repositories throwing `NotFoundException` |
