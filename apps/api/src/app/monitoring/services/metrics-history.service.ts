import { Inject, Injectable } from '@nestjs/common';
import { alignSeries, type HistorySeries } from '../domain/history-series';
import {
  HISTORY_INTERVAL_MS,
  HISTORY_METRICS,
  HISTORY_RANGES,
  LOCAL_SERVER_ID,
  type HistoryRange,
} from '../monitoring.constants';
import {
  METRICS_REPOSITORY,
  type MetricsRepository,
} from '../repositories/metrics.repository';

/** GET /metrics/history */
export interface MetricHistory extends HistorySeries {
  range: HistoryRange;
  resolutionSeconds: number;
}

/** Reads stored metric history for the charts. */
@Injectable()
export class MetricsHistoryService {
  /** The clock, swappable in tests. */
  now: () => number = () => Date.now();

  constructor(
    @Inject(METRICS_REPOSITORY) private readonly history: MetricsRepository,
  ) {}

  /**
   * Every stored point in the range, as aligned columns: the minute points
   * up to 24 h, the 5-minute or hourly averages beyond that.
   */
  forRange(range: HistoryRange): MetricHistory {
    const { spanMs, resolutionMs } = HISTORY_RANGES[range];
    const since = this.now() - spanMs;
    const points =
      resolutionMs === HISTORY_INTERVAL_MS
        ? this.history.findSince(LOCAL_SERVER_ID, since)
        : this.history.findRollupsSince(LOCAL_SERVER_ID, resolutionMs, since);
    return {
      range,
      resolutionSeconds: resolutionMs / 1000,
      ...alignSeries(points, HISTORY_METRICS),
    };
  }
}
