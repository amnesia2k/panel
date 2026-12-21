import { Controller, Get, Query } from '@nestjs/common';
import { ResponseMessage } from '../../../common/interceptors/response.interceptor';
import type { MetricSnapshot } from '../domain/metric-snapshot';
import { MetricHistoryQueryDto } from '../dtos/monitoring.dto';
import { MetricsHistoryService } from '../services/metrics-history.service';
import { MetricsSamplerService } from '../services/metrics-sampler.service';

/** GET /metrics/current */
export interface CurrentMetrics {
  /** False when the server's /proc can't be read (the panel isn't on Linux). */
  available: boolean;
  /** Null for the first couple of seconds after the panel starts. */
  snapshot: MetricSnapshot | null;
}

/** Live and historical server metrics. Any logged-in user may read them. */
@Controller('metrics')
export class MetricsController {
  constructor(
    private readonly sampler: MetricsSamplerService,
    private readonly metricsHistory: MetricsHistoryService,
  ) {}

  @Get('current')
  @ResponseMessage('Current metrics retrieved')
  current(): CurrentMetrics {
    return {
      available: this.sampler.isAvailable,
      snapshot: this.sampler.current() ?? null,
    };
  }

  @Get('history')
  @ResponseMessage('Metric history retrieved')
  history(@Query() query: MetricHistoryQueryDto) {
    return this.metricsHistory.forRange(query.range);
  }
}
