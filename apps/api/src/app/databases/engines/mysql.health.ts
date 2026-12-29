import type { Pool } from 'mysql2';
import { DatabaseError } from '../domain/database-error';
import {
  flavourLabel,
  mysqlFlavour,
  type EngineFlavour,
} from '../domain/flavour';
import {
  HEALTH_TIMEOUT_MS,
  HIT_RATE_WARN_PERCENT,
  SLOW_QUERIES_SHOWN,
  cutQuery,
  num,
  type DatabaseUser,
  type EndQueryMode,
  type EngineActivity,
  type EngineOverview,
  type EngineUsers,
  type HealthFigure,
  type ReplicationInfo,
  type SlowQueries,
} from './health';

type Row = Record<string, unknown>;

/** "You are not owner of thread" and "Access denied; you need the X privilege". */
const NOT_OWNER = 1095;
const NEED_PRIVILEGE = 1227;
const NO_SUCH_THREAD = 1094;

/** performance_schema counts time in picoseconds. */
const PICOS_PER_MS = 1e9;
/** TiDB's STATEMENTS_SUMMARY counts time in nanoseconds. */
const NANOS_PER_MS = 1e6;

function query(
  pool: Pool,
  sql: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return new Promise((resolve, reject) => {
    // mysql2's own timeout ends the wait on a stuck server: these are
    // catalog reads with their own short limit.
    pool.query({ sql, timeout: HEALTH_TIMEOUT_MS }, values, (error, result) => {
      if (error) reject(error);
      else resolve(result as Row[]);
    });
  });
}

/** A read that may need rights the login lacks: null instead of an error. */
async function maybe(pool: Pool, sql: string): Promise<Row[] | null> {
  try {
    return await query(pool, sql);
  } catch {
    return null;
  }
}

function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    typeof value === 'boolean'
  )
    return String(value);
  return JSON.stringify(value);
}

/** SHOW STATUS / SHOW VARIABLES rows → name → value. */
export function nameValues(rows: Row[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of rows) {
    const values = Object.values(row);
    out.set(str(values[0]).toLowerCase(), str(values[1]));
  }
  return out;
}

export async function mysqlOverview(
  pool: Pool,
  given?: EngineFlavour,
): Promise<EngineOverview> {
  const notes: string[] = [];
  const version = str((await query(pool, 'SELECT VERSION() AS v'))[0]?.v);
  const flavour = given ?? mysqlFlavour(version);
  const status = nameValues(
    await query(
      pool,
      `SHOW GLOBAL STATUS WHERE Variable_name IN
        ('Uptime', 'Threads_connected', 'Innodb_buffer_pool_read_requests',
         'Innodb_buffer_pool_reads', 'Slow_queries', 'Aborted_connects')`,
    ),
  );
  const variables = nameValues(
    await query(
      pool,
      `SHOW GLOBAL VARIABLES WHERE Variable_name IN ('max_connections', 'slow_query_log')`,
    ),
  );
  // information_schema only lists databases the login has rights on.
  const sizes = await query(
    pool,
    `SELECT s.SCHEMA_NAME AS name, SUM(t.DATA_LENGTH + t.INDEX_LENGTH) AS bytes
       FROM information_schema.SCHEMATA s
       LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME
      WHERE s.SCHEMA_NAME NOT IN ('information_schema', 'performance_schema', 'sys', 'mysql')
      GROUP BY s.SCHEMA_NAME ORDER BY s.SCHEMA_NAME`,
  );
  notes.push('Only databases this login has rights on are listed.');

  const requests = num(status.get('innodb_buffer_pool_read_requests'));
  const diskReads = num(status.get('innodb_buffer_pool_reads'));
  // read_requests counts every logical read; reads, the ones from disk.
  const hitRate =
    requests !== null && diskReads !== null && requests > 0
      ? Math.round((1 - diskReads / requests) * 10_000) / 100
      : null;
  const bufferPool: HealthFigure[] = flavour.unsupported.cacheHitRate
    ? []
    : [
        {
          label: 'Buffer pool hit rate',
          value: hitRate,
          unit: 'percent',
          hint: "Share of InnoDB reads served from memory since the server started. Above 99% is typical; lower means the data the app uses doesn't fit in innodb_buffer_pool_size.",
          warn: hitRate !== null && hitRate < HIT_RATE_WARN_PERCENT,
        },
      ];
  if (flavour.unsupported.cacheHitRate)
    notes.push(flavour.unsupported.cacheHitRate);

  return {
    version: flavourLabel(flavour),
    uptimeSeconds: num(status.get('uptime')),
    databases: sizes.map((row) => ({
      name: str(row.name),
      bytes: num(row.bytes) ?? 0,
    })),
    connections: {
      used: num(status.get('threads_connected')) ?? 0,
      max: num(variables.get('max_connections')),
    },
    health: [
      ...bufferPool,
      {
        label: 'Slow queries',
        value: num(status.get('slow_queries')),
        unit: 'count',
        hint:
          variables.get('slow_query_log') === 'ON'
            ? 'Statements slower than long_query_time since the server started. They are written to the slow query log.'
            : 'Statements slower than long_query_time since the server started. The slow query log is off, so they are only counted.',
        warn: false,
      },
      {
        label: 'Failed connection attempts',
        value: num(status.get('aborted_connects')),
        unit: 'count',
        hint: 'Logins that failed (wrong password, timeouts) since the server started. A fast climb can mean someone is guessing passwords.',
        warn: false,
      },
    ],
    replication: flavour.unsupported.replication
      ? {
          role: 'unknown',
          detail: flavour.unsupported.replication,
          replicas: [],
        }
      : await mysqlReplication(pool),
    notes,
  };
}

async function mysqlReplication(pool: Pool): Promise<ReplicationInfo> {
  // SHOW REPLICA STATUS is MySQL 8.0.22+ and MariaDB 10.5.1+; older ones
  // only know SHOW SLAVE STATUS. Both need REPLICATION CLIENT.
  const rows =
    (await maybe(pool, 'SHOW REPLICA STATUS')) ??
    (await maybe(pool, 'SHOW SLAVE STATUS'));
  if (rows === null)
    return {
      role: 'unknown',
      detail:
        'This login may not read the replication status (it needs REPLICATION CLIENT).',
      replicas: [],
    };
  if (rows.length === 0)
    return {
      role: 'standalone',
      detail: "This server isn't replicating from another.",
      replicas: [],
    };
  const row = rows[0] ?? {};
  const lag = num(row.Seconds_Behind_Source ?? row.Seconds_Behind_Master);
  const source = str(row.Source_Host ?? row.Master_Host);
  const io = str(row.Replica_IO_Running ?? row.Slave_IO_Running);
  const sql = str(row.Replica_SQL_Running ?? row.Slave_SQL_Running);
  return {
    role: 'replica',
    detail:
      `Replicating from ${source || 'its source'}` +
      (lag === null ? ', not running.' : `, ${lag} s behind.`) +
      (io === 'Yes' && sql === 'Yes'
        ? ''
        : ` Receiver: ${io || 'off'}, applier: ${sql || 'off'}.`),
    replicas: [],
  };
}

export async function mysqlActivity(
  pool: Pool,
  flavour?: EngineFlavour,
): Promise<EngineActivity> {
  const isTidb = flavour?.id === 'tidb';
  const notes = [
    "Without the PROCESS privilege, this list only shows this login's own sessions.",
    ...(isTidb
      ? [
          'This is the TiDB server the panel is connected to; information_schema.CLUSTER_PROCESSLIST lists every server in the cluster.',
        ]
      : []),
  ];
  const running = await query(
    pool,
    `SELECT ID AS id, USER AS user, HOST AS client, DB AS db, COMMAND AS command,
            TIME AS age, STATE AS state, INFO AS info
       FROM information_schema.PROCESSLIST
      WHERE ID <> CONNECTION_ID() AND COMMAND NOT IN ('Sleep', 'Daemon', 'Binlog Dump')
      ORDER BY TIME DESC`,
  );
  return {
    running: running.map((row) => ({
      id: str(row.id),
      user: str(row.user),
      database: str(row.db),
      client: str(row.client),
      state: str(row.command),
      waiting: str(row.state),
      ageSeconds: num(row.age),
      query: cutQuery(str(row.info)),
    })),
    slow: isTidb ? await tidbSlow(pool) : await mysqlSlow(pool),
    notes,
  };
}

const MYSQL_SLOW_HOW =
  'Statement statistics come from performance_schema (on by default since MySQL 5.6.6; on MariaDB set performance_schema=ON in the server config and restart). The login also needs SELECT on performance_schema: GRANT SELECT ON performance_schema.* TO <login>;';

async function mysqlSlow(pool: Pool): Promise<SlowQueries> {
  const rows = await maybe(
    pool,
    `SELECT DIGEST_TEXT AS query, COUNT_STAR AS calls, SUM_TIMER_WAIT AS total,
            AVG_TIMER_WAIT AS mean, SUM_ROWS_SENT AS sent
       FROM performance_schema.events_statements_summary_by_digest
      WHERE DIGEST_TEXT IS NOT NULL
      ORDER BY SUM_TIMER_WAIT DESC LIMIT ${SLOW_QUERIES_SHOWN}`,
  );
  if (rows === null)
    return {
      available: false,
      source: 'performance_schema',
      howToEnable: MYSQL_SLOW_HOW,
      queries: [],
    };
  return {
    available: true,
    source: 'performance_schema',
    howToEnable: '',
    queries: rows.map((row) => ({
      query: cutQuery(str(row.query)),
      calls: num(row.calls) ?? 0,
      totalMs: Math.round(((num(row.total) ?? 0) / PICOS_PER_MS) * 100) / 100,
      meanMs: Math.round(((num(row.mean) ?? 0) / PICOS_PER_MS) * 100) / 100,
      rows: num(row.sent),
    })),
  };
}

const TIDB_SLOW_HOW =
  "TiDB keeps statement statistics in information_schema.STATEMENTS_SUMMARY (tidb_enable_stmt_summary, on by default). The login needs the PROCESS privilege to read every account's statements.";

/** TiDB has no performance_schema digests: its statement summary, in nanoseconds. */
async function tidbSlow(pool: Pool): Promise<SlowQueries> {
  const rows = await maybe(
    pool,
    `SELECT DIGEST_TEXT AS query, EXEC_COUNT AS calls, SUM_LATENCY AS total,
            AVG_LATENCY AS mean
       FROM information_schema.STATEMENTS_SUMMARY
      WHERE DIGEST_TEXT IS NOT NULL AND DIGEST_TEXT <> ''
      ORDER BY SUM_LATENCY DESC LIMIT ${SLOW_QUERIES_SHOWN}`,
  );
  if (rows === null)
    return {
      available: false,
      source: 'STATEMENTS_SUMMARY',
      howToEnable: TIDB_SLOW_HOW,
      queries: [],
    };
  return {
    available: true,
    source: 'STATEMENTS_SUMMARY',
    howToEnable: '',
    queries: rows.map((row) => ({
      query: cutQuery(str(row.query)),
      calls: num(row.calls) ?? 0,
      totalMs: Math.round(((num(row.total) ?? 0) / NANOS_PER_MS) * 100) / 100,
      meanMs: Math.round(((num(row.mean) ?? 0) / NANOS_PER_MS) * 100) / 100,
      rows: null,
    })),
  };
}

/**
 * KILL QUERY stops the statement and keeps the session; KILL ends the
 * session. Another account's thread needs CONNECTION_ADMIN (MySQL 8) or
 * SUPER / the CONNECTION ADMIN privilege (MariaDB).
 */
export async function mysqlEndQuery(
  pool: Pool,
  id: string,
  mode: EndQueryMode,
): Promise<boolean> {
  const thread = Number(id);
  if (!Number.isInteger(thread) || thread <= 0)
    throw new DatabaseError('query_failed', 'That is not a MySQL thread id.');
  try {
    await query(
      pool,
      `${mode === 'terminate' ? 'KILL' : 'KILL QUERY'} ${thread}`,
    );
    return true;
  } catch (error) {
    const errno = (error as { errno?: number }).errno;
    if (errno === NO_SUCH_THREAD) return false;
    if (errno === NOT_OWNER || errno === NEED_PRIVILEGE) {
      throw new DatabaseError(
        'query_failed',
        "This login may not stop other accounts' queries. It needs CONNECTION_ADMIN on MySQL 8, or SUPER / CONNECTION ADMIN on MariaDB.",
      );
    }
    throw error;
  }
}

export async function mysqlUsers(pool: Pool): Promise<EngineUsers> {
  // mysql.user also holds password hashes, which is why the panel's own
  // login gets no rights on it: most connections can't list accounts.
  const columns =
    'User AS name, Host AS host, Super_priv AS super, Create_priv AS create_db, Grant_priv AS can_grant, Repl_slave_priv AS replication';
  // account_locked is MySQL 5.7+; older MariaDB views of mysql.user lack it.
  const rows =
    (await maybe(
      pool,
      `SELECT ${columns}, account_locked AS locked FROM mysql.user ORDER BY User, Host`,
    )) ??
    (await maybe(
      pool,
      `SELECT ${columns} FROM mysql.user ORDER BY User, Host`,
    ));
  if (rows === null)
    return {
      users: [],
      notes: [
        "This login can't read the account list. That's on purpose for the panel's own login: mysql.user also holds password hashes. Connect as an administrator to see the accounts.",
      ],
    };
  return { users: rows.map(mysqlUser), notes: [] };
}

export function mysqlUser(row: Row): DatabaseUser {
  const attributes: string[] = [];
  if (str(row.create_db) === 'Y') attributes.push('create databases');
  if (str(row.can_grant) === 'Y') attributes.push('grant rights');
  if (str(row.replication) === 'Y') attributes.push('replication');
  const locked = str(row.locked) === 'Y';
  if (locked) attributes.push('locked');
  return {
    name: str(row.name),
    host: str(row.host),
    canLogin: !locked,
    superuser: str(row.super) === 'Y',
    attributes,
  };
}
