import { Injectable } from '@nestjs/common';
import type {
  FieldPacket,
  Pool,
  PoolConnection,
  QueryError,
  ResultSetHeader,
} from 'mysql2';
import {
  CONNECT_TIMEOUT_MS,
  POOL_MAX_CONNECTIONS,
} from '../databases.constants';
import { CellCollector } from '../domain/cells';
import { DatabaseError } from '../domain/database-error';
import { guardRows } from './data-change';
import { jsonPlanToTree } from '../domain/explain-tree';
import {
  flavourLabel,
  mysqlFlavour,
  tidbReadingStatement,
  type EngineFlavour,
} from '../domain/flavour';
import { tidbPlanToTree, type TidbPlanRow } from '../domain/flavour-plans';
import type {
  EndQueryMode,
  EngineActivity,
  EngineOverview,
  EngineUsers,
} from './health';
import {
  mysqlActivity,
  mysqlEndQuery,
  mysqlOverview,
  mysqlUsers,
} from './mysql.health';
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

type MysqlModule = typeof import('mysql2');
type Row = Record<string, unknown>;

/** Schemas the server keeps for itself; the browser hides them. */
const SYSTEM_SCHEMAS = new Set([
  'information_schema',
  'performance_schema',
  'sys',
]);

export const mysqlDialect: SqlDialect = {
  quoteIdent: (name) => `\`${name.replace(/`/g, '``')}\``,
  placeholder: () => '?',
  textMatch: (column, placeholder) =>
    `CAST(${column} AS CHAR) LIKE ${placeholder}`,
  // In MySQL a schema is a database: `db`.`table`.
  qualify: (ref) =>
    `${mysqlDialect.quoteIdent(ref.database)}.${mysqlDialect.quoteIdent(ref.table)}`,
};

interface Running {
  pool: Pool;
  threadId: number;
}

/**
 * TiDB's plain START TRANSACTION READ ONLY is a no-op (it errors unless
 * tidb_enable_noop_functions is on, and then enforces nothing), and a
 * stale-read transaction refuses DML but not DDL: CREATE TABLE commits it
 * implicitly and runs. Under tidb_snapshot (a historical read) TiDB
 * refuses every write and DDL before it runs, so read-only statements
 * read this far in the past.
 */
const TIDB_STALE_READ_SECONDS = 1;
/** What TiDB prints for a datetime with microseconds; anything else is not set. */
const TIDB_SNAPSHOT_TIME =
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/;
/** Plan rows read from TiDB's row-format EXPLAIN at most. */
const MAX_PLAN_ROWS = 1_000;

function rows<T = Row>(
  target: Pool | PoolConnection,
  sql: string,
  values?: unknown[],
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    target.query(sql, values, (error, result) => {
      if (error) reject(error);
      else resolve(result as T[]);
    });
  });
}

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint')
    return value.toString();
  return JSON.stringify(value);
}

function connection(pool: Pool): Promise<PoolConnection> {
  return new Promise((resolve, reject) => {
    pool.getConnection((error, conn) => {
      if (error) reject(error);
      else resolve(conn);
    });
  });
}

/**
 * MySQL and MariaDB through `mysql2` (pure JavaScript). One pool serves
 * every database on the server: `USE` picks one per statement.
 * Connections are reset when they go back to the pool (resetOnRelease), so
 * a SET in the query editor can't follow the next person's query.
 */
abstract class MysqlFamilyEngine implements DatabaseEngine<Pool> {
  abstract readonly id: 'mysql' | 'mariadb';
  abstract readonly label: string;
  readonly model = 'relational' as const;
  readonly defaultPort = 3306;
  readonly dialect = mysqlDialect;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: false,
    cancel: true,
    explain: true,
    listDatabases: true,
  };

  private readonly running = new Map<string, Running>();
  private readonly versions = new WeakMap<Pool, string>();
  private mysql?: MysqlModule;

  private async driver(): Promise<MysqlModule> {
    this.mysql ??= await import('mysql2');
    return this.mysql;
  }

  async open(target: ConnectionTarget): Promise<Pool> {
    const mysql = await this.driver();
    const pool = mysql.createPool({
      ...(target.socket !== ''
        ? { socketPath: target.socket }
        : { host: target.host, port: target.port || this.defaultPort }),
      user: target.username,
      password: target.password,
      database: target.database || undefined,
      ssl:
        target.socket !== '' || target.tlsMode === 'disable'
          ? undefined
          : target.tlsMode === 'require'
            ? { rejectUnauthorized: false }
            : {
                rejectUnauthorized: true,
                ca: target.caCert === '' ? undefined : target.caCert,
                // Typed by mysql2 as SslOptions; passed through to tls.connect.
                ...(target.servername ? { servername: target.servername } : {}),
              },
      connectionLimit: POOL_MAX_CONNECTIONS,
      connectTimeout: CONNECT_TIMEOUT_MS,
      maxIdle: POOL_MAX_CONNECTIONS,
      idleTimeout: 60_000,
      // Values as the server wrote them: no time zone shifts, no precision lost.
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      multipleStatements: false,
      resetOnRelease: true,
    });
    pool.on('error', () => undefined);
    return pool;
  }

  close(pool: Pool): Promise<void> {
    return new Promise((resolve) => pool.end(() => resolve()));
  }

  private async serverVersion(pool: Pool): Promise<string> {
    const known = this.versions.get(pool);
    if (known !== undefined) return known;
    const result = await rows<{ v: unknown }>(pool, 'SELECT VERSION() AS v');
    const version = text(result[0]?.v);
    this.versions.set(pool, version);
    return version;
  }

  async version(pool: Pool): Promise<string> {
    return flavourLabel(await this.flavour(pool));
  }

  /** MariaDB and TiDB both name themselves in VERSION(). */
  async flavour(pool: Pool): Promise<EngineFlavour> {
    return mysqlFlavour(await this.serverVersion(pool));
  }

  async tree(
    pool: Pool,
    _ctx: CallContext,
    database: string,
  ): Promise<DatabaseTree> {
    const databases = (await rows<Row>(pool, 'SHOW DATABASES'))
      .map((row) => text(Object.values(row)[0]))
      .filter((name) => !SYSTEM_SCHEMAS.has(name));
    const current = database || databases[0] || '';
    const tables =
      current === ''
        ? []
        : await rows<{ name: unknown; type: unknown; estimate: unknown }>(
            pool,
            `SELECT TABLE_NAME AS name, TABLE_TYPE AS type, TABLE_ROWS AS estimate
               FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?
              ORDER BY TABLE_NAME`,
            [current],
          );
    return {
      databases,
      current,
      schemas:
        current === ''
          ? []
          : [
              {
                name: current,
                tables: tables.map((row) => ({
                  name: text(row.name),
                  kind: text(row.type).includes('VIEW') ? 'view' : 'table',
                  estimatedRows:
                    row.estimate === null || row.estimate === undefined
                      ? null
                      : Number(row.estimate),
                })),
              },
            ],
    };
  }

  async table(
    pool: Pool,
    _ctx: CallContext,
    ref: TableRef,
  ): Promise<TableInfo> {
    const args = [ref.database, ref.table];
    const kindRows = await rows<{ type: unknown }>(
      pool,
      'SELECT TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      args,
    );
    if (kindRows.length === 0)
      throw new Error(`Table '${ref.database}.${ref.table}' doesn't exist`);
    const isView = text(kindRows[0]?.type).includes('VIEW');
    const columns = await rows<{
      name: unknown;
      type: unknown;
      nullable: unknown;
      def: unknown;
    }>(
      pool,
      `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY ORDINAL_POSITION`,
      args,
    );
    const stats = await rows<{
      name: unknown;
      non_unique: unknown;
      col: unknown;
    }>(
      pool,
      `SELECT INDEX_NAME AS name, NON_UNIQUE AS non_unique, COLUMN_NAME AS col
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY INDEX_NAME = 'PRIMARY' DESC, INDEX_NAME, SEQ_IN_INDEX`,
      args,
    );
    const fks = await rows<{
      name: unknown;
      col: unknown;
      ref_schema: unknown;
      ref_table: unknown;
      ref_col: unknown;
    }>(
      pool,
      `SELECT CONSTRAINT_NAME AS name, COLUMN_NAME AS col, REFERENCED_TABLE_SCHEMA AS ref_schema,
              REFERENCED_TABLE_NAME AS ref_table, REFERENCED_COLUMN_NAME AS ref_col
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
        ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION`,
      args,
    );
    const create = await rows<Row>(
      pool,
      `SHOW CREATE TABLE ${mysqlDialect.qualify(ref)}`,
    );
    const createRow = create[0] ?? {};
    const ddl = text(createRow['Create Table'] ?? createRow['Create View']);

    const indexes = new Map<string, TableInfo['indexes'][number]>();
    for (const stat of stats) {
      const name = text(stat.name);
      const index = indexes.get(name) ?? {
        name,
        columns: [],
        unique: Number(stat.non_unique) === 0,
        primary: name === 'PRIMARY',
        definition: '',
      };
      index.columns.push(text(stat.col));
      indexes.set(name, index);
    }
    for (const index of indexes.values()) {
      const cols = index.columns
        .map((c) => mysqlDialect.quoteIdent(c))
        .join(', ');
      index.definition = index.primary
        ? `PRIMARY KEY (${cols})`
        : `${index.unique ? 'UNIQUE ' : ''}INDEX ${mysqlDialect.quoteIdent(index.name)} (${cols})`;
    }
    const foreignKeys = new Map<string, TableInfo['foreignKeys'][number]>();
    for (const fk of fks) {
      const name = text(fk.name);
      const key = foreignKeys.get(name) ?? {
        name,
        columns: [],
        refSchema: text(fk.ref_schema),
        refTable: text(fk.ref_table),
        refColumns: [],
      };
      key.columns.push(text(fk.col));
      key.refColumns.push(text(fk.ref_col));
      foreignKeys.set(name, key);
    }

    return {
      ref,
      kind: isView ? 'view' : 'table',
      columns: columns.map((column) => ({
        name: text(column.name),
        type: text(column.type),
        nullable: text(column.nullable) === 'YES',
        defaultValue:
          column.def === null || column.def === undefined
            ? null
            : text(column.def),
      })),
      primaryKey: indexes.get('PRIMARY')?.columns ?? [],
      indexes: [...indexes.values()],
      foreignKeys: [...foreignKeys.values()],
      ddl,
    };
  }

  async query(
    pool: Pool,
    _ctx: CallContext,
    request: QueryRequest,
  ): Promise<QueryResult> {
    const flavour = await this.flavour(pool);
    const isMariadb = flavour.id === 'mariadb';
    const conn = await connection(pool);
    let killTimer: NodeJS.Timeout | undefined;
    let timedOut = false;
    let snapshot = false;
    let broken = false;
    try {
      if (request.queryId)
        this.running.set(request.queryId, { pool, threadId: conn.threadId });
      if (request.database)
        await rows(conn, `USE ${mysqlDialect.quoteIdent(request.database)}`);
      // The server's own limit where it has one; the timer below backs it
      // up for statements MySQL's max_execution_time doesn't cover.
      const seconds = Math.max(1, Math.ceil(request.timeoutMs / 1000));
      await rows(
        conn,
        isMariadb
          ? `SET SESSION max_statement_time = ${seconds}`
          : `SET SESSION max_execution_time = ${Math.floor(request.timeoutMs)}`,
      );
      if (flavour.id === 'tidb' && request.readOnly)
        snapshot = await this.tidbSnapshot(conn, request.sql);
      else await rows(conn, this.begin(request.readOnly));
      killTimer = setTimeout(() => {
        timedOut = true;
        void rows(pool, `KILL QUERY ${conn.threadId}`).catch(() => undefined);
      }, request.timeoutMs + 1_000);
      const result = await this.run(conn, request);
      guardRows(request, result);
      if (!snapshot) await rows(conn, request.readOnly ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (error) {
      if (!snapshot) await rows(conn, 'ROLLBACK').catch(() => undefined);
      if (timedOut) throw Object.assign(new Error('timeout'), { errno: 3024 });
      if (snapshot && /tidb_snapshot/.test((error as Error)?.message ?? ''))
        throw new DatabaseError(
          'read_only',
          'This connection is read-only, and TiDB refused the change.',
        );
      throw error;
    } finally {
      clearTimeout(killTimer);
      if (request.queryId) this.running.delete(request.queryId);
      // The snapshot is a session setting: a pooled connection that kept it
      // would read the past, and refuse writes, for the next caller.
      if (snapshot)
        broken = !(await rows(conn, "SET @@tidb_snapshot = ''").then(
          () => true,
          () => false,
        ));
      if (broken) conn.destroy();
      else conn.release();
    }
  }

  private begin(readOnly: boolean): string {
    return readOnly ? 'START TRANSACTION READ ONLY' : 'START TRANSACTION';
  }

  /**
   * TiDB read-only: only a reading statement, run under tidb_snapshot,
   * where TiDB refuses writes and DDL itself. The time comes from TiDB's
   * clock, in the session's time zone that tidb_snapshot reads it in.
   */
  private async tidbSnapshot(
    conn: PoolConnection,
    sql: string,
  ): Promise<boolean> {
    if (!tidbReadingStatement(sql))
      throw new DatabaseError(
        'read_only',
        'This connection is read-only. On TiDB it runs reading statements only: SELECT, WITH, SHOW, DESCRIBE and EXPLAIN (without ANALYZE).',
      );
    const [row] = await rows<{ ts: unknown }>(
      conn,
      `SELECT DATE_FORMAT(NOW(6) - INTERVAL ${TIDB_STALE_READ_SECONDS} SECOND, '%Y-%m-%d %H:%i:%s.%f') AS ts`,
    );
    const at = text(row?.ts);
    if (!TIDB_SNAPSHOT_TIME.test(at))
      throw new DatabaseError(
        'query_failed',
        "TiDB didn't give a time to read at, so the read-only statement was not run.",
      );
    try {
      await rows(conn, 'SET @@tidb_snapshot = ?', [at]);
    } catch (error) {
      // A fresh TiDB has no GC safe point until its first GC run (about 10
      // minutes), and refuses any snapshot until then. Read-only never runs
      // without one, so say why and when it will work.
      if (/tikv_gc_safe_point/.test((error as Error)?.message ?? ''))
        throw new DatabaseError(
          'read_only',
          "TiDB hasn't recorded a GC safe point yet, so the panel can't read a snapshot safely. This connection is read-only, so nothing ran: try again in a few minutes.",
        );
      throw error;
    }
    return true;
  }

  /**
   * One statement (multipleStatements is off), streamed: only maxRows are
   * kept, the rest read and dropped, so a huge SELECT can't fill memory.
   */
  private run(
    conn: PoolConnection,
    request: QueryRequest,
  ): Promise<QueryResult> {
    return new Promise((resolve, reject) => {
      const collector = new CellCollector();
      let columns: string[] = [];
      let hasMore = false;
      let stopped = false;
      let header: ResultSetHeader | undefined;
      const options =
        request.params && request.params.length > 0
          ? { sql: request.sql, values: request.params, rowsAsArray: true }
          : { sql: request.sql, rowsAsArray: true };
      const query = conn.query(options);
      // mysql2 also fires 'fields' (with nothing) for statements that
      // return no rows; a throw in here would hang the connection.
      query.on('fields', (fields: FieldPacket[] | undefined) => {
        if (!Array.isArray(fields) || fields.length === 0) return;
        columns = fields.map((field) => field.name);
        request.onColumns?.(columns);
      });
      query.on('result', (row: unknown) => {
        if (!Array.isArray(row)) {
          header = row as ResultSetHeader;
          return;
        }
        if (stopped) return;
        if (request.onRow) {
          if (!request.onRow(row as unknown[])) stopped = true;
          return;
        }
        if (collector.rows.length < request.maxRows)
          collector.add(row as unknown[]);
        else hasMore = true;
      });
      query.on('error', (error: QueryError) => reject(error));
      query.on('end', () => {
        if (columns.length === 0) request.onColumns?.([]);
        resolve({
          columns,
          rows: collector.rows,
          truncated: collector.truncated,
          hasMore,
          rowsAffected: header ? header.affectedRows : null,
          command: header ? 'OK' : 'SELECT',
        });
      });
    });
  }

  async explain(
    pool: Pool,
    ctx: CallContext,
    request: { database: string; sql: string; timeoutMs: number },
  ): Promise<ExplainNode[]> {
    if ((await this.flavour(pool)).id === 'tidb')
      return this.tidbExplain(pool, ctx, request);
    let plan: unknown;
    await this.query(pool, ctx, {
      database: request.database,
      sql: `EXPLAIN FORMAT=JSON ${request.sql}`,
      readOnly: true,
      timeoutMs: request.timeoutMs,
      maxRows: 1,
      adHoc: true,
      onRow: (row) => {
        const value = text(row[0]);
        plan = value === '' ? undefined : (JSON.parse(value) as unknown);
        return false;
      },
    });
    return jsonPlanToTree(plan);
  }

  /** TiDB has no FORMAT=JSON: its row format, whose id column draws the tree. */
  private async tidbExplain(
    pool: Pool,
    ctx: CallContext,
    request: { database: string; sql: string; timeoutMs: number },
  ): Promise<ExplainNode[]> {
    let columns: string[] = [];
    const plan: TidbPlanRow[] = [];
    await this.query(pool, ctx, {
      database: request.database,
      sql: `EXPLAIN ${request.sql}`,
      readOnly: true,
      timeoutMs: request.timeoutMs,
      maxRows: MAX_PLAN_ROWS,
      adHoc: true,
      onColumns: (names) => {
        columns = names.map((name) => name.toLowerCase());
      },
      onRow: (row) => {
        const cell = (name: string) => text(row[columns.indexOf(name)]);
        plan.push({
          id: cell('id'),
          estRows: cell('estrows') || cell('count'),
          task: cell('task'),
          accessObject: cell('access object'),
          operatorInfo: cell('operator info'),
        });
        return plan.length < MAX_PLAN_ROWS;
      },
    });
    return tidbPlanToTree(plan);
  }

  async cancel(_pool: Pool, queryId: string): Promise<boolean> {
    const running = this.running.get(queryId);
    if (!running) return false;
    await rows(running.pool, `KILL QUERY ${running.threadId}`);
    return true;
  }

  async overview(pool: Pool): Promise<EngineOverview> {
    return mysqlOverview(pool, await this.flavour(pool));
  }

  async activity(pool: Pool): Promise<EngineActivity> {
    return mysqlActivity(pool, await this.flavour(pool));
  }

  endQuery(
    pool: Pool,
    _ctx: CallContext,
    id: string,
    mode: EndQueryMode,
  ): Promise<boolean> {
    return mysqlEndQuery(pool, id, mode);
  }

  users(pool: Pool): Promise<EngineUsers> {
    return mysqlUsers(pool);
  }
}

@Injectable()
export class MysqlEngine extends MysqlFamilyEngine {
  readonly id = 'mysql' as const;
  readonly label = 'MySQL';
}

@Injectable()
export class MariadbEngine extends MysqlFamilyEngine {
  readonly id = 'mariadb' as const;
  readonly label = 'MariaDB';
}
