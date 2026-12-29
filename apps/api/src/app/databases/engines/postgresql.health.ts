import type { Pool, PoolClient } from 'pg';
import { DatabaseError } from '../domain/database-error';
import {
  flavourLabel,
  makeFlavour,
  type EngineFlavour,
} from '../domain/flavour';
import {
  HEALTH_TIMEOUT_MS,
  HIT_RATE_WARN_PERCENT,
  SLOW_QUERIES_SHOWN,
  cutQuery,
  hitRatio,
  num,
  type DatabaseSize,
  type DatabaseUser,
  type HealthFigure,
  type EndQueryMode,
  type EngineActivity,
  type EngineOverview,
  type EngineUsers,
  type ReplicationInfo,
  type SlowQueries,
} from './health';

type Row = Record<string, unknown>;

/** PostgreSQL 13 renamed pg_stat_statements' timing columns. */
const PG13 = 130_000;
/** PostgreSQL's "permission denied" (insufficient_privilege). */
const INSUFFICIENT_PRIVILEGE = '42501';

/**
 * Health reads run in a READ ONLY transaction with their own short limit:
 * they're catalog queries, and a stuck server mustn't hang the page.
 */
async function readOnly<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${HEALTH_TIMEOUT_MS}`);
    return await work(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

async function all(
  client: PoolClient,
  sql: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(sql, values)).rows;
}

/** A query that may need rights the login lacks: null instead of an error. */
async function maybe(client: PoolClient, sql: string): Promise<Row[] | null> {
  await client.query('SAVEPOINT health_maybe');
  try {
    const rows = await all(client, sql);
    await client.query('RELEASE SAVEPOINT health_maybe');
    return rows;
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT health_maybe');
    return null;
  }
}

function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  )
    return String(value);
  return JSON.stringify(value);
}

/** A plain PostgreSQL, for callers that haven't read the flavour. */
const PLAIN = makeFlavour('postgresql', '');

/**
 * pg_database_size needs CONNECT on the database (or pg_read_all_stats).
 * Some compatible engines refuse it outright: then the names are listed
 * without sizes.
 */
async function databaseSizes(
  client: PoolClient,
  notes: string[],
): Promise<DatabaseSize[]> {
  const sizes = await maybe(
    client,
    `SELECT datname AS name,
            CASE WHEN has_database_privilege(datname, 'CONNECT')
                 THEN pg_database_size(datname) END AS bytes
       FROM pg_database WHERE NOT datistemplate ORDER BY datname`,
  );
  if (sizes === null) {
    notes.push("This server doesn't report database sizes.");
    const names = await all(
      client,
      'SELECT datname AS name FROM pg_database WHERE NOT datistemplate ORDER BY datname',
    );
    return names.map((row) => ({ name: str(row.name), bytes: null }));
  }
  if (sizes.some((row) => row.bytes === null))
    notes.push("Sizes are missing for databases this login can't connect to.");
  return sizes.map((row) => ({ name: str(row.name), bytes: num(row.bytes) }));
}

/** TimescaleDB's own number worth watching: how many hypertables there are. */
async function hypertables(client: PoolClient): Promise<HealthFigure[]> {
  const rows = await maybe(
    client,
    'SELECT count(*) AS n FROM timescaledb_information.hypertables',
  );
  if (rows === null) return [];
  return [
    {
      label: 'Hypertables',
      value: num(rows[0]?.n),
      unit: 'count',
      hint: 'Tables TimescaleDB splits into time chunks in this database. Their rows live in the chunks, under _timescaledb_internal.',
      warn: false,
    },
  ];
}

export async function pgOverview(
  pool: Pool,
  flavour: EngineFlavour = PLAIN,
): Promise<EngineOverview> {
  return readOnly(pool, async (client) => {
    const notes: string[] = [...flavour.notes.slice(0, 1)];
    const base =
      (
        await all(
          client,
          `SELECT current_setting('server_version') AS version,
                current_setting('server_version_num')::int AS num,
                EXTRACT(EPOCH FROM now() - pg_postmaster_start_time())::bigint AS uptime,
                current_setting('max_connections')::int AS max_conn,
                (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend') AS used,
                pg_is_in_recovery() AS replica`,
        )
      )[0] ?? {};

    const sizes = await databaseSizes(client, notes);

    const blocks =
      (
        await all(
          client,
          `SELECT sum(blks_hit) AS hit, sum(blks_read) AS read, sum(deadlocks) AS deadlocks,
                sum(xact_rollback) AS rollbacks, sum(xact_commit) AS commits
           FROM pg_stat_database`,
        )
      )[0] ?? {};
    const hitRate = hitRatio(num(blocks.hit), num(blocks.read));
    const used = num(base.used) ?? 0;
    const max = num(base.max_conn);

    return {
      version:
        flavour.version === ''
          ? `PostgreSQL ${str(base.version)}`
          : flavourLabel(flavour),
      uptimeSeconds: num(base.uptime),
      databases: sizes,
      connections: { used, max },
      health: [
        {
          label: 'Cache hit rate',
          value: hitRate,
          unit: 'percent',
          hint: "Share of reads served from memory since the statistics were last reset. Above 99% is typical; lower means the data the app uses doesn't fit in shared_buffers and reads go to disk.",
          warn: hitRate !== null && hitRate < HIT_RATE_WARN_PERCENT,
        },
        {
          label: 'Deadlocks',
          value: num(blocks.deadlocks),
          unit: 'count',
          hint: 'Transactions PostgreSQL had to cancel because they waited on each other. A few over months is normal; a steady climb points at the app taking locks in different orders.',
          warn: false,
        },
        {
          label: 'Rolled back',
          value: num(blocks.rollbacks),
          unit: 'count',
          hint: `Transactions rolled back, against ${num(blocks.commits) ?? 0} committed. Errors in the app show up here.`,
          warn: false,
        },
        ...(flavour.id === 'timescaledb' ? await hypertables(client) : []),
      ],
      replication: flavour.unsupported.replication
        ? {
            role: 'unknown',
            detail: flavour.unsupported.replication,
            replicas: [],
          }
        : await pgReplication(client, base.replica === true),
      notes,
    };
  });
}

async function pgReplication(
  client: PoolClient,
  replica: boolean,
): Promise<ReplicationInfo> {
  if (replica) {
    const lag = (
      await all(
        client,
        `SELECT EXTRACT(EPOCH FROM now() - pg_last_xact_replay_timestamp())::bigint AS lag`,
      )
    )[0];
    const seconds = num(lag?.lag);
    return {
      role: 'replica',
      detail:
        seconds === null
          ? 'This server is a replica (read-only); it has replayed nothing yet.'
          : `This server is a replica (read-only), ${seconds} s behind its primary's last change.`,
      replicas: [],
    };
  }
  // Without superuser or pg_monitor, the lag columns read as null.
  const rows = await maybe(
    client,
    `SELECT application_name AS name, state,
            EXTRACT(EPOCH FROM replay_lag)::float AS lag
       FROM pg_stat_replication`,
  );
  if (rows === null)
    return {
      role: 'unknown',
      detail: "This login can't read pg_stat_replication.",
      replicas: [],
    };
  if (rows.length === 0)
    return {
      role: 'standalone',
      detail: 'No replicas are connected.',
      replicas: [],
    };
  return {
    role: 'primary',
    detail: `${rows.length} replica(s) connected.`,
    replicas: rows.map((row) => ({
      name: str(row.name) || 'replica',
      state: str(row.state),
      lagSeconds: num(row.lag),
    })),
  };
}

export async function pgActivity(
  pool: Pool,
  flavour: EngineFlavour = PLAIN,
): Promise<EngineActivity> {
  return readOnly(pool, async (client) => {
    const notes: string[] = [];
    const running = await all(
      client,
      `SELECT pid, usename AS user, datname AS database,
              coalesce(host(client_addr), 'local') AS client, state,
              coalesce(wait_event_type || ': ' || wait_event, '') AS waiting,
              EXTRACT(EPOCH FROM now() - coalesce(query_start, backend_start))::bigint AS age,
              query
         FROM pg_stat_activity
        WHERE pid <> pg_backend_pid()
          AND backend_type = 'client backend'
          AND state IS DISTINCT FROM 'idle'
        ORDER BY query_start NULLS LAST`,
    );
    if (running.some((row) => str(row.query) === '<insufficient privilege>'))
      notes.push(
        "Other accounts' statements are hidden from this login. Grant it pg_read_all_stats to see them.",
      );

    const version =
      num(
        (
          await all(
            client,
            `SELECT current_setting('server_version_num')::int AS v`,
          )
        )[0]?.v,
      ) ?? 0;
    return {
      running: running.map((row) => ({
        id: str(row.pid),
        user: str(row.user),
        database: str(row.database),
        client: str(row.client),
        state: str(row.state),
        waiting: str(row.waiting),
        ageSeconds: num(row.age),
        query:
          str(row.query) === '<insufficient privilege>'
            ? ''
            : cutQuery(str(row.query)),
      })),
      slow: flavour.unsupported.slowQueries
        ? {
            available: false,
            source: '',
            howToEnable: flavour.unsupported.slowQueries,
            queries: [],
          }
        : await pgSlow(client, version),
      notes,
    };
  });
}

const PG_SLOW_HOW =
  "Add pg_stat_statements to shared_preload_libraries in postgresql.conf, restart PostgreSQL, then run CREATE EXTENSION pg_stat_statements; in this database. It records every statement's count and time, with values replaced by $1, $2…";

async function pgSlow(
  client: PoolClient,
  version: number,
): Promise<SlowQueries> {
  const installed = await all(
    client,
    `SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'`,
  );
  if (installed.length === 0)
    return {
      available: false,
      source: 'pg_stat_statements',
      howToEnable: PG_SLOW_HOW,
      queries: [],
    };
  const total = version >= PG13 ? 'total_exec_time' : 'total_time';
  const mean = version >= PG13 ? 'mean_exec_time' : 'mean_time';
  const rows = await maybe(
    client,
    `SELECT query, calls, ${total} AS total, ${mean} AS mean, rows
       FROM pg_stat_statements ORDER BY ${total} DESC LIMIT ${SLOW_QUERIES_SHOWN}`,
  );
  if (rows === null)
    return {
      available: false,
      source: 'pg_stat_statements',
      howToEnable:
        "pg_stat_statements is installed, but it isn't loaded (shared_preload_libraries) or this login may not read it. Grant pg_read_all_stats to see every account's statements.",
      queries: [],
    };
  return {
    available: true,
    source: 'pg_stat_statements',
    howToEnable: '',
    queries: rows.map((row) => ({
      query: cutQuery(str(row.query)),
      calls: num(row.calls) ?? 0,
      totalMs: Math.round((num(row.total) ?? 0) * 100) / 100,
      meanMs: Math.round((num(row.mean) ?? 0) * 100) / 100,
      rows: num(row.rows),
    })),
  };
}

/**
 * pg_cancel_backend stops the statement and keeps the session;
 * pg_terminate_backend ends the session (and rolls back its transaction).
 * Both need superuser, the same role, or pg_signal_backend.
 */
export async function pgEndQuery(
  pool: Pool,
  id: string,
  mode: EndQueryMode,
): Promise<boolean> {
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0)
    throw new DatabaseError(
      'query_failed',
      'That is not a PostgreSQL process id.',
    );
  const fn =
    mode === 'terminate' ? 'pg_terminate_backend' : 'pg_cancel_backend';
  try {
    const result = await pool.query<{ ok: boolean }>(`SELECT ${fn}($1) AS ok`, [
      pid,
    ]);
    return result.rows[0]?.ok === true;
  } catch (error) {
    if ((error as { code?: string }).code === INSUFFICIENT_PRIVILEGE) {
      throw new DatabaseError(
        'query_failed',
        "This login may not stop other accounts' queries. Grant it pg_signal_backend (GRANT pg_signal_backend TO <login>;) or use a superuser connection.",
      );
    }
    throw error;
  }
}

export async function pgUsers(pool: Pool): Promise<EngineUsers> {
  return readOnly(pool, async (client) => {
    // pg_roles is readable by everyone and never shows a password hash.
    const rows = await all(
      client,
      `SELECT r.rolname AS name, r.rolcanlogin AS login, r.rolsuper AS super,
              r.rolcreatedb AS createdb, r.rolcreaterole AS createrole,
              r.rolreplication AS replication, r.rolbypassrls AS bypassrls,
              r.rolconnlimit AS connlimit, r.rolvaliduntil AS valid,
              coalesce(array_to_string(ARRAY(
                SELECT b.rolname FROM pg_auth_members m JOIN pg_roles b ON b.oid = m.roleid
                 WHERE m.member = r.oid ORDER BY b.rolname), ', '), '') AS member_of
         FROM pg_roles r
        WHERE r.rolname !~ '^pg_'
        ORDER BY r.rolcanlogin DESC, r.rolname`,
    );
    return { users: rows.map(pgUser), notes: [] };
  });
}

export function pgUser(row: Row): DatabaseUser {
  const attributes: string[] = [];
  if (row.createdb === true) attributes.push('create databases');
  if (row.createrole === true) attributes.push('create roles');
  if (row.replication === true) attributes.push('replication');
  if (row.bypassrls === true) attributes.push('bypass row security');
  const limit = num(row.connlimit);
  if (limit !== null && limit >= 0)
    attributes.push(`at most ${limit} connections`);
  if (row.valid !== null && row.valid !== undefined)
    attributes.push(`password valid until ${str(row.valid)}`);
  const member = str(row.member_of);
  if (member !== '') attributes.push(`member of ${member}`);
  return {
    name: str(row.name),
    host: '',
    canLogin: row.login === true,
    superuser: row.super === true,
    attributes,
  };
}
