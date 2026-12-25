import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  savedToolConfigSchema,
  toolConfigSchema,
  toolsSchema,
  type SavedToolConfig,
  type Tool,
  type ToolConfig,
} from "./tools-contracts";

export async function getTools(signal?: AbortSignal): Promise<Tool[]> {
  return (await requestData(api.get<unknown>("/tools", { signal }), toolsSchema)).tools;
}

export interface ToolConfigRef {
  tool: string;
  user: string;
  /** Relative to the account's home; empty for the tool's main file. */
  path?: string;
}

export function getToolConfig(ref: ToolConfigRef, signal?: AbortSignal): Promise<ToolConfig> {
  const params = ref.path ? { tool: ref.tool, user: ref.user, path: ref.path } : { tool: ref.tool, user: ref.user };
  return requestData(api.get<unknown>("/tools/config", { params, signal }), toolConfigSchema);
}

export interface ToolConfigSave {
  tool: string;
  user: string;
  path: string;
  configFile: string;
  baseSha256: string;
}

export function saveToolConfig(file: ToolConfigSave): Promise<SavedToolConfig> {
  return requestData(api.put<unknown>("/tools/config", file), savedToolConfigSchema);
}
