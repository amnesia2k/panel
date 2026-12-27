import { num, type EngineOverview } from './health';

type Catalog = (sql: string) => Promise<Array<Record<string, unknown>>>;

/**
 * A file past this share of free pages has room to give back with VACUUM
 * (after many deletes). Under it, VACUUM isn't worth the full rewrite.
 */
const FREE_PAGES_WARN_SHARE = 0.25;

function str(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : '';
}

/**
 * SQLite is a file, not a server: no uptime, connections, users or
 * replication. What's worth knowing is its size, how much of it is free
 * space, and its journal mode (WAL lets readers and a writer work at once).
 */
export async function sqliteOverview(
  catalog: Catalog,
): Promise<EngineOverview> {
  // The table-valued pragma functions read without changing anything, and
  // the helper runs one statement per call: one query, one worker.
  const row =
    (
      await catalog(
        `SELECT sqlite_version() AS version,
                (SELECT page_count FROM pragma_page_count()) AS pages,
                (SELECT page_size FROM pragma_page_size()) AS page_size,
                (SELECT freelist_count FROM pragma_freelist_count()) AS free,
                (SELECT journal_mode FROM pragma_journal_mode()) AS journal`,
      )
    )[0] ?? {};
  const pages = num(row.pages);
  const pageSize = num(row.page_size);
  const free = num(row.free);
  const bytes = pages !== null && pageSize !== null ? pages * pageSize : null;
  const freeShare = pages && free !== null ? free / pages : null;
  const journal = str(row.journal).toLowerCase();
  return {
    version: `SQLite ${str(row.version)}`,
    uptimeSeconds: null,
    databases: [{ name: 'main', bytes }],
    connections: null,
    health: [
      {
        label: 'Free space inside the file',
        value: freeShare === null ? null : Math.round(freeShare * 10_000) / 100,
        unit: 'percent',
        hint: 'Pages left empty by deleted rows. SQLite reuses them, but the file never shrinks on its own; VACUUM gives the space back (it rewrites the whole file, so stop the app first on a big one).',
        warn: freeShare !== null && freeShare >= FREE_PAGES_WARN_SHARE,
      },
      {
        label: 'Journal mode',
        value: journal || null,
        unit: 'text',
        hint: 'wal lets the app read while another process writes; delete (the default) makes readers wait for a writer. Apps that serve web requests usually want wal.',
        warn: false,
      },
    ],
    replication: {
      role: 'standalone',
      detail: 'SQLite is a single file; it has no replication of its own.',
      replicas: [],
    },
    notes: [],
  };
}
