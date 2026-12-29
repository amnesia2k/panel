import type { Pool, PoolClient } from 'pg';
import { DatabaseError } from '../domain/database-error';
import { flavourLabel, type EngineFlavour } from '../domain/flavour';
import {
  HEALTH_TIMEOUT_MS,
  cutQuery,
  num,
  type EndQueryMode,
  type EngineActivity,
  type EngineOverview,
  type HealthFigure,
} from './health';

/**
 * CockroachDB's Overview and Activity (Tier C, domain/flavour.ts). It
 * speaks PostgreSQL's protocol, but pg_stat_activity, pg_database_size,
 * pg_stat_database and pg_cancel_backend are missing or empty there: its
 * own crdb_internal views say what's running, and CANCEL QUERY stops it.
 */

type Row = Record<string, unknown>;

/** CockroachDB query ids are 128-bit hex. */
const QUERY_ID = /^[0-9a-f]{1,64}$/i;

function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint')
    return String(value);
  return JSON.stringify(value);
}

/**
 * Health reads on one connection with a short limit, outside a
 * transaction: a view this login can't read fails alone, without
 * aborting the reads after it.
 */
async function withClient<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SET statement_timeout = ${HEALTH_TIMEOUT_MS}`);
    return await work(client);
  } finally {
    await client.query('RESET statement_timeout').catch(() => undefined);
    client.release();
  }
}

async function maybe(
  client: PoolClient,
  sql: string,
  values: unknown[] = [],
): Promise<Row[] | null> {
  try {
    return (await client.query<Row>(sql, values)).rows;
  } catch {
    return null;
  }
}

export async function crdbOverview(
  pool: Pool,
  flavour: EngineFlavour,
): Promise<EngineOverview> {
  return withClient(pool, async (client) => {
    const notes: string[] = [];
    const databases =
      (await maybe(
        client,
        'SELECT database_name AS name FROM [SHOW DATABASES] ORDER BY 1',
      )) ?? [];
    if (flavour.unsupported.databaseSizes)
      notes.push(flavour.unsupported.databaseSizes);
    if (flavour.unsupported.uptime) notes.push(flavour.unsupported.uptime);

    const sessions = await maybe(
      client,
      'SELECT count(*) AS n FROM crdb_internal.cluster_sessions',
    );
    const used = sessions ? num(sessions[0]?.n) : null;

    const health: HealthFigure[] = [];
    // gossip_nodes needs VIEWCLUSTERMETADATA (or admin); without it the
    // figure is left out rather than shown as zero.
    const nodes = await maybe(
      client,
      'SELECT count(*) FILTER (WHERE is_live) AS live, count(*) AS total FROM crdb_internal.gossip_nodes',
    );
    if (nodes) {
      const live = num(nodes[0]?.live) ?? 0;
      const total = num(nodes[0]?.total) ?? 0;
      health.push({
        label: 'Live nodes',
        value: `${live} of ${total}`,
        unit: 'text',
        hint: 'Nodes in the cluster that are up. A node that stays down leaves its ranges with fewer copies until CockroachDB moves them.',
        warn: live < total,
      });
    } else {
      notes.push(
        'The node count needs the VIEWCLUSTERMETADATA privilege for this login.',
      );
    }

    return {
      version: flavourLabel(flavour),
      uptimeSeconds: null,
      databases: databases.map((row) => ({ name: str(row.name), bytes: null })),
      connections: used === null ? null : { used, max: null },
      health,
      replication: {
        role: 'unknown',
        detail: flavour.unsupported.replication ?? '',
        replicas: [],
      },
      notes,
    };
  });
}

export async function crdbActivity(
  pool: Pool,
  flavour: EngineFlavour,
): Promise<EngineActivity> {
  return withClient(pool, async (client) => {
    const own = str(
      (await client.query<Row>('SHOW session_id')).rows[0]?.session_id,
    );
    const rows = (
      await client.query<Row>(
        `SELECT query_id AS id, session_id AS session, user_name AS "user",
                client_address AS client, phase, application_name AS app,
                EXTRACT(EPOCH FROM (now() - start))::INT8 AS age, query
           FROM crdb_internal.cluster_queries
          ORDER BY start`,
      )
    ).rows.filter((row) => str(row.session) !== own);
    return {
      running: rows.map((row) => ({
        id: str(row.id),
        user: str(row.user),
        database: '',
        client: str(row.client),
        state: str(row.phase),
        waiting: str(row.app),
        ageSeconds: num(row.age),
        query: cutQuery(str(row.query)),
      })),
      slow: {
        available: false,
        source: 'crdb_internal',
        howToEnable: flavour.unsupported.slowQueries ?? '',
        queries: [],
      },
      notes: [
        "Without the VIEWACTIVITY privilege, this list only shows this login's own statements.",
      ],
    };
  });
}

/**
 * CANCEL QUERY stops one statement; CANCEL SESSION ends the session it
 * runs in. Another account's needs the CANCELQUERY privilege (or admin).
 */
export async function crdbEndQuery(
  pool: Pool,
  id: string,
  mode: EndQueryMode,
): Promise<boolean> {
  if (!QUERY_ID.test(id))
    throw new DatabaseError(
      'query_failed',
      'That is not a CockroachDB query id.',
    );
  try {
    if (mode === 'cancel') {
      await pool.query('CANCEL QUERY $1', [id]);
      return true;
    }
    const session = await pool.query<Row>(
      'SELECT session_id AS id FROM crdb_internal.cluster_queries WHERE query_id = $1',
      [id],
    );
    const sessionId = str(session.rows[0]?.id);
    if (sessionId === '') return false;
    await pool.query('CANCEL SESSION $1', [sessionId]);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/not found|no such|could not cancel/i.test(message)) return false;
    if (/privilege|permission/i.test(message)) {
      throw new DatabaseError(
        'query_failed',
        "This login may not stop other accounts' queries. Grant it CANCELQUERY (GRANT SYSTEM CANCELQUERY TO <login>;) or use an admin connection.",
      );
    }
    throw error;
  }
}
