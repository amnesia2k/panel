import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import { HISTORY_KEEP_PER_ACCOUNT, PAGE_ROWS } from '../databases.constants';
import { confirmName, requireConfirm } from '../domain/confirm';
import { classifyCypher } from '../domain/destructive';
import { redactStatement } from '../domain/redact';
import type {
  CypherResult,
  GraphItems,
  GraphSchema,
  Neighbourhood,
} from '../engines/graph-engine';
import type {
  GraphItemsDto,
  GraphNeighboursDto,
  GraphQueryDto,
} from '../dtos/graph.dto';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { DatabaseAuditService } from './database-audit.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

/** Nodes or relationships per Browse page: a table a person reads, and a graph that stays legible. */
export const GRAPH_PAGE = 100;
/** Neighbours drawn around one node; more are listed as "and N more" by the page. */
export const NEIGHBOURS_SHOWN = 50;

export interface CypherRun extends CypherResult {
  durationMs: number;
  wrote: boolean;
}

/**
 * Graph databases (Neo4j): the schema, nodes by label and relationships
 * by type, one node's neighbours, and Cypher. The same rules as SQL:
 * READ transactions unless an admin with a fresh password writes on a
 * read-write connection; destructive queries need the database's name.
 */
@Injectable()
export class DatabaseGraphService {
  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
    private readonly audit: DatabaseAuditService,
  ) {}

  schema(session: RequestSession, id: string, database?: string): Promise<GraphSchema> {
    const connection = this.connections.find(id);
    return this.runner.runGraph(session, connection, database, ({ engine, pool, ctx, database: db }) =>
      engine.schema(pool, ctx, db),
    );
  }

  items(session: RequestSession, id: string, dto: GraphItemsDto): Promise<GraphItems> {
    const connection = this.connections.find(id);
    return this.runner.runGraph(session, connection, dto.database, ({ engine, pool, ctx, database }) =>
      engine.items(pool, ctx, {
        database,
        kind: dto.kind,
        name: dto.name,
        skip: dto.skip ?? 0,
        limit: GRAPH_PAGE,
        timeoutMs: connection.statementTimeoutMs,
      }),
    );
  }

  neighbours(session: RequestSession, id: string, dto: GraphNeighboursDto): Promise<Neighbourhood> {
    const connection = this.connections.find(id);
    return this.runner.runGraph(session, connection, dto.database, ({ engine, pool, ctx, database }) =>
      engine.neighbours(pool, ctx, {
        database,
        id: dto.nodeId,
        limit: NEIGHBOURS_SHOWN,
        timeoutMs: connection.statementTimeoutMs,
      }),
    );
  }

  async query(session: RequestSession, id: string, dto: GraphQueryDto): Promise<CypherRun> {
    const connection = this.connections.find(id);
    const write = dto.allowWrites === true;
    if (write) {
      await this.runner.requireWriteAccess(session, connection);
      requireConfirm(
        classifyCypher(dto.query),
        dto.confirm,
        confirmName(connection, dto.database) || 'neo4j',
      );
    }
    if (dto.query.trim() === '') throw new BadRequestException('Write a Cypher query first.');
    const started = Date.now();
    const result = await this.runner.runGraph(
      session,
      connection,
      dto.database,
      ({ engine, pool, ctx, database }) =>
        engine.cypher(pool, ctx, {
          database,
          query: dto.query,
          readOnly: !write,
          timeoutMs: connection.statementTimeoutMs,
          maxRows: PAGE_ROWS,
        }),
    );
    const durationMs = Date.now() - started;
    const redacted = redactStatement(dto.query);
    this.repo.addHistory(
      {
        connectionId: connection.id,
        account: session.username,
        statement: redacted,
        durationMs,
        rowCount: result.rowsAffected ?? result.rows.length,
        createdAt: Date.now(),
      },
      HISTORY_KEEP_PER_ACCOUNT,
    );
    if (write) {
      await this.audit.record(
        session,
        'databases.query',
        connection,
        dto.database || connection.database,
        redacted,
        result.rowsAffected,
      );
    }
    return { ...result, durationMs, wrote: write };
  }
}
