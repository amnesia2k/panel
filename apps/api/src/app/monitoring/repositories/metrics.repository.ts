import type { MetricPoint } from '../domain/history-series';
import type { HistoryMetric } from '../monitoring.constants';

/** DI token for MetricsRepository. */
export const METRICS_REPOSITORY = Symbol('METRICS_REPOSITORY');

/** Where metric history lives. Services see only this interface. */
export interface MetricsRepository {
  /** Stores one point per metric, all at the same time. */
  insert(
    serverId: string,
    ts: number,
    values: Readonly<Record<HistoryMetric, number>>,
  ): void;
  /** Points at or after `since`, oldest first. */
  findSince(serverId: string, since: number): MetricPoint[];
  /** Deletes points older than `before`. Returns how many. */
  deleteBefore(before: number): number;
  /**
   * Averages the source resolution's points in [from, to) into buckets of
   * `resolutionMs`, replacing buckets already there. The minute points are
   * the source when sourceResolutionMs is HISTORY_INTERVAL_MS.
   */
  rollUp(
    resolutionMs: number,
    sourceResolutionMs: number,
    from: number,
    to: number,
  ): void;
  /** One resolution's averages at or after `since`, oldest first. */
  findRollupsSince(
    serverId: string,
    resolutionMs: number,
    since: number,
  ): MetricPoint[];
  /** Deletes one resolution's averages older than `before`. */
  deleteRollupsBefore(resolutionMs: number, before: number): number;
}
