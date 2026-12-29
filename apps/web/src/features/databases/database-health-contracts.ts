import { z } from "zod";

/** Which health tabs a connection's engine fills (GET .../health-tabs). */
export const healthTabsSchema = z.object({
  overview: z.boolean(),
  activity: z.boolean(),
  endQuery: z.boolean(),
  /** How a running query can be stopped: Redis only ends a client, MongoDB only cancels an operation. */
  endModes: z.array(z.enum(["cancel", "terminate"])),
  users: z.boolean(),
});
export type HealthTabs = z.infer<typeof healthTabsSchema>;

const healthFigureSchema = z.object({
  label: z.string(),
  value: z.union([z.number(), z.string()]).nullable(),
  unit: z.enum(["percent", "count", "bytes", "seconds", "text"]),
  hint: z.string(),
  warn: z.boolean(),
});
export type HealthFigure = z.infer<typeof healthFigureSchema>;

export const engineOverviewSchema = z.object({
  version: z.string(),
  uptimeSeconds: z.number().nullable(),
  /** items: keys or documents, for engines that count those instead of bytes (Redis). */
  databases: z.array(z.object({ name: z.string(), bytes: z.number().nullable(), items: z.number().nullable().optional() })),
  connections: z.object({ used: z.number(), max: z.number().nullable() }).nullable(),
  health: z.array(healthFigureSchema),
  replication: z.object({
    role: z.enum(["primary", "replica", "standalone", "unknown"]),
    detail: z.string(),
    replicas: z.array(z.object({ name: z.string(), state: z.string(), lagSeconds: z.number().nullable() })),
  }),
  notes: z.array(z.string()),
  /** A newer package of an engine the panel installed (apt's candidate), or null. */
  update: z
    .object({ package: z.string(), installed: z.string(), candidate: z.string(), sameMajor: z.boolean() })
    .nullable(),
});
export type EngineOverview = z.infer<typeof engineOverviewSchema>;

const runningQuerySchema = z.object({
  id: z.string(),
  user: z.string(),
  database: z.string(),
  client: z.string(),
  state: z.string(),
  waiting: z.string(),
  ageSeconds: z.number().nullable(),
  query: z.string(),
});
export type RunningQuery = z.infer<typeof runningQuerySchema>;

export const engineActivitySchema = z.object({
  running: z.array(runningQuerySchema),
  slow: z.object({
    available: z.boolean(),
    source: z.string(),
    howToEnable: z.string(),
    queries: z.array(
      z.object({ query: z.string(), calls: z.number(), totalMs: z.number(), meanMs: z.number(), rows: z.number().nullable() }),
    ),
  }),
  notes: z.array(z.string()),
});
export type EngineActivity = z.infer<typeof engineActivitySchema>;

export const engineUsersSchema = z.object({
  users: z.array(
    z.object({
      name: z.string(),
      host: z.string(),
      canLogin: z.boolean(),
      superuser: z.boolean(),
      attributes: z.array(z.string()),
    }),
  ),
  notes: z.array(z.string()),
});
export type EngineUsers = z.infer<typeof engineUsersSchema>;

export type EndQueryMode = "cancel" | "terminate";

export const endQueryResultSchema = z.object({ ended: z.boolean() });
