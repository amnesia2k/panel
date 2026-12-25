import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  ROLLUP_INTERVAL_MS,
  ROLLUP_LOOKBACK_BUCKETS,
  ROLLUP_TIERS,
} from '../monitoring.constants';
import {
  METRICS_REPOSITORY,
  type MetricsRepository,
} from '../repositories/metrics.repository';

/**
 * Keeps the 5-minute and hourly averages behind the 7- and 30-day charts
 * (ROLLUP_TIERS), and deletes each tier past its retention.
 *
 * The first run after start averages everything the source tier still
 * holds, so a panel that was stopped for hours fills its gap; later runs
 * only redo the newest few buckets. Only finished buckets are written: a
 * bucket still filling up would show a misleading average until replaced.
 */
@Injectable()
export class MetricsRollupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MetricsRollupService.name);
  private timer?: NodeJS.Timeout;
  private ranOnce = false;

  /** The clock, swappable in tests. */
  now: () => number = () => Date.now();

  constructor(
    @Inject(METRICS_REPOSITORY) private readonly history: MetricsRepository,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => this.run(), ROLLUP_INTERVAL_MS);
    // Don't hold the process open just for the roll-up.
    this.timer.unref();
    this.run();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** One pass over every tier, finest first. Public for tests. */
  run(): void {
    const now = this.now();
    try {
      for (const tier of ROLLUP_TIERS) {
        const to = Math.floor(now / tier.resolutionMs) * tier.resolutionMs;
        const lookback = this.ranOnce
          ? ROLLUP_LOOKBACK_BUCKETS * tier.resolutionMs
          : tier.sourceRetentionMs;
        const from =
          Math.floor((to - lookback) / tier.resolutionMs) * tier.resolutionMs;
        this.history.rollUp(
          tier.resolutionMs,
          tier.sourceResolutionMs,
          from,
          to,
        );
        this.history.deleteRollupsBefore(
          tier.resolutionMs,
          now - tier.retentionMs,
        );
      }
      this.ranOnce = true;
    } catch (error: unknown) {
      this.logger.error(
        `Rolling up metric history failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }
}
