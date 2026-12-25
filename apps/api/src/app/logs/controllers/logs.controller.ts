import { Controller, Get, Query } from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { JournalQueryDto, LogFileQueryDto } from '../dtos/logs.dto';
import { LogsService } from '../services/logs.service';

/** Logs and scheduled jobs, for admins: logs and crontabs can hold secrets. */
@Controller('logs')
@MinRole('admin')
export class LogsController {
  constructor(private readonly logs: LogsService) {}

  @Get('journal')
  @ResponseMessage('Journal retrieved')
  journal(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: JournalQueryDto,
  ) {
    return this.logs.journal(ticket, query);
  }

  @Get('files')
  @ResponseMessage('Log files retrieved')
  files(@CurrentSession('helperTicket') ticket: string) {
    return this.logs.files(ticket);
  }

  @Get('file')
  @ResponseMessage('Log file retrieved')
  file(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: LogFileQueryDto,
  ) {
    return this.logs.file(ticket, query.path, query.lines);
  }

  @Get('schedules')
  @ResponseMessage('Schedules retrieved')
  schedules(@CurrentSession('helperTicket') ticket: string) {
    return this.logs.schedules(ticket);
  }
}
