import { DatabaseSync } from 'node:sqlite';
import type { AlertsFactsResult } from '@panel/protocol';
import { migrate } from '../../../db/database';
import { MIGRATIONS } from '../../../db/migrations';
import type { HelperRpc } from '../../../common/helper/helper-rpc.interface';
import type { MetricsRepository } from '../../monitoring/repositories/metrics.repository';
import type { MetricsSamplerService } from '../../monitoring/services/metrics-sampler.service';
import type { AlertChannel, AlertMessage } from '../domain/alerts';
import type { AlertSender } from '../providers/alert-sender.interface';
import type { SiteProbe } from '../providers/site-probe.interface';
import { SqliteAlertsRepository } from '../repositories/sqlite-alerts.repository';
import { AlertCheckerService } from './alert-checker.service';
import { AlertDeliveryService } from './alert-delivery.service';

function facts(failed: string[], helperOk = true): AlertsFactsResult {
  return {
    units: { ok: helperOk, failed },
    containers: { ok: true, available: false, stopped: [] },
    sites: { ok: true, sites: [{ domain: 'example.com', https: true }] },
  };
}

function setup() {
  const db = new DatabaseSync(':memory:');
  migrate(db, MIGRATIONS);
  const repo = new SqliteAlertsRepository(db);
  const sent: AlertMessage[] = [];
  const sender: AlertSender = {
    send: (_c: AlertChannel, m: AlertMessage) => {
      sent.push(m);
      return Promise.resolve();
    },
  };
  let current = facts([]);
  let helperDown = false;
  const helper = {
    call: () =>
      helperDown ? Promise.reject(new Error('socket closed')) : Promise.resolve(current),
  } as unknown as HelperRpc;
  let siteUp = true;
  const probe: SiteProbe = { isUp: () => Promise.resolve(siteUp) };
  const sampler = { current: () => undefined } as unknown as MetricsSamplerService;
  const metrics = { findSince: () => [] } as unknown as MetricsRepository;
  const delivery = new AlertDeliveryService(repo, sender);
  delivery.server = 'test-server';
  const checker = new AlertCheckerService(repo, metrics, helper, probe, sampler, delivery);
  repo.saveChannel({
    id: 'c1', kind: 'webhook', name: 'Hook', enabled: true, createdAt: 0,
    secret: 'https://hooks.example.com/x', settings: {},
  });
  return {
    repo, sent, checker,
    setFacts: (f: AlertsFactsResult) => { current = f; },
    setHelperDown: (down: boolean) => { helperDown = down; },
    setSiteUp: (up: boolean) => { siteUp = up; },
  };
}

describe('AlertCheckerService', () => {
  it('sends once when a unit fails, not again while it stays failed, and once when it recovers', async () => {
    const t = setup();
    t.repo.saveRule({
      id: 'r1', kind: 'unit_failed', name: 'Service failed', threshold: null,
      durationMinutes: null, target: '', enabled: true, createdAt: 0,
    });
    t.setFacts(facts(['worker.service']));
    await t.checker.check();
    await t.checker.check();
    expect(t.sent.map((m) => m.state)).toEqual(['firing']);
    expect(t.repo.listStates()).toHaveLength(1);

    // The helper not answering is not a recovery.
    t.setHelperDown(true);
    await t.checker.check();
    expect(t.sent).toHaveLength(1);

    t.setHelperDown(false);
    t.setFacts(facts([]));
    await t.checker.check();
    expect(t.sent.map((m) => m.state)).toEqual(['firing', 'resolved']);
    expect(t.repo.listStates()).toHaveLength(0);
    expect(t.repo.listEvents(10).map((e) => e.state)).toEqual(['resolved', 'firing']);
  });

  it('calls a site down only after two failed checks in a row', async () => {
    const t = setup();
    t.repo.saveRule({
      id: 'r2', kind: 'site_down', name: 'Site down', threshold: null,
      durationMinutes: null, target: '', enabled: true, createdAt: 0,
    });
    t.setSiteUp(false);
    await t.checker.check();
    expect(t.sent).toHaveLength(0);
    await t.checker.check();
    expect(t.sent.map((m) => m.state)).toEqual(['firing']);
  });
});
