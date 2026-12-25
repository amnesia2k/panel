import { z } from "zod";

// Objects are lenient (zod's default strips unknown keys) on purpose: the API
// adds fields as monitoring grows, and an older tab must keep working.

const memorySchema = z.object({
  totalBytes: z.number(),
  availableBytes: z.number(),
  usedBytes: z.number(),
  swapTotalBytes: z.number(),
  swapUsedBytes: z.number(),
});

const filesystemSchema = z.object({
  mount: z.string(),
  device: z.string(),
  type: z.string(),
  totalBytes: z.number(),
  usedBytes: z.number(),
  availableBytes: z.number(),
  usedPercent: z.number(),
});

/** One reading of the server: rates over the last interval plus gauges. */
export const metricSnapshotSchema = z.object({
  at: z.number(),
  intervalSeconds: z.number(),
  cpu: z.object({
    percent: z.number(),
    iowaitPercent: z.number(),
    stealPercent: z.number(),
    cores: z.array(z.number()),
  }),
  memory: memorySchema,
  load: z.object({ one: z.number(), five: z.number(), fifteen: z.number() }),
  uptimeSeconds: z.number(),
  network: z.object({
    rxBytesPerSecond: z.number(),
    txBytesPerSecond: z.number(),
    interfaces: z.array(z.object({ name: z.string(), rxBytesPerSecond: z.number(), txBytesPerSecond: z.number() })),
  }),
  diskIo: z.object({ readBytesPerSecond: z.number(), writeBytesPerSecond: z.number() }),
  filesystems: z.array(filesystemSchema),
});

/** GET /metrics/current */
export const currentMetricsSchema = z.object({
  available: z.boolean(),
  snapshot: metricSnapshotSchema.nullable(),
});

export const HISTORY_RANGES = ["1h", "6h", "24h", "7d", "30d"] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];

const column = z.array(z.number().nullable());

/** GET /metrics/history: columns aligned with `timestamps`. */
export const metricHistorySchema = z.object({
  range: z.enum(HISTORY_RANGES),
  resolutionSeconds: z.number(),
  timestamps: z.array(z.number()),
  series: z.object({
    cpu: column,
    memory_used: column,
    swap_used: column,
    load_1: column,
    net_rx: column,
    net_tx: column,
    disk_read: column,
    disk_write: column,
  }),
});

export const PROCESS_SORTS = ["cpu", "memory"] as const;
export type ProcessSort = (typeof PROCESS_SORTS)[number];

/** GET /processes */
export const processListSchema = z.object({
  processes: z.array(
    z.object({
      pid: z.number(),
      name: z.string(),
      user: z.string(),
      state: z.string(),
      cpuPercent: z.number(),
      memoryBytes: z.number(),
      memoryPercent: z.number(),
      command: z.string(),
    }),
  ),
  total: z.number(),
  restricted: z.boolean(),
});

/** GET /system/info */
export const systemInfoSchema = z.object({
  hostname: z.string(),
  os: z.string(),
  kernel: z.string(),
  arch: z.string(),
  virtualization: z.string(),
  rebootRequired: z.boolean(),
  rebootPackages: z.array(z.string()),
  cpuModel: z.string(),
  cpuCount: z.number(),
  memoryTotalBytes: z.number(),
  bootedAt: z.string(),
  addresses: z.array(z.object({ address: z.string(), family: z.number(), isPublic: z.boolean() })),
});

/** GET /security/ssh: failed SSH logins over the last day and fail2ban's bans. */
export const sshActivitySchema = z.object({
  windowHours: z.number(),
  failedLogins: z.number(),
  topSources: z.array(z.object({ address: z.string(), count: z.number() })),
  passwordLogin: z.boolean(),
  fail2ban: z.enum(["running", "stopped", "missing"]),
  banned: z.array(z.string()),
  bannedTotal: z.number(),
});
export type SshActivity = z.infer<typeof sshActivitySchema>;

/** What the live socket sends (ENDPOINTS.md › Live socket). */
export const liveMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("event"), topic: z.literal("metrics.live"), data: metricSnapshotSchema }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

export type MetricSnapshot = z.infer<typeof metricSnapshotSchema>;
export type CurrentMetrics = z.infer<typeof currentMetricsSchema>;
export type MetricHistory = z.infer<typeof metricHistorySchema>;
export type ProcessList = z.infer<typeof processListSchema>;
export type ProcessRow = ProcessList["processes"][number];
export type SystemInfo = z.infer<typeof systemInfoSchema>;
export type Filesystem = z.infer<typeof filesystemSchema>;
