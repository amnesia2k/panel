import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  buildSnapshot,
  toHistoryValues,
  type MetricSnapshot,
  type RawSample,
} from '../domain/metric-snapshot';
import {
  HISTORY_DUE_TOLERANCE_MS,
  HISTORY_INTERVAL_MS,
  HISTORY_PRUNE_INTERVAL_MS,
  HISTORY_RETENTION_MS,
  IDLE_SAMPLE_INTERVAL_MS,
  LIVE_SAMPLE_INTERVAL_MS,
  LOCAL_SERVER_ID,
} from '../monitoring.constants';
import {
  METRICS_REPOSITORY,
  type MetricsRepository,
} from '../repositories/metrics.repository';
import { ProcReaderService } from './proc-reader.service';

/** Called with every new snapshot while subscribed. */
export type SnapshotListener = (snapshot: MetricSnapshot) => void;

/**
 * Reads the machine on a timer, keeps the latest snapshot for the dashboard
 * and writes one history point a minute.
 *
 * It samples every 2 s while anyone subscribes (a live dashboard is open)
 * and every 60 s otherwise (PLAN.md §2.4), so an idle panel does almost no
 * work. History points always average over the whole minute: they are
 * computed against the sample taken at the previous history point, not the
 * last 2-second sample, so a spike between points is not lost.
 */
@Injectable()
export class MetricsSamplerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MetricsSamplerService.name);
  private readonly listeners = new Set<SnapshotListener>();
  private timer?: NodeJS.Timeout;
  private previous?: RawSample;
  private historyBase?: RawSample;
  private latest?: MetricSnapshot;
  private lastPruneAt = 0;
  private warnedUnavailable = false;
  private stopped = false;

  constructor(
    private readonly reader: ProcReaderService,
    @Inject(METRICS_REPOSITORY) private readonly history: MetricsRepository,
  ) {}

  onModuleInit(): void {
    this.previous = this.readSample();
    this.historyBase = this.previous;
    // The first snapshot needs two samples; take the second one soon so the
    // dashboard has numbers a couple of seconds after the panel starts.
    this.schedule(LIVE_SAMPLE_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** False when /proc can't be read (not Linux): the dashboard says so. */
  get isAvailable(): boolean {
    return this.previous !== undefined;
  }

  /** The newest snapshot, or undefined until two samples exist. */
  current(): MetricSnapshot | undefined {
    return this.latest;
  }

  /**
   * Receive every snapshot from now on, at the live rate. Returns the
   * function that unsubscribes; the rate drops back once nobody listens.
   */
  subscribe(listener: SnapshotListener): () => void {
    const wasIdle = this.listeners.size === 0;
    this.listeners.add(listener);
    if (wasIdle) this.speedUp();
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Runs one sample now. Public for tests; the timer calls it otherwise. */
  tick(): void {
    const current = this.readSample();
    if (!current) {
      this.previous = undefined;
      return;
    }
    if (this.previous) {
      this.latest = buildSnapshot(this.previous, current);
      this.notify(this.latest);
    }
    this.previous = current;
    this.recordHistory(current);
  }

  private readSample(): RawSample | undefined {
    const sample = this.reader.read();
    if (!sample && !this.warnedUnavailable) {
      this.warnedUnavailable = true;
      this.logger.warn(
        'Metrics unavailable: /proc/stat or /proc/meminfo could not be read. Monitoring needs Linux.',
      );
    }
    return sample;
  }

  private recordHistory(current: RawSample): void {
    const base = this.historyBase;
    if (!base) {
      this.historyBase = current;
      return;
    }
    if (current.at - base.at < HISTORY_INTERVAL_MS - HISTORY_DUE_TOLERANCE_MS)
      return;
    this.historyBase = current;
    try {
      const values = toHistoryValues(buildSnapshot(base, current));
      this.history.insert(LOCAL_SERVER_ID, current.at, values);
      this.pruneHistory(current.at);
    } catch (error: unknown) {
      this.logger.error(
        `Writing metric history failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  private pruneHistory(now: number): void {
    if (now - this.lastPruneAt < HISTORY_PRUNE_INTERVAL_MS) return;
    this.lastPruneAt = now;
    this.history.deleteBefore(now - HISTORY_RETENTION_MS);
  }

  private notify(snapshot: MetricSnapshot): void {
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (error: unknown) {
        // One broken subscriber must not stop the others or the sampler.
        this.logger.error(
          `Snapshot listener failed: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }
  }

  private get interval(): number {
    return this.listeners.size > 0
      ? LIVE_SAMPLE_INTERVAL_MS
      : IDLE_SAMPLE_INTERVAL_MS;
  }

  /**
   * The first subscriber shouldn't wait up to a minute for the idle timer:
   * sample as soon as the last sample is one live interval old.
   */
  private speedUp(): void {
    const age = this.previous ? this.reader.now() - this.previous.at : Infinity;
    this.schedule(Math.max(0, LIVE_SAMPLE_INTERVAL_MS - age));
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      try {
        this.tick();
      } catch (error: unknown) {
        this.logger.error(
          `Sampling failed: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
      this.schedule(this.interval);
    }, delayMs);
    // Don't hold the process open just for the sampler.
    this.timer.unref();
  }
}
