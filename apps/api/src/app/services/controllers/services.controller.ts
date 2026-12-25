import {
  Body,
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
import {
  ControlServiceDto,
  ServiceDetailQueryDto,
  ServiceNameParamDto,
} from '../dtos/services.dto';
import { ServicesService } from '../services/services.service';

/**
 * The server's systemd services. Anyone signed in sees the list; a unit's
 * journal can hold secrets, so its page and every action are admin only.
 */
@Controller('services')
export class ServicesController {
  constructor(private readonly services: ServicesService) {}

  @Get()
  @MinRole('viewer')
  @ResponseMessage('Services retrieved')
  list(@CurrentSession('helperTicket') ticket: string) {
    return this.services.list(ticket);
  }

  @Get(':name')
  @MinRole('admin')
  @ResponseMessage('Service retrieved')
  get(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ServiceNameParamDto,
    @Query() query: ServiceDetailQueryDto,
  ) {
    return this.services.get(ticket, params.name, query.lines);
  }

  @Post(':name/control')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Done')
  control(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ServiceNameParamDto,
    @Body() dto: ControlServiceDto,
  ) {
    return this.services.control(ticket, params.name, dto.action, dto.confirm);
  }
}
