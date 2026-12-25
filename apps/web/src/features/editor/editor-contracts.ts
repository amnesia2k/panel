import { z } from "zod";

/** Mirror packages/protocol (FilesWrite, FilesCreate, ..., FilesGit*). */
export const saveResultSchema = z.object({
  sha256: z.string(),
  backup: z.string().optional(),
});
export type SaveResult = z.infer<typeof saveResultSchema>;

export const createResultSchema = z.object({ path: z.string(), sha256: z.string().optional() });
export const renameResultSchema = z.object({ path: z.string() });
export const deleteResultSchema = z.object({ deleted: z.boolean(), backup: z.string().optional() });
export type DeleteResult = z.infer<typeof deleteResultSchema>;

export const fileChangeSchema = z.object({
  path: z.string(),
  status: z.enum(["modified", "added", "deleted", "renamed", "untracked", "conflicted"]),
});
export type FileChange = z.infer<typeof fileChangeSchema>;

export const gitStatusSchema = z.object({
  repo: z.boolean(),
  branch: z.string(),
  changes: z.array(fileChangeSchema),
  truncated: z.boolean(),
  note: z.string().optional(),
});
export type GitStatus = z.infer<typeof gitStatusSchema>;

export const gitHeadSchema = z.object({ exists: z.boolean(), content: z.string() });
export type GitHead = z.infer<typeof gitHeadSchema>;
