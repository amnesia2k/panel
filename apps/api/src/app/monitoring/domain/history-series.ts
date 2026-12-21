import type { HistoryMetric } from '../monitoring.constants';

/** One stored value. */
export interface MetricPoint {
  ts: number;
  metric: HistoryMetric;
  value: number;
}

/**
 * History in columns, ready for a chart: one shared time axis and one array
 * per metric, null where a value is missing.
 */
export interface HistorySeries {
  timestamps: number[];
  series: Record<HistoryMetric, (number | null)[]>;
}

/** Lines the stored points up by time. Points must be sorted by ts. */
export function alignSeries(
  points: readonly MetricPoint[],
  metrics: readonly HistoryMetric[],
): HistorySeries {
  const timestamps: number[] = [];
  const rowByTs = new Map<number, number>();
  for (const point of points) {
    if (rowByTs.has(point.ts)) continue;
    rowByTs.set(point.ts, timestamps.length);
    timestamps.push(point.ts);
  }

  const series = Object.fromEntries(
    metrics.map((metric) => [
      metric,
      new Array<number | null>(timestamps.length).fill(null),
    ]),
  ) as Record<HistoryMetric, (number | null)[]>;
  for (const point of points) {
    const column = series[point.metric];
    const row = rowByTs.get(point.ts);
    if (column && row !== undefined) column[row] = point.value;
  }
  return { timestamps, series };
}
