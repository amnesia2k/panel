import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { ApplyUpdateDto } from '../dtos/updates.dto';
import { UpdateCheckService } from '../services/update-check.service';
import { UpdatesService } from '../services/updates.service';

/**
 * Settings → Updates. Everyone logged in sees whether an update exists (the
 * top bar badge); checking, updating and following an update need an admin,
 * and updating also a fresh password (the helper answers 1006).
 */
@Controller('updates')
export class UpdatesController {
  constructor(
    private readonly checks: UpdateCheckService,
    private readonly updates: UpdatesService,
  ) {}

  @Get()
  @ResponseMessage('Update information retrieved')
  overview() {
    return this.checks.overview();
  }

  @Post('check')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Checked for updates')
  check() {
    return this.checks.check();
  }

  @Post('apply')
  @MinRole('admin')
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('Update started')
  apply(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: ApplyUpdateDto,
  ) {
    return this.updates.apply(ticket, dto.version);
  }

  @Get('status')
  @MinRole('admin')
  @ResponseMessage('Update status retrieved')
  status(@CurrentSession('helperTicket') ticket: string) {
    return this.updates.status(ticket);
  }
}
