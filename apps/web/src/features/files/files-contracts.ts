import { z } from "zod";

/** Mirror packages/protocol (Files*); checked at the edge like every API answer. */
export const fileEntrySchema = z.object({
  name: z.string(),
  kind: z.enum(["dir", "file", "link", "other"]),
  size: z.number().int(),
  modified: z.string(),
  secret: z.boolean(),
});
export type FileEntry = z.infer<typeof fileEntrySchema>;

export const folderSchema = z.object({
  dir: z.string(),
  path: z.string(),
  owner: z.string(),
  entries: z.array(fileEntrySchema),
  truncated: z.boolean(),
});
export type Folder = z.infer<typeof folderSchema>;

export const fileContentSchema = z.object({
  path: z.string(),
  folder: z.boolean(),
  size: z.number().int(),
  binary: z.boolean(),
  truncated: z.boolean(),
  content: z.string(),
  /** Present for a whole text file: the version the editor saves over. */
  sha256: z.string().optional(),
});
export type FileContent = z.infer<typeof fileContentSchema>;
