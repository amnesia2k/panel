import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { GitAccessDto, GitHostKeyDto, GitKeyDto } from '../dtos/apps.dto';
import { AppsService } from '../services/apps.service';

/** Git access for a new app: host key, deploy key, and an access test. */
@Controller('git')
@MinRole('admin')
export class GitController {
  constructor(private readonly apps: AppsService) {}

  /** Read-only: what the host presents, unless the panel already knows it. */
  @Post('host-key')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Host key retrieved')
  hostKey(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: GitHostKeyDto,
  ) {
    return this.apps.hostKey(ticket, dto);
  }

  @Post('key')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Deploy key ready')
  key(@CurrentSession('helperTicket') ticket: string, @Body() dto: GitKeyDto) {
    return this.apps.key(ticket, dto);
  }

  /** Read-only: git ls-remote as the app's account. */
  @Post('access')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Access checked')
  access(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: GitAccessDto,
  ) {
    return this.apps.access(ticket, dto);
  }
}
