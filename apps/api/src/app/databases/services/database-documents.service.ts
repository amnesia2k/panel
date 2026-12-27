import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  DOCUMENTS_PAGE,
  HISTORY_KEEP_PER_ACCOUNT,
} from '../databases.constants';
import { redactJson } from '../domain/mongo-query';
import type {
  DocCollectionInfo,
  DocPage,
  DocQueryResult,
  DocTree,
} from '../engines/document-engine';
import type {
  DocCollectionQueryDto,
  DocFindDto,
  DocQueryDto,
} from '../dtos/databases.dto';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

export interface DocQueryRun extends DocQueryResult {
  durationMs: number;
  wrote: boolean;
}

/**
 * Document databases (MongoDB): collections, a page of documents with a
 * filter, sort and projection, and find/aggregate/count from the query
 * editor. Only pipelines with $out or $merge can write, and only for an
 * admin with a fresh password on a read-write connection.
 */
@Injectable()
export class DatabaseDocumentsService {
  private readonly logger = new Logger(DatabaseDocumentsService.name);

  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
  ) {}

  tree(
    session: RequestSession,
    id: string,
    database?: string,
  ): Promise<DocTree> {
    const connection = this.connections.find(id);
    return this.runner.runDocument(
      session,
      connection,
      undefined,
      ({ engine, pool, ctx }) => engine.tree(pool, ctx, database ?? ''),
    );
  }

  collection(
    session: RequestSession,
    id: string,
    dto: DocCollectionQueryDto,
  ): Promise<DocCollectionInfo> {
    const connection = this.connections.find(id);
    return this.runner.runDocument(
      session,
      connection,
      undefined,
      ({ engine, pool, ctx }) =>
        engine.collection(pool, ctx, {
          database: dto.database ?? '',
          collection: dto.collection,
        }),
    );
  }

  find(session: RequestSession, id: string, dto: DocFindDto): Promise<DocPage> {
    const connection = this.connections.find(id);
    return this.runner.runDocument(
      session,
      connection,
      undefined,
      ({ engine, pool, ctx }) =>
        engine.find(pool, ctx, {
          ref: { database: dto.database ?? '', collection: dto.collection },
          filter: dto.filter ?? '',
          sort: dto.sort ?? '',
          projection: dto.projection ?? '',
          cursor: dto.cursor ?? '',
          limit: DOCUMENTS_PAGE,
          timeoutMs: connection.statementTimeoutMs,
        }),
    );
  }

  async query(
    session: RequestSession,
    id: string,
    dto: DocQueryDto,
  ): Promise<DocQueryRun> {
    const connection = this.connections.find(id);
    const write = dto.allowWrites === true;
    if (write) await this.runner.requireWriteAccess(session, connection);
    const started = Date.now();
    const result = await this.runner.runDocument(
      session,
      connection,
      undefined,
      ({ engine, pool, ctx }) =>
        engine.query(pool, ctx, {
          ref: { database: dto.database ?? '', collection: dto.collection },
          operation: dto.operation,
          body: dto.body,
          readOnly: !write,
          timeoutMs: connection.statementTimeoutMs,
          maxDocuments: DOCUMENTS_PAGE,
        }),
    );
    const durationMs = Date.now() - started;
    const redacted = `${dto.operation} ${dto.collection} ${redactJson(dto.body)}`;
    this.repo.addHistory(
      {
        connectionId: connection.id,
        account: session.username,
        statement: redacted,
        durationMs,
        rowCount: result.count ?? result.documents.length,
        createdAt: Date.now(),
      },
      HISTORY_KEEP_PER_ACCOUNT,
    );
    if (write) {
      this.logger.log(
        `${session.username} ran a pipeline that may write on "${connection.name}" (${connection.engine}): ${redacted}`,
      );
    }
    return { ...result, durationMs, wrote: write };
  }
}
