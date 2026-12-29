/**
 * Sampling rates (PLAN.md §2.4): fast only while someone watches the live
 * dashboard, slow otherwise so an idle panel costs next to nothing.
 */
export const LIVE_SAMPLE_INTERVAL_MS = 2_000;
export const IDLE_SAMPLE_INTERVAL_MS = 60_000;

/** One history point per minute, kept 24 h (ROLLUP_TIERS keep longer, coarser copies). */
export const HISTORY_INTERVAL_MS = 60_000;
export const HISTORY_RETENTION_MS = 24 * 60 * 60_000;

/**
 * Timers never fire exactly on time, so a history point is due once the
 * interval has nearly passed. Half a live tick keeps the cadence at one point
 * per minute instead of slipping to one every 62 seconds.
 */
export const HISTORY_DUE_TOLERANCE_MS = LIVE_SAMPLE_INTERVAL_MS / 2;

/** How often rows older than the retention window are deleted. */
export const HISTORY_PRUNE_INTERVAL_MS = 10 * 60_000;

/**
 * Rows are keyed by server so multi-server mode (post-v1) can share the
 * table. A single install only ever writes this id.
 */
export const LOCAL_SERVER_ID = 'local';

/** The series kept in history, one row each per minute. */
export const HISTORY_METRICS = [
  'cpu',
  'memory_used',
  'swap_used',
  'load_1',
  'net_rx',
  'net_tx',
  'disk_read',
  'disk_write',
] as const;
export type HistoryMetric = (typeof HISTORY_METRICS)[number];

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Coarser copies of the minute points (Phase 6), so a month of history
 * stays small: 24 h of minutes, 7 days of 5-minute averages, 30 days of
 * hourly ones. Each tier is averaged from the one before it, which still
 * holds the whole bucket when the roll-up runs.
 */
export const ROLLUP_TIERS = [
  {
    resolutionMs: 5 * 60_000,
    sourceResolutionMs: HISTORY_INTERVAL_MS,
    sourceRetentionMs: HISTORY_RETENTION_MS,
    retentionMs: 7 * DAY_MS,
  },
  {
    resolutionMs: HOUR_MS,
    sourceResolutionMs: 5 * 60_000,
    sourceRetentionMs: 7 * DAY_MS,
    retentionMs: 30 * DAY_MS,
  },
] as const;
export type RollupTier = (typeof ROLLUP_TIERS)[number];

/** How often the roll-up runs; the same cadence as the minute prune. */
export const ROLLUP_INTERVAL_MS = 10 * 60_000;

/**
 * After the first run, each roll-up re-averages this many of its newest
 * buckets: enough to cover a bucket that was still open last time, cheap
 * because INSERT OR REPLACE overwrites the same rows.
 */
export const ROLLUP_LOOKBACK_BUCKETS = 3;

/**
 * Ranges the history endpoint serves, shortest first: how far back each
 * reaches and which resolution it reads (one chart is ~300-1,400 points).
 */
export const HISTORY_RANGES = {
  '1h': { spanMs: HOUR_MS, resolutionMs: HISTORY_INTERVAL_MS },
  '6h': { spanMs: 6 * HOUR_MS, resolutionMs: HISTORY_INTERVAL_MS },
  '24h': { spanMs: DAY_MS, resolutionMs: HISTORY_INTERVAL_MS },
  '7d': { spanMs: 7 * DAY_MS, resolutionMs: 5 * 60_000 },
  '30d': { spanMs: 30 * DAY_MS, resolutionMs: HOUR_MS },
} as const;
export type HistoryRange = keyof typeof HISTORY_RANGES;
export const HISTORY_RANGE_NAMES = Object.keys(
  HISTORY_RANGES,
) as HistoryRange[];

/** Process list limits. */
export const PROCESS_SORTS = ['cpu', 'memory'] as const;
export type ProcessSort = (typeof PROCESS_SORTS)[number];
export const PROCESS_LIMIT_DEFAULT = 15;
export const PROCESS_LIMIT_MAX = 50;

/**
 * CPU use per process is the change in its CPU time between two readings.
 * A reading older than this is too stale to compare against, so a fresh pair
 * is taken PROCESS_BASELINE_GAP_MS apart.
 */
export const PROCESS_BASELINE_MAX_AGE_MS = 30_000;
export const PROCESS_BASELINE_GAP_MS = 500;

/** Longest command line returned per process. */
export const PROCESS_COMMAND_MAX_LENGTH = 512;

/** System facts barely change; ask the helper again after this long. */
export const SYSTEM_INFO_CACHE_MS = 10 * 60_000;

/** /etc/passwd is re-read at most this often when naming process owners. */
export const USER_NAMES_CACHE_MS = 60_000;

/**
 * How long the dashboard's SSH activity (security.ssh) is reused: scanning
 * a day of sshd's journal on a server bots hammer takes a moment, and the
 * numbers barely move in a minute.
 */
export const SSH_SECURITY_CACHE_MS = 60_000;

/**
 * How long the pending-updates count (system.updates) is reused. Every open
 * tab's top bar asks; the helper's own answer only changes when apt's state
 * does. Short, so the count drops soon after the updates are installed.
 */
export const SERVER_UPDATES_CACHE_MS = 30_000;
