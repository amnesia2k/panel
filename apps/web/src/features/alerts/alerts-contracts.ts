import { z } from "zod";

export const RULE_KINDS = ["disk", "cpu", "unit_failed", "container_exited", "site_down", "certificate", "database_down"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

export const CHANNEL_KINDS = ["email", "telegram", "webhook"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export const SMTP_SECURITY = ["starttls", "tls", "none"] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY)[number];

export const alertRuleSchema = z.object({
  id: z.string(),
  kind: z.enum(RULE_KINDS),
  name: z.string(),
  threshold: z.number().nullable(),
  durationMinutes: z.number().nullable(),
  target: z.string(),
  enabled: z.boolean(),
  createdAt: z.number(),
});
export type AlertRule = z.infer<typeof alertRuleSchema>;

const emailSettingsSchema = z.object({
  host: z.string(),
  port: z.number(),
  security: z.enum(SMTP_SECURITY),
  username: z.string(),
  from: z.string(),
  to: z.array(z.string()),
});
export type EmailSettings = z.infer<typeof emailSettingsSchema>;

export const alertChannelSchema = z.object({
  id: z.string(),
  kind: z.enum(CHANNEL_KINDS),
  name: z.string(),
  enabled: z.boolean(),
  // Email's settings, Telegram's chat id, or nothing for a webhook.
  settings: z.union([emailSettingsSchema, z.object({ chatId: z.string() }), z.object({})]),
  secretSet: z.boolean(),
  hint: z.string(),
});
export type AlertChannel = z.infer<typeof alertChannelSchema>;

export const firingStateSchema = z.object({
  ruleId: z.string(),
  subject: z.string(),
  since: z.number(),
  message: z.string(),
});
export type FiringState = z.infer<typeof firingStateSchema>;

export const alertEventSchema = z.object({
  id: z.number(),
  ruleId: z.string(),
  ruleName: z.string(),
  subject: z.string(),
  state: z.enum(["firing", "resolved", "test"]),
  message: z.string(),
  at: z.number(),
  delivered: z.number(),
  errors: z.string(),
});
export type AlertEvent = z.infer<typeof alertEventSchema>;

/** GET /alerts */
export const alertsOverviewSchema = z.object({
  rules: z.array(alertRuleSchema),
  channels: z.array(alertChannelSchema),
  firing: z.array(firingStateSchema),
  events: z.array(alertEventSchema),
});
export type AlertsOverview = z.infer<typeof alertsOverviewSchema>;

/** POST /alerts/rules, PUT /alerts/rules/:id */
export interface RuleInput {
  kind: RuleKind;
  name: string;
  threshold?: number;
  durationMinutes?: number;
  target?: string;
  enabled: boolean;
}

/** POST /alerts/channels, PUT /alerts/channels/:id. secret left out keeps the stored one. */
export interface ChannelInput {
  kind: ChannelKind;
  name: string;
  enabled: boolean;
  host?: string;
  port?: number;
  security?: SmtpSecurity;
  username?: string;
  from?: string;
  to?: string[];
  chatId?: string;
  secret?: string;
}

export const testSentSchema = z.object({ sent: z.literal(true) });
