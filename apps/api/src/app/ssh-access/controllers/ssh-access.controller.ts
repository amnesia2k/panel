import { Controller, Get, Query } from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  SshKeysQueryDto,
  SshLoginCheckQueryDto,
} from '../dtos/ssh-access.dto';
import { SshAccessService } from '../services/ssh-access.service';

/** SSH access: reads only. A viewer sees their own account. */
@Controller('ssh-access')
export class SshAccessController {
  constructor(private readonly ssh: SshAccessService) {}

  @Get()
  @MinRole('viewer')
  @ResponseMessage('SSH access retrieved')
  access(@CurrentSession('helperTicket') ticket: string) {
    return this.ssh.access(ticket);
  }

  @Get('keys')
  @MinRole('viewer')
  @ResponseMessage('SSH keys retrieved')
  keys(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: SshKeysQueryDto,
  ) {
    return this.ssh.keys(ticket, query.user);
  }

  @Get('login-check')
  @MinRole('viewer')
  @ResponseMessage('SSH login checked')
  loginCheck(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: SshLoginCheckQueryDto,
  ) {
    return this.ssh.loginCheck(ticket, query);
  }
}
