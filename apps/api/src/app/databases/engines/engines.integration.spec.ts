import { buildRowChange } from '../domain/row-change';
import type { ConnectionTarget, DatabaseEngine } from './database-engine';
import { ChangeGuardError } from './data-change';
import { MariadbEngine } from './mysql.engine';
import { PostgresqlEngine } from './postgresql.engine';

/**
 * The adapters against real engines. Runs only where a database is given
 * (CI's database-engines job starts PostgreSQL and MariaDB in containers):
 *   DB_TEST_PG_URL=postgres://u:p@127.0.0.1:5432/db
 *   DB_TEST_MYSQL_URL=mysql://u:p@127.0.0.1:3306/db
 */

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
    authSource: '',
  };
}

const ctx = { ticket: '' };

// Containers on a busy CI runner can be slow to answer the first connection.
jest.setTimeout(60_000);

interface Case {
  name: string;
  url: string | undefined;
  engine: () => DatabaseEngine;
  kind: 'postgresql' | 'mariadb';
  schema: (target: ConnectionTarget) => string;
  setup: string[];
}

const cases: Case[] = [
  {
    name: 'PostgreSQL',
    url: process.env.DB_TEST_PG_URL,
    engine: () => new PostgresqlEngine(),
    kind: 'postgresql',
    schema: () => 'public',
    setup: [
      'DROP TABLE IF EXISTS panel_orders',
      'DROP TABLE IF EXISTS panel_users',
      'CREATE TABLE panel_users (id serial PRIMARY KEY, email text NOT NULL)',
      'CREATE TABLE panel_orders (id serial PRIMARY KEY, user_id int REFERENCES panel_users(id), total numeric(10,2))',
      "INSERT INTO panel_users (email) SELECT 'user' || g || '@example.com' FROM generate_series(1, 30) g",
    ],
  },
  {
    name: 'MariaDB',
    url: process.env.DB_TEST_MYSQL_URL,
    engine: () => new MariadbEngine(),
    kind: 'mariadb',
    schema: (target) => target.database,
    setup: [
      'DROP TABLE IF EXISTS panel_orders',
      'DROP TABLE IF EXISTS panel_users',
      'CREATE TABLE panel_users (id int AUTO_INCREMENT PRIMARY KEY, email varchar(200) NOT NULL)',
      'CREATE TABLE panel_orders (id int AUTO_INCREMENT PRIMARY KEY, user_id int, total decimal(10,2), FOREIGN KEY (user_id) REFERENCES panel_users(id))',
      "INSERT INTO panel_users (email) SELECT CONCAT('user', seq, '@example.com') FROM seq_1_to_30",
    ],
  },
];

for (const c of cases) {
  const run = c.url ? describe : describe.skip;
  run(`${c.name} adapter (real engine)`, () => {
    const engine = c.engine();
    const target = targetFrom(c.url ?? 'postgres://x@127.0.0.1:1/x', c.kind);
    let pool: unknown;

    beforeAll(async () => {
      pool = await engine.open(target);
      for (const sql of c.setup) {
        await engine.query(pool, ctx, {
          database: target.database,
          sql,
          readOnly: false,
          timeoutMs: 10_000,
          maxRows: 1,
          adHoc: false,
        });
      }
    });
    afterAll(() => engine.close(pool));

    it('reports a version', async () => {
      await expect(engine.version(pool, ctx)).resolves.toMatch(/\d/);
    });

    it('lists the tables and their structure', async () => {
      const tree = await engine.tree(pool, ctx, target.database);
      const names = tree.schemas.flatMap((s) => s.tables.map((t) => t.name));
      expect(names).toEqual(
        expect.arrayContaining(['panel_users', 'panel_orders']),
      );
      const info = await engine.table(pool, ctx, {
        database: target.database,
        schema: c.schema(target),
        table: 'panel_orders',
      });
      expect(info.primaryKey).toEqual(['id']);
      expect(info.foreignKeys[0]).toMatchObject({
        columns: ['user_id'],
        refTable: 'panel_users',
        refColumns: ['id'],
      });
      expect(info.ddl).toMatch(/CREATE TABLE/i);
    });

    it('caps rows and says there are more', async () => {
      const result = await engine.query(pool, ctx, {
        database: target.database,
        sql: 'SELECT id, email FROM panel_users ORDER BY id',
        readOnly: true,
        timeoutMs: 10_000,
        maxRows: 10,
        adHoc: true,
      });
      expect(result.rows).toHaveLength(10);
      expect(result.hasMore).toBe(true);
      expect(result.columns).toEqual(['id', 'email']);
    });

    it('refuses a change on a read-only query', async () => {
      await expect(
        engine.query(pool, ctx, {
          database: target.database,
          sql: 'DELETE FROM panel_users',
          readOnly: true,
          timeoutMs: 10_000,
          maxRows: 1,
          adHoc: true,
        }),
      ).rejects.toMatchObject(
        c.kind === 'postgresql' ? { code: '25006' } : { errno: 1792 },
      );
    });

    it('refuses several statements at once', async () => {
      await expect(
        engine.query(pool, ctx, {
          database: target.database,
          sql: 'COMMIT; DELETE FROM panel_users',
          readOnly: true,
          timeoutMs: 10_000,
          maxRows: 1,
          adHoc: true,
        }),
      ).rejects.toBeDefined();
      const count = await engine.query(pool, ctx, {
        database: target.database,
        sql: 'SELECT COUNT(*) FROM panel_users',
        readOnly: true,
        timeoutMs: 10_000,
        maxRows: 1,
        adHoc: true,
      });
      expect(Number(count.rows[0]?.[0])).toBe(30);
    });

    it('stops a query at its time limit', async () => {
      const sleep =
        c.kind === 'postgresql' ? 'SELECT pg_sleep(5)' : 'SELECT SLEEP(5)';
      const started = Date.now();
      const outcome = await engine
        .query(pool, ctx, {
          database: target.database,
          sql: sleep,
          readOnly: true,
          timeoutMs: 1_000,
          maxRows: 1,
          adHoc: true,
        })
        .then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        );
      expect(Date.now() - started).toBeLessThan(4_500);
      // MySQL's SLEEP returns 1 when interrupted instead of failing.
      if ('result' in outcome)
        expect(Number(outcome.result.rows[0]?.[0])).toBe(1);
    });

    it('applies a built change and rolls back one that touches too many rows', async () => {
      const count = async (where: string) =>
        Number(
          (
            await engine.query(pool, ctx, {
              database: target.database,
              sql: `SELECT COUNT(*) FROM panel_users WHERE ${where}`,
              readOnly: true,
              timeoutMs: 10_000,
              maxRows: 1,
              adHoc: true,
            })
          ).rows[0]?.[0],
        );
      const ref = {
        database: target.database,
        schema: c.schema(target),
        table: 'panel_users',
      };
      const info = await engine.table(pool, ctx, ref);
      const built = buildRowChange(engine.dialect, c.kind, info, {
        kind: 'row.update',
        target: ref,
        key: { id: 3 },
        set: { email: "o'brien@example.com" },
      });
      const result = await engine.query(pool, ctx, {
        database: target.database,
        sql: built.sql,
        params: built.params,
        readOnly: false,
        maxRowsAffected: built.expected,
        timeoutMs: 10_000,
        maxRows: 1,
        adHoc: false,
      });
      expect(result.rowsAffected).toBe(1);
      expect(await count("email = 'o''brien@example.com'")).toBe(1);

      // Pretend the key wasn't unique: an UPDATE of 30 rows expecting 1.
      await expect(
        engine.query(pool, ctx, {
          database: target.database,
          sql: "UPDATE panel_users SET email = 'same@example.com'",
          readOnly: false,
          maxRowsAffected: 1,
          timeoutMs: 10_000,
          maxRows: 1,
          adHoc: false,
        }),
      ).rejects.toBeInstanceOf(ChangeGuardError);
      expect(await count("email = 'same@example.com'")).toBe(0);
    });

    it('explains a query without running it', async () => {
      const plan = await engine.explain(pool, ctx, {
        database: target.database,
        sql: 'SELECT * FROM panel_users WHERE id = 3',
        timeoutMs: 10_000,
      });
      expect(plan.length).toBeGreaterThan(0);
    });

    it('reports its health', async () => {
      const overview = await engine.overview?.(pool, ctx);
      expect(overview?.version).toMatch(/\d/);
      expect(overview?.connections?.used).toBeGreaterThan(0);
      expect(overview?.databases.map((d) => d.name)).toContain(target.database);
      expect(overview?.replication.role).not.toBe('primary');
    });

    it('lists a running query and stops it', async () => {
      const sleep =
        c.kind === 'postgresql' ? 'SELECT pg_sleep(20)' : 'SELECT SLEEP(20)';
      const started = Date.now();
      const running = engine.query(pool, ctx, {
        database: target.database,
        sql: sleep,
        readOnly: true,
        timeoutMs: 30_000,
        maxRows: 1,
        adHoc: true,
      }).catch(() => undefined);
      let found: string | undefined;
      for (let i = 0; i < 20 && !found; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const activity = await engine.activity?.(pool, ctx);
        found = activity?.running.find((q) => /sleep/i.test(q.query))?.id;
      }
      expect(found).toBeDefined();
      await expect(
        engine.endQuery?.(pool, ctx, found ?? '0', 'cancel'),
      ).resolves.toBe(true);
      await running;
      expect(Date.now() - started).toBeLessThan(15_000);
    });

    it("lists accounts, or says why it can't", async () => {
      const users = await engine.users?.(pool, ctx);
      expect(users).toBeDefined();
      if (users && users.users.length === 0) expect(users.notes.length).toBeGreaterThan(0);
      else expect(users?.users.map((u) => u.name)).toContain(target.username);
    });
  });
}
