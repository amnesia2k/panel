import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  AccessQueryDto,
  ChangeDto,
  ConnectionIdParamDto,
  DumpIdParamDto,
  DumpStartDto,
  CreateAccessDto,
  ExplainDto,
  ExportDto,
  OpenSqliteDto,
  QueryDto,
  QueryIdParamDto,
  RowsDto,
  SavedQueryParamDto,
  SaveConnectionDto,
  SaveQueryDto,
  TableQueryDto,
  TreeQueryDto,
} from '../dtos/databases.dto';
import { DatabaseBrowserService } from '../services/database-browser.service';
import { DatabaseChangesService } from '../services/database-changes.service';
import { DatabaseDumpsService } from '../services/database-dumps.service';
import { DatabaseConnectionsService } from '../services/database-connections.service';

/** Rows and schemas are the user's data: never kept by the browser or a proxy. */
const NO_STORE = 'no-store';

/**
 * Databases (Phase 7.1, editing 7.3). Anyone logged in may open a saved
 * connection, always read-only for viewers; only admins add, change or
 * delete connections, see this server's databases, create the panel's
 * login, change data (with a fresh password) or download a dump.
 */
@Controller('databases')
export class DatabasesController {
  constructor(
    private readonly connections: DatabaseConnectionsService,
    private readonly browser: DatabaseBrowserService,
    private readonly changes: DatabaseChangesService,
    private readonly dumps: DatabaseDumpsService,
  ) {}

  @Get()
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Databases retrieved')
  overview(@CurrentSession() session: RequestSession) {
    return this.connections.overview(session);
  }

  @Post('connections')
  @MinRole('admin')
  @ResponseMessage('Connection saved')
  create(
    @CurrentSession() session: RequestSession,
    @Body() dto: SaveConnectionDto,
  ) {
    return this.connections.create(session, dto);
  }

  @Post('connections/test')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Connection tested')
  test(
    @CurrentSession() session: RequestSession,
    @Body() dto: SaveConnectionDto,
  ) {
    return this.connections.test(session, dto);
  }

  @Get('connections/:id')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Connection retrieved')
  get(@Param() params: ConnectionIdParamDto) {
    return this.connections.get(params.id);
  }

  @Put('connections/:id')
  @MinRole('admin')
  @ResponseMessage('Connection saved')
  update(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: SaveConnectionDto,
  ) {
    return this.connections.update(session, params.id, dto);
  }

  @Delete('connections/:id')
  @MinRole('admin')
  @ResponseMessage('Connection deleted')
  remove(@Param() params: ConnectionIdParamDto) {
    return this.connections.remove(params.id);
  }

  /** Tests the saved connection, or the edit form's values over it. */
  @Post('connections/:id/test')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Connection tested')
  testSaved(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.connections.testSaved(session, params.id);
  }

  @Post('sqlite')
  @MinRole('admin')
  @ResponseMessage('SQLite file opened')
  openSqlite(
    @CurrentSession() session: RequestSession,
    @Body() dto: OpenSqliteDto,
  ) {
    return this.connections.openSqlite(session, dto.path);
  }

  @Get('access/preview')
  @MinRole('admin')
  @ResponseMessage('Statements retrieved')
  accessPreview(
    @CurrentSession() session: RequestSession,
    @Query() query: AccessQueryDto,
  ) {
    return this.connections.accessPreview(session, query);
  }

  @Post('access')
  @MinRole('admin')
  @ResponseMessage('The panel can log in now')
  createAccess(
    @CurrentSession() session: RequestSession,
    @Body() dto: CreateAccessDto,
  ) {
    return this.connections.createAccess(session, dto);
  }

  @Delete('access')
  @MinRole('admin')
  @ResponseMessage("The panel's login was removed")
  dropAccess(
    @CurrentSession() session: RequestSession,
    @Query() query: AccessQueryDto,
  ) {
    return this.connections.dropAccess(session, query);
  }

  @Get('connections/:id/tree')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Tables retrieved')
  tree(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Query() query: TreeQueryDto,
  ) {
    return this.browser.tree(session, params.id, query.database);
  }

  @Get('connections/:id/table')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Table retrieved')
  table(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Query() query: TableQueryDto,
  ) {
    return this.browser.table(session, params.id, query);
  }

  /** A POST so filters (structured, with free text) travel in a body. Reads only. */
  @Post('connections/:id/rows')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Rows retrieved')
  rows(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: RowsDto,
  ) {
    return this.browser.rows(session, params.id, dto);
  }

  @Post('connections/:id/query')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Query ran')
  query(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: QueryDto,
  ) {
    return this.browser.query(session, params.id, dto);
  }

  @Post('connections/:id/explain')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Plan retrieved')
  explain(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: ExplainDto,
  ) {
    return this.browser.explain(session, params.id, dto);
  }

  @Post('connections/:id/queries/:queryId/cancel')
  @MinRole('viewer')
  @ResponseMessage('Cancel sent')
  cancel(
    @CurrentSession() session: RequestSession,
    @Param() params: QueryIdParamDto,
  ) {
    return this.browser.cancel(session, params.id, params.queryId);
  }

  @Post('connections/:id/export')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  export(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: ExportDto,
  ): Promise<StreamableFile> {
    return this.browser.export(session, params.id, dto);
  }

  @Get('connections/:id/history')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('History retrieved')
  history(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.browser.history(session, params.id);
  }

  @Get('connections/:id/saved-queries')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Saved queries retrieved')
  savedQueries(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.browser.savedQueries(session, params.id);
  }

  @Post('connections/:id/saved-queries')
  @MinRole('viewer')
  @ResponseMessage('Query saved')
  saveQuery(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: SaveQueryDto,
  ) {
    return this.browser.saveQuery(session, params.id, dto);
  }

  @Delete('connections/:id/saved-queries/:savedId')
  @MinRole('viewer')
  @ResponseMessage('Saved query deleted')
  deleteSavedQuery(
    @CurrentSession() session: RequestSession,
    @Param() params: SavedQueryParamDto,
  ) {
    return this.browser.deleteSavedQuery(session, params.savedId);
  }

  /** The exact statement a change would run, before it runs. */
  @Post('connections/:id/changes/preview')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change previewed')
  previewChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: ChangeDto,
  ) {
    return this.changes.preview(session, params.id, dto);
  }

  /** Runs it: read-write connection, admin, password within 5 minutes. */
  @Post('connections/:id/changes')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change saved')
  applyChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: ChangeDto,
  ) {
    return this.changes.apply(session, params.id, dto);
  }

  /** Starts a dump of this server's database (needs a fresh password). */
  @Post('connections/:id/dumps')
  @MinRole('admin')
  @ResponseMessage('Dump started')
  startDump(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: DumpStartDto,
  ) {
    return this.dumps.start(session, params.id, dto.database);
  }

  /** The dump as a .sql.gz download, streamed while it's written. Once per dump. */
  @Get('dumps/:dumpId')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  downloadDump(
    @CurrentSession() session: RequestSession,
    @Param() params: DumpIdParamDto,
  ): StreamableFile {
    return this.dumps.download(session, params.dumpId);
  }
}
