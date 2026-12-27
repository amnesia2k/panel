import { CERTIFICATE_WARN_DAYS, DAY_MS } from '../alerts.constants';
import type { AlertRule, Finding, FiringState } from './alerts';

/**
 * Everything a check knows. A field left undefined couldn't be read this
 * time, and the rules that need it are skipped: their alerts stay as they
 * were rather than "recovering" because the helper didn't answer.
 */
export interface AlertFacts {
  now: number;
  filesystems?: readonly { mount: string; usedPercent: number }[];
  /** The newest minute points of CPU use, any order. */
  cpu?: readonly { ts: number; value: number }[];
  failedUnits?: readonly string[];
  stoppedContainers?: readonly {
    name: string;
    state: string;
    exitCode: number;
  }[];
  sites?: readonly {
    domain: string;
    https: boolean;
    certificateExpiresAt?: number;
  }[];
  /** Domains that failed enough checks in a row to count as down. */
  downSites?: ReadonlySet<string>;
  /** Saved database connections the database_down rule can watch. */
  databases?: readonly { id: string; name: string }[];
  /** Connection ids that failed enough tries in a row to count as unreachable. */
  downDatabases?: ReadonlySet<string>;
}

export interface Evaluation {
  findings: Finding[];
  /** Rules that could be checked; only their alerts may change. */
  checked: Set<string>;
}

/** A minute point can arrive this late and still count toward "N minutes". */
const CPU_WINDOW_SLACK_MS = 30_000;

/** certbot's renewal units, from apt and from the snap. */
const RENEWAL_UNITS = new Set([
  'certbot.service',
  'snap.certbot.renew.service',
]);

/** What each enabled rule finds in the facts. Pure, so it is tested alone. */
export function evaluate(
  rules: readonly AlertRule[],
  facts: AlertFacts,
): Evaluation {
  const findings: Finding[] = [];
  const checked = new Set<string>();
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const found = check(rule, facts);
    if (found === undefined) continue;
    checked.add(rule.id);
    findings.push(
      ...found.map((f) => ({ ruleId: rule.id, subject: f[0], message: f[1] })),
    );
  }
  return { findings, checked };
}

type Found = [subject: string, message: string][];

function check(rule: AlertRule, facts: AlertFacts): Found | undefined {
  switch (rule.kind) {
    case 'disk':
      return facts.filesystems && disk(rule, facts.filesystems);
    case 'cpu':
      return facts.cpu && cpu(rule, facts.cpu, facts.now);
    case 'unit_failed':
      return facts.failedUnits && units(rule, facts.failedUnits);
    case 'container_exited':
      return facts.stoppedContainers && containers(rule, facts.stoppedContainers);
    case 'site_down':
      return facts.sites && facts.downSites && sitesDown(rule, facts.sites, facts.downSites);
    case 'certificate':
      return facts.sites && facts.failedUnits && certificates(rule, facts.sites, facts.failedUnits, facts.now);
    case 'database_down':
      return facts.databases && facts.downDatabases && databasesDown(rule, facts.databases, facts.downDatabases);
    default:
      return undefined;
  }
}

function matches(rule: AlertRule, subject: string): boolean {
  return rule.target === '' || rule.target === subject;
}

function disk(
  rule: AlertRule,
  filesystems: NonNullable<AlertFacts['filesystems']>,
): Found {
  const limit = rule.threshold ?? 100;
  return filesystems
    .filter((fs) => matches(rule, fs.mount) && fs.usedPercent > limit)
    .map((fs) => [
      fs.mount,
      `Disk ${fs.mount} is ${Math.round(fs.usedPercent)}% full (alert above ${limit}%).`,
    ]);
}

function cpu(
  rule: AlertRule,
  points: NonNullable<AlertFacts['cpu']>,
  now: number,
): Found {
  const limit = rule.threshold ?? 100;
  const minutes = rule.durationMinutes ?? 1;
  const since = now - minutes * 60_000 - CPU_WINDOW_SLACK_MS;
  const recent = points.filter((p) => p.ts >= since);
  // Fewer points than minutes (the panel just started) proves nothing yet.
  if (recent.length < minutes) return [];
  if (!recent.every((p) => p.value > limit)) return [];
  const lowest = Math.round(Math.min(...recent.map((p) => p.value)));
  return [
    [
      'cpu',
      `CPU has been above ${limit}% for ${minutes} minute${minutes === 1 ? '' : 's'} (at least ${lowest}%).`,
    ],
  ];
}

/** "nginx" and "nginx.service" name the same unit. */
function unitName(target: string): string {
  return target === '' || target.includes('.') ? target : `${target}.service`;
}

function units(
  rule: AlertRule,
  failed: NonNullable<AlertFacts['failedUnits']>,
): Found {
  const target = unitName(rule.target);
  return failed
    .filter((unit) => target === '' || unit === target)
    .map((unit) => [unit, `The service ${unit} has failed.`]);
}

function containers(
  rule: AlertRule,
  stopped: NonNullable<AlertFacts['stoppedContainers']>,
): Found {
  // Exit code 0 is a container that finished its work or was stopped
  // cleanly; anything else (or a dead one, -1) is a crash or a kill.
  return stopped
    .filter((c) => matches(rule, c.name) && c.exitCode !== 0)
    .map((c) => [
      c.name,
      c.exitCode === -1
        ? `The container ${c.name} is ${c.state}.`
        : `The container ${c.name} exited with code ${c.exitCode}.`,
    ]);
}

function sitesDown(
  rule: AlertRule,
  sites: NonNullable<AlertFacts['sites']>,
  down: ReadonlySet<string>,
): Found {
  return sites
    .filter((s) => matches(rule, s.domain) && down.has(s.domain))
    .map((s) => [s.domain, `The site ${s.domain} isn't answering.`]);
}

/** The subject is the connection id (the rule's target), so a rename doesn't re-fire it. */
function databasesDown(
  rule: AlertRule,
  databases: NonNullable<AlertFacts['databases']>,
  down: ReadonlySet<string>,
): Found {
  return databases
    .filter((d) => matches(rule, d.id) && down.has(d.id))
    .map((d) => [d.id, `The database connection "${d.name}" isn't answering.`]);
}

function certificates(
  rule: AlertRule,
  sites: NonNullable<AlertFacts['sites']>,
  failed: readonly string[],
  now: number,
): Found {
  const found: Found = [];
  const warnBefore = now + CERTIFICATE_WARN_DAYS * DAY_MS;
  for (const site of sites) {
    const expires = site.certificateExpiresAt;
    if (!site.https || expires === undefined || !matches(rule, site.domain))
      continue;
    if (expires >= warnBefore) continue;
    const days = Math.floor((expires - now) / DAY_MS);
    found.push([
      site.domain,
      expires <= now
        ? `The certificate for ${site.domain} has expired.`
        : `The certificate for ${site.domain} expires in ${days} day${days === 1 ? '' : 's'}.`,
    ]);
  }
  if (rule.target === '') {
    for (const unit of failed) {
      if (RENEWAL_UNITS.has(unit))
        found.push([
          `renewal:${unit}`,
          `Certificate renewal failed (${unit}). Certificates will expire unless it runs.`,
        ]);
    }
  }
  return found;
}

/** What changed since the last check: new problems, and ones that cleared. */
export function diff(
  previous: readonly FiringState[],
  evaluation: Evaluation,
): { fired: Finding[]; resolved: FiringState[] } {
  const key = (ruleId: string, subject: string) => `${ruleId}\u0000${subject}`;
  const before = new Set(previous.map((s) => key(s.ruleId, s.subject)));
  const now = new Set(
    evaluation.findings.map((f) => key(f.ruleId, f.subject)),
  );
  return {
    fired: evaluation.findings.filter(
      (f) => !before.has(key(f.ruleId, f.subject)),
    ),
    resolved: previous.filter(
      (s) =>
        evaluation.checked.has(s.ruleId) && !now.has(key(s.ruleId, s.subject)),
    ),
  };
}
