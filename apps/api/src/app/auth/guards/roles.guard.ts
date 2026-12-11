import {
  HttpException,
  HttpStatus,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ROLES,
  type Role,
  type SessionRequest,
} from '../../../common/auth/request-session';
import { ROLES_KEY } from '../../../common/decorators/auth.decorators';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';

/**
 * Global, after SessionGuard: enforces @MinRole(). The helper checks roles
 * again for every privileged call; this only gives a clean 403 earlier.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const needed = this.reflector.getAllAndOverride<Role | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!needed) return true;
    const session = context
      .switchToHttp()
      .getRequest<SessionRequest>().panelSession;
    if (session && ROLES.indexOf(session.role) >= ROLES.indexOf(needed))
      return true;
    throw new HttpException(
      {
        message: "You don't have permission to do that.",
        code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      },
      HttpStatus.FORBIDDEN,
    );
  }
}
