import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { SaveToolConfigDto, ToolConfigQueryDto } from '../dtos/tools.dto';
import { ToolsService } from '../services/tools.service';

/**
 * The tool cards: what is installed, its version and where it came from.
 * Config files are an admin's, and saving one needs a fresh password.
 */
@Controller('tools')
export class ToolsController {
  constructor(private readonly tools: ToolsService) {}

  @Get()
  @MinRole('viewer')
  @ResponseMessage('Tools retrieved')
  list(@CurrentSession('helperTicket') ticket: string) {
    return this.tools.list(ticket);
  }

  @Get('config')
  @MinRole('admin')
  @ResponseMessage('Config file retrieved')
  config(
    @CurrentSession('helperTicket') ticket: string,
    @Query() query: ToolConfigQueryDto,
  ) {
    return this.tools.config(ticket, query.tool, query.user, query.path);
  }

  @Put('config')
  @MinRole('admin')
  @ResponseMessage('Config file saved')
  saveConfig(
    @CurrentSession('helperTicket') ticket: string,
    @Body() dto: SaveToolConfigDto,
  ) {
    return this.tools.saveConfig(ticket, {
      tool: dto.tool,
      user: dto.user,
      path: dto.path,
      content: dto.configFile,
      baseSha256: dto.baseSha256,
    });
  }
}
