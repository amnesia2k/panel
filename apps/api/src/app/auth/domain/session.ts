import type { Role } from '../../../common/auth/request-session';

/** One logged-in browser session, as stored. */
export interface Session {
  idHash: string;
  username: string;
  role: Role;
  helperTicket: string;
  csrfToken: string;
  remoteIp: string;
  userAgent: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
}

/** Whether a session is past its absolute or idle limit. */
export function isSessionExpired(
  session: Session,
  now: Date,
  idleMs: number,
): boolean {
  return (
    now.getTime() >= session.expiresAt.getTime() ||
    now.getTime() - session.lastSeenAt.getTime() >= idleMs
  );
}
