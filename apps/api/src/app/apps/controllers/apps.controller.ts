import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  AppLogsQueryDto,
  AppNameParamDto,
  ControlAppDto,
  HookDto,
  InspectAppDto,
  SaveEnvDto,
} from '../dtos/apps.dto';
import { AppsService } from '../services/apps.service';

/**
 * Deployed apps. Anyone logged in sees the list; logs, controls, the .env
 * and the webhook secret need an admin (and the last two a fresh password).
 */
@Controller('apps')
export class AppsController {
  constructor(private readonly apps: AppsService) {}

  @Get()
  @ResponseMessage('Apps retrieved')
  list(@CurrentSession('helperTicket') ticket: string) {
    return this.apps.list(ticket);
  }

  /**
   * Read-only: apps started outside the panel and every folder in /var/www
   * and /srv, with who owns it. Before the :name routes so "others" is
   * never read as an app's name.
   */
  @Get('others')
  @ResponseMessage('Other apps retrieved')
  others(@CurrentSession('helperTicket') ticket: string) {
    return this.apps.others(ticket);
  }

  /**
   * The people's accounts an app can run as, admins marked, for the new-app
   * form's choice. Before the :name routes, like others.
   */
  @Get('accounts')
  @MinRole('admin')
  @ResponseMessage('Accounts retrieved')
  accounts(@CurrentSession('helperTicket') ticket: string) {
    return this.apps.accounts(ticket);
  }

  /** Read-only: a shallow look at the repository to fill the form. */
  @Post('inspect')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Repository inspected')
  inspect(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: InspectAppDto,
  ) {
    return this.apps.inspect(ticket, dto);
  }

  @Get(':name/logs')
  @MinRole('admin')
  @ResponseMessage('Logs retrieved')
  logs(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: AppNameParamDto,
    @Query() query: AppLogsQueryDto,
  ) {
    return this.apps.logs(ticket, params.name, query.lines);
  }

  @Post(':name/control')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Done')
  control(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: AppNameParamDto,
    @Body() dto: ControlAppDto,
  ) {
    return this.apps.control(ticket, params.name, dto.action);
  }

  @Get(':name/env')
  @MinRole('admin')
  @ResponseMessage('Environment file retrieved')
  env(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: AppNameParamDto,
  ) {
    return this.apps.env(ticket, params.name);
  }

  @Put(':name/env')
  @MinRole('admin')
  @ResponseMessage('Environment file saved')
  async saveEnv(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: AppNameParamDto,
    @Body() dto: SaveEnvDto,
  ) {
    await this.apps.saveEnv(ticket, params.name, dto.envFile);
    return { saved: true };
  }

  @Post(':name/hook')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Webhook updated')
  hook(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: AppNameParamDto,
    @Body() dto: HookDto,
  ) {
    return this.apps.hook(ticket, params.name, dto.action);
  }
}
