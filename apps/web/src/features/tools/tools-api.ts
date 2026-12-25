import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { toolsSchema, type Tool } from "./tools-contracts";

export async function getTools(signal?: AbortSignal): Promise<Tool[]> {
  return (await requestData(api.get<unknown>("/tools", { signal }), toolsSchema)).tools;
}
