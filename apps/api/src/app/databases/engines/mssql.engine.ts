import { Inject, Injectable } from '@nestjs/common';
import {
  CONNECT_TIMEOUT_MS,
  POOL_MAX_CONNECTIONS,
} from '../databases.constants';
import { CellCollector } from '../domain/cells';
import { DatabaseError } from '../domain/database-error';
import { sqlTokens } from '../domain/destructive';
import {
  DRIVER_LOADER,
  type DriverLoader,
} from '../services/driver-packs.service';
import { guardRows } from './data-change';
import type {
  CallContext,
  ConnectionTarget,
  DatabaseEngine,
  DatabaseTree,
  ExplainNode,
  QueryRequest,
  QueryResult,
  SqlDialect,
  TableInfo,
  TableRef,
} from './database-engine';
import type { EngineOverview, HealthFigure } from './health';
import { HEALTH_TIMEOUT_MS, hitRatio, num } from './health';

// The few parts of tedious (the SQL Server driver pack) the adapter uses.
interface TdsColumn {
  colName: string;
}
interface TdsRequest {
  addParameter(name: string, type: unknown, value: unknown): void;
  setTimeout(ms: number): void;
  on(event: 'columnMetadata', listener: (columns: TdsColumn[]) => void): this;
  on(
    event: 'row',
    listener: (columns: Array<{ value: unknown }>) => void,
  ): this;
}
interface TdsConnection {
  connect(callback: (error?: Error) => void): void;
  execSql(request: TdsRequest): void;
  execSqlBatch(request: TdsRequest): void;
  cancel(): boolean;
  close(): void;
  on(event: 'end' | 'error', listener: (error?: Error) => void): this;
}
interface Tedious {
  Connection: new (config: Record<string, unknown>) => TdsConnection;
  Request: new (
    sql: string,
    callback: (error: Error | null | undefined, rowCount?: number) => void,
  ) => TdsRequest;
  TYPES: Record<'NVarChar' | 'BigInt' | 'Float' | 'Bit', unknown>;
}

/** The system databases (master, tempdb, model, msdb) have ids 1 to 4. */
const MAX_SYSTEM_DATABASE_ID = 4;

export const mssqlDialect: SqlDialect = {
  quoteIdent: (name) => `[${name.replace(/]/g, ']]')}]`,
  placeholder: (index) => `@p${index}`,
  // containsPattern escapes with a backslash, which LIKE only honours when told.
  textMatch: (column, placeholder) =>
    `CAST(${column} AS NVARCHAR(MAX)) LIKE ${placeholder} ESCAPE '\\'`,
  qualify: (ref) =>
    `${mssqlDialect.quoteIdent(ref.schema)}.${mssqlDialect.quoteIdent(ref.table)}`,
  // OFFSET … FETCH needs an ORDER BY; (SELECT NULL) keeps the table's order.
  page: (limit, offset, ordered) =>
    `${ordered ? '' : 'ORDER BY (SELECT NULL) '}OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`,
};

/** Statements that end or start a transaction inside a batch. */
const TRANSACTION_WORDS = new Set(['COMMIT', 'ROLLBACK', 'SAVE']);

/**
 * Read-only runs a batch inside a transaction the adapter rolls back. A
 * COMMIT, ROLLBACK or BEGIN TRANSACTION in the batch would end it early,
 * so read-only batches may not contain one (nor GO, which only client
 * tools understand). The read-only access account is still the boundary.
 */
export function mssqlEndsTransaction(sql: string): boolean {
  const tokens = sqlTokens(sql, 'mssql');
  return tokens.some((token, i) => {
    if (!token.word) return false;
    if (TRANSACTION_WORDS.has(token.text) || token.text === 'GO') return true;
    const next = tokens[i + 1];
    return (
      token.text === 'BEGIN' &&
      next?.word === true &&
      ['TRAN', 'TRANSACTION', 'DISTRIBUTED'].includes(next.text)
    );
  });
}

/**
 * A small pool: tedious connections run one request at a time, so each
 * request takes a connection and gives it back. At most
 * POOL_MAX_CONNECTIONS, like every other adapter.
 */
export class MssqlPool {
  private readonly idle: TdsConnection[] = [];
  private readonly all = new Set<TdsConnection>();
  private readonly waiting: Array<(conn: TdsConnection) => void> = [];
  private closed = false;
  version?: string;

  constructor(
    readonly driver: Tedious,
    private readonly config: Record<string, unknown>,
  ) {}

  private connect(): Promise<TdsConnection> {
    return new Promise((resolve, reject) => {
      const conn = new this.driver.Connection(this.config);
      const forget = () => {
        this.all.delete(conn);
        const at = this.idle.indexOf(conn);
        if (at !== -1) this.idle.splice(at, 1);
      };
      conn.on('end', forget);
      conn.on('error', forget);
      this.all.add(conn);
      conn.connect((error) => {
        if (error) {
          forget();
          reject(error);
        } else resolve(conn);
      });
    });
  }

  async acquire(): Promise<TdsConnection> {
    if (this.closed) throw new Error('Connection is closed');
    const idle = this.idle.pop();
    if (idle) return idle;
    if (this.all.size < POOL_MAX_CONNECTIONS) return this.connect();
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  release(conn: TdsConnection, broken = false): void {
    if (broken || this.closed || !this.all.has(conn)) {
      this.all.delete(conn);
      conn.close();
      // Someone waiting gets a fresh connection instead.
      const next = this.waiting.shift();
      if (next && !this.closed) void this.connect().then(next, () => undefined);
      return;
    }
    const next = this.waiting.shift();
    if (next) next(conn);
    else this.idle.push(conn);
  }

  close(): void {
    this.closed = true;
    for (const conn of this.all) conn.close();
    this.all.clear();
    this.idle.length = 0;
  }
}

interface ExecOptions {
  params?: QueryRequest['params'];
  timeoutMs: number;
  maxRows: number;
  onColumns?: (columns: string[]) => void;
  onRow?: (row: unknown[]) => boolean;
}

/** Runs one batch; keeps the first result set's rows (later ones are read and dropped). */
function exec(
  pool: MssqlPool,
  conn: TdsConnection,
  sql: string,
  options: ExecOptions,
): Promise<QueryResult> {
  return new Promise((resolve, reject) => {
    const collector = new CellCollector();
    let columns: string[] = [];
    let sets = 0;
    let hasMore = false;
    let stopped = false;
    const request = new pool.driver.Request(sql, (error, rowCount) => {
      if (error) {
        reject(error);
        return;
      }
      if (sets === 0) options.onColumns?.([]);
      resolve({
        columns,
        rows: collector.rows,
        truncated: collector.truncated,
        hasMore,
        rowsAffected: sets === 0 ? (rowCount ?? null) : null,
        command: sets === 0 ? 'OK' : 'SELECT',
      });
    });
    request.setTimeout(options.timeoutMs);
    (options.params ?? []).forEach((value, i) => {
      const { TYPES } = pool.driver;
      const type =
        typeof value === 'boolean'
          ? TYPES.Bit
          : typeof value === 'number'
            ? Number.isInteger(value)
              ? TYPES.BigInt
              : TYPES.Float
            : TYPES.NVarChar;
      request.addParameter(`p${i + 1}`, type, value);
    });
    request.on('columnMetadata', (meta) => {
      sets += 1;
      if (sets > 1) return;
      columns = meta.map((column) => column.colName);
      options.onColumns?.(columns);
    });
    request.on('row', (values) => {
      if (sets > 1 || stopped) return;
      const row = values.map((column) => column.value);
      if (options.onRow) {
        if (!options.onRow(row)) stopped = true;
        return;
      }
      if (collector.rows.length < options.maxRows) collector.add(row);
      else hasMore = true;
    });
    // sp_executesql (execSql) binds parameters; a plain batch runs as typed.
    if (options.params && options.params.length > 0) conn.execSql(request);
    else conn.execSqlBatch(request);
  });
}

type Row = Record<string, unknown>;

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint')
    return value.toString();
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value) ?? '';
}

/** A type as SQL Server writes it: nvarchar(50), decimal(10,2), varchar(max). */
function typeName(row: Row): string {
  const name = text(row.type);
  const length = Number(row.max_length);
  if (/char|binary/.test(name)) {
    if (length === -1) return `${name}(max)`;
    return `${name}(${name.startsWith('n') ? length / 2 : length})`;
  }
  if (name === 'decimal' || name === 'numeric')
    return `${name}(${text(row.precision)},${text(row.scale)})`;
  return name;
}

/**
 * Microsoft SQL Server (2017 and later, Azure SQL) through tedious, from
 * its driver pack. One pool per database (a login picks its database).
 * Read-only is a transaction that is always rolled back; a statement that
 * writes still runs until the rollback, so a read-only login (db_datareader)
 * is the real boundary, as the guide says.
 */
@Injectable()
export class MssqlEngine implements DatabaseEngine<MssqlPool> {
  readonly id = 'mssql' as const;
  readonly label = 'SQL Server';
  readonly model = 'relational' as const;
  readonly defaultPort = 1433;
  readonly dialect = mssqlDialect;
  readonly capabilities = {
    schemas: true,
    poolPerDatabase: true,
    cancel: true,
    explain: false,
    listDatabases: true,
  };

  private readonly running = new Map<
    string,
    { pool: MssqlPool; conn: TdsConnection }
  >();

  constructor(@Inject(DRIVER_LOADER) private readonly drivers: DriverLoader) {}

  open(target: ConnectionTarget): Promise<MssqlPool> {
    // A missing pack must reach the caller as a rejection, like every
    // other failure to connect, not as a throw.
    return Promise.resolve().then(() => this.pool(target));
  }

  private pool(target: ConnectionTarget): MssqlPool {
    const driver = this.drivers.load('sqlserver') as Tedious;
    const encrypt = target.tlsMode !== 'disable';
    return new MssqlPool(driver, {
      server: target.host,
      authentication: {
        type: 'default',
        options: { userName: target.username, password: target.password },
      },
      options: {
        port: target.port || this.defaultPort,
        database: target.database || undefined,
        encrypt,
        trustServerCertificate: target.tlsMode === 'require',
        // The certificate is checked against the host's name, while the
        // socket goes to the checked address (no DNS rebinding).
        ...(target.servername ? { serverName: target.servername } : {}),
        ...(target.caCert !== ''
          ? { cryptoCredentialsDetails: { ca: target.caCert } }
          : {}),
        connectTimeout: CONNECT_TIMEOUT_MS,
        rowCollectionOnRequestCompletion: false,
        useColumnNames: false,
        // Values as the server wrote them, not shifted into the API's zone.
        useUTC: true,
        abortTransactionOnError: true,
      },
    });
  }

  close(pool: MssqlPool): Promise<void> {
    pool.close();
    return Promise.resolve();
  }

  /** Runs a small catalog query on a pooled connection. */
  private async rows(
    pool: MssqlPool,
    sql: string,
    params: QueryRequest['params'] = [],
    timeoutMs = HEALTH_TIMEOUT_MS,
  ): Promise<Row[]> {
    const conn = await pool.acquire();
    let broken = false;
    try {
      const result = await exec(pool, conn, sql, {
        params,
        timeoutMs,
        maxRows: Number.MAX_SAFE_INTEGER,
      });
      return result.rows.map((row) =>
        Object.fromEntries(result.columns.map((c, i) => [c, row[i]])),
      );
    } catch (error) {
      broken = true;
      throw error;
    } finally {
      pool.release(conn, broken);
    }
  }

  async version(pool: MssqlPool): Promise<string> {
    if (pool.version) return pool.version;
    const [row] = await this.rows(
      pool,
      "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) AS v, CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS e",
    );
    pool.version = `SQL Server ${text(row?.v)}${row?.e ? ` (${text(row.e)})` : ''}`;
    return pool.version;
  }

  async tree(
    pool: MssqlPool,
    _ctx: CallContext,
    database: string,
  ): Promise<DatabaseTree> {
    const [current] = await this.rows(pool, 'SELECT DB_NAME() AS name');
    const databases = (
      await this.rows(
        pool,
        `SELECT name FROM sys.databases
          WHERE database_id > ${MAX_SYSTEM_DATABASE_ID} AND state = 0 AND HAS_DBACCESS(name) = 1
          ORDER BY name`,
      )
    ).map((row) => text(row.name));
    const objects = await this.rows(
      pool,
      `SELECT s.name AS [schema], o.name AS name, o.type AS type,
              (SELECT SUM(p.rows) FROM sys.partitions p
                WHERE p.object_id = o.object_id AND p.index_id IN (0, 1)) AS estimate
         FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id
        WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0
        ORDER BY s.name, o.name`,
    );
    const schemas = new Map<string, DatabaseTree['schemas'][number]>();
    for (const row of objects) {
      const name = text(row.schema);
      const schema = schemas.get(name) ?? { name, tables: [] };
      schema.tables.push({
        name: text(row.name),
        kind: text(row.type).trim() === 'V' ? 'view' : 'table',
        estimatedRows: num(row.estimate),
      });
      schemas.set(name, schema);
    }
    const currentName = text(current?.name) || database;
    return {
      databases: databases.includes(currentName)
        ? databases
        : [currentName, ...databases],
      current: currentName,
      schemas: [...schemas.values()],
    };
  }

  async table(
    pool: MssqlPool,
    _ctx: CallContext,
    ref: TableRef,
  ): Promise<TableInfo> {
    const object = [mssqlDialect.qualify(ref)];
    const [kindRow] = await this.rows(
      pool,
      'SELECT type FROM sys.objects WHERE object_id = OBJECT_ID(@p1)',
      object,
    );
    if (!kindRow)
      throw new Error(`Invalid object name '${ref.schema}.${ref.table}'.`);
    const isView = text(kindRow.type).trim() === 'V';
    const columns = await this.rows(
      pool,
      `SELECT c.name, TYPE_NAME(c.user_type_id) AS type, c.max_length, c.precision, c.scale,
              c.is_nullable, OBJECT_DEFINITION(c.default_object_id) AS def, c.is_identity
         FROM sys.columns c WHERE c.object_id = OBJECT_ID(@p1) ORDER BY c.column_id`,
      object,
    );
    const indexRows = await this.rows(
      pool,
      `SELECT i.name, i.is_unique, i.is_primary_key, COL_NAME(ic.object_id, ic.column_id) AS col
         FROM sys.indexes i
         JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
        WHERE i.object_id = OBJECT_ID(@p1) AND i.name IS NOT NULL AND ic.is_included_column = 0
        ORDER BY i.is_primary_key DESC, i.name, ic.key_ordinal`,
      object,
    );
    const fkRows = await this.rows(
      pool,
      `SELECT fk.name, COL_NAME(fkc.parent_object_id, fkc.parent_column_id) AS col,
              OBJECT_SCHEMA_NAME(fkc.referenced_object_id) AS ref_schema,
              OBJECT_NAME(fkc.referenced_object_id) AS ref_table,
              COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) AS ref_col
         FROM sys.foreign_keys fk
         JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
        WHERE fk.parent_object_id = OBJECT_ID(@p1)
        ORDER BY fk.name, fkc.constraint_column_id`,
      object,
    );

    const indexes = new Map<string, TableInfo['indexes'][number]>();
    for (const row of indexRows) {
      const name = text(row.name);
      const index = indexes.get(name) ?? {
        name,
        columns: [],
        unique: row.is_unique === true,
        primary: row.is_primary_key === true,
        definition: '',
      };
      index.columns.push(text(row.col));
      indexes.set(name, index);
    }
    for (const index of indexes.values()) {
      const cols = index.columns
        .map((c) => mssqlDialect.quoteIdent(c))
        .join(', ');
      index.definition = index.primary
        ? `CONSTRAINT ${mssqlDialect.quoteIdent(index.name)} PRIMARY KEY (${cols})`
        : `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${mssqlDialect.quoteIdent(index.name)} ON ${mssqlDialect.qualify(ref)} (${cols})`;
    }
    const foreignKeys = new Map<string, TableInfo['foreignKeys'][number]>();
    for (const row of fkRows) {
      const name = text(row.name);
      const key = foreignKeys.get(name) ?? {
        name,
        columns: [],
        refSchema: text(row.ref_schema),
        refTable: text(row.ref_table),
        refColumns: [],
      };
      key.columns.push(text(row.col));
      key.refColumns.push(text(row.ref_col));
      foreignKeys.set(name, key);
    }
    const primary = [...indexes.values()].find((index) => index.primary);

    let ddl: string;
    if (isView) {
      const [def] = await this.rows(
        pool,
        'SELECT OBJECT_DEFINITION(OBJECT_ID(@p1)) AS def',
        object,
      );
      ddl = text(def?.def);
    } else {
      const lines = columns.map(
        (c) =>
          `  ${mssqlDialect.quoteIdent(text(c.name))} ${typeName(c)}${c.is_identity === true ? ' IDENTITY' : ''}${c.is_nullable === true ? ' NULL' : ' NOT NULL'}${c.def ? ` DEFAULT ${text(c.def)}` : ''}`,
      );
      if (primary) lines.push(`  ${primary.definition}`);
      for (const fk of foreignKeys.values()) {
        lines.push(
          `  CONSTRAINT ${mssqlDialect.quoteIdent(fk.name)} FOREIGN KEY (${fk.columns.map((c) => mssqlDialect.quoteIdent(c)).join(', ')}) REFERENCES ${mssqlDialect.quoteIdent(fk.refSchema)}.${mssqlDialect.quoteIdent(fk.refTable)} (${fk.refColumns.map((c) => mssqlDialect.quoteIdent(c)).join(', ')})`,
        );
      }
      ddl = `CREATE TABLE ${mssqlDialect.qualify(ref)} (\n${lines.join(',\n')}\n);`;
    }

    return {
      ref,
      kind: isView ? 'view' : 'table',
      columns: columns.map((c) => ({
        name: text(c.name),
        type: typeName(c),
        nullable: c.is_nullable === true,
        defaultValue:
          c.def === null || c.def === undefined ? null : text(c.def),
      })),
      primaryKey: primary?.columns ?? [],
      indexes: [...indexes.values()],
      foreignKeys: [...foreignKeys.values()],
      ddl,
    };
  }

  async query(
    pool: MssqlPool,
    _ctx: CallContext,
    request: QueryRequest,
  ): Promise<QueryResult> {
    if (
      request.readOnly &&
      request.adHoc &&
      mssqlEndsTransaction(request.sql)
    ) {
      throw new DatabaseError(
        'read_only',
        "Read-only connections run each batch inside a transaction that is rolled back, so a batch can't hold COMMIT, ROLLBACK, BEGIN TRANSACTION or GO. Remove them, or use a read-write connection.",
      );
    }
    const conn = await pool.acquire();
    let broken = false;
    const control = (sql: string) =>
      exec(pool, conn, sql, { timeoutMs: HEALTH_TIMEOUT_MS, maxRows: 1 });
    try {
      if (request.queryId) this.running.set(request.queryId, { pool, conn });
      if (request.database)
        await control(`USE ${mssqlDialect.quoteIdent(request.database)}`);
      const run = () =>
        exec(pool, conn, request.sql, {
          params: request.params,
          timeoutMs: request.timeoutMs,
          maxRows: request.maxRows,
          onColumns: request.onColumns,
          onRow: request.onRow,
        });
      // A read-write batch with no row guard runs as typed, like in SQL
      // Server Management Studio: CREATE DATABASE, BACKUP and ALTER
      // DATABASE are refused inside a transaction.
      const wrapped = request.readOnly || request.maxRowsAffected !== undefined;
      if (!wrapped) return await run();
      await control('BEGIN TRANSACTION');
      const result = await run();
      guardRows(request, result);
      const [open] = (await control('SELECT @@TRANCOUNT AS n')).rows;
      if (Number(open?.[0]) === 0) {
        // Something in the batch ended the transaction (a procedure's own
        // COMMIT or ROLLBACK): say so rather than claim it was rolled back.
        if (request.readOnly) {
          throw new DatabaseError(
            'read_only',
            'The batch ended the read-only transaction itself, so what it did may have been kept. Use a read-only login (db_datareader) for this connection.',
          );
        }
        return result;
      }
      await control(request.readOnly ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (error) {
      await control('IF @@TRANCOUNT > 0 ROLLBACK').catch(() => {
        broken = true;
      });
      throw error;
    } finally {
      if (request.queryId) this.running.delete(request.queryId);
      pool.release(conn, broken);
    }
  }

  explain(): Promise<ExplainNode[]> {
    return Promise.reject(
      new DatabaseError(
        'query_failed',
        'Query plans for SQL Server are not shown yet. Run SET SHOWPLAN_TEXT ON in SQL Server Management Studio for now.',
      ),
    );
  }

  cancel(_pool: MssqlPool, queryId: string): Promise<boolean> {
    const running = this.running.get(queryId);
    if (!running) return Promise.resolve(false);
    return Promise.resolve(running.conn.cancel());
  }

  /** Version, uptime, sizes, connections and the buffer cache hit rate; each needs VIEW SERVER STATE. */
  async overview(pool: MssqlPool): Promise<EngineOverview> {
    const notes: string[] = [];
    const tryRows = async (sql: string): Promise<Row[] | null> => {
      try {
        return await this.rows(pool, sql);
      } catch {
        return null;
      }
    };
    const version = await this.version(pool);
    const started = await tryRows(
      'SELECT DATEDIFF(SECOND, sqlserver_start_time, SYSDATETIME()) AS up FROM sys.dm_os_sys_info',
    );
    const sizes = await tryRows(
      `SELECT DB_NAME(database_id) AS name, SUM(CAST(size AS bigint)) * 8192 AS bytes
         FROM sys.master_files GROUP BY database_id ORDER BY name`,
    );
    const sessions = await tryRows(
      'SELECT COUNT(*) AS used, @@MAX_CONNECTIONS AS max FROM sys.dm_exec_sessions WHERE is_user_process = 1',
    );
    const cache = await tryRows(
      `SELECT counter_name, cntr_value FROM sys.dm_os_performance_counters
        WHERE object_name LIKE '%Buffer Manager%'
          AND counter_name IN ('Buffer cache hit ratio', 'Buffer cache hit ratio base')`,
    );
    if (!started || !sessions || !cache) {
      notes.push(
        'Uptime, connections and the cache hit rate need VIEW SERVER STATE: GRANT VIEW SERVER STATE TO <login>.',
      );
    }
    const counter = (name: string) =>
      num(
        cache?.find((row) => text(row.counter_name).trim() === name)
          ?.cntr_value,
      );
    const hits = counter('Buffer cache hit ratio');
    const base = counter('Buffer cache hit ratio base');
    const rate =
      hits !== null && base !== null ? hitRatio(hits, base - hits) : null;
    const health: HealthFigure[] = [
      {
        label: 'Buffer cache hit rate',
        value: rate,
        unit: 'percent',
        hint: 'Pages read from memory rather than disk. Above 99% is healthy for most apps.',
        warn: rate !== null && rate < 99,
      },
    ];
    const used = num(sessions?.[0]?.used);
    return {
      version,
      uptimeSeconds: num(started?.[0]?.up),
      databases: (sizes ?? []).map((row) => ({
        name: text(row.name),
        bytes: num(row.bytes),
      })),
      connections:
        used === null ? null : { used, max: num(sessions?.[0]?.max) },
      health,
      replication: {
        role: 'unknown',
        detail: 'Always On availability groups are not read by the panel yet.',
        replicas: [],
      },
      notes,
    };
  }
}
