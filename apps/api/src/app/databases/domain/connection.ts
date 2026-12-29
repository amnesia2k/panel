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
  // ─── SSH tunnel (Phase 7.5) ──────────────────────────────
  // Optional so code that builds a connection without a tunnel needn't
  // name them; the repository always fills them ('' = no tunnel).
  /** The jump host, as typed; '' when the connection goes straight to the database. */
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  /** AES-GCM ciphertext of the private key. Never leaves the API. */
  sshKeyCiphertext?: string;
  /** AES-GCM ciphertext of the key's passphrase; '' when it has none. */
  sshPassphraseCiphertext?: string;
  /** The jump host's key fingerprint, pinned when it was first confirmed ("SHA256:…"). */
  sshHostKey?: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** Reached through a jump host: its host is the database as the jump host sees it, not this server. */
export function isTunnelled(
  connection: Pick<SavedConnection, 'sshHost'>,
): boolean {
  return (connection.sshHost ?? '') !== '';
}

/**
 * The connection reaches a database on this server (a socket, the
 * loopback, or a SQLite file): the helper may dump it or ask apt about it.
 * 127.0.0.1 through a tunnel is the jump host's own database, not this
 * server's, so a tunnelled connection never is.
 */
export function onThisServer(
  connection: Pick<SavedConnection, 'engine' | 'socket' | 'host' | 'sshHost'>,
): boolean {
  if (isTunnelled(connection)) return false;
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
