/**
 * Engines the API has an adapter for. The protocol knows more
 * (DatabaseEngine): the rest arrive with the driver packs (Phase 7.5).
 */
export const SUPPORTED_ENGINES = [
  'postgresql',
  'mysql',
  'mariadb',
  'sqlite',
  'redis',
  'valkey',
  'mongodb',
  'memcached',
  'clickhouse',
  'elasticsearch',
  'opensearch',
  'couchdb',
  'influxdb',
  // 7.5, on driver packs (domain/driver-packs.ts):
  'mssql',
  'oracle',
  'cassandra',
  'neo4j',
] as const;
export type SupportedEngine = (typeof SUPPORTED_ENGINES)[number];

export function isSupportedEngine(value: string): value is SupportedEngine {
  return (SUPPORTED_ENGINES as readonly string[]).includes(value);
}

export const TLS_MODES = ['disable', 'require', 'verify'] as const;
export type TlsMode = (typeof TLS_MODES)[number];

/** One careless query mustn't hold a production table for long. */
export const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000;
/** The most an admin may allow per connection (PLAN.md 5.9.5). */
export const MAX_STATEMENT_TIMEOUT_MS = 300_000;
export const MIN_STATEMENT_TIMEOUT_MS = 1_000;

/** Rows per page in the browser and per query result. */
export const PAGE_ROWS = 500;
/** A single value larger than this is cut for display (a JSON blob, a file in a bytea). */
export const MAX_DISPLAY_VALUE_CHARS = 64 * 1024;
/** Exports stop here: the API mustn't run out of memory or fill the disk of a browser. */
export const MAX_EXPORT_BYTES = 100 * 1024 * 1024;
/** Rows an export reads at most; the byte cap usually ends it first. */
export const MAX_EXPORT_ROWS = 1_000_000;
/** The helper caps a SQLite query at 10,000 rows (DatabasesSqliteQueryParams.maxRows). */
export const MAX_SQLITE_ROWS = 10_000;

/** Connections per pool: enough for a page, a query and a cancel at once. */
export const POOL_MAX_CONNECTIONS = 3;
/** Pools open at once; with POOL_MAX_CONNECTIONS that caps the API at 30 database connections. */
export const MAX_OPEN_POOLS = 10;
/** An unused pool is closed after this, so an idle panel holds no database connections. */
export const POOL_IDLE_MS = 5 * 60_000;
/** How often idle pools are looked for. */
export const POOL_SWEEP_MS = 60_000;
/** A host that doesn't answer within this is "unreachable", not a hung page. */
export const CONNECT_TIMEOUT_MS = 10_000;

/** Query history kept per account (newest first). */
export const HISTORY_KEEP_PER_ACCOUNT = 200;
/** How long a password check lets an admin run statements that change data. */
export const REAUTH_WINDOW_MS = 5 * 60_000;

/** Keys asked for per SCAN call: enough for a page, small enough not to stall Redis. */
export const SCAN_COUNT = 500;
/** Keys a key-value page lists at most, however many SCAN calls that takes. */
export const KEYS_PAGE = 200;
/** SCAN calls one key page may make before it hands back a cursor: a sparse pattern mustn't loop for ever. */
export const MAX_SCAN_CALLS = 50;
/** Items of a hash, list, set, sorted set or stream shown per page. */
export const VALUE_ITEMS_PAGE = 200;
/** Documents per page in the document browser and per query. */
export const DOCUMENTS_PAGE = 100;
/** Search hits per page in the search browser and per query. */
export const SEARCH_HITS_PAGE = 100;
/** Points (rows) a time-series query returns at most. */
export const TIME_SERIES_ROWS = 5_000;
