import { Inject, Injectable } from '@nestjs/common';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { ROLES, type Role } from '../../../common/auth/request-session';
import { DATABASE } from '../../../db/database';
import type { Session } from '../domain/session';
import type { SessionsRepository } from './sessions.repository';

type Row = Record<string, SQLOutputValue>;

function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== 'string')
    throw new Error(`sessions.${column} is not text`);
  return value;
}

function time(row: Row, column: string): Date {
  const value = row[column];
  if (typeof value !== 'number' && typeof value !== 'bigint') {
    throw new Error(`sessions.${column} is not an integer`);
  }
  return new Date(Number(value));
}

function role(row: Row): Role {
  const value = text(row, 'role');
  if (!(ROLES as readonly string[]).includes(value))
    throw new Error('sessions.role is invalid');
  return value as Role;
}

function toSession(row: Row): Session {
  return {
    idHash: text(row, 'id_hash'),
    username: text(row, 'username'),
    role: role(row),
    helperTicket: text(row, 'helper_ticket'),
    csrfToken: text(row, 'csrf_token'),
    remoteIp: text(row, 'remote_ip'),
    userAgent: text(row, 'user_agent'),
    createdAt: time(row, 'created_at'),
    lastSeenAt: time(row, 'last_seen_at'),
    expiresAt: time(row, 'expires_at'),
  };
}

/** Sessions in the panel's SQLite file. Every query is parameterized. */
@Injectable()
export class SqliteSessionsRepository implements SessionsRepository {
  constructor(@Inject(DATABASE) private readonly db: DatabaseSync) {}

  create(s: Session): void {
    this.db
      .prepare(
        `INSERT INTO sessions (id_hash, username, role, helper_ticket, csrf_token, remote_ip, user_agent, created_at, last_seen_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.idHash,
        s.username,
        s.role,
        s.helperTicket,
        s.csrfToken,
        s.remoteIp,
        s.userAgent,
        s.createdAt.getTime(),
        s.lastSeenAt.getTime(),
        s.expiresAt.getTime(),
      );
  }

  findByIdHash(idHash: string): Session | undefined {
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE id_hash = ?')
      .get(idHash);
    return row ? toSession(row) : undefined;
  }

  touch(idHash: string, lastSeenAt: Date): void {
    this.db
      .prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?')
      .run(lastSeenAt.getTime(), idHash);
  }

  delete(idHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash);
  }

  listActive(now: Date, idleBefore: Date, username?: string): Session[] {
    const rows =
      username === undefined
        ? this.db
            .prepare(
              'SELECT * FROM sessions WHERE expires_at > ? AND last_seen_at > ? ORDER BY last_seen_at DESC',
            )
            .all(now.getTime(), idleBefore.getTime())
        : this.db
            .prepare(
              'SELECT * FROM sessions WHERE expires_at > ? AND last_seen_at > ? AND username = ? ORDER BY last_seen_at DESC',
            )
            .all(now.getTime(), idleBefore.getTime(), username);
    return rows.map(toSession);
  }

  deleteByUsername(username: string, keepIdHash = ''): number {
    const result = this.db
      .prepare('DELETE FROM sessions WHERE username = ? AND id_hash != ?')
      .run(username, keepIdHash);
    return Number(result.changes);
  }

  deleteExpired(now: Date, idleBefore: Date): number {
    const result = this.db
      .prepare(
        'DELETE FROM sessions WHERE expires_at <= ? OR last_seen_at <= ?',
      )
      .run(now.getTime(), idleBefore.getTime());
    return Number(result.changes);
  }
}
