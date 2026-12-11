import {
  createParamDecorator,
  SetMetadata,
  type ExecutionContext,
} from '@nestjs/common';
import type {
  RequestSession,
  Role,
  SessionRequest,
} from '../auth/request-session';

export const IS_PUBLIC_KEY = 'is_public';
export const ROLES_KEY = 'roles';

/** Opts a route out of the global session guard. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Minimum role for a route (viewer < admin). */
export const MinRole = (role: Role) => SetMetadata(ROLES_KEY, role);

/** The current session (or one field of it). Only on guarded routes. */
export const CurrentSession = createParamDecorator(
  (field: keyof RequestSession | undefined, ctx: ExecutionContext) => {
    const session = ctx
      .switchToHttp()
      .getRequest<SessionRequest>().panelSession;
    return field ? session?.[field] : session;
  },
);
