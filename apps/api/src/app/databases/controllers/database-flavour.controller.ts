import { Controller, Get, Param } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { ConnectionIdParamDto } from '../dtos/databases.dto';
import { DatabaseFlavourService } from '../services/database-flavour.service';

/** Which engine answers a connection (Tier C flavours, PLAN.md 5.9.1). */
@Controller('databases/connections/:id')
export class DatabaseFlavourController {
  constructor(private readonly flavours: DatabaseFlavourService) {}

  @Get('flavour')
  @MinRole('viewer')
  @ResponseMessage('Engine identified')
  flavour(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.flavours.flavour(session, params.id);
  }
}
