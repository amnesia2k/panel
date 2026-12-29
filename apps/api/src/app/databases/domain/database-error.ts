/**
 * What went wrong talking to a database, in words a person can act on.
 * Every adapter's driver errors end up as one of these, with the message
 * cleaned of anything secret (drivers sometimes echo the connection
 * string, and a wrong-password error mustn't repeat the password).
 */
export type DatabaseErrorKind =
  | 'wrong_password'
  | 'unreachable'
  | 'tls_required'
  | 'tls_unverified'
  | 'database_missing'
  | 'network_refused'
  | 'timeout'
  | 'cancelled'
  | 'read_only'
  | 'ssh_failed'
  | 'ssh_host_key_changed'
  | 'query_failed';

export class DatabaseError extends Error {
  override readonly name = 'DatabaseError';

  constructor(
    readonly kind: DatabaseErrorKind,
    message: string,
  ) {
    super(message);
  }
}

const FALLBACK: Record<DatabaseErrorKind, string> = {
  wrong_password:
    'The database refused the login: wrong user name or password.',
  unreachable:
    "The database didn't answer. Check the host and port, that it is running, and that a firewall lets the panel in.",
  tls_required:
    'The database needs an encrypted (TLS) connection. Set TLS to "require" or "verify".',
  tls_unverified:
    'The database\'s certificate couldn\'t be verified. Add its CA certificate, or choose "require" to encrypt without checking it.',
  database_missing: "That database doesn't exist on the server.",
  network_refused: 'The panel refused to connect to that address.',
  timeout:
    'The query ran longer than the time limit and was stopped. Narrow it down or raise the limit in the connection settings.',
  cancelled: 'The query was stopped.',
  read_only:
    'This connection is read-only, so the database refused the change.',
  ssh_failed: "The SSH tunnel through the jump host couldn't be opened.",
  ssh_host_key_changed:
    "The jump host's key isn't the one saved for this connection, so the panel didn't connect.",
  query_failed: 'The database refused the query.',
};

const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ETIMEDOUT',
  'ECONNRESET',
  'EAI_AGAIN',
  'ENOENT', // a Unix socket that isn't there
  'PROTOCOL_CONNECTION_LOST',
]);

const TLS_UNVERIFIED_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** PostgreSQL SQLSTATE codes. */
const PG_CODES: Record<string, DatabaseErrorKind> = {
  '28P01': 'wrong_password',
  '28000': 'wrong_password',
  '3D000': 'database_missing',
  '25006': 'read_only',
  '57014': 'timeout', // statement_timeout or a cancel; refined by the caller
};

/** MySQL / MariaDB error numbers. */
const MYSQL_ERRNOS: Record<number, DatabaseErrorKind> = {
  1045: 'wrong_password',
  1044: 'wrong_password', // access denied to that database
  1049: 'database_missing',
  1792: 'read_only',
  3024: 'timeout', // MySQL max_execution_time
  1969: 'timeout', // MariaDB max_statement_time
  1317: 'cancelled', // KILL QUERY
  3159: 'tls_required', // require_secure_transport
};

/** MongoDB server error codes. */
const MONGO_CODES: Record<number, DatabaseErrorKind> = {
  18: 'wrong_password', // AuthenticationFailed
  50: 'timeout', // MaxTimeMSExpired
  11601: 'cancelled', // Interrupted (killOp)
};

interface DriverError {
  code?: unknown;
  errno?: unknown;
  message?: unknown;
  name?: unknown;
}

/** MongoDB's driver names every error class Mongo…Error. */
function mongoKind(driver: DriverError, raw: string): DatabaseErrorKind | null {
  const name = typeof driver.name === 'string' ? driver.name : '';
  if (!name.startsWith('Mongo')) return null;
  if (typeof driver.code === 'number') {
    const kind = MONGO_CODES[driver.code];
    if (kind) return kind;
  }
  if (/certificate|self[- ]signed/i.test(raw)) return 'tls_unverified';
  if (
    /^Mongo(ServerSelection|Network|NetworkTimeout|TopologyClosed)Error$/.test(
      name,
    )
  ) {
    return 'unreachable';
  }
  return null;
}

/**
 * Redis and Valkey answer a failed login with these, whatever the client:
 * the reply code at the start, or the wording anywhere in a wrapped message.
 */
const REDIS_AUTH =
  /(?:^(?:WRONGPASS|NOAUTH)\b)|(?:invalid (?:username-password pair|password))/i;

function asDriverError(error: unknown): DriverError {
  return typeof error === 'object' && error !== null ? error : {};
}

/** Removes passwords and credential-bearing URLs from a driver message. */
export function scrubSecrets(
  message: string,
  secrets: readonly string[],
): string {
  let text = message.replace(
    /[a-z][a-z0-9+.-]*:\/\/[^\s'"]*@[^\s'"]*/gi,
    '[connection string]',
  );
  for (const secret of secrets) {
    if (secret.length >= 3) text = text.split(secret).join('********');
  }
  // Keep a message one screen long.
  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
}

/**
 * Maps a driver error. Messages the database wrote for the query (a syntax
 * error, a missing column) are kept, scrubbed, since they say how to fix
 * it; connection failures get the plain sentence instead.
 */
export function toDatabaseError(
  error: unknown,
  secrets: readonly string[],
): DatabaseError {
  if (error instanceof DatabaseError) {
    return new DatabaseError(error.kind, scrubSecrets(error.message, secrets));
  }
  const driver = asDriverError(error);
  const code = typeof driver.code === 'string' ? driver.code : '';
  const errno = typeof driver.errno === 'number' ? driver.errno : undefined;
  const raw = typeof driver.message === 'string' ? driver.message : '';
  const message = scrubSecrets(raw, secrets);

  const mongo = mongoKind(driver, raw);
  if (mongo) return new DatabaseError(mongo, FALLBACK[mongo]);
  if (REDIS_AUTH.test(raw)) {
    return new DatabaseError('wrong_password', FALLBACK.wrong_password);
  }

  const pgKind = PG_CODES[code];
  if (pgKind === 'timeout' && /cancel.*user request/i.test(raw)) {
    return new DatabaseError('cancelled', FALLBACK.cancelled);
  }
  if (pgKind) {
    return new DatabaseError(
      pgKind,
      pgKind === 'read_only' ? FALLBACK.read_only : FALLBACK[pgKind],
    );
  }
  const mysqlKind = errno !== undefined ? MYSQL_ERRNOS[errno] : undefined;
  if (mysqlKind) return new DatabaseError(mysqlKind, FALLBACK[mysqlKind]);

  if (
    UNREACHABLE_CODES.has(code) ||
    /connection terminated|timeout expired|connect ETIMEDOUT|^Connection is closed|max retries per request/i.test(
      raw,
    )
  ) {
    return new DatabaseError('unreachable', FALLBACK.unreachable);
  }
  if (
    TLS_UNVERIFIED_CODES.has(code) ||
    /self[- ]signed certificate|unable to verify/i.test(raw)
  ) {
    return new DatabaseError('tls_unverified', FALLBACK.tls_unverified);
  }
  if (
    /no pg_hba\.conf entry .*(no encryption|SSL off)|SSL connection is required|requires? (an? )?(secure|SSL)/i.test(
      raw,
    )
  ) {
    return new DatabaseError('tls_required', FALLBACK.tls_required);
  }
  if (/does not support SSL|server does not support SSL/i.test(raw)) {
    return new DatabaseError(
      'tls_required',
      'The database has no TLS. Set TLS to "disable" for it (only on this server or a private network).',
    );
  }
  return new DatabaseError('query_failed', message || FALLBACK.query_failed);
}

export function fallbackMessage(kind: DatabaseErrorKind): string {
  return FALLBACK[kind];
}
