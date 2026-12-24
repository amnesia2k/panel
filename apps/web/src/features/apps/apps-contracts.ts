import { z } from "zod";

/** Mirror packages/protocol (Apps*, Git*, SystemPorts*); checked at the edge like every API answer. */
export const APP_RUNTIMES = ["pm2", "compose"] as const;
export type AppRuntime = (typeof APP_RUNTIMES)[number];

export const appSettingsSchema = z.object({
  name: z.string(),
  user: z.string(),
  repo: z.string(),
  branch: z.string(),
  runtime: z.enum(APP_RUNTIMES),
  nodeVersion: z.string(),
  install: z.string().optional(),
  build: z.string().optional(),
  migrate: z.string().optional(),
  start: z.string().optional(),
  port: z.number().int(),
  loadEnv: z.boolean(),
});
export type AppSettings = z.infer<typeof appSettingsSchema>;

export const appProcessSchema = z.object({
  name: z.string(),
  status: z.string(),
  cpu: z.number().optional(),
  memory: z.number().optional(),
  restarts: z.number().int().optional(),
  since: z.string().optional(),
});
export type AppProcess = z.infer<typeof appProcessSchema>;

export const appStatusSchema = z.object({
  running: z.boolean(),
  processes: z.array(appProcessSchema),
  exposed: z.array(z.string()),
  error: z.string().optional(),
});
export type AppStatus = z.infer<typeof appStatusSchema>;

export const appEntrySchema = z.object({
  settings: appSettingsSchema,
  commit: z.string(),
  status: appStatusSchema,
  webhook: z.boolean(),
});
export type AppEntry = z.infer<typeof appEntrySchema>;

export const appsListSchema = z.object({ apps: z.array(appEntrySchema) });

export const listeningPortSchema = z.object({
  port: z.number().int(),
  address: z.string(),
  program: z.string(),
});
export type ListeningPort = z.infer<typeof listeningPortSchema>;
export const portsListSchema = z.object({ ports: z.array(listeningPortSchema) });

/** An app the panel didn't deploy (OtherApp in packages/protocol), shown read-only. */
export const otherAppSchema = z.object({
  dir: z.string(),
  owner: z.string(),
  runs: z.array(
    z.object({
      kind: z.enum(["pm2", "compose", "service", "process"]),
      name: z.string(),
      user: z.string(),
      status: z.string(),
    }),
  ),
  ports: z.array(z.number().int()),
  files: z.array(z.string()),
  repo: z.string().optional(),
  branch: z.string().optional(),
});
export type OtherApp = z.infer<typeof otherAppSchema>;
export const otherAppsSchema = z.object({ apps: z.array(otherAppSchema) });

/** A person's account on the server an app can run as. */
export const appAccountSchema = z.object({ name: z.string(), admin: z.boolean() });
export type AppAccount = z.infer<typeof appAccountSchema>;
export const appAccountsSchema = z.object({ accounts: z.array(appAccountSchema) });

export const hostKeySchema = z.object({
  host: z.string(),
  pinned: z.boolean(),
  trusted: z.boolean(),
  keys: z.array(z.object({ type: z.string(), fingerprint: z.string() })),
});
export type HostKey = z.infer<typeof hostKeySchema>;

export const deployKeySchema = z.object({
  publicKey: z.string(),
  fingerprint: z.string(),
  created: z.boolean(),
  provider: z.enum(["github", "gitlab", "bitbucket", "other"]),
  deployKeysUrl: z.string().optional(),
});
export type DeployKey = z.infer<typeof deployKeySchema>;

export const gitAccessSchema = z.object({
  ok: z.boolean(),
  branches: z.array(z.string()),
  defaultBranch: z.string().optional(),
  message: z.string().optional(),
});
export type GitAccess = z.infer<typeof gitAccessSchema>;

export const inspectSchema = z.object({
  runtime: z.enum(APP_RUNTIMES),
  nodeVersion: z.string(),
  install: z.string().optional(),
  build: z.string().optional(),
  migrate: z.string().optional(),
  start: z.string().optional(),
  port: z.number().int().optional(),
  envExample: z.boolean(),
  notes: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type Inspection = z.infer<typeof inspectSchema>;

export const appLogsSchema = z.object({ text: z.string() });
export const appControlSchema = z.object({ status: appStatusSchema });
export const appEnvSchema = z.object({
  exists: z.boolean(),
  content: z.string(),
  fromExample: z.boolean().optional(),
});
export type AppEnv = z.infer<typeof appEnvSchema>;
export const appHookSchema = z.object({ enabled: z.boolean(), secret: z.string().optional() });
export type AppHook = z.infer<typeof appHookSchema>;

/** Where the app's code lives: the fields every Git call needs. */
export interface AppSource {
  app: string;
  user: string;
  repo: string;
  token?: string;
}

export type AppAction = "start" | "stop" | "restart";
export type HookAction = "show" | "create" | "delete";
