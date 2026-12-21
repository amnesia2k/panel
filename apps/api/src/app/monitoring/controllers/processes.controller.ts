import { Controller, Get, Query } from '@nestjs/common';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { ProcessesQueryDto } from '../dtos/monitoring.dto';
import { ProcessesService } from '../services/processes.service';

/** The busiest processes on the server. Any logged-in user may read them. */
@Controller('processes')
export class ProcessesController {
  constructor(private readonly processes: ProcessesService) {}

  @Get()
  @ResponseMessage('Processes retrieved')
  list(@Query() query: ProcessesQueryDto) {
    return this.processes.list(query.sort, query.limit);
  }
}
