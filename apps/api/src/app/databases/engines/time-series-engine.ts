import type { Cell } from '../domain/cells';
import type { BuiltPreview, ChangeResult } from './data-change';
import type { CallContext, EngineBase } from './database-engine';

/**
 * The time-series model (InfluxDB 2; InfluxDB 3's SQL later): buckets,
 * the measurements in one, their fields and tags, the latest points as a
 * table, a query in the engine's language with a chart of the result, and
 * writing a point or deleting a time range.
 */

export interface TsBucket {
  name: string;
  /** How long points are kept; null for for ever. */
  retentionSeconds: number | null;
  /** _monitoring and _tasks belong to InfluxDB itself. */
  system: boolean;
}

export interface TsTree {
  /** The organisation the buckets belong to. */
  org: string;
  buckets: TsBucket[];
}

export interface TsMeasurementInfo {
  bucket: string;
  measurement: string;
  fields: string[];
  tags: string[];
}

/** Rows as the page shows them; each a point, columns as the engine names them. */
export interface TsTable {
  columns: string[];
  rows: Cell[][];
  truncated: Array<[number, number]>;
  /** More rows matched than were kept. */
  hasMore: boolean;
}

export interface TsLatestRequest {
  bucket: string;
  measurement: string;
  /** How far back to look. */
  rangeSeconds: number;
  limit: number;
  timeoutMs: number;
}

export type TsLanguage = 'flux' | 'influxql';

export interface TsQueryRequest {
  language: TsLanguage;
  text: string;
  /** InfluxQL names its database: the bucket. Flux names it in the text. */
  bucket: string;
  /** Refuses statements that write or send data elsewhere (domain/influx.ts). */
  readOnly: boolean;
  timeoutMs: number;
  maxRows: number;
  /** Lets cancel() find this query. */
  queryId?: string;
}

/** Writing points and deleting a time range: built and shown by the adapter. */
export type TsChange =
  | {
      kind: 'points.write';
      bucket: string;
      /** Line protocol, one point per line. */
      lines: string;
      precision: 'ns' | 'us' | 'ms' | 's';
    }
  | {
      kind: 'points.delete';
      bucket: string;
      /** RFC 3339 times. */
      start: string;
      stop: string;
      /** InfluxDB's delete predicate, such as _measurement="cpu"; '' for every series. */
      predicate: string;
    };

export interface TimeSeriesEngine<Pool = unknown> extends EngineBase<Pool> {
  readonly model: 'time-series';
  tree(pool: Pool, ctx: CallContext): Promise<TsTree>;
  measurements(pool: Pool, ctx: CallContext, bucket: string): Promise<string[]>;
  measurement(
    pool: Pool,
    ctx: CallContext,
    bucket: string,
    measurement: string,
  ): Promise<TsMeasurementInfo>;
  latest(
    pool: Pool,
    ctx: CallContext,
    request: TsLatestRequest,
  ): Promise<TsTable>;
  query(pool: Pool, ctx: CallContext, request: TsQueryRequest): Promise<TsTable>;
  /** Stops a running query; false when it had already finished. */
  cancel(queryId: string): boolean;
  previewChange(change: TsChange): BuiltPreview;
  applyChange(
    pool: Pool,
    ctx: CallContext,
    change: TsChange,
    timeoutMs: number,
  ): Promise<ChangeResult>;
}
