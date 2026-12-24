import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { APP_VERSION } from '../../../config/app.constants';
import { PANEL_CONFIG } from '../../../config/panel-config.module';
import type { PanelConfig } from '../../../config/panel-config.validation';
import { isNewer } from '../domain/compare-versions';
import {
  RELEASE_SOURCE,
  type PanelRelease,
  type ReleaseSource,
} from '../providers/release-source.interface';
import {
  FIRST_CHECK_DELAY_MS,
  UPDATE_CHECK_INTERVAL_MS,
} from '../updates.constants';

/** What Settings → Updates and the top bar show. */
export interface UpdateOverview {
  current: string;
  checkEnabled: boolean;
  /** When the last check ended (ISO), null before the first. */
  checkedAt: string | null;
  latest: PanelRelease | null;
  /** Why the last check failed: never shown as "up to date". */
  error: string | null;
  available: boolean;
}

/**
 * Checks for a newer release once a day, and when an admin asks. Kept in
 * memory: the API restarts with every update, and a fresh check costs one
 * request.
 */
@Injectable()
export class UpdateCheckService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UpdateCheckService.name);
  private timers: NodeJS.Timeout[] = [];
  private checkedAt: Date | null = null;
  private latest: PanelRelease | null = null;
  private error: string | null = null;
  private inFlight?: Promise<void>;
  /** The running version, swappable in tests. */
  current = APP_VERSION;
  now: () => Date = () => new Date();

  constructor(
    @Inject(RELEASE_SOURCE) private readonly source: ReleaseSource,
    @Inject(PANEL_CONFIG) private readonly config: PanelConfig,
  ) {}

  onModuleInit(): void {
    if (!this.config.updates.check) return;
    const first = setTimeout(() => void this.check(), FIRST_CHECK_DELAY_MS);
    const daily = setInterval(
      () => void this.check(),
      UPDATE_CHECK_INTERVAL_MS,
    );
    // Don't hold the process open just for the checks.
    first.unref();
    daily.unref();
    this.timers = [first, daily];
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearTimeout(timer);
  }

  overview(): UpdateOverview {
    return {
      current: this.current,
      checkEnabled: this.config.updates.check,
      checkedAt: this.checkedAt?.toISOString() ?? null,
      latest: this.latest,
      error: this.error,
      available:
        this.latest !== null && isNewer(this.latest.version, this.current),
    };
  }

  /** Asks for the newest release now; one request at a time. */
  async check(): Promise<UpdateOverview> {
    this.inFlight ??= this.fetchLatest().finally(() => {
      this.inFlight = undefined;
    });
    await this.inFlight;
    return this.overview();
  }

  private async fetchLatest(): Promise<void> {
    try {
      this.latest = await this.source.latest();
      this.error = null;
    } catch (error: unknown) {
      // The release found earlier stays; the failure is shown beside it.
      this.error =
        error instanceof Error && error.name === 'TimeoutError'
          ? "GitHub didn't answer in time."
          : `Couldn't reach GitHub: ${error instanceof Error ? error.message : 'unknown error'}`;
      this.logger.warn(`Update check failed: ${this.error}`);
    }
    this.checkedAt = this.now();
  }
}
