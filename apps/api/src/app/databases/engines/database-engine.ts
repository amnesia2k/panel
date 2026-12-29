import type { SupportedEngine, TlsMode } from '../databases.constants';
import type { Cell } from '../domain/cells';
import type { RowFilter } from '../domain/rows-query';
import type { EngineFlavour } from '../domain/flavour';
import type {
  EndQueryMode,
  EngineActivity,
  EngineOverview,
  EngineUsers,
} from './health';

/**
 * The shapes database adapters fill (PLAN.md 5.9.3). Screens and services
 * never branch on an engine's name: they read its model and capabilities.
 * Each model has its own interface (relational here, key-value and
 * document in their own files) on a shared EngineBase.
 */
export type DataModel =
  | 'relational'
  | 'key-value'
  | 'document'
  | 'search'
  | 'time-series'
  | 'graph';

export interface EngineCapabilities {
  /** Has schemas inside a database (PostgreSQL); MySQL's "schema" is its database. */
  schemas: boolean;
  /** Each database needs its own connection (PostgreSQL), so pools are per database. */
  poolPerDatabase: boolean;
  /** A running query can be stopped from another connection. */
  cancel: boolean;
  explain: boolean;
  /** Can list other databases on the same server. */
  listDatabases: boolean;
  /**
   * The query languages the Query tab offers, first is the default, for
   * models with more than one: CouchDB's Mango in the document screens,
   * Flux and InfluxQL in the time-series ones. Absent means the model's
   * usual one.
   */
  languages?: readonly string[];
  /**
   * Wide-column (Cassandra, ScyllaDB): rows are found by their partition
   * key, so Browse filters only on the key (TableInfo.wideColumn) and
   * nothing runs a full scan (ALLOW FILTERING).
   */
  partitionKeyFilters?: boolean;
}

/** Where and how to connect, after the network guard and with the secret decrypted. */
export interface ConnectionTarget {
  engine: SupportedEngine;
  /** The checked IP address (never a name: no DNS rebinding), or '' when socket is set. */
  host: string;
  port: number;
  /** A Unix socket path, for this server's databases. */
  socket: string;
  /** The host's name for TLS certificate checks, when host is an IP. */
  servername?: string;
  database: string;
  username: string;
  password: string;
  tlsMode: TlsMode;
  caCert: string;
  sqlitePath: string;
  /** MongoDB: the database the login is checked against; '' for the default. */
  authSource: string;
}

/** Per request: the session's helper ticket, for adapters that go through the helper. */
export interface CallContext {
  ticket: string;
}

export type TableKind =
  'table' | 'view' | 'materialized-view' | 'foreign-table';

export interface TreeTable {
  name: string;
  kind: TableKind;
  /** The engine's own estimate (statistics), null when it has none. Never a COUNT(*). */
  estimatedRows: number | null;
}

export interface TreeSchema {
  name: string;
  tables: TreeTable[];
}

export interface DatabaseTree {
  /** Every database the login may open, when the engine can list them. */
  databases: string[];
  /** The one whose schemas are listed. */
  current: string;
  schemas: TreeSchema[];
}

export interface TableRef {
  database: string;
  schema: string;
  table: string;
}

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  defaultValue: string | null;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
  definition: string;
}

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  refSchema: string;
  refTable: string;
  refColumns: string[];
}

export interface TableInfo {
  ref: TableRef;
  kind: TableKind;
  columns: ColumnInfo[];
  primaryKey: string[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  /** CREATE statement, as the engine gives it or rebuilt from its catalogs. */
  ddl: string;
  /**
   * Wide-column tables: the partition key (every column needed to find a
   * partition) and the clustering columns (the order inside one), in order.
   */
  wideColumn?: { partitionKey: string[]; clustering: string[] };
}

export interface QueryRequest {
  database: string;
  sql: string;
  params?: Array<string | number | boolean | null>;
  /** Enforced by the engine itself (a READ ONLY transaction, a read-only file). */
  readOnly: boolean;
  /**
   * For a change the API built: roll back, and throw ChangeGuardError,
   * if the statement changed more rows than this.
   */
  maxRowsAffected?: number;
  timeoutMs: number;
  /** Rows kept; more are read and dropped, and hasMore says so. */
  maxRows: number;
  /** Lets cancel() find this query. */
  queryId?: string;
  /** Free text from the query editor (vs a statement the API built). */
  adHoc: boolean;
  /**
   * Streams rows instead of keeping them (exports). Return false to stop
   * reading. Columns are given before the first row.
   */
  onColumns?: (columns: string[]) => void;
  onRow?: (row: unknown[]) => boolean;
}

export interface QueryResult {
  columns: string[];
  rows: Cell[][];
  /** [row, column] of values cut for display. */
  truncated: Array<[number, number]>;
  /** More rows matched than maxRows. */
  hasMore: boolean;
  /** Rows changed by INSERT/UPDATE/DELETE, when the engine reports it. */
  rowsAffected: number | null;
  /** INSERT, SELECT, UPDATE... when the engine reports it. */
  command: string;
}

export interface ExplainNode {
  label: string;
  detail: string;
  children: ExplainNode[];
}

/** Browse's page request, for engines with their own rowsPage. */
export interface EngineRowsRequest {
  sort?: string;
  dir: 'asc' | 'desc';
  filters: RowFilter[];
  cursor?: string;
  limit: number;
  timeoutMs: number;
}

/** How an engine writes identifiers and parameters, for statements the API builds. */
export interface SqlDialect {
  quoteIdent(name: string): string;
  /** 1-based parameter placeholder ($1 or ?). */
  placeholder(index: number): string;
  /** An expression that matches a column as text against a LIKE pattern parameter. */
  textMatch(column: string, placeholder: string): string;
  /** The table, qualified as the engine needs it. */
  qualify(ref: TableRef): string;
  /**
   * The paging clause after ORDER BY; LIMIT/OFFSET when absent. SQL
   * Server and Oracle write OFFSET … FETCH, and SQL Server needs an
   * ORDER BY for it (`ordered` says whether there is one).
   */
  page?(limit: number, offset: number, ordered: boolean): string;
}

/**
 * Health and administration (Phase 7.4, engines/health.ts), on every
 * model. Optional: a tab only shows when its engine fills it.
 */
export interface HealthMethods<Pool = unknown> {
  /**
   * How endQuery can stop someone else's work. Redis can only close a
   * client (terminate); MongoDB can only kill an operation (cancel).
   * Unset means both.
   */
  readonly endModes?: readonly EndQueryMode[];
  overview?(pool: Pool, ctx: CallContext): Promise<EngineOverview>;
  activity?(pool: Pool, ctx: CallContext): Promise<EngineActivity>;
  /** Ends another session's query (or the session); false when it was gone. */
  endQuery?(
    pool: Pool,
    ctx: CallContext,
    id: string,
    mode: EndQueryMode,
  ): Promise<boolean>;
  users?(pool: Pool, ctx: CallContext): Promise<EngineUsers>;
}

/** What every adapter has, whatever its model. */
export interface EngineBase<Pool = unknown> extends HealthMethods<Pool> {
  readonly id: SupportedEngine;
  readonly label: string;
  readonly model: DataModel;
  readonly capabilities: EngineCapabilities;
  readonly defaultPort: number;

  /** Creates the pool; nothing need connect until the first request. */
  open(target: ConnectionTarget): Promise<Pool>;
  close(pool: Pool): Promise<void>;
  version(pool: Pool, ctx: CallContext): Promise<string>;
  /**
   * Which engine answered, read from its version string after connecting
   * (Tier C, domain/flavour.ts): CockroachDB through the PostgreSQL
   * adapter, TiDB through MySQL's. Adapters without compatible engines
   * (SQLite, Memcached) leave it out.
   */
  flavour?(pool: Pool, ctx: CallContext): Promise<EngineFlavour>;
}

/** A relational adapter: databases, schemas, tables and SQL. */
export interface DatabaseEngine<Pool = unknown> extends EngineBase<Pool> {
  readonly model: 'relational';
  readonly dialect: SqlDialect;

  tree(pool: Pool, ctx: CallContext, database: string): Promise<DatabaseTree>;
  table(pool: Pool, ctx: CallContext, ref: TableRef): Promise<TableInfo>;
  query(
    pool: Pool,
    ctx: CallContext,
    request: QueryRequest,
  ): Promise<QueryResult>;
  explain(
    pool: Pool,
    ctx: CallContext,
    request: { database: string; sql: string; timeoutMs: number },
  ): Promise<ExplainNode[]>;
  /** Stops a running query; false when it had already finished. */
  cancel(pool: Pool, queryId: string): Promise<boolean>;

  /**
   * A page of rows the engine builds itself, instead of the shared
   * buildRowsQuery (wide-column engines, whose rules and paging differ).
   */
  rowsPage?(
    pool: Pool,
    ctx: CallContext,
    info: TableInfo,
    request: EngineRowsRequest,
  ): Promise<QueryResult & { nextCursor: string | null }>;
}

/** DI token for the list of adapters (every model). */
export const DATABASE_ENGINES = Symbol('DATABASE_ENGINES');
