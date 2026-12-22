import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { JobIdParamDto, JobOutputQueryDto } from '../dtos/setup.dto';
import { JobsService } from '../services/jobs.service';

/**
 * Jobs and their output. Admin only: job output can show package names,
 * file contents and paths an admin chose to change.
 */
@Controller('jobs')
@MinRole('admin')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  @ResponseMessage('Jobs retrieved')
  async list(@CurrentSession('helperTicket') ticket: string) {
    return { jobs: await this.jobs.list(ticket) };
  }

  @Get(':id')
  @ResponseMessage('Job retrieved')
  get(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: JobIdParamDto,
    @Query() query: JobOutputQueryDto,
  ) {
    return this.jobs.get(ticket, params.id, query.after);
  }

  /** Undo needs a fresh password, like apply (the helper answers 1006). */
  @Post(':id/undo')
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('Undo started')
  async undo(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: JobIdParamDto,
  ) {
    return { job: await this.jobs.undo(ticket, params.id) };
  }
}
