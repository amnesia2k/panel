import { Inject, Injectable } from '@nestjs/common';
import type { DatabasesSqliteQueryResult } from '@panel/protocol';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { MAX_SQLITE_ROWS } from '../databases.constants';
import { CellCollector } from '../domain/cells';
import { DatabaseError } from '../domain/database-error';
import { sqlitePlanToTree } from '../domain/explain-tree';
import type {
  CallContext,
  ConnectionTarget,
  DatabaseEngine,
  DatabaseTree,
  ExplainNode,
  QueryRequest,
  QueryResult,
  SqlDialect,
  TableInfo,
  TableRef,
} from './database-engine';
import type { EngineOverview } from './health';
import { sqliteOverview } from './sqlite.health';

/** A SQLite "pool" is just the file: every query is one helper call. */
export interface SqliteHandle {
  path: string;
}

export const sqliteDialect: SqlDialect = {
  quoteIdent: (name) => `"${name.replace(/"/g, '""')}"`,
  placeholder: () => '?',
  textMatch: (column, placeholder) =>
    `CAST(${column} AS TEXT) LIKE ${placeholder} ESCAPE '\\'`,
  qualify: (ref) => sqliteDialect.quoteIdent(ref.table),
};

/** The browse statements are small; this is their own limit, not the user's. */
const CATALOG_TIMEOUT_MS = 10_000;
/**
 * The helper stops a SQLite worker at 25 s (its calls end at 30 s), so a
 * longer connection limit can't apply here.
 */
const MAX_SQLITE_TIMEOUT_MS = 25_000;

function str(value: unknown): string {
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  )
    return String(value);
  return '';
}

/**
 * SQLite files belong to app accounts and the API runs as `panel`, so the
 * API never opens them. The helper runs each statement as the file's owner
 * in a short-lived worker (databases.sqliteQuery), read-only unless the
 * request may write, with its own timeout and row cap.
 */
@Injectable()
export class SqliteEngine implements DatabaseEngine<SqliteHandle> {
  readonly id = 'sqlite' as const;
  readonly label = 'SQLite';
  readonly model = 'relational' as const;
  readonly defaultPort = 0;
  readonly dialect = sqliteDialect;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: false,
    // Each query is its own worker, stopped by its timeout.
    cancel: false,
    explain: true,
    listDatabases: false,
  };

  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  open(target: ConnectionTarget): Promise<SqliteHandle> {
    return Promise.resolve({ path: target.sqlitePath });
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  private async call(
    handle: SqliteHandle,
    ctx: CallContext,
    sql: string,
    options: {
      params?: Array<string | number | boolean | null>;
      readOnly: boolean;
      maxRows: number;
      timeoutMs: number;
    },
  ): Promise<DatabasesSqliteQueryResult> {
    try {
      return await this.helper.call(
        'databases.sqliteQuery',
        {
          path: handle.path,
          sql,
          // SQLite has no boolean type: TRUE is 1.
          params: (options.params ?? []).map((value) =>
            typeof value === 'boolean' ? (value ? 1 : 0) : value,
          ),
          readOnly: options.readOnly,
          maxRows: Math.min(Math.max(1, options.maxRows), MAX_SQLITE_ROWS),
          timeoutMs: Math.min(options.timeoutMs, MAX_SQLITE_TIMEOUT_MS),
        },
        ctx.ticket,
      );
    } catch (error) {
      if (error instanceof HelperRpcError && error.code === 'timeout') {
        throw new DatabaseError(
          'timeout',
          'The query ran longer than 25 seconds and was stopped. SQLite queries from the panel are limited to that.',
        );
      }
      // The helper's bad_request carries SQLite's own message (a syntax
      // error, a missing table), which says how to fix the query.
      if (error instanceof HelperRpcError && error.code === 'bad_request') {
        if (/readonly database|read-only/i.test(error.message)) {
          throw new DatabaseError(
            'read_only',
            'This connection is read-only, so SQLite refused the change.',
          );
        }
        if (/interrupt|timed? ?out/i.test(error.message)) {
          throw new DatabaseError(
            'timeout',
            'The query ran longer than the time limit and was stopped.',
          );
        }
        throw new DatabaseError('query_failed', error.message);
      }
      throw error;
    }
  }

  private async catalog(
    handle: SqliteHandle,
    ctx: CallContext,
    sql: string,
    params: Array<string | number | null> = [],
  ): Promise<Array<Record<string, unknown>>> {
    const result = await this.call(handle, ctx, sql, {
      params,
      readOnly: true,
      maxRows: MAX_SQLITE_ROWS,
      timeoutMs: CATALOG_TIMEOUT_MS,
    });
    return result.rows.map((row) =>
      Object.fromEntries(
        result.columns.map((column, index) => [column, row[index]]),
      ),
    );
  }

  async version(handle: SqliteHandle, ctx: CallContext): Promise<string> {
    const rows = await this.catalog(
      handle,
      ctx,
      'SELECT sqlite_version() AS v',
    );
    return `SQLite ${str(rows[0]?.v)}`;
  }

  async tree(handle: SqliteHandle, ctx: CallContext): Promise<DatabaseTree> {
    const rows = await this.catalog(
      handle,
      ctx,
      `SELECT name, type FROM sqlite_schema
        WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
        ORDER BY name`,
    );
    return {
      databases: ['main'],
      current: 'main',
      schemas: [
        {
          name: 'main',
          // SQLite keeps no row estimates; counting would read every page.
          tables: rows.map((row) => ({
            name: str(row.name),
            kind: row.type === 'view' ? 'view' : 'table',
            estimatedRows: null,
          })),
        },
      ],
    };
  }

  async table(
    handle: SqliteHandle,
    ctx: CallContext,
    ref: TableRef,
  ): Promise<TableInfo> {
    const master = await this.catalog(
      handle,
      ctx,
      "SELECT type, sql FROM sqlite_schema WHERE name = ? AND type IN ('table', 'view')",
      [ref.table],
    );
    const entry = master[0];
    if (!entry)
      throw new DatabaseError('query_failed', `no such table: ${ref.table}`);
    const columns = await this.catalog(
      handle,
      ctx,
      'SELECT name, type, "notnull" AS not_null, dflt_value, pk FROM pragma_table_info(?) ORDER BY cid',
      [ref.table],
    );
    const indexList = await this.catalog(
      handle,
      ctx,
      'SELECT name, "unique" AS is_unique, origin FROM pragma_index_list(?)',
      [ref.table],
    );
    const indexes: TableInfo['indexes'] = [];
    for (const index of indexList) {
      const name = str(index.name);
      const cols = await this.catalog(
        handle,
        ctx,
        'SELECT name FROM pragma_index_info(?) ORDER BY seqno',
        [name],
      );
      const sql = await this.catalog(
        handle,
        ctx,
        "SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = ?",
        [name],
      );
      indexes.push({
        name,
        columns: cols.map((col) => str(col.name)),
        unique: Number(index.is_unique) === 1,
        primary: index.origin === 'pk',
        definition: str(sql[0]?.sql),
      });
    }
    const fks = await this.catalog(
      handle,
      ctx,
      'SELECT id, "table" AS ref_table, "from" AS col, "to" AS ref_col FROM pragma_foreign_key_list(?) ORDER BY id, seq',
      [ref.table],
    );
    const foreignKeys = new Map<string, TableInfo['foreignKeys'][number]>();
    for (const fk of fks) {
      const id = str(fk.id);
      const key = foreignKeys.get(id) ?? {
        name: `fk_${id}`,
        columns: [],
        refSchema: 'main',
        refTable: str(fk.ref_table),
        refColumns: [],
      };
      key.columns.push(str(fk.col));
      key.refColumns.push(str(fk.ref_col));
      foreignKeys.set(id, key);
    }
    const primaryKey = columns
      .filter((column) => Number(column.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((column) => str(column.name));
    return {
      ref,
      kind: entry.type === 'view' ? 'view' : 'table',
      columns: columns.map((column) => ({
        name: str(column.name),
        type: str(column.type),
        nullable: Number(column.not_null) === 0,
        defaultValue:
          column.dflt_value === null || column.dflt_value === undefined
            ? null
            : str(column.dflt_value),
      })),
      primaryKey,
      indexes,
      foreignKeys: [...foreignKeys.values()],
      ddl: str(entry.sql),
    };
  }

  async query(
    handle: SqliteHandle,
    ctx: CallContext,
    request: QueryRequest,
  ): Promise<QueryResult> {
    // One more row than wanted tells whether there are more.
    const result = await this.call(handle, ctx, request.sql, {
      params: request.params,
      readOnly: request.readOnly,
      maxRows: request.maxRows + 1,
      timeoutMs: request.timeoutMs,
    });
    request.onColumns?.(result.columns);
    const collector = new CellCollector();
    let hasMore = result.truncated;
    for (const row of result.rows) {
      if (request.onRow) {
        if (!request.onRow(row)) break;
        continue;
      }
      if (collector.rows.length < request.maxRows) collector.add(row);
      else hasMore = true;
    }
    return {
      columns: result.columns,
      rows: collector.rows,
      truncated: collector.truncated,
      hasMore,
      rowsAffected: result.columns.length === 0 ? result.rowsChanged : null,
      command: result.columns.length === 0 ? 'OK' : 'SELECT',
    };
  }

  async explain(
    handle: SqliteHandle,
    ctx: CallContext,
    request: { database: string; sql: string; timeoutMs: number },
  ): Promise<ExplainNode[]> {
    const result = await this.call(
      handle,
      ctx,
      `EXPLAIN QUERY PLAN ${request.sql}`,
      {
        readOnly: true,
        maxRows: MAX_SQLITE_ROWS,
        timeoutMs: request.timeoutMs,
      },
    );
    const index = (name: string) => result.columns.indexOf(name);
    return sqlitePlanToTree(
      result.rows.map((row) => ({
        id: Number(row[index('id')]),
        parent: Number(row[index('parent')]),
        detail: str(row[index('detail')]),
      })),
    );
  }

  cancel(): Promise<boolean> {
    return Promise.resolve(false);
  }

  overview(handle: SqliteHandle, ctx: CallContext): Promise<EngineOverview> {
    return sqliteOverview((sql) => this.catalog(handle, ctx, sql));
  }
}
