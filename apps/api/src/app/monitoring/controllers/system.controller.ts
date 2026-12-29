import { Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { ServerUpdatesService } from '../services/server-updates.service';
import { SystemInfoService } from '../services/system-info.service';

/** Facts about the server: name, OS, kernel, addresses, pending updates. */
@Controller('system')
export class SystemController {
  constructor(
    private readonly systemInfo: SystemInfoService,
    private readonly serverUpdates: ServerUpdatesService,
  ) {}

  @Get('info')
  @ResponseMessage('System information retrieved')
  info(@CurrentSession('helperTicket') ticket: string) {
    return this.systemInfo.info(ticket);
  }

  /** Package updates waiting to be installed, from the lists already here. */
  @Get('updates')
  @ResponseMessage('Pending updates retrieved')
  updates(@CurrentSession('helperTicket') ticket: string) {
    return this.serverUpdates.pending(ticket);
  }

  /** Restarts the server (after an upgrade that needs it). */
  @Post('reboot')
  @MinRole('admin')
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('Restart scheduled')
  reboot(@CurrentSession('helperTicket') ticket: string) {
    return this.systemInfo.reboot(ticket);
  }
}
