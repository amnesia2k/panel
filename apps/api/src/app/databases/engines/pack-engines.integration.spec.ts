import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PanelConfig } from '../../../config/panel-config.validation';
import { toDatabaseError } from '../domain/database-error';
import type { DriverPackName, PacksManifest } from '../domain/driver-packs';
import { DirectoryDriverPackSource } from '../providers/driver-pack-source.provider';
import { DriverPacksService } from '../services/driver-packs.service';
import { CassandraEngine } from './cassandra.engine';
import type {
  ConnectionTarget,
  DatabaseEngine,
  QueryRequest,
} from './database-engine';
import { MssqlEngine } from './mssql.engine';
import { Neo4jEngine } from './neo4j.engine';
import { OracleEngine } from './oracle.engine';

/**
 * The driver-pack engines against real databases, with each driver loaded
 * the way a server loads it: from a pack built by
 * installer/release/build-driver-packs.mjs, checked against a signed
 * SHA256SUMS (here signed with a key made for the run) and unpacked by
 * DriverPacksService. CI's database-engines job sets:
 *   DB_TEST_DRIVER_PACKS=<folder with the packs and driver-packs.json>
 *   DB_TEST_MSSQL_URL=sqlserver://sa:pw@127.0.0.1:1433/master
 *   DB_TEST_ORACLE_URL=oracle://panel:pw@127.0.0.1:1521/FREEPDB1
 *   DB_TEST_CASSANDRA_URL=cassandra://127.0.0.1:9042
 *   DB_TEST_NEO4J_URL=bolt://neo4j:pw@127.0.0.1:7687/neo4j
 */

const PACKS_DIR = process.env.DB_TEST_DRIVER_PACKS;
const ctx = { ticket: '' };

// Containers on a busy CI runner can be slow to answer the first connection.
jest.setTimeout(120_000);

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
    database: decodeURIComponent(parsed.pathname.slice(1)),
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    tlsMode: 'disable',
    caCert: '',
    sqlitePath: '',
    authSource: '',
  };
}

let work: string | undefined;
let packs: Promise<DriverPacksService> | undefined;

/** Publishes the built packs as a release signed with a fresh key, then installs them. */
function installedPacks(): Promise<DriverPacksService> {
  packs ??= (async () => {
    if (!PACKS_DIR) throw new Error('DB_TEST_DRIVER_PACKS is not set');
    work = mkdtempSync(join(tmpdir(), 'panel-pack-engines-'));
    const release = join(work, 'release');
    mkdirSync(release);
    const manifest = JSON.parse(
      readFileSync(join(PACKS_DIR, 'driver-packs.json'), 'utf8'),
    ) as PacksManifest;
    const files = ['driver-packs.json', ...manifest.packs.map((p) => p.file)];
    const lines = files.map((file) => {
      copyFileSync(join(PACKS_DIR, file), join(release, file));
      const sha = createHash('sha256')
        .update(readFileSync(join(release, file)))
        .digest('hex');
      return `${sha}  ${file}`;
    });
    const sums = Buffer.from(`${lines.join('\n')}\n`);
    const keys = generateKeyPairSync('ed25519');
    writeFileSync(join(release, 'SHA256SUMS'), sums);
    writeFileSync(
      join(release, 'SHA256SUMS.sig'),
      sign(null, sums, keys.privateKey),
    );
    const config = {
      storage: { data_dir: work, driver_packs_dir: join(work, 'packs') },
      updates: { check: false },
    } as unknown as PanelConfig;
    const service = new DriverPacksService(
      config,
      new DirectoryDriverPackSource(release),
      {
        version: manifest.panelVersion,
        publicKeyPem: keys.publicKey
          .export({ type: 'spki', format: 'pem' })
          .toString(),
      },
    );
    for (const pack of manifest.packs) await service.install(pack.name);
    return service;
  })();
  return packs;
}

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

const read = (
  sql: string,
  extra: Partial<QueryRequest> = {},
): QueryRequest => ({
  database: '',
  sql,
  readOnly: true,
  timeoutMs: 10_000,
  maxRows: 10,
  adHoc: true,
  ...extra,
});
const write = (sql: string, database = ''): QueryRequest => ({
  database,
  sql,
  readOnly: false,
  timeoutMs: 30_000,
  maxRows: 1,
  adHoc: false,
});

/** The errors a wrong password must map to, on engines whose image has a login. */
async function expectWrongPassword<P>(
  open: () => Promise<P>,
  probe: (pool: P) => Promise<unknown>,
) {
  const outcome = await open()
    .then(probe)
    .then(
      () => null,
      (error: unknown) => error,
    );
  expect(toDatabaseError(outcome, []).kind).toBe('wrong_password');
}

interface RelationalCase {
  name: string;
  url: string | undefined;
  kind: ConnectionTarget['engine'];
  pack: DriverPackName;
  engine: (packs: DriverPacksService) => DatabaseEngine;
  /** Runs once, on a pool opened on the target as given. */
  setup: string[];
  /** The database to browse after setup ('' keeps the target's). */
  database: string;
  schema: string;
  sleep: string;
  countSql: string;
}

const relational: RelationalCase[] = [
  {
    name: 'SQL Server 2022',
    url: process.env.DB_TEST_MSSQL_URL,
    kind: 'mssql',
    pack: 'sqlserver',
    engine: (p) => new MssqlEngine(p),
    setup: [
      "IF DB_ID('panel_test') IS NULL CREATE DATABASE panel_test",
      'USE panel_test; DROP TABLE IF EXISTS dbo.panel_users; CREATE TABLE dbo.panel_users (id int PRIMARY KEY, email nvarchar(200) NOT NULL)',
      "USE panel_test; INSERT INTO dbo.panel_users (id, email) SELECT TOP (30) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)), CONCAT('user', ROW_NUMBER() OVER (ORDER BY (SELECT NULL)), '@example.com') FROM sys.all_objects",
    ],
    database: 'panel_test',
    schema: 'dbo',
    sleep: "WAITFOR DELAY '00:00:05'",
    countSql: 'SELECT COUNT(*) FROM dbo.panel_users',
  },
  {
    name: 'Oracle Free 23',
    url: process.env.DB_TEST_ORACLE_URL,
    kind: 'oracle',
    pack: 'oracle',
    engine: (p) => new OracleEngine(p),
    setup: [
      'DROP TABLE IF EXISTS panel_users',
      'CREATE TABLE panel_users (id NUMBER PRIMARY KEY, email VARCHAR2(200) NOT NULL)',
      "INSERT INTO panel_users SELECT level, 'user' || level || '@example.com' FROM dual CONNECT BY level <= 30",
      'COMMIT',
    ],
    database: '',
    schema: 'PANEL',
    // A cross join big enough to outlast the time limit.
    sleep: 'SELECT COUNT(*) FROM all_objects a, all_objects b, all_objects c',
    countSql: 'SELECT COUNT(*) FROM panel_users',
  },
];

for (const c of relational) {
  (c.url && PACKS_DIR ? describe : describe.skip)(
    `${c.name} (driver pack)`,
    () => {
      const base = targetFrom(c.url ?? 'sqlserver://x@127.0.0.1:1/x', c.kind);
      const target = { ...base, database: c.database || base.database };
      let engine: DatabaseEngine;
      let pool: unknown;

      beforeAll(async () => {
        engine = c.engine(await installedPacks());
        const setupPool = await engine.open(base);
        try {
          for (const sql of c.setup)
            await engine.query(setupPool, ctx, write(sql, base.database));
        } finally {
          await engine.close(setupPool);
        }
        pool = await engine.open(target);
      });
      afterAll(async () => {
        if (pool !== undefined) await engine.close(pool);
      });

      it('reports a version', async () => {
        await expect(engine.version(pool, ctx)).resolves.toMatch(/\d/);
      });

      it('lists the table and its structure', async () => {
        const tree = await engine.tree(pool, ctx, target.database);
        const names = tree.schemas.flatMap((s) =>
          s.tables.map((t) => t.name.toLowerCase()),
        );
        expect(names).toContain('panel_users');
        const info = await engine.table(pool, ctx, {
          database: target.database,
          schema: c.schema,
          table: c.kind === 'oracle' ? 'PANEL_USERS' : 'panel_users',
        });
        expect(info.primaryKey.map((k) => k.toLowerCase())).toEqual(['id']);
        expect(info.ddl).toMatch(/CREATE TABLE/i);
      });

      it('caps rows and says there are more', async () => {
        const result = await engine.query(
          pool,
          ctx,
          read(
            c.kind === 'oracle'
              ? 'SELECT id, email FROM panel_users ORDER BY id'
              : 'SELECT id, email FROM dbo.panel_users ORDER BY id',
            { database: target.database },
          ),
        );
        expect(result.rows).toHaveLength(10);
        expect(result.hasMore).toBe(true);
      });

      it('keeps nothing a read-only query changes', async () => {
        const del =
          c.kind === 'oracle'
            ? 'DELETE FROM panel_users'
            : 'DELETE FROM dbo.panel_users';
        const outcome = await engine
          .query(pool, ctx, read(del, { database: target.database }))
          .then(
            () => 'rolled back',
            () => 'refused',
          );
        // Oracle refuses anything but a query; SQL Server runs the batch in
        // a transaction it always rolls back.
        if (c.kind === 'oracle') expect(outcome).toBe('refused');
        const count = await engine.query(
          pool,
          ctx,
          read(c.countSql, { database: target.database }),
        );
        expect(Number(count.rows[0]?.[0])).toBe(30);
      });

      it('stops a query at its time limit', async () => {
        const started = Date.now();
        await engine
          .query(
            pool,
            ctx,
            read(c.sleep, { database: target.database, timeoutMs: 1_000 }),
          )
          .catch(() => undefined);
        expect(Date.now() - started).toBeLessThan(4_500);
      });

      it('maps a wrong password', async () => {
        await expectWrongPassword(
          () => engine.open({ ...target, password: 'not-the-password' }),
          async (p) => {
            try {
              await engine.version(p, ctx);
            } finally {
              await engine.close(p);
            }
          },
        );
      });
    },
  );
}

(process.env.DB_TEST_CASSANDRA_URL && PACKS_DIR ? describe : describe.skip)(
  'Cassandra 5 (driver pack)',
  () => {
    const target = targetFrom(
      process.env.DB_TEST_CASSANDRA_URL ?? 'cassandra://127.0.0.1:1',
      'cassandra',
    );
    let engine: CassandraEngine;
    let pool: Awaited<ReturnType<CassandraEngine['open']>>;

    beforeAll(async () => {
      engine = new CassandraEngine(await installedPacks());
      pool = await engine.open({ ...target, database: '' });
      for (const cql of [
        "CREATE KEYSPACE IF NOT EXISTS panel_test WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}",
        'DROP TABLE IF EXISTS panel_test.events',
        'CREATE TABLE panel_test.events (user_id int, at int, note text, PRIMARY KEY ((user_id), at))',
      ]) {
        await engine.query(pool, ctx, write(cql));
      }
      for (let at = 1; at <= 30; at += 1) {
        await engine.query(pool, ctx, {
          ...write(
            'INSERT INTO panel_test.events (user_id, at, note) VALUES (?, ?, ?)',
          ),
          params: [1, at, `note ${at}`],
        });
      }
    });
    afterAll(async () => {
      if (pool !== undefined) await engine.close(pool);
    });

    it('reports a version and lists the keyspace', async () => {
      await expect(engine.version(pool)).resolves.toMatch(/\d/);
      const tree = await engine.tree(pool, ctx, 'panel_test');
      expect(tree.databases).toContain('panel_test');
      expect(
        tree.schemas.flatMap((s) => s.tables.map((t) => t.name)),
      ).toContain('events');
    });

    it('describes the partition key and pages one partition', async () => {
      const info = await engine.table(pool, ctx, {
        database: 'panel_test',
        schema: 'panel_test',
        table: 'events',
      });
      expect(info.wideColumn).toEqual({
        partitionKey: ['user_id'],
        clustering: ['at'],
      });
      const request = {
        dir: 'asc' as const,
        filters: [{ column: 'user_id', op: 'eq' as const, filterText: '1' }],
        limit: 10,
        timeoutMs: 10_000,
      };
      const first = await engine.rowsPage(pool, ctx, info, request);
      expect(first.rows).toHaveLength(10);
      expect(first.hasMore).toBe(true);
      const second = await engine.rowsPage(pool, ctx, info, {
        ...request,
        cursor: first.nextCursor ?? undefined,
      });
      expect(second.rows[0]).not.toEqual(first.rows[0]);
    });

    it('refuses a write on a read-only query', async () => {
      await expect(
        engine.query(
          pool,
          ctx,
          read(
            "INSERT INTO panel_test.events (user_id, at, note) VALUES (2, 1, 'x')",
          ),
        ),
      ).rejects.toMatchObject({ kind: 'read_only' });
    });
  },
);

(process.env.DB_TEST_NEO4J_URL && PACKS_DIR ? describe : describe.skip)(
  'Neo4j 5 (driver pack)',
  () => {
    const target = targetFrom(
      process.env.DB_TEST_NEO4J_URL ?? 'bolt://x@127.0.0.1:1/neo4j',
      'neo4j',
    );
    const db = target.database || 'neo4j';
    let engine: Neo4jEngine;
    let pool: Awaited<ReturnType<Neo4jEngine['open']>>;
    const cypher = (query: string, readOnly = true) =>
      engine.cypher(pool, ctx, {
        database: db,
        query,
        readOnly,
        timeoutMs: 10_000,
        maxRows: 50,
      });

    beforeAll(async () => {
      engine = new Neo4jEngine(await installedPacks());
      pool = await engine.open(target);
      await cypher('MATCH (n:PanelPerson) DETACH DELETE n', false);
      await cypher(
        "CREATE (a:PanelPerson {name: 'ada'})-[:KNOWS {since: 2020}]->(b:PanelPerson {name: 'bob'}), (a)-[:KNOWS]->(:PanelPerson {name: 'cy'})",
        false,
      );
    });
    afterAll(async () => {
      if (pool !== undefined) await engine.close(pool);
    });

    it('lists labels and relationship types with counts', async () => {
      const schema = await engine.schema(pool, ctx, db);
      const people = schema.labels.find((l) => l.name === 'PanelPerson');
      expect(Number(people?.count)).toBe(3);
      expect(schema.relationshipTypes.map((t) => t.name)).toContain('KNOWS');
    });

    it('pages nodes and shows a neighbourhood', async () => {
      const items = await engine.items(pool, ctx, {
        database: db,
        kind: 'nodes',
        name: 'PanelPerson',
        skip: 0,
        limit: 2,
        timeoutMs: 10_000,
      });
      expect(items.nodes).toHaveLength(2);
      expect(items.hasMore).toBe(true);
      const ada = await cypher("MATCH (n:PanelPerson {name: 'ada'}) RETURN n");
      const id = ada.nodes[0]?.id ?? '';
      const around = await engine.neighbours(pool, ctx, {
        database: db,
        id,
        limit: 50,
        timeoutMs: 10_000,
      });
      expect(around.center?.id).toBe(id);
      expect(around.relationships).toHaveLength(2);
    });

    it('refuses a write in a read transaction (the server enforces it)', async () => {
      const outcome = await cypher("CREATE (:PanelPerson {name: 'eve'})").then(
        () => null,
        (error: unknown) => error,
      );
      expect(toDatabaseError(outcome, []).kind).toBe('read_only');
    });

    it('maps a wrong password', async () => {
      await expectWrongPassword(
        () => engine.open({ ...target, password: 'not-the-password' }),
        async (p) => {
          try {
            await engine.version(p);
          } finally {
            await engine.close(p);
          }
        },
      );
    });
  },
);
