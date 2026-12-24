import {
  Body,
  Controller,
  Delete,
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
  ContainerIdParamDto,
  ContainerLogsQueryDto,
  ControlContainerDto,
  ImageIdParamDto,
} from '../dtos/docker.dto';
import { DockerService } from '../services/docker.service';

/**
 * Docker. Anyone signed in sees what runs and how busy it is; logs can
 * hold secrets, so they and every change are admin only.
 */
@Controller('docker')
export class DockerController {
  constructor(private readonly docker: DockerService) {}

  @Get()
  @MinRole('viewer')
  @ResponseMessage('Docker retrieved')
  overview(@CurrentSession('helperTicket') ticket: string) {
    return this.docker.overview(ticket);
  }

  @Get('stats')
  @MinRole('viewer')
  @ResponseMessage('Stats retrieved')
  stats(@CurrentSession('helperTicket') ticket: string) {
    return this.docker.stats(ticket);
  }

  @Get('containers/:id/logs')
  @MinRole('admin')
  @ResponseMessage('Logs retrieved')
  logs(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ContainerIdParamDto,
    @Query() query: ContainerLogsQueryDto,
  ) {
    return this.docker.logs(ticket, params.id, query.lines);
  }

  @Post('containers/:id/control')
  @MinRole('admin')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Done')
  control(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ContainerIdParamDto,
    @Body() dto: ControlContainerDto,
  ) {
    return this.docker.control(ticket, params.id, dto.action);
  }

  @Delete('images/:id')
  @MinRole('admin')
  @ResponseMessage('Image removed')
  removeImage(
    @CurrentSession('helperTicket') ticket: string,
    @Param() params: ImageIdParamDto,
  ) {
    return this.docker.removeImage(ticket, params.id);
  }
}
