import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { serverUpdatesSchema, type ServerUpdates } from "./server-updates-contracts";

export function getServerUpdates(signal?: AbortSignal): Promise<ServerUpdates> {
  return requestData(api.get<unknown>("/system/updates", { signal }), serverUpdatesSchema);
}
