import { Inject, Injectable } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  HISTORY_KEEP_PER_ACCOUNT,
  TIME_SERIES_ROWS,
} from '../databases.constants';
import { confirmName, requireConfirm } from '../domain/confirm';
import { classifyInfluxql } from '../domain/influx';
import { redactStatement } from '../domain/redact';
import {
  ChangeRefusedError,
  type ChangePreview,
} from '../engines/data-change';
import type {
  TsChange,
  TsMeasurementInfo,
  TsTable,
  TsTree,
} from '../engines/time-series-engine';
import type {
  TsChangeDto,
  TsLatestDto,
  TsQueryDto,
} from '../dtos/database-models.dto';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { DatabaseAuditService } from './database-audit.service';
import type { AppliedChange } from './database-changes.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

export interface TsQueryRun extends TsTable {
  durationMs: number;
  wrote: boolean;
}

/** The latest points shown under a measurement. */
const LATEST_POINTS = 200;

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined || value === '')
    throw new ChangeRefusedError(`This change needs ${what}.`);
  return value;
}

/** The change a request names, with the fields its kind needs. */
export function tsChangeFrom(dto: TsChangeDto): TsChange {
  if (dto.kind === 'points.write') {
    return {
      kind: dto.kind,
      bucket: dto.bucket,
      lines: required(dto.lineProtocol, 'the points (line protocol)'),
      precision: dto.precision ?? 'ns',
    };
  }
  return {
    kind: dto.kind,
    bucket: dto.bucket,
    start: required(dto.start, 'a start time'),
    stop: required(dto.stop, 'a stop time'),
    predicate: dto.predicate ?? '',
  };
}

/**
 * Time-series databases (InfluxDB 2): buckets, measurements and their
 * fields and tags, the latest points, Flux and InfluxQL with a chart on
 * the page, and writing points or deleting a time range. A query that
 * may write, a write and a delete need an admin with a fresh password on
 * a read-write connection, and go to the audit log; deleting a time range
 * also needs the bucket's name typed.
 */
@Injectable()
export class DatabaseTimeSeriesService {
  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
    private readonly audit: DatabaseAuditService,
  ) {}

  tree(session: RequestSession, id: string): Promise<TsTree> {
    const connection = this.connections.find(id);
    return this.runner.runTimeSeries(
      session,
      connection,
      ({ engine, pool, ctx }) => engine.tree(pool, ctx),
    );
  }

  measurements(
    session: RequestSession,
    id: string,
    bucket: string,
  ): Promise<string[]> {
    const connection = this.connections.find(id);
    return this.runner.runTimeSeries(
      session,
      connection,
      ({ engine, pool, ctx }) => engine.measurements(pool, ctx, bucket),
    );
  }

  measurement(
    session: RequestSession,
    id: string,
    bucket: string,
    measurement: string,
  ): Promise<TsMeasurementInfo> {
    const connection = this.connections.find(id);
    return this.runner.runTimeSeries(
      session,
      connection,
      ({ engine, pool, ctx }) =>
        engine.measurement(pool, ctx, bucket, measurement),
    );
  }

  latest(
    session: RequestSession,
    id: string,
    dto: TsLatestDto,
  ): Promise<TsTable> {
    const connection = this.connections.find(id);
    return this.runner.runTimeSeries(
      session,
      connection,
      ({ engine, pool, ctx }) =>
        engine.latest(pool, ctx, {
          bucket: dto.bucket,
          measurement: dto.measurement,
          rangeSeconds: dto.rangeSeconds,
          limit: LATEST_POINTS,
          timeoutMs: connection.statementTimeoutMs,
        }),
    );
  }

  async query(
    session: RequestSession,
    id: string,
    dto: TsQueryDto,
  ): Promise<TsQueryRun> {
    const connection = this.connections.find(id);
    const write = dto.allowWrites === true;
    if (write) {
      await this.runner.requireWriteAccess(session, connection);
      if (dto.language === 'influxql') {
        requireConfirm(
          classifyInfluxql(dto.statement),
          dto.confirm,
          confirmName(connection, dto.bucket),
        );
      }
    }
    const started = Date.now();
    const result = await this.runner.runTimeSeries(
      session,
      connection,
      ({ engine, pool, ctx }) =>
        engine.query(pool, ctx, {
          language: dto.language,
          text: dto.statement,
          bucket: dto.bucket ?? '',
          readOnly: !write,
          timeoutMs: connection.statementTimeoutMs,
          maxRows: TIME_SERIES_ROWS,
          ...(dto.queryId ? { queryId: dto.queryId } : {}),
        }),
    );
    const durationMs = Date.now() - started;
    const redacted = `${dto.language}: ${redactStatement(dto.statement)}`;
    this.repo.addHistory(
      {
        connectionId: connection.id,
        account: session.username,
        statement: redacted,
        durationMs,
        rowCount: result.rows.length,
        createdAt: Date.now(),
      },
      HISTORY_KEEP_PER_ACCOUNT,
    );
    if (write) {
      await this.audit.record(
        session,
        'databases.query',
        connection,
        dto.bucket || connection.database,
        redacted,
        null,
      );
    }
    return { ...result, durationMs, wrote: write };
  }

  cancel(id: string, queryId: string): { cancelled: boolean } {
    const connection = this.connections.find(id);
    return {
      cancelled: this.runner
        .timeSeriesEngine(connection.engine)
        .cancel(queryId),
    };
  }

  previewChange(
    _session: RequestSession,
    id: string,
    dto: TsChangeDto,
  ): ChangePreview {
    const connection = this.connections.find(id);
    try {
      const { statement, destructive, reason } = this.runner
        .timeSeriesEngine(connection.engine)
        .previewChange(tsChangeFrom(dto));
      return { statement, destructive, ...(reason ? { reason } : {}) };
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
  }

  async applyChange(
    session: RequestSession,
    id: string,
    dto: TsChangeDto,
  ): Promise<AppliedChange> {
    const connection = this.connections.find(id);
    await this.runner.requireWriteAccess(session, connection);
    let change: TsChange;
    let preview;
    try {
      change = tsChangeFrom(dto);
      preview = this.runner
        .timeSeriesEngine(connection.engine)
        .previewChange(change);
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
    requireConfirm(preview, dto.confirm, confirmName(connection, change.bucket));
    const { rowsChanged } = await this.runner.runTimeSeries(
      session,
      connection,
      ({ engine, pool, ctx }) =>
        engine.applyChange(pool, ctx, change, connection.statementTimeoutMs),
    );
    await this.audit.record(
      session,
      'databases.change',
      connection,
      change.bucket,
      preview.audited,
      rowsChanged,
    );
    return { rowsChanged, statement: preview.statement };
  }
}
