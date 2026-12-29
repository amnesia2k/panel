import { Inject, Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { DATABASE } from '../../../db/database';
import { LOCAL_SERVER_ID } from '../../monitoring/monitoring.constants';
import type { FilePin, FilePinsRepository } from './file-pins.repository';

/** Pins in SQLite (migration 7), keyed by server so multi-server can share it. */
@Injectable()
export class SqliteFilePinsRepository implements FilePinsRepository {
  constructor(@Inject(DATABASE) private readonly db: DatabaseSync) {}

  list(account: string): FilePin[] {
    const rows = this.db
      .prepare(
        'SELECT path, created_at FROM file_pins WHERE server_id = ? AND account = ? ORDER BY created_at, path',
      )
      .all(LOCAL_SERVER_ID, account);
    return rows.map((row) => ({
      path: typeof row.path === 'string' ? row.path : '',
      createdAt: Number(row.created_at ?? 0),
    }));
  }

  add(account: string, path: string, createdAt: number): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO file_pins (server_id, account, path, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(LOCAL_SERVER_ID, account, path, createdAt);
  }

  remove(account: string, path: string): boolean {
    const result = this.db
      .prepare(
        'DELETE FROM file_pins WHERE server_id = ? AND account = ? AND path = ?',
      )
      .run(LOCAL_SERVER_ID, account, path);
    return Number(result.changes) > 0;
  }

  count(account: string): number {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS n FROM file_pins WHERE server_id = ? AND account = ?',
      )
      .get(LOCAL_SERVER_ID, account);
    return Number(row?.n ?? 0);
  }
}
