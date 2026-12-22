import { z } from "zod";
import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  currentMetricsSchema,
  metricHistorySchema,
  processListSchema,
  sshActivitySchema,
  systemInfoSchema,
  type CurrentMetrics,
  type HistoryRange,
  type MetricHistory,
  type ProcessList,
  type ProcessSort,
  type SshActivity,
  type SystemInfo,
} from "./monitoring-contracts";

/** The latest snapshot, and whether the server can be monitored at all. */
export function getCurrentMetrics(signal?: AbortSignal): Promise<CurrentMetrics> {
  return requestData(api.get<unknown>("/metrics/current", { signal }), currentMetricsSchema);
}

/** One point a minute over the range. */
export function getMetricHistory(range: HistoryRange, signal?: AbortSignal): Promise<MetricHistory> {
  return requestData(api.get<unknown>("/metrics/history", { params: { range }, signal }), metricHistorySchema);
}

/** The busiest processes. */
export function getProcesses(sort: ProcessSort, limit: number, signal?: AbortSignal): Promise<ProcessList> {
  return requestData(api.get<unknown>("/processes", { params: { sort, limit }, signal }), processListSchema);
}

/** Hostname, OS, kernel, addresses. */
export function getSystemInfo(signal?: AbortSignal): Promise<SystemInfo> {
  return requestData(api.get<unknown>("/system/info", { signal }), systemInfoSchema);
}

/** Failed SSH logins and fail2ban's bans. */
export function getSshActivity(signal?: AbortSignal): Promise<SshActivity> {
  return requestData(api.get<unknown>("/security/ssh", { signal }), sshActivitySchema);
}

/** Restarts the server a few seconds from now; answers with the delay. */
export function rebootServer(): Promise<{ delaySeconds: number }> {
  return requestData(api.post<unknown>("/system/reboot", {}), z.object({ delaySeconds: z.number() }));
}
