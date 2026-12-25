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
  rateLimited: 9001,
} as const;
