import type { FastifyRequest } from 'fastify';

/** Roles, lowest first. Same values the helper issues. */
export const ROLES = ['viewer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/**
 * The logged-in session attached to a request by the session guard. Lives
 * in common/ so decorators and guards can name it without importing app/.
 */
export interface RequestSession {
  /** SHA-256 of the cookie value: the database key, never the cookie itself. */
  idHash: string;
  username: string;
  role: Role;
  /** Privilege ticket for helper calls. Never sent to the browser. */
  helperTicket: string;
  csrfToken: string;
  expiresAt: Date;
}

/** A request after the session guard ran. */
export type SessionRequest = FastifyRequest & { panelSession?: RequestSession };
