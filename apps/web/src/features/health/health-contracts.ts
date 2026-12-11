import { z } from "zod";

/** GET /health: unwrapped (no envelope), so monitors can read it directly. */
export const panelHealthSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  version: z.string(),
  helper: z.discriminatedUnion("reachable", [
    z.object({ reachable: z.literal(true), version: z.string(), uptimeSeconds: z.number().int().nonnegative() }),
    z.object({ reachable: z.literal(false), error: z.string() }),
  ]),
});

export type PanelHealth = z.infer<typeof panelHealthSchema>;
