/** What a rule watches. Stored as text; unknown kinds are skipped. */
export const ALERT_RULE_KINDS = [
  'disk',
  'cpu',
  'unit_failed',
  'container_exited',
  'site_down',
  'certificate',
  'database_down',
] as const;
export type AlertRuleKind = (typeof ALERT_RULE_KINDS)[number];

/** Where alerts are sent. */
export const ALERT_CHANNEL_KINDS = ['email', 'telegram', 'webhook'] as const;
export type AlertChannelKind = (typeof ALERT_CHANNEL_KINDS)[number];

/** How SMTP is secured: TLS from the start (465), STARTTLS (587) or none (25 inside a private network). */
export const SMTP_SECURITY = ['tls', 'starttls', 'none'] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY)[number];

/**
 * Rules are checked once a minute: the metric history has one point a
 * minute, and nothing here needs a faster answer than that.
 */
export const ALERT_CHECK_INTERVAL_MS = 60_000;

/**
 * The first check waits this long after start, so the panel's own restart
 * (an update, a reboot) doesn't race units and containers still starting.
 */
export const ALERT_FIRST_CHECK_DELAY_MS = 90_000;

/** A certificate this close to expiry alerts (Let's Encrypt renews at 30 days left). */
export const CERTIFICATE_WARN_DAYS = 14;
export const DAY_MS = 24 * 60 * 60_000;

/**
 * A site must fail this many checks in a row (a minute apart) before it is
 * "down": one dropped request or a deploy's restart isn't an outage.
 */
export const SITE_DOWN_AFTER_FAILURES = 2;
/** How long a site has to answer. */
export const SITE_PROBE_TIMEOUT_MS = 10_000;

/**
 * Saved database connections are tried every 5 minutes, not every minute:
 * each try is a real login on someone's database, and a database outage
 * worth waking someone for lasts longer than that.
 */
export const DATABASE_PROBE_INTERVAL_MS = 5 * 60_000;
/** A database must fail this many tries in a row (so ~10 minutes) to be "unreachable". */
export const DATABASE_DOWN_AFTER_FAILURES = 2;
/** How long a database has to accept the login and answer. */
export const DATABASE_PROBE_TIMEOUT_MS = 10_000;

/** How long one delivery (SMTP, Telegram, webhook) may take. */
export const DELIVERY_TIMEOUT_MS = 15_000;

/** Rule limits the form and the DTOs share. */
export const PERCENT_MIN = 1;
export const PERCENT_MAX = 99;
export const CPU_MINUTES_MIN = 1;
export const CPU_MINUTES_MAX = 60;
export const DISK_DEFAULT_PERCENT = 90;

/** The newest events kept; older ones are deleted as new ones arrive. */
export const ALERT_EVENTS_KEPT = 500;
/** Events returned with the overview. */
export const ALERT_EVENTS_SHOWN = 50;

/** Keep the lists small enough to read at a glance and to check each minute. */
export const MAX_RULES = 50;
export const MAX_CHANNELS = 10;
