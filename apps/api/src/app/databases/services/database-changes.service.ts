import { Injectable } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import type { SavedConnection } from '../domain/connection';
import { confirmName, requireConfirm } from '../domain/confirm';
import { redactStatement } from '../domain/redact';
import { buildRowChange, isRowEngine } from '../domain/row-change';
import type { TableRef } from '../engines/database-engine';
import {
  ChangeRefusedError,
  type ChangePreview,
  type DataChange,
  type CellValue,
  type RowValues,
} from '../engines/data-change';
import type { CellValueDto, ChangeDto } from '../dtos/databases.dto';
import { DatabaseAuditService } from './database-audit.service';
import { DatabaseConnectionsService } from './database-connections.service';
import {
  DatabaseRunnerService,
  type RunScope,
} from './database-runner.service';

export interface AppliedChange {
  rowsChanged: number;
  /** What ran, values written in (the same text the preview showed). */
  statement: string;
}

/**
 * Names that would reach Object.prototype if written as plain properties.
 * Column names come from the browser, so they are collected in a Map and
 * these are refused outright; the builder then checks every name against
 * the table's real columns.
 */
const RESERVED_COLUMN_NAMES = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/** Turns [{column, cellValue}] into values, refusing a column named twice. */
function toValues(cells: CellValueDto[] | undefined): RowValues {
  const values = new Map<string, CellValue>();
  for (const cell of cells ?? []) {
    if (RESERVED_COLUMN_NAMES.has(cell.column)) {
      throw new ChangeRefusedError(
        `A column named ${cell.column} can't be changed from the panel. Use the Query tab.`,
      );
    }
    if (values.has(cell.column)) {
      throw new ChangeRefusedError(`The column ${cell.column} is named twice.`);
    }
    values.set(cell.column, cell.cellValue);
  }
  // A prototype-less object, so a lookup never finds an inherited name.
  return Object.assign(
    Object.create(null) as RowValues,
    Object.fromEntries(values),
  );
}

/**
 * Changing data from the Browse tab (Phase 7.3): a cell, a new row, or
 * rows deleted by their primary key. The API builds each statement, with
 * every value bound as a parameter; the page shows it first, and it runs
 * in a transaction that rolls back if it would touch more rows than it
 * named. Every change goes to the audit log.
 */
@Injectable()
export class DatabaseChangesService {
  constructor(
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
    private readonly audit: DatabaseAuditService,
  ) {}

  private ref(connection: SavedConnection, dto: ChangeDto): TableRef {
    const database = dto.database || connection.database;
    const schema = this.runner.engine(connection.engine).capabilities.schemas
      ? dto.schema
      : database || dto.schema;
    return { database, schema, table: dto.table };
  }

  private change(ref: TableRef, dto: ChangeDto): DataChange {
    switch (dto.kind) {
      case 'row.update':
        return {
          kind: 'row.update',
          target: ref,
          key: toValues(dto.key),
          set: toValues(dto.set),
        };
      case 'row.insert':
        return { kind: 'row.insert', target: ref, set: toValues(dto.set) };
      case 'row.delete':
        return {
          kind: 'row.delete',
          target: ref,
          keys: (dto.rows ?? []).map((row) => toValues(row.key)),
        };
    }
  }

  /** The statement and whether it needs a typed confirmation. */
  private async build(
    scope: RunScope,
    connection: SavedConnection,
    change: DataChange,
  ) {
    const { engine, pool, ctx } = scope;
    if (engine.model !== 'relational') {
      if (!engine.previewChange)
        throw new ChangeRefusedError(
          `${engine.label} data can't be changed from the panel yet.`,
        );
      const preview = await engine.previewChange(pool, ctx, change);
      return { preview, built: undefined };
    }
    if (
      (change.kind !== 'row.update' &&
        change.kind !== 'row.insert' &&
        change.kind !== 'row.delete') ||
      !isRowEngine(connection.engine)
    ) {
      throw new ChangeRefusedError(
        'That kind of change is for another kind of database.',
      );
    }
    // Read fresh, not from the browser's cache: a change is built on the
    // table as it is now (a column added or the key changed since).
    const info = await engine.table(pool, ctx, change.target);
    const built = buildRowChange(
      engine.dialect,
      connection.engine,
      info,
      change,
    );
    const preview: ChangePreview = {
      statement: built.display,
      destructive: false,
    };
    return { preview, built };
  }

  async preview(
    session: RequestSession,
    id: string,
    dto: ChangeDto,
  ): Promise<ChangePreview> {
    const connection = this.connections.find(id);
    const ref = this.ref(connection, dto);
    try {
      return await this.runner.run(
        session,
        connection,
        ref.database,
        async (scope) => {
          return (await this.build(scope, connection, this.change(ref, dto)))
            .preview;
        },
      );
    } catch (error) {
      throw this.http(error);
    }
  }

  async apply(
    session: RequestSession,
    id: string,
    dto: ChangeDto,
  ): Promise<AppliedChange> {
    const connection = this.connections.find(id);
    await this.runner.requireWriteAccess(session, connection);
    const ref = this.ref(connection, dto);
    const change = (() => {
      try {
        return this.change(ref, dto);
      } catch (error) {
        throw this.http(error);
      }
    })();

    let statement = '';
    let audited = '';
    let rowsChanged = 0;
    try {
      await this.runner.run(
        session,
        connection,
        ref.database,
        async (scope) => {
          const { preview, built } = await this.build(
            scope,
            connection,
            change,
          );
          requireConfirm(
            preview,
            dto.confirm,
            confirmName(connection, ref.database),
          );
          statement = preview.statement;
          if (built) {
            const result = await scope.engine.query(scope.pool, scope.ctx, {
              database: scope.database,
              sql: built.sql,
              params: built.params,
              readOnly: false,
              maxRowsAffected: built.expected,
              timeoutMs: connection.statementTimeoutMs,
              maxRows: 1,
              adHoc: false,
            });
            rowsChanged = result.rowsAffected ?? 0;
            // The placeholder form: the audit log keeps the shape, never a value.
            audited = redactStatement(built.sql);
          } else if (scope.engine.applyChange) {
            rowsChanged = (
              await scope.engine.applyChange(scope.pool, scope.ctx, change)
            ).rowsChanged;
            audited = redactStatement(preview.statement);
          }
        },
      );
    } catch (error) {
      throw this.http(error);
    }
    await this.audit.record(
      session,
      'databases.change',
      connection,
      [ref.database, ref.schema !== ref.database ? ref.schema : '', ref.table]
        .filter(Boolean)
        .join('.'),
      audited,
      rowsChanged,
    );
    return { rowsChanged, statement };
  }

  private http(error: unknown) {
    return this.runner.toHttp(error, []);
  }
}
