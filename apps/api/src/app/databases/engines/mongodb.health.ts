import type { Document, MongoClient } from 'mongodb';
import { DatabaseError } from '../domain/database-error';
import {
  HEALTH_TIMEOUT_MS,
  SLOW_QUERIES_SHOWN,
  cutQuery,
  num,
  type EngineActivity,
  type EngineOverview,
  type HealthFigure,
  type ReplicationInfo,
  type RunningQuery,
  type SlowQueries,
} from './health';

/**
 * MongoDB health (Phase 7.4). buildInfo, hello and listDatabases answer
 * the panel's own readAnyDatabase account; serverStatus,
 * replSetGetStatus and other sessions' currentOp need clusterMonitor, and
 * killOp needs killop (clusterManager or hostManager). Each read the
 * login may not run becomes a note on the page.
 */

/** "not authorized on admin to execute command", Unauthorized (13). */
const UNAUTHORIZED = 13;
/** The WiredTiger cache past this share of its size evicts in the foreground: reads slow down. */
export const MONGO_CACHE_WARN_PERCENT = 95;
const BYTES_PER_MB = 1024 * 1024;

/** Turns a document into text for the page (Extended JSON, from the driver). */
export type DocText = (doc: unknown) => string;

function isUnauthorized(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown };
  return (
    e.code === UNAUTHORIZED ||
    (typeof e.message === 'string' &&
      /not authorized|unauthorized|requires authentication/i.test(e.message))
  );
}

/** A health command, given up after HEALTH_TIMEOUT_MS (a stuck server mustn't hang the page). */
async function command(
  client: MongoClient,
  database: string,
  body: Document,
): Promise<Document> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new DatabaseError('timeout', 'MongoDB took too long to answer.'),
        ),
      HEALTH_TIMEOUT_MS,
    );
  });
  return Promise.race([client.db(database).command(body), limit]).finally(() =>
    clearTimeout(timer),
  );
}

/** A command the login may lack: null when refused for rights. */
async function maybe(
  client: MongoClient,
  database: string,
  body: Document,
): Promise<Document | null> {
  try {
    return await command(client, database, body);
  } catch (error) {
    if (isUnauthorized(error)) return null;
    throw error;
  }
}

function str(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint')
    return String(value);
  return '';
}

/** The driver hands back Long and Double objects for some counters. */
function n(value: unknown): number | null {
  if (value !== null && typeof value === 'object' && 'toNumber' in value) {
    const toNumber = value.toNumber;
    if (typeof toNumber === 'function')
      return num((toNumber as () => number).call(value));
  }
  return num(value);
}

/** The figures from serverStatus (pure, tested without a server). */
export function mongoFigures(status: Document): HealthFigure[] {
  const ops = (status.opcounters ?? {}) as Record<string, unknown>;
  const cache = (status.wiredTiger as Document | undefined)?.cache as
    Record<string, unknown> | undefined;
  const inCache = n(cache?.['bytes currently in the cache']);
  const cacheMax = n(cache?.['maximum bytes configured']);
  const cacheShare =
    inCache !== null && cacheMax !== null && cacheMax > 0
      ? Math.round((inCache / cacheMax) * 10_000) / 100
      : null;
  const resident = n((status.mem as Document | undefined)?.resident);
  const opHint =
    'Since the server started (opcounters). Compare two visits to see the rate.';
  const figures: HealthFigure[] = [
    {
      label: 'Queries',
      value: n(ops.query),
      unit: 'count',
      hint: opHint,
      warn: false,
    },
    {
      label: 'Inserts',
      value: n(ops.insert),
      unit: 'count',
      hint: opHint,
      warn: false,
    },
    {
      label: 'Updates',
      value: n(ops.update),
      unit: 'count',
      hint: opHint,
      warn: false,
    },
    {
      label: 'Deletes',
      value: n(ops.delete),
      unit: 'count',
      hint: opHint,
      warn: false,
    },
    {
      label: 'Commands',
      value: n(ops.command),
      unit: 'count',
      hint: 'Everything else (aggregations, counts, index builds, the panel’s own reads), since the server started.',
      warn: false,
    },
  ];
  if (cacheShare !== null)
    figures.push({
      label: 'WiredTiger cache used',
      value: cacheShare,
      unit: 'percent',
      hint: 'How full the storage engine’s cache is. Around 80% is normal; near 100% reads wait while it evicts, and the data the app uses doesn’t fit in RAM.',
      warn: cacheShare >= MONGO_CACHE_WARN_PERCENT,
    });
  if (resident !== null)
    figures.push({
      label: 'Memory used',
      value: resident * BYTES_PER_MB,
      unit: 'bytes',
      hint: 'Resident memory of the mongod process. The cache takes about half the server’s RAM by default.',
      warn: false,
    });
  return figures;
}

/** Replication from hello (any client) and replSetGetStatus (clusterMonitor). */
export function mongoReplication(
  hello: Document,
  status: Document | null,
): ReplicationInfo {
  const setName = str(hello.setName);
  if (setName === '')
    return {
      role: 'standalone',
      detail: "This server isn't part of a replica set.",
      replicas: [],
    };
  const role =
    hello.isWritablePrimary === true || hello.ismaster === true
      ? 'primary'
      : hello.secondary === true
        ? 'replica'
        : 'unknown';
  if (!status)
    return {
      role,
      detail: `Replica set ${setName}. This login may not read the members' state (replSetGetStatus needs the clusterMonitor role).`,
      replicas: [],
    };
  const members = (
    Array.isArray(status.members) ? status.members : []
  ) as Document[];
  const primary = members.find((m) => m.stateStr === 'PRIMARY');
  const primaryTime =
    primary?.optimeDate instanceof Date ? primary.optimeDate.getTime() : null;
  return {
    role,
    detail: `Replica set ${setName}, ${members.length} member${members.length === 1 ? '' : 's'}.`,
    replicas: members.map((m) => ({
      name: str(m.name),
      state: str(m.stateStr),
      lagSeconds:
        primaryTime !== null && m.optimeDate instanceof Date
          ? Math.max(
              0,
              Math.round((primaryTime - m.optimeDate.getTime()) / 1000),
            )
          : null,
    })),
  };
}

export async function mongoOverview(
  client: MongoClient,
  version: string,
): Promise<EngineOverview> {
  const notes: string[] = [];
  const status = await maybe(client, 'admin', { serverStatus: 1 });
  if (!status)
    notes.push(
      "This login may not run serverStatus, so uptime, connections and operation counts aren't shown. Grant it the clusterMonitor role to see them: db.getSiblingDB('admin').grantRolesToUser('<login>', ['clusterMonitor']).",
    );
  const listed = await maybe(client, 'admin', {
    listDatabases: 1,
    authorizedDatabases: true,
  }).catch((error: unknown) => {
    // FerretDB refuses authorizedDatabases as an unknown field; without it,
    // it lists what the login may see.
    if (!/authorizedDatabases/.test((error as Error)?.message ?? ''))
      throw error;
    return maybe(client, 'admin', { listDatabases: 1 });
  });
  const databases = (
    (Array.isArray(listed?.databases) ? listed.databases : []) as Document[]
  ).map((d) => ({ name: str(d.name), bytes: n(d.sizeOnDisk) }));
  if (!listed) notes.push('This login may not list databases.');
  const hello = await command(client, 'admin', { hello: 1 });
  const replStatus =
    str(hello.setName) === ''
      ? null
      : await maybe(client, 'admin', { replSetGetStatus: 1 }).catch(() => null);
  const connections = status?.connections as Document | undefined;
  const current = n(connections?.current);
  const available = n(connections?.available);
  return {
    version,
    uptimeSeconds: status ? n(status.uptime) : null,
    databases,
    connections:
      current === null
        ? null
        : {
            used: current,
            // MongoDB reports what's left, not the limit.
            max: available === null ? null : current + available,
          },
    health: status ? mongoFigures(status) : [],
    replication: mongoReplication(hello, replStatus),
    notes,
  };
}

/** One operation from currentOp as the Activity tab lists it. */
export function opRow(op: Document, docText: DocText): RunningQuery {
  const users = Array.isArray(op.effectiveUsers)
    ? (op.effectiveUsers as Document[]).map((u) => str(u.user)).join(', ')
    : '';
  const ns = str(op.ns);
  const database = ns.includes('.') ? ns.slice(0, ns.indexOf('.')) : ns;
  const app = str(op.appName);
  return {
    id: str(op.opid),
    user: users,
    database,
    client: app ? `${str(op.client)} (${app})` : str(op.client),
    state: `${str(op.op) || 'op'}${op.active === false ? ', idle' : ''}`,
    waiting: op.waitingForLock === true ? 'a lock' : '',
    ageSeconds: n(op.secs_running),
    query: op.command ? cutQuery(docText(op.command)) : '',
  };
}

/** Operations a person would recognise: from a client, and not the panel's own currentOp. */
export function isClientOp(op: Document): boolean {
  if (!str(op.desc).startsWith('conn')) return false;
  const cmd = op.command as Document | undefined;
  return (
    !(cmd && 'currentOp' in cmd) &&
    !(
      cmd &&
      'aggregate' in cmd &&
      Array.isArray(cmd.pipeline) &&
      (cmd.pipeline as Document[]).some((stage) => '$currentOp' in stage)
    )
  );
}

const PROFILER_HOW = (database: string) =>
  `MongoDB's profiler is off for ${database || 'this database'}. Turn it on for slow operations only (it adds a little work to each): db.getSiblingDB('${database || 'app'}').setProfilingLevel(1, { slowms: 100 }). It needs the dbAdmin role on that database.`;

async function mongoSlow(
  client: MongoClient,
  database: string,
  docText: DocText,
): Promise<SlowQueries> {
  const source = `${database || 'the connection’s database'} system.profile`;
  if (database === '')
    return {
      available: false,
      source,
      howToEnable:
        "MongoDB's profiler is per database: name one in the connection's settings to see its slow operations.",
      queries: [],
    };
  const level = await maybe(client, database, { profile: -1 }).catch(
    () => null,
  );
  if (level && n(level.was) === 0)
    return {
      available: false,
      source,
      howToEnable: PROFILER_HOW(database),
      queries: [],
    };
  try {
    const docs = await client
      .db(database)
      .collection('system.profile')
      .find({}, { maxTimeMS: HEALTH_TIMEOUT_MS })
      .sort({ millis: -1 })
      .limit(SLOW_QUERIES_SHOWN)
      .toArray();
    return {
      available: true,
      source,
      howToEnable: '',
      queries: docs.map((d) => {
        const ms = n(d.millis) ?? 0;
        return {
          query: cutQuery(
            `${str(d.op)} ${str(d.ns)} ${d.command ? docText(d.command) : ''}`.trim(),
          ),
          calls: 1,
          totalMs: ms,
          meanMs: ms,
          rows: n(d.nreturned),
        };
      }),
    };
  } catch (error) {
    if (!isUnauthorized(error)) throw error;
    return {
      available: false,
      source,
      howToEnable: PROFILER_HOW(database),
      queries: [],
    };
  }
}

export async function mongoActivity(
  client: MongoClient,
  database: string,
  docText: DocText,
): Promise<EngineActivity> {
  const notes: string[] = [];
  let ops = await maybe(client, 'admin', { currentOp: 1, active: true });
  if (!ops) {
    // Without inprog, a login may still see its own operations.
    ops = await maybe(client, 'admin', {
      currentOp: 1,
      active: true,
      $ownOps: true,
    });
    notes.push(
      'This login may only see its own operations. Others need the inprog privilege (the clusterMonitor role).',
    );
  }
  const inprog = (Array.isArray(ops?.inprog) ? ops.inprog : []) as Document[];
  const running = inprog
    .filter(isClientOp)
    .sort((a, b) => (n(b.secs_running) ?? 0) - (n(a.secs_running) ?? 0))
    .map((op) => opRow(op, docText));
  return { running, slow: await mongoSlow(client, database, docText), notes };
}

/**
 * killOp asks the operation to stop at its next interrupt point; the
 * client's connection stays open, so only cancel is offered. killOp says
 * ok for an id that doesn't exist, so the operation is looked up first.
 */
export async function mongoKillOp(
  client: MongoClient,
  id: string,
): Promise<boolean> {
  if (!/^\d{1,10}$/.test(id))
    throw new DatabaseError(
      'query_failed',
      'That is not a MongoDB operation id.',
    );
  const opid = Number(id);
  const found =
    (await maybe(client, 'admin', { currentOp: 1, opid })) ??
    (await maybe(client, 'admin', { currentOp: 1, opid, $ownOps: true }));
  const inprog = Array.isArray(found?.inprog) ? found.inprog : [];
  if (inprog.length === 0) return false;
  const killed = await maybe(client, 'admin', { killOp: 1, op: opid });
  if (!killed)
    throw new DatabaseError(
      'query_failed',
      "This login may not stop other sessions' operations. It needs the killop privilege (the clusterManager or hostManager role).",
    );
  return true;
}
