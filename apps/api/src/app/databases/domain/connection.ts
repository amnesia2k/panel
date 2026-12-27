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
