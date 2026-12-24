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
});
export type Tool = z.infer<typeof toolSchema>;

export const toolsSchema = z.object({ tools: z.array(toolSchema) });
