import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AccountController } from './controllers/account.controller';
import { AuthController } from './controllers/auth.controller';
import { CsrfGuard } from './guards/csrf.guard';
import { RolesGuard } from './guards/roles.guard';
import { SessionGuard } from './guards/session.guard';
import { SESSIONS_REPOSITORY } from './repositories/sessions.repository';
import { SqliteSessionsRepository } from './repositories/sqlite-sessions.repository';
import { AccountService } from './services/account.service';
import { AuthService } from './services/auth.service';
import { LoginThrottleService } from './services/login-throttle.service';
import { SessionsService } from './services/sessions.service';

/**
 * Sessions and login. Guards are global and run in this order: session,
 * CSRF, role. Opt out of the session guard with @Public().
 */
@Module({
  controllers: [AuthController, AccountController],
  providers: [
    AuthService,
    AccountService,
    SessionsService,
    LoginThrottleService,
    { provide: SESSIONS_REPOSITORY, useClass: SqliteSessionsRepository },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [SessionsService],
})
export class AuthModule {}
