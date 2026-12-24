import type { JournalFilters } from "./logs-contracts";

/** Query keys for Logs. */
export const logsKeys = {
  all: ["logs"] as const,
  journal: (filters: JournalFilters) => [...logsKeys.all, "journal", filters] as const,
  files: () => [...logsKeys.all, "files"] as const,
  file: (path: string, lines: number) => [...logsKeys.all, "file", path, lines] as const,
  schedules: () => [...logsKeys.all, "schedules"] as const,
};
