import type { Session } from '../domain/session';

/** DI token for SessionsRepository. */
export const SESSIONS_REPOSITORY = Symbol('SESSIONS_REPOSITORY');

/** Where sessions live. Services see only this interface. */
export interface SessionsRepository {
  create(session: Session): void;
  findByIdHash(idHash: string): Session | undefined;
  touch(idHash: string, lastSeenAt: Date): void;
  delete(idHash: string): void;
  /**
   * Removes sessions past their absolute expiry or idle since before
   * idleBefore. Returns how many.
   */
  deleteExpired(now: Date, idleBefore: Date): number;
}
