import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  AttachTerminalDto,
  OpenTerminalDto,
  TerminalIdParamDto,
  TerminalSettingsDto,
} from '../dtos/terminals.dto';
import { TerminalsService } from '../services/terminals.service';

/**
 * The browser terminal (PLAN.md 5.12). Any logged-in role: the helper
 * decides who may (Settings › Access › Browser terminal). The bytes go
 * over the stream socket (TerminalsGateway).
 */
@Controller('terminals')
export class TerminalsController {
  constructor(private readonly terminals: TerminalsService) {}

  @Get()
  @ResponseMessage('Terminals retrieved')
  overview(@CurrentSession() session: RequestSession) {
    return this.terminals.overview(session);
  }

  @Post()
  @ResponseMessage('Terminal opened')
  open(
    @CurrentSession() session: RequestSession,
    @Body() dto: OpenTerminalDto,
    @Req() request: FastifyRequest,
  ) {
    return this.terminals.open(session, dto, request.ip);
  }

  @Get('settings')
  @MinRole('admin')
  @ResponseMessage('Terminal settings retrieved')
  settings(@CurrentSession() session: RequestSession) {
    return this.terminals.settings(session);
  }

  @Put('settings')
  @MinRole('admin')
  @ResponseMessage('Terminal settings saved')
  saveSettings(
    @CurrentSession() session: RequestSession,
    @Body() dto: TerminalSettingsDto,
  ) {
    return this.terminals.saveSettings(session, dto);
  }

  @Post(':id/attach')
  @ResponseMessage('Terminal ready to reattach')
  attach(
    @CurrentSession() session: RequestSession,
    @Param() params: TerminalIdParamDto,
    @Body() dto: AttachTerminalDto,
  ) {
    return this.terminals.attach(session, params.id, dto.resumeKey);
  }

  @Delete(':id')
  @ResponseMessage('Terminal closed')
  close(
    @CurrentSession() session: RequestSession,
    @Param() params: TerminalIdParamDto,
  ) {
    return this.terminals.close(session, params.id);
  }
}
