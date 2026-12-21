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
}
