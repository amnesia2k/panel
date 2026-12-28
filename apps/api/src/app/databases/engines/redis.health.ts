import type { Redis } from 'ioredis';
import { DatabaseError } from '../domain/database-error';
import {
  HEALTH_TIMEOUT_MS,
  SLOW_QUERIES_SHOWN,
  cutQuery,
  hitRatio,
  num,
  type EngineActivity,
  type EngineOverview,
  type ReplicationInfo,
  type RunningQuery,
  type SlowQueries,
} from './health';

/**
 * Redis and Valkey health (Phase 7.4): INFO for the overview, CLIENT LIST
 * and SLOWLOG GET for activity, CLIENT KILL ID to end a client. INFO,
 * CLIENT and SLOWLOG are in the @dangerous / @admin ACL categories, which
 * the panel's own read-only account doesn't have on purpose; each read
 * that the login may not run becomes a note, not a failed page.
 */

/** Memory above this share of maxmemory starts evicting keys or refusing writes. */
export const REDIS_MEMORY_WARN_SHARE = 0.9;
/** SLOWLOG reports microseconds. */
const MICROS_PER_MS = 1_000;

/** "NOPERM this user has no permissions to run the 'info' command". */
const NO_PERMISSION = /NOPERM|no permissions/i;

function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(new DatabaseError('timeout', 'Redis took too long to answer.')),
      HEALTH_TIMEOUT_MS,
    );
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

function text(value: unknown): string {
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint')
    return String(value);
  return '';
}

/** A read the login may lack: null on NOPERM, any other error thrown. */
async function maybe<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await withTimeout(work());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (NO_PERMISSION.test(message)) return null;
    throw error;
  }
}

/** INFO's "name:value" lines, every section in one map. */
export function parseInfo(info: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of info.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line === '' || line.startsWith('#')) continue;
    const at = line.indexOf(':');
    if (at > 0) out.set(line.slice(0, at), line.slice(at + 1));
  }
  return out;
}

/** "keys=3,expires=0,avg_ttl=0" and "ip=10.0.0.2,port=6379,state=online" → a map. */
export function parseFields(value: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of value.split(',')) {
    const at = part.indexOf('=');
    if (at > 0) out.set(part.slice(0, at), part.slice(at + 1));
  }
  return out;
}

export function redisReplication(info: Map<string, string>): ReplicationInfo {
  const role = info.get('role');
  if (role === 'slave' || role === 'replica') {
    const source = `${info.get('master_host') ?? '?'}:${info.get('master_port') ?? '?'}`;
    const link = info.get('master_link_status') ?? 'unknown';
    const lastIo = num(info.get('master_last_io_seconds_ago'));
    return {
      role: 'replica',
      detail:
        `Replicating from ${source}, link ${link}` +
        (lastIo === null || lastIo < 0 ? '.' : `, last heard ${lastIo} s ago.`),
      replicas: [],
    };
  }
  if (role !== 'master') {
    return { role: 'unknown', detail: 'Redis did not say.', replicas: [] };
  }
  const replicas = [...info.entries()]
    .filter(([name]) => /^slave\d+$/.test(name))
    .map(([, value]) => {
      const fields = parseFields(value);
      return {
        name: `${fields.get('ip') ?? '?'}:${fields.get('port') ?? '?'}`,
        state: fields.get('state') ?? 'unknown',
        lagSeconds: num(fields.get('lag')),
      };
    });
  return replicas.length > 0
    ? {
        role: 'primary',
        detail: `${replicas.length} replica${replicas.length === 1 ? '' : 's'} copy this server.`,
        replicas,
      }
    : {
        role: 'standalone',
        detail: 'No replicas copy this server.',
        replicas: [],
      };
}

/** The overview from INFO's answer (pure, so it is tested without a server). */
export function redisOverviewFrom(
  info: Map<string, string>,
  version: string,
): EngineOverview {
  const used = num(info.get('used_memory'));
  const max = num(info.get('maxmemory'));
  const policy = info.get('maxmemory_policy') ?? '';
  const hits = num(info.get('keyspace_hits'));
  const misses = num(info.get('keyspace_misses'));
  const hitRate = hitRatio(hits, misses);
  const clients = num(info.get('connected_clients')) ?? 0;
  const maxClients = num(info.get('maxclients'));
  const memoryShare =
    used !== null && max !== null && max > 0
      ? Math.round((used / max) * 10_000) / 100
      : null;
  const lastSave = info.get('rdb_last_bgsave_status');
  const databases = [...info.entries()]
    .filter(([name]) => /^db\d+$/.test(name))
    .map(([name, value]) => ({
      name,
      bytes: null,
      items: num(parseFields(value).get('keys')),
    }));
  return {
    version,
    uptimeSeconds: num(info.get('uptime_in_seconds')),
    databases,
    connections: { used: clients, max: maxClients },
    health: [
      {
        label: 'Memory used',
        value: used,
        unit: 'bytes',
        hint:
          max !== null && max > 0
            ? `Of a ${Math.round(max / 1024 / 1024)} MB limit (maxmemory), ${memoryShare}% used. At the limit Redis ${policy === 'noeviction' ? 'refuses writes (maxmemory-policy noeviction)' : `removes keys (maxmemory-policy ${policy || 'unknown'})`}.`
            : 'No memory limit is set (maxmemory 0): Redis grows until the server runs out of RAM. Set maxmemory on a shared server.',
        warn:
          memoryShare !== null && memoryShare >= REDIS_MEMORY_WARN_SHARE * 100,
      },
      {
        label: 'Evicted keys',
        value: num(info.get('evicted_keys')),
        unit: 'count',
        hint: 'Keys removed since the start to stay under maxmemory. Normal for a cache; for data you need to keep it means Redis is too small.',
        warn: false,
      },
      {
        label: 'Keyspace hit rate',
        value: hitRate,
        unit: 'percent',
        hint: 'Share of key reads that found the key, since the start. A cache well below 80% may be keyed or sized wrong; for other uses it says little.',
        warn: false,
      },
      {
        label: 'Last save to disk',
        value: lastSave ?? null,
        unit: 'text',
        hint: 'Whether the last background save (RDB snapshot) worked. "err" usually means the disk is full or Redis may not write its folder.',
        warn: lastSave !== undefined && lastSave !== 'ok',
      },
    ],
    replication: redisReplication(info),
    notes: [],
  };
}

export async function redisOverview(
  client: Redis,
  version: string,
): Promise<EngineOverview> {
  const raw = await maybe(() => client.info());
  if (raw === null) {
    return {
      version,
      uptimeSeconds: null,
      databases: [],
      connections: null,
      health: [],
      replication: {
        role: 'unknown',
        detail: 'This login may not run INFO.',
        replicas: [],
      },
      notes: [
        "This login may not run INFO (it is in Redis's @dangerous ACL category), so only the version is shown. The panel's own read-only account leaves it out on purpose; connect with an administrator login to see memory, clients and replication.",
      ],
    };
  }
  const info = parseInfo(raw);
  const overview = redisOverviewFrom(info, version);
  if (overview.connections && overview.connections.max === null) {
    // Older servers keep maxclients out of INFO: CONFIG has it.
    const config = await maybe(
      () => client.call('CONFIG', 'GET', 'maxclients') as Promise<unknown[]>,
    ).catch(() => null);
    overview.connections.max = num(text(config?.[1]));
  }
  return overview;
}

export interface RedisClientInfo {
  id: string;
  addr: string;
  name: string;
  ageSeconds: number | null;
  idleSeconds: number | null;
  flags: string;
  db: string;
  cmd: string;
  user: string;
}

/** CLIENT LIST: one client a line, "key=value" pairs split by spaces. */
export function parseClientList(reply: string): RedisClientInfo[] {
  const clients: RedisClientInfo[] = [];
  for (const raw of reply.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    const fields = new Map<string, string>();
    for (const part of line.split(' ')) {
      const at = part.indexOf('=');
      if (at > 0) fields.set(part.slice(0, at), part.slice(at + 1));
    }
    const id = fields.get('id');
    if (!id) continue;
    clients.push({
      id,
      addr: fields.get('addr') ?? '',
      name: fields.get('name') ?? '',
      ageSeconds: num(fields.get('age')),
      idleSeconds: num(fields.get('idle')),
      flags: fields.get('flags') ?? '',
      db: fields.get('db') ?? '',
      cmd: fields.get('cmd') ?? '',
      user: fields.get('user') ?? '',
    });
  }
  return clients;
}

/** A client as the Activity tab lists it: the command name only, never its arguments. */
export function clientRow(client: RedisClientInfo): RunningQuery {
  const flags = client.flags;
  const kind = flags.includes('M')
    ? 'primary link'
    : flags.includes('S')
      ? 'replica'
      : flags.includes('P')
        ? 'subscribed'
        : flags.includes('x')
          ? 'in MULTI'
          : 'connected';
  return {
    id: client.id,
    user: client.user,
    database: client.db === '' ? '' : `db${client.db}`,
    client: client.name ? `${client.addr} (${client.name})` : client.addr,
    state:
      client.idleSeconds === null
        ? kind
        : `${kind}, idle ${client.idleSeconds} s`,
    waiting: flags.includes('b') ? 'a blocking command (BLPOP, XREAD…)' : '',
    ageSeconds: client.ageSeconds,
    query: client.cmd === 'NULL' ? '' : client.cmd,
  };
}

/** SLOWLOG GET entries: [id, unix time, microseconds, [args], addr, name]. */
export function slowlogQueries(reply: unknown): SlowQueries['queries'] {
  if (!Array.isArray(reply)) return [];
  return reply.flatMap((entry: unknown) => {
    if (!Array.isArray(entry)) return [];
    const micros = num(text(entry[2])) ?? 0;
    const args = Array.isArray(entry[3]) ? entry[3].map(text) : [];
    const ms = Math.round((micros / MICROS_PER_MS) * 100) / 100;
    return [
      {
        query: cutQuery(args.join(' ')),
        calls: 1,
        totalMs: ms,
        meanMs: ms,
        rows: null,
      },
    ];
  });
}

const SLOWLOG_HOW =
  "The slow log is on by default (commands over 10 ms, slowlog-log-slower-than), but reading it needs SLOWLOG, in Redis's @admin ACL category. Connect with an administrator login to see it.";

export async function redisActivity(client: Redis): Promise<EngineActivity> {
  const notes: string[] = [];
  const own = await maybe(() => client.call('CLIENT', 'ID'));
  const list = await maybe(() => client.call('CLIENT', 'LIST'));
  const running =
    list === null
      ? []
      : parseClientList(text(list))
          .filter((c) => c.id !== text(own))
          .sort((a, b) => (b.ageSeconds ?? 0) - (a.ageSeconds ?? 0))
          .map(clientRow);
  if (list === null)
    notes.push(
      "This login may not run CLIENT LIST (Redis's @admin ACL category), so the connected clients aren't shown.",
    );
  else
    notes.push(
      'Redis runs one command at a time, so these are its connected clients and the last command each ran (never its arguments). Ending one closes that client; the app reconnects.',
    );
  const slowlog = await maybe(() =>
    client.call('SLOWLOG', 'GET', SLOW_QUERIES_SHOWN),
  );
  const slow: SlowQueries =
    slowlog === null
      ? {
          available: false,
          source: 'SLOWLOG',
          howToEnable: SLOWLOG_HOW,
          queries: [],
        }
      : {
          available: true,
          source: 'SLOWLOG',
          howToEnable: '',
          queries: slowlogQueries(slowlog),
        };
  return { running, slow, notes };
}

/**
 * CLIENT KILL ID closes one client. There is no "stop the command and
 * keep the client" in Redis (it runs one command at a time), so only
 * terminate is offered. The panel's own client is refused: closing it
 * would only make the page reconnect.
 */
export async function redisEndClient(
  client: Redis,
  id: string,
): Promise<boolean> {
  if (!/^\d+$/.test(id))
    throw new DatabaseError('query_failed', 'That is not a Redis client id.');
  const own = await maybe(() => client.call('CLIENT', 'ID'));
  if (text(own) === id)
    throw new DatabaseError(
      'query_failed',
      "That is the panel's own connection.",
    );
  const killed = await maybe(() => client.call('CLIENT', 'KILL', 'ID', id));
  if (killed === null)
    throw new DatabaseError(
      'query_failed',
      "This login may not close other clients. It needs CLIENT KILL (Redis's @admin ACL category).",
    );
  return Number(killed) > 0;
}
