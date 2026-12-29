import { crdbPlanToTree, tidbPlanToTree } from './flavour-plans';
import {
  flavourLabel,
  hiddenPostgresSchema,
  mongoFlavour,
  mysqlFlavour,
  postgresFlavour,
  redisFlavour,
  tidbReadingStatement,
} from './flavour';

/**
 * Version strings in the form each engine writes them (its documentation
 * and release images). The CI job database-flavours checks the same
 * detection against the real engines (flavours.integration.spec.ts).
 */
const FIXTURES = {
  cockroach:
    'CockroachDB CCL v24.2.4 (x86_64-pc-linux-gnu, built 2024/10/09 12:14:30, go1.22.5 X:nocoverageredesign)',
  yugabyteVersion:
    'PostgreSQL 11.2-YB-2.20.1.0-b0 on x86_64-pc-linux-gnu, compiled by clang version 16.0.6, 64-bit',
  yugabyteServer: '11.2-YB-2.20.1.0-b0',
  postgres:
    'PostgreSQL 17.2 (Debian 17.2-1.pgdg120+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 12.2.0-14) 12.2.0, 64-bit',
  tidb: '8.0.11-TiDB-v8.5.1',
  mariadb: '11.4.2-MariaDB-ubu2404',
  dragonflyInfo:
    '# Server\r\nredis_version:7.4.0\r\ndragonfly_version:df-v1.25.1\r\nredis_mode:standalone\r\narch_bits:64\r\n',
  keydbInfo:
    '# Server\r\nredis_version:6.3.4\r\nredis_git_sha1:7e7e5e41\r\nredis_mode:standalone\r\nexecutable:/usr/local/bin/keydb-server\r\n',
  valkeyInfo:
    '# Server\r\nredis_version:7.2.4\r\nserver_name:valkey\r\nvalkey_version:8.0.1\r\n',
  redisInfo: '# Server\r\nredis_version:7.4.1\r\nredis_mode:standalone\r\n',
};

describe('postgresFlavour', () => {
  it('names CockroachDB from version(), whatever server_version says', () => {
    const flavour = postgresFlavour({
      versionText: FIXTURES.cockroach,
      serverVersion: '13.0.0',
      timescale: null,
    });
    expect(flavour).toMatchObject({
      id: 'cockroachdb',
      version: 'v24.2.4',
      speaks: 'PostgreSQL',
      compatible: true,
    });
    expect(flavourLabel(flavour)).toBe('CockroachDB v24.2.4');
    // Hidden with a reason, not an error on the Activity tab.
    expect(flavour.unsupported.slowQueries).toMatch(/DB Console/);
    expect(flavour.unsupported.databaseSizes).toBeTruthy();
  });

  it('names YugabyteDB from its -YB- server version and keeps the PostgreSQL base', () => {
    const flavour = postgresFlavour({
      versionText: FIXTURES.yugabyteVersion,
      serverVersion: FIXTURES.yugabyteServer,
      timescale: null,
    });
    expect(flavour).toMatchObject({ id: 'yugabytedb', version: '2.20.1.0' });
    expect(flavour.notes[0]).toMatch(/PostgreSQL 11\.2/);
    expect(flavour.unsupported.replication).toMatch(/Raft/);
  });

  it('names TimescaleDB from its extension', () => {
    const flavour = postgresFlavour({
      versionText: FIXTURES.postgres,
      serverVersion: '17.2 (Debian 17.2-1.pgdg120+1)',
      timescale: '2.17.2',
    });
    expect(flavourLabel(flavour)).toBe('TimescaleDB 2.17.2');
    expect(flavour.unsupported).toEqual({});
  });

  it('is plain PostgreSQL otherwise, labelled as before', () => {
    const flavour = postgresFlavour({
      versionText: FIXTURES.postgres,
      serverVersion: '17.2',
      timescale: null,
    });
    expect(flavour).toMatchObject({ id: 'postgresql', compatible: false });
    expect(flavourLabel(flavour)).toBe('PostgreSQL 17.2');
  });

  it("hides each flavour's own schemas, and nothing on plain PostgreSQL", () => {
    expect(hiddenPostgresSchema('cockroachdb', 'crdb_internal')).toBe(true);
    expect(hiddenPostgresSchema('cockroachdb', 'public')).toBe(false);
    expect(hiddenPostgresSchema('timescaledb', '_timescaledb_internal')).toBe(
      true,
    );
    expect(hiddenPostgresSchema('timescaledb', 'timescaledb_information')).toBe(
      true,
    );
    expect(hiddenPostgresSchema('postgresql', 'crdb_internal')).toBe(false);
  });
});

describe('mysqlFlavour', () => {
  it('names TiDB and the MySQL version it answers as', () => {
    const flavour = mysqlFlavour(FIXTURES.tidb);
    expect(flavourLabel(flavour)).toBe('TiDB v8.5.1');
    expect(flavour.notes[0]).toBe('Answers as MySQL 8.0.11.');
    expect(flavour.unsupported.cacheHitRate).toMatch(/TiKV/);
  });

  it('keeps MariaDB and MySQL labels as they were', () => {
    expect(flavourLabel(mysqlFlavour(FIXTURES.mariadb))).toBe('MariaDB 11.4.2');
    expect(flavourLabel(mysqlFlavour('8.4.3'))).toBe('MySQL 8.4.3');
  });
});

describe('redisFlavour', () => {
  it('names Dragonfly from INFO, though HELLO says redis', () => {
    const flavour = redisFlavour(
      new Map([
        ['server', 'redis'],
        ['version', '7.4.0'],
      ]),
      FIXTURES.dragonflyInfo,
    );
    expect(flavourLabel(flavour)).toBe('Dragonfly v1.25.1');
    expect(flavour.compatible).toBe(true);
  });

  it('names KeyDB from its executable, with the Redis version it follows', () => {
    const flavour = redisFlavour(new Map(), FIXTURES.keydbInfo);
    expect(flavourLabel(flavour)).toBe('KeyDB 6.3.4');
  });

  it('names Valkey from HELLO or INFO, and Redis otherwise', () => {
    expect(
      flavourLabel(
        redisFlavour(new Map([['server', 'valkey']]), FIXTURES.valkeyInfo),
      ),
    ).toBe('Valkey 8.0.1');
    expect(flavourLabel(redisFlavour(new Map(), FIXTURES.redisInfo))).toBe(
      'Redis 7.4.1',
    );
  });

  it('still names the server from HELLO alone, for a login without INFO', () => {
    const flavour = redisFlavour(
      new Map([
        ['server', 'redis'],
        ['version', '7.2.5'],
      ]),
      '',
    );
    expect(flavourLabel(flavour)).toBe('Redis 7.2.5');
  });
});

describe('mongoFlavour', () => {
  it('names FerretDB from the version it adds to buildInfo', () => {
    const flavour = mongoFlavour({
      version: '7.0.77',
      gitVersion: '0000000000000000000000000000000000000000',
      ferretdb: { version: 'v2.1.0', package: 'docker' },
      ok: 1,
    });
    expect(flavourLabel(flavour)).toBe('FerretDB v2.1.0');
    expect(flavour.notes[0]).toBe('Answers as MongoDB 7.0.77.');
    // No currentOp or profiler: the Activity tab says why instead of failing.
    expect(flavour.unsupported.activity).toMatch(/currentOp/);
    expect(flavour.unsupported.slowQueries).toMatch(/profiler/);
  });

  it('recognises FerretDB 1.x, which named it ferretdbVersion', () => {
    expect(
      mongoFlavour({ version: '7.0.42', ferretdbVersion: 'v1.24.0' }).id,
    ).toBe('ferretdb');
  });

  it('is MongoDB otherwise', () => {
    expect(flavourLabel(mongoFlavour({ version: '8.0.4', ok: 1 }))).toBe(
      'MongoDB 8.0.4',
    );
  });
});

describe('crdbPlanToTree', () => {
  it("nests CockroachDB's text plan by its bullets, details on the node above", () => {
    const tree = crdbPlanToTree([
      'distribution: local',
      'vectorized: true',
      '',
      '• filter',
      '│ estimated row count: 1',
      '│ filter: a > 1',
      '│',
      '└── • scan',
      '      missing stats',
      '      table: t@t_pkey',
      '      spans: FULL SCAN',
    ]);
    expect(tree).toEqual([
      {
        label: 'Plan',
        detail: 'distribution: local; vectorized: true',
        children: [
          {
            label: 'filter',
            detail: 'estimated row count: 1; filter: a > 1',
            children: [
              {
                label: 'scan',
                detail: 'missing stats; table: t@t_pkey; spans: FULL SCAN',
                children: [],
              },
            ],
          },
        ],
      },
    ]);
  });
});

describe('tidbPlanToTree', () => {
  it("nests TiDB's rows by the tree drawn in their id column", () => {
    const tree = tidbPlanToTree([
      {
        id: 'Projection_4',
        estRows: '10.00',
        task: 'root',
        accessObject: '',
        operatorInfo: 'test.t.a',
      },
      {
        id: '└─TableReader_7',
        estRows: '10.00',
        task: 'root',
        accessObject: '',
        operatorInfo: 'data:Selection_6',
      },
      {
        id: '  └─Selection_6',
        estRows: '10.00',
        task: 'cop[tikv]',
        accessObject: '',
        operatorInfo: 'gt(test.t.a, 1)',
      },
      {
        id: '    └─TableFullScan_5',
        estRows: '10000.00',
        task: 'cop[tikv]',
        accessObject: 'table:t',
        operatorInfo: 'keep order:false, stats:pseudo',
      },
    ]);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.label).toBe('Projection_4');
    const scan = tree[0]?.children[0]?.children[0]?.children[0];
    expect(scan).toMatchObject({
      label: 'TableFullScan_5',
      detail:
        'est. rows 10000.00, cop[tikv], table:t, keep order:false, stats:pseudo',
    });
  });
});

describe('tidbReadingStatement', () => {
  it('lets reading statements through', () => {
    for (const sql of [
      'SELECT 1',
      '  select * from t',
      '(SELECT 1) UNION (SELECT 2)',
      '/* note */ SELECT 1',
      '-- note\nSELECT 1',
      '# note\nSHOW TABLES',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'EXPLAIN SELECT 1',
      'DESC t',
      'TABLE t',
      'VALUES ROW(1)',
    ])
      expect([sql, tidbReadingStatement(sql)]).toEqual([sql, true]);
  });

  it('refuses writes, DDL, account changes and what runs hidden code', () => {
    for (const sql of [
      'INSERT INTO t VALUES (1)',
      'CREATE TABLE t (id int)',
      'GRANT ALL ON *.* TO someone',
      'SET GLOBAL tidb_gc_life_time = "1m"',
      "SET @@tidb_snapshot = ''",
      'EXPLAIN ANALYZE DELETE FROM t',
      'EXPLAIN /* x */ analyze DELETE FROM t',
      'DESC ANALYZE DELETE FROM t',
      '/*!40101 DELETE FROM t */',
      '/*T! DELETE FROM t */ SELECT 1',
      '/* never closed SELECT 1',
      '',
      'LOCK TABLES t WRITE',
      'DO SLEEP(1)',
    ])
      expect([sql, tidbReadingStatement(sql)]).toEqual([sql, false]);
  });
});
