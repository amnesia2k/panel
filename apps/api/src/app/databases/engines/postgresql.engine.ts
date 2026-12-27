import { Injectable } from '@nestjs/common';
import type { ConnectionOptions } from 'node:tls';
import type { Pool, PoolClient, Query as PgQuery } from 'pg';
import {
  CONNECT_TIMEOUT_MS,
  POOL_MAX_CONNECTIONS,
} from '../databases.constants';
import { CellCollector } from '../domain/cells';
import { pgPlanToTree } from '../domain/explain-tree';
import { guardRows } from './data-change';
import type {
  EndQueryMode,
  EngineActivity,
  EngineOverview,
  EngineUsers,
} from './health';
import { pgActivity, pgEndQuery, pgOverview, pgUsers } from './postgresql.health';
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
  TableKind,
  TableRef,
} from './database-engine';

type PgModule = typeof import('pg');

/** Date and time types come back as the server wrote them, not shifted into the API's time zone. */
const RAW_TEXT_TYPES = new Set([1082, 1083, 1114, 1184, 1266]);

/** A query the user may stop: its pool and the server process running it. */
interface Running {
  pool: Pool;
  pid: number;
}

export const pgDialect: SqlDialect = {
  quoteIdent: (name) => `"${name.replace(/"/g, '""')}"`,
  placeholder: (index) => `$${index}`,
  textMatch: (column, placeholder) =>
    `CAST(${column} AS text) ILIKE ${placeholder}`,
  qualify: (ref) =>
    `${pgDialect.quoteIdent(ref.schema)}.${pgDialect.quoteIdent(ref.table)}`,
};

const KINDS: Record<string, TableKind> = {
  r: 'table',
  p: 'table',
  v: 'view',
  m: 'materialized-view',
  f: 'foreign-table',
};

function socketParts(socket: string): { host: string; port: number } {
  // /run/postgresql/.s.PGSQL.5432 → directory and port, as libpq takes them.
  const match = /^(.*)\/\.s\.PGSQL\.(\d+)$/.exec(socket);
  if (match?.[1] && match[2]) return { host: match[1], port: Number(match[2]) };
  return { host: socket, port: 5432 };
}

export function pgSsl(target: ConnectionTarget): false | ConnectionOptions {
  if (target.socket !== '' || target.tlsMode === 'disable') return false;
  if (target.tlsMode === 'require') return { rejectUnauthorized: false };
  return {
    rejectUnauthorized: true,
    ca: target.caCert === '' ? undefined : target.caCert,
    servername: target.servername,
  };
}

/**
 * PostgreSQL through `pg` (pure JavaScript; `pg-native` is never
 * installed). One pool per database, since a PostgreSQL connection is
 * bound to one.
 */
@Injectable()
export class PostgresqlEngine implements DatabaseEngine<Pool> {
  readonly id = 'postgresql' as const;
  readonly label = 'PostgreSQL';
  readonly model = 'relational' as const;
  readonly defaultPort = 5432;
  readonly dialect = pgDialect;
  readonly capabilities = {
    schemas: true,
    poolPerDatabase: true,
    cancel: true,
    explain: true,
    listDatabases: true,
  };

  private readonly running = new Map<string, Running>();
  private pg?: PgModule;

  /** Loaded on first use: an idle panel pays no memory for the driver. */
  private async driver(): Promise<PgModule> {
    this.pg ??= await import('pg');
    return this.pg;
  }

  async open(target: ConnectionTarget): Promise<Pool> {
    const pg = await this.driver();
    const where =
      target.socket !== ''
        ? socketParts(target.socket)
        : { host: target.host, port: target.port || this.defaultPort };
    const pool = new pg.Pool({
      ...where,
      user: target.username,
      password: target.password,
      database: target.database || 'postgres',
      ssl: pgSsl(target),
      max: POOL_MAX_CONNECTIONS,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      application_name: 'panel',
      types: {
        getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
          RAW_TEXT_TYPES.has(oid)
            ? (value: string) => value
            : (pg.types.getTypeParser(oid, format) as (
                value: string,
              ) => unknown)) as typeof pg.types.getTypeParser,
      },
    });
    // An idle connection the server closed mustn't crash the API.
    pool.on('error', () => undefined);
    return pool;
  }

  async close(pool: Pool): Promise<void> {
    await pool.end();
  }

  async version(pool: Pool): Promise<string> {
    const result = await pool.query<{ v: string }>(
      "SELECT current_setting('server_version') AS v",
    );
    return `PostgreSQL ${result.rows[0]?.v ?? ''}`.trim();
  }

  async tree(
    pool: Pool,
    _ctx: CallContext,
    database: string,
  ): Promise<DatabaseTree> {
    const databases = await pool.query<{ name: string }>(
      `SELECT datname AS name FROM pg_database
        WHERE datallowconn AND NOT datistemplate
          AND has_database_privilege(datname, 'CONNECT')
        ORDER BY datname`,
    );
    const current = await pool.query<{ name: string }>(
      'SELECT current_database() AS name',
    );
    const tables = await pool.query<{
      schema: string;
      name: string;
      kind: string;
      estimate: string | null;
    }>(
      `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
              CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS estimate
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND NOT c.relispartition
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg\\_toast%'
          AND n.nspname NOT LIKE 'pg\\_temp%'
          AND has_schema_privilege(n.oid, 'USAGE')
        ORDER BY n.nspname, c.relname`,
    );
    const schemas = new Map<string, DatabaseTree['schemas'][number]>();
    for (const row of tables.rows) {
      const schema = schemas.get(row.schema) ?? {
        name: row.schema,
        tables: [],
      };
      schemas.set(row.schema, schema);
      schema.tables.push({
        name: row.name,
        kind: KINDS[row.kind] ?? 'table',
        estimatedRows: row.estimate === null ? null : Number(row.estimate),
      });
    }
    return {
      databases: databases.rows.map((row) => row.name),
      current: current.rows[0]?.name ?? database,
      schemas: [...schemas.values()],
    };
  }

  async table(
    pool: Pool,
    _ctx: CallContext,
    ref: TableRef,
  ): Promise<TableInfo> {
    const rel = await pool.query<{ oid: number; kind: string }>(
      `SELECT c.oid::int AS oid, c.relkind AS kind FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2`,
      [ref.schema, ref.table],
    );
    const found = rel.rows[0];
    if (!found)
      throw new Error(`relation "${ref.schema}.${ref.table}" does not exist`);
    const oid = found.oid;
    const kind = KINDS[found.kind] ?? 'table';

    const columns = await pool.query<{
      name: string;
      type: string;
      nullable: boolean;
      default_value: string | null;
    }>(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
              NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS default_value
         FROM pg_attribute a
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
      [oid],
    );
    const indexes = await pool.query<{
      name: string;
      columns: string[] | null;
      unique: boolean;
      primary: boolean;
      definition: string;
    }>(
      `SELECT ic.relname AS name,
              ARRAY(SELECT a.attname FROM unnest(i.indkey) WITH ORDINALITY k(n, ord)
                      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.n
                     ORDER BY k.ord)::text[] AS columns,
              i.indisunique AS unique, i.indisprimary AS primary,
              pg_get_indexdef(i.indexrelid) AS definition
         FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
        WHERE i.indrelid = $1
        ORDER BY i.indisprimary DESC, ic.relname`,
      [oid],
    );
    const foreignKeys = await pool.query<{
      name: string;
      columns: string[];
      ref_schema: string;
      ref_table: string;
      ref_columns: string[];
    }>(
      `SELECT c.conname AS name,
              ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY k(n, ord)
                      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n
                     ORDER BY k.ord)::text[] AS columns,
              rn.nspname AS ref_schema, rc.relname AS ref_table,
              ARRAY(SELECT a.attname FROM unnest(c.confkey) WITH ORDINALITY k(n, ord)
                      JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n
                     ORDER BY k.ord)::text[] AS ref_columns
         FROM pg_constraint c
         JOIN pg_class rc ON rc.oid = c.confrelid
         JOIN pg_namespace rn ON rn.oid = rc.relnamespace
        WHERE c.conrelid = $1 AND c.contype = 'f'
        ORDER BY c.conname`,
      [oid],
    );
    const constraints = await pool.query<{ name: string; definition: string }>(
      `SELECT conname AS name, pg_get_constraintdef(oid) AS definition
         FROM pg_constraint WHERE conrelid = $1 AND contype IN ('p', 'u', 'f', 'c', 'x')
        ORDER BY contype, conname`,
      [oid],
    );

    const primary = indexes.rows.find((index) => index.primary);
    const columnList = columns.rows.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable,
      defaultValue: column.default_value,
    }));
    const ddl =
      kind === 'view' || kind === 'materialized-view'
        ? await this.viewDdl(pool, oid, ref, kind)
        : this.tableDdl(ref, columnList, constraints.rows, indexes.rows);

    return {
      ref,
      kind,
      columns: columnList,
      primaryKey: primary?.columns ?? [],
      indexes: indexes.rows.map((index) => ({
        name: index.name,
        columns: index.columns ?? [],
        unique: index.unique,
        primary: index.primary,
        definition: index.definition,
      })),
      foreignKeys: foreignKeys.rows.map((fk) => ({
        name: fk.name,
        columns: fk.columns,
        refSchema: fk.ref_schema,
        refTable: fk.ref_table,
        refColumns: fk.ref_columns,
      })),
      ddl,
    };
  }

  private async viewDdl(
    pool: Pool,
    oid: number,
    ref: TableRef,
    kind: TableKind,
  ): Promise<string> {
    const result = await pool.query<{ body: string }>(
      'SELECT pg_get_viewdef($1, true) AS body',
      [oid],
    );
    const keyword = kind === 'materialized-view' ? 'MATERIALIZED VIEW' : 'VIEW';
    return `CREATE ${keyword} ${pgDialect.qualify(ref)} AS\n${result.rows[0]?.body ?? ''}`;
  }

  /** PostgreSQL has no SHOW CREATE TABLE; this rebuilds a readable one from the catalogs. */
  private tableDdl(
    ref: TableRef,
    columns: TableInfo['columns'],
    constraints: Array<{ name: string; definition: string }>,
    indexes: Array<{
      primary: boolean;
      unique: boolean;
      name: string;
      definition: string;
    }>,
  ): string {
    const lines = columns.map((column) => {
      let line = `  ${pgDialect.quoteIdent(column.name)} ${column.type}`;
      if (column.defaultValue !== null)
        line += ` DEFAULT ${column.defaultValue}`;
      if (!column.nullable) line += ' NOT NULL';
      return line;
    });
    for (const constraint of constraints) {
      lines.push(
        `  CONSTRAINT ${pgDialect.quoteIdent(constraint.name)} ${constraint.definition}`,
      );
    }
    const constraintNames = new Set(constraints.map((c) => c.name));
    const extra = indexes
      .filter((index) => !constraintNames.has(index.name))
      .map((index) => `${index.definition};`);
    return [
      `CREATE TABLE ${pgDialect.qualify(ref)} (`,
      lines.join(',\n'),
      ');',
      ...extra,
    ].join('\n');
  }

  async query(
    pool: Pool,
    _ctx: CallContext,
    request: QueryRequest,
  ): Promise<QueryResult> {
    const client = await pool.connect();
    try {
      if (request.queryId) {
        const pid = await client.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        );
        const backend = pid.rows[0]?.pid;
        if (backend !== undefined)
          this.running.set(request.queryId, { pool, pid: backend });
      }
      await client.query(request.readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
      await client.query(
        `SET LOCAL statement_timeout = ${Math.floor(request.timeoutMs)}`,
      );
      // Takes the transaction's snapshot, after which PostgreSQL refuses
      // SET TRANSACTION READ WRITE: the read-only mode can't be undone
      // from inside the statement.
      if (request.readOnly) await client.query('SELECT 1');
      const result = await this.run(client, request);
      guardRows(request, result);
      // A read-only transaction is always rolled back, which also undoes
      // any SET the statement made on this pooled connection.
      await client.query(request.readOnly ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      if (request.queryId) this.running.delete(request.queryId);
      client.release();
    }
  }

  /**
   * Runs one statement through the extended protocol (queryMode
   * 'extended'), which refuses "COMMIT; DROP TABLE x": several statements
   * would let the first end the READ ONLY transaction. Rows are streamed
   * and only maxRows kept, so a SELECT on a huge table can't fill memory.
   */
  private async run(
    client: PoolClient,
    request: QueryRequest,
  ): Promise<QueryResult> {
    const pg = await this.driver();
    return new Promise<QueryResult>((resolve, reject) => {
      const collector = new CellCollector();
      let columns: string[] = [];
      let hasMore = false;
      let stopped = false;
      const query = new pg.Query({
        text: request.sql,
        values: request.params ?? [],
        rowMode: 'array',
        queryMode: 'extended',
      } as ConstructorParameters<typeof pg.Query>[0]) as PgQuery;
      query.on('row', (row: unknown, result) => {
        if (columns.length === 0 && result) {
          columns = result.fields.map((field) => field.name);
          request.onColumns?.(columns);
        }
        if (stopped) return;
        const values = row as unknown[];
        if (request.onRow) {
          if (!request.onRow(values)) stopped = true;
          return;
        }
        if (collector.rows.length < request.maxRows) collector.add(values);
        else hasMore = true;
      });
      query.on('error', reject);
      query.on('end', (result) => {
        if (columns.length === 0) {
          columns = (result.fields ?? []).map((field) => field.name);
          request.onColumns?.(columns);
        }
        const command = result.command ?? '';
        resolve({
          columns,
          rows: collector.rows,
          truncated: collector.truncated,
          hasMore,
          rowsAffected:
            command === 'SELECT' || result.rowCount === null
              ? null
              : result.rowCount,
          command,
        });
      });
      client.query(query);
    });
  }

  async explain(
    pool: Pool,
    ctx: CallContext,
    request: { database: string; sql: string; timeoutMs: number },
  ): Promise<ExplainNode[]> {
    // Never ANALYZE: that would run the statement. The plan is read raw
    // (not cut for display) so a big one still parses.
    let plan: unknown;
    await this.query(pool, ctx, {
      database: request.database,
      sql: `EXPLAIN (FORMAT JSON) ${request.sql}`,
      readOnly: true,
      timeoutMs: request.timeoutMs,
      maxRows: 1,
      adHoc: true,
      onRow: (row) => {
        plan = typeof row[0] === 'string' ? JSON.parse(row[0]) : row[0];
        return false;
      },
    });
    return pgPlanToTree(plan);
  }

  async cancel(_pool: Pool, queryId: string): Promise<boolean> {
    const running = this.running.get(queryId);
    if (!running) return false;
    const result = await running.pool.query<{ ok: boolean }>(
      'SELECT pg_cancel_backend($1) AS ok',
      [running.pid],
    );
    return result.rows[0]?.ok === true;
  }

  overview(pool: Pool): Promise<EngineOverview> {
    return pgOverview(pool);
  }

  activity(pool: Pool): Promise<EngineActivity> {
    return pgActivity(pool);
  }

  endQuery(
    pool: Pool,
    _ctx: CallContext,
    id: string,
    mode: EndQueryMode,
  ): Promise<boolean> {
    return pgEndQuery(pool, id, mode);
  }

  users(pool: Pool): Promise<EngineUsers> {
    return pgUsers(pool);
  }
}
