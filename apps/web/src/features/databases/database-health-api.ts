import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  endQueryResultSchema,
  engineActivitySchema,
  engineOverviewSchema,
  engineUsersSchema,
  healthTabsSchema,
  type EndQueryMode,
  type EngineActivity,
  type EngineOverview,
  type EngineUsers,
  type HealthTabs,
} from "./database-health-contracts";

const base = (id: string) => `/databases/connections/${encodeURIComponent(id)}`;
/** Health reads have their own 10 s limit on the server; this covers connecting first. */
const HEALTH_TIMEOUT_MS = 30_000;

export function getHealthTabs(id: string, signal?: AbortSignal): Promise<HealthTabs> {
  return requestData(api.get<unknown>(`${base(id)}/health-tabs`, { signal }), healthTabsSchema);
}

export function getEngineOverview(id: string, signal?: AbortSignal): Promise<EngineOverview> {
  return requestData(api.get<unknown>(`${base(id)}/overview`, { signal, timeout: HEALTH_TIMEOUT_MS }), engineOverviewSchema);
}

export function getEngineActivity(id: string, signal?: AbortSignal): Promise<EngineActivity> {
  return requestData(api.get<unknown>(`${base(id)}/activity`, { signal, timeout: HEALTH_TIMEOUT_MS }), engineActivitySchema);
}

export function getEngineUsers(id: string, signal?: AbortSignal): Promise<EngineUsers> {
  return requestData(api.get<unknown>(`${base(id)}/users`, { signal, timeout: HEALTH_TIMEOUT_MS }), engineUsersSchema);
}

export async function endQuery(id: string, target: string, mode: EndQueryMode): Promise<boolean> {
  const result = await requestData(
    api.post<unknown>(`${base(id)}/activity/${encodeURIComponent(target)}/end`, { mode }, { timeout: HEALTH_TIMEOUT_MS }),
    endQueryResultSchema,
  );
  return result.ended;
}
