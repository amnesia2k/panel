import { z } from "zod";

/** Mirrors packages/protocol (TerminalInfo); checked at the edge like every API answer. */
export const terminalInfoSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  account: z.string(),
  root: z.boolean(),
  dir: z.string(),
  shell: z.string(),
  cols: z.number().int(),
  rows: z.number().int(),
  startedAt: z.string(),
  attached: z.boolean(),
  detachedAt: z.string().optional(),
  lastInputAt: z.string(),
  recording: z.boolean(),
});
export type TerminalInfo = z.infer<typeof terminalInfoSchema>;

/** Mirrors TerminalStatusResult: may this person open a terminal, and on what terms. */
export const terminalStatusSchema = z.object({
  enabled: z.boolean(),
  allowed: z.boolean(),
  reason: z.string().optional(),
  canRoot: z.boolean(),
  recording: z.boolean(),
  idleMinutes: z.number().int(),
  maxPerPerson: z.number().int(),
  maxPerServer: z.number().int(),
});
export type TerminalStatus = z.infer<typeof terminalStatusSchema>;

/** GET /terminals: the status and this login's running terminals. */
export const terminalsOverviewSchema = z.object({
  status: terminalStatusSchema,
  terminals: z.array(terminalInfoSchema),
});
export type TerminalsOverview = z.infer<typeof terminalsOverviewSchema>;

/** POST /terminals. */
export const openedTerminalSchema = z.object({
  terminal: terminalInfoSchema,
  resumeKey: z.string().min(1),
  ticket: z.string().min(1),
  notice: z.string().optional(),
});
export type OpenedTerminal = z.infer<typeof openedTerminalSchema>;

/** POST /terminals/:id/attach. */
export const attachTicketSchema = z.object({ ticket: z.string().min(1) });

export const closedTerminalSchema = z.object({ closed: z.boolean() });

/** Mirrors TerminalSettings (Settings › Access › Browser terminal). */
export const terminalSettingsSchema = z.object({
  enabled: z.boolean(),
  admins: z.boolean(),
  accounts: z.array(z.string()),
  idleMinutes: z.number().int(),
  recording: z.boolean(),
});
export type TerminalSettings = z.infer<typeof terminalSettingsSchema>;

/** The stream's first text frame, once the helper has attached it. */
export const attachedFrameSchema = z.object({
  type: z.literal("attached"),
  terminal: terminalInfoSchema,
  replayBytes: z.number().int(),
});

export type TerminalMode = "self" | "root";

export interface OpenTerminalRequest {
  mode: TerminalMode;
  dir?: string;
  home?: boolean;
  cols: number;
  rows: number;
  totpCode?: string;
}
