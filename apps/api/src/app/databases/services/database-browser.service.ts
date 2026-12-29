import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  HISTORY_KEEP_PER_ACCOUNT,
  MAX_EXPORT_BYTES,
  MAX_EXPORT_ROWS,
  PAGE_ROWS,
} from '../databases.constants';
import type { Cell } from '../domain/cells';
import { toCell } from '../domain/cells';
import type {
  QueryHistoryEntry,
  SavedConnection,
  SavedQuery,
} from '../domain/connection';
import { confirmName, requireConfirm, sqlFlavour } from '../domain/confirm';
import { classifySql } from '../domain/destructive';
import { csvRow, jsonRow, jsonRowKeys } from '../domain/export-format';
import { redactStatement } from '../domain/redact';
import { buildRowsQuery, nextCursor } from '../domain/rows-query';
import type {
  DatabaseTree,
  ExplainNode,
  QueryResult,
  TableInfo,
  TableRef,
} from '../engines/database-engine';
import type {
  ExplainDto,
  ExportDto,
  QueryDto,
  RowsDto,
  SaveQueryDto,
  TableQueryDto,
} from '../dtos/databases.dto';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { DatabaseAuditService } from './database-audit.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

/** How long a table's columns are trusted for building row queries. */
const TABLE_CACHE_MS = 30_000;
/** History rows the query page shows. */
const HISTORY_SHOWN = 50;
/** Export values are written whole, up to this (the display cap is much smaller). */
const EXPORT_VALUE_CHARS = 16 * 1024 * 1024;

export interface RowsPage extends QueryResult {
  nextCursor: string | null;
  durationMs: number;
}

export interface QueryRun extends QueryResult {
  durationMs: number;
  /** Ran outside a READ ONLY transaction. */
  wrote: boolean;
}

/**
 * Reading a database: its tree, a table's structure, pages of rows, the
 * query editor, plans and exports. Everything runs read-only unless an
 * admin with a fresh password asks to write on a read-write connection.
 */
@Injectable()
export class DatabaseBrowserService {
  private readonly logger = new Logger(DatabaseBrowserService.name);
  private readonly tables = new Map<string, { info: TableInfo; at: number }>();

  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
    private readonly audit: DatabaseAuditService,
  ) {}

  tree(
    session: RequestSession,
    id: string,
    database?: string,
  ): Promise<DatabaseTree> {
    const connection = this.connections.find(id);
    return this.runner.run(
      session,
      connection,
      database,
      ({ engine, pool, ctx, database: db }) => engine.tree(pool, ctx, db),
    );
  }

  private ref(connection: SavedConnection, dto: TableQueryDto): TableRef {
    const database = dto.database || connection.database;
    // MySQL's schema is its database; SQLite has one, "main".
    const schema = this.runner.engine(connection.engine).capabilities.schemas
      ? dto.schema
      : database || dto.schema;
    return { database, schema, table: dto.table };
  }

  async table(
    session: RequestSession,
    id: string,
    dto: TableQueryDto,
  ): Promise<TableInfo> {
    const connection = this.connections.find(id);
    const ref = this.ref(connection, dto);
    const info = await this.runner.run(
      session,
      connection,
      ref.database,
      ({ engine, pool, ctx }) => engine.table(pool, ctx, ref),
    );
    this.tables.set(this.tableKey(connection, ref), { info, at: Date.now() });
    return info;
  }

  private tableKey(connection: SavedConnection, ref: TableRef): string {
    return [
      connection.id,
      connection.updatedAt,
      ref.database,
      ref.schema,
      ref.table,
    ].join('\u0000');
  }

  private async cachedTable(
    session: RequestSession,
    connection: SavedConnection,
    ref: TableRef,
  ): Promise<TableInfo> {
    const cached = this.tables.get(this.tableKey(connection, ref));
    if (cached && Date.now() - cached.at < TABLE_CACHE_MS) return cached.info;
    return this.table(session, connection.id, ref);
  }

  async rows(
    session: RequestSession,
    id: string,
    dto: RowsDto,
  ): Promise<RowsPage> {
    const connection = this.connections.find(id);
    const ref = this.ref(connection, dto);
    const info = await this.cachedTable(session, connection, ref);
    const engine = this.runner.engine(connection.engine);
    const rowsPage = engine.rowsPage?.bind(engine);
    if (rowsPage) {
      // Wide-column engines page and filter by their own rules.
      const started = Date.now();
      const page = await this.runner.run(
        session,
        connection,
        ref.database,
        ({ pool, ctx }) =>
          rowsPage(pool, ctx, info, {
            sort: dto.sort,
            dir: dto.dir ?? 'asc',
            filters: dto.filters ?? [],
            cursor: dto.cursor,
            limit: PAGE_ROWS,
            timeoutMs: connection.statementTimeoutMs,
          }),
      );
      return { ...page, durationMs: Date.now() - started };
    }
    let built: ReturnType<typeof buildRowsQuery>;
    try {
      built = buildRowsQuery(engine.dialect, info, {
        sort: dto.sort,
        dir: dto.dir ?? 'asc',
        filters: dto.filters ?? [],
        cursor: dto.cursor,
        limit: PAGE_ROWS,
      });
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
    const started = Date.now();
    const result = await this.runner.run(
      session,
      connection,
      ref.database,
      ({ pool, ctx, database }) =>
        engine.query(pool, ctx, {
          database,
          sql: built.sql,
          params: built.params,
          readOnly: true,
          timeoutMs: connection.statementTimeoutMs,
          maxRows: PAGE_ROWS,
          adHoc: false,
        }),
    );
    return {
      ...result,
      nextCursor: nextCursor(
        built.paging,
        result.rows.at(-1),
        PAGE_ROWS,
        result.hasMore,
      ),
      durationMs: Date.now() - started,
    };
  }

  async query(
    session: RequestSession,
    id: string,
    dto: QueryDto,
  ): Promise<QueryRun> {
    const connection = this.connections.find(id);
    const write = dto.allowWrites === true;
    if (write) {
      await this.runner.requireWriteAccess(session, connection);
      // Only statements that may write are checked: a read-only run can't
      // drop anything, the engine refuses it.
      requireConfirm(
        classifySql(dto.sql, sqlFlavour(connection.engine)),
        dto.confirm,
        confirmName(connection, dto.database),
      );
    }
    const started = Date.now();
    const result = await this.runner.run(
      session,
      connection,
      dto.database,
      ({ engine, pool, ctx, database }) =>
        engine.query(pool, ctx, {
          database,
          sql: dto.sql,
          readOnly: !write,
          timeoutMs: connection.statementTimeoutMs,
          maxRows: PAGE_ROWS,
          queryId: dto.queryId,
          adHoc: true,
        }),
    );
    const durationMs = Date.now() - started;
    const redacted = redactStatement(dto.sql);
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

  explain(
    session: RequestSession,
    id: string,
    dto: ExplainDto,
  ): Promise<ExplainNode[]> {
    const connection = this.connections.find(id);
    return this.runner.run(
      session,
      connection,
      dto.database,
      ({ engine, pool, ctx, database }) =>
        engine.explain(pool, ctx, {
          database,
          sql: dto.sql,
          timeoutMs: connection.statementTimeoutMs,
        }),
    );
  }

  async cancel(
    session: RequestSession,
    id: string,
    queryId: string,
  ): Promise<{ cancelled: boolean }> {
    const connection = this.connections.find(id);
    const engine = this.runner.engine(connection.engine);
    if (!engine.capabilities.cancel) {
      throw new BadRequestException(
        `${engine.label} queries stop at their time limit; they can't be cancelled.`,
      );
    }
    try {
      return { cancelled: await engine.cancel(undefined, queryId) };
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
  }

  /**
   * Streams a statement's result (read-only) or a whole table as CSV or
   * JSON, up to MAX_EXPORT_BYTES. Waits for the columns before answering,
   * so a bad statement is a normal error rather than a broken download.
   */
  async export(
    session: RequestSession,
    id: string,
    dto: ExportDto,
  ): Promise<StreamableFile> {
    const connection = this.connections.find(id);
    const engine = this.runner.engine(connection.engine);
    let sql = dto.sql;
    let name = 'query';
    if (!sql) {
      if (!dto.table)
        throw new BadRequestException('Export a statement or a table.');
      const ref = this.ref(connection, {
        database: dto.database,
        schema: dto.schema ?? '',
        table: dto.table,
      });
      await this.cachedTable(session, connection, ref);
      sql = `SELECT * FROM ${engine.dialect.qualify(ref)}`;
      name = dto.table;
    }

    const out = new PassThrough();
    let bytes = 0;
    let rows = 0;
    let keys: string[] = [];
    let columnsSeen = false;
    let ready: () => void = () => undefined;
    const columnsReady = new Promise<void>((resolve) => (ready = resolve));
    const write = (chunk: string): boolean => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_EXPORT_BYTES) return false;
      out.write(chunk);
      return true;
    };

    const finished = this.runner
      .run(session, connection, dto.database, ({ pool, ctx, database }) =>
        engine.query(pool, ctx, {
          database,
          sql: sql ?? '',
          readOnly: true,
          timeoutMs: connection.statementTimeoutMs,
          maxRows: MAX_EXPORT_ROWS,
          adHoc: dto.sql !== undefined,
          onColumns: (columns) => {
            if (columnsSeen) return;
            columnsSeen = true;
            keys = jsonRowKeys(columns);
            if (dto.format === 'csv') write(csvRow(columns));
            else write('[\n');
            ready();
          },
          onRow: (values) => {
            const cells: Cell[] = values.map(
              (value) => toCell(value, EXPORT_VALUE_CHARS).cell,
            );
            const line =
              dto.format === 'csv'
                ? csvRow(cells)
                : `${rows === 0 ? '' : ',\n'}${jsonRow(keys, cells)}`;
            rows += 1;
            return write(line) && rows < MAX_EXPORT_ROWS;
          },
        }),
      )
      .then(() => {
        if (dto.format === 'json') out.write('\n]\n');
        out.end();
      });

    // Either the columns arrive (stream the rest), or the query fails first.
    await Promise.race([columnsReady, finished]);
    finished.catch((error: unknown) => {
      this.logger.warn(
        `An export from "${connection.name}" stopped part way: ${error instanceof Error ? error.message : 'error'}`,
      );
      out.destroy(error instanceof Error ? error : new Error('export failed'));
    });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const filename = `${name.replace(/[^A-Za-z0-9._-]+/g, '_')}-${stamp}.${dto.format}`;
    return new StreamableFile(out, {
      type:
        dto.format === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'application/json; charset=utf-8',
      disposition: `attachment; filename="${filename}"`,
    });
  }

  history(session: RequestSession, id: string): QueryHistoryEntry[] {
    this.connections.find(id);
    return this.repo.listHistory(session.username, id, HISTORY_SHOWN);
  }

  savedQueries(session: RequestSession, id: string): SavedQuery[] {
    this.connections.find(id);
    return this.repo.listSavedQueries(session.username, id);
  }

  saveQuery(
    session: RequestSession,
    id: string,
    dto: SaveQueryDto,
  ): SavedQuery {
    this.connections.find(id);
    const query: SavedQuery = {
      id: randomUUID(),
      connectionId: id,
      account: session.username,
      name: dto.name.trim(),
      statement: dto.statement,
      createdAt: Date.now(),
    };
    this.repo.saveQuery(query);
    return query;
  }

  deleteSavedQuery(session: RequestSession, savedId: string): { id: string } {
    if (!this.repo.deleteSavedQuery(session.username, savedId)) {
      throw new NotFoundException('That saved query is gone.');
    }
    return { id: savedId };
  }
}
