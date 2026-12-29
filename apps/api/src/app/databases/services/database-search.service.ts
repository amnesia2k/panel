import { Inject, Injectable } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  HISTORY_KEEP_PER_ACCOUNT,
  SEARCH_HITS_PAGE,
} from '../databases.constants';
import { confirmName, requireConfirm } from '../domain/confirm';
import { redactJson } from '../domain/mongo-query';
import { checkIndexName } from '../domain/search-request';
import {
  ChangeRefusedError,
  type ChangePreview,
} from '../engines/data-change';
import type {
  SearchChange,
  SearchIndexInfo,
  SearchPage,
  SearchQueryResult,
  SearchTree,
} from '../engines/search-engine';
import type {
  SearchChangeDto,
  SearchPageDto,
  SearchQueryDto,
} from '../dtos/database-models.dto';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { DatabaseAuditService } from './database-audit.service';
import type { AppliedChange } from './database-changes.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

export interface SearchQueryRun extends SearchQueryResult {
  durationMs: number;
}

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined)
    throw new ChangeRefusedError(`This change needs ${what}.`);
  return value;
}

/** The change a request names, with the fields its kind needs. */
export function searchChangeFrom(dto: SearchChangeDto): SearchChange {
  switch (dto.kind) {
    case 'search.replace':
      return {
        kind: dto.kind,
        index: dto.index,
        id: required(dto.documentId, "the document's id"),
        version: required(dto.version, "the document's version"),
        document: required(dto.documentJson, 'the document'),
      };
    case 'search.insert':
      return {
        kind: dto.kind,
        index: dto.index,
        id: dto.documentId ?? '',
        document: required(dto.documentJson, 'the document'),
      };
    case 'search.delete':
      return {
        kind: dto.kind,
        index: dto.index,
        documents: required(dto.documents, 'the documents').map((d) => ({
          id: d.id,
          version: d.version,
        })),
      };
  }
}

/**
 * Search engines (Elasticsearch, OpenSearch): indices, a page of
 * documents with the simple search box, the query DSL, and one document
 * at a time changed. Reads are for anyone who may open the connection;
 * a change needs an admin with a fresh password on a read-write
 * connection, and goes to the audit log.
 */
@Injectable()
export class DatabaseSearchService {
  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
    private readonly audit: DatabaseAuditService,
  ) {}

  indices(session: RequestSession, id: string): Promise<SearchTree> {
    const connection = this.connections.find(id);
    return this.runner.runSearch(session, connection, ({ engine, pool, ctx }) =>
      engine.indices(pool, ctx),
    );
  }

  index(
    session: RequestSession,
    id: string,
    index: string,
  ): Promise<SearchIndexInfo> {
    const connection = this.connections.find(id);
    return this.runner.runSearch(session, connection, ({ engine, pool, ctx }) =>
      engine.index(pool, ctx, checkIndexName(index)),
    );
  }

  page(
    session: RequestSession,
    id: string,
    dto: SearchPageDto,
  ): Promise<SearchPage> {
    const connection = this.connections.find(id);
    return this.runner.runSearch(session, connection, ({ engine, pool, ctx }) =>
      engine.page(pool, ctx, {
        index: checkIndexName(dto.index),
        text: dto.filterText ?? '',
        cursor: dto.cursor ?? '',
        limit: SEARCH_HITS_PAGE,
        timeoutMs: connection.statementTimeoutMs,
      }),
    );
  }

  async query(
    session: RequestSession,
    id: string,
    dto: SearchQueryDto,
  ): Promise<SearchQueryRun> {
    const connection = this.connections.find(id);
    const started = Date.now();
    const result = await this.runner.runSearch(
      session,
      connection,
      ({ engine, pool, ctx }) =>
        engine.query(pool, ctx, {
          index: checkIndexName(dto.index),
          body: dto.searchBody,
          timeoutMs: connection.statementTimeoutMs,
          maxHits: SEARCH_HITS_PAGE,
        }),
    );
    const durationMs = Date.now() - started;
    this.repo.addHistory(
      {
        connectionId: connection.id,
        account: session.username,
        // The query's shape only: every value becomes "?".
        statement: `_search ${dto.index} ${redactJson(dto.searchBody)}`,
        durationMs,
        rowCount: result.hits.length,
        createdAt: Date.now(),
      },
      HISTORY_KEEP_PER_ACCOUNT,
    );
    return { ...result, durationMs };
  }

  previewChange(
    _session: RequestSession,
    id: string,
    dto: SearchChangeDto,
  ): ChangePreview {
    const connection = this.connections.find(id);
    try {
      const { statement, destructive, reason } = this.runner
        .searchEngine(connection.engine)
        .previewChange(searchChangeFrom(dto));
      return { statement, destructive, ...(reason ? { reason } : {}) };
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
  }

  async applyChange(
    session: RequestSession,
    id: string,
    dto: SearchChangeDto,
  ): Promise<AppliedChange> {
    const connection = this.connections.find(id);
    await this.runner.requireWriteAccess(session, connection);
    let change: SearchChange;
    let preview;
    try {
      change = searchChangeFrom(dto);
      preview = this.runner
        .searchEngine(connection.engine)
        .previewChange(change);
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
    requireConfirm(preview, dto.confirm, confirmName(connection, change.index));
    const { rowsChanged } = await this.runner.runSearch(
      session,
      connection,
      ({ engine, pool, ctx }) =>
        engine.applyChange(pool, ctx, change, connection.statementTimeoutMs),
    );
    await this.audit.record(
      session,
      'databases.change',
      connection,
      change.index,
      preview.audited,
      rowsChanged,
    );
    return { rowsChanged, statement: preview.statement };
  }
}
