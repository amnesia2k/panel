import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, type Migration } from './migrations';

/** DI token for the open SQLite database. */
export const DATABASE = Symbol('DATABASE');

/** File name inside storage.data_dir. */
export const DATABASE_FILE = 'panel.db';

/** How long a write waits for a lock before failing (ms). */
const BUSY_TIMEOUT_MS = 5_000;

/**
 * Opens the panel database and brings the schema up to date.
 *
 * Node's built-in SQLite is used instead of better-sqlite3 so nothing native
 * is compiled or downloaded on the user's server (AGENTS.md › This project).
 * The file holds session secrets, so the folder and file are owner-only.
 */
export function openDatabase(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = join(dataDir, DATABASE_FILE);
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec(
    `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`,
  );
  migrate(db, MIGRATIONS);
  return db;
}

/** Applies every migration not yet recorded, each in its own transaction. */
export function migrate(
  db: DatabaseSync,
  migrations: readonly Migration[],
): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT',
  );
  const applied = new Set(
    db
      .prepare('SELECT id FROM schema_migrations')
      .all()
      .map((row) => Number(row.id)),
  );
  const record = db.prepare(
    'INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)',
  );
  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    db.exec('BEGIN');
    try {
      db.exec(migration.sql);
      record.run(migration.id, migration.name, Date.now());
      db.exec('COMMIT');
    } catch (error: unknown) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
