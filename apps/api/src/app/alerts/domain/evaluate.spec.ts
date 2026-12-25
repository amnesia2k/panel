import type { AlertRule } from './alerts';
import { diff, evaluate } from './evaluate';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function rule(partial: Partial<AlertRule> & Pick<AlertRule, 'kind'>): AlertRule {
  return {
    id: partial.kind,
    name: partial.kind,
    threshold: null,
    durationMinutes: null,
    target: '',
    enabled: true,
    createdAt: 0,
    ...partial,
  };
}

describe('evaluate', () => {
  it('finds a full disk, and only the watched mount when one is named', () => {
    const filesystems = [
      { mount: '/', usedPercent: 95 },
      { mount: '/srv', usedPercent: 92 },
      { mount: '/boot', usedPercent: 40 },
    ];
    const all = evaluate([rule({ kind: 'disk', threshold: 90 })], { now: NOW, filesystems });
    expect(all.findings.map((f) => f.subject)).toEqual(['/', '/srv']);
    const one = evaluate([rule({ kind: 'disk', threshold: 90, target: '/srv' })], { now: NOW, filesystems });
    expect(one.findings.map((f) => f.subject)).toEqual(['/srv']);
  });

  it('needs CPU above the line for every minute of the window', () => {
    const cpuRule = rule({ kind: 'cpu', threshold: 80, durationMinutes: 3 });
    const points = (values: number[]) =>
      values.map((value, i) => ({ ts: NOW - (values.length - 1 - i) * 60_000, value }));
    expect(evaluate([cpuRule], { now: NOW, cpu: points([90, 95, 85]) }).findings).toHaveLength(1);
    expect(evaluate([cpuRule], { now: NOW, cpu: points([90, 50, 85]) }).findings).toHaveLength(0);
    // Two points can't prove three minutes.
    expect(evaluate([cpuRule], { now: NOW, cpu: points([90, 95]) }).findings).toHaveLength(0);
  });

  it('matches a unit by its short name', () => {
    const found = evaluate([rule({ kind: 'unit_failed', target: 'worker' })], {
      now: NOW,
      failedUnits: ['worker.service', 'other.service'],
    });
    expect(found.findings.map((f) => f.subject)).toEqual(['worker.service']);
  });

  it('ignores containers that exited cleanly', () => {
    const found = evaluate([rule({ kind: 'container_exited' })], {
      now: NOW,
      stoppedContainers: [
        { name: 'done', state: 'exited', exitCode: 0 },
        { name: 'crashed', state: 'exited', exitCode: 1 },
        { name: 'gone', state: 'dead', exitCode: -1 },
      ],
    });
    expect(found.findings.map((f) => f.subject)).toEqual(['crashed', 'gone']);
  });

  it('warns about certificates under 14 days and a failed renewal', () => {
    const found = evaluate([rule({ kind: 'certificate' })], {
      now: NOW,
      sites: [
        { domain: 'soon.example.com', https: true, certificateExpiresAt: NOW + 5 * DAY },
        { domain: 'fine.example.com', https: true, certificateExpiresAt: NOW + 60 * DAY },
        { domain: 'plain.example.com', https: false },
      ],
      failedUnits: ['certbot.service'],
    });
    expect(found.findings.map((f) => f.subject)).toEqual(['soon.example.com', 'renewal:certbot.service']);
    expect(found.findings[0]?.message).toContain('5 days');
  });

  it('skips a rule whose facts could not be read, so its alerts stay put', () => {
    const found = evaluate([rule({ kind: 'unit_failed' }), rule({ kind: 'site_down' })], { now: NOW });
    expect(found.checked.size).toBe(0);
  });

  it('reports sites that are down', () => {
    const found = evaluate([rule({ kind: 'site_down' })], {
      now: NOW,
      sites: [{ domain: 'a.example.com', https: true }, { domain: 'b.example.com', https: true }],
      downSites: new Set(['b.example.com']),
    });
    expect(found.findings.map((f) => f.subject)).toEqual(['b.example.com']);
  });

  it('leaves disabled rules alone', () => {
    const found = evaluate([rule({ kind: 'disk', threshold: 1, enabled: false })], {
      now: NOW,
      filesystems: [{ mount: '/', usedPercent: 99 }],
    });
    expect(found.checked.size).toBe(0);
  });
});

describe('diff', () => {
  it('fires new problems once and resolves cleared ones of checked rules only', () => {
    const previous = [
      { ruleId: 'disk', subject: '/', since: 1, message: 'full' },
      { ruleId: 'disk', subject: '/srv', since: 1, message: 'full' },
      { ruleId: 'unit_failed', subject: 'x.service', since: 1, message: 'failed' },
    ];
    const result = diff(previous, {
      findings: [
        { ruleId: 'disk', subject: '/', message: 'full' },
        { ruleId: 'disk', subject: '/data', message: 'full' },
      ],
      checked: new Set(['disk']),
    });
    expect(result.fired.map((f) => f.subject)).toEqual(['/data']);
    // unit_failed wasn't checked this time, so its alert stands.
    expect(result.resolved.map((s) => s.subject)).toEqual(['/srv']);
  });
});
