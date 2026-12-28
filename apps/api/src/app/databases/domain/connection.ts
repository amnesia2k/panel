import type { SupportedEngine, TlsMode } from '../databases.constants';

/** A saved connection as stored (the secret still encrypted). */
export interface SavedConnection {
  id: string;
  serverId: string;
  name: string;
  engine: SupportedEngine;
  host: string;
  port: number;
  socket: string;
  database: string;
  username: string;
  tlsMode: TlsMode;
  caCert: string;
  readOnly: boolean;
  allowPrivate: boolean;
  sqlitePath: string;
  statementTimeoutMs: number;
  /** MongoDB: the database the login is checked against; '' for the default (admin, or the database). */
  authSource: string;
  /** AES-GCM ciphertext of the password; '' when there is none. Never leaves the API. */
  secretCiphertext: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/**
 * The connection reaches a database on this server (a socket, the
 * loopback, or a SQLite file): the helper may dump it or ask apt about it.
 */
export function onThisServer(
  connection: Pick<SavedConnection, 'engine' | 'socket' | 'host'>,
): boolean {
  return (
    connection.engine === 'sqlite' ||
    connection.socket !== '' ||
    LOOPBACK.has(connection.host)
  );
}

export interface QueryHistoryEntry {
  id: number;
  connectionId: string;
  account: string;
  statement: string;
  durationMs: number;
  rowCount: number;
  createdAt: number;
}

export interface SavedQuery {
  id: string;
  connectionId: string;
  account: string;
  name: string;
  statement: string;
  createdAt: number;
}
