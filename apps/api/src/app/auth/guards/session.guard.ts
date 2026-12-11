import {
  HttpException,
  HttpStatus,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { SessionRequest } from '../../../common/auth/request-session';
import { IS_PUBLIC_KEY } from '../../../common/decorators/auth.decorators';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { SessionsService } from '../services/sessions.service';

/**
 * Global: every route needs a live session unless marked @Public(). Attaches
 * the session to the request for @CurrentSession().
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<SessionRequest>();
    const session = await this.sessions.resolve(
      request.cookies[this.sessions.cookieName],
    );
    if (!session) {
      throw new HttpException(
        { message: 'Log in to continue.', code: ErrorCodes.UNAUTHORIZED },
        HttpStatus.UNAUTHORIZED,
      );
    }
    request.panelSession = {
      idHash: session.idHash,
      username: session.username,
      role: session.role,
      helperTicket: session.helperTicket,
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
    };
    return true;
  }
}
