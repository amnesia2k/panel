import {
  HttpException,
  HttpStatus,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { SessionRequest } from '../../../common/auth/request-session';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { CSRF_HEADER } from '../auth.constants';
import { safeEqual } from '../domain/tokens';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global, after SessionGuard. Two layers on every state-changing request:
 *
 * 1. Origin, when the browser sends one, must be this host. Covers @Public
 *    routes too, so another site can't log a victim into an attacker's
 *    session (login CSRF).
 * 2. With a session, X-CSRF-Token must equal the session's token. The token
 *    is only readable by our own pages (it comes from the API, not a cookie).
 *
 * SameSite=Strict on the cookie is a third layer, not relied on alone.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<SessionRequest>();
    if (SAFE_METHODS.has(request.method)) return true;

    const origin = request.headers.origin;
    if (origin !== undefined && !sameHost(origin, request.host)) {
      throw rejected('Cross-site request blocked.');
    }

    const session = request.panelSession;
    if (!session) return true;
    const sent = request.headers[CSRF_HEADER];
    if (typeof sent !== 'string' || !safeEqual(sent, session.csrfToken)) {
      throw rejected(
        'Your session token is missing or out of date. Reload the page.',
      );
    }
    return true;
  }
}

function sameHost(origin: string, host: string): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function rejected(message: string): HttpException {
  return new HttpException(
    { message, code: ErrorCodes.CSRF_REJECTED },
    HttpStatus.FORBIDDEN,
  );
}
