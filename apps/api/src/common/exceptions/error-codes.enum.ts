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

  // ─── 2xxx Validation ─────────────────────────────────────
  VALIDATION_ERROR = 2001,
  /** Rejected by the XSS pipe: show the message, don't retry. */
  INVALID_INPUT = 2002,

  // ─── 3xxx Resources ──────────────────────────────────────
  RESOURCE_NOT_FOUND = 3001,
  RESOURCE_ALREADY_EXISTS = 3002,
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
