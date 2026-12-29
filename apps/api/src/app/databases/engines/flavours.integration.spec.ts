import type { FlavourId } from '../domain/flavour';
import type { ConnectionTarget, DatabaseEngine } from './database-engine';
import { MongodbEngine } from './mongodb.engine';
import { MysqlEngine } from './mysql.engine';
import { PostgresqlEngine } from './postgresql.engine';
import { RedisEngine } from './redis.engine';

/**
 * Tier C engines (PLAN.md 5.9.1) through their protocol's adapter, against
 * the real thing: the flavour is read from the version string, and each
 * quirk the flavour covers works or is hidden with its reason. Each case
 * runs only when its URL is set; CI's database-flavours job sets them:
 *   DB_TEST_COCKROACH_URL=postgres://root@127.0.0.1:26257/defaultdb
 *   DB_TEST_TIMESCALE_URL=postgres://u:p@127.0.0.1:5433/panel_test
 *   DB_TEST_YUGABYTE_URL=postgres://yugabyte@127.0.0.1:5434/yugabyte
 *   DB_TEST_TIDB_URL=mysql://root@127.0.0.1:4000/test
 *   DB_TEST_DRAGONFLY_URL=redis://127.0.0.1:6381
 *   DB_TEST_KEYDB_URL=redis://127.0.0.1:6382
 *   DB_TEST_FERRETDB_URL=mongodb://u:p@127.0.0.1:27018/panel_test?authSource=admin
 *
 * The eight checks every adapter passes run on each of these too, from
 * their entries in engine-contract.integration.spec.ts (FLAVOUR_ENTRIES);
 * this file keeps what is particular to a flavour.
 */

// Distributed engines answer their first statements slowly on a CI runner.
jest.setTimeout(120_000);

const ctx = { ticket: '' };
/** Past TiDB's one-second stale-read window, with room for clock steps. */
const TIDB_SETTLE_MS = 2_500;

function targetFrom(
  url: string,
  engine: ConnectionTarget['engine'],
): ConnectionTarget {
  const parsed = new URL(url);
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

interface RelationalCase {
  name: string;
  url: string | undefined;
  engine: () => DatabaseEngine;
  kind: 'postgresql' | 'mysql';
  flavour: FlavourId;
  schema: (target: ConnectionTarget) => string;
  setup: string[];
}

const PG_TABLE = [
  'DROP TABLE IF EXISTS panel_flavour',
  'CREATE TABLE panel_flavour (id int PRIMARY KEY, name text NOT NULL)',
  "INSERT INTO panel_flavour (id, name) VALUES (1, 'one'), (2, 'two'), (3, 'three')",
];

const relational: RelationalCase[] = [
  {
    name: 'CockroachDB',
    url: process.env.DB_TEST_COCKROACH_URL,
    engine: () => new PostgresqlEngine(),
    kind: 'postgresql',
    flavour: 'cockroachdb',
    schema: () => 'public',
    setup: PG_TABLE,
  },
  {
    name: 'TimescaleDB',
    url: process.env.DB_TEST_TIMESCALE_URL,
    engine: () => new PostgresqlEngine(),
    kind: 'postgresql',
    flavour: 'timescaledb',
    schema: () => 'public',
    setup: [
      'CREATE EXTENSION IF NOT EXISTS timescaledb',
      ...PG_TABLE,
      'DROP TABLE IF EXISTS panel_metrics',
      'CREATE TABLE panel_metrics (time timestamptz NOT NULL, v double precision)',
      "SELECT create_hypertable('panel_metrics', 'time')",
      "INSERT INTO panel_metrics SELECT now() - g * interval '1 hour', g FROM generate_series(1, 200) g",
      'ANALYZE panel_metrics',
    ],
  },
  {
    name: 'YugabyteDB',
    url: process.env.DB_TEST_YUGABYTE_URL,
    engine: () => new PostgresqlEngine(),
    kind: 'postgresql',
    flavour: 'yugabytedb',
    schema: () => 'public',
    setup: PG_TABLE,
  },
  {
    name: 'TiDB',
    url: process.env.DB_TEST_TIDB_URL,
    engine: () => new MysqlEngine(),
    kind: 'mysql',
    flavour: 'tidb',
    schema: (target) => target.database,
    setup: [
      'DROP TABLE IF EXISTS panel_flavour',
      'CREATE TABLE panel_flavour (id int PRIMARY KEY, name varchar(100) NOT NULL)',
      "INSERT INTO panel_flavour (id, name) VALUES (1, 'one'), (2, 'two'), (3, 'three')",
    ],
  },
];

for (const c of relational) {
  (c.url ? describe : describe.skip)(`${c.name} (Tier C, real engine)`, () => {
    const engine = c.engine();
    const target = targetFrom(c.url ?? 'postgres://x@127.0.0.1:1/x', c.kind);
    let pool: unknown;
    const run = (sql: string, readOnly: boolean) =>
      engine.query(pool, ctx, {
        database: target.database,
        sql,
        readOnly,
        timeoutMs: 30_000,
        maxRows: 100,
        adHoc: true,
      });

    beforeAll(async () => {
      pool = await engine.open(target);
      await run('DROP TABLE IF EXISTS panel_flavour_sneaky', false);
      for (const sql of c.setup) await run(sql, false);
      // TiDB reads read-only as of a second ago (a stale read): a table made
      // just now is not there yet, so wait past that window.
      if (c.flavour === 'tidb')
        await new Promise((resolve) => setTimeout(resolve, TIDB_SETTLE_MS));
    });
    afterAll(() => engine.close(pool));

    it(`is read as ${c.flavour} from its version string`, async () => {
      const flavour = await engine.flavour?.(pool, ctx);
      expect(flavour).toMatchObject({ id: c.flavour, compatible: true });
      await expect(engine.version(pool, ctx)).resolves.toMatch(/\d/);
    });

    it('lists its tables, hiding its own schemas, and their structure', async () => {
      const tree = await engine.tree(pool, ctx, target.database);
      const schemas = tree.schemas.map((s) => s.name);
      expect(schemas).not.toContain('crdb_internal');
      expect(schemas).not.toContain('_timescaledb_internal');
      const tables = tree.schemas.flatMap((s) => s.tables.map((t) => t.name));
      expect(tables).toContain('panel_flavour');
      if (c.flavour === 'timescaledb') {
        const metrics = tree.schemas
          .flatMap((s) => s.tables)
          .find((t) => t.name === 'panel_metrics');
        // The parent holds no rows; approximate_row_count counts the chunks.
        expect(metrics?.estimatedRows).toBeGreaterThan(0);
      }
      const info = await engine.table(pool, ctx, {
        database: target.database,
        schema: c.schema(target),
        table: 'panel_flavour',
      });
      expect(info.columns.map((col) => col.name)).toEqual(['id', 'name']);
      expect(info.primaryKey).toEqual(['id']);
      expect(info.ddl).toMatch(/CREATE TABLE/i);
    });

    it('reads read-only, and the engine itself refuses a write there', async () => {
      const result = await run(
        'SELECT id, name FROM panel_flavour ORDER BY id',
        true,
      );
      expect(result.rows).toHaveLength(3);
      await expect(
        run("INSERT INTO panel_flavour (id, name) VALUES (9, 'nine')", true),
      ).rejects.toThrow();
      await expect(
        run('CREATE TABLE panel_flavour_sneaky (id int)', true),
      ).rejects.toThrow();
      const after = await run('SELECT count(*) FROM panel_flavour', false);
      expect(Number(after.rows[0]?.[0])).toBe(3);
      // DDL must not have committed its way out of read-only (CockroachDB's
      // autocommit_before_ddl, MySQL-family implicit commits).
      const sneaky = await run(
        "SELECT count(*) FROM information_schema.tables WHERE table_name = 'panel_flavour_sneaky'",
        false,
      );
      expect(Number(sneaky.rows[0]?.[0])).toBe(0);
    });

    if (c.flavour === 'tidb') {
      // The panel refuses non-reading statements before they reach TiDB;
      // this checks the boundary under that: TiDB itself refusing writes
      // and DDL under tidb_snapshot, as the adapter runs read-only.
      it('is refused writes and DDL by TiDB itself under tidb_snapshot', async () => {
        const mysql = await import('mysql2/promise');
        const conn = await mysql.createConnection(c.url ?? '');
        try {
          await conn.query(
            "SET @@tidb_snapshot = DATE_FORMAT(NOW(6) - INTERVAL 1 SECOND, '%Y-%m-%d %H:%i:%s.%f')",
          );
          await expect(
            conn.query("INSERT INTO panel_flavour (id, name) VALUES (8, 'x')"),
          ).rejects.toThrow(/tidb_snapshot/);
          await expect(
            conn.query('CREATE TABLE panel_flavour_sneaky (id int)'),
          ).rejects.toThrow(/tidb_snapshot/);
          await expect(
            conn.query('WITH x AS (SELECT 1) DELETE FROM panel_flavour'),
          ).rejects.toThrow();
          await conn.query("SET @@tidb_snapshot = ''");
          const [tables] = await conn.query(
            "SELECT count(*) AS n FROM information_schema.tables WHERE table_name = 'panel_flavour_sneaky'",
          );
          expect(Number((tables as Array<{ n: unknown }>)[0]?.n)).toBe(0);
          const [count] = await conn.query(
            'SELECT count(*) AS n FROM panel_flavour',
          );
          expect(Number((count as Array<{ n: unknown }>)[0]?.n)).toBe(3);
        } finally {
          await conn.end();
        }
      });
    }

    it('explains a query as a tree', async () => {
      const plan = await engine.explain(pool, ctx, {
        database: target.database,
        sql: 'SELECT name FROM panel_flavour WHERE id > 1',
        timeoutMs: 30_000,
      });
      expect(plan.length).toBeGreaterThan(0);
      expect(plan[0]?.label).not.toBe('');
    });

    it('fills Overview and Activity, or says why a part is missing', async () => {
      const flavour = await engine.flavour?.(pool, ctx);
      const overview = await engine.overview?.(pool, ctx);
      expect(overview?.version).toMatch(new RegExp(flavour?.name ?? 'x'));
      if (flavour?.unsupported.replication)
        expect(overview?.replication.detail).toBe(
          flavour.unsupported.replication,
        );
      const activity = await engine.activity?.(pool, ctx);
      expect(Array.isArray(activity?.running)).toBe(true);
      if (!activity?.slow.available)
        expect(activity?.slow.howToEnable).not.toBe('');
    });
  });
}

const keyValue: Array<{
  name: string;
  url: string | undefined;
  flavour: FlavourId;
}> = [
  {
    name: 'Dragonfly',
    url: process.env.DB_TEST_DRAGONFLY_URL,
    flavour: 'dragonfly',
  },
  { name: 'KeyDB', url: process.env.DB_TEST_KEYDB_URL, flavour: 'keydb' },
];

for (const c of keyValue) {
  (c.url ? describe : describe.skip)(`${c.name} (Tier C, real engine)`, () => {
    const engine = new RedisEngine();
    let pool: Awaited<ReturnType<RedisEngine['open']>>;
    const run = (args: string[], readOnly = false) =>
      engine.command(pool, ctx, {
        database: 2,
        args,
        readOnly,
        timeoutMs: 5000,
      });

    beforeAll(async () => {
      pool = await engine.open({
        ...targetFrom(c.url ?? 'redis://127.0.0.1:1', 'redis'),
        database: '2',
      });
      await run(['SET', 'panel:flavour', 'yes']);
    });
    afterAll(() => engine.close(pool));

    it(`is read as ${c.flavour} from INFO`, async () => {
      await expect(engine.flavour(pool)).resolves.toMatchObject({
        id: c.flavour,
        compatible: true,
      });
    });

    it('lists its databases, finds keys with SCAN and gates writes', async () => {
      const databases = await engine.databases(pool);
      expect(databases.length).toBeGreaterThan(2);
      const page = await engine.scan(pool, ctx, {
        database: 2,
        pattern: 'panel:*',
        type: '',
        cursor: '',
      });
      expect(page.keys.map((k) => k.name)).toContain('panel:flavour');
      await expect(run(['GET', 'panel:flavour'], true)).resolves.toBe('yes');
      await expect(run(['SET', 'panel:flavour', 'no'], true)).rejects.toThrow(
        /read-only/,
      );
    });
  });
}

(process.env.DB_TEST_FERRETDB_URL ? describe : describe.skip)(
  'FerretDB (Tier C, real engine)',
  () => {
    const engine = new MongodbEngine();
    let pool: Awaited<ReturnType<MongodbEngine['open']>>;

    beforeAll(async () => {
      pool = await engine.open(
        targetFrom(process.env.DB_TEST_FERRETDB_URL ?? '', 'mongodb'),
      );
      const items = pool.client.db('panel_test').collection('items');
      await items.deleteMany({});
      await items.insertMany([{ n: 1 }, { n: 2 }, { n: 3 }]);
    });
    afterAll(() => engine.close(pool));

    it('is read as FerretDB from buildInfo, with what it lacks said', async () => {
      const flavour = await engine.flavour(pool);
      expect(flavour).toMatchObject({ id: 'ferretdb', compatible: true });
      expect(flavour.unsupported.activity).toMatch(/currentOp/);
    });

    it('lists collections and pages documents', async () => {
      const tree = await engine.tree(pool, ctx, 'panel_test');
      expect(tree.databases).toContain('panel_test');
      expect(tree.collections.map((c) => c.name)).toContain('items');
      const page = await engine.find(pool, ctx, {
        ref: { database: 'panel_test', collection: 'items' },
        filter: '{"n": {"$gte": 2}}',
        sort: '',
        projection: '',
        cursor: '',
        limit: 10,
        timeoutMs: 5000,
      });
      expect(page.documents).toHaveLength(2);
    });

    it('fills Overview with its databases', async () => {
      const overview = await engine.overview(pool);
      expect(overview.databases.map((d) => d.name)).toContain('panel_test');
    });

    it('says why Activity is empty, and refuses to end an operation', async () => {
      const activity = await engine.activity(pool);
      expect(activity.running).toEqual([]);
      expect(activity.notes.join(' ')).toMatch(/currentOp/);
      await expect(engine.endQuery(pool, ctx, '1', 'cancel')).rejects.toThrow(
        /killOp/,
      );
    });
  },
);
