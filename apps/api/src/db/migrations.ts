/**
 * Schema changes, applied in order at startup and recorded in
 * schema_migrations. Never edit a shipped migration: add a new one. Names
 * are written by hand (playbook › data layer) so the history reads as prose.
 */
export interface Migration {
  id: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    name: 'sessions',
    sql: `
      CREATE TABLE sessions (
        id_hash       TEXT PRIMARY KEY,
        username      TEXT NOT NULL,
        role          TEXT NOT NULL CHECK (role IN ('viewer', 'admin')),
        helper_ticket TEXT NOT NULL,
        csrf_token    TEXT NOT NULL,
        remote_ip     TEXT NOT NULL,
        user_agent    TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        last_seen_at  INTEGER NOT NULL,
        expires_at    INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX sessions_expires_at ON sessions (expires_at);
      CREATE INDEX sessions_username ON sessions (username);
    `,
  },
  {
    id: 2,
    name: 'metric history',
    // One narrow row per metric per minute (TODO.md › Phase 2). No CHECK on
    // metric: SQLite can't change a CHECK without rebuilding the table, and
    // new metrics are added often; the repository skips names it doesn't know.
    // The key starts with (server_id, ts) so chart reads walk it in order;
    // metrics_ts serves the retention delete, which spans every server.
    sql: `
      CREATE TABLE metrics (
        server_id TEXT NOT NULL,
        ts        INTEGER NOT NULL,
        metric    TEXT NOT NULL,
        value     REAL NOT NULL,
        PRIMARY KEY (server_id, ts, metric)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX metrics_ts ON metrics (ts);
    `,
  },
];
