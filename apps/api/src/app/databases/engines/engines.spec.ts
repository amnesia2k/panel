import { EventEmitter } from 'node:events';
import type { ConnectionTarget } from './database-engine';

/**
 * The adapters against fake drivers: what they send, in what order, and
 * how they keep a read-only query read-only. Real engines run in CI
 * (engines.integration.spec.ts).
 */

const pgCalls: string[] = [];
let pgRows: unknown[][] = [];

class FakePgQuery extends EventEmitter {
  constructor(
    readonly config: { text: string; values: unknown[]; queryMode?: string },
  ) {
    super();
  }
}

class FakePgClient {
  query(input: string | FakePgQuery) {
    if (typeof input === 'string') {
      pgCalls.push(input);
      return Promise.resolve({
        rows: input.includes('pg_backend_pid') ? [{ pid: 42 }] : [],
      });
    }
    pgCalls.push(`[${input.config.queryMode}] ${input.config.text}`);
    setImmediate(() => {
      const result = {
        fields: [{ name: 'n' }],
        command: 'SELECT',
        rowCount: pgRows.length,
      };
      for (const row of pgRows) input.emit('row', row, result);
      input.emit('end', result);
    });
    return input;
  }
  release() {
    pgCalls.push('release');
  }
}

class FakePgPool {
  static options: Record<string, unknown> | undefined;
  constructor(options: Record<string, unknown>) {
    FakePgPool.options = options;
  }
  on() {
    return this;
  }
  connect() {
    return Promise.resolve(new FakePgClient());
  }
  query(text: string, values?: unknown[]) {
    pgCalls.push(`pool: ${text} ${JSON.stringify(values ?? [])}`);
    return Promise.resolve({ rows: [{ ok: true }] });
  }
  end() {
    return Promise.resolve();
  }
}

jest.mock('pg', () => ({
  Pool: FakePgPool,
  Query: FakePgQuery,
  types: { getTypeParser: () => (value: string) => value },
}));

const mysqlCalls: string[] = [];
/** An error the fake connection answers SET @@tidb_snapshot with, when set. */
let snapshotError: Error | null = null;
let mysqlRows: unknown[][] = [];
let mysqlVersion = '8.0.36';

class FakeMysqlConnection {
  threadId = 7;
  query(
    sqlOrOptions: string | { sql: string; values?: unknown[] },
    values?: unknown,
    callback?: (error: Error | null, result: unknown) => void,
  ) {
    const sql =
      typeof sqlOrOptions === 'string' ? sqlOrOptions : sqlOrOptions.sql;
    mysqlCalls.push(
      Array.isArray(values) && values.length > 0
        ? `${sql} ${values.join(', ')}`
        : sql,
    );
    if (typeof callback === 'function') {
      if (snapshotError && sql.startsWith('SET @@tidb_snapshot = ?')) {
        callback(snapshotError, []);
        return undefined;
      }
      callback(
        null,
        sql.includes('DATE_FORMAT')
          ? [{ ts: '2026-12-29 07:05:45.123456' }]
          : [],
      );
      return undefined;
    }
    const emitter = new EventEmitter();
    setImmediate(() => {
      emitter.emit('fields', [{ name: 'n' }]);
      for (const row of mysqlRows) emitter.emit('result', row, 0);
      emitter.emit('end');
    });
    return emitter;
  }
  release() {
    mysqlCalls.push('release');
  }
  destroy() {
    mysqlCalls.push('destroy');
  }
}

const fakeMysqlPool = {
  options: undefined as Record<string, unknown> | undefined,
  on: () => fakeMysqlPool,
  getConnection: (callback: (error: null, conn: FakeMysqlConnection) => void) =>
    callback(null, new FakeMysqlConnection()),
  query: (
    sql: string,
    _values: unknown,
    callback: (error: null, result: unknown) => void,
  ) => {
    mysqlCalls.push(`pool: ${sql}`);
    callback(null, sql.includes('VERSION') ? [{ v: mysqlVersion }] : []);
  },
  end: (callback: () => void) => callback(),
};

jest.mock('mysql2', () => ({
  createPool: (options: Record<string, unknown>) => {
    fakeMysqlPool.options = options;
    return fakeMysqlPool;
  },
}));

import { MariadbEngine, MysqlEngine } from './mysql.engine';
import { PostgresqlEngine } from './postgresql.engine';

const target = (over: Partial<ConnectionTarget> = {}): ConnectionTarget => ({
  engine: 'postgresql',
  host: '93.184.216.34',
  port: 5432,
  socket: '',
  servername: 'db.example.com',
  database: 'app',
  username: 'u',
  password: 'p',
  tlsMode: 'verify',
  caCert: '',
  sqlitePath: '',
  authSource: '',
  ...over,
});

const ctx = { ticket: 't' };

describe('PostgresqlEngine', () => {
  beforeEach(() => {
    pgCalls.length = 0;
    pgRows = [];
  });

  it('verifies TLS against the name while connecting to the checked address', async () => {
    const engine = new PostgresqlEngine();
    await engine.open(target());
    expect(FakePgPool.options).toMatchObject({
      host: '93.184.216.34',
      ssl: { rejectUnauthorized: true, servername: 'db.example.com' },
      max: 3,
    });
  });

  it('connects through a Unix socket directory without TLS', async () => {
    await new PostgresqlEngine().open(
      target({ socket: '/run/postgresql/.s.PGSQL.5433', host: '' }),
    );
    expect(FakePgPool.options).toMatchObject({
      host: '/run/postgresql',
      port: 5433,
      ssl: false,
    });
  });

  it('runs a read-only query in a READ ONLY transaction, one statement, rolled back', async () => {
    const engine = new PostgresqlEngine();
    const pool = await engine.open(target());
    pgRows = [[1], [2], [3]];
    const result = await engine.query(pool, ctx, {
      database: 'app',
      sql: 'SELECT n FROM t',
      readOnly: true,
      timeoutMs: 30_000,
      maxRows: 2,
      queryId: 'query-123456',
      adHoc: true,
    });
    expect(pgCalls).toEqual([
      // The flavour (CockroachDB tracks a session, not a pid), once per pool.
      "pool: SELECT version() AS v, current_setting('server_version') AS sv []",
      "pool: SELECT extversion AS v FROM pg_extension WHERE extname = 'timescaledb' []",
      'SELECT pg_backend_pid() AS pid',
      'BEGIN READ ONLY',
      'SET LOCAL statement_timeout = 30000',
      'SELECT 1',
      '[extended] SELECT n FROM t',
      'ROLLBACK',
      'release',
    ]);
    expect(result).toMatchObject({
      columns: ['n'],
      rows: [[1], [2]],
      hasMore: true,
    });
  });

  it('commits a write', async () => {
    const engine = new PostgresqlEngine();
    const pool = await engine.open(target());
    await engine.query(pool, ctx, {
      database: 'app',
      sql: 'DELETE FROM t',
      readOnly: false,
      timeoutMs: 1000,
      maxRows: 1,
      adHoc: true,
    });
    expect(pgCalls).toEqual([
      "pool: SELECT version() AS v, current_setting('server_version') AS sv []",
      "pool: SELECT extversion AS v FROM pg_extension WHERE extname = 'timescaledb' []",
      'BEGIN',
      'SET LOCAL statement_timeout = 1000',
      '[extended] DELETE FROM t',
      'COMMIT',
      'release',
    ]);
  });

  it('cancels a running query by its server process', async () => {
    const engine = new PostgresqlEngine();
    const pool = await engine.open(target());
    let resolveRow: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (resolveRow = resolve));
    const running = engine.query(pool, ctx, {
      database: 'app',
      sql: 'SELECT pg_sleep(10)',
      readOnly: true,
      timeoutMs: 30_000,
      maxRows: 1,
      queryId: 'query-abcdef',
      adHoc: true,
      onColumns: () => resolveRow(),
    });
    await gate;
    await expect(engine.cancel(pool, 'query-abcdef')).resolves.toBe(true);
    expect(pgCalls).toContain('pool: SELECT pg_cancel_backend($1) AS ok [42]');
    await running;
    await expect(engine.cancel(pool, 'query-abcdef')).resolves.toBe(false);
  });
});

describe('MySQL family engines', () => {
  beforeEach(() => {
    mysqlCalls.length = 0;
    mysqlRows = [];
  });

  it('turns off multiple statements and resets connections on release', async () => {
    await new MysqlEngine().open(target({ engine: 'mysql', port: 3306 }));
    expect(fakeMysqlPool.options).toMatchObject({
      multipleStatements: false,
      resetOnRelease: true,
      connectionLimit: 3,
      ssl: { rejectUnauthorized: true, servername: 'db.example.com' },
    });
  });

  it("runs a read-only query in a READ ONLY transaction with MySQL's time limit", async () => {
    mysqlVersion = '8.0.36';
    const engine = new MysqlEngine();
    const pool = await engine.open(target({ engine: 'mysql' }));
    mysqlRows = [[1], [2]];
    const result = await engine.query(pool, ctx, {
      database: 'shop',
      sql: 'SELECT n FROM t',
      readOnly: true,
      timeoutMs: 5_000,
      maxRows: 10,
      adHoc: true,
    });
    expect(mysqlCalls.filter((call) => !call.startsWith('pool:'))).toEqual([
      'USE `shop`',
      'SET SESSION max_execution_time = 5000',
      'START TRANSACTION READ ONLY',
      'SELECT n FROM t',
      'ROLLBACK',
      'release',
    ]);
    expect(result.rows).toEqual([[1], [2]]);
  });

  it("uses MariaDB's max_statement_time in seconds", async () => {
    mysqlVersion = '11.4.2-MariaDB-ubu2404';
    const engine = new MariadbEngine();
    const pool = await engine.open(target({ engine: 'mariadb' }));
    await engine.query(pool, ctx, {
      database: '',
      sql: 'SELECT 1',
      readOnly: true,
      timeoutMs: 2_500,
      maxRows: 1,
      adHoc: true,
    });
    expect(mysqlCalls).toContain('SET SESSION max_statement_time = 3');
    await expect(engine.version(pool)).resolves.toBe('MariaDB 11.4.2');
  });

  it('reads TiDB under tidb_snapshot, where TiDB refuses writes and DDL', async () => {
    // SELECT VERSION() as TiDB v8.5 writes it.
    mysqlVersion = '8.0.11-TiDB-v8.5.1';
    const engine = new MysqlEngine();
    const pool = await engine.open(target({ engine: 'mysql' }));
    await engine.query(pool, ctx, {
      database: 'shop',
      sql: 'SELECT 1',
      readOnly: true,
      timeoutMs: 5_000,
      maxRows: 1,
      adHoc: true,
    });
    const session = mysqlCalls.filter((call) => !call.startsWith('pool:'));
    expect(session).toContain(
      'SET @@tidb_snapshot = ? 2026-12-29 07:05:45.123456',
    );
    // No transaction: TiDB's READ ONLY is a no-op and DDL would commit it.
    expect(session.some((call) => call.startsWith('START TRANSACTION'))).toBe(
      false,
    );
    // The snapshot is cleared before the connection goes back to the pool.
    expect(session.slice(-2)).toEqual(["SET @@tidb_snapshot = ''", 'release']);
    mysqlCalls.length = 0;
    await expect(
      engine.query(pool, ctx, {
        database: 'shop',
        sql: 'GRANT ALL ON *.* TO someone',
        readOnly: true,
        timeoutMs: 5_000,
        maxRows: 1,
        adHoc: true,
      }),
    ).rejects.toMatchObject({ kind: 'read_only' });
    expect(mysqlCalls).not.toContain('GRANT ALL ON *.* TO someone');
    await expect(engine.version(pool)).resolves.toBe('TiDB v8.5.1');
    await expect(engine.flavour(pool)).resolves.toMatchObject({
      id: 'tidb',
      compatible: true,
    });
  });

  it('says a fresh TiDB has no GC safe point yet, and never reads without the snapshot', async () => {
    mysqlVersion = '8.0.11-TiDB-v8.5.1';
    const engine = new MysqlEngine();
    const pool = await engine.open(target({ engine: 'mysql' }));
    snapshotError = new Error("can not get 'tikv_gc_safe_point'");
    try {
      const error: unknown = await engine
        .query(pool, ctx, {
          database: 'shop',
          sql: 'SELECT * FROM orders',
          readOnly: true,
          timeoutMs: 5_000,
          maxRows: 1,
          adHoc: true,
        })
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ kind: 'read_only' });
      expect((error as Error).message).toMatch(/GC safe point/);
      expect(mysqlCalls).not.toContain('SELECT * FROM orders');
    } finally {
      snapshotError = null;
    }
  });
});
