import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  SearchChangeDto,
  SearchIndexQueryDto,
  SearchPageDto,
  SearchQueryDto,
} from '../dtos/database-models.dto';
import { ConnectionIdParamDto } from '../dtos/databases.dto';
import { DatabaseSearchService } from '../services/database-search.service';

/** Documents are the user's data: never kept by the browser or a proxy. */
const NO_STORE = 'no-store';

/**
 * Search engines (Elasticsearch, OpenSearch), Phase 7.5. Anyone logged in
 * may read a saved connection; a change needs a read-write connection, an
 * admin and a fresh password (checked by the service).
 */
@Controller('databases/connections/:id/search')
export class DatabaseSearchController {
  constructor(private readonly search: DatabaseSearchService) {}

  @Get('indices')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Indices retrieved')
  indices(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.search.indices(session, params.id);
  }

  @Get('index')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Index retrieved')
  index(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Query() query: SearchIndexQueryDto,
  ) {
    return this.search.index(session, params.id, query.index);
  }

  @Post('page')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Documents retrieved')
  page(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: SearchPageDto,
  ) {
    return this.search.page(session, params.id, dto);
  }

  @Post('query')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Search ran')
  query(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: SearchQueryDto,
  ) {
    return this.search.query(session, params.id, dto);
  }

  /** The exact requests a change will send. Admins only: it is the first step of changing data. */
  @Post('changes/preview')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change previewed')
  previewChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: SearchChangeDto,
  ) {
    return this.search.previewChange(session, params.id, dto);
  }

  @Post('changes')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change saved')
  applyChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: SearchChangeDto,
  ) {
    return this.search.applyChange(session, params.id, dto);
  }
}
