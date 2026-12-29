/**
 * The API's numeric error codes the web app branches on (ENDPOINTS.md).
 * Branch on these, never on message text.
 */
export const API_ERROR_CODES = {
  unauthorized: 1001,
  invalidCredentials: 1002,
  insufficientPermissions: 1004,
  claimRequired: 1005,
  reauthRequired: 1006,
  loginNotAllowed: 1007,
  csrfRejected: 1008,
  ipNotAllowed: 1009,
  /** The password was right; the account needs its two-step code (or the code was wrong). */
  totpRequired: 1010,
  notFound: 3001,
  /** Clashes with the server's state (another job running, or the server changed since the preview). */
  conflict: 3003,
  /** A statement that may destroy data: type details.confirmName and send it again with `confirm`. */
  databaseConfirmRequired: 4111,
  /** A change would have touched more rows than it named, so it was rolled back. */
  databaseChangeGuard: 4112,
  /** The engine's driver pack isn't installed: details.pack names it, and an admin can install it. */
  driverPackRequired: 4130,
  rateLimited: 9001,
} as const;
