import { Body, Controller, Get, Put, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { AuditQueryDto, SetAllowlistDto } from '../dtos/access.dto';
import { AccessService } from '../services/access.service';

/** Settings › Access and Settings › Audit log. Admins only. */
@Controller('access')
@MinRole('admin')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Get('allowlist')
  @ResponseMessage('Allowlist retrieved')
  allowlist(@Req() request: FastifyRequest) {
    return this.access.view(request.ip);
  }

  @Put('allowlist')
  @ResponseMessage('Allowlist saved')
  setAllowlist(
    @CurrentSession() session: RequestSession,
    @Body() dto: SetAllowlistDto,
    @Req() request: FastifyRequest,
  ) {
    return this.access.setAllowlist(session, dto.entries, request.ip);
  }

  @Get('audit')
  @ResponseMessage('Audit log retrieved')
  audit(
    @CurrentSession() session: RequestSession,
    @Query() query: AuditQueryDto,
  ) {
    return this.access.audit(session, query);
  }
}
