import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type {
  AuthLoginResult,
  AuthReauthResult,
  AuthStatusResult,
} from '@panel/protocol';
import type { RequestSession } from '../../../common/auth/request-session';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import type { Session } from '../domain/session';
import type { LoginDto } from '../dtos/auth.dto';
import { LoginThrottleService } from './login-throttle.service';
import { SessionsService } from './sessions.service';

/** What the browser learns about its session. Never the helper ticket. */
export interface SessionView {
  user: string;
  role: RequestSession['role'];
  expiresAt: string;
  csrfToken: string;
  /**
   * Root's setup-mode session: it may only create the admin user. The
   * helper enforces this; the flag only lets the web app say so.
   */
  setupOnly: boolean;
}

export interface LoginOutcome {
  cookieValue: string;
  session: Session;
  view: SessionView;
}

export interface RequestMeta {
  remoteIp: string;
  userAgent: string;
}

/** Login, logout, reauth and claim status. */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    private readonly sessions: SessionsService,
    private readonly throttle: LoginThrottleService,
  ) {}

  /** Whether the first login needs the claim token, and setup mode. */
  async status(): Promise<AuthStatusResult> {
    try {
      return await this.helper.call('auth.status', {});
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  async login(dto: LoginDto, meta: RequestMeta): Promise<LoginOutcome> {
    const waitMs = this.throttle.retryAfterMs(meta.remoteIp, dto.username);
    if (waitMs > 0) {
      this.logFailure(dto.username, meta.remoteIp, 'throttled');
      throw tooManyAttempts(waitMs);
    }

    let result: AuthLoginResult;
    try {
      result = await this.helper.call('auth.login', {
        username: dto.username,
        password: dto.password,
        remoteIp: meta.remoteIp,
        ...(dto.claimToken ? { claimToken: dto.claimToken } : {}),
        ...(dto.totpCode ? { totpCode: dto.totpCode } : {}),
      });
    } catch (error: unknown) {
      throw this.loginFailed(error, dto, meta);
    }

    this.throttle.recordSuccess(meta.remoteIp, dto.username);
    const { cookieValue, session } = this.sessions.create({
      username: result.user,
      role: result.role,
      helperTicket: result.ticket,
      remoteIp: meta.remoteIp,
      userAgent: meta.userAgent,
      ticketExpiresAt: new Date(result.expiresAt),
    });
    this.logger.log(
      `panel login ok user=${result.user} ip=${meta.remoteIp} role=${result.role}`,
    );
    return {
      cookieValue,
      session,
      view: toView(session, result.setupOnly),
    };
  }

  async logout(session: RequestSession): Promise<void> {
    this.sessions.destroy(session.idHash);
    try {
      await this.helper.call('auth.logout', {}, session.helperTicket);
    } catch {
      // The session is gone either way; an unknown ticket expires by itself.
    }
  }

  /** The current session, re-checked with the helper. */
  async current(
    session: RequestSession,
  ): Promise<SessionView & { lastAuthAt: string }> {
    try {
      const helperView = await this.helper.call(
        'auth.session',
        {},
        session.helperTicket,
      );
      return {
        ...toView(session, helperView.setupOnly),
        lastAuthAt: helperView.lastAuthAt,
      };
    } catch (error: unknown) {
      if (error instanceof HelperRpcError && error.code === 'unauthenticated') {
        this.sessions.destroy(session.idHash);
      }
      throw toHttpException(error);
    }
  }

  async reauth(
    session: RequestSession,
    password: string,
  ): Promise<AuthReauthResult> {
    try {
      return await this.helper.call(
        'auth.reauth',
        { password },
        session.helperTicket,
      );
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  private loginFailed(
    error: unknown,
    dto: LoginDto,
    meta: RequestMeta,
  ): HttpException {
    if (!(error instanceof HelperRpcError)) return toHttpException(error);
    switch (error.code) {
      case 'unauthenticated':
        this.throttle.recordFailure(meta.remoteIp, dto.username);
        this.logFailure(dto.username, meta.remoteIp, 'bad credentials');
        return new HttpException(
          {
            message: 'Wrong username or password.',
            code: ErrorCodes.INVALID_CREDENTIALS,
          },
          HttpStatus.UNAUTHORIZED,
        );
      case 'claim_required':
        // A wrong claim token is a guess like any other.
        if (dto.claimToken)
          this.throttle.recordFailure(meta.remoteIp, dto.username);
        this.logFailure(dto.username, meta.remoteIp, 'claim token');
        return toHttpException(error);
      case 'totp_required':
        // A wrong code is a guess; a missing one is just the first step.
        if (dto.totpCode) {
          this.throttle.recordFailure(meta.remoteIp, dto.username);
          this.logFailure(dto.username, meta.remoteIp, 'two-step code');
        }
        return toHttpException(error);
      case 'forbidden':
        this.logFailure(dto.username, meta.remoteIp, 'not allowed');
        return new HttpException(
          { message: error.message, code: ErrorCodes.LOGIN_NOT_ALLOWED },
          HttpStatus.FORBIDDEN,
        );
      default:
        return toHttpException(error);
    }
  }

  /**
   * One line per failure in a fixed format, so a fail2ban filter can match
   * `panel login failed .* ip=<HOST>` in the journal.
   */
  private logFailure(username: string, ip: string, reason: string): void {
    this.logger.warn(
      `panel login failed user=${username} ip=${ip} reason=${reason}`,
    );
  }
}

function toView(
  session: Pick<Session, 'username' | 'role' | 'expiresAt' | 'csrfToken'>,
  setupOnly: boolean,
): SessionView {
  return {
    user: session.username,
    role: session.role,
    expiresAt: session.expiresAt.toISOString(),
    csrfToken: session.csrfToken,
    setupOnly,
  };
}

function tooManyAttempts(waitMs: number): HttpException {
  const retryAfterSeconds = Math.ceil(waitMs / 1000);
  return new HttpException(
    {
      message: `Too many failed attempts. Try again in ${retryAfterSeconds} seconds.`,
      code: ErrorCodes.RATE_LIMITED,
      details: { retryAfterSeconds },
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
