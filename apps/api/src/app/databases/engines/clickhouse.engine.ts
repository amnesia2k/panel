import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CellCollector } from '../domain/cells';
import {
  clickhouseError,
  clickhouseExplainTree,
  clickhouseIdent,
  clickhouseTableKind,
  firstKeyword,
  isSettingsLocked,
  parseClickhouseFailure,
  writtenRows,
} from '../domain/clickhouse-protocol';
import { DatabaseError } from '../domain/database-error';
import type {
  CallContext,
  ConnectionTarget,
  DatabaseEngine,
  DatabaseTree,
  ExplainNode,
  IndexInfo,
  QueryRequest,
  QueryResult,
  SqlDialect,
  TableInfo,
  TableRef,
} from './database-engine';
import {
  CONNECTIONS_WARN_SHARE,
  HEALTH_TIMEOUT_MS,
  SLOW_QUERIES_SHOWN,
  cutQuery,
  hitRatio,
  num,
  type DatabaseSize,
  type DatabaseUser,
  type EngineActivity,
  type EngineOverview,
  type EngineUsers,
  type HealthFigure,
  type ReplicationInfo,
  type SlowQueries,
} from './health';
import { HttpPool, type HttpResponse } from './http-transport';

/**
 * Rows come as JSON arrays, one line each: names, then types, then rows.
 * A line at a time means the API stops reading at the row cap, and
 * closing the connection makes ClickHouse stop the query too.
 */
const ROW_FORMAT = 'JSONCompactEachRowWithNamesAndTypes';
/** ClickHouse's own database for a login that names none. */
const DEFAULT_DATABASE = 'default';
/** ClickHouse keeps these for itself; listed last. */
const SYSTEM_DATABASES = new Set([
  'system',
  'information_schema',
  'INFORMATION_SCHEMA',
]);
/** Replicated tables listed on the Overview, most behind first. */
const REPLICAS_SHOWN = 10;
/** The default parts_to_delay_insert, for servers that don't report theirs. */
const DEFAULT_PARTS_TO_DELAY_INSERT = 1_000;

export interface ClickhousePool {
  http: HttpPool;
  database: string;
  /**
   * The login's profile is read-only (readonly=1), so ClickHouse refuses
   * every per-request setting, our time limit included. Found out on the
   * first query; the API's own timeout then stops long ones.
   */
  settingsLocked: boolean;
}

interface Running {
  pool: ClickhousePool;
  stop: AbortController;
}

interface Select {
  columns: string[];
  rows: unknown[][];
}

/**
 * ClickHouse through its HTTP interface (port 8123, 8443 with TLS), no
 * driver. Read-only connections send readonly=2 with every statement, so
 * ClickHouse itself refuses anything but reads; the time limit is
 * max_execution_time, and Cancel is KILL QUERY by the query_id the API
 * gave it.
 *
 * Read-mostly on purpose: a ClickHouse primary key isn't unique, so rows
 * can't be named by it, and UPDATE/DELETE are background mutations. The
 * structured row editor is off (no primary key is reported) and changes
 * go through the Query tab.
 */
@Injectable()
export class ClickhouseEngine implements DatabaseEngine<ClickhousePool> {
  readonly id = 'clickhouse' as const;
  readonly label = 'ClickHouse';
  readonly model = 'relational' as const;
  readonly defaultPort = 8123;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: false,
    cancel: true,
    explain: true,
    listDatabases: true,
  };

  readonly dialect: SqlDialect = {
    quoteIdent: clickhouseIdent,
    // Native query parameters: the value travels as param_pN, never in the SQL.
    placeholder: (index) => `{p${index}:String}`,
    textMatch: (column, placeholder) =>
      `toString(${column}) ILIKE ${placeholder}`,
    qualify: (ref) =>
      `${clickhouseIdent(ref.database || DEFAULT_DATABASE)}.${clickhouseIdent(ref.table)}`,
  };

  private readonly running = new Map<string, Running>();

  open(target: ConnectionTarget): Promise<ClickhousePool> {
    const auth: Record<string, string> =
      target.username === ''
        ? {}
        : {
            'X-ClickHouse-User': target.username,
            'X-ClickHouse-Key': target.password,
          };
    return Promise.resolve({
      http: new HttpPool(target, this.defaultPort, auth),
      database: target.database || DEFAULT_DATABASE,
      settingsLocked: false,
    });
  }

  close(pool: ClickhousePool): Promise<void> {
    pool.http.close();
    return Promise.resolve();
  }

  async version(pool: ClickhousePool): Promise<string> {
    const result = await this.select(pool, 'SELECT version()');
    return `ClickHouse ${str(result.rows[0]?.[0] ?? '')}`.trim();
  }

  /**
   * Sends one statement. Settings ride in the URL: readonly=2 makes a
   * read-only run the server's own rule, max_execution_time its limit.
   */
  private async send(
    pool: ClickhousePool,
    input: {
      sql: string;
      database: string;
      params?: ReadonlyArray<string | number | boolean | null>;
      readOnly: boolean;
      timeoutMs: number;
      queryId: string;
      maxRows?: number;
      signal?: AbortSignal;
      onLine?: (line: string) => boolean;
    },
  ): Promise<HttpResponse> {
    const query = new URLSearchParams({
      database: input.database || pool.database,
      query_id: input.queryId,
      default_format: ROW_FORMAT,
    });
    (input.params ?? []).forEach((value, i) => {
      query.set(`param_p${i + 1}`, value === null ? '\\N' : str(value));
    });
    if (!pool.settingsLocked) {
      query.set(
        'max_execution_time',
        str(Math.max(1, Math.ceil(input.timeoutMs / 1000))),
      );
      // Closing the connection (the row cap, Cancel) stops a SELECT on the server.
      query.set('cancel_http_readonly_queries_on_client_close', '1');
      // readonly=2, not 1: under readonly=1 ClickHouse refuses every later
      // setting in the same URL (the row cap below). That refusal looked like
      // a read-only profile, so the pool dropped all settings, readonly
      // included, and a DELETE on a read-only connection ran (caught by the
      // contract suite). readonly=2 still refuses every write and DDL.
      if (input.readOnly) query.set('readonly', '2');
      if (input.readOnly && input.maxRows !== undefined) {
        query.set('max_result_rows', str(input.maxRows + 1));
        query.set('result_overflow_mode', 'break');
      }
    }
    const response = await pool.http.send({
      method: 'POST',
      path: `/?${query.toString()}`,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: input.sql,
      timeoutMs: input.timeoutMs + HTTP_GRACE_MS,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.onLine ? { onLine: input.onLine } : {}),
    });
    if (response.status >= 200 && response.status < 300) return response;
    const failure = parseClickhouseFailure(
      response.body,
      response.headers['x-clickhouse-exception-code'],
    );
    if (
      !pool.settingsLocked &&
      isSettingsLocked(failure) &&
      (await this.profileIsReadOnly(pool, input.database))
    ) {
      // The login's own profile is read-only, so ClickHouse refuses our
      // settings but also every write: sending without them is still
      // read-only, enforced by the server.
      pool.settingsLocked = true;
      return this.send(pool, input);
    }
    throw clickhouseError(failure);
  }

  /**
   * Asks the server, with no settings sent, whether the login's profile is
   * read-only. Only then may statements go without our readonly setting;
   * a refusal that merely looks like a locked profile never drops it.
   */
  private async profileIsReadOnly(
    pool: ClickhousePool,
    database: string,
  ): Promise<boolean> {
    const query = new URLSearchParams({
      database: database || pool.database,
      default_format: 'TabSeparated',
    });
    const response = await pool.http
      .send({
        method: 'POST',
        path: `/?${query.toString()}`,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: "SELECT getSetting('readonly')",
        timeoutMs: HEALTH_TIMEOUT_MS,
      })
      .catch(() => undefined);
    if (!response || response.status >= 300) return false;
    return Number(response.body.trim()) > 0;
  }

  /** A small read for the catalog and health: whole result, read-only, short limit. */
  private async select(
    pool: ClickhousePool,
    sql: string,
    params: ReadonlyArray<string | number> = [],
    database = '',
  ): Promise<Select> {
    const lines: string[] = [];
    await this.send(pool, {
      sql,
      database,
      params,
      readOnly: true,
      timeoutMs: HEALTH_TIMEOUT_MS,
      queryId: randomUUID(),
      onLine: (line) => {
        lines.push(line);
        return true;
      },
    });
    const parsed = lines.filter((l) => l.trim() !== '').map(parseLine);
    return {
      columns: (parsed[0] ?? []).map(String),
      rows: parsed.slice(2),
    };
  }

  async tree(
    pool: ClickhousePool,
    _ctx: CallContext,
    database: string,
  ): Promise<DatabaseTree> {
    const listed = await this.select(
      pool,
      'SELECT name FROM system.databases ORDER BY name',
    );
    const databases = listed.rows
      .map((row) => str(row[0]))
      .sort(
        (a, b) =>
          Number(SYSTEM_DATABASES.has(a)) - Number(SYSTEM_DATABASES.has(b)) ||
          a.localeCompare(b),
      );
    const current = database || pool.database;
    const tables = await this.select(
      pool,
      'SELECT name, engine, total_rows FROM system.tables WHERE database = {p1:String} ORDER BY name',
      [current],
    );
    return {
      databases,
      current,
      schemas: [
        {
          name: current,
          tables: tables.rows.map((row) => ({
            name: str(row[0]),
            kind: clickhouseTableKind(str(row[1])),
            estimatedRows: num(row[2]),
          })),
        },
      ],
    };
  }

  async table(
    pool: ClickhousePool,
    _ctx: CallContext,
    ref: TableRef,
  ): Promise<TableInfo> {
    const database = ref.database || pool.database;
    const [meta, columns, skipping, ddl] = await Promise.all([
      this.select(
        pool,
        'SELECT engine, sorting_key, primary_key FROM system.tables WHERE database = {p1:String} AND name = {p2:String}',
        [database, ref.table],
      ),
      this.select(
        pool,
        'SELECT name, type, default_kind, default_expression FROM system.columns WHERE database = {p1:String} AND table = {p2:String} ORDER BY position',
        [database, ref.table],
      ),
      this.select(
        pool,
        'SELECT name, type, expr FROM system.data_skipping_indices WHERE database = {p1:String} AND table = {p2:String}',
        [database, ref.table],
      ).catch(() => ({ columns: [], rows: [] })),
      this.select(
        pool,
        `SHOW CREATE TABLE ${this.dialect.qualify({ ...ref, database })}`,
      ).catch(() => ({ columns: [], rows: [] })),
    ]);
    const row = meta.rows[0];
    if (!row) {
      throw new DatabaseError(
        'query_failed',
        'That table is gone. It may have been dropped.',
      );
    }
    const keyColumns = (text: unknown) =>
      str(text ?? '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    const indexes: IndexInfo[] = [];
    const sorting = keyColumns(row[1]);
    if (sorting.length > 0) {
      indexes.push({
        name: 'ORDER BY',
        columns: sorting,
        unique: false,
        primary: false,
        definition: `ORDER BY (${sorting.join(', ')})`,
      });
    }
    const primary = keyColumns(row[2]);
    if (primary.length > 0 && primary.join() !== sorting.join()) {
      indexes.push({
        name: 'PRIMARY KEY',
        columns: primary,
        unique: false,
        primary: false,
        definition: `PRIMARY KEY (${primary.join(', ')})`,
      });
    }
    for (const index of skipping.rows) {
      indexes.push({
        name: str(index[0]),
        columns: [str(index[2])],
        unique: false,
        primary: false,
        definition: `INDEX ${str(index[0])} ${str(index[2])} TYPE ${str(index[1])}`,
      });
    }
    return {
      ref: { database, schema: database, table: ref.table },
      kind: clickhouseTableKind(str(row[0])),
      columns: columns.rows.map((column) => ({
        name: str(column[0]),
        type: str(column[1]),
        nullable: str(column[1]).startsWith('Nullable('),
        defaultValue:
          str(column[3] ?? '') === ''
            ? null
            : `${str(column[2])} ${str(column[3])}`.trim(),
      })),
      // Not unique in ClickHouse: rows can't be named by it (no keyset
      // paging, no row editor). Shown as an index instead.
      primaryKey: [],
      indexes,
      foreignKeys: [],
      ddl: str(ddl.rows[0]?.[0] ?? ''),
    };
  }

  async query(
    pool: ClickhousePool,
    _ctx: CallContext,
    request: QueryRequest,
  ): Promise<QueryResult> {
    const queryId = request.queryId ?? randomUUID();
    const stop = new AbortController();
    this.running.set(queryId, { pool, stop });
    const collector = new CellCollector();
    let columns: string[] = [];
    let lineNo = 0;
    let hasMore = false;
    let text = false;
    // Set when the body carried an error part-way (thrown after reading stops).
    let failure: Error | undefined;
    const onLine = (line: string): boolean => {
      if (line.trim() === '') return true;
      if (/^Code: \d+\./.test(line)) {
        // An error after the first rows: ClickHouse writes it into the body.
        throw clickhouseError(parseClickhouseFailure(line, undefined));
      }
      lineNo += 1;
      if (lineNo === 1) {
        let values: unknown[];
        try {
          values = parseLine(line);
        } catch {
          values = [];
        }
        if (values.length === 0) {
          // The statement chose its own FORMAT: show the lines as text.
          text = true;
          columns = ['result'];
          request.onColumns?.(columns);
        } else {
          columns = values.map(String);
          request.onColumns?.(columns);
          return true;
        }
      }
      if (lineNo === 2 && !text) return true; // the types line
      const row = text ? [line] : parseLine(line);
      if (request.onRow) return request.onRow(row);
      if (collector.rows.length >= request.maxRows) {
        hasMore = true;
        return false;
      }
      collector.add(row);
      return true;
    };
    try {
      const response = await this.send(pool, {
        sql: request.sql,
        database: request.database,
        params: request.params ?? [],
        readOnly: request.readOnly,
        timeoutMs: request.timeoutMs,
        queryId,
        maxRows: request.maxRows,
        signal: stop.signal,
        onLine: (line) => {
          try {
            return onLine(line);
          } catch (error) {
            failure =
              error instanceof Error ? error : new Error('Unreadable answer');
            return false;
          }
        },
      });
      if (failure) throw failure;
      if (columns.length === 0) request.onColumns?.([]);
      return {
        columns,
        rows: collector.rows,
        truncated: collector.truncated,
        hasMore,
        rowsAffected:
          columns.length === 0
            ? writtenRows(response.headers['x-clickhouse-summary'])
            : null,
        command: firstKeyword(request.sql),
      };
    } finally {
      this.running.delete(queryId);
    }
  }

  async explain(
    pool: ClickhousePool,
    _ctx: CallContext,
    request: { database: string; sql: string; timeoutMs: number },
  ): Promise<ExplainNode[]> {
    const lines: string[] = [];
    await this.send(pool, {
      sql: `EXPLAIN PLAN indexes = 1 ${request.sql.trim().replace(/;\s*$/, '')}`,
      database: request.database,
      readOnly: true,
      timeoutMs: request.timeoutMs,
      queryId: randomUUID(),
      onLine: (line) => {
        lines.push(line);
        return true;
      },
    });
    const steps = lines
      .slice(2)
      .map((line) => str(parseLine(line)[0] ?? ''));
    return clickhouseExplainTree(steps);
  }

  /** Closes the request (which stops a SELECT) and asks the server to KILL it. */
  async cancel(_pool: ClickhousePool, queryId: string): Promise<boolean> {
    const running = this.running.get(queryId);
    if (!running) return false;
    running.stop.abort();
    await this.kill(running.pool, queryId).catch(() => false);
    return true;
  }

  private async kill(pool: ClickhousePool, queryId: string): Promise<boolean> {
    const killed = await this.sendKill(pool, queryId);
    return killed.rows.length > 0;
  }

  /** KILL QUERY isn't a read, so it goes without readonly (it changes no data). */
  private async sendKill(pool: ClickhousePool, queryId: string) {
    const lines: string[] = [];
    await this.send(pool, {
      sql: 'KILL QUERY WHERE query_id = {p1:String} ASYNC',
      database: '',
      params: [queryId],
      readOnly: false,
      timeoutMs: HEALTH_TIMEOUT_MS,
      queryId: randomUUID(),
      onLine: (line) => {
        lines.push(line);
        return true;
      },
    });
    const parsed = lines.filter((l) => l.trim() !== '').map(parseLine);
    return { rows: parsed.slice(2) };
  }

  // ─── Health (engines/health.ts) ─────────────────────────────────────

  async overview(pool: ClickhousePool): Promise<EngineOverview> {
    const notes: string[] = [];
    const safely = async <T>(work: () => Promise<T>, note: string) => {
      try {
        return await work();
      } catch {
        notes.push(note);
        return undefined;
      }
    };
    const basics = await this.select(pool, 'SELECT version(), uptime()');
    const [sizes, connections, maxConnections, cache, parts, delayAt, replicas] =
      await Promise.all([
        safely(
          () =>
            this.select(
              pool,
              'SELECT database, sum(bytes_on_disk) FROM system.parts WHERE active GROUP BY database ORDER BY database',
            ),
          'Sizes need SELECT on system.parts.',
        ),
        safely(
          () =>
            this.select(
              pool,
              "SELECT sum(value) FROM system.metrics WHERE metric IN ('TCPConnection', 'HTTPConnection', 'MySQLConnection', 'PostgreSQLConnection', 'InterserverConnection')",
            ),
          'Connections need SELECT on system.metrics.',
        ),
        safely(
          () =>
            this.select(
              pool,
              "SELECT value FROM system.server_settings WHERE name = 'max_connections'",
            ),
          'The connection limit needs SELECT on system.server_settings (ClickHouse 23.4 and later).',
        ),
        safely(
          () =>
            this.select(
              pool,
              "SELECT sumIf(value, event = 'MarkCacheHits'), sumIf(value, event = 'MarkCacheMisses') FROM system.events",
            ),
          'The cache hit rate needs SELECT on system.events.',
        ),
        safely(
          () =>
            this.select(
              pool,
              'SELECT max(c) FROM (SELECT count() AS c FROM system.parts WHERE active GROUP BY database, table, partition)',
            ),
          'Parts per partition need SELECT on system.parts.',
        ),
        safely(
          () =>
            this.select(
              pool,
              "SELECT value FROM system.merge_tree_settings WHERE name = 'parts_to_delay_insert'",
            ),
          '',
        ),
        safely(
          () =>
            this.select(
              pool,
              `SELECT database || '.' || table, is_readonly, absolute_delay FROM system.replicas ORDER BY absolute_delay DESC LIMIT ${REPLICAS_SHOWN}`,
            ),
          'Replication needs SELECT on system.replicas.',
        ),
      ]);
    const used = num(connections?.rows[0]?.[0]);
    const max = num(maxConnections?.rows[0]?.[0]);
    const health: HealthFigure[] = [];
    const rate = hitRatio(num(cache?.rows[0]?.[0]), num(cache?.rows[0]?.[1]));
    health.push({
      label: 'Mark cache hit rate',
      value: rate,
      unit: 'percent',
      hint: 'How often ClickHouse finds the index marks it needs in memory. Analytics reads run lower than OLTP databases; a falling rate means the mark cache is too small for the data read.',
      warn: false,
    });
    const busiest = num(parts?.rows[0]?.[0]);
    const limit =
      num(delayAt?.rows[0]?.[0]) ?? DEFAULT_PARTS_TO_DELAY_INSERT;
    health.push({
      label: 'Parts in the busiest partition',
      value: busiest,
      unit: 'count',
      hint: `ClickHouse slows inserts at ${limit} parts in one partition and refuses them later. Many small inserts make many parts: batch them.`,
      warn: busiest !== null && busiest >= limit * CONNECTIONS_WARN_SHARE,
    });
    const databases: DatabaseSize[] = (sizes?.rows ?? []).map((row) => ({
      name: str(row[0]),
      bytes: num(row[1]),
    }));
    return {
      version: `ClickHouse ${str(basics.rows[0]?.[0] ?? '')}`.trim(),
      uptimeSeconds: num(basics.rows[0]?.[1]),
      databases,
      connections: used === null ? null : { used, max },
      health,
      replication: replicationOf(replicas?.rows),
      notes: notes.filter(Boolean),
    };
  }

  async activity(pool: ClickhousePool): Promise<EngineActivity> {
    const self = randomUUID();
    const lines: string[] = [];
    await this.send(pool, {
      sql: 'SELECT query_id, user, current_database, toString(address), elapsed, query FROM system.processes WHERE query_id != {p1:String} ORDER BY elapsed DESC',
      database: '',
      params: [self],
      readOnly: true,
      timeoutMs: HEALTH_TIMEOUT_MS,
      queryId: self,
      onLine: (line) => {
        lines.push(line);
        return true;
      },
    });
    const rows = lines
      .filter((l) => l.trim() !== '')
      .map(parseLine)
      .slice(2);
    return {
      running: rows.map((row) => ({
        id: str(row[0]),
        user: str(row[1]),
        database: str(row[2]),
        client: str(row[3]),
        state: 'running',
        waiting: '',
        ageSeconds: num(row[4]),
        query: cutQuery(str(row[5] ?? '')),
      })),
      slow: await this.slowQueries(pool),
      notes: [],
    };
  }

  private async slowQueries(pool: ClickhousePool): Promise<SlowQueries> {
    try {
      const result = await this.select(
        pool,
        `SELECT any(query), count(), sum(query_duration_ms), avg(query_duration_ms), sum(result_rows)
           FROM system.query_log
          WHERE type = 'QueryFinish' AND event_time > now() - INTERVAL 1 DAY
          GROUP BY normalized_query_hash
          ORDER BY sum(query_duration_ms) DESC
          LIMIT ${SLOW_QUERIES_SHOWN}`,
      );
      return {
        available: true,
        source: 'system.query_log (last 24 hours)',
        howToEnable: '',
        queries: result.rows.map((row) => ({
          query: cutQuery(str(row[0] ?? '')),
          calls: num(row[1]) ?? 0,
          totalMs: num(row[2]) ?? 0,
          meanMs: Math.round((num(row[3]) ?? 0) * 100) / 100,
          rows: num(row[4]),
        })),
      };
    } catch {
      return {
        available: false,
        source: 'system.query_log',
        howToEnable:
          'ClickHouse logs queries by default (log_queries = 1). Grant this login SELECT on system.query_log to see them here.',
        queries: [],
      };
    }
  }

  /** KILL QUERY by its id; ClickHouse has no other session to end over HTTP. */
  async endQuery(pool: ClickhousePool, _ctx: CallContext, id: string) {
    return this.kill(pool, id);
  }

  async users(pool: ClickhousePool): Promise<EngineUsers> {
    const [users, grants] = await Promise.all([
      this.select(
        pool,
        "SELECT name, arrayStringConcat(arrayConcat(host_ip, host_names, host_names_regexp, host_names_like), ', '), arrayStringConcat(default_roles_list, ', ') FROM system.users ORDER BY name",
      ),
      this.select(
        pool,
        "SELECT DISTINCT user_name FROM system.grants WHERE access_type = 'ALL' AND database IS NULL AND user_name IS NOT NULL",
      ).catch(() => ({ columns: [], rows: [] })),
    ]);
    const superusers = new Set(grants.rows.map((row) => str(row[0])));
    return {
      users: users.rows.map(
        (row): DatabaseUser => ({
          name: str(row[0]),
          host: str(row[1] ?? '') || 'any host',
          canLogin: true,
          superuser: superusers.has(str(row[0])),
          attributes:
            str(row[2] ?? '') === '' ? [] : [`roles: ${str(row[2])}`],
        }),
      ),
      notes: [],
    };
  }
}

/** Past the server's own limit, so ClickHouse's timeout answers first. */
const HTTP_GRACE_MS = 5_000;

/** A value from a row as text: numbers as written, anything nested as JSON. */
function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return `${value}`;
  return JSON.stringify(value);
}

/** One line of JSONCompactEachRow: a JSON array. */
function parseLine(line: string): unknown[] {
  const value = JSON.parse(line) as unknown;
  if (!Array.isArray(value)) throw new Error('not a row');
  return value as unknown[];
}

function replicationOf(rows: unknown[][] | undefined): ReplicationInfo {
  if (rows === undefined) {
    return {
      role: 'unknown',
      detail: "The login can't read system.replicas.",
      replicas: [],
    };
  }
  if (rows.length === 0) {
    return {
      role: 'standalone',
      detail: 'No replicated tables on this server.',
      replicas: [],
    };
  }
  const worst = num(rows[0]?.[2]) ?? 0;
  return {
    role: 'replica',
    detail: `Replicated tables here; the furthest behind is ${worst} s.`,
    replicas: rows.map((row) => ({
      name: str(row[0]),
      state: row[1] === 1 || row[1] === true ? 'read-only' : 'ok',
      lagSeconds: num(row[2]),
    })),
  };
}
