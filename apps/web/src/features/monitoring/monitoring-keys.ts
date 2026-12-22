import type { HistoryRange, ProcessSort } from "./monitoring-contracts";

/** Query keys for the monitoring feature. */
export const monitoringKeys = {
  all: ["monitoring"] as const,
  current: () => [...monitoringKeys.all, "current"] as const,
  history: (range: HistoryRange) => [...monitoringKeys.all, "history", range] as const,
  processes: (sort: ProcessSort, limit: number) => [...monitoringKeys.all, "processes", sort, limit] as const,
  systemInfo: () => [...monitoringKeys.all, "system-info"] as const,
  sshActivity: () => [...monitoringKeys.all, "ssh-activity"] as const,
};
