import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  ChangePasswordDto,
  ConfirmTotpDto,
  DisableTotpDto,
  ResetTotpDto,
  SessionIdParamDto,
  SessionsQueryDto,
  SetPasswordDto,
} from '../dtos/account.dto';
import { AccountService } from '../services/account.service';
import { SessionsService } from '../services/sessions.service';

/** Settings › Your account: password, two-step login and sessions. */
@Controller('account')
export class AccountController {
  constructor(
    private readonly account: AccountService,
    private readonly sessions: SessionsService,
  ) {}

  @Post('password')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Password changed')
  changePassword(
    @CurrentSession() session: RequestSession,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.account.changePassword(
      session,
      dto.currentPassword,
      dto.newPassword,
    );
  }

  @Post('password/reset')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Password set')
  setPassword(
    @CurrentSession() session: RequestSession,
    @Body() dto: SetPasswordDto,
  ) {
    return this.account.setPassword(session, dto.user, dto.newPassword);
  }

  @Get('totp')
  @ResponseMessage('Two-step login status retrieved')
  totpStatus(@CurrentSession() session: RequestSession) {
    return this.account.totpStatus(session);
  }

  @Post('totp/enroll')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Two-step login setup started')
  startTotp(@CurrentSession() session: RequestSession) {
    return this.account.startTotp(session);
  }

  @Post('totp/confirm')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Two-step login is on')
  confirmTotp(
    @CurrentSession() session: RequestSession,
    @Body() dto: ConfirmTotpDto,
  ) {
    return this.account.confirmTotp(session, dto.code);
  }

  @Post('totp/disable')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Two-step login is off')
  disableTotp(
    @CurrentSession() session: RequestSession,
    @Body() dto: DisableTotpDto,
  ) {
    return this.account.disableTotp(session, dto.password, dto.code);
  }

  @Post('totp/reset')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Two-step login reset')
  resetTotp(
    @CurrentSession() session: RequestSession,
    @Body() dto: ResetTotpDto,
  ) {
    return this.account.resetTotp(session, dto.user);
  }

  @Get('sessions')
  @ResponseMessage('Sessions retrieved')
  listSessions(
    @CurrentSession() session: RequestSession,
    @Query() query: SessionsQueryDto,
  ) {
    return this.sessions.list(session, query.all === true);
  }

  @Post('sessions/revoke-others')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Other sessions logged out')
  async revokeOthers(@CurrentSession() session: RequestSession) {
    return { loggedOut: await this.sessions.revokeOthers(session) };
  }

  @Delete('sessions/:id')
  @ResponseMessage('Session ended')
  async revoke(
    @CurrentSession() session: RequestSession,
    @Param() params: SessionIdParamDto,
  ) {
    await this.sessions.revoke(session, params.id);
    return null;
  }
}
