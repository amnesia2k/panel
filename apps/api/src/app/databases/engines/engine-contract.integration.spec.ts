import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as ts from 'typescript';
import type { RpcMethodName, RpcMethods } from '@panel/protocol';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import type { HelperRpc } from '../../../common/helper/helper-rpc.interface';
import {
  DOCUMENTS_PAGE,
  KEYS_PAGE,
  SCAN_COUNT,
  SEARCH_HITS_PAGE,
} from '../databases.constants';
import {
  toDatabaseError,
  type DatabaseErrorKind,
} from '../domain/database-error';
import { buildRowsQuery, nextCursor } from '../domain/rows-query';
import type {
  ConnectionTarget,
  DatabaseEngine,
  TableRef,
} from './database-engine';
import { ClickhouseEngine } from './clickhouse.engine';
import { CouchdbEngine, type CouchPool } from './couchdb.engine';
import { ElasticsearchEngine, OpensearchEngine } from './elasticsearch.engine';
import type { AnyEngine } from './engine-models';
import type { HttpPool } from './http-transport';
import { InfluxdbEngine } from './influxdb.engine';
import type { SearchEngine } from './search-engine';
import type { TimeSeriesEngine } from './time-series-engine';
import type { DocumentEngine } from './document-engine';
import type { KeyValueEngine } from './key-value-engine';
import { MemcachedEngine } from './memcached.engine';
import { MongodbEngine, type MongoPool } from './mongodb.engine';
import { MariadbEngine, MysqlEngine } from './mysql.engine';
import { PostgresqlEngine } from './postgresql.engine';
import { RedisEngine, ValkeyEngine, type RedisPool } from './redis.engine';
import { SqliteEngine } from './sqlite.engine';
import { CassandraEngine } from './cassandra.engine';
import {
  installTestPacks,
  removeTestPacks,
  TEST_PACKS_DIR,
  testPackLoader,
} from './driver-packs.test-support';
import type { GraphEngine } from './graph-engine';
import { MssqlEngine } from './mssql.engine';
import { Neo4jEngine } from './neo4j.engine';
import { OracleEngine } from './oracle.engine';

/**
 * The shared adapter contract (Phase 7.1, PLAN.md 5.9.8): every adapter,
 * whatever its data model, passes the same eight checks against a real
 * engine, seeded with the same fixture (FIXTURE_ITEMS items numbered
 * 1..N, whatever an "item" is in that model):
 *
 *   connect · browse · page · query · read-only refusal · timeout ·
 *   cancel · error mapping
 *
 * An entry in CONTRACT_ENGINES says how each check is done in its model.
 * An engine is skipped unless its environment variable is set (CI's
 * database-engines job sets most, database-engines-more OpenSearch's and
 * ScyllaDB's, database-flavours the Tier C flavours'); SQLite needs no
 * server, so it
 * always runs, through the same path as on a server: the real worker
 * script (src/workers/sqlite-worker.ts) started per statement, behind a
 * stand-in for the helper's databases.sqliteQuery.
 *
 * To add an engine, add one entry to CONTRACT_ENGINES and its service to
 * the CI job.
 *
 *   DB_TEST_PG_URL, DB_TEST_MYSQL_URL, DB_TEST_REDIS_URL,
 *   DB_TEST_VALKEY_URL, DB_TEST_MONGO_URL, DB_TEST_MEMCACHED,
 *   DB_TEST_CLICKHOUSE_URL, DB_TEST_ELASTIC_URL, DB_TEST_OPENSEARCH_URL,
 *   DB_TEST_COUCHDB_URL, DB_TEST_INFLUX_URL (the path is the organisation)
 *
 * The driver-pack engines (SQL Server, Oracle, Cassandra, Neo4j) also need
 * DB_TEST_DRIVER_PACKS, the packs CI built: their drivers load from those
 * packs, as on a server (driver-packs.test-support.ts).
 *   DB_TEST_MSSQL_URL, DB_TEST_ORACLE_URL, DB_TEST_CASSANDRA_URL,
 *   DB_TEST_SCYLLA_URL, DB_TEST_NEO4J_URL
 *
 * The Tier C flavours, through their protocol's adapter:
 *   DB_TEST_COCKROACH_URL, DB_TEST_TIMESCALE_URL, DB_TEST_YUGABYTE_URL,
 *   DB_TEST_TIDB_URL, DB_TEST_DRAGONFLY_URL, DB_TEST_KEYDB_URL,
 *   DB_TEST_FERRETDB_URL
 */

jest.setTimeout(90_000);

const ctx = { ticket: '' };

/** Items in every engine's fixture: more than one page in every model. */
const FIXTURE_ITEMS = 250;
/** The relational page size the contract reads with (the page uses 500). */
const RELATIONAL_PAGE = 100;
/** A runaway read gets this long before the adapter must stop it… */
const SLOW_LIMIT_MS = 1_000;
/** …and must have returned well before the statement would have ended. */
const SLOW_BOUND_MS = 4_500;
/** A cancelled operation that would run for 20 s must end within this. */
const CANCEL_BOUND_MS = 15_000;
/** Pages walked before the suite calls the paging broken. */
const MAX_PAGES = 20;
/** Redis logical database the fixture lives in (others hold other tests'). */
const REDIS_DB = 5;
/** A password the suite types, to check it never comes back in an error. */
const WRONG_PASSWORD = 'contract-wrong-pw-9f3';

interface Page {
  items: string[];
  next: string | null;
  /** The engine can't list items here, and says why (Memcached without metadump). */
  unsupported?: string;
}

interface ErrorCase {
  what: string;
  /** Changed from the entry's target. */
  target: Partial<ConnectionTarget>;
  kind: DatabaseErrorKind;
}

/** One adapter's way through the contract. */
interface ContractEntry<E extends AnyEngine = AnyEngine> {
  name: string;
  /** null: no engine to test against here, so the entry is skipped. */
  target: ConnectionTarget | null;
  create(): E;
  /** Puts the fixture in place (FIXTURE_ITEMS items, ids 1..N). */
  seed(engine: E, pool: unknown, target: ConnectionTarget): Promise<void>;
  /** The namespaces browse lists (tables, collections, logical databases). */
  browse(engine: E, pool: unknown, target: ConnectionTarget): Promise<string[]>;
  /** The namespace the fixture is in. */
  fixture: string;
  /** The most items one page may hold. */
  pageCap: number;
  /** SCAN may return an item twice across pages; nothing else may. */
  mayRepeat?: boolean;
  readPage(
    engine: E,
    pool: unknown,
    target: ConnectionTarget,
    cursor: string,
  ): Promise<Page>;
  /** A read whose answer is known from the fixture. */
  query(engine: E, pool: unknown, target: ConnectionTarget): Promise<unknown>;
  expected: unknown;
  /**
   * A change asked for on a read-only path: the engine must refuse it. A
   * string says why the engine has no write on its read path at all
   * (search and CouchDB only ever send reads the API built).
   */
  writeReadOnly:
    | ((engine: E, pool: unknown, target: ConnectionTarget) => Promise<unknown>)
    | string;
  /** Something slower than SLOW_LIMIT_MS, run under it; a string says why there is none. */
  slow:
    | ((
        engine: E,
        pool: unknown,
        target: ConnectionTarget,
        timeoutMs: number,
      ) => Promise<unknown>)
    | string;
  /**
   * Starts a 20 s operation on its own pool and stops it from `pool` the
   * way the page does (cancel(), or endQuery from the Activity tab);
   * resolves once it is stopped. A string says why the engine has none.
   */
  cancel:
    | ((
        engine: E,
        pool: unknown,
        target: ConnectionTarget,
        openPool: () => Promise<unknown>,
      ) => Promise<void>)
    | string;
  errors: ErrorCase[];
}

function entry<E extends AnyEngine>(e: ContractEntry<E>): ContractEntry {
  return e as unknown as ContractEntry;
}

function targetFrom(
  url: string | undefined,
  engine: ConnectionTarget['engine'],
): ConnectionTarget | null {
  if (!url) return null;
  const parsed = new URL(url.includes('://') ? url : `tcp://${url}`);
  return {
    engine,
    host: parsed.hostname,
    port: Number(parsed.port),
    socket: '',
    database: parsed.pathname.slice(1),
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    tlsMode: 'disable',
    caCert: '',
    sqlitePath: '',
    authSource: parsed.searchParams.get('authSource') ?? '',
  };
}

const ids = () =>
  Array.from({ length: FIXTURE_ITEMS }, (_, i) => String(i + 1));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls until `find` says yes (an operation showed up in Activity). */
async function waitFor<T>(find: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 40; i += 1) {
    const found = await find();
    if (found !== undefined) return found;
    await sleep(250);
  }
  throw new Error('The operation never showed up in the activity list.');
}

// ─── Relational (PostgreSQL, MariaDB, SQLite) ───────────────

function sql(
  engine: DatabaseEngine,
  pool: unknown,
  database: string,
  statement: string,
  readOnly = true,
  timeoutMs = 10_000,
) {
  return engine.query(pool, ctx, {
    database,
    sql: statement,
    readOnly,
    timeoutMs,
    maxRows: 10,
    adHoc: true,
  });
}

function relationalRef(
  target: ConnectionTarget,
  schema: (t: ConnectionTarget) => string,
): TableRef {
  return {
    database: target.database,
    schema: schema(target),
    table: 'contract_items',
  };
}

/** Pages exactly as the Browse tab does (domain/rows-query.ts). */
async function relationalPage(
  engine: DatabaseEngine,
  pool: unknown,
  ref: TableRef,
  cursor: string,
): Promise<Page> {
  const info = await engine.table(pool, ctx, ref);
  const built = buildRowsQuery(engine.dialect, info, {
    dir: 'asc',
    filters: [],
    cursor: cursor || undefined,
    limit: RELATIONAL_PAGE,
  });
  const result = await engine.query(pool, ctx, {
    database: ref.database,
    sql: built.sql,
    params: built.params,
    readOnly: true,
    timeoutMs: 10_000,
    maxRows: RELATIONAL_PAGE,
    adHoc: false,
  });
  const id = info.columns.findIndex((c) => c.name === 'id');
  return {
    items: result.rows.map((row) => String(row[id])),
    next: nextCursor(
      built.paging,
      result.rows.at(-1),
      RELATIONAL_PAGE,
      result.hasMore,
    ),
  };
}

function relational(
  name: string,
  target: ConnectionTarget | null,
  create: () => DatabaseEngine,
  dialect: {
    schema: (t: ConnectionTarget) => string;
    seed: string[];
    sleep: (seconds: number) => string;
  },
  overrides: Partial<ContractEntry<DatabaseEngine>> = {},
): ContractEntry {
  return entry<DatabaseEngine>({
    name,
    target,
    create,
    async seed(engine, pool, t) {
      for (const statement of dialect.seed)
        await sql(engine, pool, t.database, statement, false);
    },
    async browse(engine, pool, t) {
      const tree = await engine.tree(pool, ctx, t.database);
      return tree.schemas.flatMap((s) => s.tables.map((table) => table.name));
    },
    fixture: 'contract_items',
    pageCap: RELATIONAL_PAGE,
    readPage: (engine, pool, t, cursor) =>
      relationalPage(engine, pool, relationalRef(t, dialect.schema), cursor),
    async query(engine, pool, t) {
      const r = await sql(
        engine,
        pool,
        t.database,
        'SELECT COUNT(*) FROM contract_items',
      );
      return Number(r.rows[0]?.[0]);
    },
    expected: FIXTURE_ITEMS,
    writeReadOnly: (engine, pool, t) =>
      // WHERE 1 = 1: ClickHouse's DELETE needs a WHERE, and every SQL engine
      // here accepts it. Without it ClickHouse answered a syntax error, not
      // its read-only refusal.
      sql(engine, pool, t.database, 'DELETE FROM contract_items WHERE 1 = 1'),
    slow: (engine, pool, t, timeoutMs) =>
      sql(engine, pool, t.database, dialect.sleep(5), true, timeoutMs),
    async cancel(engine, pool, t) {
      const queryId = `contract-${name}`;
      const running = engine
        .query(pool, ctx, {
          database: t.database,
          sql: dialect.sleep(20),
          readOnly: true,
          timeoutMs: 30_000,
          maxRows: 1,
          adHoc: true,
          queryId,
        })
        // MySQL's SLEEP answers 1 when killed; PostgreSQL fails the query.
        .catch(() => undefined);
      await waitFor(async () =>
        (await engine.cancel(pool, queryId)) ? true : undefined,
      );
      await running;
    },
    errors: [
      {
        what: 'a wrong password',
        target: { password: WRONG_PASSWORD },
        kind: 'wrong_password',
      },
      {
        what: 'a port nothing listens on',
        target: { host: '127.0.0.1', port: 1 },
        kind: 'unreachable',
      },
    ],
    ...overrides,
  });
}

// ─── SQLite through the helper's path ───────────────

/**
 * What the helper's databases.sqliteQuery does (apps/helper
 * internal/ops/databases/sqlite.go), minus switching to the file's owner:
 * one worker process per statement, the request on stdin, the answer on
 * stdout, stopped at the time limit.
 */
class SqliteWorkerHelper implements HelperRpc {
  constructor(private readonly worker: string) {}

  call<M extends RpcMethodName>(
    method: M,
    params: RpcMethods[M]['params'],
  ): Promise<RpcMethods[M]['result']> {
    if (method !== 'databases.sqliteQuery')
      return Promise.reject(new HelperRpcError('unknown_method', method));
    const p = params as RpcMethods['databases.sqliteQuery']['params'];
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', this.worker],
        { stdio: ['pipe', 'pipe', 'ignore'] },
      );
      let out = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, p.timeoutMs);
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
      child.on('close', () => {
        clearTimeout(timer);
        if (timedOut) {
          reject(new HelperRpcError('timeout', 'The query was stopped.'));
          return;
        }
        try {
          const answer = JSON.parse(out) as
            | ({ ok: true } & RpcMethods['databases.sqliteQuery']['result'])
            | { ok: false; error: string };
          if (!answer.ok)
            reject(
              new HelperRpcError('bad_request', `SQLite: ${answer.error}`),
            );
          else resolve(answer);
        } catch {
          reject(new HelperRpcError('internal', 'The answer was cut off.'));
        }
      });
      child.stdin.end(
        JSON.stringify({
          path: p.path,
          sql: p.sql,
          params: p.params ?? [],
          readOnly: p.readOnly,
          maxRows: p.maxRows,
          busyTimeoutMs: Math.min(p.timeoutMs, 5_000),
        }),
      );
    });
  }

  close(): void {}
}

/** The worker is TypeScript; the release ships it compiled, so compile it the same way. */
function compiledWorker(dir: string): string {
  const source = readFileSync(
    join(__dirname, '..', '..', '..', 'workers', 'sqlite-worker.ts'),
    'utf8',
  );
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const file = join(dir, 'sqlite-worker.js');
  writeFileSync(file, js);
  return file;
}

const sqliteDir = mkdtempSync(join(tmpdir(), 'panel-contract-'));
afterAll(() => rmSync(sqliteDir, { recursive: true, force: true }));

const sqliteTarget: ConnectionTarget = {
  engine: 'sqlite',
  host: '',
  port: 0,
  socket: '',
  database: '',
  username: '',
  password: '',
  tlsMode: 'disable',
  caCert: '',
  sqlitePath: join(sqliteDir, 'app.db'),
  authSource: '',
};

const sqliteEntry = relational(
  'SQLite',
  sqliteTarget,
  () => new SqliteEngine(new SqliteWorkerHelper(compiledWorker(sqliteDir))),
  { schema: () => 'main', seed: [], sleep: () => '' },
  {
    // The app made the file; the panel only reads it through the worker.
    seed: () => {
      const db = new DatabaseSync(sqliteTarget.sqlitePath);
      db.exec(
        'CREATE TABLE contract_items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)',
      );
      const insert = db.prepare(
        'INSERT INTO contract_items (id, label) VALUES (?, ?)',
      );
      for (const id of ids()) insert.run(Number(id), `item ${id}`);
      db.close();
      return Promise.resolve();
    },
    // A query that never ends on its own: the worker is stopped at the limit.
    slow: (engine, pool, t, timeoutMs) =>
      sql(
        engine,
        pool,
        t.database,
        'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT COUNT(*) FROM c',
        true,
        timeoutMs,
      ),
    cancel:
      'Each SQLite statement is its own short-lived worker, stopped by its time limit; there is no session to cancel from another.',
    errors: [
      {
        what: "a file that isn't a SQLite database",
        target: { sqlitePath: join(sqliteDir, 'not-sqlite.db') },
        kind: 'query_failed',
      },
    ],
  },
);
writeFileSync(join(sqliteDir, 'not-sqlite.db'), 'just some text, not SQLite');

// ─── Key-value (Redis, Valkey, Memcached) ───────────────

function kvCommand(
  engine: KeyValueEngine,
  pool: unknown,
  args: string[],
  readOnly = false,
  timeoutMs = 5_000,
) {
  return engine.command(pool, ctx, {
    database: REDIS_DB,
    args,
    readOnly,
    timeoutMs,
  });
}

async function kvPage(
  engine: KeyValueEngine,
  pool: unknown,
  cursor: string,
): Promise<Page> {
  const page = await engine.scan(pool, ctx, {
    database: REDIS_DB,
    pattern: 'contract:item:*',
    type: '',
    cursor,
  });
  return {
    items: page.keys.map((k) => k.name.replace('contract:item:', '')),
    next: page.cursor === '' ? null : page.cursor,
    ...(page.unsupported && page.keys.length === 0
      ? { unsupported: page.unsupported }
      : {}),
  };
}

function redisLike(
  name: string,
  target: ConnectionTarget | null,
  create: () => RedisEngine,
): ContractEntry {
  return entry<KeyValueEngine>({
    name,
    target: target && { ...target, database: String(REDIS_DB) },
    create,
    async seed(engine, pool) {
      for (const id of ids())
        await kvCommand(engine, pool, [
          'SET',
          `contract:item:${id}`,
          `value-${id}`,
        ]);
    },
    async browse(engine, pool) {
      const dbs = await engine.databases(pool, ctx);
      return dbs.filter((d) => (d.keys ?? 0) > 0).map((d) => `db${d.index}`);
    },
    fixture: `db${REDIS_DB}`,
    // SCAN stops past KEYS_PAGE, and one SCAN call returns about SCAN_COUNT.
    pageCap: KEYS_PAGE + SCAN_COUNT,
    mayRepeat: true,
    readPage: (engine, pool, _t, cursor) => kvPage(engine, pool, cursor),
    query: (engine, pool) =>
      kvCommand(engine, pool, ['GET', 'contract:item:7'], true),
    expected: 'value-7',
    writeReadOnly: (engine, pool) =>
      kvCommand(engine, pool, ['SET', 'contract:item:7', 'changed'], true),
    // The console refuses blocking commands, so the slow read is a script
    // that keeps Redis busy for 2 s; the adapter's own limit must answer
    // first. (Redis answers nothing else meanwhile: keep it short.)
    slow: (engine, pool, _t, timeoutMs) =>
      kvCommand(
        engine,
        pool,
        [
          'EVAL',
          "local s = tonumber(redis.call('TIME')[1]) while tonumber(redis.call('TIME')[1]) - s < 2 do end return 1",
          '0',
        ],
        false,
        timeoutMs,
      ),
    // Redis runs one command at a time, so what the Activity tab stops is
    // another client: it is closed, and leaves the list.
    async cancel(engine, pool, _t, openPool) {
      const other = (await openPool()) as RedisPool;
      // Connected through the adapter, then named directly: KeyDB (Redis 6
      // underneath) flags all of CLIENT as admin, which the console
      // rightly refuses, and naming it is only the test's setup.
      // The slow check's script may still be running (Redis answers BUSY
      // until it ends, up to 2 s), so wait for the server to be free.
      await waitFor(async () => {
        try {
          await kvCommand(engine, other, ['PING']);
          return true;
        } catch (error) {
          if (/busy/i.test(String(error))) return undefined;
          throw error;
        }
      });
      await other.client?.call('CLIENT', 'SETNAME', 'contract-victim');
      const id = await waitFor(async () => {
        const activity = await engine.activity?.(pool, ctx);
        return activity?.running.find((c) =>
          c.client.includes('contract-victim'),
        )?.id;
      });
      await expect(engine.endQuery?.(pool, ctx, id, 'terminate')).resolves.toBe(
        true,
      );
      const after = await engine.activity?.(pool, ctx);
      expect(after?.running.map((c) => c.id)).not.toContain(id);
      // ioredis would reconnect: drop it for good.
      other.client?.disconnect();
    },
    errors: [
      {
        what: 'a login Redis refuses',
        target: { username: 'contract_nobody', password: WRONG_PASSWORD },
        kind: 'wrong_password',
      },
      {
        what: 'a port nothing listens on',
        target: { host: '127.0.0.1', port: 1 },
        kind: 'unreachable',
      },
    ],
  });
}

const memcachedEntry = entry<KeyValueEngine>({
  name: 'Memcached',
  target: targetFrom(process.env.DB_TEST_MEMCACHED, 'memcached'),
  create: () => new MemcachedEngine(),
  async seed(engine, pool) {
    for (const id of ids())
      await kvCommand(engine, pool, [
        'set',
        `contract:item:${id}`,
        `value-${id}`,
        '600',
      ]);
  },
  async browse(engine, pool) {
    const dbs = await engine.databases(pool, ctx);
    return dbs.filter((d) => (d.keys ?? 0) > 0).map((d) => `db${d.index}`);
  },
  fixture: 'db0',
  pageCap: KEYS_PAGE,
  readPage: (engine, pool, _t, cursor) => kvPage(engine, pool, cursor),
  async query(engine, pool) {
    return kvCommand(engine, pool, ['get', 'contract:item:7'], true);
  },
  expected: [['contract:item:7', 'value-7']],
  writeReadOnly: (engine, pool) =>
    kvCommand(engine, pool, ['set', 'contract:item:7', 'changed', '0'], true),
  slow: 'Memcached answers every command at once: there is no long-running read to stop.',
  cancel: 'Memcached runs nothing long enough to cancel.',
  errors: [
    {
      what: 'a port nothing listens on',
      target: { host: '127.0.0.1', port: 1 },
      kind: 'unreachable',
    },
  ],
});

// ─── Document (MongoDB) ───────────────

const MONGO_COLLECTION = { collection: 'contract_items' };

/** Every document sleeps this long in $where: 250 of them take far longer than any limit here. */
const SLOW_WHERE = '{"filter": {"$where": "sleep(100) || true"}}';

const mongoEntry = entry<DocumentEngine>({
  name: 'MongoDB',
  target: targetFrom(process.env.DB_TEST_MONGO_URL, 'mongodb'),
  create: () => new MongodbEngine(),
  async seed(_engine, pool, t) {
    const items = (pool as MongoPool).client
      .db(t.database)
      .collection('contract_items');
    await items.deleteMany({});
    await items.insertMany(
      ids().map((id) => ({ n: Number(id), label: `item ${id}` })),
    );
  },
  async browse(engine, pool, t) {
    const tree = await engine.tree(pool, ctx, t.database);
    return tree.collections.map((c) => c.name);
  },
  fixture: 'contract_items',
  pageCap: DOCUMENTS_PAGE,
  async readPage(engine, pool, t, cursor) {
    const page = await engine.find(pool, ctx, {
      ref: { database: t.database, ...MONGO_COLLECTION },
      filter: '',
      sort: '',
      projection: '',
      cursor,
      limit: DOCUMENTS_PAGE,
      timeoutMs: 10_000,
    });
    return {
      items: page.documents.map((d) =>
        String((JSON.parse(d.json) as { n: number }).n),
      ),
      next: page.nextCursor,
    };
  },
  async query(engine, pool, t) {
    const result = await engine.query(pool, ctx, {
      ref: { database: t.database, ...MONGO_COLLECTION },
      operation: 'count',
      body: '{}',
      readOnly: true,
      timeoutMs: 10_000,
      maxDocuments: 10,
    });
    return result.count;
  },
  expected: FIXTURE_ITEMS,
  writeReadOnly: (engine, pool, t) =>
    engine.query(pool, ctx, {
      ref: { database: t.database, ...MONGO_COLLECTION },
      operation: 'aggregate',
      body: '[{"$out": "contract_copy"}]',
      readOnly: true,
      timeoutMs: 10_000,
      maxDocuments: 10,
    }),
  slow: (engine, pool, t, timeoutMs) =>
    engine.query(pool, ctx, {
      ref: { database: t.database, ...MONGO_COLLECTION },
      operation: 'find',
      body: SLOW_WHERE,
      readOnly: true,
      timeoutMs,
      maxDocuments: 10,
    }),
  async cancel(engine, pool, t, openPool) {
    const other = (await openPool()) as MongoPool;
    const running = engine
      .query(other, ctx, {
        ref: { database: t.database, ...MONGO_COLLECTION },
        operation: 'find',
        body: SLOW_WHERE,
        readOnly: true,
        timeoutMs: 30_000,
        maxDocuments: 10,
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    const id = await waitFor(async () => {
      const activity = await engine.activity?.(pool, ctx);
      return activity?.running.find((op) => op.query.includes('$where'))?.id;
    });
    await expect(
      engine.endQuery?.(pool as MongoPool, ctx, id, 'cancel'),
    ).resolves.toBe(true);
    expect(toDatabaseError(await running, []).kind).toBe('cancelled');
    await engine.close(other);
  },
  errors: [
    {
      what: 'a wrong password',
      target: { password: WRONG_PASSWORD },
      kind: 'wrong_password',
    },
    {
      what: 'a port nothing listens on',
      target: { host: '127.0.0.1', port: 1 },
      kind: 'unreachable',
    },
  ],
});

// ─── HTTP engines (7.5: ClickHouse, Elasticsearch/OpenSearch, CouchDB, InfluxDB) ───────────────

/** Errors every HTTP engine maps the same way. */
const HTTP_ERRORS: ErrorCase[] = [
  {
    what: 'a wrong password',
    target: { password: WRONG_PASSWORD },
    kind: 'wrong_password',
  },
  {
    what: 'a port nothing listens on',
    target: { host: '127.0.0.1', port: 1 },
    kind: 'unreachable',
  },
];

/**
 * A read ClickHouse can't finish for many minutes (hashing a trillion
 * numbers), so the limit or Cancel is what ends it. sleep() is capped at
 * 3 s, so it can't stand in for a long read.
 */
const CLICKHOUSE_RUNAWAY =
  'SELECT sum(sipHash64(number)) FROM numbers_mt(1000000000000)';

const clickhouseEntry = relational(
  'ClickHouse',
  targetFrom(process.env.DB_TEST_CLICKHOUSE_URL, 'clickhouse'),
  () => new ClickhouseEngine(),
  {
    schema: (t) => t.database,
    seed: [
      'DROP TABLE IF EXISTS contract_items',
      'CREATE TABLE contract_items (id Int32, label String) ENGINE = MergeTree ORDER BY id',
      `INSERT INTO contract_items SELECT number + 1, concat('item ', toString(number + 1)) FROM numbers(${FIXTURE_ITEMS})`,
    ],
    sleep: () => CLICKHOUSE_RUNAWAY,
  },
  {
    // A ClickHouse primary key isn't unique, so the page has none to keyset
    // on: it pages by OFFSET, and only a sort makes that order stable.
    async readPage(engine, pool, t, cursor) {
      const ref = relationalRef(t, (target) => target.database);
      const info = await engine.table(pool, ctx, ref);
      const built = buildRowsQuery(engine.dialect, info, {
        sort: 'id',
        dir: 'asc',
        filters: [],
        cursor: cursor || undefined,
        limit: RELATIONAL_PAGE,
      });
      const result = await engine.query(pool, ctx, {
        database: ref.database,
        sql: built.sql,
        params: built.params,
        readOnly: true,
        timeoutMs: 10_000,
        maxRows: RELATIONAL_PAGE,
        adHoc: false,
      });
      return {
        items: result.rows.map((row) => String(row[0])),
        next: nextCursor(
          built.paging,
          result.rows.at(-1),
          RELATIONAL_PAGE,
          result.hasMore,
        ),
      };
    },
    errors: HTTP_ERRORS,
  },
);

/** The fixture as Elasticsearch's _bulk body: one action line and one document line per item. */
function bulkBody(index: string): string {
  return (
    ids()
      .map((id) =>
        [
          JSON.stringify({ index: { _index: index, _id: id } }),
          JSON.stringify({ n: Number(id), label: `item ${id}` }),
        ].join('\n'),
      )
      .join('\n') + '\n'
  );
}

function searchEntry(
  name: string,
  target: ConnectionTarget | null,
  create: () => SearchEngine<HttpPool>,
): ContractEntry {
  return entry<SearchEngine<HttpPool>>({
    name,
    target,
    create,
    // Setup only: the adapter never creates or deletes an index.
    async seed(_engine, pool) {
      const http = pool as HttpPool;
      await http.send({ method: 'DELETE', path: '/contract_items', timeoutMs: 30_000 });
      const response = await http.send({
        method: 'POST',
        path: '/_bulk?refresh=true',
        headers: { 'content-type': 'application/x-ndjson' },
        body: bulkBody('contract_items'),
        timeoutMs: 60_000,
      });
      if (response.status >= 300) throw new Error(`_bulk: ${response.body}`);
    },
    async browse(engine, pool) {
      const tree = await engine.indices(pool as HttpPool, ctx);
      return tree.indices.map((i) => i.name);
    },
    fixture: 'contract_items',
    pageCap: SEARCH_HITS_PAGE,
    async readPage(engine, pool, _t, cursor) {
      const page = await engine.page(pool as HttpPool, ctx, {
        index: 'contract_items',
        text: '',
        cursor,
        limit: SEARCH_HITS_PAGE,
        timeoutMs: 10_000,
      });
      return { items: page.hits.map((h) => h.id), next: page.nextCursor };
    },
    async query(engine, pool) {
      const result = await engine.query(pool as HttpPool, ctx, {
        index: 'contract_items',
        body: '{"size": 0, "query": {"match_all": {}}}',
        timeoutMs: 10_000,
        maxHits: 10,
      });
      return result.total;
    },
    expected: FIXTURE_ITEMS,
    writeReadOnly:
      'the Query tab only sends _search to an index URL the API builds; changes go through their own route, refused for read-only connections before any request.',
    slow: 'a search over the fixture ends in milliseconds; the request limit itself is covered by http-engines.spec.ts.',
    cancel: 'the panel offers no Cancel for a search; it ends at its time limit.',
    errors: HTTP_ERRORS,
  });
}

const couchEntry = entry<DocumentEngine>({
  name: 'CouchDB',
  target: targetFrom(process.env.DB_TEST_COUCHDB_URL, 'couchdb'),
  create: () => new CouchdbEngine(),
  // Setup only: the adapter never creates or drops a database.
  async seed(_engine, pool) {
    const { http } = pool as CouchPool;
    await http.send({ method: 'DELETE', path: '/contract_items', timeoutMs: 30_000 });
    await http.send({ method: 'PUT', path: '/contract_items', timeoutMs: 30_000 });
    const response = await http.send({
      method: 'POST',
      path: '/contract_items/_bulk_docs',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        docs: ids().map((id) => ({ _id: `item-${id}`, n: Number(id) })),
      }),
      timeoutMs: 60_000,
    });
    if (response.status >= 300) throw new Error(`_bulk_docs: ${response.body}`);
  },
  async browse(engine, pool) {
    const tree = await engine.tree(pool, ctx, '');
    return tree.collections.map((c) => c.name);
  },
  fixture: 'contract_items',
  pageCap: DOCUMENTS_PAGE,
  async readPage(engine, pool, _t, cursor) {
    const page = await engine.find(pool, ctx, {
      ref: { database: '', collection: 'contract_items' },
      filter: '',
      sort: '',
      projection: '',
      cursor,
      limit: DOCUMENTS_PAGE,
      timeoutMs: 10_000,
    });
    return {
      items: page.documents.map((d) =>
        String((JSON.parse(d.json) as { n: number }).n),
      ),
      next: page.nextCursor,
    };
  },
  async query(engine, pool) {
    const result = await engine.query(pool, ctx, {
      ref: { database: '', collection: 'contract_items' },
      operation: 'find',
      body: '{"selector": {"n": 7}}',
      readOnly: true,
      timeoutMs: 10_000,
      maxDocuments: 10,
    });
    return result.documents.map((d) => (JSON.parse(d.json) as { n: number }).n);
  },
  expected: [7],
  writeReadOnly:
    'the Query tab only runs Mango _find, which can only read; changes go through their own route, refused for read-only connections.',
  slow: 'a Mango query over the fixture ends in milliseconds; the request limit itself is covered by http-engines.spec.ts.',
  cancel: 'the panel offers no Cancel for CouchDB; a request ends at its time limit.',
  errors: HTTP_ERRORS,
});

/** The bucket InfluxDB's setup made (DOCKER_INFLUXDB_INIT_BUCKET in CI). */
const INFLUX_BUCKET = 'default';
const INFLUX_RANGE = `from(bucket: "${INFLUX_BUCKET}") |> range(start: -1d) |> filter(fn: (r) => r._measurement == "contract_items")`;

function flux(engine: TimeSeriesEngine, pool: unknown, text: string, readOnly = true) {
  return engine.query(pool, ctx, {
    language: 'flux',
    text,
    bucket: '',
    readOnly,
    timeoutMs: 10_000,
    maxRows: 1_000,
  });
}

const influxEntry = entry<TimeSeriesEngine>({
  name: 'InfluxDB',
  target: targetFrom(process.env.DB_TEST_INFLUX_URL, 'influxdb'),
  create: () => new InfluxdbEngine(),
  async seed(engine, pool) {
    // One point a second, ending a minute ago, so every one is inside -1d.
    const first = Math.floor(Date.now() / 1000) - 60 - FIXTURE_ITEMS;
    const lines = ids()
      .map((id) => `contract_items,source=contract n=${id}i ${first + Number(id)}`)
      .join('\n');
    await engine.applyChange(
      pool,
      ctx,
      { kind: 'points.write', bucket: INFLUX_BUCKET, lines, precision: 's' },
      30_000,
    );
  },
  async browse(engine, pool) {
    return engine.measurements(pool, ctx, INFLUX_BUCKET);
  },
  fixture: 'contract_items',
  pageCap: 100,
  // A time series pages by time: sorted, then limit/offset, as a user's Flux would.
  async readPage(engine, pool, _t, cursor) {
    const offset = Number(cursor || '0');
    const table = await flux(
      engine,
      pool,
      `${INFLUX_RANGE} |> sort(columns: ["_time"]) |> limit(n: 100, offset: ${offset})`,
    );
    const value = table.columns.indexOf('_value');
    return {
      items: table.rows.map((row) => String(row[value])),
      next: table.rows.length === 100 ? String(offset + 100) : null,
    };
  },
  async query(engine, pool) {
    const table = await flux(engine, pool, `${INFLUX_RANGE} |> count()`);
    return Number(table.rows[0]?.[table.columns.indexOf('_value')]);
  },
  expected: FIXTURE_ITEMS,
  writeReadOnly: (engine, pool) =>
    flux(engine, pool, `${INFLUX_RANGE} |> to(bucket: "${INFLUX_BUCKET}")`),
  slow: 'a Flux query over the fixture ends in milliseconds; the request limit itself is covered by http-engines.spec.ts.',
  cancel: 'a Flux query over the fixture ends before Cancel could reach it; aborting the request is covered by http-engines.spec.ts.',
  errors: HTTP_ERRORS,
});

// ─── The driver-pack engines (7.5) ───────────────

/** A driver-pack engine's target, only when its packs were built too. */
function packTarget(
  url: string | undefined,
  engine: ConnectionTarget['engine'],
): ConnectionTarget | null {
  return TEST_PACKS_DIR ? targetFrom(url, engine) : null;
}

const mssqlEntry = relational(
  'SQL Server',
  packTarget(process.env.DB_TEST_MSSQL_URL, 'mssql'),
  () => new MssqlEngine(testPackLoader),
  {
    schema: () => 'dbo',
    seed: [
      'DROP TABLE IF EXISTS contract_items',
      'CREATE TABLE contract_items (id int PRIMARY KEY, label nvarchar(50) NOT NULL)',
      `INSERT INTO contract_items (id, label) SELECT TOP (${FIXTURE_ITEMS}) n, CONCAT('item ', n) FROM (SELECT ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n FROM sys.all_objects) AS numbers`,
    ],
    sleep: (s) => `WAITFOR DELAY '00:00:${String(s).padStart(2, '0')}'`,
  },
  {
    // SQL Server's read-only is a transaction that is always rolled back,
    // so a plain DELETE "runs" and is undone (the count check below still
    // holds). What is refused outright is a batch that would end that
    // transaction itself and keep its changes.
    writeReadOnly: (engine, pool, t) =>
      sql(engine, pool, t.database, 'DELETE FROM contract_items; COMMIT'),
  },
);

/** Oracle has no sleep in a query: a cross join of the catalog outlasts any limit here. */
const ORACLE_SLOW =
  'SELECT COUNT(*) FROM all_objects a, all_objects b, all_objects c';

// Quoted lower-case names, so the catalog holds them as the suite spells them.
const oracleEntry = relational(
  'Oracle',
  packTarget(process.env.DB_TEST_ORACLE_URL, 'oracle'),
  () => new OracleEngine(testPackLoader),
  {
    schema: (t) => t.username.toUpperCase(),
    seed: [
      'DROP TABLE IF EXISTS "contract_items"',
      'CREATE TABLE "contract_items" ("id" NUMBER PRIMARY KEY, "label" VARCHAR2(50) NOT NULL)',
      `INSERT INTO "contract_items" SELECT level, 'item ' || level FROM dual CONNECT BY level <= ${FIXTURE_ITEMS}`,
      'COMMIT',
    ],
    sleep: () => ORACLE_SLOW,
  },
  {
    async query(engine, pool, t) {
      const r = await sql(
        engine,
        pool,
        t.database,
        'SELECT COUNT(*) FROM "contract_items"',
      );
      return Number(r.rows[0]?.[0]);
    },
    writeReadOnly: (engine, pool, t) =>
      sql(engine, pool, t.database, 'DELETE FROM "contract_items"'),
  },
);

const CASSANDRA_KEYSPACE = 'contract_ks';

const cassandraEntry = entry<DatabaseEngine>({
  name: 'Cassandra',
  target: packTarget(process.env.DB_TEST_CASSANDRA_URL, 'cassandra'),
  create: () => new CassandraEngine(testPackLoader),
  async seed(engine, pool, t) {
    const run = (cql: string, params: unknown[] = []) =>
      engine.query(pool, ctx, {
        database: t.database,
        sql: cql,
        params: params as never,
        readOnly: false,
        timeoutMs: 30_000,
        maxRows: 1,
        adHoc: false,
      });
    await run(
      `CREATE KEYSPACE IF NOT EXISTS ${CASSANDRA_KEYSPACE} WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}`,
    );
    await run(`DROP TABLE IF EXISTS ${CASSANDRA_KEYSPACE}.contract_items`);
    await run(
      `CREATE TABLE ${CASSANDRA_KEYSPACE}.contract_items (id int PRIMARY KEY, label text)`,
    );
    for (const id of ids())
      await run(
        `INSERT INTO ${CASSANDRA_KEYSPACE}.contract_items (id, label) VALUES (?, ?)`,
        [Number(id), `item ${id}`],
      );
  },
  async browse(engine, pool) {
    const tree = await engine.tree(pool, ctx, CASSANDRA_KEYSPACE);
    return tree.schemas.flatMap((s) => s.tables.map((table) => table.name));
  },
  fixture: 'contract_items',
  pageCap: RELATIONAL_PAGE,
  // Browse's own path for wide-column tables: rowsPage with the driver's page state.
  async readPage(engine, pool, _t, cursor) {
    const info = await engine.table(pool, ctx, {
      database: CASSANDRA_KEYSPACE,
      schema: CASSANDRA_KEYSPACE,
      table: 'contract_items',
    });
    if (!engine.rowsPage) throw new Error('Cassandra pages with rowsPage');
    const page = await engine.rowsPage(pool, ctx, info, {
      dir: 'asc',
      filters: [],
      cursor: cursor || undefined,
      limit: RELATIONAL_PAGE,
      timeoutMs: 10_000,
    });
    const id = page.columns.indexOf('id');
    return {
      items: page.rows.map((row) => String(row[id])),
      next: page.nextCursor,
    };
  },
  async query(engine, pool) {
    const r = await engine.query(pool, ctx, {
      database: '',
      sql: `SELECT COUNT(*) FROM ${CASSANDRA_KEYSPACE}.contract_items`,
      readOnly: true,
      timeoutMs: 10_000,
      maxRows: 1,
      adHoc: true,
    });
    return Number(r.rows[0]?.[0]);
  },
  expected: FIXTURE_ITEMS,
  writeReadOnly: (engine, pool) =>
    engine.query(pool, ctx, {
      database: '',
      sql: `DELETE FROM ${CASSANDRA_KEYSPACE}.contract_items WHERE id = 1`,
      readOnly: true,
      timeoutMs: 10_000,
      maxRows: 1,
      adHoc: true,
    }),
  slow: "Cassandra serves a read from one partition or a paged scan; nothing on demand outlasts a second, and the driver's read timeout is the limit.",
  cancel:
    "The driver can't stop a request it has sent (capabilities.cancel is false); the read timeout ends it.",
  errors: [
    {
      what: 'a port nothing listens on',
      target: { host: '127.0.0.1', port: 1 },
      kind: 'unreachable',
    },
  ],
});

// The same CQL protocol, adapter and driver pack. CI's database-engines-more
// job starts it with docker run: its image needs command-line flags.
const scyllaEntry: ContractEntry = {
  ...cassandraEntry,
  name: 'ScyllaDB',
  target: packTarget(process.env.DB_TEST_SCYLLA_URL, 'cassandra'),
};

const NEO4J_PAGE = 100;

function cypherRead(
  engine: GraphEngine,
  pool: unknown,
  database: string,
  query: string,
  readOnly = true,
  timeoutMs = 10_000,
) {
  return engine.cypher(pool, ctx, {
    database,
    query,
    readOnly,
    timeoutMs,
    maxRows: 10,
  });
}

const neo4jTarget = packTarget(process.env.DB_TEST_NEO4J_URL, 'neo4j');
const neo4jEntry = entry<GraphEngine>({
  name: 'Neo4j',
  target: neo4jTarget && {
    ...neo4jTarget,
    database: neo4jTarget.database || 'neo4j',
  },
  create: () => new Neo4jEngine(testPackLoader),
  async seed(engine, pool, t) {
    await cypherRead(
      engine,
      pool,
      t.database,
      'MATCH (n:ContractItem) DETACH DELETE n',
      false,
      30_000,
    );
    await cypherRead(
      engine,
      pool,
      t.database,
      `UNWIND range(1, ${FIXTURE_ITEMS}) AS i CREATE (:ContractItem {id: i, label: 'item ' + toString(i)})`,
      false,
      30_000,
    );
  },
  async browse(engine, pool, t) {
    const schema = await engine.schema(pool, ctx, t.database);
    return schema.labels.map((l) => l.name);
  },
  fixture: 'ContractItem',
  pageCap: NEO4J_PAGE,
  async readPage(engine, pool, t, cursor) {
    const skip = Number(cursor || 0);
    const page = await engine.items(pool, ctx, {
      database: t.database,
      kind: 'nodes',
      name: 'ContractItem',
      skip,
      limit: NEO4J_PAGE,
      timeoutMs: 10_000,
    });
    return {
      items: page.nodes.map((n) => String(n.properties.id)),
      next: page.hasMore ? String(skip + NEO4J_PAGE) : null,
    };
  },
  async query(engine, pool, t) {
    const r = await cypherRead(
      engine,
      pool,
      t.database,
      'MATCH (n:ContractItem) RETURN count(n)',
    );
    return Number(r.rows[0]?.[0]);
  },
  expected: FIXTURE_ITEMS,
  writeReadOnly: (engine, pool, t) =>
    cypherRead(
      engine,
      pool,
      t.database,
      'MATCH (n:ContractItem) DETACH DELETE n',
    ),
  slow: (engine, pool, t, timeoutMs) =>
    cypherRead(
      engine,
      pool,
      t.database,
      'UNWIND range(1, 2000000000) AS x WITH x WHERE x % 7 = 0 RETURN count(x)',
      true,
      timeoutMs,
    ),
  cancel:
    "The driver can't stop another session's transaction (capabilities.cancel is false); the transaction time limit ends it.",
  errors: [
    {
      what: 'a wrong password',
      target: { password: WRONG_PASSWORD },
      kind: 'wrong_password',
    },
    {
      what: 'a port nothing listens on',
      target: { host: '127.0.0.1', port: 1 },
      kind: 'unreachable',
    },
  ],
});

const PACK_ENTRIES = [
  mssqlEntry,
  oracleEntry,
  cassandraEntry,
  scyllaEntry,
  neo4jEntry,
];

// Before any engine connects: their drivers come from the packs.
beforeAll(async () => {
  if (PACK_ENTRIES.some((e) => e.target !== null)) await installTestPacks();
});
afterAll(removeTestPacks);

// ─── Tier C flavours (7.5), through their protocol's adapter ───────────────
//
// The same checks against CockroachDB, TimescaleDB, YugabyteDB, TiDB,
// Dragonfly, KeyDB and FerretDB (CI's database-flavours job).
// flavours.integration.spec.ts keeps what is particular to each: the
// flavour read from the version string, hidden schemas, plans, TiDB's own
// refusals under tidb_snapshot.

const PG_DIALECT = {
  schema: () => 'public',
  seed: [
    'DROP TABLE IF EXISTS contract_items',
    'CREATE TABLE contract_items (id int PRIMARY KEY, label text NOT NULL)',
    `INSERT INTO contract_items SELECT g, 'item ' || g FROM generate_series(1, ${FIXTURE_ITEMS}) g`,
  ],
  sleep: (s: number) => `SELECT pg_sleep(${s})`,
};

/** Engines CI runs without a password (CockroachDB --insecure, YugabyteDB, TiDB) let any password in. */
const UNREACHABLE_ONLY: ErrorCase[] = [
  {
    what: 'a port nothing listens on',
    target: { host: '127.0.0.1', port: 1 },
    kind: 'unreachable',
  },
];

/** TiDB has no MariaDB seq_ tables; a recursive CTE counts instead. */
const TIDB_SEED = [
  'DROP TABLE IF EXISTS contract_items',
  'CREATE TABLE contract_items (id int PRIMARY KEY, label varchar(50) NOT NULL)',
  `INSERT INTO contract_items WITH RECURSIVE seq (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ${FIXTURE_ITEMS}) SELECT n, CONCAT('item ', n) FROM seq`,
];

/** Past TiDB's one-second stale-read window (read-only reads a second ago), with room for clock steps. */
const TIDB_SETTLE_MS = 2_500;

/** Lua additions for Dragonfly's slow read: about two seconds on a CI runner (100 million took half a second there). */
const DRAGONFLY_LOOP = 400_000_000;

const FLAVOUR_ENTRIES: ContractEntry[] = [
  relational(
    'CockroachDB',
    targetFrom(process.env.DB_TEST_COCKROACH_URL, 'postgresql'),
    () => new PostgresqlEngine(),
    PG_DIALECT,
    { errors: UNREACHABLE_ONLY },
  ),
  relational(
    'TimescaleDB',
    targetFrom(process.env.DB_TEST_TIMESCALE_URL, 'postgresql'),
    () => new PostgresqlEngine(),
    PG_DIALECT,
  ),
  relational(
    'YugabyteDB',
    targetFrom(process.env.DB_TEST_YUGABYTE_URL, 'postgresql'),
    () => new PostgresqlEngine(),
    PG_DIALECT,
    { errors: UNREACHABLE_ONLY },
  ),
  relational(
    'TiDB',
    targetFrom(process.env.DB_TEST_TIDB_URL, 'mysql'),
    () => new MysqlEngine(),
    {
      schema: (t) => t.database,
      seed: TIDB_SEED,
      sleep: (s) => `SELECT SLEEP(${s})`,
    },
    {
      async seed(engine, pool, t) {
        for (const statement of TIDB_SEED)
          await sql(engine, pool, t.database, statement, false);
        // Every read-only read is a stale read: wait until the fixture is in it.
        await sleep(TIDB_SETTLE_MS);
      },
      errors: UNREACHABLE_ONLY,
    },
  ),
  {
    ...redisLike(
      'Dragonfly',
      targetFrom(process.env.DB_TEST_DRAGONFLY_URL, 'redis'),
      () => new RedisEngine(),
    ),
    // Dragonfly freezes TIME for the length of a script, so Redis's
    // two-second loop would never end and hold the server. A counted loop
    // instead: seconds of Lua, over the 1 s limit, that always ends.
    slow: (engine, pool, _t, timeoutMs) =>
      kvCommand(
        engine as KeyValueEngine,
        pool,
        ['EVAL', `local x = 0 for i = 1, ${DRAGONFLY_LOOP} do x = x + i end return 1`, '0'],
        false,
        timeoutMs,
      ),
  },
  redisLike(
    'KeyDB',
    targetFrom(process.env.DB_TEST_KEYDB_URL, 'redis'),
    () => new RedisEngine(),
  ),
  {
    ...mongoEntry,
    name: 'FerretDB',
    target: targetFrom(process.env.DB_TEST_FERRETDB_URL, 'mongodb'),
    slow: 'FerretDB has no $where (no server-side JavaScript), so nothing on demand outlasts a second; maxTimeMS is the limit.',
    cancel:
      'FerretDB has no currentOp or killOp: Activity says so and offers no Cancel (flavours.integration.spec.ts).',
  },
];

// ─── The engines ───────────────

/** Every adapter's way through the contract. Add an engine here. */
const CONTRACT_ENGINES: ContractEntry[] = [
  relational(
    'PostgreSQL',
    targetFrom(process.env.DB_TEST_PG_URL, 'postgresql'),
    () => new PostgresqlEngine(),
    PG_DIALECT,
  ),
  relational(
    'MariaDB',
    targetFrom(process.env.DB_TEST_MYSQL_URL, 'mariadb'),
    () => new MariadbEngine(),
    {
      schema: (t) => t.database,
      seed: [
        'DROP TABLE IF EXISTS contract_items',
        'CREATE TABLE contract_items (id int PRIMARY KEY, label varchar(50) NOT NULL)',
        `INSERT INTO contract_items SELECT seq, CONCAT('item ', seq) FROM seq_1_to_${FIXTURE_ITEMS}`,
      ],
      sleep: (s) => `SELECT SLEEP(${s})`,
    },
  ),
  sqliteEntry,
  redisLike(
    'Redis',
    targetFrom(process.env.DB_TEST_REDIS_URL, 'redis'),
    () => new RedisEngine(),
  ),
  redisLike(
    'Valkey',
    targetFrom(process.env.DB_TEST_VALKEY_URL, 'valkey'),
    () => new ValkeyEngine(),
  ),
  mongoEntry,
  memcachedEntry,
  clickhouseEntry,
  searchEntry(
    'Elasticsearch',
    targetFrom(process.env.DB_TEST_ELASTIC_URL, 'elasticsearch'),
    () => new ElasticsearchEngine(),
  ),
  searchEntry(
    'OpenSearch',
    targetFrom(process.env.DB_TEST_OPENSEARCH_URL, 'opensearch'),
    () => new OpensearchEngine(),
  ),
  couchEntry,
  influxEntry,
  ...PACK_ENTRIES,
  ...FLAVOUR_ENTRIES,
];

for (const c of CONTRACT_ENGINES) {
  const target = c.target;
  (target ? describe : describe.skip)(`${c.name}: adapter contract`, () => {
    const engine = c.create();
    const t = target as ConnectionTarget;
    const opened: unknown[] = [];
    const openPool = async (over: Partial<ConnectionTarget> = {}) => {
      const pool = await engine.open({ ...t, ...over });
      opened.push(pool);
      return pool;
    };
    let pool: unknown;

    beforeAll(async () => {
      pool = await openPool();
      await c.seed(engine, pool, t);
    });
    afterAll(async () => {
      for (const p of opened) await engine.close(p).catch(() => undefined);
    });

    it('connects and reports a version', async () => {
      await expect(engine.version(pool, ctx)).resolves.toMatch(/\d/);
    });

    it('browses to the fixture', async () => {
      expect(await c.browse(engine, pool, t)).toContain(c.fixture);
    });

    it('pages through every item, a capped page at a time', async () => {
      const seen: string[] = [];
      let cursor = '';
      for (let i = 0; i < MAX_PAGES; i += 1) {
        const page = await c.readPage(engine, pool, t, cursor);
        if (page.unsupported) {
          // An engine that can't list may say why instead: never a silent empty page.
          expect(page.unsupported.length).toBeGreaterThan(0);
          return;
        }
        expect(page.items.length).toBeLessThanOrEqual(c.pageCap);
        seen.push(...page.items);
        if (page.next === null) break;
        cursor = page.next;
      }
      const unique = new Set(seen);
      if (!c.mayRepeat) expect(seen).toHaveLength(unique.size);
      expect([...unique].sort()).toEqual(ids().sort());
    });

    it('answers a read with what the fixture holds', async () => {
      await expect(c.query(engine, pool, t)).resolves.toEqual(c.expected);
    });

    const writeReadOnly = c.writeReadOnly;
    (typeof writeReadOnly === 'function' ? it : it.skip)(
      typeof writeReadOnly === 'function'
        ? 'refuses a change on a read-only path, and changes nothing'
        : `has no write on its read path: ${writeReadOnly}`,
      async () => {
        if (typeof writeReadOnly !== 'function') return;
        const error = await writeReadOnly(engine, pool, t).then(
          () => new Error('the change was allowed'),
          (e: unknown) => e,
        );
        const mapped = toDatabaseError(error, []);
        // Kind and message as one string, so a failure prints what happened:
        // the engine's own refusal text, or "the change was allowed".
        expect(`${mapped.kind}: ${mapped.message}`).toMatch(/^read_only: /);
        await expect(c.query(engine, pool, t)).resolves.toEqual(c.expected);
      },
    );

    const slow = c.slow;
    (typeof slow === 'function' ? it : it.skip)(
      typeof slow === 'function'
        ? 'stops a runaway read at its time limit'
        : `has no runaway read to stop: ${slow}`,
      async () => {
        if (typeof slow !== 'function') return;
        const own = await openPool();
        const started = Date.now();
        const outcome = await slow(engine, own, t, SLOW_LIMIT_MS).then(
          () => null,
          (e: unknown) => e,
        );
        expect(Date.now() - started).toBeLessThan(SLOW_BOUND_MS);
        // MySQL's SLEEP answers 1 when it's interrupted instead of failing.
        if (outcome !== null)
          expect(['timeout', 'cancelled']).toContain(
            toDatabaseError(outcome, []).kind,
          );
      },
    );

    const cancel = c.cancel;
    (typeof cancel === 'function' ? it : it.skip)(
      typeof cancel === 'function'
        ? 'cancels a running operation from another session'
        : `has nothing to cancel: ${cancel}`,
      async () => {
        if (typeof cancel !== 'function') return;
        const started = Date.now();
        await cancel(engine, pool, t, () => openPool());
        expect(Date.now() - started).toBeLessThan(CANCEL_BOUND_MS);
      },
    );

    it.each(c.errors.map((e) => [e.what, e] as const))(
      'maps %s to a plain code, without the password',
      async (_what, e) => {
        const error = await openPool(e.target)
          .then((p) => engine.version(p, ctx))
          .then(
            () => new Error('it connected'),
            (err: unknown) => err,
          );
        const mapped = toDatabaseError(error, [WRONG_PASSWORD]);
        expect(mapped.kind).toBe(e.kind);
        expect(mapped.message).not.toContain(WRONG_PASSWORD);
      },
    );
  });
}
