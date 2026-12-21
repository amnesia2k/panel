import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  currentMetricsSchema,
  metricHistorySchema,
  processListSchema,
  systemInfoSchema,
  type CurrentMetrics,
  type HistoryRange,
  type MetricHistory,
  type ProcessList,
  type ProcessSort,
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
