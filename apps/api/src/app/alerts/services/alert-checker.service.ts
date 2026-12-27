import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { AlertsFactsResult } from '@panel/protocol';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { LOCAL_SERVER_ID } from '../../monitoring/monitoring.constants';
import {
  METRICS_REPOSITORY,
  type MetricsRepository,
} from '../../monitoring/repositories/metrics.repository';
import { MetricsSamplerService } from '../../monitoring/services/metrics-sampler.service';
import {
  ALERT_CHECK_INTERVAL_MS,
  ALERT_FIRST_CHECK_DELAY_MS,
  CPU_MINUTES_MAX,
  DATABASE_DOWN_AFTER_FAILURES,
  DATABASE_PROBE_INTERVAL_MS,
  DATABASE_PROBE_TIMEOUT_MS,
  SITE_DOWN_AFTER_FAILURES,
} from '../alerts.constants';
import type { AlertRule } from '../domain/alerts';
import { diff, evaluate, type AlertFacts } from '../domain/evaluate';
import {
  ALERTS_REPOSITORY,
  type AlertsRepository,
} from '../repositories/alerts.repository';
import {
  DATABASE_PROBE,
  type DatabaseProbe,
} from '../providers/database-probe.interface';
import {
  SITE_PROBE,
  type SiteProbe,
} from '../providers/site-probe.interface';
import { AlertDeliveryService } from './alert-delivery.service';

/** Rule kinds that need the helper's facts. */
const HELPER_KINDS = new Set([
  'unit_failed',
  'container_exited',
  'site_down',
  'certificate',
]);

/**
 * Checks the alert rules once a minute, in-process (no queue service), and
 * sends an alert when a problem starts and once more when it clears. What
 * is alerting is stored, so a restart doesn't send everything again.
 */
@Injectable()
export class AlertCheckerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AlertCheckerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  /** Failed checks in a row per domain; in memory, so a restart starts over. */
  private readonly siteFailures = new Map<string, number>();
  /** Failed tries in a row per database connection id, like siteFailures. */
  private readonly databaseFailures = new Map<string, number>();
  /** When the databases were last tried; between tries the last answer stands. */
  private lastDatabaseProbe = Number.NEGATIVE_INFINITY;

  /** The clock, swappable in tests. */
  now: () => number = () => Date.now();

  constructor(
    @Inject(ALERTS_REPOSITORY) private readonly repo: AlertsRepository,
    @Inject(METRICS_REPOSITORY) private readonly metrics: MetricsRepository,
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    @Inject(SITE_PROBE) private readonly probe: SiteProbe,
    @Inject(DATABASE_PROBE) private readonly databases: DatabaseProbe,
    private readonly sampler: MetricsSamplerService,
    private readonly delivery: AlertDeliveryService,
  ) {}

  onModuleInit(): void {
    this.timer = setTimeout(() => this.loop(), ALERT_FIRST_CHECK_DELAY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearTimeout(this.timer);
  }

  private loop(): void {
    void this.check().finally(() => {
      this.timer = setTimeout(() => this.loop(), ALERT_CHECK_INTERVAL_MS);
      this.timer.unref();
    });
  }

  /** One check of every enabled rule. Public for tests. */
  async check(): Promise<void> {
    // A slow helper or site must not stack checks on top of each other.
    if (this.running) return;
    this.running = true;
    try {
      const rules = this.repo.listRules().filter((r) => r.enabled);
      if (rules.length === 0) return;
      const facts = await this.gather(rules);
      const evaluation = evaluate(rules, facts);
      const { fired, resolved } = diff(this.repo.listStates(), evaluation);
      const byId = new Map(rules.map((r) => [r.id, r]));

      for (const finding of fired) {
        const rule = byId.get(finding.ruleId);
        if (!rule) continue;
        this.repo.addState({
          ruleId: finding.ruleId,
          subject: finding.subject,
          since: facts.now,
          message: finding.message,
        });
        await this.delivery.broadcast(
          rule,
          finding.subject,
          this.delivery.message('firing', rule.name, finding.message),
        );
      }
      for (const state of resolved) {
        const rule = byId.get(state.ruleId);
        this.repo.removeState(state.ruleId, state.subject);
        if (!rule) continue;
        await this.delivery.broadcast(
          rule,
          state.subject,
          this.delivery.message(
            'resolved',
            `Resolved: ${rule.name}`,
            `Back to normal: ${state.message}`,
          ),
        );
      }
    } catch (error: unknown) {
      this.logger.error(
        `Alert check failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    } finally {
      this.running = false;
    }
  }

  private async gather(rules: readonly AlertRule[]): Promise<AlertFacts> {
    const now = this.now();
    const facts: AlertFacts = { now };

    const snapshot = this.sampler.current();
    if (snapshot) facts.filesystems = snapshot.filesystems;

    if (rules.some((r) => r.kind === 'cpu')) {
      const since = now - (CPU_MINUTES_MAX + 1) * 60_000;
      facts.cpu = this.metrics
        .findSince(LOCAL_SERVER_ID, since)
        .filter((p) => p.metric === 'cpu')
        .map((p) => ({ ts: p.ts, value: p.value }));
    }

    if (rules.some((r) => r.kind === 'database_down')) {
      facts.databases = this.databases.list();
      facts.downDatabases = await this.probeDatabases(rules, facts.databases, now);
    }

    if (!rules.some((r) => HELPER_KINDS.has(r.kind))) return facts;
    let helperFacts: AlertsFactsResult;
    try {
      helperFacts = await this.helper.call('alerts.facts', {});
    } catch (error: unknown) {
      // Skipped, not "all clear": those rules keep their alerts as they were.
      this.logger.warn(
        `Alert facts unavailable: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return facts;
    }
    if (helperFacts.units.ok) facts.failedUnits = helperFacts.units.failed;
    if (helperFacts.containers.ok && helperFacts.containers.available)
      facts.stoppedContainers = helperFacts.containers.stopped;
    if (helperFacts.sites.ok) {
      facts.sites = helperFacts.sites.sites.map((s) => ({
        domain: s.domain,
        https: s.https,
        certificateExpiresAt: s.certificateExpiresAt
          ? Date.parse(s.certificateExpiresAt)
          : undefined,
      }));
      facts.downSites = await this.probeSites(rules, facts.sites);
    }
    return facts;
  }

  /** Probes the sites a site_down rule watches, and counts failures in a row. */
  private async probeSites(
    rules: readonly AlertRule[],
    sites: NonNullable<AlertFacts['sites']>,
  ): Promise<Set<string>> {
    const watched = rules.filter((r) => r.kind === 'site_down');
    const wanted = sites.filter((s) =>
      watched.some((r) => r.target === '' || r.target === s.domain),
    );
    const results = await Promise.all(
      wanted.map(async (s) => [s.domain, await this.probe.isUp(s.domain, s.https)] as const),
    );
    const down = new Set<string>();
    const seen = new Set<string>();
    for (const [domain, up] of results) {
      seen.add(domain);
      const failures = up ? 0 : (this.siteFailures.get(domain) ?? 0) + 1;
      this.siteFailures.set(domain, failures);
      if (failures >= SITE_DOWN_AFTER_FAILURES) down.add(domain);
    }
    for (const domain of this.siteFailures.keys())
      if (!seen.has(domain)) this.siteFailures.delete(domain);
    return down;
  }

  /**
   * Tries the connections a database_down rule watches, at most every
   * DATABASE_PROBE_INTERVAL_MS, and counts failures in a row. Between tries
   * the last answer stands, so an alert neither fires nor clears early.
   */
  private async probeDatabases(
    rules: readonly AlertRule[],
    databases: NonNullable<AlertFacts['databases']>,
    now: number,
  ): Promise<Set<string>> {
    const down = (): Set<string> =>
      new Set(
        [...this.databaseFailures.entries()]
          .filter(([, failures]) => failures >= DATABASE_DOWN_AFTER_FAILURES)
          .map(([id]) => id),
      );
    if (now - this.lastDatabaseProbe < DATABASE_PROBE_INTERVAL_MS) return down();
    this.lastDatabaseProbe = now;
    const watched = rules.filter((r) => r.kind === 'database_down');
    const wanted = databases.filter((d) =>
      watched.some((r) => r.target === '' || r.target === d.id),
    );
    const results = await Promise.all(
      wanted.map(
        async (d) => [d.id, await this.databases.isUp(d.id, DATABASE_PROBE_TIMEOUT_MS)] as const,
      ),
    );
    const seen = new Set<string>();
    for (const [id, up] of results) {
      seen.add(id);
      this.databaseFailures.set(id, up ? 0 : (this.databaseFailures.get(id) ?? 0) + 1);
    }
    for (const id of this.databaseFailures.keys())
      if (!seen.has(id)) this.databaseFailures.delete(id);
    return down();
  }
}
