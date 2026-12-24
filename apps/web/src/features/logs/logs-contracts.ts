import { z } from "zod";

export const journalEntrySchema = z.object({
  time: z.string(),
  unit: z.string(),
  priority: z.number(),
  message: z.string(),
});
export type JournalEntry = z.infer<typeof journalEntrySchema>;

export const journalSchema = z.object({ entries: z.array(journalEntrySchema), cursor: z.string().optional() });
export type JournalPage = z.infer<typeof journalSchema>;

export const logFileSchema = z.object({
  path: z.string(),
  size: z.number(),
  modified: z.string(),
  group: z.enum(["system", "nginx", "pm2", "other"]),
});
export type LogFile = z.infer<typeof logFileSchema>;

export const logFilesSchema = z.object({ files: z.array(logFileSchema) });

export const logFileContentSchema = z.object({
  path: z.string(),
  size: z.number(),
  text: z.string(),
  truncated: z.boolean().optional(),
});
export type LogFileContent = z.infer<typeof logFileContentSchema>;

export const schedulesSchema = z.object({
  timers: z.array(z.object({ unit: z.string(), activates: z.string(), next: z.string().optional(), last: z.string().optional() })),
  cron: z.array(z.object({ source: z.string(), user: z.string(), schedule: z.string(), command: z.string() })),
});
export type Schedules = z.infer<typeof schedulesSchema>;

export const JOURNAL_SINCE = ["15m", "1h", "6h", "24h", "7d", "boot"] as const;
export type JournalSince = (typeof JOURNAL_SINCE)[number];

export interface JournalFilters {
  unit?: string;
  priority?: number;
  since?: JournalSince;
  lines: number;
}
