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
import type { EngineOverview } from './health';
import { HEALTH_TIMEOUT_MS, num } from './health';

// The few parts of node-oracledb (thin mode, from the Oracle driver pack) used here.
interface OraResultSet {
  getRows(count: number): Promise<unknown[][]>;
  close(): Promise<void>;
}
interface OraResult {
  rows?: unknown[][];
  metaData?: Array<{ name: string }>;
  rowsAffected?: number;
  resultSet?: OraResultSet;
}
interface OraConnection {
  callTimeout: number;
  execute(
    sql: string,
    binds: unknown[],
    options: Record<string, unknown>,
  ): Promise<OraResult>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  break(): Promise<void>;
  close(): Promise<void>;
}
interface OraPool {
  getConnection(): Promise<OraConnection>;
  close(drainSeconds: number): Promise<void>;
}
interface Oracledb {
  createPool(attributes: Record<string, unknown>): Promise<OraPool>;
  OUT_FORMAT_ARRAY: number;
  NUMBER: number;
  CLOB: number;
  NCLOB: number;
  BLOB: number;
  fetchAsString: number[];
  fetchAsBuffer: number[];
}

/** Rows read from a result set per round trip. */
const FETCH_ROWS = 200;
/** Seconds a pool waits for running calls when it is closed. */
const POOL_DRAIN_SECONDS = 5;

export const oracleDialect: SqlDialect = {
  quoteIdent: (name) => `"${name.replace(/"/g, '""')}"`,
  placeholder: (index) => `:${index}`,
  textMatch: (column, placeholder) =>
    `TO_CHAR(${column}) LIKE ${placeholder} ESCAPE '\\'`,
  qualify: (ref) =>
    `${oracleDialect.quoteIdent(ref.schema)}.${oracleDialect.quoteIdent(ref.table)}`,
  page: (limit, offset) => `OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`,
};

/**
 * In Oracle, DDL commits by itself and a PL/SQL block can COMMIT, both
 * ending a READ ONLY transaction early. So a read-only connection runs
 * queries only: one statement starting with SELECT or WITH. The read-only
 * transaction then refuses any change the database could still make.
 */
export function oracleIsQuery(sql: string): boolean {
  const tokens = sqlTokens(sql, 'oracle');
  const first = tokens.find((token) => token.word);
  if (!first || !['SELECT', 'WITH'].includes(first.text)) return false;
  // A second statement after a semicolon.
  const semicolon = tokens.findIndex((t) => t.text === ';');
  return semicolon === -1 || semicolon === tokens.length - 1;
}

/** Oracle refuses the trailing ; that every SQL editor adds. */
export function stripTerminator(sql: string): string {
  const trimmed = sql.trim();
  if (/\bEND\s*;$/i.test(trimmed)) return trimmed; // a PL/SQL block keeps it
  return trimmed.replace(/\s*;$/, '');
}

/** The schemas Oracle itself owns (SYS, SYSTEM, XDB…), hidden in the browser. */
const USER_SCHEMAS =
  "SELECT username FROM all_users WHERE oracle_maintained = 'N'";

interface Pooled {
  pool: OraPool;
  driver: Oracledb;
  version?: string;
}

type Row = unknown[];

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint')
    return value.toString();
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value) ?? '';
}

/**
 * Oracle Database (12c and later, Autonomous, Free) through node-oracledb
 * in thin mode: pure JavaScript, from its driver pack with the thick-mode
 * binaries stripped. "Database" is the service name (FREEPDB1, ORCLPDB1);
 * schemas are the users that own tables.
 */
@Injectable()
export class OracleEngine implements DatabaseEngine<Pooled> {
  readonly id = 'oracle' as const;
  readonly label = 'Oracle';
  readonly model = 'relational' as const;
  readonly defaultPort = 1521;
  readonly dialect = oracleDialect;
  readonly capabilities = {
    schemas: true,
    poolPerDatabase: false,
    cancel: true,
    explain: false,
    listDatabases: false,
  };

  private readonly running = new Map<string, OraConnection>();

  constructor(@Inject(DRIVER_LOADER) private readonly drivers: DriverLoader) {}

  private driver(): Oracledb {
    const driver = this.drivers.load('oracle') as Oracledb;
    // Numbers and large text as written: no float rounding of NUMBER(38).
    driver.fetchAsString = [driver.NUMBER, driver.CLOB, driver.NCLOB];
    driver.fetchAsBuffer = [driver.BLOB];
    return driver;
  }

  async open(target: ConnectionTarget): Promise<Pooled> {
    const driver = this.driver();
    const port = target.port || this.defaultPort;
    const tls = target.tlsMode !== 'disable';
    // The checked address, never a name (no DNS rebinding). Thin mode
    // always checks a TLS certificate's chain (against the CA given, or the
    // system's); it can't match the host name of an address, so that check
    // is off: the guide says so.
    const connectString = `${tls ? 'tcps://' : ''}${target.host.includes(':') ? `[${target.host}]` : target.host}:${port}/${target.database}`;
    const pool = await driver.createPool({
      user: target.username,
      password: target.password,
      connectString,
      poolMin: 0,
      poolMax: POOL_MAX_CONNECTIONS,
      poolIncrement: 1,
      poolTimeout: 60,
      queueTimeout: CONNECT_TIMEOUT_MS,
      connectTimeout: Math.ceil(CONNECT_TIMEOUT_MS / 1000),
      ...(tls ? { sslServerDNMatch: false } : {}),
      ...(tls && target.caCert !== '' ? { walletContent: target.caCert } : {}),
    });
    return { pool, driver };
  }

  async close(pooled: Pooled): Promise<void> {
    await pooled.pool.close(POOL_DRAIN_SECONDS);
  }

  private async rows(
    pooled: Pooled,
    sql: string,
    binds: unknown[] = [],
  ): Promise<Row[]> {
    const conn = await pooled.pool.getConnection();
    try {
      conn.callTimeout = HEALTH_TIMEOUT_MS;
      const result = await conn.execute(sql, binds, {
        outFormat: pooled.driver.OUT_FORMAT_ARRAY,
        maxRows: 10_000,
      });
      return result.rows ?? [];
    } finally {
      await conn.close();
    }
  }

  async version(pooled: Pooled): Promise<string> {
    if (pooled.version) return pooled.version;
    const [row] = await this.rows(
      pooled,
      "SELECT version_full FROM product_component_version WHERE product LIKE 'Oracle%' FETCH FIRST 1 ROWS ONLY",
    ).catch(() =>
      this.rows(pooled, 'SELECT version FROM product_component_version FETCH FIRST 1 ROWS ONLY'),
    );
    pooled.version = `Oracle ${text(row?.[0])}`;
    return pooled.version;
  }

  async tree(pooled: Pooled): Promise<DatabaseTree> {
    const [current] = await this.rows(
      pooled,
      "SELECT SYS_CONTEXT('USERENV', 'SERVICE_NAME') FROM dual",
    );
    const objects = await this.rows(
      pooled,
      `SELECT owner, table_name, num_rows, 'TABLE' FROM all_tables
        WHERE owner IN (${USER_SCHEMAS}) AND nested = 'NO' AND secondary = 'N'
       UNION ALL
       SELECT owner, view_name, NULL, 'VIEW' FROM all_views WHERE owner IN (${USER_SCHEMAS})
       UNION ALL
       SELECT owner, mview_name, NULL, 'MVIEW' FROM all_mviews WHERE owner IN (${USER_SCHEMAS})
       ORDER BY 1, 2`,
    );
    const schemas = new Map<string, DatabaseTree['schemas'][number]>();
    for (const [owner, name, rows, kind] of objects) {
      const schemaName = text(owner);
      const schema = schemas.get(schemaName) ?? { name: schemaName, tables: [] };
      // A materialized view is also a table: list it once.
      if (kind === 'TABLE' && objects.some((o) => o[3] === 'MVIEW' && o[0] === owner && o[1] === name))
        continue;
      schema.tables.push({
        name: text(name),
        kind: kind === 'VIEW' ? 'view' : kind === 'MVIEW' ? 'materialized-view' : 'table',
        estimatedRows: num(rows),
      });
      schemas.set(schemaName, schema);
    }
    const service = text(current?.[0]);
    return { databases: [service], current: service, schemas: [...schemas.values()] };
  }

  async table(
    pooled: Pooled,
    _ctx: CallContext,
    ref: TableRef,
  ): Promise<TableInfo> {
    const args = [ref.schema, ref.table];
    const [kindRow] = await this.rows(
      pooled,
      `SELECT object_type FROM all_objects WHERE owner = :1 AND object_name = :2
        AND object_type IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW')
        ORDER BY DECODE(object_type, 'MATERIALIZED VIEW', 0, 1)`,
      args,
    );
    if (!kindRow)
      throw new Error(`ORA-00942: table or view ${ref.schema}.${ref.table} does not exist`);
    const kind = text(kindRow[0]);
    const columns = await this.rows(
      pooled,
      `SELECT column_name, data_type, data_length, data_precision, data_scale, nullable, data_default
         FROM all_tab_columns WHERE owner = :1 AND table_name = :2 ORDER BY column_id`,
      args,
    );
    const constraints = await this.rows(
      pooled,
      `SELECT c.constraint_name, c.constraint_type, cc.column_name, r.owner, r.table_name, rc.column_name
         FROM all_constraints c
         JOIN all_cons_columns cc ON cc.owner = c.owner AND cc.constraint_name = c.constraint_name
         LEFT JOIN all_constraints r ON r.owner = c.r_owner AND r.constraint_name = c.r_constraint_name
         LEFT JOIN all_cons_columns rc ON rc.owner = r.owner AND rc.constraint_name = r.constraint_name
              AND rc.position = cc.position
        WHERE c.owner = :1 AND c.table_name = :2 AND c.constraint_type IN ('P', 'R')
        ORDER BY c.constraint_type, c.constraint_name, cc.position`,
      args,
    );
    const indexRows = await this.rows(
      pooled,
      `SELECT i.index_name, i.uniqueness, ic.column_name
         FROM all_indexes i
         JOIN all_ind_columns ic ON ic.index_owner = i.owner AND ic.index_name = i.index_name
        WHERE i.table_owner = :1 AND i.table_name = :2
        ORDER BY i.index_name, ic.column_position`,
      args,
    );

    const primaryKey: string[] = [];
    let primaryName = '';
    const foreignKeys = new Map<string, TableInfo['foreignKeys'][number]>();
    for (const [name, type, column, refOwner, refTable, refColumn] of constraints) {
      if (type === 'P') {
        primaryName = text(name);
        primaryKey.push(text(column));
        continue;
      }
      const key = foreignKeys.get(text(name)) ?? {
        name: text(name),
        columns: [],
        refSchema: text(refOwner),
        refTable: text(refTable),
        refColumns: [],
      };
      key.columns.push(text(column));
      key.refColumns.push(text(refColumn));
      foreignKeys.set(text(name), key);
    }
    const indexes = new Map<string, TableInfo['indexes'][number]>();
    for (const [name, uniqueness, column] of indexRows) {
      const index = indexes.get(text(name)) ?? {
        name: text(name),
        columns: [],
        unique: uniqueness === 'UNIQUE',
        primary: text(name) === primaryName,
        definition: '',
      };
      index.columns.push(text(column));
      indexes.set(text(name), index);
    }
    for (const index of indexes.values()) {
      index.definition = `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${oracleDialect.quoteIdent(index.name)} ON ${oracleDialect.qualify(ref)} (${index.columns.map((c) => oracleDialect.quoteIdent(c)).join(', ')})`;
    }
    const typeOf = (row: Row) => {
      const [, type, length, precision, scale] = row;
      const name = text(type);
      if (/CHAR|RAW/.test(name)) return `${name}(${text(length)})`;
      if (name === 'NUMBER' && precision !== null && precision !== undefined)
        return `NUMBER(${text(precision)}${scale ? `,${text(scale)}` : ''})`;
      return name;
    };

    let ddl = '';
    try {
      const [row] = await this.rows(
        pooled,
        `SELECT DBMS_METADATA.GET_DDL(:1, :2, :3) FROM dual`,
        [kind === 'VIEW' ? 'VIEW' : kind === 'MATERIALIZED VIEW' ? 'MATERIALIZED_VIEW' : 'TABLE', ref.table, ref.schema],
      );
      ddl = text(row?.[0]).trim();
    } catch {
      // Needs SELECT_CATALOG_ROLE for other schemas; rebuilt below instead.
    }
    if (ddl === '') {
      const lines = columns.map(
        (c) => `  ${oracleDialect.quoteIdent(text(c[0]))} ${typeOf(c)}${c[5] === 'N' ? ' NOT NULL' : ''}`,
      );
      if (primaryKey.length > 0)
        lines.push(`  PRIMARY KEY (${primaryKey.map((c) => oracleDialect.quoteIdent(c)).join(', ')})`);
      ddl = `CREATE TABLE ${oracleDialect.qualify(ref)} (\n${lines.join(',\n')}\n)`;
    }

    return {
      ref,
      kind:
        kind === 'VIEW' ? 'view' : kind === 'MATERIALIZED VIEW' ? 'materialized-view' : 'table',
      columns: columns.map((c) => ({
        name: text(c[0]),
        type: typeOf(c),
        nullable: c[5] !== 'N',
        defaultValue: c[6] === null || c[6] === undefined ? null : text(c[6]).trim(),
      })),
      primaryKey,
      indexes: [...indexes.values()],
      foreignKeys: [...foreignKeys.values()],
      ddl,
    };
  }

  async query(
    pooled: Pooled,
    _ctx: CallContext,
    request: QueryRequest,
  ): Promise<QueryResult> {
    const sql = stripTerminator(request.sql);
    if (request.readOnly && !oracleIsQuery(sql)) {
      throw new DatabaseError(
        'read_only',
        'This connection is read-only, so it runs queries only (one SELECT or WITH). In Oracle, DDL and PL/SQL can commit by themselves, which a read-only transaction cannot stop.',
      );
    }
    const conn = await pooled.pool.getConnection();
    try {
      if (request.queryId) this.running.set(request.queryId, conn);
      conn.callTimeout = request.timeoutMs;
      if (request.readOnly) {
        await conn.execute('SET TRANSACTION READ ONLY', [], {});
      }
      const result = await conn.execute(sql, request.params ?? [], {
        outFormat: pooled.driver.OUT_FORMAT_ARRAY,
        resultSet: true,
        autoCommit: false,
      });
      const collected = await this.collect(result, request);
      guardRows(request, collected);
      if (request.readOnly) await conn.rollback();
      else await conn.commit();
      return collected;
    } catch (error) {
      await conn.rollback().catch(() => undefined);
      throw error;
    } finally {
      if (request.queryId) this.running.delete(request.queryId);
      await conn.close().catch(() => undefined);
    }
  }

  /** Reads a result set up to maxRows (one more says hasMore), or streams it to onRow. */
  private async collect(
    result: OraResult,
    request: QueryRequest,
  ): Promise<QueryResult> {
    const columns = (result.metaData ?? []).map((meta) => meta.name);
    request.onColumns?.(columns);
    const collector = new CellCollector();
    let hasMore = false;
    if (result.resultSet) {
      const set = result.resultSet;
      try {
        let stop = false;
        while (!stop) {
          const batch = await set.getRows(FETCH_ROWS);
          if (batch.length === 0) break;
          for (const row of batch) {
            if (request.onRow) {
              if (!request.onRow(row)) {
                stop = true;
                break;
              }
            } else if (collector.rows.length < request.maxRows) {
              collector.add(row);
            } else {
              hasMore = true;
              stop = true;
              break;
            }
          }
        }
      } finally {
        await set.close();
      }
    }
    return {
      columns,
      rows: collector.rows,
      truncated: collector.truncated,
      hasMore,
      rowsAffected: result.resultSet ? null : (result.rowsAffected ?? null),
      command: result.resultSet ? 'SELECT' : 'OK',
    };
  }

  explain(): Promise<ExplainNode[]> {
    return Promise.reject(
      new DatabaseError(
        'query_failed',
        'Query plans for Oracle are not shown yet. Run EXPLAIN PLAN FOR … then SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY) in a read-write session.',
      ),
    );
  }

  async cancel(_pooled: Pooled, queryId: string): Promise<boolean> {
    const conn = this.running.get(queryId);
    if (!conn) return false;
    await conn.break();
    return true;
  }

  /** Version, uptime, sessions and sizes; uptime and sessions need SELECT_CATALOG_ROLE. */
  async overview(pooled: Pooled): Promise<EngineOverview> {
    const notes: string[] = [];
    const tryRows = (sql: string) => this.rows(pooled, sql).catch(() => null);
    const version = await this.version(pooled);
    const instance = await tryRows(
      "SELECT ROUND((SYSDATE - startup_time) * 86400) FROM v$instance",
    );
    const sessions = await tryRows(
      "SELECT (SELECT COUNT(*) FROM v$session WHERE type = 'USER'), (SELECT TO_NUMBER(value) FROM v$parameter WHERE name = 'sessions') FROM dual",
    );
    const sizes = await tryRows(
      'SELECT owner, SUM(bytes) FROM dba_segments GROUP BY owner ORDER BY owner',
    );
    if (!instance || !sessions || !sizes)
      notes.push(
        'Uptime, sessions and sizes need SELECT_CATALOG_ROLE (GRANT SELECT_CATALOG_ROLE TO <user>).',
      );
    const used = num(sessions?.[0]?.[0]);
    return {
      version,
      uptimeSeconds: num(instance?.[0]?.[0]),
      databases: (sizes ?? []).map((row) => ({ name: text(row[0]), bytes: num(row[1]) })),
      connections: used === null ? null : { used, max: num(sessions?.[0]?.[1]) },
      health: [],
      replication: {
        role: 'unknown',
        detail: 'Data Guard is not read by the panel yet.',
        replicas: [],
      },
      notes,
    };
  }
}
