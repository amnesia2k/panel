import { Inject, Injectable } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  DOCUMENTS_PAGE,
  HISTORY_KEEP_PER_ACCOUNT,
} from '../databases.constants';
import { confirmName, requireConfirm } from '../domain/confirm';
import { classifyMongoPipeline } from '../domain/destructive';
import { findWritingStage, redactJson } from '../domain/mongo-query';
import {
  ChangeRefusedError,
  type ChangePreview,
  type DocumentChange,
} from '../engines/data-change';
import type {
  DocCollectionInfo,
  DocPage,
  DocQueryResult,
  DocTree,
} from '../engines/document-engine';
import type {
  DocChangeDto,
  DocCollectionQueryDto,
  DocFindDto,
  DocQueryDto,
} from '../dtos/databases.dto';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { DatabaseAuditService } from './database-audit.service';
import type { AppliedChange } from './database-changes.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

export interface DocQueryRun extends DocQueryResult {
  durationMs: number;
  wrote: boolean;
}

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined)
    throw new ChangeRefusedError(`This change needs ${what}.`);
  return value;
}

/** The change a request names, with the fields its kind needs. */
export function documentChangeFrom(dto: DocChangeDto): DocumentChange {
  const target = { database: dto.database ?? '', collection: dto.collection };
  switch (dto.kind) {
    case 'document.replace':
      return {
        ...target,
        kind: dto.kind,
        id: required(dto.documentId, "the document's _id"),
        document: required(dto.documentJson, 'the document'),
      };
    case 'document.insert':
      return {
        ...target,
        kind: dto.kind,
        document: required(dto.documentJson, 'the document'),
      };
    case 'document.delete':
      return {
        ...target,
        kind: dto.kind,
        ids: required(dto.documentIds, 'the documents'),
      };
  }
}

/** The pipeline's writing stage, if the body parses (the engine reports a body that doesn't). */
function writingStage(body: string): string | null {
  try {
    return findWritingStage(JSON.parse(body));
  } catch {
    return null;
  }
}

/**
 * Document databases (MongoDB): collections, a page of documents with a
 * filter, sort and projection, find/aggregate/count from the query
 * editor, and changes from the Browse tab. Writing (a change, or a
 * pipeline with $out or $merge) needs an admin with a fresh password on a
 * read-write connection, and goes to the audit log.
 */
@Injectable()
export class DatabaseDocumentsService {
  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
    private readonly audit: DatabaseAuditService,
  ) {}

  /** The exact call a change will make, with its Extended JSON checked. */
  async previewChange(
    _session: RequestSession,
    id: string,
    dto: DocChangeDto,
  ): Promise<ChangePreview> {
    const connection = this.connections.find(id);
    try {
      const engine = this.runner.documentEngine(connection.engine);
      const { statement, destructive, reason } = await engine.previewChange(
        documentChangeFrom(dto),
      );
      return { statement, destructive, ...(reason ? { reason } : {}) };
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
  }

  async applyChange(
    session: RequestSession,
    id: string,
    dto: DocChangeDto,
  ): Promise<AppliedChange> {
    const connection = this.connections.find(id);
    await this.runner.requireWriteAccess(session, connection);
    let change: DocumentChange;
    let preview;
    try {
      change = documentChangeFrom(dto);
      preview = await this.runner
        .documentEngine(connection.engine)
        .previewChange(change);
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
    requireConfirm(
      preview,
      dto.confirm,
      confirmName(connection, change.database),
    );
    const { rowsChanged } = await this.runner.runDocument(
      session,
      connection,
      undefined,
      ({ engine, pool, ctx }) =>
        engine.applyChange(pool, ctx, change, connection.statementTimeoutMs),
    );
    await this.audit.record(
      session,
      'databases.change',
      connection,
      [change.database, change.collection].filter(Boolean).join('.'),
      preview.audited,
      rowsChanged,
    );
    return { rowsChanged, statement: preview.statement };
  }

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
    if (write) {
      await this.runner.requireWriteAccess(session, connection);
      if (dto.operation === 'aggregate') {
        requireConfirm(
          classifyMongoPipeline(writingStage(dto.body)),
          dto.confirm,
          confirmName(connection, dto.database),
        );
      }
    }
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
      await this.audit.record(
        session,
        'databases.query',
        connection,
        [dto.database, dto.collection].filter(Boolean).join('.'),
        redacted,
        null,
      );
    }
    return { ...result, durationMs, wrote: write };
  }
}
