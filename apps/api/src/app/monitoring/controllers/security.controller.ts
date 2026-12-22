import { Controller, Get } from '@nestjs/common';
import { CurrentSession } from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { SshSecurityService } from '../services/ssh-security.service';

/** What the server sees of attacks: failed SSH logins, bans. */
@Controller('security')
export class SecurityController {
  constructor(private readonly sshSecurity: SshSecurityService) {}

  @Get('ssh')
  @ResponseMessage('SSH activity retrieved')
  ssh(@CurrentSession('helperTicket') ticket: string) {
    return this.sshSecurity.ssh(ticket);
  }
}
