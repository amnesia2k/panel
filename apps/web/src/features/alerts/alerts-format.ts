import type { AlertChannel, AlertRule, ChannelKind, EmailSettings, RuleKind } from "./alerts-contracts";

/** The API's limits, mirrored so the form can say so before saving. */
export const PERCENT_MIN = 1;
export const PERCENT_MAX = 99;
export const CPU_MINUTES_MIN = 1;
export const CPU_MINUTES_MAX = 60;

export const RULE_LABELS: Record<RuleKind, string> = {
  disk: "Disk almost full",
  cpu: "CPU busy for a while",
  unit_failed: "A service failed",
  container_exited: "A container stopped",
  site_down: "A site is down",
  certificate: "A certificate is expiring",
  database_down: "A database stops answering",
};

export const CHANNEL_LABELS: Record<ChannelKind, string> = {
  email: "Email",
  telegram: "Telegram",
  webhook: "Webhook",
};

/** What the target field means for each kind, or undefined when it has none. */
export const TARGET_LABELS: Partial<Record<RuleKind, { label: string; placeholder: string }>> = {
  disk: { label: "Mount (optional)", placeholder: "/" },
  unit_failed: { label: "Service (optional)", placeholder: "nginx" },
  container_exited: { label: "Container (optional)", placeholder: "my-app-web-1" },
  site_down: { label: "Domain (optional)", placeholder: "example.com" },
  certificate: { label: "Domain (optional)", placeholder: "example.com" },
  database_down: { label: "Connection id (optional)", placeholder: "from the connection's Overview tab" },
};

/** The rule in one line: "Disk / above 90%", "CPU above 80% for 5 min". */
export function describeRule(rule: Pick<AlertRule, "kind" | "threshold" | "durationMinutes" | "target">): string {
  const target = rule.target;
  switch (rule.kind) {
    case "disk":
      return `${target ? `Disk ${target}` : "Any disk"} above ${rule.threshold ?? "?"}% full`;
    case "cpu":
      return `CPU above ${rule.threshold ?? "?"}% for ${rule.durationMinutes ?? "?"} min`;
    case "unit_failed":
      return target ? `The service ${target} fails` : "Any service fails";
    case "container_exited":
      return target ? `The container ${target} stops with an error` : "Any container stops with an error";
    case "site_down":
      return target ? `${target} stops answering` : "Any of the panel's sites stops answering";
    case "certificate":
      return target ? `${target}'s certificate has under 14 days left` : "Any certificate has under 14 days left, or renewal fails";
    case "database_down":
      return target ? "One saved database connection stops answering" : "Any saved database connection stops answering";
  }
}

/** A sensible name for a new rule of that kind. */
export function defaultRuleName(kind: RuleKind): string {
  return RULE_LABELS[kind];
}

/** Where a channel delivers, without its secret. */
export function describeChannel(channel: AlertChannel): string {
  switch (channel.kind) {
    case "email": {
      const settings = channel.settings as EmailSettings;
      return `To ${settings.to.join(", ")} via ${settings.host}:${settings.port}`;
    }
    case "telegram":
      return `Chat ${(channel.settings as { chatId: string }).chatId}`;
    case "webhook":
      return channel.hint ? `POST to ${channel.hint}` : "POST to a webhook";
  }
}

/** A whole number in range, or the reason it isn't. */
export function numberError(value: string, min: number, max: number): string | undefined {
  if (value.trim() === "") return "Required.";
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return `A whole number from ${min} to ${max}.`;
  return undefined;
}

/** "a@x.com, b@y.com" into addresses; empty entries dropped. */
export function splitRecipients(value: string): string[] {
  return value
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function looksLikeEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value);
}
