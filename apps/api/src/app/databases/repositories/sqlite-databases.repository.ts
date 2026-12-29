import { Inject, Injectable } from '@nestjs/common';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { DATABASE } from '../../../db/database';
import {
  isSupportedEngine,
  TLS_MODES,
  type TlsMode,
} from '../databases.constants';
import type {
  QueryHistoryEntry,
  SavedConnection,
  SavedQuery,
} from '../domain/connection';
import type { DatabasesRepository } from './databases.repository';

type Row = Record<string, SQLOutputValue>;

function text(row: Row, column: string): string {
  const value = row[column];
  return typeof value === 'string' ? value : '';
}

function num(row: Row, column: string): number {
  const value = row[column];
  return typeof value === 'number' || typeof value === 'bigint'
    ? Number(value)
    : 0;
}

function toConnection(row: Row): SavedConnection | undefined {
  const engine = text(row, 'engine');
  // An engine from a newer panel version (after a rollback) is skipped.
  if (!isSupportedEngine(engine)) return undefined;
  const tls = text(row, 'tls_mode');
  return {
    id: text(row, 'id'),
    serverId: text(row, 'server_id'),
    name: text(row, 'name'),
    engine,
    host: text(row, 'host'),
    port: num(row, 'port'),
    socket: text(row, 'socket'),
    database: text(row, 'database'),
    username: text(row, 'username'),
    tlsMode: (TLS_MODES as readonly string[]).includes(tls)
      ? (tls as TlsMode)
      : 'verify',
    caCert: text(row, 'ca_cert'),
    readOnly: num(row, 'read_only') === 1,
    allowPrivate: num(row, 'allow_private') === 1,
    sqlitePath: text(row, 'sqlite_path'),
    statementTimeoutMs: num(row, 'statement_timeout_ms'),
    authSource: text(row, 'auth_source'),
    secretCiphertext: text(row, 'secret_ciphertext'),
    sshHost: text(row, 'ssh_host'),
    sshPort: num(row, 'ssh_port'),
    sshUser: text(row, 'ssh_user'),
    sshKeyCiphertext: text(row, 'ssh_key_ciphertext'),
    sshPassphraseCiphertext: text(row, 'ssh_passphrase_ciphertext'),
    sshHostKey: text(row, 'ssh_host_key'),
    createdBy: text(row, 'created_by'),
    createdAt: num(row, 'created_at'),
    updatedAt: num(row, 'updated_at'),
  };
}

function toHistory(row: Row): QueryHistoryEntry {
  return {
    id: num(row, 'id'),
    connectionId: text(row, 'connection_id'),
    account: text(row, 'account'),
    statement: text(row, 'statement_redacted'),
    durationMs: num(row, 'duration_ms'),
    rowCount: num(row, 'row_count'),
    createdAt: num(row, 'created_at'),
  };
}

function toSavedQuery(row: Row): SavedQuery {
  return {
    id: text(row, 'id'),
    connectionId: text(row, 'connection_id'),
    account: text(row, 'account'),
    name: text(row, 'name'),
    statement: text(row, 'statement'),
    createdAt: num(row, 'created_at'),
  };
}

@Injectable()
export class SqliteDatabasesRepository implements DatabasesRepository {
  constructor(@Inject(DATABASE) private readonly db: DatabaseSync) {}

  listConnections(serverId: string): SavedConnection[] {
    return this.db
      .prepare(
        'SELECT * FROM database_connections WHERE server_id = ? ORDER BY name COLLATE NOCASE, id',
      )
      .all(serverId)
      .map(toConnection)
      .filter(
        (connection): connection is SavedConnection => connection !== undefined,
      );
  }

  findConnection(id: string): SavedConnection | undefined {
    const row = this.db
      .prepare('SELECT * FROM database_connections WHERE id = ?')
      .get(id);
    return row ? toConnection(row) : undefined;
  }

  saveConnection(c: SavedConnection): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO database_connections
           (id, server_id, name, engine, host, port, socket, database, username, tls_mode, ca_cert,
            read_only, allow_private, sqlite_path, statement_timeout_ms, auth_source, secret_ciphertext,
            ssh_host, ssh_port, ssh_user, ssh_key_ciphertext, ssh_passphrase_ciphertext, ssh_host_key,
            created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        c.id,
        c.serverId,
        c.name,
        c.engine,
        c.host,
        c.port,
        c.socket,
        c.database,
        c.username,
        c.tlsMode,
        c.caCert,
        c.readOnly ? 1 : 0,
        c.allowPrivate ? 1 : 0,
        c.sqlitePath,
        c.statementTimeoutMs,
        c.authSource,
        c.secretCiphertext,
        c.sshHost ?? '',
        c.sshPort ?? 0,
        c.sshUser ?? '',
        c.sshKeyCiphertext ?? '',
        c.sshPassphraseCiphertext ?? '',
        c.sshHostKey ?? '',
        c.createdBy,
        c.createdAt,
        c.updatedAt,
      );
  }

  deleteConnection(id: string): boolean {
    this.db
      .prepare('DELETE FROM database_query_history WHERE connection_id = ?')
      .run(id);
    this.db
      .prepare('DELETE FROM database_saved_queries WHERE connection_id = ?')
      .run(id);
    const result = this.db
      .prepare('DELETE FROM database_connections WHERE id = ?')
      .run(id);
    return Number(result.changes) > 0;
  }

  addHistory(entry: Omit<QueryHistoryEntry, 'id'>, keep: number): void {
    this.db
      .prepare(
        `INSERT INTO database_query_history
           (connection_id, account, statement_redacted, duration_ms, row_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.connectionId,
        entry.account,
        entry.statement,
        entry.durationMs,
        entry.rowCount,
        entry.createdAt,
      );
    this.db
      .prepare(
        `DELETE FROM database_query_history WHERE account = ? AND id NOT IN
           (SELECT id FROM database_query_history WHERE account = ? ORDER BY id DESC LIMIT ?)`,
      )
      .run(entry.account, entry.account, keep);
  }

  listHistory(
    account: string,
    connectionId: string,
    limit: number,
  ): QueryHistoryEntry[] {
    return this.db
      .prepare(
        'SELECT * FROM database_query_history WHERE account = ? AND connection_id = ? ORDER BY id DESC LIMIT ?',
      )
      .all(account, connectionId, limit)
      .map(toHistory);
  }

  listSavedQueries(account: string, connectionId: string): SavedQuery[] {
    return this.db
      .prepare(
        'SELECT * FROM database_saved_queries WHERE account = ? AND connection_id = ? ORDER BY name COLLATE NOCASE',
      )
      .all(account, connectionId)
      .map(toSavedQuery);
  }

  saveQuery(query: SavedQuery): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO database_saved_queries (id, connection_id, account, name, statement, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        query.id,
        query.connectionId,
        query.account,
        query.name,
        query.statement,
        query.createdAt,
      );
  }

  deleteSavedQuery(account: string, id: string): boolean {
    const result = this.db
      .prepare(
        'DELETE FROM database_saved_queries WHERE account = ? AND id = ?',
      )
      .run(account, id);
    return Number(result.changes) > 0;
  }
}
