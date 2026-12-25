import type {
  AlertChannelKind,
  AlertRuleKind,
  SmtpSecurity,
} from '../alerts.constants';

/** One rule, as stored. Unused fields are null for the kinds that don't need them. */
export interface AlertRule {
  id: string;
  kind: AlertRuleKind;
  name: string;
  /** Percent for disk and cpu. */
  threshold: number | null;
  /** cpu only: how long it must stay above the threshold. */
  durationMinutes: number | null;
  /** A mount, unit, container or domain to watch; empty watches them all. */
  target: string;
  enabled: boolean;
  createdAt: number;
}

export interface EmailSettings {
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  from: string;
  to: string[];
}

export interface TelegramSettings {
  chatId: string;
}

export type WebhookSettings = Record<string, never>;

/**
 * A channel as stored. `secret` is the SMTP password, the bot token or the
 * webhook URL (a Slack or Discord webhook URL is itself the credential). It
 * never leaves the API: see toPublicChannel.
 */
export type AlertChannel = {
  id: string;
  name: string;
  enabled: boolean;
  createdAt: number;
  secret: string;
} & (
  | { kind: 'email'; settings: EmailSettings }
  | { kind: 'telegram'; settings: TelegramSettings }
  | { kind: 'webhook'; settings: WebhookSettings }
);

/** What the browser sees of a channel. */
export interface PublicAlertChannel {
  id: string;
  kind: AlertChannelKind;
  name: string;
  enabled: boolean;
  settings: EmailSettings | TelegramSettings | WebhookSettings;
  /** Whether a password, token or URL is stored. */
  secretSet: boolean;
  /** A harmless hint at the secret: the webhook's host. */
  hint: string;
}

/** A problem a rule found right now. */
export interface Finding {
  ruleId: string;
  /** What it's about: a mount, unit, container, domain, or "cpu". */
  subject: string;
  message: string;
}

/** A rule's subject that is currently alerting. */
export interface FiringState {
  ruleId: string;
  subject: string;
  since: number;
  message: string;
}

export type AlertEventState = 'firing' | 'resolved' | 'test';

/** A sent (or attempted) alert. */
export interface AlertEvent {
  id: number;
  ruleId: string;
  ruleName: string;
  subject: string;
  state: AlertEventState;
  message: string;
  at: number;
  /** How many channels took it; 0 with channels set means every one failed. */
  delivered: number;
  /** The channels that failed, with why, secrets removed. */
  errors: string;
}

/** What is sent to every channel. */
export interface AlertMessage {
  state: AlertEventState;
  title: string;
  body: string;
  server: string;
  at: number;
}

export function toPublicChannel(channel: AlertChannel): PublicAlertChannel {
  return {
    id: channel.id,
    kind: channel.kind,
    name: channel.name,
    enabled: channel.enabled,
    settings: channel.settings,
    secretSet: channel.secret !== '',
    hint: channel.kind === 'webhook' ? webhookHost(channel.secret) : '',
  };
}

function webhookHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/**
 * Removes a secret from text before it's stored or logged: an HTTP client's
 * error can quote the URL, and Telegram's URL carries the bot token.
 */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join('***');
  }
  return out;
}
