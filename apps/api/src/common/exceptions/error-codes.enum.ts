/**
 * Numeric error codes, grouped by range. The frontend switches on these, never
 * on message text. Add a JSDoc line to every new code saying what the client
 * should do about it.
 *
 * 1xxx auth · 2xxx validation · 3xxx resource (31xx, 32xx... per feature)
 * 4xxx provider · 8xxx idempotency · 9xxx system
 */
export enum ErrorCodes {
  // ─── 1xxx Auth ───────────────────────────────────────────
  /** Access token missing, invalid or expired: refresh, then retry once. */
  UNAUTHORIZED = 1001,
  INVALID_CREDENTIALS = 1002,
  SESSION_REVOKED = 1003,
  INSUFFICIENT_PERMISSIONS = 1004,
  /** The panel isn't claimed yet: show the claim-token field and retry. */
  CLAIM_REQUIRED = 1005,
  /** Destructive action: ask for the password (POST /auth/reauth), then retry. */
  REAUTH_REQUIRED = 1006,
  /** This account may not use the panel (root while allow_root is off). */
  LOGIN_NOT_ALLOWED = 1007,
  /** Missing or wrong X-CSRF-Token, or a cross-site Origin: reload the session. */
  CSRF_REJECTED = 1008,
  /** The client IP is not in access.ip_allowlist. */
  IP_NOT_ALLOWED = 1009,
  /**
   * The password was right and the account has two-step login: show the
   * code field and send the login again with totpCode (also sent when the
   * code was wrong; the message says which).
   */
  TOTP_REQUIRED = 1010,

  // ─── 2xxx Validation ─────────────────────────────────────
  VALIDATION_ERROR = 2001,
  /** Rejected by the XSS pipe: show the message, don't retry. */
  INVALID_INPUT = 2002,

  // ─── 3xxx Resources ──────────────────────────────────────
  RESOURCE_NOT_FOUND = 3001,
  RESOURCE_ALREADY_EXISTS = 3002,
  /**
   * The action clashes with the server's current state (another job is
   * running, or the server changed since the plan): show the message and
   * offer to plan again.
   */
  RESOURCE_CONFLICT = 3003,

  // ─── 4xxx Providers ──────────────────────────────────────
  PROVIDER_ERROR = 4001,
  PROVIDER_TIMEOUT = 4002,
  PROVIDER_UNAVAILABLE = 4003,
  PROVIDER_INVALID_RESPONSE = 4004,

  // ─── 41xx Databases (the user's own databases, Phase 7) ──
  /** The database refused the login: ask for the right user name and password. */
  DATABASE_WRONG_PASSWORD = 4101,
  /** No answer from the database: check host, port, that it runs, the firewall. */
  DATABASE_UNREACHABLE = 4102,
  /** The database needs TLS: offer to set TLS to require or verify. */
  DATABASE_TLS_REQUIRED = 4103,
  /** The certificate couldn't be verified: offer a CA certificate, or "require". */
  DATABASE_TLS_UNVERIFIED = 4104,
  /** That database doesn't exist on the server: check its name. */
  DATABASE_MISSING = 4105,
  /** The network guard refused the address (private, metadata): show why. */
  DATABASE_NETWORK_REFUSED = 4106,
  /** The query hit the connection's time limit and was stopped. */
  DATABASE_TIMEOUT = 4107,
  /** The query was stopped with Cancel. Nothing to show but a note. */
  DATABASE_CANCELLED = 4108,
  /** A read-only connection refused a change: say so, don't retry. */
  DATABASE_READ_ONLY = 4109,
  /** The database refused the query (syntax, missing table): show its message. */
  DATABASE_QUERY_FAILED = 4110,
  /**
   * The statement may destroy data (DROP, TRUNCATE, DELETE/UPDATE without
   * WHERE): show details.reason and ask for details.confirmName typed into
   * `confirm`, then send it again.
   */
  DATABASE_CONFIRM_REQUIRED = 4111,
  /**
   * A change would have touched more rows than it was meant to, so it was
   * rolled back: reload the rows and try again.
   */
  DATABASE_CHANGE_GUARD = 4112,
  /** The change can't be made this way (no primary key, a view, an unknown column): show why. */
  DATABASE_CHANGE_REFUSED = 4113,
  /**
   * The SSH tunnel failed: the jump host refused the key, didn't answer,
   * or wouldn't forward to the database. Show the message; nothing to retry.
   */
  DATABASE_SSH_FAILED = 4120,
  /**
   * The jump host's key isn't the pinned one: details.seenHostKey is the
   * new fingerprint. Never connect; ask the admin to check it on the jump
   * host before replacing the saved one.
   */
  DATABASE_SSH_HOST_KEY_CHANGED = 4121,
  /**
   * The engine's driver comes in a driver pack that isn't installed yet:
   * details.pack names it; an admin can install it (POST
   * /databases/driver-packs/:name/install), then try again.
   */
  DRIVER_PACK_REQUIRED = 4130,
  /** A driver pack's signature or checksum didn't match, or it was malformed: nothing was installed. */
  DRIVER_PACK_REFUSED = 4131,
  /** A driver pack couldn't be fetched (no release for this build, offline): say why. */
  DRIVER_PACK_UNAVAILABLE = 4132,

  // ─── 8xxx Idempotency ────────────────────────────────────
  IDEMPOTENCY_KEY_REQUIRED = 8001,
  /** Same key, different payload: generate a new key. */
  IDEMPOTENCY_KEY_REUSED = 8002,
  IDEMPOTENCY_IN_PROGRESS = 8003,

  // ─── 9xxx System ─────────────────────────────────────────
  RATE_LIMITED = 9001,
  UNEXPECTED_ERROR = 9999,
}
