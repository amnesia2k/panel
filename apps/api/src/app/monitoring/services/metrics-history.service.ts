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

  /** Every stored point in the range, as aligned columns. */
  forRange(range: HistoryRange): MetricHistory {
    const since = this.now() - HISTORY_RANGES[range];
    const points = this.history.findSince(LOCAL_SERVER_ID, since);
    return {
      range,
      resolutionSeconds: HISTORY_INTERVAL_MS / 1000,
      ...alignSeries(points, HISTORY_METRICS),
    };
  }
}
