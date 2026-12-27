/**
 * Tries the saved database connections for the database_down rule. The
 * databases module implements it; alerts only need "is it up?".
 */
export interface DatabaseProbe {
  /** Connections that can be tried without a logged-in session. */
  list(): { id: string; name: string }[];
  /** Logs in and asks for the version; false on any failure or after the timeout. */
  isUp(id: string, timeoutMs: number): Promise<boolean>;
}

export const DATABASE_PROBE = Symbol('DATABASE_PROBE');
