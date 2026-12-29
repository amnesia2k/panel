import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import { ConnectionIdParamDto } from '../dtos/databases.dto';
import {
  GraphItemsDto,
  GraphNeighboursDto,
  GraphQueryDto,
  GraphSchemaQueryDto,
} from '../dtos/graph.dto';
import { DatabaseGraphService } from '../services/database-graph.service';

/** Nodes and relationships are the user's data: never kept by the browser or a proxy. */
const NO_STORE = 'no-store';

/**
 * Graph databases (Neo4j, Phase 7.5). Anyone logged in may read a saved
 * connection; a query that writes needs a read-write connection, an admin
 * and a fresh password, like SQL.
 */
@Controller('databases/connections/:id/graph')
export class DatabasesGraphController {
  constructor(private readonly graph: DatabaseGraphService) {}

  @Get('schema')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Graph schema retrieved')
  schema(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Query() query: GraphSchemaQueryDto,
  ) {
    return this.graph.schema(session, params.id, query.database);
  }

  @Post('items')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Graph items retrieved')
  items(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: GraphItemsDto,
  ) {
    return this.graph.items(session, params.id, dto);
  }

  @Post('neighbours')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Neighbours retrieved')
  neighbours(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: GraphNeighboursDto,
  ) {
    return this.graph.neighbours(session, params.id, dto);
  }

  @Post('query')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Query run')
  query(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: GraphQueryDto,
  ) {
    return this.graph.query(session, params.id, dto);
  }
}
