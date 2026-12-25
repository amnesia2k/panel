import { Controller, Get } from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { ToolsService } from '../services/tools.service';

/** The tool cards: what is installed, its version and where it came from. */
@Controller('tools')
export class ToolsController {
  constructor(private readonly tools: ToolsService) {}

  @Get()
  @MinRole('viewer')
  @ResponseMessage('Tools retrieved')
  list(@CurrentSession('helperTicket') ticket: string) {
    return this.tools.list(ticket);
  }
}
