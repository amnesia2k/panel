import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { CookieSerializeOptions } from '@fastify/cookie';
import type {
  RequestSession,
  Role,
} from '../../../common/auth/request-session';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { PANEL_CONFIG } from '../../../config/panel-config.module';
import type { PanelConfig } from '../../../config/panel-config.validation';
import {
  SESSION_ABSOLUTE_MS,
  SESSION_COOKIE_DEV,
  SESSION_COOKIE_SECURE,
  SESSION_IDLE_MS,
  SESSION_TOUCH_INTERVAL_MS,
  USER_AGENT_MAX_LENGTH,
} from '../auth.constants';
import { isSessionExpired, type Session } from '../domain/session';
import { hashToken, newToken } from '../domain/tokens';
import {
  SESSIONS_REPOSITORY,
  type SessionsRepository,
} from '../repositories/sessions.repository';

/**
 * Length of a session's public id (hex). The id is a hash of the stored
 * hash, so the list can name sessions without exposing the value that
 * looks them up.
 */
const PUBLIC_ID_LENGTH = 24;

/** One row of Settings › Sessions. */
export interface SessionListItem {
  id: string;
  user: string;
  role: Role;
  remoteIp: string;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  /** The session making this request. */
  current: boolean;
}

/** The id the sessions list shows for a session. */
export function publicSessionId(idHash: string): string {
  return hashToken(idHash).slice(0, PUBLIC_ID_LENGTH);
}

/** How often expired sessions are swept from the database. */
const SWEEP_INTERVAL_MS = 10 * 60_000;

export interface NewSessionInput {
  username: string;
  role: Role;
  helperTicket: string;
  remoteIp: string;
  userAgent: string;
  /** The helper's absolute expiry; the session never outlives its ticket. */
  ticketExpiresAt: Date;
}

/** Creates, resolves and ends browser sessions. */
@Injectable()
export class SessionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionsService.name);
  private sweepTimer?: NodeJS.Timeout;
  /** The clock, swappable in tests. */
  now: () => Date = () => new Date();

  constructor(
    @Inject(SESSIONS_REPOSITORY) private readonly sessions: SessionsRepository,
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    @Inject(PANEL_CONFIG) private readonly config: PanelConfig,
  ) {}

  onModuleInit(): void {
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    // Don't hold the process open just for the sweeper.
    this.sweepTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.sweepTimer);
  }

  /** The session cookie's name: `__Host-` needs HTTPS. */
  get cookieName(): string {
    return this.config.tls.insecure_http
      ? SESSION_COOKIE_DEV
      : SESSION_COOKIE_SECURE;
  }

  cookieOptions(expiresAt: Date): CookieSerializeOptions {
    return {
      httpOnly: true,
      secure: !this.config.tls.insecure_http,
      sameSite: 'strict',
      path: '/',
      expires: expiresAt,
    };
  }

  /** Stores a new session and returns the cookie value (only ever sent once). */
  create(input: NewSessionInput): { cookieValue: string; session: Session } {
    const cookieValue = newToken();
    const now = this.now();
    const absolute = new Date(now.getTime() + SESSION_ABSOLUTE_MS);
    const session: Session = {
      idHash: hashToken(cookieValue),
      username: input.username,
      role: input.role,
      helperTicket: input.helperTicket,
      csrfToken: newToken(),
      remoteIp: input.remoteIp,
      userAgent: input.userAgent.slice(0, USER_AGENT_MAX_LENGTH),
      createdAt: now,
      lastSeenAt: now,
      expiresAt:
        absolute < input.ticketExpiresAt ? absolute : input.ticketExpiresAt,
    };
    this.sessions.create(session);
    return { cookieValue, session };
  }

  /**
   * The live session for a cookie, or undefined. Once a minute it refreshes
   * the helper ticket too, so both idle timers move together; if the helper
   * no longer knows the ticket (it restarted), the session ends here.
   */
  async resolve(cookieValue: string | undefined): Promise<Session | undefined> {
    if (!cookieValue) return undefined;
    const session = this.sessions.findByIdHash(hashToken(cookieValue));
    if (!session) return undefined;
    const now = this.now();
    if (isSessionExpired(session, now, SESSION_IDLE_MS)) {
      this.sessions.delete(session.idHash);
      return undefined;
    }
    if (
      now.getTime() - session.lastSeenAt.getTime() <
      SESSION_TOUCH_INTERVAL_MS
    ) {
      return session;
    }
    if (!(await this.ticketStillValid(session))) {
      this.sessions.delete(session.idHash);
      return undefined;
    }
    this.sessions.touch(session.idHash, now);
    return { ...session, lastSeenAt: now };
  }

  /**
   * Whether a session is still live, without counting this as activity.
   * Long-lived connections (the live dashboard socket) re-check with this,
   * so a forgotten open tab still logs out after 30 idle minutes.
   */
  isActive(idHash: string): boolean {
    const session = this.sessions.findByIdHash(idHash);
    return (
      session !== undefined &&
      !isSessionExpired(session, this.now(), SESSION_IDLE_MS)
    );
  }

  /**
   * Counts as activity without a request: typing in the browser terminal
   * keeps the panel session alive (PLAN.md 5.12.3). The helper refreshes
   * its ticket on the same typing, so both idle timers move together.
   */
  recordActivity(idHash: string): void {
    if (!this.isActive(idHash)) return;
    this.sessions.touch(idHash, this.now());
  }

  destroy(idHash: string): void {
    this.sessions.delete(idHash);
  }

  /** Live sessions: the caller's own, or everyone's for an admin who asks. */
  list(caller: RequestSession, everyone: boolean): SessionListItem[] {
    const now = this.now();
    const idleBefore = new Date(now.getTime() - SESSION_IDLE_MS);
    const user = everyone && caller.role === 'admin' ? undefined : caller.username;
    return this.sessions.listActive(now, idleBefore, user).map((s) => ({
      id: publicSessionId(s.idHash),
      user: s.username,
      role: s.role,
      remoteIp: s.remoteIp,
      userAgent: s.userAgent,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      current: s.idHash === caller.idHash,
    }));
  }

  /**
   * Ends one session by its public id. The helper checks the caller may
   * (their own, or any for an admin) and drops the ticket, so the session
   * can't call the helper even before its row is gone.
   */
  async revoke(caller: RequestSession, id: string): Promise<void> {
    const now = this.now();
    const idleBefore = new Date(now.getTime() - SESSION_IDLE_MS);
    const user = caller.role === 'admin' ? undefined : caller.username;
    const target = this.sessions
      .listActive(now, idleBefore, user)
      .find((s) => publicSessionId(s.idHash) === id);
    if (!target) {
      throw new HttpException(
        {
          message: 'That session has already ended.',
          code: ErrorCodes.RESOURCE_NOT_FOUND,
        },
        HttpStatus.NOT_FOUND,
      );
    }
    try {
      await this.helper.call(
        'auth.revoke',
        { ticket: target.helperTicket },
        caller.helperTicket,
      );
    } catch (error: unknown) {
      throw toHttpException(error);
    }
    this.sessions.delete(target.idHash);
  }

  /** Ends every other session of the caller ("Log out everywhere else"). */
  async revokeOthers(caller: RequestSession): Promise<number> {
    const now = this.now();
    const idleBefore = new Date(now.getTime() - SESSION_IDLE_MS);
    const others = this.sessions
      .listActive(now, idleBefore, caller.username)
      .filter((s) => s.idHash !== caller.idHash);
    for (const s of others) {
      try {
        await this.helper.call(
          'auth.revoke',
          { ticket: s.helperTicket },
          caller.helperTicket,
        );
      } catch {
        // The row goes anyway; a ticket nobody holds expires on its own.
      }
      this.sessions.delete(s.idHash);
    }
    return others.length;
  }

  /** How many live sessions a user has (Settings › Access: root's). */
  countActiveFor(username: string): number {
    const now = this.now();
    const idleBefore = new Date(now.getTime() - SESSION_IDLE_MS);
    return this.sessions.listActive(now, idleBefore, username).length;
  }

  /**
   * Drops the stored sessions of a user after the helper ended their
   * tickets (password changed, two-step login reset). keepIdHash is the
   * caller's own session when they changed their own password.
   */
  endAllFor(username: string, keepIdHash?: string): number {
    return this.sessions.deleteByUsername(username, keepIdHash);
  }

  private async ticketStillValid(session: Session): Promise<boolean> {
    try {
      await this.helper.call('auth.session', {}, session.helperTicket);
      return true;
    } catch (error: unknown) {
      if (error instanceof HelperRpcError && error.code === 'unauthenticated')
        return false;
      // Helper down or slow: keep the session; privileged calls fail on their own.
      return true;
    }
  }

  private sweep(): void {
    const now = this.now();
    try {
      const removed = this.sessions.deleteExpired(
        now,
        new Date(now.getTime() - SESSION_IDLE_MS),
      );
      if (removed > 0) this.logger.debug(`Swept ${removed} expired sessions`);
    } catch (error: unknown) {
      this.logger.error(
        `Session sweep failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }
}
