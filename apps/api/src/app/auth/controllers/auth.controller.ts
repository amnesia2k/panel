import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  Public,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { LoginDto, ReauthDto } from '../dtos/auth.dto';
import { AuthService, type RequestMeta } from '../services/auth.service';
import { SessionsService } from '../services/sessions.service';

/** Login, logout, the current session, and re-authentication. */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
  ) {}

  /** Whether the login form must ask for the claim token. */
  @Public()
  @Get('status')
  @ResponseMessage('Login status retrieved')
  status() {
    return this.auth.status();
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Logged in')
  async login(
    @Body() dto: LoginDto,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const outcome = await this.auth.login(dto, requestMeta(request));
    reply.setCookie(
      this.sessions.cookieName,
      outcome.cookieValue,
      this.sessions.cookieOptions(outcome.session.expiresAt),
    );
    return outcome.view;
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Logged out')
  async logout(
    @CurrentSession() session: RequestSession,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    await this.auth.logout(session);
    reply.clearCookie(
      this.sessions.cookieName,
      this.sessions.cookieOptions(new Date(0)),
    );
    return null;
  }

  @Get('session')
  @ResponseMessage('Session retrieved')
  current(@CurrentSession() session: RequestSession) {
    return this.auth.current(session);
  }

  /** Confirms the password before a destructive action. */
  @Post('reauth')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Password confirmed')
  reauth(@CurrentSession() session: RequestSession, @Body() dto: ReauthDto) {
    return this.auth.reauth(session, dto.password);
  }
}

function requestMeta(request: FastifyRequest): RequestMeta {
  const agent = request.headers['user-agent'];
  return {
    remoteIp: request.ip,
    userAgent: typeof agent === 'string' ? agent : '',
  };
}
