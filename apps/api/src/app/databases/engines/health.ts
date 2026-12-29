/**
 * Health and administration (Phase 7.4, PLAN.md 5.9.7): what an engine
 * reports about itself, as opposed to the data inside it. Every method on
 * the adapter is optional (database-engine.ts HealthMethods), so an engine
 * without users (Memcached) or without running queries to list (SQLite)
 * simply doesn't offer that tab.
 *
 * Shapes are engine-neutral and every data model fills the same ones:
 * relational (postgresql.health.ts, mysql.health.ts, sqlite.health.ts),
 * Redis and Valkey (redis.health.ts: INFO, CLIENT LIST, SLOWLOG GET,
 * CLIENT KILL ID), MongoDB (mongodb.health.ts: serverStatus,
 * listDatabases, hello / replSetGetStatus, currentOp, killOp, the
 * profiler's system.profile) and Memcached (memcached.health.ts: stats).
 */

export type HealthUnit = 'percent' | 'count' | 'bytes' | 'seconds' | 'text';

/** One number worth watching, with a word on how to read it. */
export interface HealthFigure {
  label: string;
  /** null when the engine couldn't say (no rights, no traffic yet). */
  value: number | string | null;
  unit: HealthUnit;
  /** How to read it, in a sentence: what good looks like. */
  hint: string;
  /** The value is outside what's usually healthy. */
  warn: boolean;
}

export interface DatabaseSize {
  name: string;
  /** null when the login may not read it (or the engine doesn't say, like Redis). */
  bytes: number | null;
  /** Keys or documents in it, for engines that count those instead of bytes. */
  items?: number | null;
}

export type ReplicationRole = 'primary' | 'replica' | 'standalone' | 'unknown';

export interface ReplicaInfo {
  name: string;
  state: string;
  /** How far behind, in seconds, when the engine reports it. */
  lagSeconds: number | null;
}

export interface ReplicationInfo {
  role: ReplicationRole;
  /** A sentence: "Replaying from 10.0.0.5, 2 s behind", or why it's unknown. */
  detail: string;
  replicas: ReplicaInfo[];
}

export interface EngineOverview {
  version: string;
  uptimeSeconds: number | null;
  databases: DatabaseSize[];
  connections: { used: number; max: number | null } | null;
  health: HealthFigure[];
  replication: ReplicationInfo;
  /** Things the login couldn't read, and what to grant to see them. */
  notes: string[];
}

/**
 * A newer package of the engine than the one installed, for engines a
 * panel recipe installed on this server (the helper's databases.updates,
 * from apt's own candidate). Filled by the service, not the adapter.
 */
export interface EngineUpdate {
  package: string;
  installed: string;
  candidate: string;
  /** The candidate stays on the installed major version (a minor or patch update). */
  sameMajor: boolean;
}

/** The Overview tab: the engine's own figures plus the update check. */
export interface OverviewResponse extends EngineOverview {
  /** null when nothing newer is packaged, or the panel didn't install it. */
  update: EngineUpdate | null;
}

export interface RunningQuery {
  /** The engine's id for the session (a PostgreSQL pid, a MySQL thread id). */
  id: string;
  user: string;
  database: string;
  client: string;
  /** active, idle in transaction, Query, Sleep... as the engine says. */
  state: string;
  /** What it waits on (a lock, I/O), or ''. */
  waiting: string;
  ageSeconds: number | null;
  /** The statement, cut for display; '' when the login can't see it. */
  query: string;
}

export interface SlowQuery {
  query: string;
  calls: number;
  totalMs: number;
  meanMs: number;
  rows: number | null;
}

export interface SlowQueries {
  /** The engine records slow queries and the login may read them. */
  available: boolean;
  /** Where they come from: "pg_stat_statements", "performance_schema". */
  source: string;
  /** When not available: how to turn it on. */
  howToEnable: string;
  queries: SlowQuery[];
}

export interface EngineActivity {
  running: RunningQuery[];
  slow: SlowQueries;
  notes: string[];
}

/** cancel: stop the statement, keep the session. terminate: end the session. */
export type EndQueryMode = 'cancel' | 'terminate';

export interface DatabaseUser {
  name: string;
  /** Where it may log in from, for engines that tie accounts to hosts. */
  host: string;
  canLogin: boolean;
  superuser: boolean;
  /** Short words: "create databases", "replication", "member of app_rw"… */
  attributes: string[];
}

export interface EngineUsers {
  users: DatabaseUser[];
  notes: string[];
}

/** Statements shown in the activity list are cut here (they can be huge). */
export const ACTIVITY_QUERY_CHARS = 2_000;
/** Slow queries listed, worst first. */
export const SLOW_QUERIES_SHOWN = 20;
/** Health reads are small catalog queries: their own limit, not the connection's. */
export const HEALTH_TIMEOUT_MS = 10_000;

export function cutQuery(text: string): string {
  return text.length > ACTIVITY_QUERY_CHARS
    ? `${text.slice(0, ACTIVITY_QUERY_CHARS)}…`
    : text;
}

/** A number from a driver value (bigint columns come back as strings). */
export function num(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** hits / (hits + misses) as a percent, null with no traffic yet. */
export function hitRatio(
  hits: number | null,
  misses: number | null,
): number | null {
  if (hits === null || misses === null) return null;
  const total = hits + misses;
  if (total <= 0) return null;
  return Math.round((hits / total) * 10_000) / 100;
}

/**
 * A cache hit rate under this is worth a look: the working set doesn't fit
 * in memory and reads go to disk. 99% is the usual rule of thumb for
 * OLTP databases; analytics workloads run lower and that's fine.
 */
export const HIT_RATE_WARN_PERCENT = 99;
/** Connections above this share of the limit risk refusing new ones. */
export const CONNECTIONS_WARN_SHARE = 0.8;

/** Connections in use as a share of the limit, for a warning. */
export function connectionsWarn(used: number, max: number | null): boolean {
  return max !== null && max > 0 && used / max >= CONNECTIONS_WARN_SHARE;
}
