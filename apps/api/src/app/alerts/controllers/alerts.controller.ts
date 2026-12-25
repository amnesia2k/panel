import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { MinRole } from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  AlertIdParamDto,
  SaveAlertChannelDto,
  SaveAlertRuleDto,
} from '../dtos/alerts.dto';
import { AlertsService } from '../services/alerts.service';

/**
 * Alert rules and where alerts go. Anyone logged in may see them (never a
 * channel's password, token or URL); only admins change them.
 */
@Controller('alerts')
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Get()
  @MinRole('viewer')
  @ResponseMessage('Alerts retrieved')
  overview() {
    return this.alerts.overview();
  }

  @Post('rules')
  @MinRole('admin')
  @ResponseMessage('Rule added')
  createRule(@Body() dto: SaveAlertRuleDto) {
    return this.alerts.createRule(dto);
  }

  @Put('rules/:id')
  @MinRole('admin')
  @ResponseMessage('Rule saved')
  updateRule(@Param() params: AlertIdParamDto, @Body() dto: SaveAlertRuleDto) {
    return this.alerts.updateRule(params.id, dto);
  }

  @Delete('rules/:id')
  @MinRole('admin')
  @ResponseMessage('Rule deleted')
  deleteRule(@Param() params: AlertIdParamDto) {
    return this.alerts.deleteRule(params.id);
  }

  @Post('channels')
  @MinRole('admin')
  @ResponseMessage('Channel added')
  createChannel(@Body() dto: SaveAlertChannelDto) {
    return this.alerts.createChannel(dto);
  }

  @Put('channels/:id')
  @MinRole('admin')
  @ResponseMessage('Channel saved')
  updateChannel(
    @Param() params: AlertIdParamDto,
    @Body() dto: SaveAlertChannelDto,
  ) {
    return this.alerts.updateChannel(params.id, dto);
  }

  @Delete('channels/:id')
  @MinRole('admin')
  @ResponseMessage('Channel deleted')
  deleteChannel(@Param() params: AlertIdParamDto) {
    return this.alerts.deleteChannel(params.id);
  }

  @Post('channels/:id/test')
  @MinRole('admin')
  @ResponseMessage('Test alert sent')
  testChannel(@Param() params: AlertIdParamDto) {
    return this.alerts.testChannel(params.id);
  }
}
