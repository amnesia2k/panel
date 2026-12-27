import type { SupportedEngine, TlsMode } from '../databases.constants';
import type { Cell } from '../domain/cells';
import type { ChangePreview, ChangeResult, DataChange } from './data-change';

/**
 * The one shape every database adapter fills (PLAN.md 5.9.3). Screens
 * and services never branch on an engine's name: they read its model and
 * capabilities. Phase 7.1 has the relational model only.
 */
export type DataModel = 'relational';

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

/** How an engine writes identifiers and parameters, for statements the API builds. */
export interface SqlDialect {
  quoteIdent(name: string): string;
  /** 1-based parameter placeholder ($1 or ?). */
  placeholder(index: number): string;
  /** An expression that matches a column as text against a LIKE pattern parameter. */
  textMatch(column: string, placeholder: string): string;
  /** The table, qualified as the engine needs it. */
  qualify(ref: TableRef): string;
}

export interface DatabaseEngine<Pool = unknown> {
  readonly id: SupportedEngine;
  readonly label: string;
  readonly model: DataModel;
  readonly capabilities: EngineCapabilities;
  readonly defaultPort: number;
  readonly dialect: SqlDialect;

  /** Creates the pool; nothing connects until the first query. */
  open(target: ConnectionTarget): Promise<Pool>;
  close(pool: Pool): Promise<void>;

  version(pool: Pool, ctx: CallContext): Promise<string>;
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
   * Structured changes (Phase 7.3) for models whose statements the API
   * can't build from a SqlDialect (documents, keys). Relational engines
   * leave these out: the changes service builds their SQL itself.
   */
  previewChange?(
    pool: Pool,
    ctx: CallContext,
    change: DataChange,
  ): Promise<ChangePreview>;
  applyChange?(
    pool: Pool,
    ctx: CallContext,
    change: DataChange,
  ): Promise<ChangeResult>;
}

/** DI token for the list of adapters. */
export const DATABASE_ENGINES = Symbol('DATABASE_ENGINES');
