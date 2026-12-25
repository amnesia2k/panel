/** Session limits (PLAN.md §6). The helper's tickets use the same numbers. */
export const SESSION_IDLE_MS = 30 * 60_000;
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60_000;

/**
 * How often an active session is written back and its helper ticket
 * refreshed. Once a minute keeps the idle timers in step without a write
 * per request.
 */
export const SESSION_TOUCH_INTERVAL_MS = 60_000;

/**
 * `__Host-` makes the browser refuse the cookie unless it is Secure, has
 * Path=/ and no Domain, so a sibling subdomain can't plant or read it. It
 * needs HTTPS, so plain-HTTP development uses the bare name.
 */
export const SESSION_COOKIE_SECURE = '__Host-panel_session';
export const SESSION_COOKIE_DEV = 'panel_session';

/** Header the web app echoes the session's CSRF token in. */
export const CSRF_HEADER = 'x-csrf-token';

/** Random bytes in session ids and CSRF tokens (256 bits). */
export const TOKEN_BYTES = 32;

/** Same rule as the helper (Debian NAME_REGEX). */
export const USERNAME_PATTERN = /^[a-z_][a-z0-9_-]{0,30}\$?$/;
export const PASSWORD_MAX_LENGTH = 1024;
export const CLAIM_TOKEN_MAX_LENGTH = 128;
/** A 6-digit code or a recovery code ("abcde-fghjk"), with room for spaces. */
export const TOTP_CODE_MAX_LENGTH = 32;
/** New passwords: the helper's (and the admin-user recipe's) limits. */
export const NEW_PASSWORD_MIN_LENGTH = 10;
export const NEW_PASSWORD_MAX_LENGTH = 128;

/** Longest User-Agent kept with a session, shown in Settings › Sessions. */
export const USER_AGENT_MAX_LENGTH = 256;

/**
 * Login throttling. Per IP and per username: after FREE_FAILURES failures
 * each further failure doubles the lockout, from BASE up to MAX. Counts
 * reset after a success, or after RESET_AFTER_MS without failures.
 */
export const LOGIN_THROTTLE = {
  ip: { freeFailures: 10 },
  username: { freeFailures: 5 },
  baseLockoutMs: 30_000,
  maxLockoutMs: 15 * 60_000,
  resetAfterMs: 60 * 60_000,
  /** Bounds memory when an attacker sprays many IPs or usernames. */
  maxKeys: 10_000,
} as const;
