import { Body, Controller, Get, Header, Param, Post } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { EndQueryDto, EndQueryParamDto } from '../dtos/database-health.dto';
import { ConnectionIdParamDto } from '../dtos/databases.dto';
import { DatabaseHealthService } from '../services/database-health.service';

/** Engine statistics and other sessions' statements: never cached. */
const NO_STORE = 'no-store';

/**
 * A connection's Overview, Activity and Users tabs (Phase 7.4). Viewers see
 * the overview; the service keeps the rest to admins.
 */
@Controller('databases/connections/:id')
export class DatabaseHealthController {
  constructor(private readonly health: DatabaseHealthService) {}

  /** Which of the tabs this connection's engine fills. */
  @Get('health-tabs')
  @MinRole('viewer')
  @ResponseMessage('Tabs retrieved')
  tabs(@Param() params: ConnectionIdParamDto) {
    return this.health.capabilities(params.id);
  }

  @Get('overview')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Overview retrieved')
  overview(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.health.overview(session, params.id);
  }

  @Get('activity')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Activity retrieved')
  activity(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.health.activity(session, params.id);
  }

  @Post('activity/:target/end')
  @MinRole('admin')
  @ResponseMessage('Stop sent')
  endQuery(
    @CurrentSession() session: RequestSession,
    @Param() params: EndQueryParamDto,
    @Body() dto: EndQueryDto,
  ) {
    return this.health.endQuery(session, params.id, params.target, dto.mode);
  }

  @Get('users')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Accounts retrieved')
  users(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.health.users(session, params.id);
  }
}
