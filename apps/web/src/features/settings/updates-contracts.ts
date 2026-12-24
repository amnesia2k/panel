import { z } from "zod";

/** Mirror the API's UpdateOverview and packages/protocol (PanelUpdate*). */
export const releaseSchema = z.object({
  version: z.string(),
  notes: z.string(),
  url: z.string(),
  publishedAt: z.string(),
});
export type Release = z.infer<typeof releaseSchema>;

export const updateOverviewSchema = z.object({
  current: z.string(),
  checkEnabled: z.boolean(),
  checkedAt: z.string().nullable(),
  latest: releaseSchema.nullable(),
  error: z.string().nullable(),
  available: z.boolean(),
});
export type UpdateOverview = z.infer<typeof updateOverviewSchema>;

export const updateRunSchema = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  startedAt: z.string(),
  running: z.boolean(),
  exitCode: z.number().int().optional(),
  log: z.string(),
});
export type UpdateRun = z.infer<typeof updateRunSchema>;

export const updateStatusSchema = z.object({
  version: z.string(),
  last: updateRunSchema.optional(),
});
export type UpdateStatus = z.infer<typeof updateStatusSchema>;

export const updateStartedSchema = z.object({ id: z.string() });
