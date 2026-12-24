import { Controller, Get } from '@nestjs/common';
import { CurrentSession } from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { SitesService } from '../services/sites.service';

/** Every Nginx site on the server: the panel's and the others. */
@Controller('sites')
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @Get()
  @ResponseMessage('Sites retrieved')
  list(@CurrentSession('helperTicket') ticket: string) {
    return this.sites.list(ticket);
  }
}
