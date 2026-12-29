import { z } from "zod";

/** Mirror packages/protocol (Files* explorer types); checked at the edge like every API answer. */
const kind = z.enum(["dir", "file", "link", "other"]);
export type FileKind = z.infer<typeof kind>;

export const deniedSchema = z.object({
  path: z.string(),
  owner: z.string(),
  group: z.string(),
  perm: z.number().int(),
  as: z.string(),
});
export type Denied = z.infer<typeof deniedSchema>;

export const entrySchema = z.object({
  name: z.string(),
  kind,
  type: z.string(),
  size: z.number(),
  perm: z.number().int(),
  owner: z.string(),
  group: z.string(),
  modified: z.string(),
  target: z.string(),
  broken: z.boolean(),
  targetDir: z.boolean(),
  locked: z.boolean(),
  secret: z.boolean(),
});
export type Entry = z.infer<typeof entrySchema>;

export const listingSchema = z.object({
  path: z.string(),
  realPath: z.string(),
  as: z.string(),
  entries: z.array(entrySchema),
  total: z.number().int(),
  offset: z.number().int(),
  truncated: z.boolean(),
  note: z.string(),
  denied: deniedSchema.optional(),
});
export type Listing = z.infer<typeof listingSchema>;

/** An Nginx site that uses a path: its config, a folder it serves, or an app it forwards to. */
export const siteUseSchema = z.object({
  name: z.string(),
  file: z.string(),
  enabled: z.boolean(),
  uses: z.enum(["config", "serves", "forwards"]),
});
export type SiteUse = z.infer<typeof siteUseSchema>;

export const infoSchema = z.object({
  path: z.string(),
  realPath: z.string(),
  kind,
  type: z.string(),
  size: z.number(),
  perm: z.number().int(),
  owner: z.string(),
  group: z.string(),
  uid: z.number().int(),
  gid: z.number().int(),
  modified: z.string(),
  accessed: z.string(),
  changed: z.string(),
  target: z.string(),
  broken: z.boolean(),
  description: z.string(),
  package: z.string(),
  panelId: z.string(),
  appFolder: z.string(),
  sites: z.array(siteUseSchema),
  secret: z.boolean(),
  locked: z.boolean(),
  protected: z.string(),
  writeAs: z.string(),
  check: z.string(),
  denied: deniedSchema.optional(),
});
export type Info = z.infer<typeof infoSchema>;

export const contentSchema = z.object({
  path: z.string(),
  folder: z.boolean(),
  size: z.number(),
  binary: z.boolean(),
  truncated: z.boolean(),
  content: z.string(),
  image: z.string(),
  mime: z.string(),
  sha256: z.string().optional(),
  denied: deniedSchema.optional(),
});
export type Content = z.infer<typeof contentSchema>;

export const completionSchema = z.object({
  dir: z.string(),
  matches: z.array(z.object({ name: z.string(), dir: z.boolean() })),
  common: z.string(),
  truncated: z.boolean(),
});
export type CompletionResult = z.infer<typeof completionSchema>;

export const searchSchema = z.object({
  results: z.array(z.object({ path: z.string(), kind })),
  truncated: z.boolean(),
  timedOut: z.boolean(),
  skipped: z.number().int(),
});
export type SearchResult = z.infer<typeof searchSchema>;

export const jobStartedSchema = z.object({ jobId: z.string() });

export const jobSchema = z.object({
  id: z.string(),
  kind: z.enum(["sizes", "copy", "move", "remove", "chmod", "chown", "upload", "compress", "extract", "download"]),
  state: z.enum(["running", "succeeded", "failed", "cancelled"]),
  done: z.number(),
  total: z.number(),
  bytes: z.number(),
  message: z.string(),
  error: z.string(),
  sizes: z.array(z.object({ name: z.string(), kind, size: z.number() })),
  path: z.string(),
});
export type Job = z.infer<typeof jobSchema>;

export const saveResultSchema = z.object({
  sha256: z.string(),
  backup: z.string(),
  check: z.string(),
  checkOutput: z.string(),
});
export type SaveResult = z.infer<typeof saveResultSchema>;

export const changeSchema = z.object({
  path: z.string(),
  jobId: z.string(),
  backup: z.string(),
  changed: z.number().int(),
});
export type Change = z.infer<typeof changeSchema>;

export const previewSchema = z.object({
  kind,
  files: z.number().int(),
  folders: z.number().int(),
  bytes: z.number(),
  largest: z.array(z.object({ path: z.string(), size: z.number() })),
  truncated: z.boolean(),
  protected: z.string(),
  backup: z.boolean(),
  empty: z.boolean(),
});
export type Preview = z.infer<typeof previewSchema>;

export const uploadStartedSchema = z.object({ uploadId: z.string(), chunkSize: z.number().int().positive() });
export const chunkSchema = z.object({ received: z.number() });
export const downloadStartedSchema = z.object({ downloadId: z.string(), name: z.string(), size: z.number() });

const accountSchema = z.object({ name: z.string(), uid: z.number().int(), home: z.string() });
export const accountsSchema = z.object({
  me: accountSchema,
  users: z.array(accountSchema),
  groups: z.array(z.object({ name: z.string(), gid: z.number().int() })),
  uploadMaxBytes: z.number(),
  uploadKeepFreeBytes: z.number(),
});
export type Accounts = z.infer<typeof accountsSchema>;

export const rootStatusSchema = z.object({ on: z.boolean(), secondsLeft: z.number().int(), always: z.boolean() });
export type RootStatus = z.infer<typeof rootStatusSchema>;

export const pinsSchema = z.array(z.object({ path: z.string(), createdAt: z.number() }));
export type Pin = z.infer<typeof pinsSchema>[number];

export const cancelSchema = z.object({ cancelled: z.boolean() });
