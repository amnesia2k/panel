import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  CurrentSession,
  MinRole,
} from '../../../common/decorators/auth.decorators';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import {
  ConnectionIdParamDto,
  DocChangeDto,
  DocCollectionQueryDto,
  DocFindDto,
  DocQueryDto,
  DocTreeQueryDto,
  KvChangeDto,
  KvCommandDto,
  KvScanDto,
  KvValueDto,
} from '../dtos/databases.dto';
import { DatabaseDocumentsService } from '../services/database-documents.service';
import { DatabaseKeyValueService } from '../services/database-key-value.service';

/** Keys, values and documents are the user's data: never kept by the browser or a proxy. */
const NO_STORE = 'no-store';

/**
 * Key-value stores (Redis, Valkey, Memcached) and document databases
 * (MongoDB), Phase 7.2. The same rules as SQL connections: anyone logged
 * in may read a saved connection; a command or pipeline that writes needs
 * a read-write connection, an admin and a fresh password.
 */
@Controller('databases/connections/:id')
export class DatabasesNosqlController {
  constructor(
    private readonly keyValue: DatabaseKeyValueService,
    private readonly documents: DatabaseDocumentsService,
  ) {}

  @Get('kv/databases')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Databases retrieved')
  kvDatabases(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
  ) {
    return this.keyValue.databases(session, params.id);
  }

  @Post('kv/scan')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Keys retrieved')
  kvScan(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: KvScanDto,
  ) {
    return this.keyValue.scan(session, params.id, dto);
  }

  @Post('kv/value')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Value retrieved')
  kvValue(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: KvValueDto,
  ) {
    return this.keyValue.value(session, params.id, dto);
  }

  @Post('kv/command')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Command ran')
  kvCommand(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: KvCommandDto,
  ) {
    return this.keyValue.command(session, params.id, dto);
  }

  /** The exact command a key change will run. Admins only: it is the first step of changing data. */
  @Post('kv/changes/preview')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change previewed')
  kvPreviewChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: KvChangeDto,
  ) {
    return this.keyValue.previewChange(session, params.id, dto);
  }

  /** Read-write connection and a fresh password, checked by the service. */
  @Post('kv/changes')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change saved')
  kvApplyChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: KvChangeDto,
  ) {
    return this.keyValue.applyChange(session, params.id, dto);
  }

  @Get('documents/tree')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Collections retrieved')
  documentTree(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Query() query: DocTreeQueryDto,
  ) {
    return this.documents.tree(session, params.id, query.database);
  }

  @Get('documents/collection')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Collection retrieved')
  documentCollection(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Query() query: DocCollectionQueryDto,
  ) {
    return this.documents.collection(session, params.id, query);
  }

  /** A POST so the filter (JSON) travels in a body. Reads only. */
  @Post('documents/find')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Documents retrieved')
  documentFind(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: DocFindDto,
  ) {
    return this.documents.find(session, params.id, dto);
  }

  @Post('documents/query')
  @MinRole('viewer')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Query ran')
  documentQuery(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: DocQueryDto,
  ) {
    return this.documents.query(session, params.id, dto);
  }

  @Post('documents/changes/preview')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change previewed')
  documentPreviewChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: DocChangeDto,
  ) {
    return this.documents.previewChange(session, params.id, dto);
  }

  @Post('documents/changes')
  @MinRole('admin')
  @Header('Cache-Control', NO_STORE)
  @ResponseMessage('Change saved')
  documentApplyChange(
    @CurrentSession() session: RequestSession,
    @Param() params: ConnectionIdParamDto,
    @Body() dto: DocChangeDto,
  ) {
    return this.documents.applyChange(session, params.id, dto);
  }
}
