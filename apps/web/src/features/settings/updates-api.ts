import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { updateOverviewSchema, updateStartedSchema, updateStatusSchema, type UpdateOverview, type UpdateStatus } from "./updates-contracts";

export function getUpdateOverview(signal?: AbortSignal): Promise<UpdateOverview> {
  return requestData(api.get<unknown>("/updates", { signal }), updateOverviewSchema);
}

/** Admin: asks GitHub now instead of waiting for the daily check. */
export function checkForUpdates(): Promise<UpdateOverview> {
  return requestData(api.post<unknown>("/updates/check"), updateOverviewSchema);
}

/** Admin, with the password in the last 5 minutes (1006 otherwise). */
export async function startUpdate(version: string): Promise<string> {
  return (await requestData(api.post<unknown>("/updates/apply", { version }), updateStartedSchema)).id;
}

export function getUpdateStatus(signal?: AbortSignal): Promise<UpdateStatus> {
  return requestData(api.get<unknown>("/updates/status", { signal }), updateStatusSchema);
}
