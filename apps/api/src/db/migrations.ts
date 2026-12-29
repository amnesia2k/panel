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
  {
    id: 3,
    name: 'metric rollups',
    // 5-minute and hourly averages of the minute points (ROLLUP_TIERS), so
    // the 7- and 30-day charts read a few hundred rows instead of 43,000
    // minutes per metric. One table for both tiers, told apart by
    // resolution_ms; metric_rollups_ts serves each tier's retention delete.
    sql: `
      CREATE TABLE metric_rollups (
        server_id     TEXT NOT NULL,
        resolution_ms INTEGER NOT NULL,
        ts            INTEGER NOT NULL,
        metric        TEXT NOT NULL,
        value         REAL NOT NULL,
        PRIMARY KEY (server_id, resolution_ms, ts, metric)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX metric_rollups_ts ON metric_rollups (resolution_ms, ts);
    `,
  },
  {
    id: 4,
    name: 'alerts',
    // Alert rules, where alerts go, what is alerting now, and what was
    // sent (TODO.md › Phase 6). No CHECK on kinds, as with metrics: new
    // kinds arrive without rebuilding tables, and unknown ones are skipped.
    // alert_states survives a restart so an alert isn't sent twice; secret
    // is the SMTP password, bot token or webhook URL, never sent back to the
    // browser (the database file is readable by the panel account only).
    sql: `
      CREATE TABLE alert_rules (
        id               TEXT PRIMARY KEY,
        kind             TEXT NOT NULL,
        name             TEXT NOT NULL,
        threshold        REAL,
        duration_minutes INTEGER,
        target           TEXT NOT NULL DEFAULT '',
        enabled          INTEGER NOT NULL,
        created_at       INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE alert_channels (
        id         TEXT PRIMARY KEY,
        kind       TEXT NOT NULL,
        name       TEXT NOT NULL,
        settings   TEXT NOT NULL,
        secret     TEXT NOT NULL DEFAULT '',
        enabled    INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE alert_states (
        rule_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        since   INTEGER NOT NULL,
        message TEXT NOT NULL,
        PRIMARY KEY (rule_id, subject)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE alert_events (
        id        INTEGER PRIMARY KEY,
        rule_id   TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        subject   TEXT NOT NULL,
        state     TEXT NOT NULL,
        message   TEXT NOT NULL,
        at        INTEGER NOT NULL,
        delivered INTEGER NOT NULL,
        errors    TEXT NOT NULL DEFAULT ''
      ) STRICT;
    `,
  },
  {
    id: 5,
    name: 'database connections',
    // Saved database connections (TODO.md › Phase 7.1), each account's
    // query history and saved queries. secret_ciphertext is the password,
    // encrypted with a key kept outside this file (DatabaseSecretsService),
    // so a copy of panel.db alone doesn't give the logins away. No CHECK on
    // engine, as with metrics: engines arrive in later releases and the
    // repository skips ones it doesn't know. History keeps statements with
    // their values replaced by ? (redactStatement), never the values.
    sql: `
      CREATE TABLE database_connections (
        id                   TEXT PRIMARY KEY,
        server_id            TEXT NOT NULL,
        name                 TEXT NOT NULL,
        engine               TEXT NOT NULL,
        host                 TEXT NOT NULL DEFAULT '',
        port                 INTEGER NOT NULL DEFAULT 0,
        socket               TEXT NOT NULL DEFAULT '',
        database             TEXT NOT NULL DEFAULT '',
        username             TEXT NOT NULL DEFAULT '',
        tls_mode             TEXT NOT NULL CHECK (tls_mode IN ('disable', 'require', 'verify')),
        ca_cert              TEXT NOT NULL DEFAULT '',
        read_only            INTEGER NOT NULL,
        allow_private        INTEGER NOT NULL,
        sqlite_path          TEXT NOT NULL DEFAULT '',
        statement_timeout_ms INTEGER NOT NULL,
        secret_ciphertext    TEXT NOT NULL DEFAULT '',
        created_by           TEXT NOT NULL,
        created_at           INTEGER NOT NULL,
        updated_at           INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE database_query_history (
        id                 INTEGER PRIMARY KEY,
        connection_id      TEXT NOT NULL,
        account            TEXT NOT NULL,
        statement_redacted TEXT NOT NULL,
        duration_ms        INTEGER NOT NULL,
        row_count          INTEGER NOT NULL,
        created_at         INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX database_query_history_account ON database_query_history (account, id);
      CREATE TABLE database_saved_queries (
        id            TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL,
        account       TEXT NOT NULL,
        name          TEXT NOT NULL,
        statement     TEXT NOT NULL,
        created_at    INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX database_saved_queries_account ON database_saved_queries (account, connection_id);
    `,
  },
  {
    id: 6,
    name: 'database connection auth source',
    // MongoDB checks a login against one database (its authSource), often
    // admin while the data lives elsewhere (TODO.md › Phase 7.2). Empty
    // means the engine's own default; other engines ignore it.
    sql: `
      ALTER TABLE database_connections ADD COLUMN auth_source TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    id: 7,
    name: 'database connection ssh tunnel',
    // Reaching a database through a jump host with a key (TODO.md › 7.5).
    // The key and its passphrase are encrypted like the password; the
    // fingerprint pins the jump host's key, so a changed one is refused.
    sql: `
      ALTER TABLE database_connections ADD COLUMN ssh_host TEXT NOT NULL DEFAULT '';
      ALTER TABLE database_connections ADD COLUMN ssh_port INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE database_connections ADD COLUMN ssh_user TEXT NOT NULL DEFAULT '';
      ALTER TABLE database_connections ADD COLUMN ssh_key_ciphertext TEXT NOT NULL DEFAULT '';
      ALTER TABLE database_connections ADD COLUMN ssh_passphrase_ciphertext TEXT NOT NULL DEFAULT '';
      ALTER TABLE database_connections ADD COLUMN ssh_host_key TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    id: 8,
    name: 'file explorer pins',
    // Folders each account pinned in the file explorer's side list
    // (TODO.md › Phase 8.3). Only the path: access is checked by the helper
    // every time one is opened, as the account.
    sql: `
      CREATE TABLE file_pins (
        server_id  TEXT NOT NULL,
        account    TEXT NOT NULL,
        path       TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (server_id, account, path)
      ) STRICT;
    `,
  },
];
