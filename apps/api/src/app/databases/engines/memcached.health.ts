import { hitRatio, num, type EngineOverview } from './health';

/**
 * Memcached health (Phase 7.4): `stats` and `stats settings`, which any
 * client may read. Memcached has no accounts, no queries to list and no
 * replication, so the overview is its only health tab.
 */

/** Memory above this share of the limit means the cache is full and evicting. */
export const MEMCACHED_MEMORY_WARN_PERCENT = 95;

/** The overview from both stats answers (pure, tested without a server). */
export function memcachedOverviewFrom(
  stats: Record<string, string>,
  settings: Record<string, string>,
): EngineOverview {
  const bytes = num(stats.bytes);
  const limit = num(stats.limit_maxbytes);
  const share =
    bytes !== null && limit !== null && limit > 0
      ? Math.round((bytes / limit) * 10_000) / 100
      : null;
  const hitRate = hitRatio(num(stats.get_hits), num(stats.get_misses));
  return {
    version: `Memcached ${stats.version ?? ''}`.trim(),
    uptimeSeconds: num(stats.uptime),
    databases: [{ name: 'cache', bytes, items: num(stats.curr_items) }],
    connections: {
      used: num(stats.curr_connections) ?? 0,
      max: num(settings.maxconns),
    },
    health: [
      {
        label: 'Memory used',
        value: share,
        unit: 'percent',
        hint:
          limit === null
            ? 'Share of the memory limit (-m) in use.'
            : `Share of the ${Math.round(limit / 1024 / 1024)} MB limit (-m) in use. A full cache is normal: Memcached then drops the least recently used items.`,
        warn: share !== null && share >= MEMCACHED_MEMORY_WARN_PERCENT,
      },
      {
        label: 'Hit rate',
        value: hitRate,
        unit: 'percent',
        hint: 'Share of reads that found the key, since the start. Low means the cache is too small, or the app reads keys it never stored.',
        warn: false,
      },
      {
        label: 'Evictions',
        value: num(stats.evictions),
        unit: 'count',
        hint: 'Items dropped to make room, since the start. A fast climb with a low hit rate means the cache needs more memory.',
        warn: false,
      },
    ],
    replication: {
      role: 'standalone',
      detail: "Memcached doesn't replicate: each server is its own cache.",
      replicas: [],
    },
    notes: [],
  };
}
