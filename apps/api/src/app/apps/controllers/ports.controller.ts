import { Controller, Get } from '@nestjs/common';
import { CurrentSession } from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { AppsService } from '../services/apps.service';

/** What listens on this server, to pick a port for an app or a site. */
@Controller('ports')
export class PortsController {
  constructor(private readonly apps: AppsService) {}

  @Get()
  @ResponseMessage('Ports retrieved')
  list(@CurrentSession('helperTicket') ticket: string) {
    return this.apps.ports(ticket);
  }
}
