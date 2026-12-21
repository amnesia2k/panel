import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { CookieSerializeOptions } from '@fastify/cookie';
import type { Role } from '../../../common/auth/request-session';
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

  destroy(idHash: string): void {
    this.sessions.delete(idHash);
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
