/**
 * Tier C engines (PLAN.md 5.9.1): engines that speak another engine's wire
 * protocol (CockroachDB speaks PostgreSQL's, TiDB MySQL's, Dragonfly
 * Redis's, FerretDB MongoDB's). They go through that protocol's adapter;
 * after connecting, the adapter reads the server's version string and
 * picks a flavour here. The flavour names the engine for the page, and
 * says which features the panel hides on it and why, so a tab shows a
 * sentence instead of a driver error.
 */

export const FLAVOUR_IDS = [
  'postgresql',
  'cockroachdb',
  'yugabytedb',
  'timescaledb',
  'mysql',
  'mariadb',
  'tidb',
  'redis',
  'valkey',
  'dragonfly',
  'keydb',
  'mongodb',
  'ferretdb',
] as const;
export type FlavourId = (typeof FLAVOUR_IDS)[number];

/** Features a flavour can lack; each screen checks the one it needs. */
export const FLAVOUR_FEATURES = [
  'activity',
  'endQuery',
  'slowQueries',
  'databaseSizes',
  'uptime',
  'cacheHitRate',
  'replication',
] as const;
export type FlavourFeature = (typeof FLAVOUR_FEATURES)[number];

export interface EngineFlavour {
  id: FlavourId;
  /** The engine's own name: "CockroachDB". */
  name: string;
  /** Its version as it writes it: "v24.2.4", "2.17.2". */
  version: string;
  /** The protocol it speaks, by the original engine's name. */
  speaks: 'PostgreSQL' | 'MySQL' | 'Redis' | 'MongoDB';
  /** Speaks another engine's protocol (a Tier C engine), rather than being it. */
  compatible: boolean;
  /** What the panel hides on this engine, and why, in a sentence. */
  unsupported: Partial<Record<FlavourFeature, string>>;
  /** Other differences worth knowing before trusting a screen. */
  notes: string[];
}

/** "CockroachDB v24.2.4": the header and Test connection show this. */
export function flavourLabel(flavour: EngineFlavour): string {
  return `${flavour.name} ${flavour.version}`.trim();
}

/** What every flavour of a protocol shares; the table below adds the rest. */
interface FlavourTraits {
  name: string;
  speaks: EngineFlavour['speaks'];
  unsupported?: EngineFlavour['unsupported'];
  notes?: string[];
}

const TRAITS: Record<FlavourId, FlavourTraits> = {
  postgresql: { name: 'PostgreSQL', speaks: 'PostgreSQL' },
  cockroachdb: {
    name: 'CockroachDB',
    speaks: 'PostgreSQL',
    unsupported: {
      slowQueries:
        "CockroachDB keeps statement statistics in its DB Console (SQL Activity › Statements), not in pg_stat_statements, which it doesn't have.",
      databaseSizes:
        "CockroachDB doesn't report database sizes over SQL. Its DB Console shows them under Databases.",
      uptime:
        "CockroachDB is a cluster of nodes, each with its own start time; the DB Console's Overview shows them.",
      cacheHitRate:
        'CockroachDB has no shared_buffers, so there is no cache hit rate to read.',
      replication:
        'CockroachDB copies every range to several nodes itself (Raft), so there are no replicas to list. The DB Console shows range health.',
    },
    notes: [
      'Running statements come from crdb_internal.cluster_queries and are stopped with CANCEL QUERY; table definitions from SHOW CREATE TABLE.',
      'The crdb_internal and pg_extension schemas are hidden from the tree.',
    ],
  },
  yugabytedb: {
    name: 'YugabyteDB',
    speaks: 'PostgreSQL',
    unsupported: {
      replication:
        'YugabyteDB copies each tablet to several nodes itself (Raft), so pg_stat_replication stays empty. The yb-master web page shows tablet health.',
    },
  },
  timescaledb: {
    name: 'TimescaleDB',
    speaks: 'PostgreSQL',
    notes: [
      "Hypertable row counts come from TimescaleDB's approximate_row_count: their parent table holds no rows itself.",
      'The internal schemas that hold chunks (_timescaledb_*, timescaledb_information) are hidden from the tree.',
    ],
  },
  mysql: { name: 'MySQL', speaks: 'MySQL' },
  mariadb: { name: 'MariaDB', speaks: 'MySQL' },
  tidb: {
    name: 'TiDB',
    speaks: 'MySQL',
    unsupported: {
      cacheHitRate:
        'TiDB keeps data in TiKV, not InnoDB, so there is no buffer pool hit rate.',
      replication:
        'TiDB copies data across TiKV nodes itself (Raft), so there is no replica status to read. TiDB Dashboard shows the cluster.',
    },
    notes: [
      "Read-only runs reading statements only (SELECT, SHOW, EXPLAIN without ANALYZE…), as a historical read about a second in the past (tidb_snapshot): TiDB's own READ ONLY is a no-op, and DDL would commit and escape it, while TiDB refuses every write and DDL under tidb_snapshot.",
      'Running statements are those of the TiDB server the panel is connected to; each TiDB server in a cluster lists its own.',
      'Slow statements come from information_schema.STATEMENTS_SUMMARY, and EXPLAIN is shown in its row format.',
    ],
  },
  redis: { name: 'Redis', speaks: 'Redis' },
  valkey: { name: 'Valkey', speaks: 'Redis' },
  dragonfly: {
    name: 'Dragonfly',
    speaks: 'Redis',
    notes: [
      "Dragonfly is multi-threaded and its INFO fields differ from Redis's; the number of databases comes from its dbnum setting.",
    ],
  },
  keydb: {
    name: 'KeyDB',
    speaks: 'Redis',
    notes: [
      'KeyDB is a multi-threaded fork of Redis 6: commands behave as in Redis 6, and INFO adds its own fields.',
    ],
  },
  mongodb: { name: 'MongoDB', speaks: 'MongoDB' },
  ferretdb: {
    name: 'FerretDB',
    speaks: 'MongoDB',
    unsupported: {
      activity:
        "FerretDB has no currentOp: it stores documents in PostgreSQL, whose own activity view (pg_stat_activity) shows FerretDB's queries.",
      endQuery:
        'FerretDB has no killOp. Stop a long query from PostgreSQL, which runs it.',
      slowQueries:
        "FerretDB has no profiler. PostgreSQL's pg_stat_statements records the queries it runs.",
    },
    notes: [
      'FerretDB answers the MongoDB protocol from PostgreSQL; some MongoDB commands and aggregation stages are missing, and the panel says so when one is refused.',
    ],
  },
};

const ORIGINALS = new Set<FlavourId>([
  'postgresql',
  'mysql',
  'mariadb',
  'redis',
  'valkey',
  'mongodb',
]);

export function makeFlavour(
  id: FlavourId,
  version: string,
  extraNotes: string[] = [],
): EngineFlavour {
  const traits = TRAITS[id];
  return {
    id,
    name: traits.name,
    version: version.trim(),
    speaks: traits.speaks,
    compatible: !ORIGINALS.has(id),
    unsupported: { ...(traits.unsupported ?? {}) },
    notes: [...extraNotes, ...(traits.notes ?? [])],
  };
}

// ─── PostgreSQL protocol ─────────────────────────────────

/** "CockroachDB CCL v24.2.4 (x86_64-pc-linux-gnu, built …)" */
const COCKROACH = /CockroachDB(?:\s+(?:CCL|OSS))?\s+(v\S+)/i;
/** server_version "11.2-YB-2.20.1.0-b0" or "15.2-YB-2.25.0.0-b0" */
const YUGABYTE = /^([\d.]+)-YB-([\d.]+)/i;

export interface PostgresVersionFacts {
  /** SELECT version() */
  versionText: string;
  /** current_setting('server_version') */
  serverVersion: string;
  /** pg_extension's timescaledb version in the connected database, or null. */
  timescale: string | null;
}

export function postgresFlavour(facts: PostgresVersionFacts): EngineFlavour {
  const cockroach = COCKROACH.exec(facts.versionText);
  if (cockroach?.[1]) return makeFlavour('cockroachdb', cockroach[1]);
  const yugabyte =
    YUGABYTE.exec(facts.serverVersion) ??
    /PostgreSQL ([\d.]+)-YB-([\d.]+)/i.exec(facts.versionText);
  if (yugabyte?.[1] && yugabyte[2]) {
    return makeFlavour('yugabytedb', yugabyte[2], [
      `YSQL, YugabyteDB's PostgreSQL layer, is based on PostgreSQL ${yugabyte[1]}.`,
    ]);
  }
  if (facts.timescale) {
    return makeFlavour('timescaledb', facts.timescale, [
      `On PostgreSQL ${facts.serverVersion}.`,
    ]);
  }
  return makeFlavour('postgresql', facts.serverVersion);
}

/** Schemas a flavour keeps for itself, hidden from the tree like pg_catalog. */
export function hiddenPostgresSchema(id: FlavourId, schema: string): boolean {
  if (id === 'cockroachdb')
    return schema === 'crdb_internal' || schema === 'pg_extension';
  if (id === 'timescaledb')
    return (
      schema.startsWith('_timescaledb_') ||
      schema === 'timescaledb_information' ||
      schema === 'timescaledb_experimental'
    );
  return false;
}

// ─── MySQL protocol ──────────────────────────────────────

/** SELECT VERSION(): "8.0.11-TiDB-v8.5.1", "11.4.2-MariaDB-ubu2404", "8.4.3". */
export function mysqlFlavour(version: string): EngineFlavour {
  const tidb = /-TiDB-(v\S+)/i.exec(version);
  if (tidb?.[1]) {
    const base = version.slice(0, version.indexOf('-TiDB-'));
    return makeFlavour('tidb', tidb[1], [`Answers as MySQL ${base}.`]);
  }
  if (/mariadb/i.test(version))
    return makeFlavour('mariadb', version.replace(/-MariaDB.*$/i, ''));
  return makeFlavour('mysql', version);
}

// ─── Redis protocol ──────────────────────────────────────

/** One INFO field, from INFO's "name:value" lines. */
export function infoField(info: string, name: string): string {
  const match = new RegExp(`^${name}:([^\\r\\n]*)`, 'm').exec(info);
  return match?.[1]?.trim() ?? '';
}

/**
 * HELLO's map (server, version) and INFO server's text, either possibly
 * empty: a narrow login may run neither.
 */
export function redisFlavour(
  hello: ReadonlyMap<string, string>,
  info: string,
): EngineFlavour {
  const dragonfly =
    infoField(info, 'dragonfly_version') || hello.get('dragonfly_version');
  if (dragonfly) return makeFlavour('dragonfly', dragonfly.replace(/^df-/, ''));
  const server = (hello.get('server') ?? '').toLowerCase();
  const redisVersion = hello.get('version') || infoField(info, 'redis_version');
  // KeyDB answers as redis_version 6.x; its own name shows in the
  // executable path, its INFO section names and HELLO's server field.
  if (server === 'keydb' || /keydb/i.test(info))
    return makeFlavour('keydb', redisVersion);
  const valkey = infoField(info, 'valkey_version');
  if (server === 'valkey' || valkey)
    return makeFlavour('valkey', valkey || redisVersion);
  return makeFlavour('redis', redisVersion);
}

// ─── MongoDB protocol ────────────────────────────────────

function textOf(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : '';
}

/** buildInfo's answer: FerretDB adds its own version beside MongoDB's. */
export function mongoFlavour(
  buildInfo: Record<string, unknown>,
): EngineFlavour {
  const nested = buildInfo.ferretdb;
  const ferret =
    (typeof nested === 'object' && nested !== null
      ? textOf((nested as Record<string, unknown>).version)
      : '') || textOf(buildInfo.ferretdbVersion);
  const mongoVersion = textOf(buildInfo.version);
  if (ferret || /ferretdb/i.test(JSON.stringify(buildInfo))) {
    return makeFlavour(
      'ferretdb',
      ferret,
      mongoVersion ? [`Answers as MongoDB ${mongoVersion}.`] : [],
    );
  }
  return makeFlavour('mongodb', mongoVersion);
}

/** What a TiDB read-only connection runs: statements that only read. */
const TIDB_READING = new Set([
  'select',
  'with',
  'show',
  'explain',
  'desc',
  'describe',
  'table',
  'values',
]);
/** EXPLAIN ANALYZE (and DESC ANALYZE) runs the statement it explains. */
const RUNS_WHAT_IT_EXPLAINS = new Set(['explain', 'desc', 'describe']);

/**
 * The next word after comments, spaces and opening brackets; null where
 * the text hides code: TiDB runs the inside of a version comment (slash-
 * star-bang, slash-star-T-bang) and an unclosed comment proves nothing.
 */
function nextWord(sql: string): { word: string; rest: string } | null {
  let rest = sql;
  for (;;) {
    rest = rest.replace(/^[\s(]+/, '');
    if (rest.startsWith('/*')) {
      if (/^\/\*(?:!|T!|\+)/.test(rest)) return null;
      const end = rest.indexOf('*/', 2);
      if (end < 0) return null;
      rest = rest.slice(end + 2);
    } else if (/^(?:--\s|--$|#)/.test(rest)) {
      const end = rest.indexOf('\n');
      rest = end < 0 ? '' : rest.slice(end + 1);
    } else break;
  }
  const word = /^[A-Za-z]+/.exec(rest)?.[0] ?? '';
  return { word: word.toLowerCase(), rest: rest.slice(word.length) };
}

/**
 * Whether a statement only reads, for TiDB's read-only connections. TiDB
 * itself refuses writes and DDL under tidb_snapshot, which is the
 * boundary; this refuses what that check doesn't list (GRANT, SET GLOBAL,
 * EXPLAIN ANALYZE of a write…) before anything runs.
 */
export function tidbReadingStatement(sql: string): boolean {
  const first = nextWord(sql);
  if (!first || !TIDB_READING.has(first.word)) return false;
  if (!RUNS_WHAT_IT_EXPLAINS.has(first.word)) return true;
  const second = nextWord(first.rest);
  return second !== null && second.word !== 'analyze';
}
