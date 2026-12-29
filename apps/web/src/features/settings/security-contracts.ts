import { z } from "zod";
import { ROLES } from "@/features/auth/auth-constants";

/** One row of Settings › Sessions. */
export const sessionItemSchema = z.object({
  id: z.string(),
  user: z.string(),
  role: z.enum(ROLES),
  remoteIp: z.string(),
  userAgent: z.string(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  expiresAt: z.string(),
  current: z.boolean(),
});
export type SessionItem = z.infer<typeof sessionItemSchema>;

export const passwordResultSchema = z.object({ changed: z.boolean(), loggedOut: z.number() });
export type PasswordResult = z.infer<typeof passwordResultSchema>;

export const totpStatusSchema = z.object({
  enabled: z.boolean(),
  enabledAt: z.string().optional(),
  recoveryCodesLeft: z.number(),
});
export type TotpStatus = z.infer<typeof totpStatusSchema>;

export const totpStartSchema = z.object({ secret: z.string(), uri: z.string() });
export type TotpStart = z.infer<typeof totpStartSchema>;

export const totpConfirmSchema = z.object({ recoveryCodes: z.array(z.string()) });
export const totpDisabledSchema = z.object({ disabled: z.boolean() });

export const allowlistSchema = z.object({ entries: z.array(z.string()), yourIp: z.string() });
export type Allowlist = z.infer<typeof allowlistSchema>;

/** GET /access/root-login */
export const rootLoginSchema = z.object({ allowRoot: z.boolean(), rootSessions: z.number().int().nonnegative() });
export type RootLogin = z.infer<typeof rootLoginSchema>;

/** PUT /access/root-login */
export const rootLoginChangeSchema = z.object({ allowRoot: z.boolean(), endedSessions: z.number().int().nonnegative() });
export type RootLoginChange = z.infer<typeof rootLoginChangeSchema>;

export const auditEventSchema = z.object({
  time: z.string(),
  action: z.string(),
  user: z.string().optional(),
  remoteIp: z.string().optional(),
  ok: z.boolean(),
  detail: z.string().optional(),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;

export const auditPageSchema = z.object({
  events: z.array(auditEventSchema),
  total: z.number(),
  truncated: z.boolean(),
});
export type AuditPage = z.infer<typeof auditPageSchema>;

export interface AuditFilter {
  action: string;
  user: string;
  /** "" all, "ok" succeeded, "failed". */
  result: "" | "ok" | "failed";
  offset: number;
}
