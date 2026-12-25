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

  // ─── 8xxx Idempotency ────────────────────────────────────
  IDEMPOTENCY_KEY_REQUIRED = 8001,
  /** Same key, different payload: generate a new key. */
  IDEMPOTENCY_KEY_REUSED = 8002,
  IDEMPOTENCY_IN_PROGRESS = 8003,

  // ─── 9xxx System ─────────────────────────────────────────
  RATE_LIMITED = 9001,
  UNEXPECTED_ERROR = 9999,
}
