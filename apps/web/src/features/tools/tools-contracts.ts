import { z } from "zod";

export const toolSourceSchema = z.enum(["apt", "release", "manual", "snap", "none"]);
export type ToolSource = z.infer<typeof toolSourceSchema>;

export const toolSchema = z.object({
  id: z.string(),
  name: z.string(),
  package: z.string(),
  command: z.string(),
  purpose: z.string(),
  about: z.string(),
  examples: z.array(z.object({ command: z.string(), what: z.string() })),
  installed: z.boolean(),
  source: toolSourceSchema,
  version: z.string(),
  candidate: z.string(),
  path: z.string(),
  /** The recipe that sets the tool up for one account; "" when it has none. */
  settings: z.string(),
  /** The recipe that installs the official release (Neovim); "" when there is none. */
  release: z.string(),
  /** The tool reads config files in an account's home that the editor can open. */
  config: z.boolean(),
});
export type Tool = z.infer<typeof toolSchema>;

export const toolsSchema = z.object({ tools: z.array(toolSchema) });

export const toolConfigFileSchema = z.object({ path: z.string(), exists: z.boolean() });
export type ToolConfigFile = z.infer<typeof toolConfigFileSchema>;

/** One of a tool's config files, opened for one account. */
export const toolConfigSchema = z.object({
  user: z.string(),
  home: z.string(),
  /** Relative to home. */
  path: z.string(),
  files: z.array(toolConfigFileSchema),
  exists: z.boolean(),
  content: z.string(),
  /** The version opened: saving over a file that changed since is refused. */
  sha256: z.string(),
  /** Where new files may be added (Neovim's .config/nvim); "" when none. */
  folder: z.string(),
  /** What a new file in folder may end in. */
  extensions: z.array(z.string()),
});
export type ToolConfig = z.infer<typeof toolConfigSchema>;

export const savedToolConfigSchema = z.object({
  saved: z.boolean(),
  sha256: z.string(),
  backup: z.string().optional(),
});
export type SavedToolConfig = z.infer<typeof savedToolConfigSchema>;
