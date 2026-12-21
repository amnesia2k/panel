import { Controller, Get } from '@nestjs/common';
import { CurrentSession } from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { SystemInfoService } from '../services/system-info.service';

/** Facts about the server: name, OS, kernel, addresses. */
@Controller('system')
export class SystemController {
  constructor(private readonly systemInfo: SystemInfoService) {}

  @Get('info')
  @ResponseMessage('System information retrieved')
  info(@CurrentSession('helperTicket') ticket: string) {
    return this.systemInfo.info(ticket);
  }
}
